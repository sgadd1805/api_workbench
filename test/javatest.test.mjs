// A saved request as a JUnit test (renderer/app/javatest.js) and its checks as Java (renderer/app/javachecks.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {}, historyAppend() {} } };
const { normalizeProject, newReq } = await import('../renderer/app/store.js');
const { javaTest, classNameFor, isClassName, isPackage, buildHints, testPlace } = await import('../renderer/app/javatest.js');
const { checksFor } = await import('../renderer/app/javachecks.js');

const locOf = (r, vars = [], p = {}) => ({ p: normalizeProject({ id: 'p', name: 'P', correlation: false, envs: [{ id: 'e', name: 'e', vars: vars.map((v) => ({ on: true, ...v })) }], activeEnv: 'e', ...p }), f: null, r: newReq(r) });
const make = (r, vars, opts, p) => javaTest(locOf(r, vars, p), { className: 'ATest', ...opts });
const java = (...assertions) => checksFor({ assertions }).groups.map((g) => g.why || g.lines.join('\n'));
const script = (s) => checksFor({ scripts: [s] }).groups.map((g) => [g.title, g.why || g.lines.join('\n')]);

test('assertions become JUnit assertions', () => {
  assert.deepEqual(java('status === 200', 'body.name === "Ann"', 'body.qty !== 2', 'body.price == 1.5'), [
    'assertEquals(200, response.statusCode());', 'assertEquals("Ann", value(body.path("name")));', 'assertNotEquals(2L, value(body.path("qty")));', 'assertEquals(1.5, value(body.path("price")));']);
  assert.deepEqual(java('status === 200 && body.items.length > 0'), ['assertEquals(200, response.statusCode());\nassertTrue(length(body.path("items")) > 0, "body.items.length > 0");']);
  assert.deepEqual(java('body.items.every((i) => i.price > 0 || !i.sold)', '[200, 201].includes(status)', "typeof body.id === 'string'", 'body.at !== null'), [
    'assertTrue(stream(body.path("items")).allMatch(i -> (number(i.path("price")) > 0) || !truthy(i.path("sold"))), "body.items.every((i) => i.price > 0 || !i.sold)");',
    'assertTrue(Arrays.asList(200, 201).contains(response.statusCode()), "[200, 201].includes(status)");',
    'assertTrue(body.path("id").isTextual(), "typeof body.id === \'string\'");', 'assertFalse(body.path("at").isNull(), "body.at !== null");']);
});

test('what JavaScript would stumble over fails in Java too: a field of something that isn\'t there', () => {
  assert.match(java('body.a.b !== 1')[0], /body\.required\("a"\)\.path\("b"\)/);
  assert.match(java('body.a?.b !== 1')[0], /body\.path\("a"\)\.path\("b"\)/);
});

test('names that Java keeps for itself are changed in a list\'s function', () => {
  assert.match(java('body.items.some(class1 => class1.ok)', 'body.items.some(byte => byte.ok)', 'body.items.some(body => body.ok)').join('\n'), /anyMatch\(class1 ->[\s\S]*anyMatch\(byte1 ->[\s\S]*anyMatch\(body1 ->/);
});

test('a check that can\'t be read says why, and nothing is guessed', () => {
  for (const x of ['body.a + body.b === 3', 'body.a ? 1 : 0', 'new Date(body.at) > 0', 'body.a > "2026"', 'body[status] === 1', 'body.a ?? 1', '/a/g.test(body.a)', '/[a&&b]/.test(body.a)', 'body.x ===', 'foo(body)', 'body.a = 1', 'typeof body.a', '`${body.a}` === "x"', '"unclosed', 'body.items.map((i) => i.id).length === 2']) {
    const [g] = checksFor({ assertions: [x] }).groups; assert.ok(g.why && !g.lines, x);
  }
});

test('script tests: the app\'s own, and Postman\'s', () => {
  assert.deepEqual(script('test("All have ids", () => {\n  const body = response.json();\n  return body.items.every((i) => typeof i.id === \'number\');\n});\ntest("Fast", () => {\n  return response.time < 500;\n});'), [
    ['All have ids', 'assertTrue(stream(body.path("items")).allMatch(i -> i.path("id").isNumber()), "body.items.every((i) => typeof i.id === \'number\')");'], ['Fast', 'assertTrue(elapsedMs < 500, "response.time < 500");']]);
  assert.deepEqual(script('const data = pm.response.json();\npm.test("ok", function () { pm.response.to.have.status(201); pm.expect(data.name).to.eql("Ann"); pm.expect(data.n).to.not.equal(3); pm.expect(data.list).to.be.an("array"); });'), [
    ['ok', 'assertEquals(201, response.statusCode());\nassertEquals("Ann", value(body.path("name")));\nassertNotEquals(3L, value(body.path("n")));\nassertTrue(body.path("list").isArray(), "pm.expect(data.list).to.be.an(\\"array\\")");']]);
  const mixed = script('pm.environment.set("id", 1);\ntest("loops", () => { for (const x of y) {} });\ntest("fine", () => { expect(response.status).toBe(200); });');
  assert.deepEqual(mixed.map(([t]) => t), ['loops', 'fine', 'The rest of the script after the response']);
  assert.match(mixed[0][1], /if, for or throw/); assert.equal(mixed[1][1], 'assertEquals(200, response.statusCode());');
});

const SECRETS = ['var-secret-1', 'named-secret-2', 'header-secret-3', 'query-secret-4', 'body-secret-5', 'basic-secret-6', 'text-secret-7', 'cookie-secret-8', 'form-secret-9', 'eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl', 'site-secret-10', 'xml-secret-11'];
test('no credential gets into the code, wherever it was typed', () => {
  const vars = [{ k: 'baseUrl', v: 'https://api.test' }, { k: 'mine', v: SECRETS[0], secret: true }, { k: 'apiPassword', v: SECRETS[1] }, { k: 'jw', v: SECRETS[9] }, { k: 'pw', v: SECRETS[6] }];
  const cases = [
    { url: `{{baseUrl}}/a?access_token=${SECRETS[3]}&x={{mine}}`, headers: [{ k: 'X-Api-Key', v: SECRETS[2], on: true }, { k: 'Cookie', v: `s=${SECRETS[7]}`, on: true }, { k: 'X-Raw', v: SECRETS[0], on: true }], method: 'POST',
      body: { type: 'json', form: [], text: `{"password": "${SECRETS[4]}", "t": "{{jw}}", "p": "{{apiPassword}}", "secret": "{{pw}}"}` }, auth: { type: 'basic', user: 'u', pass: SECRETS[5] }, assertions: [`body.token === "${SECRETS[4]}"`, `body.x === "${SECRETS[0]}"`, `body.token ? "${SECRETS[4]}" : 1`] },
    { url: `https://u:${SECRETS[10]}@api.test/`, method: 'POST', body: { type: 'form', text: '', form: [{ k: 'password', v: SECRETS[8], on: true }] }, auth: { type: 'bearer', token: SECRETS[9] } },
    { url: 'https://api.test/', method: 'POST', name: `Login password=${SECRETS[8]}`, body: { type: 'raw', form: [], text: `<a><password>${SECRETS[11]}</password></a>` }, auth: { type: 'apikey', in: 'query', name: 'k', token: SECRETS[2] },
      scripts: { pre: '', post: `test("it", () => { expect(response.json().password).toBe("${SECRETS[4]}"); });\ntest("two", () => { const body = response.json(); return body.x === "${SECRETS[0]}"; });` } },
  ];
  for (const r of cases) {
    const t = make(r, vars), all = `${t.code}\n${t.notes.join('\n')}`;
    for (const s of SECRETS) assert.ok(!all.includes(s), `${s} in\n${all}`);
    assert.ok(t.env.length); for (const n of t.env) assert.ok(t.code.includes(`env("${n}")`), n);
  }
});

test('the request: constants for variables, one value for {{$uuid}}, and a multi-line body as a text block', () => {
  const r = { name: 'Create order', method: 'POST', url: '{{baseUrl}}/orders?city={{city}}', headers: [{ k: 'X-Id', v: '{{$uuid}}', on: true }], body: { type: 'json', form: [], text: '{\n  "id": "{{$uuid}}",\n  "qty": {{qty}},\n  "off": "5%"\n}' }, auth: { type: 'bearer', token: '{{tk}}' }, assertions: ['status === 201'] };
  const vars = [{ k: 'baseUrl', v: 'http://localhost:8080' }, { k: 'city', v: 'New York' }, { k: 'qty', v: '3' }, { k: 'tk', v: 'x', secret: true }], t = make(r, vars, { className: 'CreateOrderTest', pkg: 'com.shop' });
  assert.match(t.code, /^package com\.shop;\n\nimport static/); assert.match(t.code, /class CreateOrderTest \{[\s\S]*void createOrder\(\) throws Exception/);
  assert.match(t.code, /String BASE_URL = setting\("BASE_URL", "http:\/\/localhost:8080"\);/);
  assert.match(t.code, /URI\.create\(BASE_URL \+ "\/orders\?city=" \+ encode\(CITY\)\)/);
  assert.match(t.code, /\.header\("X-Id", sentUuid\)/); assert.match(t.code, /\.header\("Authorization", "Bearer " \+ env\("TK"\)\)/);
  assert.match(t.code, /ofString\("""\n {16}\{\n {18}"id": "%s",\n {18}"qty": %s,\n {18}"off": "5%%"\n {16}\}"""\.formatted\(sentUuid, QTY\)\)/);
  assert.deepEqual([t.env, t.notes, t.checks], [['TK'], [], 1]);
  assert.doesNotMatch(t.code, /jackson/); // no check reads the body
  assert.doesNotMatch(make(r, vars, { java: 11 }).code, /"""|formatted/);
});

test('without checks it looks at the status the request had; what is missing is said', () => {
  assert.match(make({ url: 'https://x.test/' }, [], { status: 404 }).code, /assertEquals\(404, response\.statusCode\(\)\)/);
  assert.match(make({ url: 'https://x.test/' }).code, /statusCode\(\) \/ 100 == 2/);
  const t = make({ url: '{{host}}/{{gone}}', auth: { type: 'digest', user: 'u', pass: 'p' }, assertions: ['body.a + 1 === 2'], scripts: { pre: 'vars.set("a", 1)', post: '' } }, [{ k: 'host', v: 'https://x.test' }]);
  assert.match(t.code, /TODO Not turned into Java, because it calculates: body\.a \+ 1 === 2/);
  assert.match(t.notes.join('\n'), /Digest sign-in[\s\S]*body\.a \+ 1[\s\S]*script before sending[\s\S]*\{\{gone\}\}/);
  assert.match(t.code, /API_HOST = setting\("API_HOST"/); // HOST is often set on the computer itself
});

test('Jackson 3 has other names', () => {
  const t = make({ url: 'https://x.test/', assertions: ['typeof body.a === "string"', 'body.b === "c"', 'body !== ""'] }, [], { jackson: 3 });
  assert.match(t.code, /tools\.jackson\.databind\.JsonNode/); assert.match(t.code, /isString\(\)/); assert.doesNotMatch(t.code, /isTextual|fasterxml|JsonProcessing/);
});

test('names, and what the project says', () => {
  assert.deepEqual(['Create order', 'GET /orders/{{id}}', '2nd try', 'Überweisung', '', 'Test', 'order test'].map(classNameFor), ['CreateOrderTest', 'GETOrdersIdTest', 'Request2ndTryTest', 'UberweisungTest', 'RequestTest', 'TestTest', 'OrderTest']);
  assert.deepEqual(['ATest', 'Test', 'class', '1A', 'A B'].map(isClassName), [true, false, false, false, false]);
  assert.deepEqual(['', 'com.shop', 'com.class', 'com..x', 'a/b'].map(isPackage), [true, true, false, false, false]);
  assert.deepEqual(buildHints('<artifactId>spring-boot-starter-parent</artifactId>\n<version>4.0.1</version><java.version>21</java.version>'), { jackson: 3, java: 21 });
  assert.deepEqual(buildHints("id 'org.springframework.boot' version '3.4.0'\nsourceCompatibility = '1.8'"), { jackson: 2, java: 8 });
  assert.deepEqual(testPlace(['m/src/test/java/com/shop/a/ATest.java', 'm\\src\\test\\java\\com\\shop\\b\\BTest.java', 'src/main/java/X.java']), { root: 'm/src/test/java', pkg: 'com.shop' });
  assert.deepEqual(testPlace([]), { root: 'src/test/java', pkg: '' });
});
