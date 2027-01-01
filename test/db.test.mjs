// main/db.js: what counts as a query, bound variables, and that nothing sent through it can change the database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const db = createRequire(import.meta.url)('../main/db.js');
let pg, connection;
before(async () => { pg = await startPostgres(); connection = pg.connection; });
after(() => pg?.stop());
const run = (sql, vars, extra) => db.runQuery({ connection, sql, vars, ...extra });

test('only one query is accepted, whatever comments or brackets come first', () => {
  for (const ok of ['select 1', ' -- why\n SELECT 1;', '/* a */ with x as (select 1) select * from x', '(select 1) union (select 2)', 'table job', 'values (1)', 'select 1 ;\n ; ']) assert.ok(db.checkStatement(ok));
  assert.equal(db.checkStatement('select 1;\n'), 'select 1');
  for (const bad of ['update job set status=1', '/* select */ delete from job', '-- select\ncommit', 'begin read write', 'set transaction read write', 'call p()', 'do $$ begin end $$', 'explain analyze delete from job', 'copy job to stdout']) assert.throws(() => db.checkStatement(bad), /Only queries can run here/);
  for (const empty of ['', ' ;', '-- nothing']) assert.throws(() => db.checkStatement(empty), /empty/);
});

test('variables are sent beside the SQL; inside quotes they are refused, in comments ignored', () => {
  assert.deepEqual(db.bindVariables('select {{a}}, {{ b }}, {{a}}', { a: "x'; drop table job --", b: 2 }), { text: 'select $1, $2, $1', values: ["x'; drop table job --", '2'] });
  assert.deepEqual(db.bindVariables("select '{\"a\":1}' -- {{nope}}\n, {{a}} /* {{nope}} */", { a: '1' }), { text: "select '{\"a\":1}' -- {{nope}}\n, $1 /* {{nope}} */", values: ['1'] });
  assert.throws(() => db.bindVariables("select '{{a}}'", { a: 1 }), /inside quotes/);
  assert.throws(() => db.bindVariables('select {{a}}', {}), /\{\{a\}\} has no value/);
  assert.throws(() => db.bindVariables('select {{toString}}', {}), /no value/);
});

test('reads rows as Postgres wrote them: no time zone shift, no lost digits, NULL apart from empty', async () => {
  const r = await run('select * from job order by id');
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.columns, ['id', 'status', 'note', 'at', 'amount']);
  assert.deepEqual(r.rows, [['1', 'N', 'a', '2026-12-03 16:30:43.123456', '5.00'], ['2', 'N', '', '2026-12-03 16:30:43', '1'], ['3', 'P', null, null, '9007199254740993']]);
  assert.equal(r.truncated, false);
  assert.equal(r.identity.schema, 'aw_test'); assert.equal(r.identity.readOnly, true); assert.equal(r.identity.canWrite, true);
});

test('row limit: order kept, cut-off results say so, an exact fit does not', async () => {
  const cut = await run('select id from job order by id desc', {}, { limit: 2 });
  assert.deepEqual([cut.rows, cut.truncated], [[['3'], ['2']], true]);
  const fit = await run('select id from job order by id desc', {}, { limit: 3 });
  assert.deepEqual([fit.rows.length, fit.truncated], [3, false]);
  assert.deepEqual((await run('select id from job where id = 99')).rows, []);
});

test('a variable reaches the query as a value', async () => {
  assert.deepEqual((await run('select id from job where status = {{s}} and id <= {{max}} order by id', { s: 'N', max: 1 })).rows, [['1']]);
  assert.deepEqual((await run('select count(*) from job where note = {{s}}', { s: "' or true --" })).rows, [['0']]);
});

test('a wrong schema or database, or a missing schema, runs nothing', async () => {
  const wrong = await db.runQuery({ connection: { ...connection, schema: 'other' }, sql: 'select 1' });
  assert.equal(wrong.ok, false); assert.match(wrong.error, /Schema other doesn't exist/);
  const none = await db.runQuery({ connection: { ...connection, schema: '' }, sql: 'select 1' });
  assert.match(none.error, /needs a schema/);
  if (pg.engine === 'server') assert.match((await db.runQuery({ connection: { ...connection, database: 'nope' }, sql: 'select 1' })).error, /does not exist/);
});

// PGlite takes any password, so a stand-in asks for one here.
test('a server that asks for a password, when there is none, is an error and not a wait', async (t) => {
  const was = process.env.PGPASSWORD; delete process.env.PGPASSWORD; t.after(() => { if (was !== undefined) process.env.PGPASSWORD = was; }); // used when a connection has none
  const msg = (type, body) => { const b = Buffer.alloc(5); b.write(type); b.writeInt32BE(body.length + 4, 1); return Buffer.concat([b, body]); }, auth = (n, rest) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return msg('R', Buffer.concat([b, Buffer.from(rest)])); };
  const server = net.createServer((s) => { let n = 0; s.on('error', () => {}); s.on('data', () => { if (++n === 1) s.write(auth(10, 'SCRAM-SHA-256\0\0')); else if (n === 2) s.write(auth(11, 'r=x,s=c2FsdA==,i=4096')); }); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const r = await db.runQuery({ connection: { ...connection, port: String(server.address().port), password: '' }, sql: 'select 1' }); server.close();
  assert.equal(r.error, 'The database asks for a password, and this connection has none');
});

test('a SQL error is reported, never returned as rows', async () => {
  const r = await run('select nope from job');
  assert.deepEqual([r.ok, r.rows], [false, undefined]);
  assert.match(r.error, /column "nope" does not exist/);
});

test('nothing sent through it changes the database', async () => {
  const U = "update job set status = 'X'";
  const attempts = [
    [U], [`begin read write; ${U}; commit`], [`commit; ${U}`], [`select 1; commit; ${U}`], [`select 1; ${U}`],
    [`with u as (${U} returning *) select * from u`], ["select nextval('seq')"], ['select * into copy from job'], ['select * from job for update'],
    ['set transaction read write', U, 'commit'], ['commit', U],
    ["select set_config('transaction_read_only', 'off', false)", `with u as (${U} returning *) select * from u`],
    ["select set_config('default_transaction_read_only', 'off', false)", `with u as (${U} returning *) select * from u`],
  ];
  for (const seq of attempts) {
    await db.withDatabase(connection, async ({ query }) => {
      let refused = 0;
      for (const sql of seq) await query(sql).catch(() => { refused++; });
      assert.ok(refused >= 1, `something in ${JSON.stringify(seq)} is refused`);
    });
    const { rows: [r] } = await pg.admin("select count(*) filter (where status = 'X')::int as x, count(*)::int as n, to_regclass('aw_test.copy') as copy from aw_test.job");
    assert.deepEqual(r, { x: 0, n: 3, copy: null }, JSON.stringify(seq));
  }
  assert.equal((await pg.admin('select is_called from aw_test.seq')).rows[0].is_called, false);
});

test('the session is read-only by default as well', async () => {
  assert.deepEqual((await run("select current_setting('transaction_read_only'), current_setting('default_transaction_read_only')")).rows, [['on', 'on']]);
});

test('functions that act outside the transaction are refused, however they are reached', async () => {
  await pg.admin(`create function aw_test.inner_kill() returns boolean language sql as 'select pg_terminate_backend(0)';
    create function aw_test.outer_kill() returns boolean language plpgsql as 'begin return inner_kill(); end';
    create view aw_test.kill_view as select pg_terminate_backend(0) as k;
    create function aw_test.fine() returns bigint language plpgsql as 'begin return (select count(*) from job); end'`);
  try {
    for (const sql of ['select pg_terminate_backend(0)', 'select "pg_terminate_backend" (0)', 'select PG_CATALOG.PG_Reload_Conf()', "select lo_export(1, '/tmp/x')", 'select 1 limit pg_terminate_backend(0)::int',
      "select query_to_xml('select 1', true, true, '')", 'select outer_kill()', 'select * from kill_view', 'values (pg_cancel_backend(0))', 'select 1 limit pg_terminate_backend/* x */(0)::int', "select 'pg_reload_conf()'", 'with x as (select pg_switch_wal()) select 1']) {
      const r = await run(sql); assert.equal(r.ok, false, sql); assert.match(r.error, /outside the read-only transaction/, sql);
    }
    if (pg.engine === 'server') {
    await pg.admin('create extension if not exists dblink');
    const r = await run("select dblink_exec('dbname=postgres', 'update aw_test.job set status = ''X''')");
    assert.match(r.error, /dblink_exec\(\) can act outside/);
  }
  assert.match((await run('select U&"pg\\005fcancel_backend"(0)')).error, /can't be checked/);
    for (const sql of ['select fine()', "select count(*), max(at), now(), coalesce(lower('A (b)'), '') from job", 'select gen_random_uuid(), random(), clock_timestamp()', 'select count(*) from pg_locks', "select pg_total_relation_size('job')", 'select id, row_number() over (order by id) from job']) {
      const r = await run(sql); assert.equal(r.ok, true, `${sql}: ${r.error}`);
    }
  } finally { await pg.admin('drop view aw_test.kill_view; drop function aw_test.outer_kill(), aw_test.inner_kill(), aw_test.fine()'); }
});

test('functions whose SQL can\'t be known beforehand are refused, however they are reached', async () => {
  await pg.admin(`create function aw_test.hidden() returns text language plpgsql as $$declare r text; begin execute 'select pg_reload' || '_conf()' into r; return r; end$$;
    create function aw_test.calls_hidden() returns text language sql stable as 'select aw_test.hidden()';
    create view aw_test.hidden_view as select aw_test.hidden() as h;
    create function aw_test.execute_count() returns bigint language plpgsql as 'begin return (select count(*) from job); end'`);
  try {
    for (const sql of ['select hidden()', 'select calls_hidden()', 'select * from hidden_view']) {
      const r = await run(sql); assert.equal(r.ok, false, sql); assert.match(r.error, /hidden\(\) can't be checked/, sql);
    }
    assert.equal((await run('select execute_count()')).ok, true); // only a name with "execute" in it
  } finally { await pg.admin('drop view aw_test.hidden_view; drop function aw_test.calls_hidden(), aw_test.hidden(), aw_test.execute_count()'); }
});

test('after a failed query the next still runs, in the right schema and at the same moment', async () => {
  await db.withDatabase(connection, async ({ query }) => {
    const [[t1]] = (await query('select now()')).rows;
    await assert.rejects(query('select 1/0'), /division by zero/);
    await query("select set_config('search_path', 'pg_catalog', true)");
    assert.deepEqual((await query('select count(*) from job')).rows, [['3']]);
    assert.deepEqual((await query('select now()')).rows, [[t1]]);
  });
});

test('rows another session adds during the run are not seen', { skip: !process.env.AW_TEST_PG && 'needs AW_TEST_PG (PGlite serves one connection at a time)' }, async () => {
  await db.withDatabase(connection, async ({ query }) => {
    await pg.admin("insert into aw_test.job values (50, 'N')");
    assert.deepEqual((await query('select count(*) from job')).rows, [['3']]);
  });
  await pg.admin('delete from aw_test.job where id = 50');
});

test('canceling and the time limit end a slow query', { skip: !process.env.AW_TEST_PG && 'needs AW_TEST_PG' }, async () => {
  const slow = db.runQuery({ id: 'r1', connection, sql: 'select pg_sleep(20)' });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(db.cancel('r1'), true);
  const t0 = Date.now(), r = await slow;
  assert.deepEqual([r.ok, r.error], [false, 'Canceled']); assert.ok(Date.now() - t0 < 3000);
  const saved = db.LIMITS.statementMs; db.LIMITS.statementMs = 300;
  try { assert.match((await run('select pg_sleep(5)')).error, /statement timeout/); } finally { db.LIMITS.statementMs = saved; }
});

test('a login that can only read is recognised', { skip: !process.env.AW_TEST_PG && 'needs AW_TEST_PG' }, async () => {
  await pg.admin("drop role if exists aw_reader; create role aw_reader login password 'r'; grant usage on schema aw_test to aw_reader; grant select on all tables in schema aw_test to aw_reader");
  try {
    const r = await db.testConnection({ connection: { ...connection, user: 'aw_reader', password: 'r' } });
    assert.equal(r.identity?.canWrite, false, r.error);
    await pg.admin('create schema aw_other; create table aw_other.t (id int); grant usage on schema aw_other to aw_reader; grant insert on aw_other.t to aw_reader');
    assert.equal((await db.testConnection({ connection: { ...connection, user: 'aw_reader', password: 'r' } })).identity?.canWrite, true, 'rights in another schema count too');
  } finally { await pg.admin('drop schema if exists aw_other cascade; drop owned by aw_reader; drop role aw_reader'); }
});

test('password command: its output is used; failures and silence stop the run without repeating the command', async () => {
  assert.equal(await db.passwordFor({ passwordCommand: 'echo s3cret', password: 'old' }), 's3cret');
  assert.equal(await db.passwordFor({ password: 'saved' }), 'saved');
  await assert.rejects(db.passwordFor({ passwordCommand: 'echo topsecret && exit 3' }), (e) => /failed \(exit 3\)/.test(e.message) && !/topsecret/.test(e.message));
  await assert.rejects(db.passwordFor({ passwordCommand: process.platform === 'win32' ? 'rem' : 'true' }), /printed nothing/);
});

test('an unreachable server says so', async () => {
  const r = await db.testConnection({ connection: { ...connection, port: '1' } });
  assert.match(r.error, /Connection refused/);
});
