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
const { connectionDef, preflightDef, snapshotDef } = await import('../renderer/app/database.js');
const { stripSecrets } = await import('../renderer/app/collection.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');
const { restoreBackup, filesWanted } = await import('../renderer/app/backup.js');
const secrets = createRequire(import.meta.url)('../main/secrets.js');

const CFG = { version: 1, project: { name: 'Jobs' },
  databases: [{ name: 'testdb', host: 'db.example.com', port: 5433, database: 'jobs', schema: 'app', user: 'reader', caFile: 'certs/ca.pem' }],
  queries: [{ name: 'Waiting rows', database: 'testdb', sql: ['SELECT count(*)', 'FROM job'] }],
  preflights: [{ name: 'Safe to run', database: 'testdb', rules: [{ name: 'Few rows', query: 'Waiting rows', op: 'atMost', value: 54, allowOverride: true }, { query: 'Waiting rows', op: 'show' }] }],
  dbSnapshots: [{ name: 'Job rows', database: 'testdb', queries: [{ query: 'Waiting rows', keys: ['id', 'day'], ignore: ['updated_at'] }] }],
  tasks: [{ name: 'process', command: 'echo hi', preflight: 'Safe to run' }] };
const fresh = () => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); };
const apply = (cfg = CFG) => { fresh(); return applyConfig(structuredClone(cfg), { codeFolder: '/work' }); };

test('api-client.json: valid, applied by name, exported the same, re-applied without changes', () => {
  assert.deepEqual(validateSchema(schema, CFG, { root: schema }), []);
  const { project: p, warnings } = apply();
  assert.deepEqual(warnings, []);
  assert.equal(p.databases[0].port, '5433'); assert.equal(p.databases[0].caFile, '/work/certs/ca.pem'); assert.equal(p.databases[0].tls, 'verify');
  assert.equal(p.tasks[0].preflight, p.preflights[0].id);
  const def = preflightDef(p, p.preflights[0].id);
  assert.deepEqual(def.rules[0], { name: 'Few rows', sql: 'SELECT count(*)\nFROM job', column: '', op: 'atMost', value: '54', level: 'block', allowOverride: true });
  assert.equal(connectionDef(p, p.databases[0].id).cwd, '/work');
  assert.deepEqual(snapshotDef(p, p.dbSnapshots[0].id).queries, [{ id: p.queries[0].id, name: 'Waiting rows', sql: 'SELECT count(*)\nFROM job', keys: ['id', 'day'], ignore: ['updated_at'] }]);
  const { config } = exportConfig(p);
  assert.deepEqual(validateSchema(schema, config, { root: schema }), []);
  assert.equal(config.tasks[0].preflight, 'Safe to run');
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
  changed.tasks[0].preflight = '';
  const seen = riskyChanges(changed, { project: p, codeFolder: '/work' }).map((c) => `${c.what}.${c.field}`);
  assert.deepEqual(seen, ['Database.host', 'Database.passwordCommand', 'Query.sql', 'Preflight check.rules', 'Snapshot set.queries', 'Task.preflight']);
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
  const { project: p, warnings } = apply({ ...CFG, queries: [], tasks: [{ name: 'process', command: 'x', preflight: 'Nope' }] });
  assert.ok(warnings.some((w) => /no preflight check "Nope"/.test(w))); assert.ok(warnings.some((w) => /no query "Waiting rows"/.test(w)));
  assert.ok(p.tasks[0].preflight, 'not unguarded');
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
  assert.equal(q.dbSnapshots[0].databaseId, q.databases[0].id);
  assert.equal(q.dbSnapshots[0].queries[0].queryId, q.queries[0].id);
  assert.notEqual(q.dbSnapshots[0].id, p.dbSnapshots[0].id);
  restoreBackup(b, { projects: [p.id], sameName: 'replace' });
  assert.equal(DB.projects.find((x) => x.name === 'Jobs').dbSnapshots[0].id, p.dbSnapshots[0].id, 'its saved snapshots are still found');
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

test('the page: each kind renders, values escaped, Start only when the result allows it', () => {
  const { project: p } = apply(); S.projectId = p.id;
  Object.assign(S.database, { kind: 'database', id: p.databases[0].id, result: null, runId: null, taskId: null, confirm: '' });
  assert.match(databasePageHtml(), /id="db-host" value="db.example.com"/);
  S.database.kind = 'query'; S.database.id = p.queries[0].id;
  S.database.result = { for: p.queries[0].id, ok: true, identity: { database: 'jobs', schema: 'app', user: 'u', version: '17', canWrite: true, encrypted: true }, columns: ['<b>'], rows: [[null], [''], ['<i>']], truncated: true, ms: 3 };
  let html = databasePageHtml();
  assert.match(html, /<th>&lt;b&gt;/); assert.match(html, />NULL</); assert.match(html, /\(empty\)/); assert.match(html, /&lt;i&gt;/); assert.match(html, /there are more/); assert.match(html, /could change data/);
  Object.assign(S.database, { kind: 'preflight', id: p.preflights[0].id, taskId: p.tasks[0].id });
  const result = (o) => { S.database.result = { for: p.preflights[0].id, ok: true, connection: 'testdb', runId: 'r', rules: [{ name: 'Few rows', status: 'block', found: '3384 (at most 54)' }], ...o }; return databasePageHtml(); };
  assert.match(result({ outcome: 'pass' }), /data-action="db-start"/);
  assert.match(result({ outcome: 'confirm' }), /data-action="db-start" disabled/);
  assert.doesNotMatch(result({ outcome: 'refused' }), /data-action="db-start"/);
  assert.doesNotMatch(result({ outcome: 'pass', expired: true }), /data-action="db-start"/);
  S.database.taskId = null;
  assert.doesNotMatch(result({ outcome: 'pass' }), /data-action="db-start"/);
  assert.match(tasksPageHtml(), /Check and start…/);
});

test('preload.js, main.js and the modules agree on the channels', () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const registered = ['main/db.js', 'main/preflight.js', 'main/dbsnapshots.js'].flatMap((f) => [...read(f).matchAll(/ipcMain\.handle\('([\w-]+)'/g)].map((m) => m[1])).sort();
  const used = [...read('preload.js').matchAll(/inv\('((?:db|preflight)-[\w-]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(used, registered);
  assert.match(read('main.js'), /require\('\.\/main\/db'\)/); assert.match(read('main.js'), /require\('\.\/main\/preflight'\)/);
});
