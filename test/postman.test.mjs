// Importing Postman collections and environments, and running the scripts that come with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { SandboxWorker } from '../cli/sandbox.mjs';

const { proxyFetch } = createRequire(import.meta.url)('../main/http.js');
globalThis.window = { electronAPI: { storageSet() {}, varlogAppend() {}, doFetch: (o) => proxyFetch(o) } };
globalThis.Worker = SandboxWorker;
const { DB, effectiveAuth } = await import('../renderer/app/store.js');
const { importCollection, exportNative } = await import('../renderer/app/collection.js');
const { newReport, addPostmanEnvironment, isPostmanEnvironment, reportMarkdown } = await import('../renderer/app/postman.js');
const { buildRequest, send } = await import('../renderer/app/http.js');
const { runScript } = await import('../renderer/app/scripts.js');
const { buildSourceRequest } = await import('../renderer/app/tokens.js');

const kv = (o) => Object.entries(o).map(([key, value]) => ({ key, value, type: 'string' }));
const load = (item, more = {}) => {
  const report = newReport();
  const p = importCollection(JSON.stringify({ info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item, ...more }), report);
  return { p, report, wire: (r, f = null) => buildRequest({ p, f, r }) };
};
const texts = (list) => list.map((x) => x.text).join('\n');
const post = (name, body, more = {}) => ({ name, request: { method: 'POST', url: 'https://x.test/a', body, ...more } });

test('bodies: form-data with files, a file, GraphQL, content types', () => {
  const { p, report, wire } = load([
    post('Form', { mode: 'formdata', formdata: [{ key: 'title', value: 'A', type: 'text' }, { key: 'meta', value: '{}', contentType: 'application/json' }, { key: 'pic', type: 'file', src: ['/a.png', '/b.png'] }, { key: 'off', value: '1', disabled: true }, { key: 'none', type: 'file', src: null }] }),
    post('File', { mode: 'file', file: { src: '/data.bin' } }),
    post('Gql', { mode: 'graphql', graphql: { query: 'query { me { id } }', variables: '{"a":1}' } }),
    post('Xml', { mode: 'raw', raw: '<a/>', options: { raw: { language: 'xml' } } }),
    post('Off', { mode: 'raw', raw: 'x', disabled: true }),
    { name: 'Get', request: { method: 'GET', url: 'https://x.test', body: { mode: 'raw', raw: 'x' } } },
  ]);
  const [form, file, gql, xml] = p.requests;
  assert.deepEqual(form.body.form, [
    { k: 'title', on: true, v: 'A' }, { k: 'meta', on: true, type: 'application/json', v: '{}' },
    { k: 'pic', on: true, v: '/a.png', file: true }, { k: 'pic', on: true, v: '/b.png', file: true }, { k: 'off', on: false, v: '1' }, { k: 'none', on: true, v: '', file: true }]);
  assert.deepEqual(wire(form).bodyParts[2], { name: 'pic', file: '/a.png', filename: 'a.png', contentType: 'image/png' });
  assert.equal(wire(file).bodyFile, '/data.bin');
  assert.deepEqual(JSON.parse(wire(gql).body), { query: 'query { me { id } }', variables: { a: 1 } });
  assert.equal(wire(xml).headers['Content-Type'], 'application/xml');
  assert.deepEqual(report.check.find((x) => /Files to upload/.test(x.text)).where, ['Form', 'File']);
  assert.match(texts(report.check), /GET and HEAD/);
  assert.match(texts(report.left), /Bodies that were turned off/);
});

const apiKey = (value, where = 'header') => ({ type: 'apikey', apikey: kv({ key: 'X-Key', value, in: where }) });
test('API key auth: kept at the level it was set, and inherited as in Postman', () => {
  const { p, wire } = load([
    { name: 'Folder', item: [{ name: 'Inherits', request: 'https://x.test/1' }, { name: 'Own', request: { url: 'https://x.test/2', auth: { type: 'bearer', bearer: kv({ token: 't' }) } } }] },
    { name: 'Q', auth: apiKey('{{mine}}', 'query'), item: [{ name: 'Query', request: 'https://x.test/3?a=1#h' }] },
    { name: 'None', request: { url: 'https://x.test/4', auth: { type: 'noauth' } } },
  ], { auth: apiKey('s3cret') });
  const [f, q] = p.folders;
  assert.equal(wire(f.requests[0], f).headers['X-Key'], 's3cret');
  assert.deepEqual([p.auth, f.requests[0].auth], [{ type: 'apikey', name: 'X-Key', token: 's3cret', in: 'header' }, { type: 'inherit' }]);
  assert.deepEqual(wire(f.requests[1], f).headers, { Authorization: 'Bearer t' });
  assert.deepEqual(q.auth, { type: 'apikey', name: 'X-Key', token: '{{mine}}', in: 'query' });
  assert.equal(wire(q.requests[0], q).headers['X-Key'], undefined);
  assert.deepEqual(wire(p.requests[0]).headers, {});
  assert.ok(!exportNative(p).includes('s3cret'));
});

test('an auth type the app lacks is reported, and never replaced by credentials of a level above', () => {
  const { p, report } = load([{ name: 'F', auth: { type: 'hawk', hawk: [] }, item: [{ name: 'R', request: 'https://x.test' }] }, { name: 'D', request: { url: 'https://x.test', auth: { type: 'edgegrid' } } }],
    { auth: { type: 'bearer', bearer: kv({ token: 'top' }) } });
  assert.equal(effectiveAuth({ p, f: p.folders[0], r: p.folders[0].requests[0] }).type, 'none');
  assert.equal(effectiveAuth({ p, f: null, r: p.requests[0] }).type, 'none');
  assert.match(texts(report.left), /Hawk auth[\s\S]*Akamai EdgeGrid auth/);
});

test('AWS, Digest and NTLM auth come in with all their fields', () => {
  const one = (type, o) => ({ name: type, request: { url: 'https://x.test', auth: { type, [type]: kv(o) } } });
  const { p, report } = load([one('awsv4', { accessKey: 'AK', secretKey: '{{s}}', sessionToken: 'T', region: 'eu-west-1', service: 's3' }), one('digest', { username: 'u', password: 'pw' }), one('ntlm', { username: 'u', password: 'pw', domain: 'D' })]);
  assert.deepEqual(p.requests.map((r) => r.auth), [{ type: 'aws', user: 'AK', pass: '{{s}}', token: 'T', region: 'eu-west-1', service: 's3' }, { type: 'digest', user: 'u', pass: 'pw' }, { type: 'ntlm', user: 'u', pass: 'pw', domain: 'D' }]);
  assert.deepEqual(report.left, []);
});

test('OAuth 2.0: client credentials become one token source, a saved token a bearer token, the rest is reported', () => {
  const cc = { type: 'oauth2', oauth2: kv({ grant_type: 'client_credentials', accessTokenUrl: 'https://id.test/token', clientId: 'me', clientSecret: 'shh', scope: 'read' }) };
  const { p, report } = load([
    { name: 'A', request: { url: 'https://x.test', auth: cc } }, { name: 'B', request: { url: 'https://x.test', auth: cc } },
    { name: 'C', request: { url: 'https://x.test', auth: { type: 'oauth2', oauth2: kv({ accessToken: 'saved', grant_type: 'authorization_code' }) } } },
    { name: 'D', request: { url: 'https://x.test', auth: { type: 'oauth2', oauth2: kv({ grant_type: 'authorization_code' }) } } },
  ]);
  assert.equal(report.tokenSources.length, 1);
  const [src] = report.tokenSources, sent = buildSourceRequest(src, p);
  assert.equal(sent.headers.Authorization, `Basic ${btoa('me:shh')}`);
  assert.equal(sent.body, 'grant_type=client_credentials&scope=read');
  assert.ok(!JSON.stringify(src).includes(btoa('me:shh')));
  assert.deepEqual(p.requests.map((r) => r.auth), [{ type: 'token', sourceId: src.id }, { type: 'token', sourceId: src.id }, { type: 'bearer', token: 'saved' }, { type: 'none' }]);
  assert.deepEqual(report.left.map((x) => x.where), [['D']]);
});

test('URLs: parts, path variables, parameters turned off, no scheme', () => {
  const { p, report } = load([
    { name: 'Parts', request: { url: { protocol: 'https', host: ['x', 'test'], port: '8443', path: ['a', ':id', ':other'], query: [{ key: 'q', value: '1' }, { key: 'z', value: '2', disabled: true }], variable: [{ key: 'id', value: '7' }, { key: 'other', value: '' }] } } },
    { name: 'Raw', request: { url: { raw: 'localhost:3000/t/:when', query: [] } } },
    { name: 'Var', request: { url: { raw: '{{base}}/p' } } },
  ]);
  assert.deepEqual(p.requests.map((r) => r.url), ['https://x.test:8443/a/7/{{other}}?q=1', 'http://localhost:3000/t/:when', '{{base}}/p']);
  assert.deepEqual(report.left, [{ text: 'URL parameters that were turned off', where: ['Parts (z)'] }]);
});

test('report: examples, unknown random values, settings; descriptions are kept; same-named folders stay apart', () => {
  const { p, report } = load([
    { name: 'F', item: [{ name: 'One', request: { url: 'https://x.test?c={{$randomCatchPhrase}}', description: 'Gets one', header: [{ key: 'X', value: '1', description: 'why' }] }, response: [{ name: 'ok' }, { name: 'bad' }] }] },
    { name: 'F', item: [{ name: 'Two', request: 'https://x.test/{{$guid}}/{{my var}}', protocolProfileBehavior: { followRedirects: false, strictSSL: false, maxRedirects: 3 } }] },
  ], { info: { name: 'Shop', description: { content: 'The shop API' } } });
  assert.deepEqual(p.folders.map((f) => f.requests.map((r) => r.name)), [['One'], ['Two']]);
  assert.equal(p.folders[1].requests[0].options.followRedirects, false);
  const left = Object.fromEntries(report.left.map((x) => [x.text, x.where]));
  assert.deepEqual(left['Saved example responses'], ['F / One (2)']);
  assert.deepEqual(left['The "maxRedirects" setting'], ['F / Two']);
  assert.ok(Object.values(left).some((w) => w[0] === '{{$randomCatchPhrase}}') && !JSON.stringify(left).includes('$guid'));
  assert.match(texts(report.check), /names with spaces[\s\S]*|Certificate/);
  assert.match(report.docs, /The shop API[\s\S]*## F \/ One[\s\S]*Gets one[\s\S]*Header `X`: why/);
  assert.match(reportMarkdown('T', report), /## Not imported\n\n- \[ \] Saved example responses\n {2}- F \/ One \(2\)/);
});

test('a plain collection reports nothing', () => {
  const { report } = load([post('A', { mode: 'raw', raw: '{}', options: { raw: { language: 'json' } } })], { variable: [{ key: 'a', value: 1 }] });
  assert.deepEqual([report.left, report.check, report.docs], [[], [], '']);
});

test('environments: variables, secrets, the collection\'s own copied in, inner variables filled in', () => {
  const { p } = load([], { variable: [{ key: 'host', value: 'a.test' }, { key: 'base', value: 'https://{{host}}/v1' }, { key: 'limit', value: 5 }] });
  assert.equal(p.envs[0].vars[1].v, 'https://a.test/v1');
  const data = { name: 'Prod', values: [{ key: 'host', value: 'prod.test', enabled: true }, { key: 'token', value: 't', type: 'secret' }, { key: 'auth', value: 'Bearer {{token}}' }, { key: 'blank', value: '' }, { key: 'limit', value: '9', enabled: false }], _postman_variable_scope: 'environment' };
  assert.ok(isPostmanEnvironment(data));
  const report = newReport(), { env, copied } = addPostmanEnvironment(p, data, report);
  assert.equal(p.activeEnv, env.id);
  assert.equal(copied, 2);
  const v = Object.fromEntries(env.vars.map((x) => [x.k, x]));
  assert.equal(v.base.v, 'https://prod.test/v1');
  assert.equal(v.limit.v, '5');
  assert.equal(v.auth.v, 'Bearer t');
  assert.ok(v.token.secret && v.auth.secret && !v.host.secret);
  assert.match(JSON.stringify(report.check), /without a value[^}]*\{\{blank\}\}/);
  assert.equal(addPostmanEnvironment(p, data).env.name, 'Prod (2)');
});

test('variables that refer to each other in a circle are left as they are', () => {
  const { p } = load([], { variable: [{ key: 'a', value: '{{b}}' }, { key: 'b', value: '{{a}}' }] });
  assert.equal(p.envs[0].vars.length, 2);
});

test('Postman files that cannot be read say what to do', () => {
  assert.throws(() => importCollection(JSON.stringify({ id: 'x', name: 'Old', order: [], requests: [] })), /export it as Collection v2\.1/);
  assert.throws(() => importCollection(JSON.stringify({ collections: [], environments: [] })), /data dump/);
});

// ---- scripts
const run = (code, phase = 'post', more = {}) => runScript(code, phase, {
  request: { method: 'POST', url: 'https://x.test:8080/a/b?q=1&r=two%20x', headers: { 'X-A': '1' }, body: '{"n":1}' },
  response: phase === 'post' ? { status: 201, statusText: 'Created', headers: { 'content-type': 'application/json' }, body: '{"id":7,"tags":["a","b"],"user":{"name":"Ann"}}', time: 12 } : undefined,
  vars: { token: 'T' }, name: 'Create', ...more,
});

test('pm in tests: response, expect, variables, old names', async () => {
  const r = await run(`
    const response = pm.response.json(); // a name the app provides too
    jsonData = response;                 // undeclared: fine in Postman
    pm.test('status', () => { pm.response.to.have.status(201); pm.response.to.be.success; pm.response.to.have.header('Content-Type'); pm.response.to.not.be.error; });
    pm.test('chai', function () {
      pm.expect(jsonData.id).to.eql(7).and.be.a('number');
      pm.expect(jsonData).to.have.property('user').that.is.an('object');
      pm.expect(jsonData).to.have.nested.property('user.name', 'Ann');
      pm.expect(jsonData.tags).to.be.an('array').that.includes('a').and.have.lengthOf(2);
      pm.expect(jsonData.tags).to.have.length.above(1);
      pm.expect(jsonData).to.include.keys('id'); pm.expect([1, 2]).to.have.members([2, 1]);
      pm.expect(pm.response.code).to.be.oneOf([200, 201]); pm.expect(pm.response.responseTime).to.be.below(200);
      pm.expect('abc').to.match(/b/).and.not.include('z'); pm.expect(null).to.be.null; pm.expect([]).to.be.empty; pm.expect({ a: [1] }).to.deep.equal({ a: [1] });
    });
    pm.test('fails', () => pm.expect(1, 'one').to.equal(2));
    pm.test('later', async () => { await null; await null; pm.expect(pm.response.text()).to.include('nope'); });
    pm.test('done', (done) => { Promise.resolve().then(() => done(new Error('late'))); });
    tests['old'] = responseCode.code === 201 && JSON.parse(responseBody).id === 7;
    pm.environment.set('id', jsonData.id); postman.setNextRequest('Next'); console.log('hi', pm.info.requestName, pm.variables.replaceIn('{{token}}'));
  `);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.tests.map((t) => [t.name, t.ok]), [['status', true], ['chai', true], ['fails', false], ['later', false], ['done', false], ['old', true]]);
  assert.equal(r.tests[2].error, 'one: expected 1 to equal 2');
  assert.deepEqual([r.setVars, r.next, r.logs], [{ id: '7' }, 'Next', ['hi Create T']]);
});

test('a wrong check fails: each matcher, and its .not', async () => {
  const cases = ["expect(1).to.be.a('string')", 'expect({}).to.have.property("x")', 'expect([1]).to.include(2)', 'expect([1]).to.not.include(1)', 'expect(5).to.be.above(5)', 'expect("a").to.be.empty', 'expect({a:1,b:2}).to.have.keys("a")',
    'expect(true).to.be.false', 'expect(undefined).to.exist', 'expect({a:1}).to.eql({a:2})', 'expect({}).to.equal({})', 'expect(3).to.be.within(4, 5)', 'expect([1,2]).to.have.lengthOf(1)', 'expect(() => {}).to.throw()', 'response.to.have.status(200)', 'response.to.be.notFound', 'response.to.have.jsonBody("nope")', 'expect(1).to.be.sorted'];
  const r = await run(cases.map((c, i) => `pm.test('${i}', () => { pm.${c}; });`).join('\n'));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.tests.filter((t) => t.ok).map((t) => cases[t.name]), []);
  assert.match(r.tests.at(-1).error, /sorted isn't supported/);
});

test('pm before sending: request edits; what the sandbox lacks says so', async () => {
  const r = await run(`pm.request.headers.add({ key: 'X-B', value: '2' }); pm.request.headers.upsert({ key: 'x-a', value: '3' }); pm.request.url.addQueryParams('s=1');
    pm.request.body.raw = JSON.stringify({ host: pm.request.url.getHost(), path: pm.request.url.getPath(), r: pm.request.url.query.get('r') });`, 'pre');
  assert.equal(r.error, undefined);
  assert.deepEqual(r.request, { method: 'POST', url: 'https://x.test:8080/a/b?q=1&r=two%20x&s=1', headers: { 'X-B': '2', 'x-a': '3' }, body: '{"host":"x.test","path":"/a/b","r":"two x"}' });
  assert.match((await run("pm.sendRequest('https://x', () => {})", 'pre')).error, /pm\.sendRequest isn't supported/);
  assert.match((await run("const m = require('moment'); pm.test('x')")).error, /require\('moment'\)/);
  assert.match((await run('undeclared = 1;')).error, /not defined/); // the app's own scripts stay strict
});

test('imported scripts run on a send: collection, folder and request, in that order', async (t) => {
  const server = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ order: req.headers['x-order'] })); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok)); t.after(() => server.close());
  const ev = (listen, ...exec) => ({ listen, script: { type: 'text/javascript', exec } });
  const add = (n) => ev('prerequest', 'const seen = pm.request.headers.get("X-Order") || "";', `pm.request.headers.upsert({ key: "X-Order", value: seen + "${n}" });`);
  const { p, report } = load([{ name: 'F', event: [add('b'), ev('test', 'pm.test("folder", () => {}); // end')], item: [{ name: 'R', event: [add('c'), ev('test', 'pm.test("order", () => pm.expect(pm.response.json().order).to.equal("abc"));')], request: `http://127.0.0.1:${server.address().port}/` }] },
    { name: 'S', event: [ev('prerequest', 'pm.sendRequest("x")')], request: 'https://x.test' }], { event: [add('a')] });
  DB.projects = [p];
  const res = await send({ p, f: p.folders[0], r: p.folders[0].requests[0] });
  assert.equal(res.error, undefined);
  assert.deepEqual(res.scriptTests, [{ name: 'folder', ok: true }, { name: 'order', ok: true }]);
  assert.deepEqual(report.check.map((x) => [/pm\.sendRequest/.test(x.text), x.where]), [[true, ['S']]]);
});
