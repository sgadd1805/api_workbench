// Tests that Claude suggests for a response (renderer/app/suggest.js), on its card (actions/suggest.js, views/suggest.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SandboxWorker } from '../cli/sandbox.mjs';

const { exchangeSections } = createRequire(import.meta.url)('../main/claude.js'), { redactText } = createRequire(import.meta.url)('../main/secrets.js');
const calls = []; let answers = [];
const api = {
  claudeSections: async ({ requestData, responseData, context, options }) => ({ ok: true, sections: exchangeSections(requestData, responseData, context, { ...options, known: [] }) }),
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'job' ? answers.shift()(args) : op === 'clean' ? { ok: true, texts: args.texts.map((x) => redactText(x, [])) } : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.Worker = SandboxWorker; globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject, addRequest, newReq, newTab } = await import('../renderer/app/store.js');
const { suggestOf, withTests, testCode, tryTests } = await import('../renderer/app/suggest.js');
const { suggestActions, onSuggestChange } = await import('../renderer/app/actions/suggest.js');
const { suggestButton, suggestHtml } = await import('../renderer/app/views/suggest.js');
const { composeOf } = await import('../renderer/app/compose.js');
const { runPhase } = await import('../renderer/app/scripts.js');
const { cacheSpec } = await import('../renderer/app/openapi/registry.js');

const BODY = { id: 1042, status: 'PAID', items: [{ quantity: 1, price: 18.5 }, { quantity: 2, price: 12 }], total: 42.5, token: 'tok_verysecretvalue' };
const T = (title, code, keep = true, why = 'why') => ({ title, why, code, keep });
const TESTS = [T('The status is 200 and it answers in under 500 ms', 'response.status === 200 && response.time < 500'), T('The id is the one that was asked for', "request.url.endsWith('/' + body.id)"), T('The total is the sum of the items', 'Math.abs(body.items.reduce((n, i) => n + i.quantity * i.price, 0) - body.total) < 0.005'),
  T('There are exactly 2 items', 'body.items.length === 2', false), T('It is shipped', "body.status === 'SHIPPED'"), T('Broken', 'body..x'), T('Reaches out', "fetch('https://example.com')")];
const act = (n, d = {}) => suggestActions[n](d), jobs = () => calls.filter(([op]) => op === 'job').map(([, a]) => a.text), say = (tests, more = []) => () => ({ ok: true, answer: { tests, more } });
const responseOf = (x = {}) => ({ status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BODY), time: 84, requestData: { method: 'GET', url: 'http://localhost/orders/1042', headers: {}, body: '' }, ...x });
let p, r, res;
beforeEach(() => {
  Object.assign(DB, normalizeDB({ projects: [] })); Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); p = addProject('P'); S.projectId = p.id; S.page = 'request'; r = addRequest(p, null, newReq({ url: 'http://localhost/orders/1042', assertions: ['status < 300'] }));
  cacheSpec('s', { openapi: '3.0.0', info: { title: 'Orders' }, paths: { '/orders/{id}': { get: { summary: 'Order by id', responses: { 200: { description: 'ok' }, 404: { description: 'none' } } } }, '/other': { get: { summary: 'OTHER', responses: {} } } } }); p.specs = [{ id: 's', name: 'orders' }];
  S.req = r; res = responseOf(); S.tabs = [{ ...newTab(r.id), response: res }]; calls.length = 0; answers = [];
});

test('suggests, tries each on this response, and adds the ticked ones when asked', async () => {
  answers = [say(TESTS)]; await act('tests-suggest'); const [sent] = jobs(), s = suggestOf(res);
  assert.match(sent, /"total":42\.5/); assert.match(sent, /GET \/orders\/\{id\}/); assert.match(sent, /status < 300/); assert.doesNotMatch(sent, /verysecretvalue|OTHER/); assert.equal(s.sent, sent);
  // what can't run is gone; what fails here is said to, and isn't ticked
  assert.deepEqual(s.tests.map((t) => [t.on, t.fails]), [[true, false], [true, false], [true, false], [false, false], [false, true]]);
  const html = suggestHtml(res); assert.match(html, /Add 3 tests/); assert.match(html, /Fails on this response/); assert.equal(r.scripts.post, '');
  onSuggestChange({ dataset: { test: '3' }, checked: true }); assert.match(suggestHtml(res), /Add 4 tests/); act('tests-code'); assert.match(suggestHtml(res), /return body\.items\.length === 2;/);
  act('tests-add'); assert.match(suggestHtml(res), /Added 4 tests\. They run after each send/); assert.equal((r.scripts.post.match(/^test\(/gm) || []).length, 4);
  const run = await runPhase({ p, r }, 'post', { request: res.requestData, response: responseOf({ body: JSON.stringify({ ...BODY, total: 40 }) }), vars: {} });
  assert.deepEqual([run.errors, run.tests.map((t) => t.ok)], [[], [true, true, false, true]]);
});
test('next to scripts of Postman and Bruno, a test still fails when it should; none goes in twice', async () => {
  const t = [T('Shipped', "body.status === 'SHIPPED'"), T('Paid', "body.status === 'PAID'")];
  for (const old of ["pm.test('old', () => pm.expect(1).to.equal(1));", "// From Bruno\ntest('old', () => { expect(res.status).to.equal(200); });"]) {
    const { script, added } = withTests(old, t); assert.equal(added, 2); assert.equal(withTests(script, t).added, 0); r.scripts.post = script;
    const run = await runPhase({ p, r }, 'post', { request: res.requestData, response: res, vars: {} }); assert.deepEqual([run.errors, Object.fromEntries(run.tests.map((x) => [x.name, x.ok]))], [[], { old: true, Shipped: false, Paid: true }]);
  }
  assert.doesNotMatch(testCode(T('a', 'response.status === 204')), /json/); assert.equal((await tryTests([T('a', 'response.status === 204')], { request: {}, response: { status: 204, body: '' }, vars: {} }))[0].fails, false);
});
test('nothing found, a failure, stopping, a case of its own, no button without the chat', async () => {
  answers = [say([], [{ title: "An order that doesn't exist: 404", ask: 'GET /orders/{id} for an order that does not exist' }])]; await act('tests-suggest'); assert.match(suggestHtml(res), /nothing worth adding/);
  answers = [() => ({ ok: false, kind: 'x', error: 'made' })]; await act('tests-more', { i: '0' }); assert.match(jobs()[1], /<question>\nGET \/orders\/\{id\} for an order that does not exist/); assert.equal(composeOf().state, 'failed');
  S.page = 'request'; answers = [() => ({ ok: false, kind: 'unreachable', error: 'No answer', unsent: true })]; await act('tests-again'); assert.match(suggestHtml(res), /VPN is connected, then try again\. Nothing was sent/);
  let go; answers = [() => new Promise((ok) => { go = ok; })]; const wait = act('tests-again'); for (let i = 0; i < 200 && !go; i++) await new Promise((ok) => setTimeout(ok, 5)); act('tests-stop'); go(say(TESTS)()); await wait; assert.equal(suggestOf(res).tests.length, 0); assert.match(suggestHtml(res), /Stopped\./);
  assert.match(suggestButton(res), /Suggest tests/); DB.settings.chat.on = false; assert.equal(suggestButton(res) + suggestHtml(res), '');
});
