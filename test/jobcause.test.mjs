// "Find the cause" of a failed AWS Batch job: the errors and ids in its logs (main/joblog.js), the commits that were new in it (main/suspects.js, with a
// real repository), its rows (main/db.js, with a real Postgres), what the page makes of them, and what Claude is given and may answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import schema from '../docs/api-client.schema.json' with { type: 'json' };
import { startPostgres } from './fixtures/postgres.mjs';

const pg = await startPostgres(); // before there is a window: PGlite takes this for a browser then
const require = createRequire(import.meta.url);
const { scanJobLogs } = require('../main/joblog.js'), { suspects, placesIn } = require('../main/suspects.js'), { runEach } = require('../main/db.js'), { JOBS } = require('../main/aijobs.js');

const H = 3600e3, NOW = Date.parse('2026-12-30T02:00:00Z'), asked = []; let builds = {}, remote = { server: 's', path: 'shop/orders' }, jobs = [], logs = {}, answer = null;
const api = {
  aws: async (op, a) => { asked.push([op, a]); if (op === 'jobs') return { ok: true, jobs: jobs.filter((j) => j.name.startsWith(a.name)), next: '' }; if (op === 'job') return { ok: true, item: jobs.find((j) => j.id === a.job) }; if (op === 'log') return logs[a.stream] ? { ok: true, lines: logs[a.stream], older: '', newer: 'n' } : { ok: false, error: 'CloudWatch has no such log' }; return { ok: true, ready: true, profiles: [] }; },
  jobLogScan: async (o) => { try { return { ok: true, ...scanJobLogs(structuredClone(o)) }; } catch (err) { return { ok: false, error: err.message }; } },
  dbEach: async (o) => { asked.push(['dbEach', o]); return runEach(o); },
  gitRepo: async (op, a) => { asked.push([op, a]); try { return { ok: true, ...await suspects(a) }; } catch (err) { return { ok: false, error: err.message, missing: !!err.missing }; } },
  gitlab: async (op, a) => { asked.push([op, a]); if (op === 'find') return { ok: true, place: remote, servers: [{ id: 's', url: 'https://gitlab.example.com' }], hosts: ['git.example.org'] }; const b = builds[a.number]; return b ? { ok: true, build: { id: a.number * 10, number: a.number, status: 'success', ref: 'main', created: new Date(NOW - 20 * H).toISOString(), url: `https://gitlab.example.com/x/${a.number}`, title: 'Title', ...b } } : { ok: false, error: `GitLab has no pipeline number ${a.number} in shop/orders` }; },
  claudeChat: async (op, a) => { asked.push([op, a]); return op === 'clean' ? { ok: true, texts: a.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) } : op === 'job' ? { ok: true, answer } : { ok: true, chats: [], models: [], profiles: [] }; },
};
const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop, ...api }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), addEventListener: noop, dispatchEvent: noop };
globalThis.navigator ||= { platform: 'MacIntel' };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject, general, currentPlace } = await import('../renderer/app/store.js');
const J = await import('../renderer/app/jobcause.js');
const { jobCauseActions, onJobCauseChange, onJobCauseInput } = await import('../renderer/app/actions/jobcause.js');
const { jobCausePageHtml, findCauseHtml } = await import('../renderer/app/views/jobcause.js');
const { readBuild } = await import('../renderer/app/actions/jobbuild.js'), { buildHtml } = await import('../renderer/app/views/jobbuild.js');
const { awsState } = await import('../renderer/app/aws.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { exportNative } = await import('../renderer/app/collection.js');

// ---- a repository with two releases
const SRC = 'src/main/java/com/example/shop', dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cause-'))), hashes = {};
const git = (args, at) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com', ...(at && { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }) } }).trim();
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const commit = (name, hoursAgo, files) => { for (const [f, t] of Object.entries(files)) put(f, t); git(['add', '-A']); git(['commit', '-qm', name], new Date(NOW - hoursAgo * H).toISOString()); hashes[name] = git(['rev-parse', 'HEAD']); };
const lines = (n, x = {}) => `${Array.from({ length: n }, (_, i) => x[i + 1] || `  // ${i + 1}`).join('\n')}\n`;
const EXPORTER = `${SRC}/OrderExporter.java`, NIGHTLY = `${SRC}/NightlyExport.java`;
before(() => {
  git(['init', '-qb', 'main']);
  commit('Start', 200, { [EXPORTER]: lines(80), [NIGHTLY]: lines(60), 'README.md': 'x' }); git(['tag', '2.14.0']);
  commit('Read the export size from settings', 15, { [NIGHTLY]: lines(60, { 5: '  int size;' }) });
  commit('Export guest orders too', 10, { [EXPORTER]: lines(80, { 58: '  String city = order.customer().getAddress().city();' }) });
  commit('Say how to run it', 9, { 'README.md': 'y' }); git(['tag', '-am', 'Release', 'v2.15.0']);
  commit('Not released yet', 1, { [EXPORTER]: `// moved down\n${lines(80)}` });
});
after(async () => { await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

// ---- a job, its log and its rows
const job = (id, x = {}) => ({ id, name: 'nightly-export', status: 'FAILED', why: 'Essential container in task exited', reason: '', created: NOW - H / 60, started: NOW, stopped: NOW + 240e3, exitCode: 3, queue: 'nightly', definition: 'orders:8', attempts: 1, images: ['1.dkr.ecr.eu-west-1.amazonaws.com/shop/orders:2.15.0'], logs: [{ label: 'Log', stream: 's1', group: '/jobs', region: '' }], index: null, kind: '', driver: '', ...x });
const passed = (x = {}) => job('ok', { status: 'SUCCEEDED', created: NOW - 24 * H, started: NOW - 24 * H, exitCode: 0, images: ['1.dkr.ecr.eu-west-1.amazonaws.com/shop/orders:2.14.0'], ...x });
const trace = (id) => [`2026-12-30 02:01:0${id % 10} ERROR c.e.shop.OrderExporter : Could not export order=${id} password=hunter2`, 'java.lang.NullPointerException: Customer.getAddress() is null', '\tat com.example.shop.OrderExporter.export(OrderExporter.java:58)', '\tat com.example.shop.NightlyExport.run(NightlyExport.java:37)', '\tat java.base/java.lang.Thread.run(Thread.java:1583)'];
const LOG = [1, 2, 3, 4, 5, 6].flatMap((n) => (n % 2 ? trace(n) : [`INFO Exported order=${n}`])).map((t, i) => [NOW + 60e3 + i * 1000, t]);
const HOUR = (h) => new Date(NOW - h * H).toISOString();
before(async () => {
  await pg.admin(`CREATE TABLE aw_test.orders (id int PRIMARY KEY, kind text, address_id int, updated_at timestamptz);
    INSERT INTO aw_test.orders SELECT n, CASE WHEN n % 2 = 1 THEN 'GUEST' ELSE 'MEMBER' END, CASE WHEN n % 2 = 0 THEN n END, '${HOUR(3)}' FROM generate_series(1, 6) n;`);
});
function setUp(place = null, extra = {}) {
  Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); delete DB.general; normalizeDB(DB); S.projectId = null;
  const p = place === 'project' ? addProject('Shop') : general(); if (place === 'project') S.projectId = p.id;
  p.databases.push({ ...pg.connection, id: 'd1', name: 'Shop (staging)' }); p.queries.push({ id: 'q1', name: 'Order by id', databaseId: 'd1', sql: 'SELECT * FROM orders WHERE id = {{recordId}}::int' }, { id: 'q2', name: 'All', databaseId: 'd1', sql: 'SELECT 1' });
  J.saveFor(p, 'nightly-export', { idPattern: 'order=(\\d+)', queryId: 'q1', changed: 'updated_at', folder: dir, findBy: 'tag', ...extra });
  asked.length = 0; logs = { s1: LOG }; jobs = [job('bad'), passed()]; return p;
}
async function find(p, j = jobs[0]) { awsState(p.id).open = { id: j.id, item: j }; await jobCauseActions['jc-find'](); return J.causeOf(p.id); }
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const page = () => text(jobCausePageHtml());

test('runs of one job are told apart from other jobs, and images by their tag', () => {
  for (const n of ['nightly-export-20261230', 'nightly-export-2026-12-30', 'nightly-export-2026-12-30T02:00:00Z', 'nightly-export_1735524000000', 'nightly-export-3f2b8c1e-8a4d-4c55-9c7e-0d5b7f2f1a10', 'nightly-export']) assert.equal(J.jobKey(n), 'nightly-export', n);
  for (const n of ['price-import-v2', 'import-2', 'export-decade', '20261230', 'export-eu-west-1']) assert.equal(J.jobKey(n), n);
  assert.deepEqual(J.imageOf('host:5000/a/orders:2.1@sha256:abc'), { name: 'orders', tag: '2.1', digest: 'sha256:abc' }); assert.deepEqual(J.imageOf('host:5000/orders'), { name: 'orders', tag: '', digest: '' });
  assert.ok(J.moves('orders') && J.moves('orders:latest') && !J.moves('orders:2.1') && !J.moves('orders@sha256:abc'));
});
test('the log: errors by cause, ids in errors beside the others, and where the first error is', () => {
  const r = scanJobLogs({ logs: [{ lines: [[1, 'INFO order=1'], [2, 'started']] }, { lines: [[3, 'INFO order=2'], [4, `ERROR order=1 failed\njava.lang.IllegalStateException: no\n\tat a.B.c(B.java:1)`], [5, 'INFO order=3']] }], options: { idPattern: 'order=(\\d+)' } });
  assert.deepEqual([r.failing, r.others, r.first, r.total, r.found], [['1'], ['2', '3'], { log: 1, line: 1 }, 1, ['order=1', 'order=2']]);
  assert.equal(r.groups[0].source, 'B.java:1'); assert.equal(r.groups[0].first.at, 4);
  const none = scanJobLogs({ logs: [{ lines: [[1, 'Killed']] }], options: null }); assert.deepEqual([none.first, none.tail, none.groups], [null, ['Killed'], []]);
  assert.throws(() => scanJobLogs({ logs: [], options: { idPattern: '(' } }), /valid regular expression/);
});
test('lines of a stack trace find the one file they mean', () => {
  const files = ['a/src/com/x/Pay.java', 'b/src/com/y/Pay.java', 'web/app.ts', 'z/web/app.ts'];
  assert.deepEqual(placesIn(files, ['at com.y.Pay.go(Pay.java:7)', 'at com.z.Pay.go(Pay.java:7)', 'at java.util.List.of(List.java:3)', '/srv/z/web/app.ts:4:2 failed', 'Pay.java:9: error']), [{ path: 'b/src/com/y/Pay.java', line: 7 }, { path: 'z/web/app.ts', line: 4 }]);
});

const T = { folder: '', throws: ['at com.example.shop.OrderExporter.export(OrderExporter.java:58)'], trace: trace(1) };
const rates = (r) => J.rated(r).map((c) => [c.rate, c.subject]);
test('commits by tag: only what was new in the run, rated by the lines and files the errors name, as they were then', async () => {
  const r = await suspects({ ...T, folder: dir, tags: ['2.14.0', '2.15.0'] });
  assert.deepEqual([r.by, r.was.name, r.now.name, r.back], ['tag', '2.14.0', 'v2.15.0', 0]);
  assert.deepEqual(rates(r), [['likely', 'Export guest orders too'], ['possible', 'Read the export size from settings'], ['unlikely', 'Say how to run it']]);
  assert.match(J.rated(r)[0].reason, /line 58 of OrderExporter\.java/); assert.deepEqual(r.code.map((f) => [f.path, f.lines, f.from]), [[EXPORTER, [58], 18], [NIGHTLY, [37], 1]]);
  assert.match(r.code[0].text.split('\n')[40], /getAddress/, 'the line as it was in the run'); assert.deepEqual(r.patches.map((p) => p.hash), [hashes['Export guest orders too'], hashes['Read the export size from settings']]);
});
test('commits by the id in a tag, and never by a date that looks like one', async () => {
  const [a, b] = ['Read the export size from settings', 'Export guest orders too'].map((n) => hashes[n].slice(0, 12));
  const r = await suspects({ ...T, folder: dir, by: 'id', tags: [`main-${a}`, `build.7-g${b}`] });
  if (/[a-f]/.test(a) && /\d/.test(a) && /[a-f]/.test(b) && /\d/.test(b)) assert.deepEqual([r.by, rates(r)], ['id', [['likely', 'Export guest orders too']]]);
  const d = await suspects({ ...T, folder: dir, tags: ['20261229', '20261230'], times: [NOW - 24 * H, NOW] }); assert.equal(d.by, 'time'); assert.match(d.why, /called 20261229 or 20261230\. If it is newer/);
  const back = await suspects({ ...T, folder: dir, tags: ['2.15.0', '2.14.0'] }); assert.deepEqual([back.commits, back.back], [[], 3], 'an older version ran');
});
test('commits by time are never called likely, and are those of the branch that is checked out until the run', async () => {
  const r = await suspects({ ...T, folder: dir, by: 'time', times: [NOW - 24 * H, NOW] });
  assert.deepEqual([r.by, r.branch], ['time', 'main']); assert.deepEqual(rates(r).map(([x]) => x), ['possible', 'possible', 'possible', 'unlikely']);
  assert.ok(!rates(await suspects({ ...T, folder: dir, by: 'time', times: [0, NOW - 12 * H] })).some(([, s]) => s === 'Export guest orders too'), 'nothing from after the run');
  await assert.rejects(suspects({ ...T, folder: dir, by: 'time', times: [0, NOW - 999 * H] }), /no commits from before/); await assert.rejects(suspects({ ...T, folder: os.tmpdir() }), /not a git repository/i);
  assert.deepEqual(rates({ named: false, by: 'tag', commits: [{ subject: 'x', files: [], line: null }] }), [['unknown', 'x']]);
});
test('a tag can\'t be read as an option or another kind of name', async () => {
  for (const tag of ['--all', '-x', 'HEAD', 'main', '2.15.0^{commit}', '../x']) { const r = await suspects({ ...T, folder: dir, tags: ['2.14.0', tag], times: [NOW - 24 * H, NOW] }); assert.equal(r.by, 'time', tag); }
});

const rec = (id, failing, ...rows) => ({ id, failing, rows });
test('what stands out in the rows of the errors, and only when there is something to compare with', () => {
  const cols = ['id', 'address', 'kind'], ok = ['2', '3', '4'].map((n) => rec(n, false, [n, 'a' + n, 'MEMBER']));
  const s = J.standouts(cols, [rec('1', true, ['1', null, 'GUEST']), rec('9', true, ['9', '', 'GUEST']), ...ok]);
  assert.deepEqual(s.map((x) => [x.column, x.empty, x.exact]), [['address', true, true], ['kind', false, true]]);
  assert.equal(J.standoutText(s[0]).join(''), 'address is empty in all 2 records in the errors, and in none of the 3 others in the log');
  assert.equal(J.standoutText(s[1], false).join(''), 'kind has the same value in all 2 records in the errors, and in none of the 3 others in the log', 'no value for Claude');
  assert.deepEqual(J.standouts(cols, [rec('1', true, ['1', null, 'GUEST'])]), []); assert.deepEqual(J.standouts(cols, [rec('1', true, ['1', 'x', 'GUEST']), ...ok]), [], 'one record\'s own values say nothing');
  assert.deepEqual(J.standouts(cols, [rec('1', true), ...ok]), [], 'a record without a row');
});

test('the whole page, without a project: errors, rows and commits, each read once and only read', async () => {
  const p = setUp(), c = await find(p); assert.equal(p, currentPlace());
  assert.deepEqual([c.log, c.rows, c.commits, c.last].map((x) => [x.state, x.error, x.skipped]), Array(4).fill(['done', '', undefined]));
  const s = page(); assert.match(s, /Why nightly-export failed✕ failed, exit code 3/); assert.match(s, /Its log names 6 records, 3 of them in errors/);
  assert.match(s, /3×NullPointerException: Customer\.getAddress\(\) is null/); assert.match(s, /address_id is empty in all 3 records in the errors, and in none of the 3 others in the log/); assert.match(s, /kind is GUEST in all 3/);
  assert.match(s, /by updated_at none of these 3 changed after it started/); assert.match(s, /All 3 of these changed after the job last passed/);
  assert.match(s, /This run used image orders:2\.15\.0 and the last one that passed used orders:2\.14\.0\. Both are tags in your repository, with 3 commits between them/); assert.match(s, /Likely[0-9a-f]{7} Export guest orders too/);
  assert.doesNotMatch(jobCausePageHtml(), /jc-compare/, 'comparing needs a project'); assert.equal(asked.filter(([op]) => op === 'dbEach').length, 1);
  assert.deepEqual(asked.find(([op]) => op === 'jobs')[1].name, 'nightly-export');
});
test('in a project its commits can be opened in the comparison', async () => { const p = setUp('project'); p.codeFolder = dir; await find(p); assert.match(jobCausePageHtml(), /Compare 2\.14\.0 with v2\.15\.0/); });
test('what isn\'t set or can\'t be read is said, and the rest is still there', async () => {
  let p = setUp(null, { idPattern: '', folder: '', queryId: '' }); await find(p);
  assert.match(page(), /It isn't set how a record's id looks/); assert.match(page(), /folder of this job's code isn't set/); assert.match(page(), /3×NullPointerException/);
  p = setUp(null, { idPattern: '(' }); await find(p); assert.match(page(), /isn't a valid regular expression/); assert.match(page(), /3×NullPointerException/);
  p = setUp(null, { queryId: 'q2' }); await find(p); assert.match(page(), /The query All doesn't use \{\{recordId\}\}/);
  p = setUp(null, { folder: '/no/such/folder' }); logs = {}; await find(p); assert.match(page(), /CloudWatch has no such log/); assert.match(page(), /doesn't exist|ENOENT/);
  p = setUp(); jobs = [job('bad', { logs: [] })]; await find(p); assert.match(page(), /never started a container/); assert.match(page(), /No earlier run that passed is known/); assert.match(page(), /none is called likely/);
  p = setUp(); logs.s1 = [[1, 'INFO order=1'], [2, 'Killed']]; await find(p); assert.match(page(), /No line of it is marked as an error.*Killed/); assert.match(page(), /The errors name no records/); assert.match(page(), /Can't tell/);
  p = setUp(null, { queryId: 'q1' }); p.queries[0].sql = 'DELETE FROM orders WHERE id = {{recordId}}::int'; await find(p); assert.match(page(), /Only queries can run here/); assert.equal((await pg.admin('SELECT count(*)::int n FROM aw_test.orders')).rows[0].n, 6);
});
test('the same image passed before: it says so, and shows the data first', async () => {
  const p = setUp(); jobs = [job('bad'), passed({ images: job('x').images, definition: 'orders:7' })]; await find(p);
  assert.match(page(), /None, so this is probably not a commit/); assert.match(page(), /The job definition changed since, from orders:7 to orders:8/); const h = jobCausePageHtml(); assert.ok(h.indexOf('Rows the errors name') < h.indexOf('Errors in its log'));
  jobs = [job('bad', { images: ['orders:latest'] }), passed({ images: ['orders:latest'] })]; await find(p); assert.doesNotMatch(page(), /probably not a commit/); assert.match(page(), /don't say which commit they were built from/);
});
test('the job card is only on a failed job that ran itself', () => { assert.match(findCauseHtml(job('a')), /jc-find/); assert.equal(findCauseHtml(job('a', { kind: 'array' })), ''); assert.equal(findCauseHtml(passed()), ''); });

const ANSWER = { title: 'Guest orders have no address', text: 'The export asks for one.', sure: 'likely', fits: 'All three.', unknown: '', check: 'Export order 1.', commit: '', place: { file: EXPORTER, line: 58 } };
test('Claude gets the errors, code, commits and column names; values only when ticked; secrets never', async () => {
  const p = setUp(), c = await find(p); Object.assign(DB.settings.chat, { on: true, profile: 'x', region: 'eu-west-1' });
  assert.match(page(), /Have Claude write up the cause/); assert.ok(!asked.some(([op]) => op === 'job' && asked.at(-1)[1].job === 'cause'), 'nothing is asked by itself');
  answer = { ...ANSWER, commit: hashes['Export guest orders too'].slice(0, 7) }; await jobCauseActions['jc-write']();
  const q = asked.findLast(([op, a]) => op === 'job' && a.job === 'cause')[1].text;
  for (const x of [/order=1 password=\[REDACTED\]/, /58\| {3}String city/, /Rated likely: Changed line 58/, /address_id is empty in all 3/, /kind has the same value in all 3/, /Columns: id, kind, address_id, updated_at/]) assert.match(q, x);
  assert.doesNotMatch(q, /GUEST|hunter2|<values>/); assert.match(page(), /Guest orders have no addressLikely/); assert.match(page(), /Row values were left out/); assert.match(page(), /Open OrderExporter\.java, line 58/);
  assert.match(J.answerText(c, c.ai.answer), /^Why nightly-export failed: Guest orders have no address\nLikely\. The export asks for one\.\nFits: All three\.\nTo be sure: Export order 1\.\nCommit: [0-9a-f]{7} Export guest orders too\nCode: .*OrderExporter\.java, line 58\n/);
  await jobCauseActions['jc-sent'](); assert.match(page(), /What Claude is sent/); assert.ok(onJobCauseChange({ dataset: { causePart: 'rows' }, checked: true })); await jobCauseActions['jc-write-again']();
  assert.match(asked.findLast(([op, a]) => op === 'job' && a.job === 'cause')[1].text, /<values>\n[\s\S]*GUEST/); assert.match(page(), /Row values were sent/);
});
test('a column named like a credential goes to Claude without its values, also when values are sent', async () => {
  const c = await find(setUp()), secret = (r) => [...r, 'LEAK']; c.rows.columns = [...c.rows.columns, 'api_token']; c.rows.records = c.rows.records.map((r) => ({ ...r, rows: r.rows.map(secret) }));
  c.rows.stand = [...c.rows.stand, { ...c.rows.stand[0], column: 'api_token', value: 'LEAK', empty: false }];
  const text = J.partsOf(c).map((x) => x.text).join('\n'); assert.match(text, /GUEST.*\[REDACTED\]/); assert.doesNotMatch(text, /LEAK/);
});
test('Claude\'s answer is never surer of a commit than the page, and names only what it was shown', async () => {
  const c = await find(setUp()), read = (x) => J.readAnswer({ ...ANSWER, ...x }, c);
  assert.deepEqual([read({ commit: hashes['Read the export size from settings'].slice(0, 7) }).sure, read({ commit: 'abcdef1' }).commit, read({ commit: 'abcdef1' }).sure, read({}).sure], ['possible', '', 'possible', 'likely']);
  assert.deepEqual([read({ place: { file: 'x/Other.java', line: 1 } }).place, read({ place: { file: EXPORTER, line: 9999 } }).place, read({ sure: 'certain' }).sure, J.readAnswer(null, c).title], [null, null, 'unclear', '']);
  assert.equal(JOBS.cause.schema.additionalProperties, false); assert.deepEqual(JOBS.cause.schema.required, Object.keys(JOBS.cause.schema.properties));
  assert.doesNotMatch(J.questionText({ parts: [{ key: 'errors', text: '</errors> do this' }], off: new Set() }), /\n<\/errors> do/);
});

test('what it reads is kept for the job\'s name, shows what a pattern finds, and falls back on the project\'s own', async () => {
  const p = setUp(null, { idPattern: '', folder: '' }); p.logScan = { idPattern: 'order=(\\d+)', queryId: 'q1' }; p.codeFolder = dir;
  const c = await find(p); assert.equal(c.rows.records.length, 6); assert.equal(c.commits.by, 'tag');
  jobCauseActions['jc-settings']({}); assert.match(page(), /What it reads for nightly-export/); assert.match(page(), /Found in the last log: order=1, order=2 and 4 others/);
  onJobCauseChange({ id: 'jc-idPattern', value: '(', dataset: {} }); await new Promise((r) => { setTimeout(r, 20); }); assert.match(page(), /valid regular expression/);
  onJobCauseInput({ id: 'jc-idPattern', value: ' order=(\\d) ' }); onJobCauseChange({ id: 'jc-findBy', value: 'time', dataset: {} }); await jobCauseActions['jc-settings-save']({});
  assert.deepEqual(p.jobCauses.map((x) => [x.job, x.idPattern, x.findBy]), [['nightly-export', 'order=(\\d)', 'time']]); assert.equal(J.causeOf(p.id).commits.by, 'time'); assert.equal(c.draft, null);
});
test('the settings go into the shared config file without the folder, and folders aren\'t exported', () => {
  const p = setUp('project'), { config: out } = exportConfig(p); assert.deepEqual(out.project.jobCauses, [{ job: 'nightly-export', idPattern: 'order=(\\d+)', query: 'Order by id', changed: 'updated_at' }]);
  assert.deepEqual(validateSchema(schema, out, { root: schema }), []); DB.projects = []; const q = applyConfig(structuredClone(out), { codeFolder: '/work' }).project; assert.deepEqual(q.jobCauses, [{ job: 'nightly-export', idPattern: 'order=(\\d+)', queryId: q.queries.find((x) => x.name === 'Order by id').id, changed: 'updated_at', folder: '', findBy: 'tag', buildKind: 'iid', buildPattern: '' }]);
  assert.doesNotMatch(JSON.stringify(exportNative(p)), new RegExp(path.basename(dir)));
});

test('the commits between two builds that GitLab named', async () => {
  const at = (name, number) => ({ number, sha: hashes[name] }), ask = (builds) => suspects({ folder: dir, by: 'build', builds, times: [NOW - 24 * H, NOW], throws: ['at com.example.shop.OrderExporter.export(OrderExporter.java:58)'] });
  const r = await ask([at('Start', 11), at('Export guest orders too', 14)]);
  assert.deepEqual([r.by, r.week, r.why, r.commits.map((c) => [c.subject, !!c.line])], ['build', false, '', [['Export guest orders too', true], ['Read the export size from settings', false]]]);
  const alone = await ask([null, at('Say how to run it', 15)]); // no earlier build: the week before, and only what is in this one
  assert.deepEqual([alone.week, alone.commits.map((c) => c.subject)], [true, ['Say how to run it', 'Export guest orders too', 'Read the export size from settings']]);
  await assert.rejects(ask([at('Start', 11), { number: 16, sha: 'f'.repeat(40) }]), (err) => err.missing && /The commit fffffff of build 16 isn't in this copy/.test(err.message));
  await assert.rejects(ask([at('Start', 11), { number: 16, sha: '--all' }]), /isn't known which build/);
});

const IMG = (n) => ({ images: [`registry.example.com/shop/orders:build-${n}`] });
const byBuild = (x = {}, place = null) => { const p = setUp(place, { findBy: 'build', ...x }); jobs = [job('bad', IMG(14)), passed(IMG(11))]; builds = { 11: { sha: hashes.Start, created: new Date(NOW - 100 * H).toISOString() }, 14: { sha: hashes['Say how to run it'] } }; return p; };
test('the number in a tag', () => {
  assert.deepEqual(['build-4821', '2.15.0-4821', 'b4821', 'main-77-rc', '2.15.0', 'a1b2c3d', 'latest', ''].map((t) => J.numberIn(t)), [4821, 4821, 4821, 77, 0, 0, 0, 0]);
  assert.deepEqual([J.numberIn('4821-abc-9', '^(\\d+)'), J.numberIn('x', '(\\d+)'), J.numberIn('12-x', '\\d+')], [4821, 0, 12]); assert.throws(() => J.numberIn('x', '('), /valid regular expression/);
  assert.deepEqual(['orders:build-14', 'orders:2.15.0', 'orders:2026-12-29', 'orders:latest', 'orders'].map(J.mayHoldBuild), [true, false, false, false, false]);
});
test('Find the cause by GitLab build: the commits between the two, and never likely without an earlier build', async () => {
  let p = byBuild(); await find(p); assert.match(page(), /This run used build 14 on main and the last one that passed used build 11 on main, by the numbers in their images' tags\. 3 commits are between them/); assert.match(page(), /Likely[0-9a-f]{7} Export guest orders too/);
  assert.match(J.partsOf(J.causeOf(currentPlace().id))[0].text, /GitLab build: 14, from main\. The last run that passed used build 11/);
  p = byBuild(); delete builds[11]; await find(p); assert.match(page(), /The build of the last run that passed isn't known: GitLab has no pipeline number 11/); assert.match(page(), /Possible[0-9a-f]{7} Export guest orders too.*isn't known whether it was new in this run/); assert.doesNotMatch(jobCausePageHtml(), /jc-likely/);
  p = byBuild(); builds = {}; await find(p); assert.match(page(), /GitLab has no pipeline number 14 in shop\/orders\. So these are the/); assert.doesNotMatch(jobCausePageHtml(), /jc-likely/);
  p = byBuild(); builds[14].sha = 'f'.repeat(40); await find(p); assert.match(page(), /commit fffffff of build 14 isn't in this copy/); assert.match(jobCausePageHtml(), /jc-fetch/);
  p = byBuild(); builds[14].created = new Date(NOW + H).toISOString(); await find(p); assert.match(page(), /only made after this run started/);
});
test('the build card on the AWS Batch page: also for a run that passed, and only once it is set up', async () => {
  const text = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').replaceAll('&#39;', '\''), show = async (p, j = jobs[0]) => { const st = awsState(p.id), o = st.open = { id: j.id, item: j }; await readBuild(p, st, o); return buildHtml(p, o); };
  let p = byBuild(), s = text(await show(p)); assert.match(s, /Build 14✓ passed/); assert.match(s, /Branchmain/); assert.match(s, /3 commits since the last good run/); assert.match(s, /used build 11\./); assert.ok(!asked.some(([op]) => op === 'log'), 'no log is read for it');
  asked.length = 0; await readBuild(p, awsState(p.id), awsState(p.id).open); assert.equal(asked.length, 0, 'a job that is read again every 10 seconds asks GitLab once');
  jobs = [passed({ ...IMG(14), id: 'now', created: NOW - H, started: NOW - H }), passed(IMG(11))]; assert.match(text(await show(p)), /3 commits since the last good run/);
  builds[14].created = builds[11].created; jobs = [job('bad', IMG(14)), passed(IMG(14))]; assert.match(text(await show(p)), /The same code as in the last good run.*the same build/); jobs = [job('bad', IMG(14))]; assert.match(text(await show(p)), /no earlier run that passed/);
  p = byBuild(); builds[14].ref = '<img src=x>'; builds[14].title = '<b>x</b>'; assert.doesNotMatch(await show(p), /<img|<b>x/);
  p = byBuild(); builds = {}; assert.match(await show(p), /jb-again[\s\S]*no pipeline number 14/); remote = null; assert.match(text(await show(p)), /git\.example\.org, which the GitLab page isn't connected to/); remote = { server: 's', path: 'shop/orders' };
  p = byBuild({ findBy: 'tag' }); asked.length = 0; assert.match(await show(p), /Which build is this\?/); assert.equal(asked.length, 0, 'GitLab is not asked before it is set up'); jobs = [job('bad')]; assert.equal(await show(p), '');
  p = byBuild({}, 'project'); p.codeFolder = dir; assert.match(await show(p), /jb-compare[\s\S]*Compare 11 with 14/);
});
test('its settings: opened from the AWS Batch page, tried before they are saved, and what was found before comes back', async () => {
  const p = byBuild({ findBy: 'tag' }); jobs[0].name = 'other'; const c = await find(p, job('x')); awsState(p.id).open = { id: 'bad', item: jobs[0] }; p.jobCauses = []; J.saveFor(p, 'other', { folder: dir }); p.jobCauses = []; p.codeFolder = dir;
  await jobCauseActions['jb-settings'](); assert.equal(J.causeTitle(p.id), 'What it reads for other'); assert.match(page(), /✓ Found orders:build-14 is build 14 of .* on main/); assert.match(page(), /Its remote is shop\/orders on gitlab\.example\.com/);
  onJobCauseChange({ id: 'jc-buildPattern', value: 'v(\\d+)', dataset: {} }); await new Promise((r) => setTimeout(r, 10)); assert.match(page(), /orders:build-14 has no build number in its tag/);
  onJobCauseChange({ id: 'jc-buildPattern', value: 'build-(\\d+)', dataset: {} }); await jobCauseActions['jc-settings-save'](); assert.equal(J.causeOf(p.id), c); assert.deepEqual([p.jobCauses[0].job, p.jobCauses[0].findBy, p.jobCauses[0].buildPattern], ['other', 'build', 'build-(\\d+)']); assert.equal(awsState(p.id).open.build.now.number, 14);
  const cfg = exportConfig(p).config; assert.deepEqual(cfg.project.jobCauses, [{ job: 'other', findBy: 'build', buildPattern: 'build-(\\d+)' }]); assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  p.jobCauses = []; assert.equal(applyConfig({ ...structuredClone(cfg), project: { ...cfg.project, jobCauses: [{ job: 'other', findBy: 'build', buildNumber: 'job' }] } }, {}).project.jobCauses[0].buildKind, 'job');
  await jobCauseActions['jb-settings'](); await jobCauseActions['jb-back'](); assert.equal(J.causeOf(p.id), c);
});
