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
const { fakesActions, onFakesInput, onFakesChange, fakesStatusItem } = await import('../renderer/app/actions/fakes.js');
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

const c = (from, name, op, value = '') => ({ from, name, op, value });
const post = (body, headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('conditions: each part of a request and each comparison', async (t) => {
  const pay = { method: 'POST', path: '/c/{id}/pay', responses: { 200: { contentType: 'text/plain', body: 'usual' } } }, { id, get } = await serve(t, { routes: [pay] });
  const fits = async (when, path = '/c/a%20b/pay?q=1&q=2', req = post({ n: 5, who: { id: 'x1' }, ok: true, none: null, items: [{ id: 1 }, { id: 2 }] }, { 'X-Tenant': 'acme' })) => { mock.update({ id, rules: [rule({ answer: '503', when: [].concat(when) })] }); return (await get(path, req)).status === 503; };
  const yes = [c('path', 'id', 'is', 'a b'), c('query', 'q', 'is', '2'), c('header', 'x-tenant', 'is', 'acme'), c('body', 'who.id', 'is', 'x1'), c('body', '$.items[1].id', 'is', '2'), c('body', 'items[*].id', 'in', '9, 2'), c('body', 'ok', 'is', 'true'), c('body', 'none', 'there'),
    c('body', 'n', 'more', '4'), c('body', 'n', 'less', '5.5'), c('body', 'who.id', 'matches', '^x\\d$'), c('body', 'who.id', 'not', 'x2'), c('body', 'nope', 'missing'), c('text', '', 'contains', '"who"'), [c('query', 'q', 'there'), c('path', 'id', 'contains', 'b')]];
  const no = [c('path', 'other', 'is', 'a b'), c('query', 'q', 'not', '1'), c('header', 'x-other', 'there'), c('body', 'n', 'more', '5'), c('body', 'who.id', 'more', '1'), c('body', 'n', 'in', '55, 6'), c('body', 'who.id', 'matches', '('), c('body', 'toString', 'there'), c('body', '', 'missing'), c('path', 'id', 'not', ''), c('path', 'id', 'odd', 'x'), [c('query', 'q', 'there'), c('query', 'z', 'there')]];
  for (const w of yes) assert.equal(await fits(w), true, JSON.stringify(w));
  for (const w of no) assert.equal(await fits(w), false, JSON.stringify(w));
  assert.equal(await fits(c('body', 'a', 'is', '1 2'), '/c/1/pay', post('a=1+2', { 'content-type': 'application/x-www-form-urlencoded' })), true);
  assert.equal(await fits(c('body', 'a', 'there'), '/c/1/pay', post('not json')), false);
  assert.equal(await fits(c('path', 'id', 'is', '%zz'), '/c/%zz/pay'), true);
});

test('conditions in a scenario: one customer fails, others don\'t; the line without any is for the rest; first calls count per line', async (t) => {
  const on = (v, x) => rule({ route: 'GET /b/{id}', when: [c('path', 'id', 'is', v)], ...x }), { id, get, hits } = await serve(t, { routes, rules: F.rulesFor({ rules: [rule({ serviceId: 's', answer: '500' }), on('2', { serviceId: 's', answer: '503' })] }, 's') });
  const code = async (p) => (await get(p)).status;
  assert.deepEqual([await code('/b/1'), await code('/b/2'), await code('/a')], [200, 503, 500], 'a route with a line of its own isn\'t "every other route"');
  assert.equal(hits[1].note, 'fault: scenario, because id is 2');
  mock.update({ id, rules: [rule({ route: 'GET /b/{id}', answer: '500' }), on('2', { answer: '503', first: 1 }), on('3', { answer: '404' })] });
  assert.deepEqual([await code('/b/1'), await code('/b/2'), await code('/b/2'), await code('/b/3')], [500, 503, 200, 404]);
});

test('conditions on responses: the first that fits, else the one without, else the spec\'s, else a 404', async (t) => {
  const r = (body, x) => F.newRoute({ path: '/b/{id}', contentType: 'text/plain', body, ...x }), on = (...v) => [c('path', 'id', 'in', v.join())];
  const s = F.newService({ routes: [r('gold', { when: on(7, 9) }), r('usual'), r('late', { when: on(9) }), r('down', { status: 503 }), r('down for 7', { status: 503, when: on(7, 8) })] });
  const { id, get, hits } = await serve(t, { routes: F.serviceRoutes(s) }), body = async (p) => { const x = await get(p); return `${x.status} ${await x.text()}`; };
  assert.deepEqual([await body('/b/1'), await body('/b/7'), await body('/b/9'), await body('/b/8')], ['200 usual', '200 gold', '200 gold', '503 down for 7']);
  assert.equal(hits[1].note, 'response chosen because id is one of 7,9');
  mock.update({ id, rules: [rule({ answer: '503' })] });
  assert.deepEqual([await body('/b/1'), await body('/b/7')], ['503 down', '503 down for 7'], 'the scenario\'s status, with the body that fits');
  s.routes = [s.routes[0]]; mock.update({ id, rules: [], routes: F.serviceRoutes(s) });
  assert.match(await body('/b/1'), /^404 .*None of the conditions/); assert.equal(await body('/b/7'), '200 gold');
  const spec = analyzeSpec({ openapi: '3.0.0', info: {}, paths: { '/b/{id}': { get: { responses: { 200: { content: { 'application/json': { example: { from: 'spec' } } } } } } } } });
  mock.update({ id, routes: F.serviceRoutes(s, spec) }); assert.match(await body('/b/1'), /^200 .*spec/s); assert.equal(await body('/b/7'), '200 gold');
});

test('conditions in a project file: kept both ways; a wrong one is named and fits no request', () => {
  const f = file(); f.fakeServices[0].responses[0].when = [c('path', 'id', 'in', '1, 2')]; f.fakeScenarios[0].rules[1].when = [{ from: 'header', name: 'X-A', op: 'there' }, { from: 'text', op: 'contains', value: 'x' }];
  assert.deepEqual(validateSchema(schema, f, { root: schema }), []);
  DB.projects = []; const { project: p, warnings } = applyConfig(structuredClone(f)); assert.deepEqual(warnings, []);
  const out = exportConfig(p).config; assert.deepEqual([out.fakeServices, out.fakeScenarios], [f.fakeServices, f.fakeScenarios]);
  f.fakeServices[0].responses[0].when = [c('path', 'nope', 'is', '1')]; f.fakeScenarios[0].rules[1].when = [{ from: 'cookie', value: 1 }];
  DB.projects = []; const bad = applyConfig(structuredClone(f)); assert.equal(bad.warnings.length, 2, bad.warnings.join('\n'));
  assert.equal(bad.project.fakes.scenarios[0].rules[1].when.length, 1);
});

test('conditions on the page: add, fill in, what\'s missing, remove', () => {
  const { project: p } = apply(); S.projectId = p.id; p.fakes.active = p.fakes.scenarios[0].id; const r = p.fakes.scenarios[0].rules[1], route = p.fakes.services[0].routes[2];
  delete r.when; // saved before conditions
  assert.match(fakesPageHtml(), /Only when…/);
  fakesActions['fakes-when-add']({ at: 'rule-1' }); assert.deepEqual(r.when, [c('path', 'id', 'is')]); assert.match(fakesPageHtml(), /Fill in the value/);
  onFakesInput({ id: 'fk-rule-1-when-0-value', value: ' <2> ' }); assert.equal(r.when[0].value, '<2>'); assert.doesNotMatch(fakesPageHtml(), /Fill in the value|<2>/);
  fakesActions['fakes-when-add']({ at: `route-${route.id}` }); assert.equal(route.when[0].from, 'body');
  onFakesChange({ id: `fk-route-${route.id}-when-0-from`, value: 'header', tagName: 'SELECT' }); onFakesInput({ id: `fk-route-${route.id}-when-0-name`, value: 'X-A' }); onFakesChange({ id: `fk-route-${route.id}-when-0-op`, value: 'there', tagName: 'SELECT' });
  assert.match(fakesPageHtml(), /only when header X-A is there/); assert.equal(route.method, 'POST');
  fakesActions['fakes-when-delete']({ at: 'rule-1', index: '0' }); assert.deepEqual(r.when, []);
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
