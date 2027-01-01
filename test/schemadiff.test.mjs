// main/schemadiff.js: what differs between two schemas, and which Liquibase change explains it. The checksums, stored paths and
// structures were checked against two databases that Liquibase 4.33 itself had updated.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const sd = require('../main/schemadiff.js'), { readChangelog } = require('../main/changelog.js');
const pg = await startPostgres(), pg2 = await startPostgres(); // two, since PGlite takes one connection at a time; before there is a window: with one, PGlite takes this for a browser
const calls = [], noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop, schemaCompare: async (o) => { calls.push(o); return { ok: false, error: 'one: <no>\ntwo: down' }; } }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.document ||= { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop };
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, riskyChanges, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { schemaComparisonDef } = await import('../renderer/app/database.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { restoreBackup } = await import('../renderer/app/backup.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-schemadiff-')), log = path.join(dir, 'db/master.yaml');
const put = (name, text) => { const f = path.join(dir, 'db', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const on = (name, s, more) => ({ ...(s === 'aw_one' ? pg : pg2).connection, name, schema: s, ...more });
const compare = (more) => sd.compareSchemas({ id: 'r1', first: on('test', 'aw_one'), second: on('preprod', 'aw_two'), changelog: null, ignore: '', ...more });
const LB = (s, rows) => `CREATE TABLE ${s}.databasechangelog (id text, author text, filename text, dateexecuted timestamp, orderexecuted int, exectype text, md5sum text, tag text);
  ${rows.map(([id, file, sum = `9:${id}`, type = 'EXECUTED'], i) => `INSERT INTO ${s}.databasechangelog VALUES ('${id}', 'dana', 'db/${file}', '2026-12-1${i % 9} 10:00:00', ${i}, '${type}', '${sum}', NULL);`).join('\n')}`;
before(async () => {
  for (const s of ['aw_one', 'aw_two']) await (s === 'aw_one' ? pg : pg2).admin(`DROP SCHEMA IF EXISTS ${s} CASCADE; CREATE SCHEMA ${s};
    CREATE TYPE ${s}.state AS ENUM ('open', 'paid'${s === 'aw_one' ? ", 'failed'" : ''});
    CREATE TABLE ${s}.customers (id serial PRIMARY KEY, email text);
    CREATE TABLE ${s}.orders (id bigint PRIMARY KEY, customer_id int, status varchar(${s === 'aw_one' ? 40 : 20}) NOT NULL DEFAULT 'N', at timestamp, CONSTRAINT ${s === 'aw_one' ? 'fk_customer' : 'orders_customer_id_fkey'} FOREIGN KEY (customer_id) REFERENCES ${s}.customers (id));
    CREATE VIEW ${s}.open_orders AS SELECT o.id FROM ${s}.orders o WHERE o.status = 'open'; CREATE TABLE ${s}.tmp_${s} (a int);
    CREATE TABLE ${s}.refunds (id int, amount numeric); CREATE TABLE ${s}.parted (d date) PARTITION BY RANGE (d);`);
  await pg.admin(`ALTER TABLE aw_one.orders ADD refund_reason varchar(200); CREATE TABLE aw_one.audit (id int, note text); CREATE INDEX audit_note ON aw_one.audit (note); CREATE INDEX orders_at ON aw_one.orders (at);
    ALTER TABLE aw_one.refunds ADD CONSTRAINT amount_positive CHECK (amount > 0); ALTER TABLE aw_one.refunds ADD UNIQUE (id, amount);`);
  await pg2.admin(`CREATE INDEX orders_by_hand ON aw_two.orders (customer_id); ALTER TABLE aw_two.orders ALTER at TYPE timestamptz; CREATE TABLE aw_two.parted_2026 PARTITION OF aw_two.parted FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');`);
  put('master.yaml', `databaseChangeLog:
  - property: { name: audit.table, value: audit }
  - changeSet: { id: status, author: dana, changes: [ { addColumn: { tableName: orders, columns: [ { column: { name: status, type: varchar(40) } } ] } } ] }
  - changeSet: { id: reason, author: dana, changes: [ { addColumn: { tableName: orders, columns: [ { column: { name: refund_reason, type: varchar(200) } } ] } } ] }
  - changeSet: { id: audit, author: dana, changes: [ { createTable: { tableName: '\${audit.table}', columns: [ { column: { name: id, type: int } } ] } } ] }
  - include: { file: more.sql, relativeToChangelogFile: true }
  - include: { file: more.xml, relativeToChangelogFile: true }\n`);
  put('more.sql', `--liquibase formatted sql\n--changeset dana:at\nALTER TABLE orders ADD at timestamp;\n--changeset dana:at-index\nCREATE INDEX IF NOT EXISTS orders_at ON orders (at);\n--rollback drop index orders_at;\n--changeset dana:check context:test\nALTER TABLE refunds ADD CONSTRAINT amount_positive CHECK (amount > 0);\n`);
  put('more.xml', `<databaseChangeLog xmlns="http://www.liquibase.org/xml/ns/dbchangelog"><changeSet id="unique" author="dana"><addUniqueConstraint tableName="refunds" columnNames="id, amount"/></changeSet>
    <changeSet id="state" author="dana"><sql><![CDATA[ALTER TYPE state ADD VALUE 'failed']]></sql></changeSet></databaseChangeLog>`);
  const old = [['status', 'master.yaml', '9:old'], ['at', 'more.sql']];
  await pg2.admin(LB('aw_two', old));
  await pg.admin(LB('aw_one', [['status', 'master.yaml', '9:new'], ['at', 'more.sql'], ...['reason', 'audit'].map((id) => [id, 'master.yaml']), ['at-index', 'more.sql'], ['check', 'more.sql'], ['unique', 'more.xml'], ['state', 'more.xml'], ['gone', 'old.xml']]));
});
after(async () => { await pg.admin('DROP SCHEMA aw_one CASCADE'); await pg2.admin('DROP SCHEMA aw_two CASCADE'); await pg.stop(); await pg2.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
const line = (d) => [d.table, d.kind, d.name, d.first, d.second];
const find = (r, table, name) => r.differences.find((d) => d.table === table && d.name === name);

test('what differs, in schemas with different names; an object that is the same isn\'t listed', async () => {
  const r = await compare({ ignore: 'tmp_*' }); assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.differences.map(line), [
    ['audit', 'whole', 'audit', '2 columns, 1 index', null],
    ['orders', 'column', 'status', "varchar(40), required, default 'N'::character varying", "varchar(20), required, default 'N'::character varying"],
    ['orders', 'column', 'at', 'timestamp without time zone', 'timestamp with time zone'],
    ['orders', 'column', 'refund_reason', 'varchar(200)', null],
    ['orders', 'index', 'orders_at', 'btree (at)', null],
    ['orders', 'foreign key', 'fk_customer', '(customer_id) REFERENCES customers(id)', '(customer_id) REFERENCES customers(id)'],
    ['orders', 'index', 'orders_by_hand', null, 'btree (customer_id)'],
    ['refunds', 'check', 'amount_positive', '(amount > 0::numeric)', null],
    ['refunds', 'unique', 'refunds_id_amount_key', '(id, amount)', null],
    ['state', 'whole', 'state', 'open, paid, failed', 'open, paid'],
  ]);
  assert.deepEqual(find(r, 'orders', 'fk_customer').renamed, { first: 'fk_customer', second: 'orders_customer_id_fkey' });
  assert.deepEqual([r.same, r.total, r.explained, r.first.identity.readOnly], [3, 7, false, true], 'customers, the view and the partitioned table are the same');
  assert.deepEqual((await compare()).differences.filter((d) => d.table.startsWith('tmp')).map((d) => d.table), ['tmp_aw_one', 'tmp_aw_two']);
});

test('each difference has the change that explains it, or none', async () => {
  const r = await compare({ ignore: 'tmp_*', changelog: { id: 'c1', file: log, contexts: '', labels: '', table: '' } }); assert.equal(r.ok, true, r.error);
  const why = (table, name) => { const { how, changes } = find(r, table, name).why; return [how, ...changes.map((i) => r.changes[i].id)]; };
  assert.deepEqual(why('audit', 'audit'), ['sure', 'audit'], 'its name is a property');
  assert.deepEqual(why('orders', 'status'), ['edited', 'status']);
  assert.deepEqual(why('orders', 'refund_reason'), ['sure', 'reason']);
  assert.deepEqual(why('orders', 'orders_at'), ['sure', 'at-index']);
  assert.deepEqual(why('orders', 'fk_customer'), ['name']);
  assert.deepEqual(why('orders', 'orders_by_hand'), ['none'], 'a change to the same table is no reason');
  assert.deepEqual(why('orders', 'at'), ['none']); assert.equal(find(r, 'orders', 'at').why.touched, 1);
  assert.deepEqual(why('refunds', 'amount_positive'), ['sure', 'check']); assert.deepEqual(why('refunds', 'refunds_id_amount_key'), ['sure', 'unique']); assert.deepEqual(why('state', 'state'), ['sure', 'state']);
  assert.deepEqual(r.unknown, { first: ['gone'], second: [] });
  const c = r.changes[find(r, 'orders', 'refund_reason').why.changes[0]]; assert.deepEqual([c.first.status, c.first.at, c.second.status, c.disk], ['ran', '2026-12-12 10:00:00', 'pending', log]);
  assert.match(sd.source({ id: 'c1', index: c.index }), /refund_reason/); assert.equal(sd.source({ id: 'c2', index: c.index }), null);
  assert.equal((await pg2.admin('SELECT count(*)::int n FROM aw_two.databasechangelog')).rows[0].n, 2, 'nothing was written');
});

test('a change explains only what it could have done, where it ran', () => {
  const side = (status, more) => ({ status, at: '', why: '', ...more }), ran = side('ran'), not = side('pending');
  const how = (sql, d, first = ran, second = not, edited = false) => { const effects = sd.effectsOf([].concat(sql).map((x) => (typeof x === 'string' ? { sql: x } : x))); return sd.explain({ table: 'orders', tableKind: 'table', kind: 'column', name: 'status', first: 'text', second: null, ...d }, { uneven: [{ index: 0, first, second, edited, effects }], both: [] }).how; };
  assert.equal(how('alter table app.orders add column status text'), 'sure'); assert.equal(how('ALTER TABLE "orders" DROP COLUMN "status"', {}, not, ran), 'sure');
  assert.equal(how('alter table orders drop column status'), 'maybe', 'it ran where the column still is'); assert.equal(how('alter table orders add status text', {}, not, ran), 'maybe');
  for (const other of ["insert into orders (status) values ('x')", '-- alter table orders add status text', "comment on column orders.status is 'x'", 'create index i on orders (status)', 'alter table orders add other text', 'alter table orders add foreign key (status) references s (id)', 'alter table payments add status text']) assert.equal(how(other), 'none', other);
  assert.equal(how("do $$ begin execute 'alter table orders add status text'; end $$"), 'maybe', 'code that may or may not have run it');
  const whole = { kind: 'whole', name: 'orders' };
  assert.equal(how('create table if not exists orders (id int)', whole), 'sure'); assert.equal(how('create table lines (id int references orders)', whole), 'none'); assert.equal(how('alter table old rename to orders', whole), 'sure'); assert.equal(how('alter table orders add x int', whole), 'none');
  const index = { kind: 'index', name: 'orders_status', first: 'btree (status)' };
  assert.equal(how('create unique index concurrently if not exists orders_status on orders (status)', index), 'sure'); assert.equal(how('drop index orders_status', index, not, ran), 'sure'); assert.equal(how({ change: 'addColumn', names: ['orders', 'status'] }, index), 'none');
  assert.equal(how({ change: 'dropColumn', names: ['orders', 'status'] }, index, not, ran), 'sure', 'an index goes with its column');
  const key = { kind: 'unique', name: 'orders_a_b_key', first: '(a, b)' };
  assert.equal(how('alter table orders add unique (a, b)', key), 'sure'); assert.equal(how('alter table orders add constraint u unique (a, c)', key), 'maybe'); assert.equal(how({ change: 'addForeignKeyConstraint', names: ['orders', 'a', 'b'] }, key), 'none');
  assert.equal(how({ change: 'insert', names: ['orders', 'status'] }), 'none');
});

test('ran in one means took effect in one: marked as run, skipped, and checksums of another Liquibase version', () => {
  const { changes } = readChangelog(log, { parts: true }), of = (list) => ({ changes: changes.map((c, index) => ({ index, status: 'ran', sum: '9:a', file: 'f', ...list[index] })) });
  const uneven = (a, b) => sd.unevenChanges(changes, of(a), of(b)).uneven.map((c) => [c.index, c.first.status, c.second.status, c.edited]);
  assert.deepEqual(uneven({}, {}), []);
  assert.deepEqual(uneven({}, { 1: { type: 'MARK_RAN' }, 2: { status: 'skipped', why: 'x' } }), [[1, 'ran', 'marked', false], [2, 'ran', 'skipped', false]]);
  assert.deepEqual(uneven({ 0: { sum: '8:b' }, 1: { sum: '9:b' }, 2: { sum: '' } }, {}), [[1, 'ran', 'ran', true]]);
});

test('names in Groovy changes, SQL files and statements with odd quoting', () => {
  put('x.sql', 'create table from_file (id int);');
  const f = put('g.groovy', `databaseChangeLog {\n  changeSet(id: 'g', author: 'a') {\n    addColumn(tableName: 'orders') { column(name: 'extra', type: 'int') }\n    sql("create table by_sql (id int)")\n    sqlFile(path: 'x.sql', relativeToChangelogFile: true)\n  }\n}`);
  const [c] = readChangelog(f, { parts: true }).changes; assert.deepEqual(c.parts.map((p) => p.names || p.sql.trim()), [['orders', 'extra'], 'create table by_sql (id int)', 'create table from_file (id int);']);
  assert.equal(readChangelog(f).changes[0].parts, undefined);
  assert.deepEqual(sd.statementsOf('create function f() returns int as $f$ select 1; $f$ language sql; drop view "My ""View"""; alter table a add b text default \';drop table x\'').map((s) => [s.verb, s.object, s.subject]), [['create', 'function', 'f'], ['drop', 'view', 'my "view"'], ['alter', 'table', 'a']]);
  assert.equal(sd.statementsOf('alter table a add b text default \';drop table x\'')[0].names.has('x'), false);
  const from = Date.now(); sd.statementsOf(`${"create table a (b text); $x ' ".repeat(20000)}`); assert.ok(Date.now() - from < 3000);
});

test('what can\'t be compared says why, and which database', async () => {
  assert.match((await compare({ second: on('again', 'aw_one', { host: pg.connection.host.toUpperCase() }) })).error, /same schema of the same database/);
  assert.match((await compare({ second: on('preprod', 'nowhere') })).error, /^preprod: Schema nowhere doesn't exist/);
  assert.match((await compare({ second: null })).error, /Choose two connections/);
  assert.match((await compare({ changelog: { id: 'c', file: path.join(dir, 'no.xml') } })).error, /There is no file/);
  assert.match((await compare({ changelog: { id: 'c', file: '' } })).error, /has no file yet/);
});

test('api-client.json both ways, a restored backup, and the page', async () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB);
  const base = { host: 'h', database: 'd', schema: 's', user: 'u' }, cfg = { version: 1, project: { name: 'Shop' }, databases: [{ name: 'test', ...base }, { name: 'preprod', ...base }], changelogs: [{ name: 'Log', database: 'test', file: 'db/m.yaml' }],
    schemaComparisons: [{ name: 'A <b>', database: 'test', against: 'preprod', changelog: 'Log', ignore: ['tmp_*', 'x'] }] };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  const { project: p, warnings } = applyConfig(structuredClone(cfg), { codeFolder: '/work' }), c = p.schemaComparisons[0]; assert.deepEqual(warnings, []);
  const def = schemaComparisonDef(p, c.id); assert.deepEqual([def.first.name, def.second.name, def.changelog.file, def.ignore], ['test', 'preprod', '/work/db/m.yaml', 'tmp_*, x']);
  const out = exportConfig(p).config; assert.deepEqual(out.schemaComparisons, cfg.schemaComparisons); assert.deepEqual(validateSchema(schema, out, { root: schema }), []);
  assert.deepEqual(riskyChanges(cfg, { project: p, codeFolder: '/work' }), []);
  assert.deepEqual(riskyChanges({ schemaComparisons: [{ name: c.name, against: 'test', ignore: '*' }] }, { project: p, codeFolder: '/work' }).map((x) => x.field), ['against', 'ignore']);
  restoreBackup({ data: structuredClone({ projects: [p] }) }, { projects: [p.id], sameName: 'keep' });
  const q = DB.projects.find((x) => x.id !== p.id), d = q.schemaComparisons[0]; assert.deepEqual([d.databaseId, d.otherId, d.changelogId], [q.databases[0].id, q.databases[1].id, q.changelogs[0].id]); assert.notEqual(d.id, c.id);

  S.projectId = p.id; Object.assign(S.database, { kind: 'schema', id: c.id, runId: null, result: null });
  assert.match(databasePageHtml(), /A &lt;b&gt;/); assert.match(databasePageHtml(), /data-action="sd-compare" >/);
  const { databaseActions } = await import('../renderer/app/actions/database.js');
  await databaseActions['sd-compare'](); assert.equal(calls[0].second.name, 'preprod'); assert.match(databasePageHtml(), /one: &lt;no&gt;[\s\S]*two: down/);

  const r = await compare({ ignore: 'tmp_*', changelog: { id: 'c1', file: log, contexts: '', labels: '', table: '' } });
  r.differences[0].table = '<i>'; Object.assign(S.database, { result: { ...r, for: c.id }, change: null, status: '' });
  let html = databasePageHtml(); assert.doesNotMatch(html, /<i>/);
  assert.match(html, /Not explained <b>2<\/b>[\s\S]*Explained by Liquibase <b>7<\/b>[\s\S]*Only the name differs <b>1<\/b>[\s\S]*All differences <b>10<\/b>/); assert.doesNotMatch(html, /Maybe explained/);
  assert.match(html, /1 change ran only on test and isn&#39;t in your changelog files[^<]*gone/); assert.match(html, /Change reason by dana ran on test on [^<]*, hasn&#39;t run on preprod/); assert.match(html, /Maybe made by hand on preprod/);
  Object.assign(S.database, { status: 'none', find: 'by_hand', change: r.differences.findIndex((x) => x.name === 'status'), source: { 0: '<x>' } });
  html = databasePageHtml(); assert.doesNotMatch(html, /Foreign key/); assert.match(html, /Index orders_by_hand/); assert.match(html, /&lt;x&gt;/); assert.match(html, /recorded another checksum/);
  Object.assign(S.database, { status: '', find: '', result: { ...await compare({ ignore: '*' }), for: c.id }, change: null }); assert.match(databasePageHtml(), /Neither schema has a table/); assert.doesNotMatch(databasePageHtml(), /✓ No differences/);
});
