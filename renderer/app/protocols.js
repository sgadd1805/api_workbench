// Request kinds besides plain HTTP: WebSocket and Server-Sent Events (live connections whose messages
// land in the tab's stream log), GraphQL (an HTTP POST built from query + variables, plus a schema
// explorer from introspection; subscriptions are live connections, see subscriptions.js) and gRPC (unary / streaming calls, with the methods
// from a .proto file or asked of the server, via main/protocols.js).
// GraphQL and gRPC go through http.js send(), so scripts, assertions, the runner and History work as usual.
import { notify } from '../shared/notify.js';
import { S, saveDB, effectiveAuth, kindOf, uid } from './store.js';
import { buildRequest, grpcAuthProblem } from './http.js';
import { getToken } from './tokens.js';
import { activeVars, resolve } from './vars.js';
import { WS_PROTOCOLS, isSubscription, subscriptionEvent, endMessage } from './subscriptions.js';

const MAX_EVENTS = 2000;

// ── kinds ─────────────────────────────────────────────────────────────────────────────────────────
export const KIND_CHOICES = [['ws', 'WebSocket'], ['sse', 'Server-Sent Events'], ['graphql', 'GraphQL'], ['grpc', 'gRPC']];

export function setKind(r, kind) {
  if (kind === 'http') { delete r.kind; return; }
  r.kind = kind;
  if (kind === 'graphql') { r.method = 'POST'; r.graphql ||= { query: 'query {\n  \n}', variables: '' }; }
  if (kind === 'grpc') { r.method = 'POST'; r.grpc ||= { protoFile: '', includeDirs: '', service: '', method: '' }; if (!r.url || /^https?:\/\/?$/.test(r.url)) r.url = 'grpc://localhost:9090'; if (r.body.type === 'none') r.body = { type: 'json', text: '{}', form: [] }; }
  if (kind === 'ws') { r.method = 'GET'; r.ws ||= { message: '' }; r.url = r.url.replace(/^http(s?):/i, 'ws$1:'); }
  if (kind === 'sse') r.method = 'GET';
}

// The editor tabs for each kind (HTTP's are views/request.js REQUEST_TABS).
export const KIND_TABS = {
  graphql: [['query', 'Query'], ['variables', 'Variables'], ['subscription', 'Subscription'], ['headers', 'Headers'], ['auth', 'Auth'], ['more', 'More']],
  ws: [['message', 'Message'], ['params', 'Params'], ['headers', 'Headers'], ['auth', 'Auth']],
  sse: [['params', 'Params'], ['headers', 'Headers'], ['auth', 'Auth']],
  grpc: [['message', 'Message'], ['proto', 'Method'], ['headers', 'Metadata'], ['auth', 'Auth'], ['more', 'More']],
};

// ── GraphQL ───────────────────────────────────────────────────────────────────────────────────────
// JSON body for a GraphQL request; sub resolves {{variables}}.
export function graphqlBody(r, sub) {
  const g = r.graphql || {};
  const body = { query: sub(g.query || '') };
  const varsText = sub(g.variables || '').trim();
  if (varsText) { try { body.variables = JSON.parse(varsText); } catch { body.variables = varsText; } }
  const ops = [...(g.query || '').matchAll(/^\s*(query|mutation|subscription)\s+(\w+)/gm)];
  if (ops.length > 1 && g.operationName) body.operationName = g.operationName;
  return JSON.stringify(body);
}

// GraphQL answers errors with HTTP 200 and an "errors" array: surface them.
export function graphqlErrors(res) {
  try { const j = JSON.parse(res.body); return Array.isArray(j?.errors) ? j.errors.map((e) => e.message || JSON.stringify(e)) : []; } catch { return []; }
}

const INTROSPECTION = `query IntrospectionQuery { __schema { queryType { name } mutationType { name } subscriptionType { name }
  types { kind name description fields(includeDeprecated: true) { name description isDeprecated args { name description type { ...T } defaultValue } type { ...T } }
    inputFields { name description type { ...T } defaultValue } enumValues(includeDeprecated: true) { name } } } }
fragment T on __Type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } }`;

export const typeName = (t) => (!t ? '?' : t.kind === 'NON_NULL' ? typeName(t.ofType) + '!' : t.kind === 'LIST' ? `[${typeName(t.ofType)}]` : t.name);
const baseType = (t) => (t?.ofType ? baseType(t.ofType) : t);

export const gqlSchemas = new Map(); // request id → { schema, at } | { error }

export async function fetchGraphqlSchema(loc) {
  const auth = effectiveAuth(loc);
  let token;
  try { if (auth.type === 'token') token = (await getToken(auth.sourceId, loc.p, { signIn: true })).token; } catch (err) { return notify(err.message, 'error'); }
  const { missingVars, ...wire } = buildRequest(loc, { token });
  const res = await window.electronAPI.doFetch({ id: uid(), ...wire, method: 'POST', headers: { ...wire.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: INTROSPECTION }) });
  let schema = null, error = null;
  if (!res.ok) error = res.error;
  else {
    try {
      const j = JSON.parse(res.body);
      schema = j.data?.__schema;
      if (!schema) error = j.errors?.[0]?.message || `HTTP ${res.status}: no schema in the response (introspection may be disabled)`;
    } catch { error = `HTTP ${res.status}: the response isn't JSON`; }
  }
  gqlSchemas.set(loc.r.id, schema ? { schema, at: Date.now() } : { error });
  if (error) notify('Schema: ' + error, 'error', 7000);
}

// A query skeleton for a root field: required args as $variables, scalar fields selected one level deep.
export function fieldSkeleton(schema, rootKind, field) {
  const types = new Map(schema.types.map((t) => [t.name, t]));
  const args = field.args.filter((a) => a.type.kind === 'NON_NULL');
  const vars = args.map((a) => `$${a.name}: ${typeName(a.type)}`).join(', ');
  const call = args.length ? `(${args.map((a) => `${a.name}: $${a.name}`).join(', ')})` : '';
  const select = (type, depth) => {
    const t = types.get(baseType(type)?.name);
    if (!t?.fields) return '';
    const scalars = t.fields.filter((f) => ['SCALAR', 'ENUM'].includes(baseType(f.type)?.kind)).slice(0, 12).map((f) => f.name);
    const pad = '  '.repeat(depth + 1);
    return scalars.length ? ` {\n${scalars.map((n) => pad + '  ' + n).join('\n')}\n${pad}}` : ` {\n${pad}  __typename\n${pad}}`;
  };
  const op = rootKind === 'mutation' ? 'mutation' : rootKind === 'subscription' ? 'subscription' : 'query';
  const opName = field.name[0].toUpperCase() + field.name.slice(1);
  return `${op} ${opName}${vars ? `(${vars})` : ''} {\n  ${field.name}${call}${select(field.type, 0)}\n}`;
}

// ── gRPC ──────────────────────────────────────────────────────────────────────────────────────────
// Without a .proto file (r.grpc.protoFile empty) the server at the request's URL is asked (reflection).
const grpcDescriptions = new Map(); // .proto file or server URL → { services, address?, skipped?, at } | { error }
const sourceKey = (r) => (r.grpc?.protoFile ? `file ${r.grpc.protoFile}` : `server ${r.url}`);
export const grpcDescription = (r) => grpcDescriptions.get(sourceKey(r));

export async function describeGrpc(loc) {
  const { r } = loc, g = r.grpc, key = sourceKey(r);
  let ask = { protoFile: g.protoFile, includeDirs: includeDirs(g) };
  if (!g.protoFile) {
    const auth = effectiveAuth(loc);
    let token;
    try { if (auth.type === 'token') token = (await getToken(auth.sourceId, loc.p, { signIn: true })).token; } catch (err) { return notify(err.message, 'error'); }
    const { missingVars, url, headers, network, auth: signIn } = buildRequest(loc, { token });
    if (grpcAuthProblem(signIn)) return notify(grpcAuthProblem(signIn), 'error');
    if (missingVars.length) notify(`{{${missingVars.join('}}, {{')}}} not defined — sent as written`, 'error');
    ask = { url, headers, network };
  }
  const res = await window.electronAPI.grpcDescribe(ask);
  grpcDescriptions.set(key, res.ok ? { services: res.services, address: res.address, skipped: res.skipped, at: Date.now() } : { error: res.error });
  if (!res.ok) return notify(res.error, 'error', 8000);
  if (sourceKey(r) === key) pickGrpcMethod(r);
}

// Settles on a method that exists: the chosen one, else the first of the chosen service, else the first of all.
export function pickGrpcMethod(r) {
  const g = r.grpc, services = grpcDescription(r)?.services || [];
  const svc = services.find((s) => s.name === g.service) || services[0];
  if (svc && !(svc.name === g.service && svc.methods.some((m) => m.name === g.method))) { g.service = svc.name; g.method = svc.methods[0]?.name || ''; }
  saveDB();
}

export const includeDirs = (g) => (g.includeDirs || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
export const grpcMethod = (r) => grpcDescription(r)?.services?.find((s) => s.name === r.grpc.service)?.methods.find((m) => m.name === r.grpc.method) || null;

// ── WebSocket / SSE streams ───────────────────────────────────────────────────────────────────────
// tab.stream: { kind: 'ws' | 'sse', connId, state: 'connecting' | 'open' | 'closed', events: [{ dir: 'in' | 'out' | 'sys', at, data, event?, binary?, size? }], url, handshake,
//               sub?: a GraphQL subscription's side of the conversation (subscriptions.js) }
let onChange = () => {};
export function wireStreams(rerender) {
  onChange = rerender;
  window.electronAPI.onStreamEvent((proto, e) => {
    const tab = S.tabs.find((t) => t.stream?.connId === e.id);
    if (!tab) { if (e.type !== 'close') disconnect(proto, e.id); return; } // its tab was closed
    const st = tab.stream, before = st.state;
    const push = (ev) => { st.events.unshift({ at: e.at, ...ev }); if (st.events.length > MAX_EVENTS) st.events.length = MAX_EVENTS; };
    if (e.type === 'handshake' || (proto === 'sse' && e.type === 'open')) st.handshake = { status: e.status, headers: e.headers };
    const sub = st.sub && subscriptionEvent(st.sub, e);
    if (sub) {
      if (sub.state) st.state = sub.state;
      sub.log.forEach(push);
      for (const m of sub.send || []) window.electronAPI.wsSend({ id: e.id, data: JSON.stringify(m) });
      if (sub.close) disconnect(proto, e.id);
      if (sub.retry) connectWs(tab, { ...st.sub.connect, protocols: sub.retry });
      return onChange(tab, before !== st.state);
    }
    if (e.type === 'open') { st.state = 'open'; push({ dir: 'sys', data: proto === 'ws' ? `Connected${e.protocol ? ` (subprotocol ${e.protocol})` : ''} in ${e.ms} ms` : `HTTP ${e.status}, listening (${e.ms} ms)` }); }
    if (e.type === 'message') push(proto === 'ws' ? { dir: 'in', data: e.data, binary: e.binary, size: e.size } : { dir: 'in', event: e.event, data: e.data, lastEventId: e.lastEventId });
    if (e.type === 'error') push({ dir: 'sys', error: true, data: e.message + (e.body ? `\n${e.body}` : '') });
    if (e.type === 'close') { st.state = 'closed'; push({ dir: 'sys', data: proto === 'ws' ? `Closed (${e.code}${e.reason ? ': ' + e.reason : ''})` : e.stopped ? 'Stopped' : 'Stream ended' }); }
    onChange(tab, before !== st.state);
  });
}

// The Subscription tab, with {{variables}} resolved: { over, url: '' = the request's, params: object | undefined, missing: [unknown variable] } | { error }
function subscriptionFor({ r, p }) {
  const s = r.graphql.subscription || {};
  const missing = new Set(), text = resolve(s.params || '', activeVars(p), missing).trim();
  let params;
  if (text) {
    try { params = JSON.parse(text); } catch (err) { return { error: `The connection parameters aren't valid JSON: ${err.message}` }; }
  }
  return { over: s.over === 'sse' ? 'sse' : 'ws', url: (s.url || '').trim(), params, missing: [...missing] };
}

export async function startStream(loc, tab) {
  const sub = isSubscription(loc.r) ? subscriptionFor(loc) : null;
  if (sub?.error) return notify(sub.error, 'error');
  if (sub?.url) loc = { ...loc, r: { ...loc.r, url: sub.url } };
  const kind = sub?.over || kindOf(loc.r);
  const auth = effectiveAuth(loc);
  let token;
  try { if (auth.type === 'token') token = (await getToken(auth.sourceId, loc.p, { signIn: true })).token; } catch (err) { return notify(err.message, 'error'); }
  const { missingVars, ...wire } = buildRequest(loc, { token });
  if (sub) missingVars.push(...sub.missing.filter((v) => !missingVars.includes(v)));
  if (missingVars.length) notify(`{{${missingVars.join('}}, {{')}}} not defined — sent as written`, 'error');
  const connId = uid();
  const url = kind === 'ws' ? wire.url.replace(/^http(s?):/i, 'ws$1:') : wire.url.replace(/^ws(s?):/i, 'http$1:');
  tab.stream = { kind, connId, state: 'connecting', events: [{ dir: 'sys', at: Date.now(), data: `${kind === 'ws' ? 'Connecting to' : 'Opening'} ${url}` }], url };
  if (sub) {
    // Many servers read sign-in from the connection parameters, not from the handshake's headers.
    const authorization = Object.entries(wire.headers).find(([k]) => /^authorization$/i.test(k))?.[1];
    tab.stream.sub = { over: kind, body: JSON.parse(wire.body), params: sub.params ?? (authorization && { Authorization: authorization }) };
  }
  onChange(tab, true);
  const post = sub && kind === 'sse'; // the operation is the body
  const headers = Object.fromEntries(Object.entries(wire.headers).filter(([k]) => post || !/^content-type$/i.test(k)));
  if (sub && kind === 'ws') {
    tab.stream.sub.connect = { id: connId, url, headers, network: wire.network, auth: wire.auth };
    return connectWs(tab, { ...tab.stream.sub.connect, protocols: WS_PROTOCOLS });
  }
  const res = kind === 'ws'
    ? await window.electronAPI.wsConnect({ id: connId, url, headers, network: wire.network, auth: wire.auth })
    : await window.electronAPI.sseStart({ id: connId, url, headers, network: wire.network, auth: wire.auth, ...(post && { method: 'POST', body: wire.body }) });
  if (!res.ok) failed(tab, res.error);
}

function failed(tab, error) { tab.stream.state = 'closed'; tab.stream.events.unshift({ dir: 'sys', error: true, at: Date.now(), data: error }); onChange(tab, true); }

async function connectWs(tab, opts) {
  const res = await window.electronAPI.wsConnect(opts);
  if (!res.ok) failed(tab, res.error);
}

export function stopStream(tab) {
  const st = tab?.stream; if (!st || st.state === 'closed') return;
  if (st.sub && st.kind === 'ws' && st.state === 'open') window.electronAPI.wsSend({ id: st.connId, data: JSON.stringify(endMessage(st.sub)) });
  disconnect(st.kind, st.connId);
}

function disconnect(kind, connId) {
  if (kind === 'ws') window.electronAPI.wsClose({ id: connId }); else window.electronAPI.sseStop(connId);
}

export async function sendWsMessage(loc, tab) {
  const st = tab?.stream;
  if (st?.state !== 'open') return notify('Connect first', 'error');
  const text = resolve(loc.r.ws?.message || '', activeVars(loc.p));
  const res = await window.electronAPI.wsSend({ id: st.connId, data: text });
  if (!res.ok) return notify(res.error, 'error');
  st.events.unshift({ dir: 'out', at: Date.now(), data: text, size: new TextEncoder().encode(text).length });
  onChange(tab, false);
}

export const isStreaming = (tab) => tab?.stream && tab.stream.state !== 'closed';

// Whether the request is sent as a live connection: WebSocket, SSE and GraphQL subscriptions
// (also while one is running and its query is being edited).
export const isLive = (r, tab) => ['ws', 'sse'].includes(kindOf(r)) || isSubscription(r) || (kindOf(r) === 'graphql' && !!isStreaming(tab));
