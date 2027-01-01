// The Settings check: reading settings files (main/settingsfiles.js) and code (main/codesettings.js) as Spring does, which value wins, that no
// secret leaves the main process (main/settingscheck.js), and the page (renderer/app/settingscheck.js, its view and its actions).
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const require = createRequire(import.meta.url), { settingsCheck } = require('../main/settingscheck.js'), { readCode, placeholders } = require('../main/codesettings.js'), { parseSettings, profileFits } = require('../main/settingsfiles.js');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-')));
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) { const at = path.join(root, dir, f); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); } return path.join(root, dir); };
const RES = 'src/main/resources/', JAVA = 'src/main/java/com/example/';
const ENVS = [{ id: 't', name: 'Test', profiles: 'test' }, { id: 'p', name: 'Preprod', profiles: 'preprod' }];
const check = async (dir, more = {}) => { const r = await settingsCheck({ op: 'check', id: 'run', root: dir, environments: ENVS, ...more }); assert.ok(r.ok, r.error); return r; };
const row = (r, name) => r.rows.find((x) => x.name === name), values = (r, name) => row(r, name).cells.map((x) => (x.state === 'set' ? x.value : x.state));

// PGlite can't start any more once there is a window (below).
const pg = await PGlite.create();
await pg.exec(`CREATE TABLE app_setting (application text, name text, value text);
  INSERT INTO app_setting VALUES ('orders', 'orders.batch.size', '200'), ('orders', 'orders.legacy.mode', 'strict'), ('orders', 'orders.mail.password', 'from-the-table'), ('other', 'orders.batch.size', '7'), ('orders', 'orders.empty', NULL), ('orders', 'ORDERS_RETRY_MAX_ATTEMPTS', '9')`);
const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: n } = s.address(); s.close(() => r(n)); }); });
const server = new PGLiteSocketServer({ db: pg, port, host: '127.0.0.1' }); await server.start();
const connection = { host: '127.0.0.1', port, database: 'postgres', schema: 'public', user: 'postgres', password: 'x', tls: 'off' };
after(async () => { await server.stop(); await pg.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('code: placeholders, defaults and what it can\'t start without, but no comments, plain texts or messages', () => {
  const { reads } = readCode(`/* @Value("\${in.comment}") */ // @Value("\${too}")
    @Value("\${a.b:5}") int a; @Value("#{'\${list:x,y}'.split(',')}") List<String> l;
    @KafkaListener(topics = "\${topic.name}",
      groupId = "\${group:\${topic.name}}") void on() { log("Hello \${person}"); }
    @Pattern(message = "\${validatedValue}") String p;
    @ConditionalOnProperty(prefix = "feature", name = {"one", "two"}, havingValue = "on") class X {}
    String r = env.getRequiredProperty("must"), z = env.getProperty("zone", String.class, "UTC"), n = env.getProperty("may"), s = System.getProperty("user.dir"), v = env.getProperty(PREFIX + "x");`);
  assert.deepEqual(reads.map((r) => [r.name, r.line, r.fallback, r.need]).sort(), [['a.b', 2, '5', ''], ['feature.one', 6, null, ''], ['feature.two', 6, null, ''], ['group', 4, '${topic.name}', ''], ['list', 2, 'x,y', ''],
    ['may', 7, null, 'empty'], ['must', 7, null, 'start'], ['topic.name', 3, null, 'start'], ['topic.name', 4, null, 'start'], ['zone', 7, 'UTC', '']].sort());
  assert.deepEqual(placeholders('${a:${b:c}}').map((x) => [x.name, x.fallback]), [['a', '${b:c}'], ['b', 'c']]);
});
test('code: the fields of @ConfigurationProperties in Java classes, records and Kotlin', () => {
  const of = (code) => { const r = readCode(code); return [...r.reads.map((x) => [x.name, x.fallback, x.need]), ...r.prefixes.map((x) => x.name)]; };
  assert.deepEqual(of(`@ConfigurationProperties(prefix = "pay") @Validated
    public class Pay { private static final int MAX = 1; private String baseUrl; private int timeoutMs = 5_000; private boolean dryRun; private final Api api = new Api(); private Map<String, String> headers = new HashMap<>();
      public String getBaseUrl() { String local = "x"; return baseUrl; }
      static class Api { @NotNull private String key; } }`), [['pay.base-url', null, 'empty'], ['pay.timeout-ms', '5000', ''], ['pay.dry-run', 'false', ''], ['pay.api.key', null, 'empty'], 'pay.headers']);
  assert.deepEqual(of('@ConfigurationProperties("lim") record Lim(@DefaultValue("9") int perMinute, String name, List<String> tags) {}'), [['lim.per-minute', '9', ''], ['lim.name', null, 'empty'], 'lim.tags']);
  assert.deepEqual(of('@ConfigurationProperties("lim")\ndata class Lim(val perMinute: Int = 60, val name: String, val tag: String?)'), [['lim.per-minute', '60', ''], ['lim.name', null, 'empty'], ['lim.tag', null, '']]);
  assert.deepEqual(of('@Bean @ConfigurationProperties("pool") public DataSource pool() { return null; }'), ['pool']);
});
test('files: values as they are written, with their lines; documents; profile expressions', () => {
  const [a, b] = parseSettings('# x\na:\n  b: 010\n  "c.d": yes\n  text: |\n    k: v\n  list:\n    - x\n    - y: 1\n  none:\n---\nz: 2026-01-01\n', 'application.yml');
  assert.deepEqual([...a].map(([k, x]) => [k, x.value, x.line]), [['a.b', '010', 3], ['a.c.d', 'yes', 4], ['a.text', 'k: v\n', 5], ['a.list[0]', 'x', 7], ['a.list[1].y', '1', 7], ['a.none', '', 10]]); assert.deepEqual([...b], [['z', { value: '2026-01-01', line: 12 }]]);
  assert.deepEqual([...parseSettings('export A = "x y"  \r\nB=\n#C=1\nD= \'z\'', '.env')[0]].map(([k, x]) => [k, x.value, x.line]), [['A', 'x y', 1], ['B', '', 2], ['D', 'z', 4]]);
  const p = parseSettings('a = 1\n! note\nb: two\\\n   more\nc\\ d=\\u0041\n#---\na=2', 'x.properties'); assert.deepEqual(p.map((d) => [...d].map(([k, x]) => [k, x.value, x.line])), [[['a', '1', 1], ['b', 'twomore', 3], ['c d', 'A', 5]], [['a', '2', 7]]]);
  for (const [e, on, fits] of [['test', ['test'], true], ['!test', ['test'], false], ['a & (b | !c)', ['a'], true], ['a & b', ['a'], false], ['a,b', ['b'], true]]) assert.equal(profileFits(e, on), fits, e);
});

const service = () => put('orders', {
  [`${JAVA}Job.java`]: `class Job {\n  @Value("\${orders.batch.size:500}") int size;\n  @Value("\${orders.retry.max-attempts}") int retry;\n  @Value("\${orders.mail.password}") String pass;\n  @Value("\${orders.report:false}") boolean report;\n  @Value("\${AWS_REGION}") String region;\n  String f = settings.get("orders.by.name");\n}`,
  'src/test/java/JobTest.java': '@Value("${only.in.tests}") String x;',
  [`${RES}application.yml`]: 'server.port: 8080\norders:\n  batch.size: 400\n  by.name: 1\n  link: http://host/${orders.mail.password}\n  host: ${ORDERS_HOST}\n  url: ${DB_LINK:jdbc:postgresql://h/db?password=letmein9}\n---\nspring.config.activate.on-profile: preprod\norders.left: 1\n',
  [`${RES}application-test.yml`]: 'orders:\n  retry:\n    maxAttempts: 3\n  mail.password: test-secret-1\n  batch.size: 300\n  note: uses test-secret-1 here\n',
  [`${RES}application-preprod.properties`]: 'orders.batch.size=1000\norders.mail.password=pre-secret-2\n',
});
test('the strongest place wins, and what is missing, differs or is left over is told apart', async () => {
  const dir = service(), r = await check(dir);
  assert.deepEqual(values(r, 'orders.batch.size'), ['300', '1000']); assert.equal(row(r, 'orders.batch.size').status, 'different'); assert.deepEqual(row(r, 'orders.batch.size').fallbacks[0].value, '500');
  assert.deepEqual(row(r, 'orders.batch.size').layers.map((l) => l.cells.map((x) => x.value ?? x.state)), [['none', 'none'], ['none', 'none'], ['300', '1000'], ['400', '400'], ['500', '500']]);
  assert.deepEqual(values(r, 'orders.retry.max-attempts'), ['3', 'none']); assert.equal(row(r, 'orders.retry.max-attempts').status, 'missing'); assert.equal(row(r, 'orders.retry.max-attempts').need, 'start');
  assert.equal(row(r, 'orders.report').status, 'same'); assert.equal(row(r, 'AWS_REGION').status, 'outside'); assert.equal(row(r, 'orders.host').status, 'unread'); assert.equal(row(r, 'server.port').status, 'same');
  assert.equal(row(r, 'orders.by.name').read.line, 7); assert.equal(row(r, 'orders.left').status, 'unread'); assert.equal(row(r, 'only.in.tests'), undefined); assert.ok(!r.rows.some((x) => x.name.startsWith('spring.config')));
  assert.deepEqual(values(await check(dir, { order: ['code', 'base', 'profile'] }), 'orders.batch.size'), ['500', '500']);
  const l = await settingsCheck({ op: 'look', root: dir }); assert.equal(l.files, 3); assert.deepEqual(l.profiles, ['preprod', 'test']);
});
test('no secret leaves the main process: by name, by shape, filled in, repeated, or one that was asked to be hidden', async () => {
  const dir = service(), r = await check(dir, { hide: ['orders.b*'] }), all = JSON.stringify(r);
  for (const s of ['test-secret-1', 'pre-secret-2', 'letmein9']) assert.ok(!all.includes(s), s);
  for (const n of ['orders.mail.password', 'orders.link', 'orders.url', 'orders.note', 'orders.batch.size']) { assert.ok(row(r, n).hidden, n); assert.ok(row(r, n).cells.every((x) => !('value' in x)), n); }
  assert.equal(row(r, 'orders.mail.password').status, 'different'); assert.deepEqual(row(r, 'orders.mail.password').cells.map((x) => x.same), [0, 1]); assert.ok(!row(r, 'orders.report').hidden);
  const bad = await check(put('bad', { [`${RES}application.yml`]: 'a: 1\npassword: "hunter2-secret\nb: 2\n' })); assert.match(bad.warnings[0], /application\.yml was not read/); assert.ok(!JSON.stringify(bad).includes('hunter2'));
});
test('the database table: its rows win, other rows are left out, and one that can\'t be read isn\'t called missing', async () => {
  const dir = service(), table = { table: 'app_setting', name: 'name', value: 'value', where: 'application = \'orders\' -- mine' };
  const r = await check(dir, { table, environments: [{ ...ENVS[0], connection }] });
  assert.deepEqual(values(r, 'orders.batch.size'), ['200']); assert.equal(row(r, 'orders.batch.size').cells[0].source, 'table'); assert.equal(row(r, 'orders.legacy.mode').status, 'unread'); assert.deepEqual(values(r, 'orders.retry.max-attempts'), ['9']);
  assert.ok(row(r, 'orders.mail.password').hidden); assert.ok(!JSON.stringify(r).includes('from-the-table')); assert.equal(row(r, 'orders.empty'), undefined);
  assert.match((await check(dir, { table: { ...table, where: '' }, environments: [{ ...ENVS[0], connection }] })).warnings[0], /different values for orders\.batch\.size/);
  const half = await check(dir, { table }); assert.equal(row(half, 'orders.retry.max-attempts').status, 'unknown'); assert.match(half.warnings.join(), /Test: choose a database connection/);
  for (const t of [{ table: 'a; DROP TABLE app_setting' }, { name: 'name) FROM x --' }, { value: '' }]) assert.equal((await settingsCheck({ op: 'check', id: 'x', root: dir, environments: ENVS, table: { ...table, ...t } })).ok, false);
  const sly = await check(dir, { table: { ...table, where: 'true); DELETE FROM app_setting; --' }, environments: [{ ...ENVS[0], connection }] }); assert.match(sly.warnings.join(), /was not read/);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM app_setting')).rows[0].n, 6);
});
test('profile groups, a file beside them, and a folder with several programs', async () => {
  const dir = put('grouped', { [`${RES}application.yml`]: 'spring.profiles.group.test: [cloud, eu]\napp.a: 1\n', [`${RES}application-cloud.yml`]: 'app.a: 2', [`${RES}application-eu.yml`]: 'app.a: 3', 'extra.env': 'APP_A="4"\n' });
  assert.deepEqual(values(await check(dir), 'app.a'), ['3', '1']); assert.match((await check(dir)).warnings.join(), /Preprod: no settings file is for the profile preprod/);
  assert.deepEqual(values(await check(dir, { environments: [{ ...ENVS[0], file: 'extra.env' }] }), 'app.a'), ['4']);
  const two = put('two', { [`one/${RES}application.yml`]: 'x.a: 1', [`one/${JAVA}A.java`]: '@Value("${x.a}") String a;', [`two/${RES}application.yml`]: 'x.b: 1', [`two/${JAVA}B.java`]: '@Value("${x.b}") String b;', [`lib/${JAVA}C.java`]: '@Value("${x.c:1}") String c;' });
  const r = await settingsCheck({ op: 'check', id: 'x', root: two, environments: ENVS }); assert.equal(r.kind, 'services'); assert.deepEqual(r.services, ['one', 'two']);
  assert.deepEqual((await check(two, { service: 'two' })).rows.map((x) => x.name), ['x.b', 'x.c']);
});

// ---- the page
const noop = () => {}, asked = []; let copied = '';
const api = { storageSet: noop, settingsCheck: async (op, a) => { asked.push([op, a]); return settingsCheck({ op, ...a }); } };
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), addEventListener: noop, dispatchEvent: noop };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel', clipboard: { writeText: async (t) => { copied = t; } } } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject, general } = await import('../renderer/app/store.js');
const { checkOf } = await import('../renderer/app/settingscheck.js');
const { settingsCheckActions: A, onSettingsCheckInput } = await import('../renderer/app/actions/settingscheck.js');
const { settingsCheckPageHtml: page } = await import('../renderer/app/views/settingscheck.js');
const { closeTabs } = await import('../renderer/app/actions/core.js');
const { buildBackup, restoreBackup } = await import('../renderer/app/backup.js');
const { movePaths } = await import('../renderer/app/copies.js');
beforeEach(() => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); delete DB.general; normalizeDB(DB); S.projectId = null; S.groups = []; });

test('the page: set up from the profiles that are there, check, mark as meant, hide, copy, and forget on close', async () => {
  const p = addProject('Shop <b>'); p.codeFolder = service(); S.projectId = p.id; const c = checkOf(p.id);
  await A['open-settingscheck'](); assert.deepEqual(c.draft.environments.map((e) => [e.name, e.profiles]), [['Preprod', 'preprod'], ['Test', 'test']]); assert.match(page(), /Settings check: Shop &lt;b&gt;[\s\S]*Found 3 settings files and 5 settings/);
  onSettingsCheckInput({ id: 'sc-hide', dataset: { sc: 'hide' }, value: '*.note' }); await A['sc-save'](); assert.equal(p.settingsCheck.hide, '*.note'); assert.ok(!('result' in p.settingsCheck));
  assert.match(page(), /Missing in Preprod[\s\S]*may not start there/); assert.match(page(), /Secret: compared, but not shown/); assert.doesNotMatch(page(), /test-secret-1/);
  A['sc-open']({ name: 'orders.batch.size' }); assert.match(page(), /sc-wins"><span class="sc-value">1000<[\s\S]*Open Job\.java, line 2[\s\S]*Open application-preprod\.properties, line 1/);
  A['sc-expected'](); assert.deepEqual(p.settingsCheck.expected, ['orders.batch.size']); assert.match(page(), /Meant to differ <b>1<\/b>/);
  await A['sc-status']({ status: 'all' }); await A['sc-copy'](); assert.match(copied, /orders\.batch\.size: Meant to differ\n {2}Preprod: 1000 \(application-preprod\.properties\)/); assert.match(copied, /orders\.mail\.password: Different\n {2}Preprod: hidden/);
  A['sc-hide'](); assert.equal(p.settingsCheck.hide, '*.note, orders.batch.size'); assert.ok(!JSON.stringify(c.result).includes('"1000"')); assert.ok(!JSON.stringify(DB).includes('1000'));
  closeTabs(['p:settingscheck']); assert.equal(c.result, null);
});
test('it works without a project, and its connections and folders follow a restore and a move', async () => {
  assert.match((await A['open-settingscheck'](), page()), /<h3>Settings check<\/h3>[\s\S]*Choose the folder of the code/);
  const p = addProject('Shop'); p.databases.push({ id: 'd1', name: 'Shop (test)' }); p.settingsCheck = { codeFolder: '/a/code', environments: [{ id: 'e', name: 'Test', profiles: '', databaseId: 'd1', file: '/a/x.env' }], expected: [] };
  movePaths(p, ['/a'], '/b'); assert.equal(p.settingsCheck.codeFolder, '/b/code'); assert.equal(p.settingsCheck.environments[0].file, '/b/x.env');
  general().settingsCheck = { codeFolder: '/g', environments: [], expected: [] }; const b = buildBackup({});
  restoreBackup(b, { projects: [p.id], sameName: 'copy' }); const q = DB.projects.find((x) => x !== p); assert.equal(q.settingsCheck.environments[0].databaseId, q.databases[0].id); assert.notEqual(q.databases[0].id, 'd1');
});
