// A request described in words: what Claude is told (renderer/app/compose.js), how its answer is checked, and the page
// (actions/compose.js, views/compose.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const calls = []; let answers = [], stored = {};
const api = {
  specStoreLoad: async (id) => (stored[id] ? { ok: true, doc: stored[id] } : { ok: false, error: 'gone' }),
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'job' ? answers.shift()(args) : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject, addRequest, newReq, uid } = await import('../renderer/app/store.js');
const { composeOf, specText, baseFor, specsHere } = await import('../renderer/app/compose.js');
const { composeActions, onComposeInput, onComposeKey } = await import('../renderer/app/actions/compose.js');
const { composePageHtml } = await import('../renderer/app/views/compose.js');
const { ensureProjectSpecs } = await import('../renderer/app/openapi/registry.js');

const DOC = {
  openapi: '3.0.3', info: { title: 'Orders API' }, servers: [{ url: 'https://orders.example.com/api/v2' }], 'x-internal': 'HIDDEN',
  components: { schemas: {
    Item: { type: 'object', required: ['sku', 'quantity'], properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } } },
    NewOrder: { type: 'object', required: ['customerId', 'items'], additionalProperties: false, properties: { customerId: { type: 'integer' }, items: { type: 'array', items: { $ref: '#/components/schemas/Item' } }, payment: { type: 'object', properties: { token: { type: 'string' } } } } } } },
  paths: {
    '/orders': { post: { summary: 'Create order', 'x-owner': 'HIDDEN', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/NewOrder' } } } }, responses: { 201: { description: 'made' }, 402: { description: 'The card has expired' } } } },
    '/orders/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], get: { summary: 'Order by id', responses: { 200: { description: 'ok' } } } },
    '/health': { get: { summary: 'Health', responses: { 200: { description: 'ok' } } } },
  },
};
const act = (n, d = {}) => composeActions[n](d), jobs = () => calls.filter(([op]) => op === 'job').map(([, a]) => a.text);
const BASE = { title: 'Create order', text: 'From the spec.', spec: 1, operation: 'POST /orders', method: 'POST', url: '/orders', headers: [], body: { type: 'none', text: '', fields: [] }, signedOut: false, expect: null, warnings: [] };
const say = (x) => () => ({ ok: true, answer: { ...BASE, ...x } }), json = (o) => ({ type: 'json', text: typeof o === 'string' ? o : JSON.stringify(o), fields: [] });
const GOOD = { body: json('{"customerId":88,"items":[{"sku":"BK-1","quantity":1}],"payment":{"token":"{{expiredCardToken}}"}}'), expect: { status: 402, why: 'the spec says so for an expired card' }, warnings: ['Check the SKU.'] };
const ask = (q) => { onComposeInput({ id: 'compose-text', value: q }); return act('compose-send'); };
let p;
beforeEach(() => {
  Object.assign(DB, normalizeDB({ projects: [] })); Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); p = addProject('P'); S.projectId = p.id; S.page = 'compose'; S.tabs = [];
  const id = uid(); stored = { [id]: DOC }; p.specs.push({ id, name: 'orders.yaml' });
  const env = { id: 'e', name: 'dev', vars: [{ k: 'baseUrl', v: 'http://localhost:8080/api/v2', on: true }, { k: 'expiredCardToken', v: 'tok_SECRETVALUE', on: true, secret: true }] }; p.envs.push(env); p.activeEnv = 'e'; calls.length = 0; answers = [];
});

test('a description becomes a request that is checked, and opens as one; nothing is sent', async () => {
  answers = [say(GOOD)]; await ask('create an order for customer 88, paid with an expired card');
  const [sent] = jobs(); assert.match(sent, /POST \/orders\n\{"summary":"Create order"/); assert.match(sent, /#\/components\/schemas\/Item \{/); assert.match(sent, /Variables, by name: baseUrl, expiredCardToken/);
  assert.doesNotMatch(sent, /SECRETVALUE|localhost:8080|HIDDEN/);
  const html = composePageHtml(); assert.match(html, /Matches the spec, Orders API/); assert.match(html, /Expect 402 Payment Required: the spec says so/); assert.match(html, /Check the SKU/); assert.match(html, /<span class="cp-var">\{\{expiredCardToken\}\}<\/span>/); assert.doesNotMatch(html, /SECRETVALUE|doesn't list this status/);
  act('compose-test'); await act('compose-open'); const [r] = p.requests;
  assert.deepEqual([r.name, r.method, r.url, r.assertions, r.spec.opKey, r.body.type], ['Create order', 'POST', '{{baseUrl}}/orders', ['status === 402'], 'POST /orders', 'json']); assert.match(r.body.text, /\n {2}"customerId": 88/);
  assert.equal(S.req.id, r.id); assert.deepEqual(calls.map(([op]) => op), ['job']);
  // asked from a request that is still empty, it goes into that one
  const e = addRequest(p, null, newReq()); S.req = e; await act('compose-here'); await act('compose-open'); assert.deepEqual([p.requests.length, e.url, S.req.id], [2, '{{baseUrl}}/orders', e.id]); await act('compose-open'); assert.equal(p.requests.length, 3);
});
test('a request that does not fit the spec goes back once, without the values of variables', async () => {
  answers = [say({ body: json({ customerId: 'x', items: [] }) }), say(GOOD)]; await ask('create an order'); assert.equal(jobs().length, 2);
  assert.match(jobs()[1], /<problems>\nbody\.customerId: expected integer/); assert.match(composePageHtml(), /Matches the spec/);
  answers = [say({ body: json('{"a": "{{expiredCardToken}}" oops') }), say({ body: json('{"a": "{{expiredCardToken}}" oops') })]; await ask('break it'); assert.equal(answers.length, 0);
  assert.doesNotMatch(jobs().join(''), /SECRETVALUE/); assert.match(composePageHtml(), /Doesn't match the spec: body: is not valid JSON</);
  // the request before comes along
  assert.match(jobs()[2], /<before>\nThe question before this one: create an order/);
});
test('a variable without a value is named, and does not send the request back', async () => {
  answers = [say({ operation: 'GET /orders/{id}', method: 'GET', url: '/orders/{{orderId}}' })]; await ask('get an order'); const html = composePageHtml();
  assert.match(html, /<code>\{\{orderId\}\}<\/code> has no value in dev yet/); assert.match(html, /Matches the spec/); assert.equal(jobs().length, 1);
});
test('the address in front follows the project', async () => {
  await ensureProjectSpecs(p); const [{ analysis }] = specsHere(), base = p.envs[0].vars[0];
  assert.equal(baseFor(p, analysis), '{{baseUrl}}'); base.v = 'http://localhost:8080'; assert.equal(baseFor(p, analysis), '{{baseUrl}}/api/v2');
  addRequest(p, null, newReq({ url: '{{baseUrl}}/orders/1' })); assert.equal(baseFor(p, analysis), '{{baseUrl}}'); base.on = false; assert.equal(baseFor(p, analysis), 'https://orders.example.com/api/v2');
});
test('of a big spec the operations that the question is about come whole, the rest by name', async () => {
  await ensureProjectSpecs(p); const text = specText(specsHere(), 'show order by id', 260);
  assert.match(text, /GET \/orders\/\{id\}\n\{/); assert.match(text, /without their details:\n(.*\n)?POST \/orders — Create order/); assert.doesNotMatch(text, /NewOrder/);
});
test('fields that are named like a credential keep their type, and lose their example', async () => {
  const { redactText } = (await import('node:module')).createRequire(import.meta.url)('../main/secrets.js'), id = uid(), text = { type: 'string' };
  stored[id] = { openapi: '3.0.0', info: { title: 'T' }, paths: { '/login': { post: { requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['password', 'apiKey', 'other', 'properties'], properties: { password: { ...text, minLength: 8, example: 'hunter2222' }, apiKey: { ...text, default: 'abc123def' }, name: { ...text, example: 'Ann' }, properties: { type: 'object', required: ['token'], properties: { token: { ...text, maxLength: 9 } } } } } } } }, parameters: [{ name: 'token', in: 'query', schema: { ...text, example: 'hunter2222' } }], responses: {} } } } };
  p.specs = [{ id, name: 't' }]; await ensureProjectSpecs(p); const told = redactText(specText(specsHere(), 'log in'), []);
  assert.doesNotMatch(told, /hunter2222|abc123def|REDACTED/); assert.match(told, /\{"type":"string","minLength":8,"must":true,"field":"password"\}/); assert.match(told, /"otherMust":\[\{"field":"other"\}\]/);
  assert.match(told, /\{"type":"string","example":"Ann","field":"name"\}/); assert.match(told, /"must":true,"field":"properties","fields":\[\{"type":"string","maxLength":9,"must":true,"field":"token"\}\]/); assert.match(told, /\{"in":"query","schema":\{"type":"string"\},"name":"token"\}/);
});
test('no spec, no request, a failure, stopping, Enter, forms, signed out', async () => {
  p.specs = []; addRequest(p, null, newReq({ name: 'Old', url: '{{baseUrl}}/old?key=1' }));
  answers = [say({ spec: 0, operation: '', method: 'GET', url: '{{baseUrl}}/new', signedOut: true, body: { type: 'multipart', text: '', fields: [{ name: 'doc', value: 'x', file: true }, { name: 'a', value: 'b', file: false }] } })]; await ask('x');
  assert.match(jobs()[0], /There is no API spec here/); assert.match(jobs()[0], /GET \{\{baseUrl\}\}\/old \(Old\)/); assert.match(composePageHtml(), /There is no API spec here to check it against/);
  await act('compose-open'); const r = p.requests.at(-1); assert.deepEqual([r.auth.type, r.spec, r.body.form[0]], ['none', null, { k: 'doc', v: '', on: true, file: true }]);
  answers = [say({ url: '', text: 'Which order?' })]; await ask('y'); assert.match(composePageHtml(), /Which order\?/); assert.doesNotMatch(composePageHtml(), /compose-open/);
  answers = [() => ({ ok: false, kind: 'unreachable', error: 'No answer', unsent: true })]; await ask('z'); assert.match(composePageHtml(), /VPN is connected, then try again\. Nothing was sent/); assert.equal(composeOf().draft, 'z');
  let go; answers = [() => new Promise((res) => { go = res; })]; assert.equal(onComposeKey({ key: 'Enter', target: { id: 'compose-text', value: 'w' } }), true);
  for (let i = 0; i < 50 && !go; i++) await new Promise((res) => setTimeout(res, 5)); act('compose-stop'); go({ ok: true, answer: { ...BASE, title: 'LATE' } }); await new Promise((res) => setTimeout(res, 5)); assert.doesNotMatch(JSON.stringify(composeOf()), /LATE/);
  DB.settings.chat.on = false; assert.match(composePageHtml(), /Set up Claude chat/);
});
