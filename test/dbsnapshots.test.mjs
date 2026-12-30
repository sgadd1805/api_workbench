// main/dbsnapshots.js: comparing never passes without having compared; taking, storing and opening snapshots.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const snaps = createRequire(import.meta.url)('../main/dbsnapshots.js');
const res = (columns, ...rows) => ({ columns, rows });
const cmp = (a, b, q = {}) => snaps.compareQuery({ keys: ['id'], ...q }, a, b);
const C = ['id', 'status', 'at'];

test('finds added, removed and changed rows, down to one column', () => {
  const r = cmp(res(C, ['1', 'N', 'x'], ['2', 'N', 'x'], ['3', 'N', 'x']), res(C, ['1', 'N', 'x'], ['2', 'P', 'x'], ['4', 'N', 'x']));
  assert.equal(r.status, 'different');
  assert.deepEqual(r.counts, { before: 3, after: 3, added: 1, removed: 1, changed: 1, same: 1 });
  assert.deepEqual(r.changed, [{ key: ['2'], cells: [{ column: 'status', before: 'N', after: 'P' }] }]);
  assert.deepEqual([r.added, r.removed], [[['4', 'N', 'x']], [['3', 'N', 'x']]]);
});

test('same rows in another row or column order are the same', () => {
  assert.equal(cmp(res(C, ['1', 'N', 'x'], ['2', 'P', null]), res(['at', 'id', 'status'], [null, '2', 'P'], ['x', '1', 'N'])).status, 'same');
});

test('NULL, empty text and a microsecond are differences; ignored columns are not, and are named', () => {
  assert.equal(cmp(res(C, ['1', null, 'x']), res(C, ['1', '', 'x'])).status, 'different');
  const a = res(C, ['1', 'N', '10:00:00.000001']), b = res(C, ['1', 'N', '10:00:00.000002']);
  assert.equal(cmp(a, b).status, 'different');
  const r = cmp(a, b, { ignore: ['AT'] });
  assert.equal(r.status, 'same'); assert.deepEqual(r.ignored, ['AT']);
});

test('no rows on both sides is "nothing"; on one side it is a difference', () => {
  assert.equal(cmp(res(C), res(C)).status, 'nothing');
  assert.equal(cmp(res(C), res(C, ['1', 'N', 'x'])).status, 'different');
});

test('what can\'t be compared is an error, never "same"', () => {
  const ok = res(C, ['1', 'N', 'x']);
  const bad = (a, b, re, q) => { const r = cmp(a, b, q); assert.equal(r.status, 'error', String(re)); assert.match(r.error, re); };
  bad({ ...ok, truncated: true }, ok, /cut off/);
  bad(res(C, ['1', 'N', 'x'], ['1', 'P', 'x']), ok, /More than one row has the key id = 1/);
  bad(ok, res(C, ['1', 'N', 'x'], ['1', 'N', 'x']), /More than one row/);
  bad(res(C, [null, 'N', 'x']), ok, /has no key/);
  bad(ok, res(['id', 'status'], ['1', 'N']), /only in the first snapshot: at/);
  bad(ok, res([...C, 'new'], ['1', 'N', 'x', 'y']), /only in the second: new/);
  bad(ok, ok, /no key column "nope"/, { keys: ['nope'] });
  bad(ok, ok, /at least one key/, { keys: [] });
  bad(ok, ok, /no ignored column "typo"/, { ignore: ['typo'] });
  bad(ok, ok, /both a key and ignored/, { ignore: ['id'] });
  bad(res(['id', 'a', 'a'], ['1', 'x', 'y']), res(['id', 'a', 'a'], ['1', 'x', 'z']), /more than one column "a"/);
  bad(undefined, ok, /isn't in the first/);
});

test('keys of several columns can\'t run into each other', () => {
  const c = ['a', 'b'];
  assert.equal(cmp(res(c, ['1', '2,3'], ['1,2', '3']), res(c, ['1', '2,3'], ['1,2', '3']), { keys: c }).status, 'same');
});

test('many differences are all counted, but only the first ones sent', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => [String(i), 'N', 'x']);
  const r = cmp(res(C), res(C, ...rows));
  assert.deepEqual([r.counts.added, r.added.length], [1000, snaps.SHOWN]);
});

// ---- with a database
let pg; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-'));
const plain = { ready: async () => {}, active: () => false };
const sealed = { ready: async () => {}, active: () => true, encrypt: async (s) => Buffer.from(s).toString('base64'), decrypt: async (s) => Buffer.from(s, 'base64').toString() };
before(async () => { pg = await startPostgres(); snaps.setStore({ dir, vault: plain }); });
after(() => pg?.stop());
const Q = { id: 'q1', name: 'Jobs', sql: 'select * from job', keys: ['id'], ignore: [] };
const set = (...queries) => ({ id: 'set1', name: 'Jobs', queries });
const take = (s, extra) => snaps.take({ connection: pg.connection, set: s, ...extra });

test('before and after a change: saved, listed, opened and compared', async () => {
  const s = set(Q, { ...Q, id: 'q2', name: 'Flags', sql: 'select * from flag where env = {{env}}', keys: ['name'] });
  const a = await snaps.save(await take(s, { vars: { env: 'A' }, label: ' Before ' }));
  await pg.admin("update aw_test.job set status = 'P' where id = 1");
  const b = await snaps.save(await take(s, { vars: { env: 'A' }, label: 'After' }));
  await pg.admin("update aw_test.job set status = 'N' where id = 1");
  assert.deepEqual(snaps.list('set1').map((x) => x.label), ['Before', 'After']);
  assert.deepEqual(a.counts, [{ name: 'Jobs', rows: 3 }, { name: 'Flags', rows: 2 }]);
  const r = snaps.compare(s, await snaps.open('set1', a.id), await snaps.open('set1', b.id));
  assert.deepEqual([r.status, r.warnings, r.queries.map((q) => q.status)], ['different', [], ['different', 'same']]);
  assert.deepEqual(r.queries[0].changed, [{ key: ['1'], cells: [{ column: 'status', before: 'N', after: 'P' }] }]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'set1', `${a.id}.json`)).mode & 0o777, 0o600);
  snaps.remove('set1', a.id); snaps.remove('set1', b.id);
  assert.deepEqual(snaps.list('set1'), []);
});

test('nothing is saved when a query can\'t be compared later; every problem is named', async () => {
  await assert.rejects(take(set(Q, { ...Q, id: 'q2', name: 'Bad', sql: 'select nope' }, { ...Q, id: 'q3', name: 'Dup', keys: ['status'] })), /Not saved.*Bad: .*nope.*Dup: More than one row/);
  await assert.rejects(take(set()), /at least one query/);
  await assert.rejects(take(set({ ...Q, error: 'Choose a query' })), /Choose a query/);
});

test('a changed query, other variables or another database are pointed out', async () => {
  const s = set({ ...Q, sql: 'select * from job where id < {{n}}' });
  const a = await take(s, { vars: { n: '9' } }), b = await take(s, { vars: { n: '8' } });
  assert.match(snaps.compare(s, a, b).warnings.join(), /variables}} had other values/);
  const c = await take(set({ ...Q, sql: 'select * from job where id < 9' }));
  assert.match(snaps.compare(s, a, c).warnings.join(), /SQL changed/);
  assert.match(snaps.compare(s, a, { ...a, identity: { ...a.identity, database: 'other' } }).warnings.join(), /Different databases/);
  assert.equal(snaps.compare(set(), a, b).status, 'error');
});

const PAIR = { ...Q, id: 'old', name: 'Old', sql: 'select id, status from job', other: { id: 'new', name: 'New', sql: "select id, case id when 2 then 'P' else status end as status from job where id < 3 union all select 9, 'N'" } };

test('paired queries: compared with each other in one snapshot or two, or each with itself', async () => {
  const s = set(PAIR, Q), a = await take(s);
  assert.deepEqual(a.queries.map((q) => q.id), ['old', 'new', 'q1']);
  const one = snaps.compare(s, a, a, { pairs: true });
  assert.deepEqual(one.queries.map((q) => [q.name, q.sides, q.status]), [['Old → New', ['Old', 'New'], 'different']], 'a query alone isn\'t compared with the same rows');
  assert.deepEqual([one.queries[0].changed, one.queries[0].added, one.queries[0].removed], [[{ key: ['2'], cells: [{ column: 'status', before: 'N', after: 'P' }] }], [['9', 'N']], [['3', 'P']]]);
  await pg.admin("update aw_test.job set status = 'X' where id = 1");
  const b = await take(s);
  await pg.admin("update aw_test.job set status = 'N' where id = 1");
  assert.deepEqual(snaps.compare(s, a, b).queries.map((q) => [q.name, q.counts.changed]), [['Old', 1], ['New', 1], ['Jobs', 1]]);
  const cells = (o) => snaps.compare(s, a, b, { pairs: true, ...o }).queries[0].changed.find((x) => x.key[0] === '1').cells[0];
  assert.deepEqual([cells(), cells({ swap: true })], [{ column: 'status', before: 'N', after: 'X' }, { column: 'status', before: 'X', after: 'N' }]);
  const before = { ...a, queries: a.queries.filter((q) => q.id !== 'new') };
  const r = snaps.compare(s, a, before, { pairs: true });
  assert.equal(r.status, 'error'); assert.match(r.queries[0].error, /"New" isn't in the snapshot/);
  assert.equal(snaps.compare(set(Q), a, a, { pairs: true }).status, 'error', 'nothing was compared');
});

test('a pair with other columns or keys isn\'t saved, and says which query', async () => {
  const other = (sql) => take(set({ ...PAIR, other: { ...PAIR.other, sql } }));
  await assert.rejects(other('select id, status as state from job'), /New: The columns differ, only in "Old": status; only in "New": state\. .*AS/);
  await assert.rejects(other("select 1 as id, status from job"), /New: More than one row has the key/);
  await assert.rejects(take(set(Q, { ...Q, keys: ['status'] })), /More than one row/, 'the same query again is still checked with its other keys');
});

test('rows are encrypted on disk when the app encrypts its secrets', async () => {
  snaps.setStore({ dir, vault: sealed });
  const a = await snaps.save(await take(set(Q)));
  assert.ok(!fs.readFileSync(path.join(dir, 'set1', `${a.id}.json`), 'utf8').includes('16:30:43'));
  snaps.setStore({ dir, vault: { ...sealed, active: () => false } });
  assert.equal((await snaps.open('set1', a.id)).queries[0].rows.length, 3, 'still opens after encryption is turned off');
  snaps.setStore({ dir, vault: { ...sealed, decrypt: async () => { throw new Error('x'); } } });
  await assert.rejects(snaps.open('set1', a.id), /another computer/);
  snaps.setStore({ dir, vault: plain });
});

test('ids can\'t lead outside the folder', async () => {
  for (const id of ['../x', 'a/b', '..', '']) { assert.throws(() => snaps.remove('set1', id), /Bad snapshot id/); assert.throws(() => snaps.remove(id, 'a'), /Bad snapshot id/); }
});

test('two tables at one moment, or two queries: the same, or what differs', async () => {
  await pg.admin(`DROP TABLE IF EXISTS aw_test.new_job; CREATE TABLE aw_test.new_job AS SELECT * FROM aw_test.job; ALTER TABLE aw_test.new_job ADD COLUMN by text;`);
  const go = (f = {}) => snaps.compareTables({ connection: pg.connection, left: { name: 'job' }, right: { name: 'aw_test.new_job' }, keys: ['id'], ignore: ['by'], ...f });
  let r = await go(); assert.deepEqual([r.same, r.message, r.table.columns, r.table.more], [true, '3 rows, all the same', null, false]);
  await assert.rejects(go({ ignore: [] }), /columns differ, only in aw_test\.new_job: by\. Leave out/); await assert.rejects(go({ ignore: ['by', 'nope'] }), /Neither has a column "nope"/);
  await assert.rejects(go({ keys: [] }), /matched by/); await assert.rejects(go({ keys: ['BY'] }), /both matched by and left out/);
  await pg.admin(`UPDATE aw_test.new_job SET status='X', note=NULL WHERE id=2; DELETE FROM aw_test.new_job WHERE id=3; INSERT INTO aw_test.new_job(id) VALUES (4)`);
  r = await go({ rows: '4' });
  assert.deepEqual([r.same, r.message], [false, 'job has 3 rows, not 4; aw_test.new_job has 3 rows, not 4; 1 row differs; 1 missing from aw_test.new_job; 1 missing from job; 1 the same']);
  assert.deepEqual([r.table.columns, r.table.rows], [['id', 'column', 'job', 'aw_test.new_job'], [['2', 'status', 'N', 'X'], ['2', 'note', '', null], ['3', '(whole row)', 'there', 'missing'], ['4', '(whole row)', 'missing', 'there']]]);
  // A list in one variable, bound value by value
  r = await go({ where: 'id in ({{ids}})', vars: { ids: '1, 3' } }); assert.equal(r.message, '1 missing from aw_test.new_job; 1 the same');
  r = await go({ where: 'id IN ( {{ids}} ) or false', vars: { ids: '1' }, rows: 1 }); assert.equal(r.same, true);
  await assert.rejects(go({ where: 'status in ({{ids}})', vars: { ids: ' , ' } }), /is empty/); await assert.rejects(go({ where: 'id in ({{ids}})' }), /{{ids}} has no value/);
  r = await go({ where: 'id > 10' }); assert.deepEqual([r.same, r.message], [false, 'Neither has any rows, so nothing was compared']);
  assert.equal((await go({ where: 'id > 10', rows: '0' })).same, true);
  assert.equal((await go({ where: 'id = 1', rows: '2' })).same, false, 'the same rows, but not as many as expected');
  await assert.rejects(go({ where: "status in ({{s}})", vars: { s: "x'); drop table job; --" }, left: { name: 'job j; delete from job' } }), /isn't the name of a table/);
  r = await go({ where: 'status in ({{s}})', vars: { s: "x'); drop table job; --" } }); assert.equal(r.same, false);
  await assert.rejects(go({ left: { name: 'no_such' } }), /^Error: no_such: /);
  const sql = (name, text) => ({ name, sql: text });
  r = await go({ left: sql('Old', 'select id, status from job where id < 3'), right: sql('New', 'select id, status from new_job where id < 3'), ignore: [] });
  assert.deepEqual([r.message, r.table.rows], ['1 row differs; 1 the same', [['2', 'status', 'N', 'X']]]);
  await assert.rejects(go({ left: sql('Old', 'delete from job'), ignore: [] }), /Only queries/);
});
