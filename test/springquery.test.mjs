// Queries in Java code: what is read from the code (main/springcode.js), the SQL that is made of them, and the rows that a changing query
// would change, compared with what it does change. With AW_TEST_SPRING=<a compiled Spring project that has shop.Order>, its Hibernate too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const require = createRequire(import.meta.url), code = require('../main/springcode.js'), spring = require('../main/springquery.js'), java = require('../main/javaproject.js'), db = require('../main/db.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-spring-'));
const put = (name, text) => { const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
let pg; before(async () => { pg = await startPostgres(); }); after(async () => { fs.rmSync(root, { recursive: true, force: true }); await pg?.stop(); });

const REPO = `package shop;
import shop.model.Status;
/** @Query("not this one") */
public interface OrderRepository extends JpaRepository<Order, Long> {
  String BASE = "select o from Order o ";
  @Query("""
      select o from Order o
      where o.status = :status
        and o.note <> ':none'
      """)
  List<Order> recent(@Param("status") Status s, Pageable page);
  // @Query("nor this")
  @Modifying(clearAutomatically = true)
  @Query("update Order o set o.status = :to " +
         "where o.id in (:ids)")
  @Transactional int move(@Param("to") Status to, @Param("ids") Collection<Long> ids);
  @Query(BASE + "where o.name like %?1% or o.x = ?2") Order one(final String name, long x);
  @Query(nativeQuery = true, value = "select j.at::date, '?' from job j where j.note = :#{#f.note} and j.x = :x -- :y") List<Object[]> plain(Filter f, UUID x);
  @Query(Texts.FIND) List<Order> far();
  @Query(Missing.FIND) List<Order> lost();
  @Query(name = "Order.named") List<Order> named();
  <T> List<T> none(Class<T> type);
}`;

test('reads each @Query with its method, its text and the values it needs', () => {
  const q = Object.fromEntries(code.readQueries(REPO).map((x) => [x.method, x]));
  assert.deepEqual(Object.keys(q), ['recent', 'move', 'one', 'plain', 'far', 'lost', 'named']);
  assert.equal(q.recent.text, 'select o from Order o\nwhere o.status = :status\n  and o.note <> \':none\'');
  assert.deepEqual([q.recent.line, q.recent.entity, q.recent.does, q.recent.paged, q.recent.key], [6, 'Order', 'read', true, 'OrderRepository.recent']);
  assert.deepEqual(q.recent.params.map((p) => [p.key, p.name, p.type]), [[':status', 'status', 'Status']]);
  assert.deepEqual([q.move.does, q.move.params.map((p) => [p.key, p.type, p.many])], ['update', [[':to', 'Status', false], [':ids', 'Long', true]]]);
  assert.equal(q.one.text, 'select o from Order o where o.name like %?1% or o.x = ?2');
  assert.deepEqual(q.one.params.map((p) => [p.key, p.name, p.primitive]), [['?1', 'name', false], ['?2', 'x', true]]);
  assert.deepEqual([q.plain.native, q.plain.params.map((p) => [p.key, p.name, p.type])], [true, [['#{#f.note}', 'f.note', ''], [':x', 'x', 'UUID']]]);
  assert.match(q.far.problem, /Texts\.FIND/); assert.match(q.named.problem, /named query/);
});

test('finds the queries of a folder, with constants and enums of other files, and none in tests or build output', async () => {
  const repo = put('src/main/java/shop/OrderRepository.java', REPO);
  put('src/main/java/shop/Texts.java', 'package shop; class Texts { static final String PART = "select o "; public static final String FIND = PART + "from Order o"; }');
  put('src/main/java/shop/model/Status.java', 'package shop.model; public enum Status { @Deprecated NEW("n", 1), PAID("p", 2) { int x() { return 1; } }, DONE; Status() {} }');
  put('src/main/java/other/Status.java', 'package other; enum Status { X, Y }');
  put('src/test/java/shop/TestRepository.java', REPO); put('target/generated/A.java', REPO); put('pom.xml', '<project/>');
  const r = await spring.springQuery({ op: 'find', root }); assert.equal(r.ok, true, r.error);
  assert.deepEqual([...new Set(r.queries.map((q) => q.file))], [repo]);
  assert.equal(r.queries.find((q) => q.method === 'far').text, 'select o from Order o');
  assert.deepEqual(r.queries.find((q) => q.method === 'recent').params[0].options, ['NEW', 'PAID', 'DONE']);
  const at = await spring.springQuery({ op: 'at', file: repo, line: 14, text: REPO.replace('o.id in', 'o.key in') });
  assert.deepEqual([at.query.method, at.query.unsaved, /o\.key in/.test(at.query.text)], ['move', true, true]);
  fs.writeFileSync(repo, `\n${REPO.replace('o.status = :status', 'o.status > :status')}`);
  const again = await spring.springQuery({ op: 'again', query: r.queries[0] }); assert.deepEqual([again.query.line, again.query.id, /> :status/.test(again.query.text)], [7, r.queries[0].id, true]);
  assert.match((await spring.springQuery({ op: 'again', query: { ...r.queries[0], key: 'OrderRepository.gone' } })).error, /no longer in OrderRepository\.java/);
  assert.match((await spring.springQuery({ op: 'find', root: path.join(root, 'nope') })).error, /There is no folder/);
});

const query = (text, params = [], more = {}) => ({ text, native: true, does: code.doesWhat(text), params: params.map(([key, type]) => ({ key, name: key.slice(1), type })), ...more });
test('a native query keeps quotes and casts, and sends its values beside the SQL', () => {
  const q = query("select a::text, ':no', \"x:y\" from t where b = :b and c in (:c) and d like %:d% and (:e is null or e = :e) and f ?? 'k' -- :z", [[':b', 'Long'], [':c', 'String'], [':d', 'String'], [':e', 'LocalDate']]);
  const r = code.nativeSql(q, { ':b': '5', ':c': ["it's", 'b'], ':d': 'x', ':e': '2026-01-01' });
  assert.equal(r.sql, "select a::text, ':no', \"x:y\" from t where b = CAST({{p1}} AS bigint) and c in ({{p2}}, {{p3}}) and d like {{p4}} and (CAST({{p5}} AS date) is null or e = {{p6}}) and f ? 'k' -- :z");
  assert.deepEqual(Object.values(r.vars), ['5', "it's", 'b', '%x%', '2026-01-01', '2026-01-01']);
  assert.match(code.nativeSql(q, { ':b': null, ':c': [], ':d': 'x', ':e': null }).sql, /b = NULL and c in \(NULL\).*\(NULL is null or e = NULL\)/);
});

test('tells what a query does, also behind WITH and comments', () => {
  for (const [text, does] of [['select 1', 'read'], ['from Order', 'read'], ['-- x\nDELETE from t', 'delete'], ["with a as (select 'update') update t set x = 1", 'update'], ['with a as (select 1) select * from a', 'read'], ['with a as (delete from t returning *) select * from a', 'other'], ['truncate t', 'other'], ['call p()', 'other'], ['merge into t using u on (1=1) when matched then delete', 'other']]) assert.equal(code.doesWhat(text), does, text);
});

test('a changing query shows exactly the rows that it does change, and changes none', async () => {
  const run = (sql, vars = {}) => db.runQuery({ connection: pg.connection, sql, vars });
  const before = await run('select * from job order by id');
  const cases = [
    ["update job set status = :s, note = coalesce(note, '') || '!' where status = :old", { ':s': 'X', ':old': 'N' }, ['status', 'note'], ['1', '2']],
    ['update job as j set amount = amount * 2 from (select 3 as n) k where j.id = k.n returning j.id', {}, ['amount'], ['3']],
    ['with big as (select id from job where id > 1) update job j set note = null where j.id in (select id from big)', {}, ['note'], ['2', '3']],
    ['delete from job where id <> :id', { ':id': '2' }, [], ['1', '3']], ['delete from job', {}, [], ['1', '2', '3']],
  ];
  for (const [text, values, changes, ids] of cases) {
    const q = query(text, Object.keys(values).map((k) => [k, k === ':id' ? 'Long' : 'String'])), r = await spring.toSql({ query: q, values }); assert.deepEqual(r.changes, changes, text);
    const got = await run(r.sql, r.vars); assert.equal(got.ok, true, `${text}: ${got.error}\n${r.sql}`);
    assert.deepEqual(got.rows.map((x) => x[got.columns.indexOf('id')]).sort(), ids, text);
  }
  const first = await spring.toSql({ query: query(cases[0][0], [[':s', 'String'], [':old', 'String']]), values: cases[0][1] }), shown = await run(`${first.sql} order by id`, first.vars);
  assert.deepEqual([shown.columns.slice(0, 4), shown.rows.map((x) => x.slice(0, 4))], [['status now', 'status after', 'note now', 'note after'], [['N', 'X', 'a', 'a!'], ['N', 'X', '', '!']]]);
  assert.deepEqual((await run('select * from job order by id')).rows, before.rows);
  const add = await spring.toSql({ query: query('insert into job (id, status) select id + 10, status from job on conflict do nothing'), values: {} }); assert.deepEqual([(await run(add.sql)).rows.length, add.upsert], [3, true]);
  for (const text of ['insert into t default values', 'truncate job', 'with a as (delete from job returning *) select * from a']) { const r = await spring.springQuery({ op: 'sql', query: query(text), values: {} }); assert.equal(r.ok, false); assert.match(r.error, /never runs it/); }
});

test('JPQL: what Hibernate is asked, and its answers put together', () => {
  const q = { text: 'update #{#entityName} o set o.status = :to, o.n = o.n + 1 where o.name like %:name%', does: 'update', native: false, entity: 'Order', params: [{ key: ':to', type: 'Status' }, { key: ':name', type: 'String' }] }, p = spring.plan(q);
  assert.deepEqual(p.queries, ['select o from #{#entityName} o where o.name like :aw_2', 'select o from #{#entityName} o order by case when o.status = :to then 0 else 1 end', 'select o from #{#entityName} o order by case when o.n = o.n + 1 then 0 else 1 end']);
  assert.deepEqual(p.binds, [{ name: 'to', key: ':to', before: '', after: '' }, { name: 'aw_2', key: ':name', before: '%', after: '%' }]);
  const r = p.finish([{ sql: "select a.id,a.status,a.n from orders a where a.name like ? escape ''", values: [['String', '%x%']] }, { sql: 'select a.id from orders a where (a.gone=false) order by case when a.status=? then 0 else 1 end', values: [['String', 'PAID']] }, { sql: 'select a.id from orders a order by case when a.n=(a.n+?) then 0 else 1 end', values: [['Integer', '1']] }]);
  assert.equal(r.sql, 'select a.status AS "status now", {{p2}} AS "status after", a.n AS "n now", (a.n+CAST({{p3}} AS integer)) AS "n after", a.id, a.status, a.n from orders a where a.name like {{p1}} escape \'\'');
  assert.deepEqual([r.vars, r.changes], [{ p1: '%x%', p2: 'PAID', p3: '1' }, ['status', 'n']]);
  const read = spring.plan({ text: 'select new a.B(o.id, c.name as who, count(o)) from Order o join o.customer c group by o.id, c.name', does: 'read', params: [] }).finish([{ sql: 'select o.id,c.name,count(o.id) from orders o join customers c on c.id=o.cid group by o.id,c.name', values: [] }]);
  assert.deepEqual(read.columns, ['o.id', 'who', 'count(o)']);
  assert.deepEqual(spring.plan({ text: 'from Order o join fetch o.customer', does: 'read', params: [] }).finish([{ sql: 'select o.id,c.id,c.name from orders o join customers c on c.id=o.cid', values: [] }]).columns, ['id', 'customers.id', 'customers.name']);
});

test('a module\'s project, and its settings for Hibernate', () => {
  put('many/pom.xml', '<project><artifactId>all</artifactId><modules><module>lib</module><module>app</module></modules></project>'); put('many/app/pom.xml', '<project><parent><artifactId>all</artifactId></parent><artifactId>app</artifactId></project>');
  const file = put('many/app/src/main/java/A.java', ''), at = path.join(root, 'many');
  assert.deepEqual(java.projectOf(file), { module: path.join(at, 'app'), root: at, tool: 'maven' });
  put('g/settings.gradle', ''); put('g/app/build.gradle.kts', ''); assert.deepEqual(java.projectOf(put('g/app/src/A.java', '')), { module: path.join(root, 'g', 'app'), root: path.join(root, 'g'), tool: 'gradle' });
  put('many/app/src/main/resources/application.yml', 'spring:\n  jpa:\n    database-platform: my.Dialect\n    hibernate.naming.physical-strategy: my.Names\n    properties:\n      hibernate:\n        default_schema: ${AW_NO_SUCH:shop}\n        other: ${AW_NO_SUCH}\n---\nspring:\n  config.activate.on-profile: prod\n  jpa.properties.hibernate.default_schema: prod\n');
  assert.deepEqual(java.hibernateSettings(path.join(at, 'app')), { hib: { 'hibernate.default_schema': 'shop', 'hibernate.dialect': 'my.Dialect' }, physical: 'my.Names', implicit: null });
});

test('letters outside the usual ones in a comment move nothing, and an enum knows the type it is in', () => {
  const [q] = code.readQueries('interface R extends JpaRepository<A, Long> {\n  // \u{1F600}\u{1F600}\u{1F600}\u{1F600}\n  @Query("select a from A a where a.id = :id")\n  A one(@Param("id") Long id);\n}');
  assert.deepEqual([q.line, q.method, q.text, q.params[0].type], [3, 'one', 'select a from A a where a.id = :id', 'Long']);
  assert.deepEqual(code.readEnums('class A { enum B { X } static class C { enum D { Y } } enum E { Z } }\nenum F { V }'), [['B', 'A', 'X'], ['D', 'C', 'Y'], ['E', 'A', 'Z'], ['F', '', 'V']].map(([name, outer, v]) => ({ name, outer, values: [v] })));
});
test('a folder\'s name is never run as a command', { skip: process.platform === 'win32' && 'Windows has no $(…)' }, async () => {
  const name = "it's $(touch ran) `touch ran`", file = put(`${name}/src/main/java/A.java`, ''), at = path.join(root, name); put(`${name}/pom.xml`, '<project/>');
  put(`${name}/mvnw`, '#!/bin/sh\nfor a in "$@"; do case "$a" in -Dmdep.outputFile=*) echo > "${a#*=}";; esac; done\n'); fs.mkdirSync(path.join(at, 'target', 'classes'), { recursive: true });
  assert.deepEqual(await java.classpath(java.projectOf(file)), [path.join(at, 'target', 'classes')]); assert.equal(fs.existsSync(path.join(at, 'ran')), false);
});

const PROJECT = process.env.AW_TEST_SPRING;
test('a real project\'s Hibernate', { skip: !PROJECT && 'set AW_TEST_SPRING' }, async () => {
  const { queries } = await spring.find({ root: PROJECT }), q = queries.find((x) => x.method === 'moveAll'), dir = path.join(root, 'helper');
  const r = await spring.springQuery({ op: 'sql', query: q, values: { ':from': 'PAID', ':to': 'SHIPPED', ':extra': '1.5' }, dir }); assert.equal(r.ok, true, `${r.error} ${r.detail}`);
  assert.deepEqual([r.changes, Object.values(r.vars)], [['status', 'total'], ['PAID', 'SHIPPED', '1.5']]);
  const bad = await spring.springQuery({ op: 'sql', query: q, values: { ':from': 'NOPE', ':to': 'SHIPPED', ':extra': '1.5' }, dir }); assert.deepEqual([bad.kind, bad.param], ['value', ':from']);
  const wrong = await spring.springQuery({ op: 'sql', query: { ...queries.find((x) => x.method === 'findRecent'), text: 'select o from Ordr o', params: [] }, values: {}, dir }); assert.match(wrong.detail, /Ordr/);
});
