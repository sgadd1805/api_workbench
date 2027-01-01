// main/permissions.js: what a role may do in each database, and what it lacks. The claims about Postgres (an identity column needs no
// permission on its sequence, a serial one does) are tried with the role itself, when a real server is given (AW_TEST_PG).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const require = createRequire(import.meta.url), { checkPermissions } = require('../main/permissions.js');
const pg = await startPostgres(), pg2 = await startPostgres(); // two, since PGlite takes one connection at a time
const calls = [], copied = [], noop = () => {}; // before there is a window: with one, PGlite takes this for a browser
globalThis.window = { electronAPI: new Proxy({ storageSet: noop, permissionsCheck: async (o) => { calls.push(o); return { ok: false, error: 'one: <no>\ntwo: down' }; } }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.document ||= { getElementById: (id) => (id === 'notice' ? {} : null), querySelector: () => null, querySelectorAll: () => [], addEventListener: noop };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'Linux', userAgent: '', clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true });
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, riskyChanges, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { entriesOf } = await import('../renderer/app/setupjson.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { databaseActions, onDatabaseInput, onDatabaseChange } = await import('../renderer/app/actions/database.js');
const { restoreBackup } = await import('../renderer/app/backup.js');
const ROLES = ['aw_app', 'aw_base', 'aw_later'], clean = (s) => `DROP SCHEMA IF EXISTS ${s} CASCADE;`;
const on = (name, more) => ({ ...(name === 'test' ? pg : pg2).connection, name, schema: name === 'test' ? 'aw_p1' : 'aw_p2', ...more });
const check = (more) => checkPermissions({ id: 'r1', sides: [{ connection: on('test'), role: 'aw_app' }, { connection: on('preprod'), role: ' aw_app ' }], ignore: '', ...more });
const dropRoles = async (db) => { for (const r of ROLES) await db.admin(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN DROP OWNED BY ${r}; DROP ROLE ${r}; END IF; END $$`); };
before(async () => {
  await pg.admin(clean('aw_p1')); await pg2.admin(clean('aw_p2')); await dropRoles(pg); await dropRoles(pg2);
  for (const [db, s] of [[pg, 'aw_p1'], [pg2, 'aw_p2']]) {
    for (const r of ROLES) await db.admin(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN CREATE ROLE ${r} ${r === 'aw_app' ? "LOGIN PASSWORD 'x'" : ''}; END IF; END $$`);
    await db.admin(`CREATE SCHEMA ${s}; GRANT USAGE ON SCHEMA ${s} TO aw_app; GRANT aw_base TO aw_app;
      CREATE TABLE ${s}.audit (id serial PRIMARY KEY, note text); GRANT SELECT, INSERT ON ${s}.audit TO aw_app;
      CREATE TABLE ${s}.refunds (id int, "Amount" numeric, secret text); CREATE TABLE ${s}.auto (id int GENERATED ALWAYS AS IDENTITY, n int); GRANT INSERT ON ${s}.auto TO aw_app;
      CREATE SEQUENCE ${s}.by_hand; CREATE TABLE ${s}.hand (id int DEFAULT nextval('${s}.by_hand'), n int); GRANT INSERT ON ${s}.hand TO aw_app;
      CREATE VIEW ${s}.open_refunds AS SELECT id FROM ${s}.refunds; CREATE TABLE ${s}.shared (a int); GRANT SELECT ON ${s}.shared TO PUBLIC;
      CREATE TABLE ${s}.parted (d date) PARTITION BY RANGE (d); CREATE TABLE ${s}.parted_1 PARTITION OF ${s}.parted FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');`);
  }
  await pg.admin(`GRANT USAGE ON SEQUENCE aw_p1.audit_id_seq TO aw_app; GRANT SELECT, DELETE ON aw_p1.refunds TO aw_base; GRANT SELECT ON aw_p1.open_refunds TO aw_app; GRANT SELECT ON aw_p1.parted_1 TO aw_app;
    CREATE TABLE aw_p1.only_test (a int); GRANT SELECT ON aw_p1.only_test TO aw_app; GRANT USAGE ON SEQUENCE aw_p1.auto_id_seq TO aw_app`);
  await pg2.admin('GRANT SELECT (id, "Amount") ON aw_p2.refunds TO aw_app');
});
after(async () => { await pg.admin(clean('aw_p1')); await pg2.admin(clean('aw_p2')); await dropRoles(pg); await dropRoles(pg2); await pg.stop(); await pg2.stop(); });
const item = (r, name) => r.items.find((x) => x.name === name), lacks = (r, name) => item(r, name).cells.map((c) => c && c.lacks.map((l) => [l.privilege, ...(l.columns ? [l.columns] : [])]));

test('what the role lacks, where, and the statement that gives it', async () => {
  const r = await check(); assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.items.filter((x) => x.status === 'missing').map((x) => x.name), ['audit_id_seq', 'by_hand', 'open_refunds', 'refunds']);
  assert.deepEqual(lacks(r, 'audit_id_seq'), [[], [['USAGE']]]); assert.deepEqual(item(r, 'audit_id_seq').numbers, [['audit', 'id']]);
  assert.equal(item(r, 'audit_id_seq').cells[1].grant, 'GRANT USAGE ON SEQUENCE aw_p2.audit_id_seq TO aw_app;');
  assert.deepEqual(lacks(r, 'by_hand'), [[['USAGE']], [['USAGE']]], 'missing in both, yet inserts need it'); assert.deepEqual(item(r, 'by_hand').cells[0].lacks[0].breaks, [['hand', 'id']]);
  assert.deepEqual(lacks(r, 'refunds'), [[], [['SELECT'], ['DELETE']]], 'through another role; some columns are not the whole table');
  assert.deepEqual(item(r, 'refunds').cells[1].has.SELECT, ['id', 'Amount']);
  assert.deepEqual(r.sides.map((s) => s.lacking), [1, 5]);
  assert.deepEqual([item(r, 'only_test').status, item(r, 'only_test').cells[1]], ['absent', null]);
  assert.deepEqual([item(r, 'shared').status, item(r, 'shared').cells[0].has.SELECT], ['same', true], 'a grant to PUBLIC counts');
  assert.equal(item(r, 'auto_id_seq'), undefined); assert.equal(item(r, 'parted_1'), undefined);
  // The statements do what they say.
  for (const x of r.items) for (const [i, db] of [[0, pg], [1, pg2]]) if (x.cells[i]?.grant) await db.admin(x.cells[i].grant);
  assert.deepEqual((await check()).items.filter((x) => x.status === 'missing'), []);
});

test('columns, a schema that can\'t be used, and what sets no example', async () => {
  await pg.admin('REVOKE ALL ON aw_p1.refunds FROM aw_base; GRANT UPDATE (id, "Amount", secret) ON aw_p1.refunds TO aw_app'); await pg2.admin('REVOKE USAGE ON SCHEMA aw_p2 FROM aw_app; GRANT UPDATE (id) ON aw_p2.refunds TO aw_app; ALTER TABLE aw_p2.refunds DROP COLUMN secret');
  let r = await check({ ignore: 'audit*' });
  assert.equal(item(r, 'audit'), undefined);
  assert.deepEqual([r.items[0].kind, r.items[0].cells[1].grant], ['schema', 'GRANT USAGE ON SCHEMA aw_p2 TO aw_app;']);
  assert.equal(item(r, 'refunds').cells[1].grant, 'GRANT UPDATE ("Amount") ON aw_p2.refunds TO aw_app;', 'a column that isn\'t there is left out');
  await pg.admin('ALTER TABLE aw_p1.shared OWNER TO aw_app'); r = await check();
  assert.deepEqual(lacks(r, 'shared'), [[], [['INSERT'], ['UPDATE'], ['DELETE']]], 'truncating comes with owning it');
  r = await check({ sides: [{ connection: on('test'), role: '' }, { connection: on('preprod'), role: 'aw_app' }] });
  assert.deepEqual([r.sides[0].superuser, r.sides[0].role, item(r, 'shared').status], [true, pg.connection.user, 'same']);
  assert.equal(item(r, 'audit').cells[1].lacks.length, 0);
  await pg.admin('ALTER ROLE aw_app NOINHERIT; GRANT aw_later TO aw_app');
  assert.ok((await check()).sides[0].without.includes('aw_later') || pg.engine === 'server', 'Postgres 16 keeps this per grant');
});

test('what can\'t be checked says why, and the others are still compared', async () => {
  const one = { connection: on('test'), role: 'aw_app' }, two = { connection: on('preprod'), role: 'aw_app' };
  assert.match((await check({ sides: [one, { connection: null }] })).error, /at least two/);
  assert.match((await check({ sides: [one, { ...one }] })).error, /same role in the same schema/);
  assert.match((await check({ sides: [one, { ...two, role: "no'body" }] })).error, /^preprod: There is no role no'body$/);
  const r = await check({ sides: [one, two, { connection: on('gone', { port: '1' }), role: '' }] });
  assert.equal(r.ok, true); assert.deepEqual([r.sides.length, r.failed[0].name], [2, 'gone']); assert.match(r.failed[0].error, /refused/);
});

test('the sequence of a serial column needs a permission, that of an identity column doesn\'t', { skip: pg.engine !== 'server' && 'needs a real server' }, async () => {
  await pg.admin('REVOKE ALL ON SEQUENCE aw_p1.audit_id_seq, aw_p1.auto_id_seq FROM aw_app');
  const { Client } = require('pg'), c = new Client({ ...pg.connection, port: Number(pg.connection.port), ssl: false, user: 'aw_app', password: 'x' }); await c.connect();
  try { await c.query('INSERT INTO aw_p1.auto (n) VALUES (1)'); await assert.rejects(c.query("INSERT INTO aw_p1.audit (note) VALUES ('a')"), /permission denied for sequence audit_id_seq/); } finally { await c.end(); }
});

test('api-client.json both ways, a restored backup, and the page', async () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB);
  const base = { host: 'h', database: 'd', schema: 's', user: 'u' }, cfg = { version: 1, project: { name: 'Shop' }, databases: [{ name: 'test', ...base }, { name: 'preprod', ...base }],
    permissionChecks: [{ name: 'A <b>', environments: [{ database: 'test', role: 'app' }, { database: 'preprod' }], ignore: ['tmp_*', 'x'] }] };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  const { project: p, warnings } = applyConfig(structuredClone(cfg), { codeFolder: '/work' }), c = p.permissionChecks[0]; assert.deepEqual(warnings, []);
  const out = exportConfig(p).config; assert.deepEqual(out.permissionChecks, cfg.permissionChecks); assert.deepEqual(validateSchema(schema, out, { root: schema }), []);
  assert.ok([...entriesOf({ ...out, schemaComparisons: [{ name: 'x' }] }).entries.values()].filter((x) => ['permissionChecks', 'schemaComparisons'].includes(x.section)).length === 2, 'Setup as JSON knows both');
  assert.deepEqual(riskyChanges(cfg, { project: p, codeFolder: '/work' }), []);
  assert.deepEqual(riskyChanges({ permissionChecks: [{ name: c.name, environments: [{ database: 'test' }], ignore: '*' }] }, { project: p, codeFolder: '/work' }).map((x) => x.field), ['environments', 'ignore']);
  assert.match(applyConfig({ version: 1, project: { name: 'Shop' }, permissionChecks: [{ name: 'B', environments: [{ database: 'gone' }] }] }, { project: p, codeFolder: '/work' }).warnings.join(), /no database "gone"/);
  restoreBackup({ data: structuredClone({ projects: [p] }) }, { projects: [p.id], sameName: 'keep' });
  const q = DB.projects.find((x) => x.id !== p.id); assert.deepEqual(q.permissionChecks[0].sides.map((s) => s.databaseId), q.databases.map((d) => d.id)); assert.notEqual(q.databases[0].id, p.databases[0].id);

  S.projectId = p.id; Object.assign(S.database, { kind: 'permission', id: c.id, runId: null, result: null, status: '', find: '', change: null, editing: false });
  assert.match(databasePageHtml(), /A &lt;b&gt;/); assert.match(databasePageHtml(), /data-action="pm-check" >/);
  await databaseActions['pm-check'](); assert.deepEqual(calls[0].sides.map((s) => [s.connection.name, s.role]), [['test', 'app'], ['preprod', '']]); assert.match(databasePageHtml(), /one: &lt;no&gt;[\s\S]*two: down/);
  onDatabaseInput({ id: 'dbp-1-role', value: ' other', type: 'text' }); assert.equal(c.sides[1].role, ' other'); assert.equal(S.database.result, null, 'the answer was for the roles as they were');
  databaseActions['pm-side-add'](); onDatabaseChange({ id: 'dbp-2-databaseId', value: p.databases[0].id }); assert.equal(c.sides[2].databaseId, p.databases[0].id); databaseActions['pm-side-delete']({ index: '2' }); assert.equal(c.sides.length, 2);

  const cell = (has, lacks = [], grant = '') => ({ kind: 'table', owner: 'own<er', has, lacks, grant }), no = (privilege, more) => ({ privilege, columns: null, breaks: [], ...more }), side = (name, more) => ({ name, role: 'app', superuser: false, without: [], lacking: 0, identity: { database: 'd', schema: 's', version: '16.4', encrypted: true }, ...more });
  const r = { ok: true, for: c.id, at: Date.now(), failed: [{ name: 'prod', error: '<down>' }], sides: [side('test', { superuser: true }), side('preprod', { lacking: 2, without: ['boss'] })], items: [
    { name: '', kind: 'schema', numbers: [], status: 'same', cells: [{ ...cell({ USAGE: true }), kind: 'schema' }, { ...cell({ USAGE: true }), kind: 'schema' }] },
    { name: 'a_seq', kind: 'sequence', numbers: [['a', 'id']], status: 'missing', cells: [{ ...cell({ USAGE: true }), kind: 'sequence' }, { ...cell({ USAGE: false }, [no('USAGE', { breaks: [['a', 'id']] })], 'GRANT 1;'), kind: 'sequence' }] },
    { name: '<i>', kind: 'table', numbers: [], status: 'missing', cells: [cell({ SELECT: true }), cell({ SELECT: ['x'] }, [no('SELECT', { columns: ['<y>'] })], 'GRANT 2;')] },
    { name: 'only_test', kind: 'table', numbers: [], status: 'absent', cells: [cell({ SELECT: false }), null] }] };
  Object.assign(S.database, { result: r }); let html = databasePageHtml(); assert.doesNotMatch(html, /<i>|<y>|<down>|own<er/);
  assert.match(html, /Missing: 2 permissions on preprod/); assert.match(html, /Missing somewhere <b>2<\/b>[\s\S]*Not in every database <b>1<\/b>[\s\S]*Same everywhere <b>1<\/b>[\s\S]*All <b>4<\/b>/); assert.match(html, /superuser on test/); assert.match(html, /belongs to boss without inheriting/); assert.doesNotMatch(html, /only_test/);
  S.database.change = 1; html = databasePageHtml(); assert.match(html, /inserting a row into a fails with &quot;permission denied for sequence a_seq/); assert.match(html, /own&lt;er can run this on preprod/);
  await databaseActions['pm-copy']({ side: '1' }); await databaseActions['pm-copy']({ side: '1', all: '1' }); assert.deepEqual(copied, ['GRANT 1;', 'GRANT 1;\nGRANT 2;']);
  Object.assign(S.database, { status: 'absent', change: null }); assert.match(databasePageHtml(), /only_test[\s\S]*nothing[\s\S]*not there/);
});
