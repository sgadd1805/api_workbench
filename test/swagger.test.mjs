// The left bar's order (bar.js) and the Swagger viewer's reading of a document (apidocs.js, views/swagger.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'Linux' };
const { inOrder, placeBefore, step } = await import('../renderer/app/bar.js');
const { DB, S, addProject, normalizeDB, allRequests } = await import('../renderer/app/store.js');
const { analyzeSpec } = await import('../renderer/app/openapi/spec.js');
const { cacheSpec } = await import('../renderer/app/openapi/registry.js');
const { byTag, signIn, serversOf, currentDoc } = await import('../renderer/app/apidocs.js');
const { swaggerPageHtml } = await import('../renderer/app/views/swagger.js');
const { requestForOperation } = await import('../renderer/app/actions/specs.js');

const doc = { openapi: '3.0.0', info: { title: 'Shop <i>', description: '<script>x</script>' }, servers: [{ url: '/api' }], security: [{ key: [] }], tags: [{ name: 'B' }, { name: 'A' }],
  paths: { '/a': { get: { tags: ['A'], summary: 'All <b>', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } } } } }, '/b': { post: { tags: ['B', 'A'], responses: {} } }, '/c': { get: { security: [], responses: {} } } },
  components: { securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'X-Key' } }, schemas: { Item: { type: 'object', properties: { id: { type: 'integer', example: 7 }, next: { $ref: '#/components/schemas/Item' } } } } } };

test('left bar: the chosen order, with new icons where they belong', () => {
  assert.deepEqual(inOrder(['a', 'b', 'c'], null), ['a', 'b', 'c']);
  assert.deepEqual(inOrder(['a', 'b', 'new', 'c'], ['c', 'gone', 'b', 'a', 'b']), ['c', 'b', 'new', 'a']);
  assert.deepEqual(placeBefore(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  assert.deepEqual(placeBefore(['a', 'b', 'c'], 'a', undefined), ['b', 'c', 'a']);
  assert.deepEqual(step(['a', 'x', 'b', 'c'], ['a', 'b', 'c'], 'a', 1), ['x', 'b', 'a', 'c'], 'past the hidden one');
  assert.deepEqual(step(['a', 'x', 'b'], ['a', 'b'], 'b', -1), ['b', 'a', 'x']);
  assert.deepEqual(step(['a', 'b'], ['a', 'b'], 'b', 1), ['a', 'b']);
});

test('Swagger viewer: groups, sign-in and servers', () => {
  const a = analyzeSpec(structuredClone(doc)), names = (g) => g.map((x) => [x.name, x.ops.map((o) => o.key)]);
  assert.deepEqual(names(byTag(a)), [['B', ['POST /b']], ['A', ['GET /a', 'POST /b']], ['Other', ['GET /c']]]);
  assert.deepEqual(names(byTag(a, 'get ALL')), [['A', ['GET /a']]]);
  assert.deepEqual(signIn(a, a.byKey.get('GET /a')), [[{ name: 'key', scopes: [], how: 'API key in the header "X-Key"' }]]);
  assert.deepEqual(signIn(a, a.byKey.get('GET /c')), []);
  assert.deepEqual(serversOf(a, { type: 'url', location: 'http://localhost:9000/v3/api-docs' }), ['http://localhost:9000/api']);
  assert.deepEqual(serversOf(a, { type: 'file', location: '/x.json' }), ['/api']);
});

test('Swagger viewer: the page escapes the document, and a request of it is not checked against a spec the project lacks', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  const p = addProject('Shop'); S.projectId = p.id;
  assert.equal(currentDoc(), null);
  assert.match(swaggerPageHtml(), /Open file…/);
  const meta = { id: 'd1', title: 'Shop <i>', version: '1', specVersion: 'OpenAPI 3.0.0', source: { type: 'url', location: 'http://localhost:9000/v3/api-docs' }, importedAt: 0 };
  DB.settings.apiDocs = [meta]; cacheSpec('d1', structuredClone(doc));
  S.swagger.open.add('GET /a').add('schema Item');
  const html = swaggerPageHtml();
  assert.ok(!/<script>|<i>|All <b>/.test(html)); assert.match(html, /&quot;id&quot;: 7|"id": 7/); assert.match(html, /data-key="schema Item"/);
  const r = requestForOperation(p, meta, currentDoc() && analyzeSpec(doc).byKey.get('GET /a'));
  assert.equal(r.spec, null); assert.equal(r.url, '{{baseUrl}}/a'); assert.equal(allRequests(p).length, 1);
  assert.equal(p.envs[0].vars.find((v) => v.k === 'baseUrl').v, 'http://localhost:9000/api');
});
