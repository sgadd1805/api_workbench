// GraphQL subscriptions (renderer/app/subscriptions.js) end to end: the renderer's side talking through
// main/protocols.js to local servers for both WebSocket subprotocols and Server-Sent Events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const main = require('../main/protocols.js');
const { WebSocketServer } = require('ws');

let onStream;
const guard = (fn) => async (arg) => { try { return { ok: true, ...fn(arg) }; } catch (err) { return { ok: false, error: err.message }; } };
globalThis.window = { electronAPI: {
  storageSet() {}, historyAppend() {}, onStreamEvent: (cb) => { onStream = cb; },
  wsConnect: guard(main.wsConnect), wsSend: guard(main.wsSend), wsClose: guard(main.wsClose),
  sseStart: guard(main.sseStart), sseStop: guard((id) => main.sseStop({ id })),
} };
main.setEmitter((channel, e) => onStream(channel === 'ws-event' ? 'ws' : 'sse', e));

const { S, DB, normalizeDB, addProject, addRequest, findReq } = await import('../renderer/app/store.js');
const { setKind, wireStreams, startStream, stopStream, isLive } = await import('../renderer/app/protocols.js');
const { operations, isSubscription } = await import('../renderer/app/subscriptions.js');
const { send } = await import('../renderer/app/http.js');
const { varsUsed } = await import('../renderer/app/runner.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
wireStreams(() => {});

const waitFor = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const listen = async (t, server) => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); }); return `127.0.0.1:${server.address().port}`; };

function request(url, { subscription, query = 'subscription Ticks($to: Int) { tick(to: $to) }', auth } = {}) {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { openTabs: [], activeTab: null } }); normalizeDB(DB);
  const p = addProject('Shop');
  p.envs = [{ id: 'e', name: 'Local', vars: [{ k: 'token', v: 's3cret', on: true }] }]; p.activeEnv = 'e';
  const r = addRequest(p); r.url = url; setKind(r, 'graphql');
  r.graphql = { query, variables: '{"to": 2}', ...(subscription && { subscription }) };
  if (auth) r.auth = auth;
  const tab = { id: r.id }; S.tabs = [tab];
  return { loc: findReq(r.id), tab, r, p };
}

// A WebSocket GraphQL server for one subprotocol. seen: every message it got, and the handshakes.
async function wsServer(t, protocol, onMessage) {
  const server = http.createServer(), seen = [], handshakes = [];
  const wss = new WebSocketServer({ server, handleProtocols: (offered) => (offered.has(protocol) ? protocol : false) });
  wss.on('connection', (ws, req) => {
    handshakes.push({ url: req.url, headers: req.headers });
    ws.on('message', (raw) => { const m = JSON.parse(raw); seen.push(m); onMessage(m, (x) => ws.send(JSON.stringify(x)), ws); });
  });
  return { host: await listen(t, server), seen, handshakes, wss };
}
const inbound = (tab) => tab.stream.events.filter((e) => e.dir === 'in').map((e) => JSON.parse(e.data)).reverse();
const notes = (tab) => tab.stream.events.filter((e) => e.dir === 'sys').map((e) => e.data).join('\n');

test('operations: comments, strings, nested fields and fragments are not operations', () => {
  assert.deepEqual(operations('# subscription X\nquery A { subscription { id } }\nfragment subscription on T { id }\nsubscription B($a: In = { query: "}" }) { x }'),
    [{ kind: 'query', name: 'A' }, { kind: 'subscription', name: 'B' }]);
  const r = (query, more) => ({ kind: 'graphql', graphql: { query, ...more } });
  assert.equal(isSubscription(r('subscription { x }')), true);
  assert.equal(isSubscription(r('{ subscription }')), false);
  assert.equal(isSubscription(r('query A { x } subscription B { y }', { operationName: 'B' })), true);
  assert.equal(isSubscription({ kind: 'ws', graphql: { query: 'subscription { x }' } }), false);
});

test('graphql-transport-ws: signs in, streams results, answers pings, and completes when stopped', async (t) => {
  const s = await wsServer(t, 'graphql-transport-ws', (m, reply) => {
    if (m.type === 'connection_init') reply({ type: 'connection_ack' });
    if (m.type === 'subscribe') { reply({ type: 'ping' }); reply({ id: m.id, type: 'next', payload: { data: { tick: 1 } } }); reply({ id: m.id, type: 'next', payload: { data: null, errors: [{ message: 'late' }] } }); }
  });
  const { loc, tab } = request(`http://${s.host}/graphql`, { auth: { type: 'bearer', token: '{{token}}' } });
  await startStream(loc, tab);
  await waitFor(() => inbound(tab).length === 2 && s.seen.some((m) => m.type === 'pong'));
  assert.equal(tab.stream.state, 'open');
  assert.equal(s.handshakes[0].headers.authorization, 'Bearer s3cret');
  assert.deepEqual(s.seen[0], { type: 'connection_init', payload: { Authorization: 'Bearer s3cret' } });
  assert.deepEqual(s.seen[1], { id: '1', type: 'subscribe', payload: { query: 'subscription Ticks($to: Int) { tick(to: $to) }', variables: { to: 2 } } });
  assert.deepEqual(inbound(tab)[0], { data: { tick: 1 } });
  assert.equal(tab.stream.events.find((e) => e.dir === 'in').error, true); // the newest has errors
  assert.equal(notes(tab).includes('s3cret'), false);
  stopStream(tab);
  await waitFor(() => tab.stream.state === 'closed' && s.seen.at(-1).type === 'complete');
});

test('the older graphql-ws protocol, with its own URL and connection parameters', async (t) => {
  const s = await wsServer(t, 'graphql-ws', (m, reply) => {
    if (m.type === 'connection_init') { reply({ type: 'connection_ack' }); reply({ type: 'ka' }); }
    if (m.type === 'start') { reply({ id: m.id, type: 'data', payload: { data: { tick: 1 } } }); reply({ id: m.id, type: 'complete' }); }
  });
  const { loc, tab, r } = request('http://127.0.0.1:1/graphql', { subscription: { over: 'ws', url: `ws://${s.host}/subscriptions`, params: '{"authToken": "{{token}}"}' } });
  await startStream(loc, tab);
  await waitFor(() => tab.stream.state === 'closed');
  assert.equal(s.handshakes[0].url, '/subscriptions');
  assert.deepEqual(s.seen.map((m) => m.type), ['connection_init', 'start']);
  assert.deepEqual(s.seen[0].payload, { authToken: 's3cret' });
  assert.deepEqual(inbound(tab), [{ data: { tick: 1 } }]);
  assert.match(notes(tab), /server completed/);
  assert.equal(r.url, 'http://127.0.0.1:1/graphql');
  assert.deepEqual(varsUsed(r), ['token']);
});

test('an older server that accepts the wrong protocol and hangs up is tried again', async (t) => {
  const server = http.createServer(), wss = new WebSocketServer({ server }); // no handleProtocols: takes the first offered
  wss.on('connection', (ws) => {
    if (ws.protocol !== 'graphql-ws') return ws.close(1002);
    ws.on('message', (raw) => { const m = JSON.parse(raw); ws.send(JSON.stringify(m.type === 'connection_init' ? { type: 'connection_ack' } : { id: m.id, type: 'data', payload: { data: { tick: 1 } } })); });
  });
  const { loc, tab } = request(`ws://${await listen(t, server)}/`);
  await startStream(loc, tab);
  await waitFor(() => inbound(tab).length);
  assert.equal(tab.stream.state, 'open');
  assert.match(notes(tab), /trying the older graphql-ws/);
  stopStream(tab);
  await waitFor(() => tab.stream.state === 'closed');
});

test('refusals are shown, and the connection closes', async (t) => {
  const s = await wsServer(t, 'graphql-transport-ws', (m, reply, ws) => {
    if (m.type === 'connection_init') { if (m.payload?.bad) ws.close(4403, 'Forbidden'); else reply({ type: 'connection_ack' }); }
    if (m.type === 'subscribe') reply({ id: m.id, type: 'error', payload: [{ message: 'No field "tick"' }] });
  });
  const a = request(`ws://${s.host}/`);
  await startStream(a.loc, a.tab);
  await waitFor(() => a.tab.stream.state === 'closed');
  assert.match(notes(a.tab), /refused the subscription: No field "tick"/);
  const b = request(`ws://${s.host}/`, { subscription: { over: 'ws', params: '{"bad": true}' } });
  await startStream(b.loc, b.tab);
  await waitFor(() => b.tab.stream.state === 'closed');
  assert.match(notes(b.tab), /Closed \(4403: Forbidden\)/);
});

test('Server-Sent Events: posts the operation and streams results', async (t) => {
  let got;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      got = { method: req.method, type: req.headers['content-type'], accept: req.headers.accept, body: JSON.parse(body) };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(':\n\nevent: next\ndata: {"data":{"tick":1}}\n\n');
      res.end('event: complete\ndata: \n\n');
    });
  });
  const { loc, tab } = request(`http://${await listen(t, server)}/graphql/stream`, { subscription: { over: 'sse' } });
  await startStream(loc, tab);
  await waitFor(() => tab.stream.state === 'closed');
  assert.deepEqual([got.method, got.type, got.accept, got.body.variables], ['POST', 'application/json', 'text/event-stream', { to: 2 }]);
  assert.deepEqual(inbound(tab), [{ data: { tick: 1 } }]);
  assert.match(notes(tab), /server completed/);
});

test('closing the tab disconnects at the next event', async (t) => {
  let timer;
  const s = await wsServer(t, 'graphql-transport-ws', (m, reply) => {
    if (m.type === 'connection_init') reply({ type: 'connection_ack' });
    if (m.type === 'subscribe') timer = setInterval(() => reply({ id: m.id, type: 'next', payload: { data: {} } }), 10);
  });
  t.after(() => clearInterval(timer));
  const { loc, tab } = request(`ws://${s.host}/`);
  await startStream(loc, tab);
  await waitFor(() => inbound(tab).length);
  S.tabs = [];
  await waitFor(() => s.wss.clients.size === 0);
});

test('runs refuse subscriptions, and a running one stays live while its query is edited', async () => {
  const { loc, tab, r } = request('http://127.0.0.1:1/');
  assert.match((await send(loc)).error, /GraphQL subscription/);
  r.graphql.query = '{ x }';
  assert.equal(isLive(r, tab), false);
  tab.stream = { state: 'open' };
  assert.equal(isLive(r, tab), true);
});

test('api-client.json keeps the subscription settings', async () => {
  const { p, r } = request('https://api.test/graphql', { subscription: { over: 'sse', url: 'https://api.test/stream', params: '{"a": 1}' } });
  const out = exportConfig(p);
  const entry = out.config.projects?.[0]?.requests[0] ?? out.config.requests[0];
  assert.deepEqual(entry.graphql.subscription, { over: 'sse', url: 'https://api.test/stream', connectionParams: { a: 1 } });
  r.graphql.subscription.params = '{"authToken": "abc", "Authorization": "Bearer {{token}}", "tenant": "eu"}';
  const again = exportConfig(p);
  assert.match(JSON.stringify(again.config), /"connectionParams":\{"authToken":"","Authorization":"Bearer \{\{token\}\}","tenant":"eu"\}/);
  assert.match(again.warnings.join(), /literal authToken/);
  r.graphql.subscription = undefined;
  applyConfig(out.config, { codeFolder: '/tmp', project: p });
  assert.deepEqual(p.requests[0].graphql.subscription, { over: 'sse', url: 'https://api.test/stream', params: '{\n  "a": 1\n}' });
});
