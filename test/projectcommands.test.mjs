// Project Commands: finding the files and the services (main/projectcommands.js), changing one entry of a file without touching
// the rest (commandfile.js), and what an entry becomes: a query, a request, a curl command (projectcommands.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'Linux' };
const { find, serviceOf, createWatch } = createRequire(import.meta.url)('../main/projectcommands.js');
const { readEntries, changeEntry, entryFrom } = await import('../renderer/app/commandfile.js');
const { take, grouped, entryAt, docSources, keyOf, sqlOf, curlFor, requestFrom, headersFrom, headerLines, secretIn, operationCurl } = await import('../renderer/app/projectcommands.js');
const { S } = await import('../renderer/app/store.js');
const { analyzeSpec } = await import('../renderer/app/openapi/spec.js');
const { commandsHtml, operationAt } = await import('../renderer/app/views/commands.js');
const { cacheSpec } = await import('../renderer/app/openapi/registry.js');
const { DB, addProject, normalizeDB } = await import('../renderer/app/store.js');

function tree(t, files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-commands-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
  return dir;
}

test('finds every file and service below a folder, also ignored ones, but not in node_modules', async (t) => {
  const dir = tree(t, {
    '.gitignore': '.vscode\n', '.vscode/commands.json': '[{"name":"All","command":"make"}]', 'orders/.vscode/commands.json': '[{"name":"Build","command":"./gradlew build","category":"Build"}, {"name":"x"}]', 'orders/.vscode/other.json': '[]',
    'billing/.vscode/commands.json': '[{', 'billing/.vscode/endpoints.json': '[{"name":"Pay","url":"/pay","method":"post"}]', 'web/node_modules/a/.vscode/commands.json': '[]',
    'orders/src/main/resources/application.properties': 'server.port=8081\nserver.servlet.context-path=/orders/\n', 'orders/src/test/resources/application.properties': 'server.port=1',
  });
  const found = await find([dir, path.join(dir, 'orders')]);
  assert.deepEqual(found.files.map((f) => [path.relative(dir, f.path).replaceAll(path.sep, '/'), path.relative(dir, f.dir), f.kind]), [['.vscode/commands.json', '', 'commands'], ['billing/.vscode/commands.json', 'billing', 'commands'], ['billing/.vscode/endpoints.json', 'billing', 'endpoints'], ['orders/.vscode/commands.json', 'orders', 'commands']]);
  assert.deepEqual(found.services.map((s) => [path.relative(dir, s.dir), s.docs]), [['orders', 'http://localhost:8081/orders/v3/api-docs']]);
  Object.assign(S.commands, take(found, [dir]), { loaded: true });
  assert.deepEqual(grouped('commands').map((f) => [f.project, f.categories.map((c) => [c.name, c.entries.map((e) => e.name)])]), [[path.basename(dir), [['Other', ['All']]]], ['orders', [['Build', ['Build']]]]]);
  assert.deepEqual(S.commands.problems.map((p) => [p.project, p.why]), [['billing', 'not valid JSON, near line 1'], ['orders', 'entry 2 has no command. The others are listed.']]);
  assert.deepEqual(grouped('commands', 'orders GRADLEW').map((f) => f.project), ['orders']);
  assert.equal(entryAt(keyOf(path.join(dir, 'orders/.vscode/commands.json'), 0)).entry.command, './gradlew build');
});

test('a change to a file is noticed, one to another file beside it is not', async (t) => {
  const dir = tree(t, { '.vscode/commands.json': '[]' }); let told = 0;
  const follow = createWatch(() => told++); follow([path.join(dir, '.vscode')]); t.after(() => follow([]));
  await new Promise((r) => setTimeout(r, 500)); told = 0; // macOS still tells of the file made just before
  fs.writeFileSync(path.join(dir, '.vscode/settings.json'), '{}'); await new Promise((r) => setTimeout(r, 350)); assert.equal(told, 0);
  fs.writeFileSync(path.join(dir, '.vscode/commands.json'), '[ ]'); await new Promise((r) => setTimeout(r, 350)); assert.equal(told, 1);
});

test('the address of a Spring service, from its settings', () => {
  const at = (text, name = 'application.properties') => { const s = serviceOf(text, name); return s && (s.docs || s.why); };
  assert.equal(at(''), 'http://localhost:8080/v3/api-docs');
  assert.equal(at('# server.port=1\nserver.port = ${PORT:9090}\nspringdoc.api-docs.path=/docs'), 'http://localhost:9090/docs');
  assert.equal(at('server:\n  port: 8443\n  ssl:\n    key-store: classpath:k.p12\nspring:\n  webflux:\n    base-path: /api\n---\nserver:\n  port: 1\n', 'application.yml'), 'https://localhost:8443/api/v3/api-docs');
  assert.match(at('server.port=0'), /different port/); assert.match(at('server.port=${ORDERS_PORT}'), /Its port is set as/);
  assert.match(at('server: [', 'application.yml'), /could not be read/); assert.equal(at('spring.main.web-application-type=none'), null);
});

test('one entry is changed, added or removed, and the rest of the file stays as it was', () => {
  const text = '// ours\n[\n  // build\n  { "name": "A", "command": "a \\"[,]\\" // no" }, // first\n  { "name": "B", "command": "b", "extra": 1 },\n]\n';
  const names = (s) => readEntries(s, 'commands').entries.map((e) => e.name);
  assert.deepEqual(names(text), ['A', 'B']); assert.equal(readEntries(text, 'commands').entries[0].command, 'a "[,]" // no');
  assert.equal(changeEntry(text, 1, entryFrom({ name: 'B', command: 'b', extra: 1 }, { command: 'c', description: '' })), text.replace('"b"', '"c"'));
  assert.equal(changeEntry(text, null, { name: 'C', command: 'c' }), text.replace('"extra": 1 },', '"extra": 1 },\n  { "name": "C", "command": "c" }'));
  assert.deepEqual(names(changeEntry(text, 0, null)), ['B']); assert.match(changeEntry(text, 0, null), /\/\/ build/);
  const none = changeEntry(changeEntry(text, 1, null), 0, null); assert.deepEqual(names(none), []); assert.deepEqual(names(changeEntry(none, null, { name: 'N', command: 'n' })), ['N']);
  const win = '[\r\n    {\r\n        "name": "A",\r\n        "command": "a"\r\n    }\r\n]';
  assert.equal(changeEntry(win, null, { name: 'B', command: 'b' }), '[\r\n    {\r\n        "name": "A",\r\n        "command": "a"\r\n    },\r\n    {\r\n        "name": "B",\r\n        "command": "b"\r\n    }\r\n]');
  assert.deepEqual(names(changeEntry('', null, { name: 'B', command: 'b' })), ['B']); assert.deepEqual(names(changeEntry('[]', null, { name: 'B', command: 'b' })), ['B']);
  assert.deepEqual(Object.keys(entryFrom({}, { name: 'a', category: 'c', shell: '', command: 'x' })), ['name', 'command', 'category']);
  assert.throws(() => readEntries('[\n {"name": }\n]', 'commands'), /near line 2/);
  assert.throws(() => readEntries('{}', 'commands'), /should hold a list/); assert.throws(() => readEntries('[\n{"name" 1}]', 'commands'), /not valid JSON/);
});

test('SQL: the query of a psql command, and what cannot run read-only here', () => {
  assert.deepEqual(sqlOf('psql -d mydb -c "SELECT * FROM users LIMIT 20;"'), { sql: 'SELECT * FROM users LIMIT 20;', database: 'mydb' });
  assert.deepEqual(sqlOf("PGPASSWORD=x psql --dbname=a --command='select 1 | 2'"), { sql: 'select 1 | 2', database: 'a' });
  assert.match(sqlOf('psql -d mydb -c "\\dt"').sql, /information_schema\.tables/);
  assert.equal(sqlOf('-- all\nselect 1').sql, '-- all\nselect 1');
  for (const [c, why] of [['psql -c "\\du"', /\\du is a command of psql/], ['psql -c "select 1" | wc', /more than one/], ['psql -c "select 1" -c "select 2"', /more than one query/], ['psql -f a.sql', /a file/], ['psql', /no query/], ['rm -rf x', /neither/], ['psql -c "$(cat x)"; ls', /more than one/]]) assert.match(sqlOf(c).why, why);
});

test('curl: the token stays a variable for the shell, and nothing else in it is expanded', () => {
  const curl = curlFor({ method: 'POST', url: "http://h/a?b='$HOME'", headers: { 'X-A': '$HOME`id`', 'X-T': '"$AUTH_TOKEN" `id` $HOME' }, body: "{\"a\":\"it's $HOME\"}", token: true });
  if (process.platform !== 'win32') {
    const args = execFileSync('/bin/sh', ['-c', `curl() { printf '%s\\n' "$@"; }\n${curl}`], { env: { AUTH_TOKEN: 'tok', HOME: '/h' } }).toString().trim().split('\n');
    assert.deepEqual(args, ['-X', 'POST', "http://h/a?b='$HOME'", '-H', 'X-A: $HOME`id`', '--data-raw', '{"a":"it\'s $HOME"}', '-H', 'X-T: "tok" `id` $HOME', '-H', 'Authorization: Bearer tok']);
  }
  const a = analyzeSpec({ openapi: '3.0.0', info: {}, security: [{ t: [] }], paths: { '/o/{id}': { post: { parameters: [{ name: 'id', in: 'path', example: 'A 1' }], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { n: { type: 'integer' } } } } } }, responses: {} } } }, components: { securitySchemes: { t: { type: 'http', scheme: 'bearer' } } } });
  const op = operationCurl(a, a.operations[0], 'http://localhost:1/api');
  assert.match(op, /'http:\/\/localhost:1\/api\/o\/A%201'/); assert.match(op, /-H 'Content-Type: application\/json'/); assert.match(op, /-H "Authorization: Bearer \$AUTH_TOKEN"$/);
});

test('endpoints as requests, headers as lines, and credentials written out', () => {
  const e = (x) => readEntries(JSON.stringify([{ name: 'n', url: '/a', ...x }]), 'endpoints').entries[0];
  const r = requestFrom(e({ method: 'post', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ${AUTH_TOKEN}' }, payload: { a: 1 } }));
  assert.equal(r.url, '{{baseUrl}}/a'); assert.equal(r.method, 'POST'); assert.equal(r.body.type, 'json'); assert.deepEqual(JSON.parse(r.body.text), { a: 1 });
  assert.deepEqual(r.headers, [{ k: 'Authorization', v: 'Bearer {{AUTH_TOKEN}}', on: true }]);
  assert.equal(requestFrom(e({ url: 'https://h/x' })).url, 'https://h/x'); assert.equal(requestFrom(e({ payload: 'a=1' })).body.type, 'raw');
  assert.deepEqual(headersFrom(headerLines({ A: 'b: c', D: '' })), { A: 'b: c', D: '' });
  assert.equal(secretIn({ Authorization: 'Bearer eyJabc' }), 'Authorization'); assert.equal(secretIn({ Authorization: 'Bearer $AUTH_TOKEN', 'X-Api-Key': '{{key}}', Accept: 'x' }), ''); assert.equal(secretIn({ 'X-Api-Key': 'k1' }), 'X-Api-Key');
});

test('the view escapes what a file says', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  const p = addProject('Shop'); p.codeFolder = '/x'; S.projectId = p.id;
  const file = (kind, e) => ({ path: `/x/.vscode/${kind}`, dir: '/x', kind, project: 'x', where: '', seen: {}, entries: readEntries(JSON.stringify([e]), kind).entries });
  Object.assign(S.commands, { loaded: true, problems: [], services: [], files: [file('commands', { name: '<b>n</b>', command: '<img src=x>', category: '"><i>', shell: '<u>' }), file('endpoints', { name: 'e', url: '/<s>', scope: '<s>', headers: { a: '<s>' } })], open: new Map([['/x/.vscode/commands#0', ''], ['/x/.vscode/endpoints#0', '']]) });
  for (const f of S.commands.files) S.commands.unfolded.add(`${f.path}\n${f.entries[0].category}`);
  for (const tab of ['commands', 'endpoints']) { S.commands.tab = tab; assert.match(commandsHtml(), /cmd-body/); assert.ok(!/<(b>n|img|i>|u>|s>)/.test(commandsHtml())); }
});

test('groups start closed, a search opens them, and a project is named only beside another', () => {
  const file = (dir) => ({ path: `/x/${dir}/.vscode/commands.json`, dir: `/x/${dir}`, kind: 'commands', project: dir, where: '', seen: {}, entries: readEntries('[{"name":"Build","command":"make","category":"Dev","shell":"bash"}]', 'commands').entries });
  Object.assign(S.commands, { tab: 'commands', filter: '', files: [file('orders')], open: new Map(), unfolded: new Set() });
  assert.match(commandsHtml(), />Dev</); assert.doesNotMatch(commandsHtml(), /cmd-item|cmd-project/);
  S.commands.filter = 'build'; assert.match(commandsHtml(), /<b>Build<\/b><span class="cmd-kind">bash</); S.commands.filter = '';
  S.commands.files.push(file('billing')); assert.equal(commandsHtml().match(/class="cmd-project"/g).length, 2);
});

test('the Swagger tab: whom it asks, and the operations of what was read', () => {
  const docs = 'http://localhost:8080/v3/api-docs', p = DB.projects[0];
  Object.assign(S.commands, { tab: 'swagger', filter: '', services: [{ path: '/x/a', project: 'orders', docs }, { path: '/x/b', project: 'billing', docs }, { path: '/x/c', project: 'odd', why: 'It takes a different port at each start' }], unread: new Map([[docs, 'Nothing <answers>']]) });
  assert.deepEqual(docSources(), [{ name: 'orders, billing', location: docs, meta: null }]);
  assert.match(commandsHtml(), /Nothing &lt;answers&gt;/); assert.match(commandsHtml(), /Nothing fetched yet/); assert.match(commandsHtml(), /odd: It takes a different port/);
  cacheSpec('d1', { openapi: '3.0.0', info: {}, paths: { '/o': { get: { tags: ['<b>'], summary: '<i>', responses: {} } } } });
  DB.settings.apiDocs = [{ id: 'd1', title: 'Orders', source: { type: 'url', location: docs }, importedAt: 0 }];
  S.commands.unfolded.add('d1\n<b>'); S.commands.open.set('d1\nGET /o', '');
  const html = commandsHtml(); assert.match(html, /data-action="cmd-op-request" data-key="d1\nGET \/o"/); assert.match(html, /Below is what it said/); assert.doesNotMatch(html, /<i>|<b><b>/);
  assert.equal(operationAt('d1\nGET /o').op.path, '/o'); assert.equal(operationAt('/x/.vscode/commands.json#0'), null);
  p.docsUrl = 'https://localhost:9/docs'; assert.equal(docSources()[1].name, 'localhost:9/docs');
});
