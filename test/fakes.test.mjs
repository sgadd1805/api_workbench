// Fake services: rules per route in main/mock.js, a service's routes from its own responses, a spec and recorded traffic,
// the project file, copies of a project, and the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const calls = [], running = [];
let hit = () => {}, updates = [];
globalThis.window = { electronAPI: new Proxy({ storageSet() {}, onMockHit: (cb) => { hit = cb; }, mockList: async () => running,
  mockStart: async (o) => { calls.push(['start', o]); return { ok: true, port: o.port || 4567, url: `http://127.0.0.1:${o.port || 4567}${o.basePath}` }; },
  mockUpdate: async (o) => { updates.push(o); return { ok: true }; }, mockStop: async (id) => { calls.push(['stop', id]); return { ok: true }; } }, { get: (t, k) => t[k] || (async () => ({ ok: true })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const el = () => new Proxy(function () {}, { get: (_t, k) => (k === 'querySelectorAll' || k === 'children' ? Object.assign(() => [], { [Symbol.iterator]: [][Symbol.iterator] }) : k === Symbol.toPrimitive ? () => '' : k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : () => null), set: () => true });
globalThis.document ||= { getElementById: (id) => (/^fk-/.test(id) ? null : el()), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: el, body: el(), documentElement: el() };
globalThis.addEventListener ||= () => {}; window.dispatchEvent = () => {};

const mock = createRequire(import.meta.url)('../main/mock.js');
const { DB, S, normalizeDB, flushDB } = await import('../renderer/app/store.js');
const F = await import('../renderer/app/fakes.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { exportNative, importCollection } = await import('../renderer/app/collection.js');
const { buildBackup, restoreBackup } = await import('../renderer/app/backup.js');
const { analyzeSpec } = await import('../renderer/app/openapi/spec.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { fakesPageHtml } = await import('../renderer/app/views/fakes.js');
const { fakesActions, onFakesInput, fakesStatusItem } = await import('../renderer/app/actions/fakes.js');
const schema = JSON.parse(fs.readFileSync(new URL('../docs/api-client.schema.json', import.meta.url)));
Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: {} }); normalizeDB(DB);

const file = () => ({ version: 1, project: { name: 'Shop' },
  fakeServices: [
    { name: 'payments', port: 9101, responses: [{ method: 'GET', path: '/payments/{id}', status: 200, json: { state: 'paid' } }, { method: 'GET', path: '/payments/{id}', status: 503, json: { error: 'later' } }, { method: 'POST', path: '/payments', status: 201, contentType: 'text/plain', body: 'made' }] },
    { name: 'documents', responses: [{ method: 'GET', path: '/docs', status: 204, contentType: 'text/plain' }] }],
  fakeScenarios: [{ name: 'Slow <pay>', rules: [{ service: 'payments', delayMs: 80 }, { service: 'payments', route: 'GET /payments/{id}', answer: '503', first: 1 }, { service: 'documents', answer: 'hang', percent: 50 }] }] });
const apply = () => { DB.projects = []; return applyConfig(structuredClone(file())); };

async function serve(t, opts) {
  const id = `f-${Math.random()}`, hits = [], { url } = await mock.start({ id, ...opts }, (h) => hits.push(h));
  t.after(() => mock.stop(id));
  return { id, hits, get: (path, o = {}) => fetch(url + path, { signal: AbortSignal.timeout(o.wait || 3000), ...o }) };
}
const routes = [{ method: 'GET', path: '/a', responses: { 200: { contentType: 'application/json', body: '{"a":1}' }, 503: { contentType: 'application/json', body: '{"own":true}' } } }, { method: 'GET', path: '/b/{id}', responses: { 200: { contentType: 'text/plain', body: 'b' } } }];
const rule = (x) => F.newRule(x);

test('a rule for one route wins over the one for every other route; a forced status wins over both', async (t) => {
  const { get, hits } = await serve(t, { routes, rules: [rule({ answer: '500' }), rule({ route: 'GET /a', answer: '503' })] });
  const a = await get('/a');
  assert.deepEqual([a.status, await a.text(), a.headers.get('x-mock-fault')], [503, '{"own":true}', 'scenario'], 'the route\'s own body for that status');
  assert.equal((await get('/b/1')).status, 500);
  assert.equal((await get('/b/1?__status=200')).status, 200);
  assert.equal((await get('/nothing')).status, 404);
  assert.match(hits[0].note, /^fault: scenario/);
});

test('empty body, dropped connection, no answer', async (t) => {
  const { id, get, hits } = await serve(t, { routes, rules: [rule({ route: 'GET /a', answer: 'empty' }), rule({ answer: 'drop' })] });
  const a = await get('/a');
  assert.deepEqual([a.status, await a.text(), a.headers.get('content-type')], [200, '', 'application/json']);
  await assert.rejects(get('/b/1'));
  mock.update({ id, rules: [rule({ answer: 'hang' })] });
  await assert.rejects(get('/a', { wait: 150 }), { name: 'TimeoutError' });
  assert.deepEqual(hits.map((h) => h.status), [200, 'dropped', 'hung']);
});

test('only the first calls to each address, until reset; a delay; a share of calls', async (t) => {
  const { id, get, hits } = await serve(t, { routes, rules: [rule({ route: 'GET /b/{id}', answer: '503', first: 1 }), rule({ route: 'GET /a', delayMs: 120 })], random: () => 0.4 });
  const code = async (p) => (await get(p)).status;
  assert.deepEqual([await code('/b/1'), await code('/b/1'), await code('/b/2')], [503, 200, 503]);
  mock.reset(id);
  assert.equal(await code('/b/1'), 503);
  const at = Date.now(); assert.equal(await code('/a'), 200); assert.ok(Date.now() - at >= 110);
  assert.match(hits.at(-1).note, /120 ms slower/);
  mock.update({ id, rules: [rule({ answer: '500', percent: 40 })] }); assert.equal(await code('/a'), 200);
  mock.update({ id, rules: [rule({ answer: '500', percent: 41 })] }); assert.equal(await code('/a'), 500);
});

test('a status or content type Node refuses doesn\'t end the app', async (t) => {
  const { get } = await serve(t, { routes: [{ method: 'GET', path: '/x', responses: { 200: { contentType: 'text/plain\nx: y', body: 'x' } } }, { method: 'GET', path: '/y', responses: { 200: { contentType: null, body: null } } }] });
  assert.equal((await get('/x')).status, 500);
  assert.equal((await get('/y?__status=999')).status, 200);
  assert.equal((await get('/y')).status, 200);
});

test('routes: own responses first, the spec for the rest', () => {
  const ok = (example) => ({ content: { 'application/json': { schema: { type: 'object' }, example } } });
  const spec = analyzeSpec({ openapi: '3.0.0', info: {}, servers: [{ url: '/api' }], paths: { '/a': { get: { responses: { 200: ok({ from: 'spec' }), 409: ok({ why: 'spec' }) } } }, '/b': { get: { responses: { 200: ok({}) } } } } });
  const s = F.newService({ routes: [F.newRoute({ path: 'a?x=1', status: 202, body: '{"mine":1}' }), F.newRoute({ path: '/a', status: 202, body: 'later one' })] });
  const [a, b] = F.serviceRoutes(s, spec);
  assert.deepEqual([a.path, a.defaultCode, a.responses[202].body, JSON.parse(a.responses[409].body), b.path], ['/a', '202', '{"mine":1}', { why: 'spec' }, '/b']);
  assert.equal(F.basePathOf(spec), '/api'); assert.equal(F.serviceRoutes(s).length, 1);
});

test('recorded traffic: text responses, the latest status first, without headers or binaries', () => {
  const x = (status, body, more) => ({ method: 'GET', url: 'https://pay.test/p/12', status, responseHeaders: { 'content-type': 'application/json', 'x-token': 'secret' }, response: { body }, ...more });
  const { routes: r, skipped } = F.routesFromTraffic([x(200, '{"n":2}'), x(503, 'down'), x(200, '{"n":1}'), x(200, '', { url: 'https://pay.test/logo', response: { binary: true, bodyBase64: 'AA==' } })], 'pay.test');
  assert.deepEqual(r.map((y) => [y.path, y.status, y.body]), [['/p/{id}', 200, '{"n":2}'], ['/p/{id}', 503, 'down']]); assert.equal(skipped, 1);
  assert.doesNotMatch(JSON.stringify(r), /secret/);
});

test('project file: applies, exports the same, is valid; mistakes are named', () => {
  assert.deepEqual(validateSchema(schema, file(), { root: schema }), []);
  const { project: p, warnings } = apply(); assert.deepEqual(warnings, []);
  const out = exportConfig(p);
  assert.deepEqual(out.config.fakeServices, file().fakeServices); assert.deepEqual(out.config.fakeScenarios, file().fakeScenarios);
  assert.match(out.warnings.join(), /no real data/); assert.deepEqual(validateSchema(schema, out.config, { root: schema }), []);
  const bad = applyConfig({ version: 1, fakeServices: [{ name: 'x', port: 99999, spec: 'none.yaml', responses: [{ path: '/a', status: 99 }] }], fakeScenarios: [{ name: 'y', rules: [{ service: 'nope', answer: 'explode' }] }] }, { project: p, codeFolder: '/c' });
  assert.equal(bad.warnings.length, 5, bad.warnings.join('\n'));
  assert.equal(exportConfig(applyConfig({ version: 1, project: { name: 'Plain' } }).project).config.fakeServices, undefined);
});

test('copies of a project get their own service ids, and the rules follow', () => {
  const { project: p } = apply(); p.fakes.active = p.fakes.scenarios[0].id;
  const same = (q) => { assert.notEqual(q.fakes.services[0].id, p.fakes.services[0].id); assert.equal(q.fakes.active, q.fakes.scenarios[0].id); assert.deepEqual(q.fakes.scenarios[0].rules.map((r) => q.fakes.services.findIndex((s) => s.id === r.serviceId)), [0, 0, 1]); };
  same(importCollection(exportNative(p)));
  restoreBackup(buildBackup(), { projects: [p.id], sameName: 'keep' });
  same(DB.projects.find((x) => x.id !== p.id));
});

test('the page: start, edits reach the running service, hits, and a deleted project stops it', async () => {
  const { project: p } = apply(); S.projectId = p.id; const [pay] = p.fakes.services; p.fakes.active = p.fakes.scenarios[0].id;
  pay.name = '<pay>';
  await fakesActions['fakes-start']({ id: pay.id });
  const [, sent] = calls.find(([k]) => k === 'start');
  assert.deepEqual([sent.port, sent.rules.length, sent.routes.length], [9101, 2, 2]);
  let html = fakesPageHtml();
  assert.match(html, /http:\/\/127\.0\.0\.1:9101/); assert.match(html, /&lt;pay&gt;/); assert.doesNotMatch(html, /<pay>/); assert.match(html, /Slow &lt;pay&gt;/);
  assert.match(fakesStatusItem(), /1 fake service · Slow &lt;pay&gt;/);
  updates = [];
  onFakesInput({ id: `fk-route-${pay.routes[0].id}-body`, value: '{"new":1}' }); flushDB();
  assert.deepEqual([updates.length, updates[0].rules], [1, undefined], 'unchanged rules aren\'t sent, so the counts go on'); assert.match(JSON.stringify(updates[0].routes), /new/);
  onFakesInput({ id: 'fk-rule-0-delayMs', value: '99999999' }); flushDB(); assert.equal(updates[1].rules[0].delayMs, 600000);
  hit({ id: `fake:${pay.id}`, at: 1, method: 'GET', url: '/<x>', status: 503, ms: 2, note: 'fault: scenario' }); assert.match(fakesPageHtml(), /\/&lt;x&gt;/);
  p.fakes.scenarios[0].rules[1].route = 'GET /gone'; assert.match(fakesPageHtml(), /has no route GET \/gone/);
  updates = []; pay.spec = '/not/loaded.yaml'; pay.routes = []; flushDB(); assert.ok(updates.every((u) => !u.routes), 'a spec that isn\'t loaded doesn\'t empty the service');
  DB.projects = []; flushDB();
  assert.deepEqual(calls.at(-1), ['stop', `fake:${pay.id}`]); assert.equal(fakesStatusItem(), '');
});
