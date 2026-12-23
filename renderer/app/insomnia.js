// Reading Insomnia files: v5 (YAML, one collection or environment) and the older v4 / v3 export (JSON or YAML, possibly
// several collections). Each collection becomes a new project by way of postman.js (see importing.js).
import { b64utf8 } from './http.js';
import { buildProject, grpcTarget, localVariables, mapStrings, newReport, OWN_FIELDS, withDefaultScheme, withParams } from './importing.js';
import { note, text } from './postman.js';

const V5 = /^(\w+)\.insomnia\.rest\/5/;
const v5Kind = (data) => (typeof data?.type === 'string' && V5.exec(data.type)?.[1]) || '';
const isV4 = (data) => data?._type === 'export' && Array.isArray(data.resources);
export const isInsomniaCollection = (data) => ['collection', 'spec'].includes(v5Kind(data)) || (isV4(data) && data.__export_format >= 3);
export const isInsomniaEnvironment = (data) => v5Kind(data) === 'environment';
// Why an Insomnia file can't be read → string | ''
export function insomniaProblem(data) {
  if (isV4(data) || (data?.__export_format && data.__export_format < 3)) return 'This is an old Insomnia export. Import it into a current Insomnia, export it from there and import that file';
  return v5Kind(data) ? `This Insomnia file holds "${v5Kind(data)}" data, not a collection or an environment` : '';
}

const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const row = (x) => ({ name: text(x.name), value: text(x.value), on: !x.disabled, description: text(x.description) });
const toPostman = (x) => ({ key: x.name, value: x.value, disabled: !x.on, description: x.description });

// ---- both formats → one: Node = { kind: 'folder' | 'http' | 'ws' | 'grpc' | 'other', id, name, … }
const KIND_OF_ID = [[/^(ws-req|websocket)/, 'ws'], [/^greq/, 'grpc'], [/^(socketio|socket-io)/, 'other']];
function nodeFromV5(x) {
  const common = { id: text(x.meta?.id), name: text(x.name), description: text(x.meta?.description), auth: x.authentication, headers: list(x.headers).map(row), scripts: { pre: text(x.scripts?.preRequest), post: text(x.scripts?.afterResponse) } };
  if (Array.isArray(x.children)) return { ...common, kind: 'folder', env: x.environment, children: list(x.children).map(nodeFromV5) };
  const kind = KIND_OF_ID.find(([re]) => re.test(common.id))?.[1] || ('protoMethodName' in x || 'reflectionApi' in x ? 'grpc' : 'eventListeners' in x ? 'other' : /^wss?:/i.test(x.url) && !x.method ? 'ws' : 'http');
  return { ...common, kind, method: x.method, url: x.url, params: list(x.parameters).map(row), pathParams: list(x.pathParameters).map(row), body: x.body, settings: x.settings || {},
    rpc: x.protoMethodName, metadata: list(x.metadata).map(row), messages: [].concat(x.payloads ?? x.payload ?? []).filter(Boolean) };
}
const KIND_OF_TYPE = { request_group: 'folder', request: 'http', websocket_request: 'ws', grpc_request: 'grpc', socketio_request: 'other' };
function nodeFromV4(x, childrenOf) {
  const kind = KIND_OF_TYPE[x._type], follow = x.settingFollowRedirects;
  const common = { kind, id: x._id, name: text(x.name), description: text(x.description), auth: x.authentication, headers: list(x.headers).map(row), scripts: { pre: text(x.preRequestScript), post: text(x.afterResponseScript) } };
  const inside = childrenOf(x._id);
  if (kind === 'folder') return { ...common, env: x.environment, children: inside.filter((c) => KIND_OF_TYPE[c._type]).map((c) => nodeFromV4(c, childrenOf)) };
  return { ...common, method: x.method, url: x.url, params: list(x.parameters).map(row), pathParams: list(x.pathParameters).map(row), body: x.body,
    settings: { followRedirects: follow, renderRequestBody: x.settingDisableRenderRequestBody ? false : undefined, cookies: { send: x.settingSendCookies, store: x.settingStoreCookies } },
    rpc: x.protoMethodName, metadata: list(x.metadata).map(row), messages: inside.filter((c) => c._type === 'websocket_payload') };
}

// Environment data is a JSON object; {{ _.a.b }} reads inside it, so nested values become variables named "a.b".
function flatten(data, prefix = '') {
  return Object.entries(data || {}).flatMap(([k, v]) => (v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, text(v)]]));
}
const environmentOf = (e) => {
  const pairs = list(e?.kvPairData), secret = new Set([...list(e?.confidentialKeys), ...pairs.filter((x) => x.type === 'secret').map((x) => x.name)]);
  return { name: text(e?.name), id: e?._id || e?.meta?.id,
    vars: [...flatten(e?.data), ...pairs.filter((x) => x.enabled === false).map((x) => [x.name, text(x.value), true])]
      .map(([key, value, off]) => ({ key, value, enabled: !off, ...((secret.has(key) || secret.has(key.split('.')[0])) && { type: 'secret' }) })) };
};
// A sub-environment has the base's variables too, unless it sets them itself.
const overlay = (base, sub) => [...base.filter((b) => !sub.some((v) => v.key === b.key)), ...sub];

// → [{ name, nodes, base, subs, left: [[text, where]] }]
function collectionsOf(data) {
  if (!isV4(data)) {
    const left = [];
    if (list(data.cookieJar?.cookies).length) left.push(['Saved cookies']);
    if (data.spec?.contents || data.spec?.file) left.push(['The API design document. Export it from Insomnia as OpenAPI and add it under Specs']);
    if (list(data.testSuites).length) left.push(['Test suites (unit tests)']);
    if (list(data.certificates).length || data.caCertificate) left.push(['Client certificates. Here they are set per environment, under Network']);
    return [{ name: text(data.name), description: text(data.meta?.description), nodes: list(data.collection).map(nodeFromV5), base: environmentOf(data.environments), subs: list(data.environments?.subEnvironments).map(environmentOf), left }];
  }
  const resources = list(data.resources), inside = new Map();
  for (const x of resources) { if (!inside.has(x.parentId)) inside.set(x.parentId, []); inside.get(x.parentId).push(x); }
  const childrenOf = (id) => (inside.get(id) || []).sort((a, b) => (a.metaSortKey ?? 0) - (b.metaSortKey ?? 0));
  return resources.filter((x) => x._type === 'workspace').map((ws) => {
    const mine = childrenOf(ws._id), base = mine.find((x) => x._type === 'environment'), of = (type) => mine.filter((x) => x._type === type), left = [];
    if (of('cookie_jar').some((x) => list(x.cookies).length)) left.push(['Saved cookies']);
    if (of('api_spec').some((x) => text(x.contents).trim())) left.push(['The API design document. Export it from Insomnia as OpenAPI and add it under Specs']);
    if (of('unit_test_suite').length) left.push(['Test suites (unit tests)']);
    if (of('client_certificate').length || of('ca_certificate').length) left.push(['Client certificates. Here they are set per environment, under Network']);
    return { name: text(ws.name), description: text(ws.description), scope: ws.scope, nodes: mine.filter((x) => KIND_OF_TYPE[x._type]).map((x) => nodeFromV4(x, childrenOf)),
      base: environmentOf(base), subs: base ? childrenOf(base._id).filter((x) => x._type === 'environment').map(environmentOf) : [], left };
  });
}

// ---- {{ _.name }} and {% tag %} → this app's {{name}}
const tagArgs = (s) => [...s.matchAll(/'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|([^,\s]+)/g)].map((m) => {
  const v = (m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, '$1'), b64 = /^b64::(.*)::46b$/.exec(v);
  if (!b64) return v;
  try { return new TextDecoder().decode(Uint8Array.from(atob(b64[1]), (c) => c.charCodeAt(0))); } catch { return v; }
});
// '$.data.items[0].id' → 'data.items.0.id'; null for JSONPath that an extract rule can't do
function extractPath(filter) {
  const path = filter.trim().replace(/^\$\.?/, '').replace(/\[(?:'([^']+)'|"([^"]+)"|(\d+))\]/g, (_m, a, b, c) => `.${a ?? b ?? c}`).replace(/^\./, '');
  return /^[\w$-]+(\.[\w$-]+)*$/.test(path) ? path : null;
}

function templates(report, names) {
  const chains = new Map(); // request id → its extract rules, filled in as other requests turn out to need them
  const chainOf = (id) => { if (!chains.has(id)) chains.set(id, []); return chains.get(id); };
  const taken = new Set();
  const fromResponse = ([field, id, filter = ''], where) => {
    const source = names.get(id);
    const path = !source ? null : field === 'header' ? (/^[\w-]+$/.test(filter) ? `header.${filter}` : null) : field === 'body' ? extractPath(filter) : null;
    if (!path) return null;
    const had = chainOf(id).find((x) => x.k === path);
    if (!had) {
      const base = `${source}_${path.split('.').pop()}`.replace(/[^\w]+/g, '_').replace(/^_+/, '').toLowerCase();
      let v = base;
      for (let n = 2; taken.has(v); n++) v = `${base}_${n}`;
      taken.add(v);
      chainOf(id).push({ k: path, v, on: true });
    }
    note(report.check, "Values read from another request's response became an Extract rule on that request. Send it first, so that the variable is filled in", `${where} (from ${source})`);
    return `{{${(had || chainOf(id).at(-1)).v}}}`;
  };
  const tag = (whole, name, rest, where) => {
    const args = tagArgs(rest);
    if (name === 'uuid') return '{{$uuid}}';
    if (name === 'now' || name === 'timestamp') { const v = { unix: '{{$timestamp}}', seconds: '{{$timestamp}}', millis: '{{$timestampMs}}', ms: '{{$timestampMs}}', 'iso-8601': '{{$isoNow}}' }[args[0] || 'iso-8601']; if (v) return v; }
    if (name === 'faker' && /^\w+$/.test(args[0] || '')) return `{{$${args[0]}}}`;
    if (name === 'base64' && args[0] === 'encode' && args[1] === 'normal' && args.length === 3 && !/[{%]/.test(args[2])) return b64utf8(args[2]);
    if (name === 'response') { const v = fromResponse(args, where); if (v) return v; }
    note(report.left, `Insomnia's "${name}" template tag. It is sent as written, so put a value or a variable there`, where);
    return whole;
  };
  const expression = (whole, inner, where) => {
    const path = inner.replace(/^_(?=[.[])/, '').replace(/\[(?:'([^']+)'|"([^"]+)"|(\d+))\]/g, (_m, a, b, c) => `.${a ?? b ?? c}`).replace(/^\./, '');
    if (/^vault\./.test(path)) note(report.left, "Secrets from Insomnia's vault. Add them as secret variables with these names", `{{${path}}}`);
    if (/^\$?[\w-]+(\.[\w-]+)*$/.test(path)) return `{{${path}}}`;
    note(report.left, 'Template expressions with filters or calculations. They are sent as written', where);
    return whole;
  };
  const convert = (s, where) => s.replace(/\{%-?\s*(\w+)\s*([\s\S]*?)\s*-?%\}/g, (m, name, rest) => tag(m, name, rest, where))
    .replace(/\{\{-?\s*([^{}]+?)\s*-?\}\}/g, (m, inner) => expression(m, inner, where));
  return { convert, chainOf };
}

// ---- sign-in → Postman's; undefined = not set here, so it comes from the folder above
function authOf(a, report, where) {
  if (!a?.type) return undefined;
  if (a.type === 'none') return { type: 'noauth' };
  if (a.disabled) { note(report.left, 'Sign-in that was turned off', where); return { type: 'noauth' }; }
  const prefix = text(a.prefix).trim(), apikey = (key, value, where_ = 'header') => ({ type: 'apikey', apikey: { key, value, in: where_ } });
  switch (a.type) {
    case 'bearer': return prefix && prefix !== 'Bearer' ? apikey('Authorization', `${prefix} ${text(a.token)}`) : { type: 'bearer', bearer: { token: a.token } };
    case 'singleToken': return apikey('Authorization', text(a.token));
    case 'basic': return { type: 'basic', basic: { username: a.username, password: a.password } };
    case 'apikey': return a.addTo === 'cookie' ? apikey('Cookie', `${text(a.key)}=${text(a.value)}`) : apikey(a.key, a.value, a.addTo === 'queryParams' ? 'query' : 'header');
    case 'digest': return { type: 'digest', digest: { username: a.username, password: a.password } };
    case 'ntlm': return { type: 'ntlm', ntlm: { username: a.username, password: a.password } };
    case 'iam': return { type: 'awsv4', awsv4: { accessKey: a.accessKeyId, secretKey: a.secretAccessKey, sessionToken: a.sessionToken, region: a.region, service: a.service } };
    case 'oauth2': {
      const extra = ['audience', 'resource'].filter((k) => a[k]).map((k) => ({ key: k, value: a[k] }));
      return { type: 'oauth2', oauth2: { grant_type: a.grantType === 'password' ? 'password_credentials' : a.grantType, accessTokenUrl: a.accessTokenUrl, authUrl: a.authorizationUrl, redirect_uri: a.redirectUrl,
        clientId: a.clientId, clientSecret: a.clientSecret, scope: a.scope, state: a.state, username: a.username, password: a.password, accessToken: a.accessToken,
        client_authentication: a.credentialsInBody ? 'body' : 'header', headerPrefix: a.tokenPrefix, tokenRequestParams: extra } };
    }
    default: return { type: a.type };
  }
}

function bodyOf(body, headers, tpl, report, where) {
  if (!body || (body.mimeType == null && body.text == null && !body.fileName && !list(body.params).length)) return undefined;
  const mime = text(body.mimeType).split(';')[0].trim().toLowerCase(), params = list(body.params);
  if (mime === 'application/graphql') {
    let g; try { g = JSON.parse(body.text); } catch { g = { query: text(body.text) }; }
    return { mode: 'graphql', graphql: { query: tpl(text(g.query)), variables: tpl(typeof g.variables === 'object' && g.variables ? JSON.stringify(g.variables, null, 2) : text(g.variables)), operationName: g.operationName } };
  }
  if (mime === 'application/x-www-form-urlencoded') return { mode: 'urlencoded', urlencoded: params.map((x) => toPostman(row(mapStrings(x, tpl)))) };
  if (mime === 'multipart/form-data') {
    return { mode: 'formdata', formdata: params.map((x) => mapStrings(x, tpl)).map((x) => ({ ...toPostman(row(x)), ...(x.type === 'file' ? { type: 'file', src: text(x.fileName) } : { type: 'text' }), ...(typeof x.multiline === 'string' && { contentType: x.multiline }) })) };
  }
  if (body.fileName) return { mode: 'file', file: { src: tpl(text(body.fileName)) } };
  if (params.length) note(report.left, `Fields of "${mime}" bodies`, where);
  if (mime && mime !== 'application/json' && text(body.text) && !headers.some((h) => h.on && h.name.toLowerCase() === 'content-type')) headers.push({ name: 'Content-Type', value: mime, on: true });
  return { mode: 'raw', raw: tpl(text(body.text)), ...(/^application\/(.+\+)?json$/.test(mime) && { options: { raw: { language: 'json' } } }) };
}

function projectOf(c, report) {
  const names = new Map();
  (function name(nodes) { for (const n of nodes) { if (n.kind === 'http') names.set(n.id, n.name || 'request'); if (n.children) name(n.children); } })(c.nodes);
  const { convert, chainOf } = templates(report, names);
  const variables = mapStrings(c.base.vars, (s) => convert(s, 'The base environment'));
  const locals = localVariables(variables);
  for (const [t, where] of c.left) note(report.left, t, where);

  // ctx: what the folders above set: { path, vars, headers }
  const itemOf = (n, ctx) => {
    const path = [...ctx.path, n.name || (n.kind === 'folder' ? 'Folder' : 'Imported')], where = path.join(' / ');
    const convertHere = (s) => convert(s, where);
    const read = [n.scripts.pre, n.scripts.post].join('\n');
    const event = [['prerequest', n.scripts.pre], ['test', n.scripts.post]].filter(([, code]) => code.trim()).map(([listen, exec]) => ({ listen, script: { exec } }));
    if (n.kind === 'folder') {
      const own = flatten(n.env).map(([name, value]) => ({ name, value: convertHere(value) }));
      if (own.length) note(report.check, 'Variables of folders were written into the requests that use them, as there are none like that here', `${where} (${own.map((x) => x.name).join(', ')})`);
      const vars = locals.add(ctx.vars, own, n.name);
      const headers = n.headers.length ? [...ctx.headers.filter((h) => !n.headers.some((x) => x.name.toLowerCase() === h.name.toLowerCase())), ...locals.fill(mapStrings(n.headers, convertHere), vars)] : ctx.headers;
      if (n.headers.length) note(report.check, 'Headers of folders were added to each of their requests', where);
      return { name: n.name, description: n.description, auth: locals.fill(mapStrings(authOf(n.auth, report, where), convertHere), vars), event, item: n.children.map((x) => itemOf(x, { path, vars, headers })) };
    }
    for (const name of ctx.vars.keys()) if (new RegExp(`\\.\\s*get\\s*\\(\\s*['"\`]${name.replace(/[.$]/g, '\\$&')}['"\`]`).test(read)) note(report.check, 'Scripts read a variable of a folder. Those were written into the requests, so set it in the environment for the script', `${where} (${name})`);
    const tpl = (s) => locals.fill(convertHere(s), ctx.vars);
    const own = mapStrings(n.kind === 'grpc' ? n.metadata : n.headers, tpl);
    const headers = [...ctx.headers.filter((h) => !own.some((x) => x.name.toLowerCase() === h.name.toLowerCase())), ...own].filter((h) => h.name);
    const params = mapStrings(n.params || [], tpl);
    let url = withParams(tpl(text(n.url)).trim(), params);
    const mine = {};
    if (n.kind === 'http') mine.chain = chainOf(n.id);
    let body = n.kind === 'http' ? bodyOf(n.body, headers, tpl, report, where) : undefined, method = text(n.method) || 'GET';
    if (n.kind === 'ws' || (n.kind === 'other' && !n.method)) {
      if (n.kind === 'other') { note(report.left, 'Socket.IO requests. They were added as plain WebSocket ones, which Socket.IO servers may refuse', where); url = url.replace(/^http/i, 'ws'); }
      const [first, ...rest] = n.messages;
      if (rest.length) note(report.left, 'WebSocket messages after the first one', `${where} (${rest.length})`);
      url = withDefaultScheme(url.replace(/^http/i, 'ws'), 'ws');
      Object.assign(mine, { kind: 'ws', method: 'GET', ws: { message: tpl(text(first?.value ?? first?.text ?? '')) } });
    } else if (n.kind === 'grpc') {
      note(report.check, "gRPC requests: choose their .proto file. Insomnia's export doesn't have its path", where);
      url = withDefaultScheme(url, 'grpc'); method = 'POST';
      Object.assign(mine, { kind: 'grpc', method, grpc: { protoFile: '', includeDirs: '', ...grpcTarget(n.rpc) }, body: { type: 'json', text: tpl(text(n.body?.text)) || '{}', form: [] } });
    }
    const s = n.settings || {}, follow = s.followRedirects;
    if (s.renderRequestBody === false) note(report.check, 'Bodies that Insomnia sent without filling in variables. Here a {{variable}} in them is filled in', where);
    if (s.cookies?.send === false || s.cookies?.store === false) note(report.left, 'The settings to not send or not store cookies', where);
    return {
      name: n.name || url, description: n.description, event, [OWN_FIELDS]: mine,
      request: { method, header: headers.map(toPostman), body, auth: mapStrings(authOf(n.auth, report, where), tpl),
        url: { raw: url, query: params.filter((x) => !x.on || x.description).map(toPostman), variable: mapStrings(n.pathParams || [], tpl).map((x) => ({ key: x.name, value: x.value })) } },
      protocolProfileBehavior: follow === 'off' || follow === 'on' ? { followRedirects: follow === 'on' } : undefined,
    };
  };
  const item = c.nodes.map((n) => itemOf(n, { path: [], vars: locals.none, headers: [] }));
  const envs = c.subs.map((e) => ({ name: e.name, values: mapStrings(e.vars, (s) => convert(s, `Environment ${e.name}`)) }));
  return buildProject({ info: { name: c.name, description: c.description }, item, variable: variables.map((v) => ({ ...v, disabled: v.enabled === false })) }, { report, envs, baseName: c.base.name || 'Base Environment' });
}

// → [{ project, report }], one for each collection in the file
export function projectsFromInsomnia(data) {
  const all = collectionsOf(data), collections = all.filter((c) => c.nodes.length || (all.length === 1 && c.scope !== 'environment'));
  if (!collections.length) throw new Error('No requests in this Insomnia file');
  const done = collections.map((c) => { const report = newReport('Insomnia'); return { project: projectOf(c, report), report }; });
  for (const c of all) if (!collections.includes(c) && (c.base.vars.length || c.subs.length)) note(done[0].report.left, 'Global environments. Export each from Insomnia as its own file and import that into the project', c.name);
  return done;
}

// An environment file → [{ name, values }] for postman.js addPostmanEnvironment. The first is the one to make active.
export function environmentsFromInsomnia(data, report) {
  const { convert } = templates(report, new Map());
  const base = environmentOf(data.environments), subs = list(data.environments?.subEnvironments).map(environmentOf);
  const all = [...subs.map((e) => ({ name: e.name, values: overlay(base.vars, e.vars) })), { name: subs.length ? base.name : text(data.name) || base.name, values: base.vars }];
  return all.map((e) => ({ ...e, values: mapStrings(e.values, (s) => convert(s, `Environment ${e.name}`)) }));
}
