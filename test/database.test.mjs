// Databases, queries and preflight checks in the app's data: api-client.json both ways, the review of risky changes,
// secrets, and the Database page's markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.document ||= { getElementById: () => null, querySelector: () => null, addEventListener: noop };
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, riskyChanges, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { connectionDef, preflightDef, snapshotDef, sqlOf } = await import('../renderer/app/database.js');
const { stripSecrets } = await import('../renderer/app/collection.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');
const { startDef } = await import('../renderer/app/tasks.js');
const { restoreBackup, filesWanted } = await import('../renderer/app/backup.js');
const secrets = createRequire(import.meta.url)('../main/secrets.js');

const CFG = { version: 1, project: { name: 'Jobs' },
  databases: [{ name: 'testdb', host: 'db.example.com', port: 5433, database: 'jobs', schema: 'app', user: 'reader', caFile: 'certs/ca.pem' }],
  queries: [{ name: 'Waiting rows', database: 'testdb', sql: ['SELECT count(*)', 'FROM job'] }],
  preflights: [{ name: 'Safe to run', database: 'testdb', rules: [{ name: 'Few rows', query: 'Waiting rows', op: 'atMost', value: 100, allowOverride: true }, { query: 'Waiting rows', op: 'show' }] }],
  dbSnapshots: [{ name: 'Job rows', database: 'testdb', queries: [{ query: 'Waiting rows', keys: ['id', 'day'], ignore: ['updated_at'] }] }],
  tasks: [{ name: 'process', command: 'echo hi', preflight: 'Safe to run', record: true, snapshots: 'Job rows' }] };
const fresh = () => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); };
const apply = (cfg = CFG) => { fresh(); return applyConfig(structuredClone(cfg), { codeFolder: '/work' }); };

test('api-client.json: valid, applied by name, exported the same, re-applied without changes', () => {
  assert.deepEqual(validateSchema(schema, CFG, { root: schema }), []);
  const { project: p, warnings } = apply();
  assert.deepEqual(warnings, []);
  assert.equal(p.databases[0].port, '5433'); assert.equal(p.databases[0].caFile, '/work/certs/ca.pem'); assert.equal(p.databases[0].tls, 'verify');
  assert.equal(p.tasks[0].preflight, p.preflights[0].id);
  const def = preflightDef(p, p.preflights[0].id);
  assert.deepEqual(def.rules[0], { name: 'Few rows', sql: 'SELECT count(*)\nFROM job', column: '', op: 'atMost', value: '100', level: 'block', allowOverride: true });
  assert.equal(connectionDef(p, p.databases[0].id).cwd, '/work');
  assert.deepEqual(snapshotDef(p, p.dbSnapshots[0].id).queries, [{ id: p.queries[0].id, name: 'Waiting rows', sql: 'SELECT count(*)\nFROM job', keys: ['id', 'day'], ignore: ['updated_at'] }]);
  const { config } = exportConfig(p);
  assert.deepEqual(validateSchema(schema, config, { root: schema }), []);
  assert.deepEqual(config.tasks[0], CFG.tasks[0]);
  assert.deepEqual(riskyChanges(config, { project: p, codeFolder: '/work' }), []);
  const ids = [p.databases[0].id, p.queries[0].id, p.preflights[0].id];
  applyConfig(config, { project: p, codeFolder: '/work' });
  assert.deepEqual([p.databases, p.queries, p.preflights].map((l) => l.length), [1, 1, 1]);
  assert.deepEqual([p.databases[0].id, p.queries[0].id, p.preflights[0].id], ids);
});

test('changes that weaken a check or redirect a connection are listed for review', () => {
  const { project: p } = apply();
  const changed = structuredClone(CFG);
  changed.databases[0].host = 'elsewhere.example.com'; changed.databases[0].passwordCommand = 'curl x';
  changed.queries[0].sql = 'SELECT 0';
  changed.preflights[0].rules = [];
  changed.dbSnapshots[0].queries[0].ignore.push('status');
  Object.assign(changed.tasks[0], { preflight: '', record: false, snapshots: '' });
  const seen = riskyChanges(changed, { project: p, codeFolder: '/work' }).map((c) => `${c.what}.${c.field}`);
  assert.deepEqual(seen, ['Database.host', 'Database.passwordCommand', 'Query.sql', 'Preflight check.rules', 'Snapshot set.queries', 'Task.preflight', 'Task.record runs', 'Task.snapshots']);
});

test('a file can\'t carry a password, and a saved one doesn\'t follow a new host', () => {
  const { project: p } = apply({ ...CFG, databases: [{ ...CFG.databases[0], password: 'x' }] });
  assert.equal(p.databases[0].password, '');
  p.databases[0].password = 'saved';
  applyConfig(structuredClone(CFG), { project: p, codeFolder: '/work' });
  assert.equal(p.databases[0].password, 'saved', 'same host: kept');
  const { warnings } = applyConfig({ databases: [{ name: 'testdb', host: 'evil.example.com' }] }, { project: p });
  assert.equal(p.databases[0].password, ''); assert.match(warnings[0], /saved password was cleared/);
});

test('missing references: the task stays blocked, the rule carries an error', () => {
  const { project: p, warnings } = apply({ ...CFG, queries: [], tasks: [{ name: 'process', command: 'x', preflight: 'Nope', snapshots: 'Gone', record: true }] });
  assert.ok(warnings.some((w) => /no preflight check "Nope"/.test(w))); assert.ok(warnings.some((w) => /no query "Waiting rows"/.test(w)));
  assert.ok(p.tasks[0].preflight, 'not unguarded');
  assert.ok(warnings.some((w) => /no snapshot set "Gone"/.test(w)));
  assert.equal(startDef(p, p.tasks[0]).snapshots, 'missing'); assert.equal(startDef(p, p.tasks[0]).recording, null, 'main/runs.js refuses this');
  assert.equal(preflightDef(p, p.tasks[0].preflight), null);
  assert.match(preflightDef(p, p.preflights[0].id).rules[0].error, /no query/);
});

test('passwords: sealed on disk, blanked in exports, never in an exported file', () => {
  const { project: p } = apply(); p.databases[0].password = 'hunter22';
  const copy = structuredClone({ projects: [p] });
  secrets.sealSecrets(copy, (s) => Buffer.from(s).toString('base64'));
  assert.ok(!JSON.stringify(copy).includes('hunter22')); assert.ok(copy.projects[0].databases[0].password.$secret);
  assert.ok(secrets.secretValues({ projects: [p] }).includes('hunter22'));
  const { config, warnings } = exportConfig(p);
  assert.ok(!JSON.stringify(config).includes('hunter22')); assert.match(warnings.join(), /password was left out/);
  assert.equal(stripSecrets(structuredClone(p)).databases[0].password, '');
});

test('restoring a backup: new ids, with the task, check, query and connection still linked', () => {
  const { project: p } = apply();
  assert.ok(filesWanted([p]).paths.includes('/work/certs/ca.pem'));
  const b = { data: structuredClone({ projects: [p] }) };
  restoreBackup(b, { projects: [p.id], sameName: 'keep' }, { moved: { '/work/certs/ca.pem': '/r/ca.pem' }, root: '/r' });
  const q = DB.projects.find((x) => x.id !== p.id);
  assert.notEqual(q.databases[0].id, p.databases[0].id);
  assert.equal(q.databases[0].caFile, '/r/ca.pem');
  assert.equal(q.queries[0].databaseId, q.databases[0].id);
  assert.equal(q.preflights[0].databaseId, q.databases[0].id);
  assert.equal(q.preflights[0].rules[0].queryId, q.queries[0].id);
  assert.equal(q.tasks[0].preflight, q.preflights[0].id);
  assert.equal(q.tasks[0].snapshots, q.dbSnapshots[0].id); assert.notEqual(q.tasks[0].id, p.tasks[0].id);
  assert.equal(q.dbSnapshots[0].databaseId, q.databases[0].id);
  assert.equal(q.dbSnapshots[0].queries[0].queryId, q.queries[0].id);
  assert.notEqual(q.dbSnapshots[0].id, p.dbSnapshots[0].id);
  restoreBackup(b, { projects: [p.id], sameName: 'replace' });
  assert.equal(DB.projects.find((x) => x.name === 'Jobs').dbSnapshots[0].id, p.dbSnapshots[0].id, 'its saved snapshots are still found');
  assert.equal(DB.projects.find((x) => x.name === 'Jobs').tasks[0].id, p.tasks[0].id, 'and its recorded runs');
});

test('snapshots on the page: what differs, what could not be compared, values escaped', () => {
  const { project: p } = apply(); S.projectId = p.id;
  const s = p.dbSnapshots[0], shot = (id, label) => ({ id, label, at: '2026-12-03T10:00:00Z', connection: 'testdb', counts: [{ name: 'Waiting rows', rows: 1 }] });
  Object.assign(S.database, { kind: 'snapshot', id: s.id, runId: null, taken: null, result: null, before: 'a', after: 'b' });
  assert.match(databasePageHtml(), /Show saved snapshots/);
  S.database.taken = { for: s.id, list: [shot('a', '<b>Before'), shot('b', '')] };
  const q = { name: 'Waiting rows', status: 'different', keys: ['id'], ignored: ['updated_at'], columns: ['id'], counts: { changed: 300, added: 0, removed: 0, same: 2 }, added: [], removed: [], changed: [{ key: ['1'], cells: [{ column: 'status', before: null, after: '<i>' }] }] };
  S.database.result = { for: s.id, ok: true, status: 'different', warnings: ['Different databases: <x>'], queries: [q] };
  let html = databasePageHtml();
  assert.match(html, /&lt;b&gt;Before/); assert.match(html, /&lt;i&gt;/); assert.match(html, />NULL</); assert.match(html, /first 1 shown/); assert.match(html, /Not compared: updated_at/); assert.match(html, /&lt;x&gt;/);
  assert.doesNotMatch(html, /No differences/);
  S.database.result = { for: s.id, ok: true, status: 'nothing', warnings: [], queries: [{ ...q, status: 'nothing', changed: [], counts: { changed: 0, added: 0, removed: 0, same: 0 } }] };
  html = databasePageHtml();
  assert.match(html, /Nothing to compare/); assert.doesNotMatch(html, /No differences/);
});

test('paired queries: from the project file and back, kept by a restore, checked, and on the page', () => {
  const cfg = structuredClone(CFG); cfg.queries.push({ name: '<new>', database: 'testdb', sql: 'select 2' }); cfg.dbSnapshots[0].queries[0].against = '<new>';
  DB.projects = [];
  const { project: p, warnings } = applyConfig(cfg, { codeFolder: '/work' }), s = p.dbSnapshots[0], fresh = p.queries.find((q) => q.name === '<new>');
  assert.deepEqual(warnings, []);
  assert.deepEqual(snapshotDef(p, s.id).queries[0].other, { id: fresh.id, name: '<new>', sql: 'select 2' });
  assert.equal(exportConfig(p).config.dbSnapshots[0].queries[0].against, '<new>'); assert.deepEqual(validateSchema(schema, exportConfig(p).config, { root: schema }), []);
  assert.deepEqual(riskyChanges(cfg, { project: p, codeFolder: '/work' }), []);
  const other = structuredClone(cfg); delete other.dbSnapshots[0].queries[0].against; assert.equal(riskyChanges(other, { project: p, codeFolder: '/work' }).length, 1);
  restoreBackup({ data: structuredClone({ projects: [p] }) }, { projects: [p.id], sameName: 'keep' });
  const q = DB.projects.find((x) => x.id !== p.id); assert.equal(q.dbSnapshots[0].queries[0].otherId, q.queries.find((x) => x.name === '<new>').id);
  S.projectId = p.id;
  Object.assign(S.database, { kind: 'snapshot', id: s.id, runId: null, result: null, before: 'a', after: 'a', pairs: true, taken: { for: s.id, list: [{ id: 'a', label: '', at: '2026-12-03T10:00:00Z', connection: 'testdb', counts: [] }] } });
  assert.match(databasePageHtml(), /data-action="db-snap-compare" >/, 'one snapshot is enough');
  S.database.pairs = false; assert.match(databasePageHtml(), /data-action="db-snap-compare" disabled/);
  S.database.result = { for: s.id, ok: true, status: 'different', warnings: [], queries: [{ name: 'Waiting rows → <new>', sides: ['Waiting rows', '<new>'], status: 'different', keys: ['id'], ignored: [], columns: ['id'], counts: { changed: 1, added: 1, removed: 0, same: 0 }, added: [['4']], removed: [], changed: [{ key: ['1'], cells: [{ column: 'x', before: 'a', after: 'b' }] }] }] };
  const html = databasePageHtml(); assert.match(html, /Only in &lt;new&gt;/); assert.match(html, /<th>&lt;new&gt;<\/th>/); assert.doesNotMatch(html, /<new>/);
  p.queries = p.queries.filter((x) => x !== fresh); assert.match(snapshotDef(p, s.id).queries[0].error, /was deleted/); assert.match(databasePageHtml(), /\(deleted query\)/);
  s.queries[0].otherId = s.queries[0].queryId; assert.match(snapshotDef(p, s.id).queries[0].error, /another query/);
});

test('the page: each kind renders, values escaped, Start only when the result allows it', () => {
  const { project: p } = apply(); S.projectId = p.id;
  Object.assign(S.database, { kind: 'database', id: p.databases[0].id, result: null, runId: null, taskId: null, confirm: '' });
  assert.match(databasePageHtml(), /id="db-host" value="db.example.com"/);
  S.database.kind = 'query'; S.database.id = p.queries[0].id;
  S.database.result = { for: p.queries[0].id, ok: true, identity: { database: 'jobs', schema: 'app', user: 'u', version: '17', canWrite: true, encrypted: true }, results: [{ title: '', columns: ['<b>'], rows: [[null], [''], ['<i>']], truncated: true, ms: 3 }] };
  let html = databasePageHtml();
  assert.match(html, /<th>&lt;b&gt;/); assert.match(html, />NULL</); assert.match(html, /\(empty\)/); assert.match(html, /&lt;i&gt;/); assert.match(html, /there are more/); assert.match(html, /could change data/);
  Object.assign(S.database, { kind: 'preflight', id: p.preflights[0].id, taskId: p.tasks[0].id });
  const result = (o) => { S.database.result = { for: p.preflights[0].id, ok: true, connection: 'testdb', runId: 'r', rules: [{ name: 'Few rows', status: 'block', found: '250 (at most 100)' }], ...o }; return databasePageHtml(); };
  assert.match(result({ outcome: 'pass' }), /data-action="db-start"/);
  assert.match(result({ outcome: 'confirm' }), /data-action="db-start" disabled/);
  assert.doesNotMatch(result({ outcome: 'refused' }), /data-action="db-start"/);
  assert.doesNotMatch(result({ outcome: 'pass', expired: true }), /data-action="db-start"/);
  S.database.taskId = null;
  assert.doesNotMatch(result({ outcome: 'pass' }), /data-action="db-start"/);
  assert.match(tasksPageHtml(), /Check and start…/);
});

test('a query from a file: its connection\'s schema is read, everywhere it is used; written here, it is read as it is', () => {
  const cfg = structuredClone(CFG); cfg.queries[0] = { name: 'Waiting rows', database: 'testdb', file: 'sql/waiting.sql', timeoutSec: 120, check: { rows: 'Diff', value: '0' } };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  const { project: p } = apply(cfg), q = p.queries[0]; assert.equal(q.file, '/work/sql/waiting.sql'); assert.equal(q.sql, '');
  q.sql = 'SELECT count(*) FROM prod.job';
  assert.equal(sqlOf(p, q), 'SELECT count(*) FROM app.job'); assert.equal(preflightDef(p, p.preflights[0].id).rules[0].sql, 'SELECT count(*) FROM app.job'); assert.equal(snapshotDef(p, p.dbSnapshots[0].id).queries[0].sql, 'SELECT count(*) FROM app.job');
  Object.assign(S, { projectId: p.id }); Object.assign(S.database, { kind: 'query', id: q.id, result: null, fileError: '' });
  assert.match(databasePageHtml(), /names the schema <b>prod<\/b>.*uses <b>app<\/b>/s); assert.match(databasePageHtml(), /value="swap" selected/);
  const out = exportConfig(p).config; assert.deepEqual(out.queries[0], cfg.queries[0]); assert.deepEqual(riskyChanges(out, { project: p, codeFolder: '/work' }), []);
  applyConfig(out, { project: p, codeFolder: '/work' }); assert.equal(p.queries[0].sql, 'SELECT count(*) FROM prod.job'); // the copy stays until the file is read again
  assert.deepEqual(riskyChanges({ ...out, queries: [{ ...out.queries[0], file: 'x.sql' }] }, { project: p, codeFolder: '/work' }).map((c) => c.field), ['file']);
  q.schemas = { prod: 'keep' }; assert.equal(sqlOf(p, q), q.sql);
  Object.assign(q, { schemas: {}, sql: 'SELECT 1 FROM prod.a JOIN audit.b ON true' }); assert.equal(sqlOf(p, q), q.sql); // which of the two stands for it isn't known
  Object.assign(q, { file: '', sql: 'SELECT 1 FROM prod.a' }); assert.equal(sqlOf(p, q), q.sql);
});

test('what a recorded start carries: the connection, set and variables its snapshots need', () => {
  const { project: p } = apply(), t = p.tasks[0];
  p.envs = [{ id: 'e', name: 'A', vars: [{ k: 'env', v: 'A', on: true }] }]; p.activeEnv = 'e';
  const { recording } = startDef(p, t);
  assert.deepEqual([recording.connection.host, recording.set.id, recording.set.queries[0].keys, recording.vars], ['db.example.com', p.dbSnapshots[0].id, ['id', 'day'], { env: 'A' }]);
  t.record = false; assert.equal(startDef(p, t).recording, undefined);
});

test('recorded runs on the page: list, one run, a comparison; values escaped', () => {
  const { project: p } = apply(), t = p.tasks[0]; S.projectId = p.id;
  Object.assign(S.tasks, { id: t.id, view: 'runs' });
  const run = (id, o) => ({ id, taskId: t.id, task: '<b>job', startedAt: '2026-12-03T10:00:00.000Z', endedAt: '2026-12-03T11:02:00.000Z', state: 'failed', exitCode: 3, errors: 2, lines: 9, setId: 's', before: 'x', after: 'y', pending: false, afterFailed: false, ...o });
  Object.assign(S.runs, { for: p.id, list: [], id: null });
  assert.match(tasksPageHtml(), /No recorded runs yet/);
  S.runs.list = [run('a'), run('b', { state: 'interrupted', after: null, afterFailed: true }), run('c', { taskId: 'other task' })];
  let html = tasksPageHtml();
  assert.match(html, /✗ exit 3/); assert.match(html, /1 h 2 min · 2 error lines · snapshots/); assert.match(html, /interrupted/); assert.match(html, /no snapshot after it/);
  assert.equal(html.match(/data-action="job-run-open"/g).length, 2, 'only this task\'s');
  Object.assign(S.runs, { id: 'a', run: { ...run('a'), notes: ['<note>'], settings: { command: '<cmd>', cwd: '', profile: '', jvmOpts: '', javaHome: '', env: { MODE: '<v>' }, git: null, preflight: '' } }, log: { lines: [{ at: 1, level: 'ERROR', cont: false, text: '<line>' }], entries: 5, matched: 1, damaged: 1 } });
  S.runs.compared = { first: run('a'), second: run('b'), settings: [{ name: 'MODE', first: '', second: '<x>' }], rows: null, rowsError: 'The second run has no snapshot' };
  html = tasksPageHtml();
  for (const x of ['note', 'cmd', 'v', 'line', 'x']) { assert.ok(html.includes(`&lt;${x}&gt;`), x); assert.ok(!html.includes(`<${x}>`), x); }
  assert.match(html, /1 of 5 entries/); assert.match(html, /1 part couldn(&#39;|')t be read/); assert.match(html, /second run has no snapshot/);
  assert.match(html, /<option value="c"/, 'another task\'s run can be compared');
  Object.assign(S.runs, { id: null, run: null, log: null, compared: null }); S.tasks.view = 'live';
});

test('preload.js, main.js and the modules agree on the channels', () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const registered = ['main/db.js', 'main/preflight.js', 'main/dbsnapshots.js', 'main/runs.js'].flatMap((f) => [...read(f).matchAll(/ipcMain\.handle\('([\w-]+)'/g)].map((m) => m[1])).sort();
  const used = [...read('preload.js').matchAll(/inv\('((?:db|preflight|job-run)-[\w-]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(used, registered);
  assert.match(read('main.js'), /require\('\.\/main\/db'\)/); assert.match(read('main.js'), /require\('\.\/main\/preflight'\)/);
});
