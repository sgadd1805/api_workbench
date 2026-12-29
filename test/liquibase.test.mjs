// main/changelog.js and main/liquibase.js: changelogs are read as Liquibase reads them, and compared with its table. The
// expected paths, ids and pending changes were checked against `liquibase status --verbose` (4.33) on a real Postgres.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const cl = require('../main/changelog.js'), lb = require('../main/liquibase.js');
const pg = await startPostgres(); // before there is a window: with one, PGlite takes this for a browser
const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.document ||= { getElementById: () => null, querySelector: () => null, addEventListener: noop };
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, riskyChanges, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { changelogDef } = await import('../renderer/app/database.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { restoreBackup } = await import('../renderer/app/backup.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-liquibase-')), res = path.join(dir, 'app/src/main/resources'), base = path.join(res, 'db/changelog'), main = path.join(base, 'master.xml');
const put = (name, text) => { const f = path.join(base, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const xml = (body, attrs = '') => `<?xml version="1.0"?>\n<databaseChangeLog xmlns="http://www.liquibase.org/xml/ns/dbchangelog"${attrs}>\n${body}\n</databaseChangeLog>\n`;
const set = (id, attrs = '', body = '<sql>select 1</sql>') => `  <changeSet id="${id}" author="p"${attrs}>${body}</changeSet>`;
const stored = (r) => r.changes.map((c) => `${cl.nameUnder(c.names[0], res)}::${c.id}::${c.author}`);
before(() => {
  put('master.xml', xml(`  <!-- ${set('commented')} -->
  <property name="who" value="first"/><property name="who" value="second"/>
  <property name="where" value="for-prod" context="prod"/><property name="where" value="for-any"/>
  <include file="changes/a.xml" relativeToChangelogFile="true"/>
  <include file="classpath:db/changelog/changes/b.yaml"/>
  <include file="changes/c.sql" relativeToChangelogFile="true" context="prod" labels="big"/>
  <includeAll path="db/changelog/all/"/>
  <include file="changes/outer.xml" relativeToChangelogFile="true"/>
  <include file="changes/ignored.xml" relativeToChangelogFile="true" ignore="true"/>
${set('${who}')}${set('${where}')}${set('${unknown}')}
${set('again', ' runAlways="true"')}
${set('oracle', ' dbms="oracle, h2"')}${set('not-pg', ' dbms="!postgresql"')}
${set('own-path', ' logicalFilePath="/x\\y/z.xml"')}
${set('test', ' context="test"')}${set('mixed', ' context="(prod or test) and !legacy"')}${set('needs', ' context="@test"')}
${set('small', ' labels="small,other"')}
${set('tricky', '', '<comment>a &lt; b</comment><sql><![CDATA[select \'</changeSet>\']]></sql>')}`));
  put('changes/a.xml', xml(`${set('1', '', '<createTable tableName="orders"><column name="id" type="int"/></createTable>')}\n${set('2', '', '<addColumn tableName="orders"/><createIndex tableName="orders" indexName="ix"/>')}\n  <include file="../mod/m.xml" relativeToChangelogFile="true"/>`));
  put('mod/m.xml', xml(`  <property name="mine" value="local" global="false"/>\n${set('${mine}')}`));
  put('changes/b.yaml', `databaseChangeLog:
  - changeSet:
      id: 1.10
      author: y
      changes:
        - createTable: { tableName: tb }
  - changeSet: {id: 007, author: y, changes: [{sql: {sql: select 1}}]}
  - changeSet: {id: "007", author: y, changes: [{sql: {sql: select 1}}]}
  - changeSet: {id: 2026-12-01, author: y, changes: [{sql: {sql: select 1}}]}
  - changeSet: {id: 2.0, author: y, changes: [{sql: {sql: select 1}}]}
  - changeSet: {id: 12345678.5, author: y, changes: [{sql: {sql: select 1}}]}
  - changeSet: {id: "\${late}", author: y, changes: [{sql: {sql: select 1}}]}
  - property: {name: late, value: set-later}
  - include: {file: d.json, relativeToChangelogFile: true}
`);
  put('changes/d.json', '{"databaseChangeLog":[{"logicalFilePath":"my/logical.json"},{"changeSet":{"id":5,"author":"j","changes":[]}}]}');
  put('changes/c.sql', `--liquibase formatted sql
--changeset d:1 runOnChange:true
select 1;
--rollback select 2;
-- changeset d:2 context:test
select 1;
--changeset "d two":"with space" labels:"big, other" dbms:postgresql
select 1;
--changeset d:5 logicalFilePath:sql/five.sql
select 1;
--ignoreLines:start
--changeset d:not-one
--ignoreLines:end
`);
  put('all/z.xml', xml(set('z'))); put('all/sub/b.sql', 'select 1;\n'); put('all/readme.md', 'notes'); put('all/data.json', '{"rows":[1]}');
  put('changes/outer.xml', xml(`${set('o')}\n  <include file="inner.xml" relativeToChangelogFile="true"/>`, ' logicalFilePath="lg/outer.xml"')); put('changes/inner.xml', xml(set('i')));
  put('changes/ignored.xml', xml(set('ignored')));
});
after(async () => { await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test('a changelog is read in the order it runs, with ids and paths as Liquibase stores them', () => {
  const r = cl.readChangelog(main);
  assert.deepEqual(r.warnings, []);
  const m = 'db/changelog/master.xml', b = 'db/changelog/changes/b.yaml', c = 'db/changelog/changes/c.sql';
  assert.deepEqual(stored(r), ['db/changelog/changes/a.xml::1::p', 'db/changelog/changes/a.xml::2::p', 'db/changelog/mod/m.xml::local::p',
    `${b}::1.1::y`, `${b}::7::y`, `${b}::007::y`, `${b}::2026-12-01::y`, `${b}::2.0::y`, `${b}::1.23456785E7::y`, `${b}::set-later::y`, 'my/logical.json::5::j',
    `${c}::1::d`, `${c}::2::d`, `${c}::with space::d two`, 'sql/five.sql::5::d', 'db/changelog/all/sub/b.sql::raw::includeAll', 'db/changelog/all/z.xml::z::p',
    'lg/outer.xml::o::p', 'lg/outer.xml::i::p', 'db/changelog/changes/ignored.xml::ignored::p',
    ...['first', 'for-prod', '${unknown}', 'again', 'oracle', 'not-pg'].map((id) => `${m}::${id}::p`), 'x/y/z.xml::own-path::p', ...['test', 'mixed', 'needs', 'small', 'tricky'].map((id) => `${m}::${id}::p`)]);
  assert.ok(stored(cl.readChangelog(main, { contexts: 'test' })).includes(`${m}::for-any::p`), 'a property for another context is passed over');
  assert.deepEqual(r.changes.slice(0, 4).map((x) => x.does), ['Create table orders', 'Add column orders, and 1 more', 'SQL', 'Create table tb']);
  assert.match(r.changes.at(-1).source, /^<changeSet id="tricky"[\s\S]*<\/changeSet>']]><\/sql><\/changeSet>$/);
  assert.equal(r.changes[3].source.split('\n')[0].trim(), 'changeSet:'); assert.match(r.changes[3].source, /tableName: tb/); assert.doesNotMatch(r.changes[3].source, /007/);
  assert.equal(r.changes[11].source, '--changeset d:1 runOnChange:true\nselect 1;\n--rollback select 2;'); assert.equal(r.changes[12].line, 5);
});

test('contexts, labels and dbms decide what is skipped, as in Liquibase', () => {
  const skipped = (o) => lb.compare(cl.readChangelog(main, o), [], o).changes.filter((c) => c.status === 'skipped').map((c) => c.id).sort();
  assert.deepEqual(skipped({}), ['ignored', 'needs', 'not-pg', 'oracle']);
  assert.deepEqual(skipped({ contexts: 'prod' }), ['2', 'ignored', 'needs', 'not-pg', 'oracle', 'test']);
  assert.deepEqual(skipped({ contexts: 'test' }), ['1', '2', '5', 'ignored', 'not-pg', 'oracle', 'with space']);
  assert.deepEqual(skipped({ labels: 'big' }), ['ignored', 'needs', 'not-pg', 'oracle', 'small']);
  assert.ok(cl.matchesExpression('a and (b or not c)', ['a'])); assert.ok(!cl.matchesExpression('a and (b or c)', ['a']));
});

test('Groovy changelogs are read without running them, with ids and paths as Liquibase stores them', () => {
  // Expected values from Liquibase 4.33 with liquibase-groovy-dsl 4.0.2
  put('g/main.groovy', `#!/usr/bin/env groovy
import java.time.LocalDate
// changeSet(id: 'commented', author: 'p') {}
def me = 'paul', unused
def by = 'paul'
final String PRE = "v" + 1
def next = 1
databaseChangeLog {
  property(name: 'who', value: 'first'); property name: 'who', value: 'second'
  preConditions(onFail: 'WARN') { dbms(type: 'postgresql') }
  changeSet(id: '1', author: by) {
    comment 'it\\'s a "test" }'
    createTable(tableName: 'orders', remarks: """multi } line
      "text" """) { column(name: 'id', type: 'int') { constraints(primaryKey: true) } }
    createIndex(tableName: 'orders', indexName: 'ix') { column(name: 'id') }
  }
  changeSet(author: "$by b", id: "\${PRE}-two") { sql("select '\\$x' }") }
  changeSet id: 3, author: 'p', {
    sql """select 1 /* { */"""
  }
  changeSet(id: 1.10, author: 'p') { sql 'select 1' }
  changeSet(id: 007, author: 'p') { sql 'select 1' }
  changeSet(id: 1_000L, author: 'p') { sql 'select 1' }
  changeSet(id: 'later-\${who}', author: who) { sql 'select 1' }
  changeSet(id: "now-$who", author: 'p') { sql 'select 1' }
  changeSet(id: 'plus-' + who + '-' + 5, author: 'p') { sql 'select 1' }
  changeSet(id: /slashy\\d\${who}/, author: $/dollar/x$$y/$) { sql 'select 1' }
  changeSet(
    id: 'multi',
    author:
      'p',
    dbms: 'oracle'
  ) { sql 'select 1' }
  changeSet(id: 'again', author: 'p', context: 'test', runAlways: true) { sql 'select 1' }
  changeSet(id: 'own', author: 'p', logicalFilePath: 'x/y.groovy') { sql 'select 1' }
  changeSet(id: 'fp', author: 'p', filePath: 'z/fp.groovy') { sql 'select 1' }
  include(file: 'grails.groovy', relativeToChangelogFile: true)
  include file: 'db/changelog/g/outer.xml'
  includeAll(path: 'db/changelog/g/all')
  changeSet(id: 'tail', author: 'p') { [1, 2].each { sql "select $it" } }
}
`);
  put('g/grails.groovy', 'databaseChangeLog = {\n\n\tchangeSet(author: "dev (generated)", id: "1467-1") {\n\t\taddColumn(tableName: "a") {\n\t\t\tcolumn(name: "b", type: "int")\n\t\t}\n\t}\n}\n');
  put('g/outer.xml', xml('<include file="logical.groovy" relativeToChangelogFile="true"/>'));
  put('g/logical.groovy', "databaseChangeLog(logicalFilePath: 'lg/outer.groovy') {\n  changeSet(id: 'l', author: 'p') { tagDatabase(tag: 'v1') }\n  include(file: 'inner.groovy', relativeToChangelogFile: true)\n}");
  put('g/inner.groovy', "databaseChangeLog { changeSet(id: 'in', author: 'p') { sql 'select 1' }\n changeSet(id: 'in-own', author: 'p', logicalFilePath: 'x/y.groovy') { sql 'select 1' } }");
  put('g/all/b.groovy', "databaseChangeLog { changeSet(id: 'b', author: 'p') { sql 'select 1' } }"); put('g/all/a.sql', '--liquibase formatted sql\n--changeset p:a\nselect 1;\n'); put('g/all/Helper.groovy', 'class Helper { static int one() { 1 } }');
  const r = cl.readChangelog(path.join(base, 'g/main.groovy')), m = 'db/changelog/g/main.groovy';
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(stored(r), [`${m}::1::paul`, `${m}::v1-two::paul b`, `${m}::3::p`, `${m}::1.10::p`, `${m}::7::p`, `${m}::1000::p`, `${m}::later-first::first`, `${m}::now-first::p`, `${m}::plus-first-5::p`,
    `${m}::slashy\\dfirst::dollar/x$y`, `${m}::multi::p`, `${m}::again::p`, `${m}::own::p`, 'z/fp.groovy::fp::p', 'db/changelog/g/grails.groovy::1467-1::dev (generated)',
    'lg/outer.groovy::l::p', 'lg/outer.groovy::in::p', 'db/changelog/g/inner.groovy::in-own::p', 'db/changelog/g/all/a.sql::a::p', 'db/changelog/g/all/b.groovy::b::p', `${m}::tail::p`]);
  const one = (id) => r.changes.find((c) => c.id === id);
  assert.deepEqual(['1', 'v1-two', '1467-1', 'l', 'tail'].map((id) => one(id).does), ['Create table orders, and 1 more', 'SQL', 'Add column a', 'Tag database', 'Groovy code']);
  assert.equal(one('1467-1').source.split('\n')[1], '\taddColumn(tableName: "a") {'); assert.equal(one('1467-1').line, 3); assert.match(one('3').source, /^changeSet id: 3[\s\S]*\n}$/);
  const compared = lb.compare(r, [{ id: 'own', author: 'p', file: 'x/y.groovy', at: '2026-12-14 09:12:01', type: 'EXECUTED' }], { contexts: 'prod' }), status = (id) => compared.changes.find((c) => c.id === id).status;
  assert.deepEqual([status('multi'), status('again'), status('own'), status('1')], ['skipped', 'skipped', 'ran', 'pending']);
});

test('Groovy code that makes changes as it runs is named by its lines, and nothing is guessed', () => {
  const read = (body, name = 'code/main.groovy') => { put(name, body); const r = cl.readChangelog(path.join(base, name)); return { ids: r.changes.map((c) => c.id), warnings: r.warnings }; };
  const r = read(`def next = 1
databaseChangeLog {
  changeSet(id: "a-$next", author: 'p') { sql 'select 1' }
  for (i in 1..3) { changeSet(id: "loop-$i", author: 'p') { sql 'select 1' } }
  ['a', 'b'].each { n ->
    changeSet(id: "each-$n", author: 'p') { sql 'select 1' }
  }
  println 'reading'
  if (next == 1) { next++ }
  changeSet(id: "b-$next", author: 'p') { sql 'select 1' }
  changeSet(id: "c-\${next.toString()}", author: 'p') { sql 'select 1' }
  def made = ['x'].collect { changeSet(id: it, author: 'p') { sql 'select 1' } }
  changeSet(id: 'd', author: 'p', context: System.getenv('CTX')) { sql 'select 1' }
  property(name: 'x', value: new Date().format('yyyy'))
  changeSet([id: 'e', author: 'p']) { sql 'select 1' }
}`);
  assert.deepEqual(r.ids, ['a-1', 'd']);
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0], /^main\.groovy has Groovy code on lines 4, 5, 9, 10, 11 and 2 more that isn't run here/); assert.match(r.warnings[1], /values on lines 13, 14 /);
  assert.throws(() => read("class A { }"), /main\.groovy: It has no databaseChangeLog/);
  assert.throws(() => read("databaseChangeLog {\n  changeSet(id: 'a, author: 'p') { }\n}"), /isn't closed on line 2|closes nothing on line 2/);
  const from = performance.now();
  assert.throws(() => read(`databaseChangeLog { x "${'${"'.repeat(5000)}`), /nested too deeply/); assert.deepEqual(read(`databaseChangeLog {${'\nfoo()'.repeat(50_000)}\n}`).ids, []);
  assert.ok(performance.now() - from < 3000);
});

test('against the database: ran, not run, runs again, and on record but not in the files', async () => {
  const table = 'aw_test.databasechangelog', o = { id: 'c1', file: main, contexts: 'prod' }, run = (more) => lb.check({ connection: pg.connection, changelog: { ...o, ...more } });
  const none = await run(); assert.equal(none.ok, true, none.error); assert.equal(none.table, null); assert.equal(none.counts.ran, 0);
  await pg.admin(`CREATE TABLE ${table} (id varchar(255), author varchar(255), filename varchar(255), dateexecuted timestamp, orderexecuted int, exectype varchar(10), md5sum varchar(35), tag varchar(255));
    CREATE TABLE ${table}lock (id int, locked boolean, lockgranted timestamp, lockedby varchar(255)); INSERT INTO ${table}lock VALUES (1, true, '2026-12-28 10:00:00', 'ci (10.0.0.9)')`);
  const add = (id, author, file, n) => pg.admin(`INSERT INTO ${table} VALUES ('${id}','${author}','${file}','2026-12-14 09:12:0${n}',${n},'EXECUTED','9:x',NULL)`);
  await add('1', 'p', 'db/changelog/changes/a.xml', 1); await add('Mon Nov 30 19:00:00 EST 2026', 'y', 'classpath:db/changelog/changes/b.yaml', 2);
  await add('again', 'p', 'db/changelog/master.xml', 3); await add('gone', 'p', 'db/changelog/old.xml', 4); await add('2', 'p', 'elsewhere/a.xml', 5);
  await add('i', 'p', 'db/changelog/changes/inner.xml', 6);
  const r = await run(), one = (id, file = '') => r.changes.find((c) => c.id === id && c.file.includes(file));
  assert.equal(r.ok, true, r.error); assert.equal(r.table, table); assert.equal(r.identity.readOnly, true); assert.match(r.lock.by, /^ci /);
  assert.deepEqual([one('1', 'a.xml').status, one('2026-12-01').status, one('again').status, one('gone').status, one('test').status, one('tricky').status], ['ran', 'ran', 'again', 'missing', 'skipped', 'pending']);
  assert.equal(one('1', 'a.xml').at, '2026-12-14 09:12:01'); assert.equal(one('test').why, 'Only for context: test');
  assert.equal(one('i').status, 'ran', 'stored under its own path, before its parent had a logicalFilePath');
  assert.equal(one('2', 'changes/a.xml').status, 'pending'); assert.equal(one('2', 'changes/a.xml').elsewhere, 'elsewhere/a.xml');
  assert.equal(Object.values(r.counts).reduce((a, b) => a + b), r.changes.length); assert.equal(r.changes[0].status, 'pending');
  assert.match(lb.source({ id: 'c1', index: one('tricky').index }), /id="tricky"/); assert.equal(lb.source({ id: 'other', index: 0 }), null);
  const other = await run({ table: 'nowhere.databasechangelog' }); assert.deepEqual([other.table, other.others], [null, ['aw_test']]);
  assert.match((await run({ table: 'job' })).error, /isn't a table of Liquibase's/);
  assert.equal((await pg.admin(`SELECT count(*)::int n FROM ${table}`)).rows[0].n, 6, 'nothing was written');
});

test('stored paths may start at any folder above the changelog', () => {
  const read = cl.readChangelog(main);
  for (const from of ['db/changelog', 'app/src/main/resources/db/changelog', 'changelog', '']) {
    const r = lb.compare(read, [{ id: '1', author: 'p', file: path.posix.join(from, 'changes/a.xml'), at: '2026-12-14 09:12:01', type: 'EXECUTED' }]);
    assert.deepEqual([r.counts.ran, r.counts.missing], [1, 0], from);
  }
});

test('files that are missing, broken or include themselves are named; a broken main file is an error', async () => {
  put('bad/master.xml', xml(`${set('ok')}
  <include file="nope.xml" relativeToChangelogFile="true"/><include file="maybe.xml" relativeToChangelogFile="true" errorIfMissing="false"/>
  <include file="broken.xml" relativeToChangelogFile="true"/><include file="master.xml" relativeToChangelogFile="true"/><include file="x.groovy" relativeToChangelogFile="true"/>`));
  put('bad/broken.xml', '<databaseChangeLog>\n<changeSet id="1" author="x">\n</databaseChangeLog>'); put('bad/x.groovy', ''); put('bad/list.yaml', 'databaseChangeLog: {a: b}'); put('bad/evil.xml', '<!DOCTYPE x [<!ENTITY f SYSTEM "file:///etc/passwd">]>\n<databaseChangeLog><changeSet id="&f;" author="x"/></databaseChangeLog>');
  const r = cl.readChangelog(path.join(base, 'bad/master.xml'));
  assert.deepEqual(r.changes.map((c) => c.id), ['ok']);
  assert.deepEqual(r.warnings.map((w) => /^(\S+)/.exec(w)[1]), ['nope.xml,', 'broken.xml', 'master.xml', 'x.groovy']); assert.match(r.warnings[1], /line 3/);
  assert.throws(() => cl.readChangelog(path.join(base, 'bad/list.yaml')), /isn't a list/);
  assert.equal(cl.readChangelog(path.join(base, 'bad/evil.xml')).changes[0].id, '&f;', 'entities aren\'t read from files');
  assert.match((await lb.check({ connection: pg.connection, changelog: { file: path.join(base, 'no.xml') } })).error, /There is no file/);
  assert.match((await lb.check({ connection: pg.connection, changelog: { file: ' ' } })).error, /Choose the changelog file/);
});

test('api-client.json both ways, the review of changes, a restored backup, and the page', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB);
  const cfg = { version: 1, project: { name: 'Jobs' }, databases: [{ name: 'testdb', host: 'h', database: 'jobs', schema: 'app', user: 'u' }], changelogs: [{ name: 'Jobs <changelog>', database: 'testdb', file: 'db/master.yaml', contexts: ['prod', 'eu'] }] };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  const { project: p, warnings } = applyConfig(structuredClone(cfg), { codeFolder: '/work' }), c = p.changelogs[0];
  assert.deepEqual(warnings, []); assert.deepEqual(changelogDef(p, c.id), { id: c.id, file: '/work/db/master.yaml', contexts: 'prod, eu', labels: '', table: '' });
  const out = exportConfig(p).config; assert.deepEqual(out.changelogs, [{ ...cfg.changelogs[0], contexts: 'prod, eu' }]); assert.deepEqual(validateSchema(schema, out, { root: schema }), []);
  assert.deepEqual(riskyChanges(cfg, { project: p, codeFolder: '/work' }), []);
  assert.deepEqual(riskyChanges({ changelogs: [{ name: c.name, file: '/etc/x.xml' }] }, { project: p, codeFolder: '/work' }).map((x) => x.field), ['file']);
  c.file = 'rel.xml'; assert.equal(changelogDef(p, c.id).file, '/work/rel.xml'); c.file = '~/x.xml'; assert.equal(changelogDef(p, c.id).file, '~/x.xml');
  restoreBackup({ data: structuredClone({ projects: [p] }) }, { projects: [p.id], sameName: 'keep' });
  const q = DB.projects.find((x) => x.id !== p.id); assert.equal(q.changelogs[0].databaseId, q.databases[0].id); assert.notEqual(q.changelogs[0].id, c.id);

  S.projectId = p.id; Object.assign(S.database, { kind: 'changelog', id: c.id, runId: null, result: null });
  assert.match(databasePageHtml(), /data-action="lb-check" >/); assert.match(databasePageHtml(), /Jobs &lt;changelog&gt;/);
  const change = (status, id, more) => ({ index: 0, status, id, author: 'a', file: 'f.xml', disk: '/f.xml', line: 1, does: 'SQL', ...more });
  S.database.result = { for: c.id, ok: true, at: 1, table: null, others: ['public'], lock: { by: 'ci', at: '2026-12-28 10:00:00' }, warnings: ['<w>'], identity: { database: 'jobs', schema: 'app', user: 'u', version: '16', local: true },
    counts: { pending: 1, again: 0, skipped: 0, ran: 1, missing: 0 }, changes: [change('pending', '<b>1', { elsewhere: 'old/f.xml' }), change('ran', 'two', { at: '2026-12-14 09:12:01.5', type: 'EXECUTED' })] };
  Object.assign(S.database, { change: 0, source: '<changeSet>' });
  let html = databasePageHtml();
  for (const x of [/Not run <b>1</, /All <b>2</, /&lt;b&gt;1/, /&lt;changeSet&gt;/, /&lt;w&gt;/, /There is one in public/, /lock on this database is held by ci/, /under old\/f\.xml/, /Dec 14, 2026/]) assert.match(html, x);
  assert.doesNotMatch(html, /Skipped <b>|<w>|<b>1<\/td>/);
  S.database.status = 'ran'; html = databasePageHtml(); assert.match(html, />two</); assert.doesNotMatch(html, /<td>&lt;b&gt;1/);
});

test('a changelog whose properties grow without end, or with a very long expression, is refused or read quickly', () => {
  const at = path.join(dir, 'grow.xml'), props = Array.from({ length: 9 }, (_, i) => `<property name="p${i + 1}" value="${`\${p${i}}`.repeat(10)}"/>`).join('');
  fs.writeFileSync(at, `<databaseChangeLog><property name="p0" value="aaaaaaaaaa"/>${props}<changeSet id="\${p9}" author="a"/></databaseChangeLog>`);
  assert.throws(() => cl.readChangelog(at), /too much text/);
  const from = performance.now();
  assert.equal(cl.matchesExpression(`a${' '.repeat(100_000)}b`, ['a']), false);
  assert.ok(performance.now() - from < 1000);
});
