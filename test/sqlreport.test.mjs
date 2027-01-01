// Saved queries from .sql files: several in one, another environment's schema, the report view, Copy and CSV.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';
import { schemasIn, swapSchema, inQuotes } from '../renderer/app/sqltext.js';
import { asReport, toCsv, toClipboard, isNumber } from '../renderer/app/dbreport.js';

const db = createRequire(import.meta.url)('../main/db.js');
let pg; before(async () => { pg = await startPostgres(); }); after(() => pg?.stop());
const all = (sql, extra) => db.runAll({ connection: pg.connection, sql, vars: {}, ...extra });

const DRILL = `-- Set the date; then run #1 first. It's read-only.
-- psql -h HOST -f drill.sql
\\pset pager off
-- #1: Summary -- why a gap; see below
WITH t AS (SELECT 1) SELECT 'a;b' AS x, "count" FROM (SELECT count(*) FROM job) c, t;

/* 2) Each job. Longer text */
SELECT id FROM job /* ; */ ORDER BY id; -- the end
;`;

test('a file is split at its semicolons, not at those in text and comments, and numbered comments name its queries', () => {
  const list = db.splitQueries(DRILL);
  assert.deepEqual(list.map((x) => x.title), ['Summary', 'Each job']);
  assert.match(list[0].sql, /'a;b'/); assert.match(list[1].sql, /\/\* ; \*\/ ORDER BY id$/); assert.doesNotMatch(list[0].sql, /pset/);
  assert.deepEqual(db.splitQueries("select $x$ ; $x$; select E'\\';' ; select \"a;b\"").length, 3);
  assert.throws(() => db.splitQueries('\\copy job to x.csv\nselect 1'), /\\copy is a command of psql/);
  assert.equal(db.splitQueries("select E'\\n'")[0].sql, "select E'\\n'");
});

test('text that never ends is read quickly: 20,000 openings of $tags$, comments and spaces', () => {
  const began = Date.now(), many = (f) => Array.from({ length: 20000 }, (_, i) => f(i)).join('');
  for (const text of [many((i) => `$a${i}$ `), many(() => '/* '), many(() => '   ')]) { db.splitQueries(text); schemasIn(text); }
  assert.ok(Date.now() - began < 2000, `${Date.now() - began} ms`);
  assert.deepEqual(db.splitQueries('select $a$ /* ; $b$ ; $a$; select /* $c$ ; 1').map((x) => x.sql), ['select $a$ /* ; $b$ ; $a$', 'select /* $c$', '1']);
});

test('all queries of a text run, each with its rows; a wrong one says so and the others still run', async () => {
  const r = await all(DRILL); assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.results.map((x) => x.rows), [[['a;b', '3']], [['1'], ['2'], ['3']]]);
  const some = await all('select 1; select nope; select 3');
  assert.deepEqual(some.results.map((x) => x.rows?.[0][0] || /nope/.test(x.error)), ['1', true, '3']);
  assert.match((await all('')).error, /empty/);
});

test('nothing runs when one of them is not a query, and none can change data', async () => {
  const r = await all('select 1; delete from job; select 2');
  assert.equal(r.ok, false); assert.match(r.error, /^Query 2 of 3: Only queries can run here/);
  const w = await all('with x as (delete from job returning id) select * from x; select count(*) from job');
  assert.match(w.results[0].error, /read-only/); assert.deepEqual(w.results[1].rows, [['3']]);
});

test('elsewhere a text with several queries is refused in words', async () => {
  assert.match((await db.runQuery({ connection: pg.connection, sql: 'select 1; select 2', vars: {} })).error, /only the Database page runs several/);
});

test('a longer time limit reaches Postgres', async () => {
  const r = await all("select current_setting('statement_timeout')", { sec: 120 }); assert.deepEqual(r.results[0].rows, [['2min']]);
  assert.deepEqual((await all("select current_setting('statement_timeout')", { sec: 1e9 })).results[0].rows, [['15min']]);
  assert.deepEqual((await all("select current_setting('statement_timeout')")).results[0].rows, [['30s']]);
});

test('only .sql files are read, from the code folder or by their full path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sql-'));
  fs.writeFileSync(path.join(dir, 'a.sql'), '\uFEFFselect 1'); fs.writeFileSync(path.join(dir, 'key.pem'), 'x'); fs.writeFileSync(path.join(dir, 'w.sql'), Buffer.from('\uFEFFselect 2', 'utf16le'));
  assert.equal(db.readSqlFile({ file: 'a.sql', cwd: dir }).sql, 'select 1'); assert.equal(db.readSqlFile({ file: path.join(dir, 'w.sql') }).sql, 'select 2');
  assert.match(db.readSqlFile({ file: path.join(dir, 'key.pem') }).error, /\.sql/); assert.match(db.readSqlFile({ file: 'a.sql' }).error, /whole path/); assert.match(db.readSqlFile({ file: 'b.sql', cwd: dir }).error, /There is no file/);
  fs.rmSync(dir, { recursive: true });
});

const SHOP = `SELECT o.id, extract(year FROM o.created), o.a IS DISTINCT FROM i.b -- shop_prod.note
FROM shop_prod.orders o, generate_series(1, 2) g, "Audit".log l
LEFT JOIN (shop_prod.items i JOIN pg_catalog.pg_class k ON k.oid = i.id) ON shop_prod.orders.id = i.id
WHERE EXISTS (SELECT 1 FROM Shop_Prod.stock s WHERE s.x = 'shop_prod.orders'::regclass)`;
test('the schemas that a query names are found, not aliases, columns or text', () => {
  assert.deepEqual(schemasIn(SHOP), ['shop_prod', 'Audit']);
  assert.deepEqual(schemasIn('with a as (select 1) select x.y from a x where x.y in (1, 2) order by x.y, x.z'), []);
});
test('another schema is read by changing its name only', () => {
  const out = swapSchema(SHOP, 'shop_prod', 'shop_test');
  assert.equal(out.match(/shop_test\./g).length, 4); assert.match(out, /-- shop_prod\.note/); assert.match(out, /'shop_prod\.orders'::regclass/); assert.equal(inQuotes(out, 'shop_prod'), true);
  assert.match(swapSchema('select * from a.b', 'a', 'My Shop'), /from "My Shop"\.b/);
});

const ROWS = { columns: ['no', 'What', 'yesterday', 'today'], rows: [['1', '', '', ''], ['2', 'Orders', '', null], ['3', 'Received', '1,204', '990'], ['4', 'Diff: a - b', '0', '16'], ['5', 'diff: c - d', '0.0', '']] };
test('a result reads as a report by its shape; the rows chosen are checked', () => {
  const r = asReport(ROWS, { rows: 'Diff:', value: '0' });
  assert.deepEqual(r.columns, ['What', 'yesterday', 'today']); assert.deepEqual(r.rows.map((x) => x.kind), ['gap', 'heading', 'row', 'row', 'row']);
  assert.equal(r.shaped, true); assert.equal(r.checked, 2); assert.deepEqual(r.off.map((x) => [x.name, x.off]), [['Diff: a - b', [1]]]);
  assert.equal(asReport(ROWS).checked, 0);
  assert.equal(asReport({ columns: ['id', 'note'], rows: [['1', null], ['2', 'x']] }).shaped, false);
  assert.equal(asReport({ columns: ['n'], rows: [['1']] }), null);
  assert.equal(asReport({ columns: ['k', 'v'], rows: [['State', 'OK'], ['State 2', 'BAD']] }, { rows: 'state', value: 'OK' }).off.length, 1);
  for (const [v, is] of [['1,204', true], ['-3.5', true], ['12%', true], ['2026-12-30', false], ['', false], ['.', false], ['1,2', false]]) assert.equal(isNumber(v), is, v);
});
test('CSV keeps every column; Copy gives a table and text, with everything escaped', () => {
  assert.equal(toCsv({ columns: ['a', 'b'], rows: [['1,2', null], ['say "x"', 'l\nm']] }), '\uFEFFa,b\r\n"1,2",\r\n"say ""x""","l\nm"\r\n');
  const x = { ...ROWS, rows: [...ROWS.rows, ['6', '<b>', '1', '2']] }, c = toClipboard(x, asReport(x, { rows: 'diff' }));
  assert.match(c.html, /&lt;b&gt;/); assert.doesNotMatch(c.html, /<b>/); assert.match(c.html, /colspan="3"[^>]*>Orders</); assert.equal(c.text.split('\n')[3], 'Received\t1,204\t990');
  assert.equal(toClipboard(ROWS, null).text.split('\n')[0], 'no\tWhat\tyesterday\ttoday');
});
