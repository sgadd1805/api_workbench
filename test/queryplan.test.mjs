// "Why is it slow?": the plan main/db.js explainQuery reads, without changing anything; what renderer/app/queryplan.js makes of plans; and the page.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const db = createRequire(import.meta.url)('../main/db.js');
const pg = await startPostgres(); // before there is a window: PGlite would take this for a browser
const { connection } = pg;
await pg.admin(`CREATE TABLE aw_test.orders (id int PRIMARY KEY, customer_id int, status varchar(12), "Placed At" timestamp, note text);
  INSERT INTO aw_test.orders SELECT g, g % 500, CASE WHEN g % 7 = 0 THEN 'OPEN' ELSE 'DONE' END, timestamp '2026-01-01' + g * interval '1 minute', 'n' || g FROM generate_series(1, 40000) g;
  CREATE INDEX by_status ON aw_test.orders (status);
  CREATE TABLE aw_test.events (id int, day date, kind text) PARTITION BY RANGE (day);
  CREATE TABLE aw_test.events_1 PARTITION OF aw_test.events FOR VALUES FROM ('2026-01-01') TO ('2026-07-01'); CREATE TABLE aw_test.events_2 PARTITION OF aw_test.events FOR VALUES FROM ('2026-07-01') TO ('2027-01-01');
  INSERT INTO aw_test.events SELECT g, date '2026-01-01' + g % 360, 'k' || g % 900 FROM generate_series(1, 30000) g;`);
await pg.admin('ANALYZE aw_test.orders'); await pg.admin('ANALYZE aw_test.events');
const calls = [];
const api = { dbExplain: async (o) => { calls.push(o); return db.explainQuery(o); }, dbCancel: async (id) => db.cancel(id) };
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject, general } = await import('../renderer/app/store.js');
const { readPlan, readCondition } = await import('../renderer/app/queryplan.js');
const { askOf } = await import('../renderer/app/askdb.js');
const { askDbActions } = await import('../renderer/app/actions/askdb.js');
const { databaseActions } = await import('../renderer/app/actions/database.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { newDatabase, newQuery } = await import('../renderer/app/database.js');
after(() => pg.stop());

const explain = async (sql, measure = true, vars = {}) => { const r = await db.explainQuery({ connection, sql, vars, measure }); assert.equal(r.ok, true, r.error); return r; };
const sqlOf = async (sql, measure) => readPlan(await explain(sql, measure)).findings.flatMap((f) => f.sql).filter((x) => !x.startsWith('ANALYZE')); // PGlite doesn't note that a table was analyzed

test('a plan is read without running the query; measuring runs it', async () => {
  const t = Date.now(), r = await explain('SELECT pg_sleep(1)', false); assert.ok(Date.now() - t < 900); assert.equal(r.measured, false); assert.equal(r.plan['Execution Time'], undefined);
  const m = await explain('SELECT count(*) FROM orders WHERE customer_id = {{c}}', true, { c: 7 }); assert.equal(m.measured, true); assert.ok(m.plan['Execution Time'] > 0); assert.equal(m.identity.readOnly, true);
  assert.deepEqual(m.tables.map((x) => [x.name, x.rows]), [['orders', 40000]]); assert.deepEqual(m.tables[0].columns[1].slice(0, 2), ['customer_id', 'integer']); assert.deepEqual(m.tables[0].indexes.find((i) => i.name === 'by_status').keys, ['status']);
});
test('neither way changes anything, and what isn\'t a plain query is refused or not run', async () => {
  for (const sql of ["UPDATE orders SET note = 'X'", "EXPLAIN ANALYZE UPDATE orders SET note = 'X'", "SELECT 1; UPDATE orders SET note = 'X'", 'SELECT pg_terminate_backend(0)', "COMMIT; UPDATE orders SET note = 'X'"]) assert.equal((await db.explainQuery({ connection, sql, vars: {}, measure: true })).ok, false, sql);
  // Postgres itself lets EXPLAIN ANALYZE make the table of SELECT … INTO in a read-only transaction.
  for (const sql of ['SELECT * INTO copied FROM orders', "WITH u AS (UPDATE orders SET note = 'X' RETURNING *) SELECT * FROM u", "SELECT nextval('seq')", 'SELECT * FROM orders FOR UPDATE']) { const r = await db.explainQuery({ connection, sql, vars: {}, measure: true }); assert.ok(!r.ok || (!r.measured && r.unmeasured), sql); }
  const { rows: [x] } = await pg.admin("SELECT count(*) FILTER (WHERE note = 'X')::int AS changed, to_regclass('aw_test.copied') AS copied FROM aw_test.orders"); assert.deepEqual(x, { changed: 0, copied: null });
  assert.equal((await pg.admin('SELECT is_called FROM aw_test.seq')).rows[0].is_called, false);
});
test('conditions as Postgres writes them', () => {
  const types = new Map([['status', 'character varying'], ['id', 'integer'], ['at', 'timestamp without time zone'], ['Odd "one"', 'text']]), read = (s) => { const c = readCondition(s, 'o', types); return [c.kind, c.key ?? c.why ?? null]; };
  assert.deepEqual(read("((o.status)::text = 'a) AND (o.x'::text)"), ['equal', 'status']); assert.deepEqual(read("(o.id = ANY ('{1,2}'::integer[]))"), ['equal', 'id']); assert.deepEqual(read('(5 < o.id)'), ['range', 'id']); assert.deepEqual(read('(c.id = o.id)'), ['equal', 'id']);
  assert.deepEqual(read("((o.id)::text = '5'::text)"), ['wrapped', 'cast']); assert.deepEqual(read("((o.at)::date = '2026-01-01'::date)"), ['wrapped', 'day']); assert.deepEqual(read("(lower(o.status) = 'x'::text)"), ['equal', 'lower(status)']); assert.deepEqual(read("(my_fn(o.id) = 3)"), ['wrapped', 'function']);
  assert.deepEqual(read(`(o."Odd ""one""" = 'x'::text)`), ['equal', '"Odd ""one"""']); assert.deepEqual(read("(o.note ~~ 'a%'::text)"), ['prefix', 'note text_pattern_ops']); assert.deepEqual(read("(o.note ~~ '%a'::text)"), ['contains', 'note']); assert.deepEqual(read('(NOT o.done)'), ['equal', 'done']); assert.deepEqual(read('(o.note IS NULL)'), ['equal', 'note']);
  for (const s of ['(o.id <> 3)', '(o.id = o.other)', '(c.id = 3)', "(c.note = 'o.id'::text)", '(o.note IS NOT NULL)', '(random() > 0.5)']) assert.equal(read(s)[0], 'other', s);
  assert.equal(readCondition("((o.id = 1) OR ((o.status)::text = 'x'::text))", 'o', types).kind, 'either');
});
test('an index is suggested for what the query looks for, and Postgres then uses it', async () => {
  const q = 'SELECT * FROM orders WHERE customer_id = 7'; const [sql, ...more] = await sqlOf(q); assert.deepEqual([sql, more], ['CREATE INDEX CONCURRENTLY ON aw_test.orders (customer_id);', []]); assert.deepEqual(await sqlOf(q, false), [sql]);
  await pg.admin(sql.replace('INDEX CONCURRENTLY', 'INDEX tried')); try { assert.match(JSON.stringify((await explain(q)).plan), /"Index Name":"tried"/); assert.deepEqual(await sqlOf(q), []); } finally { await pg.admin('DROP INDEX aw_test.tried'); }
  assert.deepEqual(await sqlOf(`SELECT * FROM orders WHERE "Placed At" > '2026-01-02' AND customer_id = 7 AND status <> 'x'`), ['CREATE INDEX CONCURRENTLY ON aw_test.orders (customer_id, "Placed At");']);
  assert.deepEqual(await sqlOf('SELECT * FROM orders ORDER BY "Placed At" DESC LIMIT 5'), ['CREATE INDEX CONCURRENTLY ON aw_test.orders ("Placed At");']);
  assert.deepEqual(await sqlOf('SELECT max("Placed At") FROM orders'), ['CREATE INDEX CONCURRENTLY ON aw_test.orders ("Placed At");']);
  assert.deepEqual(await sqlOf("SELECT * FROM events WHERE kind = 'k5'"), ['CREATE INDEX ON aw_test.events (kind);'], 'one for the table, not one for each partition');
  assert.deepEqual(await sqlOf('SELECT x.id, (SELECT count(*) FROM orders o WHERE o.customer_id = x.id) FROM orders x WHERE x.id < 5'), ['CREATE INDEX CONCURRENTLY ON aw_test.orders (customer_id);']);
});
test('no index where none would help', async () => {
  for (const q of ['SELECT status, count(*) FROM orders GROUP BY status', 'SELECT * FROM orders WHERE id = 5', "SELECT * FROM orders WHERE status = 'OPEN'", 'SELECT * FROM orders WHERE id > 100', 'SELECT 1', 'SELECT * FROM job WHERE note = \'a\'']) assert.deepEqual(await sqlOf(q), [], q);
  const [f] = readPlan(await explain('SELECT * FROM orders WHERE id::text = \'5\'')).findings; assert.match(f.text, /another type first/); assert.deepEqual(f.sql, []);
});

const orders = { schema: 's', name: 'orders', rows: 1e6, live: 1e6, changed: 0, analyzed: '2026-12-01', columns: [['id', 'integer', -1], ['customer_id', 'integer', 50000]], indexes: [{ name: 'orders_pkey', method: 'btree', valid: true, partial: false, keys: ['id'] }] };
const node = (type, o = {}, Plans = []) => ({ 'Node Type': type, 'Total Cost': 100, 'Plan Rows': 1, 'Actual Total Time': 100, 'Actual Rows': 1, 'Actual Loops': 1, Plans, ...o }), of = (t, o) => ({ 'Relation Name': t.name, Schema: t.schema, Alias: t.name, ...o });
const read = (Plan, tables = [orders], ms = 1000) => readPlan({ plan: { Plan, 'Execution Time': ms, 'Planning Time': 1 }, tables, measured: true });
test('times: parallel workers share theirs, a WITH query counts where it is read', () => {
  const p = read(node('Gather', { 'Workers Planned': 2, 'Actual Total Time': 110, 'Actual Rows': 20 }, [node('Seq Scan', of(orders, { 'Parallel Aware': true, 'Actual Total Time': 100, 'Actual Loops': 3, 'Actual Rows': 7, 'Plan Rows': 8, Filter: '(orders.customer_id = 7)', 'Rows Removed by Filter': 333326 }))]));
  assert.deepEqual(p.steps.map((s) => Math.round(s.own)), [10, 100]); assert.equal(p.steps[1].rows, 20); assert.match(p.findings[0].title, /^Reads all of orders to find 20 rows$/); assert.match(p.findings[0].text, /^1,000,000 rows read/);
  const w = read(node('Nested Loop', { 'Actual Total Time': 100 }, [node('Seq Scan', { ...of(orders), 'Subplan Name': 'CTE w', 'Actual Total Time': 90 }), node('CTE Scan', { 'CTE Name': 'w', 'Actual Total Time': 92 }), node('Result', { 'Actual Total Time': 1 })]));
  assert.deepEqual(w.steps.map((s) => Math.round(s.own)), [7, 90, 2, 1]);
});
test('sorting on disk, wrong expectations, old statistics, broken indexes, every row with every row', () => {
  const titles = (...a) => read(...a).findings.map((f) => f.title);
  assert.deepEqual(titles(node('Sort', { 'Sort Key': ['x'], 'Sort Space Type': 'Disk', 'Sort Space Used': 48000, 'Actual Rows': 5000 })), ["Sorting didn't fit in memory"]);
  const wrong = node('Index Scan', of(orders, { 'Index Name': 'orders_pkey', 'Plan Rows': 1, 'Actual Rows': 84000 }));
  assert.deepEqual(titles(wrong), ['Postgres expected 1 row of orders and got 84,000']); const old = read(wrong, [{ ...orders, changed: 400000 }]); assert.deepEqual(old.findings.map((f) => f.sql), [['ANALYZE s.orders;']]);
  assert.deepEqual(titles(node('Result'), [{ ...orders, changed: 400000, indexes: [{ ...orders.indexes[0], name: 'half', valid: false }] }]).sort(), ['The index half is broken', 'The statistics of orders are out of date']);
  assert.match(titles(node('Nested Loop', { 'Actual Rows': 1e6 }, [node('Seq Scan', of(orders, { 'Actual Rows': 1000 })), node('Materialize', { 'Actual Loops': 1000, 'Actual Rows': 1000, 'Actual Total Time': 0.01 }, [node('Seq Scan', of(orders, { 'Actual Total Time': 1, 'Actual Rows': 1000 }))])])).join(), /every row/);
  const wide = read(node('Index Scan', of(orders, { 'Index Name': 'by_day', 'Index Cond': '(orders.day = 3)', Filter: '(orders.customer_id = 7)', 'Rows Removed by Filter': 50000 }))); assert.match(wide.findings[0].title, /by_day finds too many rows/); assert.deepEqual(wide.findings[0].sql, ['CREATE INDEX CONCURRENTLY ON s.orders (customer_id, day);']);
});

let p, d;
beforeEach(() => { Object.assign(DB, normalizeDB({ projects: [] })); p = addProject('P'); S.projectId = p.id; S.page = 'database'; d = newDatabase({ ...connection, id: `d${Math.random()}` }); p.databases.push(d); calls.length = 0; });
const show = (place, sql) => { const q = newQuery({ name: 'Q', databaseId: d.id, sql }); place.queries.push(q); Object.assign(S.database, { kind: 'query', id: q.id, result: null, runId: null }); };
test('the page: the plan first, then measured, also without a project', async () => {
  show(p, "SELECT * FROM orders WHERE customer_id = 7 AND note <> '<b>'"); assert.match(databasePageHtml(), /data-action="db-explain"/);
  await databaseActions['db-explain']({}); let h = databasePageHtml(); assert.equal(calls[0].measure, false); assert.match(h, /The query wasn't run/); assert.match(h, /CREATE INDEX CONCURRENTLY ON aw_test\.orders \(customer_id\);/); assert.match(h, /data-action="db-explain" data-measure="1"/); assert.match(h, /&lt;b&gt;/); assert.doesNotMatch(h, /<b>'/);
  await databaseActions['db-explain']({ measure: '1' }); h = databasePageHtml(); assert.match(h, /It took [\d.]+ m?s\./); assert.match(h, /Measure again/); assert.doesNotMatch(h, /NaN|undefined/);
  S.projectId = null; general().databases.push(d); show(general(), 'SELECT nope'); await databaseActions['db-explain']({}); assert.match(databasePageHtml(), /nope&quot; does not exist/);
});
test('the page says when measuring wasn\'t possible, and works on Claude\'s query', async () => {
  show(p, 'SELECT * INTO copied FROM orders'); await databaseActions['db-explain']({ measure: '1' }); assert.match(databasePageHtml(), /It couldn't be measured: .*INTO/);
  S.database.result = { ...S.database.result, unmeasured: 'canceling statement due to statement timeout' }; assert.match(databasePageHtml(), /still running after 30 seconds/);
  Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); Object.assign(S.database, { kind: 'database', id: d.id, result: null }); Object.assign(askOf(d.id), { state: 'done', question: 'Q', sql: 'SELECT * FROM orders WHERE customer_id = 7' });
  assert.match(databasePageHtml(), /data-action="ask-explain"/); await askDbActions['ask-explain']({}); assert.match(databasePageHtml(), /CREATE INDEX CONCURRENTLY/); assert.match(databasePageHtml(), /data-action="ask-explain" data-measure="1"/);
});
