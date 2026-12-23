// Importing Insomnia and Bruno collections and environments, and running the scripts that come with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { SandboxWorker } from '../cli/sandbox.mjs';

const require = createRequire(import.meta.url);
const { proxyFetch } = require('../main/http.js');
const { parseYaml, readBrunoFolder } = require('../main/importfiles.js');
globalThis.window = { electronAPI: { storageSet() {}, varlogAppend() {}, doFetch: (o) => proxyFetch(o) } };
globalThis.Worker = SandboxWorker;
const { effectiveAuth } = await import('../renderer/app/store.js');
const { importProjects, importCollection, exportNative } = await import('../renderer/app/collection.js');
const { addPostmanEnvironment, mergeReports, newReport } = await import('../renderer/app/postman.js');
const { environmentsFromInsomnia, isInsomniaEnvironment } = await import('../renderer/app/insomnia.js');
const { environmentFromBru, environmentsFromBruno, isBrunoEnvironment } = await import('../renderer/app/bruno.js');
const { bruRequest, parseBru } = await import('../renderer/app/bru.js');
const { buildRequest, send } = await import('../renderer/app/http.js');
const { runAssertions } = await import('../renderer/app/scripts.js');

const texts = (list) => list.map((x) => `${x.text}: ${x.where.join(' · ')}`).join('\n');
const all = (p) => [...p.requests.map((r) => ({ p, f: null, r })), ...p.folders.flatMap((f) => f.requests.map((r) => ({ p, f, r })))];
const find = (p, name) => all(p).find((x) => x.r.name === name);
const wire = (p, name) => buildRequest(find(p, name));

async function withServer(fn) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Trace': 't-1' });
      res.end(JSON.stringify({ token: 'tok-9', items: [{ id: 5, name: 'Ann' }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`, seen); } finally { server.close(); }
}

// ---- Insomnia
const V5 = (base = 'https://x.test') => `
type: collection.insomnia.rest/5.0
schema_version: "5.1"
name: Shop
meta: { id: wrk_1, description: The shop's API }
collection:
  - name: Orders
    meta: { id: fld_1 }
    authentication: { type: bearer, token: "{{ _.auth.token }}" }
    headers: [{ name: X-Team, value: "{{ team }}" }]
    environment: { team: blue, path: "{{ _.team }}-orders", api_key: k-123 }
    scripts: { preRequest: "insomnia.environment.set('fromFolder', 'yes');" }
    children:
      - name: List
        url: "{{ _.base_url }}/orders/:id"
        method: GET
        meta: { id: req_list, description: Lists orders }
        parameters: [{ name: q, value: "a b" }, { name: off, value: "1", disabled: true }]
        pathParameters: [{ name: id, value: "{{ path }}" }]
        headers: [{ name: X-Key, value: "{{ api_key }}" }]
        settings: { followRedirects: "off", cookies: { send: true, store: true } }
      - name: Public
        url: "{{ base_url }}/public"
        method: POST
        authentication: { type: none }
        body: { mimeType: application/json, text: '{"at": "{% now ''iso-8601'', '''' %}", "id": "{% uuid ''v4'' %}", "token": "{% response ''body'', ''req_login'', ''b64::JC5pdGVtc1swXS5pZA==::46b'', ''never'', 60 %}"}' }
        scripts:
          afterResponse: |
            const res = insomnia.response.json();
            insomnia.test('works', () => { insomnia.expect(insomnia.response.code).to.equal(200); insomnia.expect(res.items[0].id).to.eql(5); });
            insomnia.environment.set('seen', res.token);
  - name: Login
    url: "{{ base_url }}/login"
    method: POST
    meta: { id: req_login }
    body: { mimeType: multipart/form-data, params: [{ name: user, value: ann }, { name: pic, type: file, fileName: /tmp/a.png }] }
  - name: Query
    url: "{{ base_url }}/graphql"
    method: POST
    body: { mimeType: application/graphql, text: '{"query":"query Q($n: Int) { a(n: $n) }","variables":{"n":1},"operationName":"Q"}' }
  - name: Upper
    url: "{{ base_url }}/{{ team | upper }}{% prompt 'Name' %}"
    method: GET
  - name: Live
    url: x.test/live
    meta: { id: ws-req_1 }
  - name: Rpc
    url: localhost:50051
    meta: { id: greq_1 }
    protoMethodName: /shop.Orders/Get
    metadata: [{ name: tenant, value: a }]
    body: { text: '{"id": 1}' }
cookieJar: { name: Default Jar, cookies: [{ key: a, value: b }] }
environments:
  name: Base Environment
  data: { base_url: "{{ scheme }}://{{ _.host }}", auth: { token: base-token } }
  subEnvironments:
    - name: Local
      data: { scheme: "${base.split('://')[0]}", host: "${base.split('://')[1]}", when: 2024-01-02 }
    - name: Staging
      confidentialKeys: [auth]
      data: { scheme: https, host: staging.test, auth: { token: s3cret } }
`;
const load = (data) => { const done = importProjects(data); return { p: done[0].project, report: done[0].report, done }; };

test('Insomnia v5: requests, folders, environments and sign-in', () => {
  const { p, report } = load(parseYaml(V5()));
  assert.equal(p.name, 'Shop');
  assert.deepEqual(p.folders.map((f) => f.name), ['Orders']);
  assert.deepEqual(p.envs.map((e) => e.name), ['Base Environment', 'Local', 'Staging']);
  assert.equal(p.envs.find((e) => e.id === p.activeEnv).name, 'Local');
  const list = wire(p, 'List');
  assert.equal(list.url, 'https://x.test/orders/blue-orders?q=a%20b');
  assert.equal(list.headers.Authorization, 'Bearer base-token');
  assert.equal(list.headers['X-Team'], 'blue');
  assert.equal(list.headers['X-Key'], 'k-123');
  assert.equal(list.redirect, 'manual');
  assert.deepEqual(list.missingVars, []);
  assert.equal(p.envs[1].vars.find((v) => v.k === 'when').v, '2024-01-02');
  assert.equal(effectiveAuth(find(p, 'Public')).type, 'none');
  p.activeEnv = p.envs[2].id;
  assert.equal(wire(p, 'List').headers.Authorization, 'Bearer s3cret');
  assert.ok(p.envs[2].vars.find((v) => v.k === 'auth.token').secret);
  assert.deepEqual(wire(p, 'Login').bodyParts.map((x) => x.file || x.value), ['ann', '/tmp/a.png']);
  assert.deepEqual(JSON.parse(wire(p, 'Query').body), { query: 'query Q($n: Int) { a(n: $n) }', variables: { n: 1 } });
  // A folder's credential isn't written into its requests, and isn't exported.
  assert.equal(find(p, 'List').r.headers.find((h) => h.k === 'X-Key').v, '{{api_key_Orders}}');
  assert.ok(!exportNative(p).includes('k-123'));
  assert.match(report.docs, /The shop's API[\s\S]*Lists orders/);
  assert.ok(!/isn't in the file/.test(texts(report.check)), texts(report.check)); // base_url is made from what each sub-environment sets
});

test('Insomnia v5: WebSocket and gRPC requests, and what is left out is listed', () => {
  const { p, report } = load(parseYaml(V5()));
  const ws = find(p, 'Live').r, rpc = find(p, 'Rpc').r;
  assert.deepEqual([ws.kind, ws.url], ['ws', 'ws://x.test/live']);
  assert.deepEqual([rpc.kind, rpc.url, rpc.grpc.service, rpc.grpc.method, rpc.body.text], ['grpc', 'grpc://localhost:50051', 'shop.Orders', 'Get', '{"id": 1}']);
  assert.deepEqual(rpc.headers, [{ k: 'tenant', v: 'a', on: true }]);
  const left = texts(report.left);
  for (const re of [/Saved cookies/, /turned off: Orders \/ List \(off\)/, /filters or calculations.*: Upper/, /"prompt" template tag.*: Upper/]) assert.match(left, re);
  assert.match(texts(report.check), /choose their \.proto file/);
  assert.match(texts(report.check), /Variables of folders.*: Orders \(team, path, api_key\)/);
});

test('Insomnia: a value from another response becomes an extract rule, and scripts run', () => withServer(async (base, seen) => {
  const { p } = load(parseYaml(V5(base)));
  assert.deepEqual(find(p, 'Login').r.chain, [{ k: 'items.0.id', v: 'login_id', on: true }]);
  find(p, 'Login').r.body = { type: 'none', text: '', form: [] }; // no such file here
  assert.equal((await send(find(p, 'Login'))).status, 200);
  const res = await send(find(p, 'Public'));
  assert.deepEqual(res.scriptTests.map((t) => [t.name, t.ok]), [['works', true]]);
  const body = JSON.parse(seen[1].body);
  assert.equal(body.token, '5');
  assert.match(body.at, /^\d{4}-.*Z$/);
  assert.match(body.id, /^[0-9a-f-]{36}$/);
  const vars = Object.fromEntries(p.envs[1].vars.map((v) => [v.k, v.v]));
  assert.equal(vars.seen, 'tok-9');
  assert.equal(vars.fromFolder, 'yes');
}));

test('Insomnia v4: every collection in the file, with its folders in order', () => {
  const ws = (id, name, scope = 'collection') => ({ _id: id, _type: 'workspace', parentId: null, name, scope });
  const { done } = load({ _type: 'export', __export_format: 4, resources: [
    ws('w1', 'One'), ws('w2', 'Two'), ws('w3', 'Globals', 'environment'),
    { _id: 'r2', _type: 'request', parentId: 'w1', metaSortKey: 2, name: 'Second', method: 'GET', url: 'x.test/2', authentication: { type: 'basic', username: 'u', password: 'p', disabled: true } },
    { _id: 'f1', _type: 'request_group', parentId: 'w1', metaSortKey: 1, name: 'F', environment: {}, authentication: { type: 'apikey', key: 'X-Key', value: 'abc', addTo: 'header' } },
    { _id: 'r1', _type: 'request', parentId: 'f1', name: 'First', method: 'POST', url: '{{ _.url }}/1', authentication: {}, headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }], body: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'a', value: '1' }] } },
    { _id: 'r3', _type: 'request', parentId: 'w2', name: 'Third', method: 'GET', url: 'https://x.test/3', authentication: { type: 'iam', accessKeyId: 'a' } },
    { _id: 's1', _type: 'websocket_request', parentId: 'w2', name: 'Live', url: 'wss://x.test' }, { _id: 'p1', _type: 'websocket_payload', parentId: 's1', value: '{"hi":1}' },
    { _id: 'e1', _type: 'environment', parentId: 'w1', name: 'Base Environment', data: { url: 'https://base.test' } }, { _id: 'e2', _type: 'environment', parentId: 'e1', name: 'Dev', data: { url: 'https://dev.test' } },
    { _id: 'e3', _type: 'environment', parentId: 'w3', name: 'G', data: { a: 1 } },
  ] });
  assert.deepEqual(done.map((x) => x.project.name), ['One', 'Two']);
  const [one, two] = done.map((x) => x.project);
  assert.equal(wire(one, 'First').url, 'https://dev.test/1');
  assert.equal(wire(one, 'First').body, 'a=1');
  assert.equal(wire(one, 'First').headers['X-Key'], 'abc');
  assert.equal(wire(one, 'Second').url, 'http://x.test/2');
  assert.ok(!wire(one, 'Second').headers.Authorization);
  assert.deepEqual([effectiveAuth(find(two, 'Third')).type, effectiveAuth(find(two, 'Third')).user], ['aws', 'a']);
  assert.equal(find(two, 'Live').r.ws.message, '{"hi":1}');
  const report = mergeReports(done.map((x) => ({ name: x.project.name, report: x.report })));
  assert.doesNotMatch(texts(report.left), /AWS/);
  assert.match(texts(report.left), /Global environments.*: One: Globals/);
});

test('Insomnia: environment files, and files that are not collections', () => {
  const data = parseYaml('type: environment.insomnia.rest/5.0\nname: Shared\nenvironments:\n  name: Base\n  data: { host: a.test, port: 1 }\n  subEnvironments:\n    - { name: Dev, data: { host: dev.test } }\n');
  assert.ok(isInsomniaEnvironment(data));
  const { p } = load(parseYaml(V5())), report = newReport('Insomnia');
  const [dev, base] = environmentsFromInsomnia(data, report).map((e) => addPostmanEnvironment(p, e, report).env);
  assert.deepEqual([dev.name, base.name], ['Dev', 'Base']);
  assert.equal(dev.vars.find((v) => v.k === 'host').v, 'dev.test');
  assert.equal(dev.vars.find((v) => v.k === 'port').v, '1');
  assert.throws(() => importCollection(JSON.stringify({ _type: 'export', __export_format: 2, resources: [] })), /old Insomnia export/);
  assert.throws(() => importProjects({ type: 'mock.insomnia.rest/5.0' }), /holds "mock" data/);
});

// ---- Bruno
const bruFiles = {
  'bruno.json': JSON.stringify({ version: '1', name: 'Shop', type: 'collection', clientCertificates: { certs: [{ domain: 'x' }] } }),
  '.env': 'KEY=never-read',
  'collection.bru': 'headers {\n  X-All: 1\n  X-Over: collection\n}\n\nauth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: {{token}}\n}\n\nvars:pre-request {\n  shared: from-collection\n}\n\nscript:pre-request {\n  bru.setVar("order", "project");\n}\n\ndocs {\n  # The shop\n}\n',
  'environments/Local.bru': 'vars {\n  base: BASE\n  region: eu\n}\nvars:secret [\n  token\n]\n',
  'environments/Prod.bru': 'extends: Local\nvars {\n  base: https://prod.test\n}\n',
  'lib/helper.js': 'module.exports = {}',
  'Orders/folder.bru': 'meta {\n  name: All orders\n  seq: 2\n}\n\nauth {\n  mode: inherit\n}\n\nheaders {\n  X-Over: folder\n}\n\nvars:pre-request {\n  kind: orders\n}\n\nscript:pre-request {\n  const step = "folder";\n  bru.setVar("order", bru.getVar("order") + " " + step);\n}\n\ntests {\n  test("folder test", function() { expect(res.getStatus()).to.equal(200); });\n}\n',
  'Orders/Create.bru': `meta {
  name: Create order
  type: http
  seq: 1
  tags: [
    smoke
  ]
}

post {
  url: {{base}}/{{kind}}/:id?a=1
  body: json
  auth: inherit
}

params:query {
  a: 1
  ~b: 2
}

params:path {
  id: 7
}

headers {
  X-Env: {{process.env.KEY}}
}

body:json {
  {
    "region": "{{region}}",
    "note": "{{note}}"
  }
}

vars:pre-request {
  note: hello
}

vars:post-response {
  tok: res.body.token
  firstId: res.body.items[0].id
  trace: res.headers['x-trace']
  count: res.body.items.length + 1
  ~unused: res.body.x
}

assert {
  res.status: eq 200
  res.body.items[0].name: startsWith A
  res.body.items: isArray
  res.body.items[0].id: eq {{expected}}
  ~res.body.x: isNull
}

script:pre-request {
  const step = "request";
  bru.setVar("order", bru.getVar("order") + " " + step);
  req.setHeader("X-Order", bru.getVar("order"));
  const body = req.getBody();
  body.extra = true;
  req.setBody(body);
  bru.setEnvVar("expected", 5);
}

script:post-response {
  const res2 = res("items[0].name");
  bru.setVar("who", res2);
}

tests {
  test("request test", function() {
    const data = res.getBody();
    expect(res.status).to.equal(200);
    expect(data.items[0]).to.have.property("name", bru.getVar("who"));
  });
}

settings {
  timeout: 1500
  followRedirects: false
}

example {
  name: ok
}
`,
  'Orders/Upload.bru': 'meta {\n  name: Upload\n  type: http\n  seq: 2\n}\n\nput {\n  url: x.test/up\n  body: multipartForm\n  auth: none\n}\n\nbody:multipart-form {\n  title: hi\n  pic: @file(img/a.png|img/b.png) @contentType(image/png)\n}\n',
  'Gql.bru': 'meta {\n  name: Gql\n  type: graphql\n  seq: 1\n}\n\npost {\n  url: {{base}}/graphql\n  body: graphql\n  auth: apikey\n}\n\nauth:apikey {\n  key: k\n  value: v-1\n  placement: queryparams\n}\n\nbody:graphql {\n  { me { id } }\n}\n\nbody:graphql:vars {\n  { "a": 1 }\n}\n',
  'Rpc.bru': 'meta {\n  name: Rpc\n  type: grpc\n  seq: 3\n}\n\ngrpc {\n  url: localhost:50051\n  method: /shop.Orders/Get\n  body: grpc\n  auth: none\n  protoPath: protos/shop.proto\n}\n\nbody:grpc {\n  name: message 1\n  content: \'\'\'\n    {\n      "id": 1\n    }\n  \'\'\'\n}\n',
  'Broken.bru': 'meta {\n  name: Broken\n',
};
function folderWith(files, base = 'https://x.test') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-'));
  for (const [rel, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), content.replace('BASE', base)); }
  return dir;
}

test('Bruno folder: requests, folders, environments, and what is left out', () => {
  const dir = folderWith(bruFiles), read = readBrunoFolder(dir);
  assert.ok(!JSON.stringify(read).includes('never-read'));
  const { p, report } = load(read);
  assert.equal(p.name, 'Shop');
  assert.deepEqual(p.folders.map((f) => [f.name, f.requests.map((r) => r.name)]), [['All orders', ['Create order', 'Upload']]]);
  assert.deepEqual(p.requests.map((r) => r.name), ['Gql', 'Rpc']);
  assert.deepEqual(p.envs.map((e) => e.name), ['Collection variables', 'Local', 'Prod']);
  const [, local, prod] = p.envs, row = (e, k) => e.vars.find((v) => v.k === k);
  assert.equal(p.activeEnv, local.id);
  assert.deepEqual([row(local, 'token').secret, row(local, 'token').v, row(local, 'shared').v, row(prod, 'region').v, row(prod, 'base').v], [true, '', 'from-collection', 'eu', 'https://prod.test']);
  assert.ok(row(local, 'process.env.KEY').secret);
  const create = find(p, 'Create order').r;
  assert.equal(create.url, '{{base}}/orders/7?a=1');
  assert.deepEqual(create.headers.map((h) => [h.k, h.v]), [['X-All', '1'], ['X-Over', 'folder'], ['X-Env', '{{process.env.KEY}}']]);
  assert.match(create.body.text, /"note": "hello"/);
  assert.deepEqual(create.options, { timeoutSec: 1.5, followRedirects: false });
  assert.deepEqual(create.chain, [{ k: 'token', v: 'tok', on: true }, { k: 'items.0.id', v: 'firstId', on: true }, { k: 'header.x-trace', v: 'trace', on: true }, { k: 'x', v: 'unused', on: false }]);
  assert.equal(create.assertions.length, 3);
  assert.deepEqual(wire(p, 'Upload').bodyParts.map((x) => [x.file || x.value, x.contentType]), [['hi', undefined], [path.join(dir, 'img/a.png'), 'image/png'], [path.join(dir, 'img/b.png'), 'image/png']]);
  assert.equal(wire(p, 'Gql').url, 'https://x.test/graphql?k=v-1');
  const rpc = find(p, 'Rpc').r;
  assert.deepEqual([rpc.grpc.protoFile, rpc.grpc.service, rpc.grpc.method, JSON.parse(rpc.body.text)], [path.join(dir, 'protos/shop.proto'), 'shop.Orders', 'Get', { id: 1 }]);
  const left = texts(report.left);
  for (const re of [/could not be read: Broken\.bru/, /JavaScript files.*lib\/helper\.js/, /Client certificates/, /Tags.*smoke/, /Saved example/, /Assertions that were turned off/, /parameters that were turned off.*\(b\)/]) assert.match(left, re);
  assert.match(texts(report.check), /\.env file[\s\S]*process\.env\.KEY/);
  assert.match(report.docs, /The shop/);
});

test('Bruno: scripts, tests, checks and extracted variables work as there', () => withServer(async (base, seen) => {
  const { p } = load(readBrunoFolder(folderWith(bruFiles, base)));
  const loc = find(p, 'Create order'), res = await send(loc);
  assert.equal(res.error, undefined);
  assert.equal(seen[0].headers['x-order'], 'project folder request');
  assert.deepEqual(JSON.parse(seen[0].body), { region: 'eu', note: 'hello', extra: true });
  assert.deepEqual(res.scriptTests.filter((t) => !t.ok), []);
  assert.deepEqual(res.scriptTests.map((t) => t.name), ['folder test', 'res.body.items[0].id eq {{expected}}', 'request test']);
  assert.deepEqual((await runAssertions(loc.r.assertions, res.status, res.body)).map((a) => a.ok), [true, true, true]);
  const vars = Object.fromEntries(p.envs[1].vars.map((v) => [v.k, v.v]));
  assert.deepEqual([vars.tok, vars.firstId, vars.trace, vars.count, vars.who], ['tok-9', '5', 't-1', '2', 'Ann']);
}));

test('Bruno checks: every operator', async () => {
  const body = { n: 5, s: 'abc', list: [1, 2], none: null, o: { a: 1 }, 'a-b': 'x' };
  const yes = [['n', 'eq 5'], ['n', '5'], ['n', 'neq 6'], ['n', 'gt 4'], ['n', 'gte 5'], ['n', 'lt 6'], ['n', 'lte 5'], ['n', 'in 4, 5'], ['n', 'notIn 1, 2'], ['n', 'between 1, 9'], ['s', 'contains b'], ['list', 'contains 2'], ['s', 'notContains z'], ['s', 'length 3'],
    ['s', 'matches ^a'], ['s', 'matches /^A/i'], ['s', 'notMatches z'], ['s', 'startsWith a'], ['s', 'endsWith "c"'], ['missing', 'isEmpty'], ['s', 'isNotEmpty'], ['none', 'isNull'], ['missing.deep', 'isUndefined'], ['s', 'isDefined'], ['n', 'isTruthy'], ['none', 'isFalsy'], ['o', 'isJson'], ['n', 'isNumber'], ['s', 'isString'], ['list', 'isArray'], ["['a-b']", 'eq x']];
  const make = (rows) => load({ version: '1', name: 'C', items: [{ type: 'http', name: 'R', request: { url: 'https://x.test', method: 'GET', assertions: rows.map(([k, v]) => ({ name: `res.body${k[0] === '[' ? '' : '.'}${k}`, value: v, enabled: true })) } }], environments: [] }).p.requests[0].assertions;
  const good = await runAssertions(make(yes), 200, JSON.stringify(body));
  assert.equal(good.length, yes.length);
  assert.deepEqual(good.filter((a) => !a.ok), []);
  const bad = await runAssertions(make([['n', 'eq 6'], ['s', 'isNumber'], ['n', 'between 6, 9'], ['s', 'matches z'], ['list', 'contains 3']]), 200, JSON.stringify(body));
  assert.ok(bad.every((a) => !a.ok && !a.err));
});

test('Bruno: the YAML files of newer versions, as a folder and as one file', () => {
  const request = { info: { name: 'Get', type: 'http', seq: 1 }, http: { method: 'GET', url: '{{base}}/a', params: [{ name: 'q', value: '1', type: 'query' }], headers: [{ name: 'X', value: '{{v}}' }], auth: { type: 'basic', username: 'u', password: 'p' } },
    runtime: { variables: [{ name: 'v', value: 'val' }], scripts: [{ type: 'tests', code: 'test("t", () => {});' }], assertions: [{ expression: 'res.status', operator: 'eq', value: '200' }], actions: [{ type: 'set-variable', phase: 'after-response', selector: { expression: 'res.body.id', method: 'jsonq' }, variable: { name: 'id', scope: 'runtime' } }] }, settings: { timeout: 0, followRedirects: true } };
  const post = { info: { name: 'Post', type: 'http' }, http: { method: 'POST', url: 'https://x.test', body: { type: 'form-urlencoded', data: [{ name: 'a', value: '1' }, { name: 'b', value: '2', disabled: true }] }, auth: 'inherit' } };
  const live = { info: { name: 'Live', type: 'websocket' }, websocket: { url: 'wss://x.test', message: { type: 'json', data: '{"a":1}' } } };
  const env = { name: 'Dev', variables: [{ name: 'base', value: 'https://dev.test' }, { secret: true, name: 'key' }] };
  const top = { opencollection: '1.0.0', info: { name: 'OC' }, request: { auth: { type: 'bearer', token: 't' } } };
  const y = (o) => require('js-yaml').dump(o);
  const folder = readBrunoFolder(folderWith({ 'opencollection.yml': y(top), 'F/folder.yml': y({ info: { name: 'Folder', type: 'folder' } }), 'F/Get.yml': y(request), 'F/Post.yml': y(post), 'Live.yml': y(live), 'environments/Dev.yml': y(env) }));
  const file = { ...top, items: [{ info: { name: 'Folder', type: 'folder' }, items: [request, post] }, live], config: { environments: [env] } };
  for (const data of [folder, file]) {
    const { p } = load(data);
    assert.equal(p.name, 'OC');
    assert.deepEqual(p.folders.map((f) => [f.name, f.requests.map((r) => r.name)]), [['Folder', ['Get', 'Post']]]);
    const get = wire(p, 'Get');
    assert.deepEqual([get.url, get.headers.X, get.headers.Authorization], ['https://dev.test/a?q=1', 'val', `Basic ${btoa('u:p')}`]);
    assert.deepEqual([wire(p, 'Post').body, wire(p, 'Post').headers.Authorization], ['a=1', 'Bearer t']);
    assert.equal(find(p, 'Live').r.ws.message, '{"a":1}');
    assert.deepEqual([find(p, 'Get').r.assertions, find(p, 'Get').r.chain], [['status === 200'], [{ k: 'id', v: 'id', on: true }]]);
    assert.ok(p.envs[0].vars.find((v) => v.k === 'key').secret);
  }
});

test('Bruno: environment files, folders that are not collections, and .bru syntax', () => {
  const env = environmentFromBru('vars {\n  a: 1\n  ~b: 2\n}\n', 'Local');
  assert.ok(isBrunoEnvironment(env));
  assert.deepEqual(environmentsFromBruno(env), [{ name: 'Local', values: [{ key: 'a', value: '1', enabled: true }, { key: 'b', value: '2', enabled: false }] }]);
  assert.throws(() => readBrunoFolder(folderWith({ 'a.txt': '' })), /isn't a Bruno collection/);
  const r = bruRequest('meta {\r\n  name: X\r\n}\r\n\r\nget {\r\n  url: https://x.test\r\n}\r\n\r\nheaders {\r\n  "a:b \\"c\\"": d: e\r\n  @description("why: this")\r\n  k: v\r\n}\r\n');
  assert.deepEqual(r.request.headers, [{ name: 'a:b "c"', value: 'd: e', enabled: true }, { name: 'k', value: 'v', enabled: true, description: 'why: this' }]);
  assert.throws(() => parseBru('nonsense'), /line 1/);
});

test('a script with its own "res" or "req" but no sign of Bruno runs as before', async () => {
  const { runScript } = await import('../renderer/app/scripts.js');
  const out = await runScript("const res = response.json(); test('x', () => expect(res.a).toBe(1));", 'post', { request: { url: '', headers: {} }, response: { status: 200, headers: {}, body: '{"a":1}' }, vars: {} });
  assert.deepEqual([out.ok, out.tests], [true, [{ name: 'x', ok: true }]]);
});
