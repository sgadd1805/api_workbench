// Asking a database in plain words: what is read of it (main/db.js readSchema, checkQuery), what Claude is told (renderer/app/askdb.js), and the
// page (actions/askdb.js, views/askdb.js). Queries go to a real Postgres engine.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const db = createRequire(import.meta.url)('../main/db.js');
const pg = await startPostgres(); // before there is a window: PGlite would take this for a browser
const { connection } = pg;
await pg.admin(`CREATE TYPE aw_test.pay AS ENUM ('PAID', 'FAILED'); CREATE TABLE aw_test.customers (id int PRIMARY KEY, name text NOT NULL, note text);
  CREATE TABLE aw_test.payments (id int PRIMARY KEY, customer_id int NOT NULL REFERENCES aw_test.customers (id), status aw_test.pay, "Weird Name" text);
  INSERT INTO aw_test.customers VALUES (1, 'Riverside Books', 'ROWDATA'); INSERT INTO aw_test.payments VALUES (1, 1, 'FAILED'), (2, 1, 'FAILED'); CREATE VIEW aw_test.failed AS SELECT id FROM aw_test.payments WHERE status = 'FAILED';`);
const calls = []; let answers = [];
const api = {
  dbSchema: async (o) => { calls.push(['schema', o]); return db.readSchema(o); }, dbCheck: async (o) => { calls.push(['check', o]); return db.checkQuery(o); },
  dbRun: async (o) => { calls.push(['run', o]); return db.runQuery(o); }, dbCancel: async (id) => { calls.push(['cancel', id]); return db.cancel(id); }, dbTest: db.testConnection,
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'job' ? answers.shift()(args) : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject, general } = await import('../renderer/app/store.js');
const { schemaText, askOf } = await import('../renderer/app/askdb.js');
const { askDbActions, onAskDbInput, onAskDbKey } = await import('../renderer/app/actions/askdb.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { newDatabase } = await import('../renderer/app/database.js');
after(() => pg.stop());

const act = (n) => askDbActions[n]({}), jobs = () => calls.filter(([op]) => op === 'job').map(([, a]) => a.text), say = (x) => () => ({ ok: true, answer: { title: 'Failed payments', note: '', ...x } });
const GOOD = 'SELECT c.name, count(*) AS failed\nFROM payments p JOIN customers c ON c.id = p.customer_id\nWHERE p.status = \'FAILED\' GROUP BY c.name';
let d;
beforeEach(() => {
  Object.assign(DB, normalizeDB({ projects: [] })); Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); const p = addProject('P'); S.projectId = p.id; S.page = 'database';
  d = newDatabase({ ...connection, id: `d${Math.random()}` }); p.databases.push(d); Object.assign(S.database, { kind: 'database', id: d.id, result: null, runId: null, settings: false }); calls.length = 0; answers = [];
});
const ask = (q) => { onAskDbInput({ id: 'ask-text', value: q }); return act('ask-send'); };

test('reads names, types and keys, and no rows', async () => {
  const r = await db.readSchema({ connection }); assert.equal(r.ok, true, r.error); const t = Object.fromEntries(r.tables.map((x) => [x.name, x]));
  assert.deepEqual(t.payments.columns.slice(0, 2), [['id', 'integer', true], ['customer_id', 'integer', true]]); assert.match(t.payments.columns[2][1], /pay$/);
  assert.ok(t.payments.keys.some((k) => /^FOREIGN KEY \(customer_id\) REFERENCES (aw_test\.)?customers\(id\)$/.test(k))); assert.equal(t.failed.kind, 'view'); assert.deepEqual(r.enums[0][1], ['PAID', 'FAILED']);
  assert.doesNotMatch(JSON.stringify(r), /ROWDATA|Riverside/);
  const text = schemaText({ ...r }, 'aw_test', 'x'); assert.match(text, /^customers \(id integer not null, name text not null, note text\)\n {2}PRIMARY KEY \(id\)$/m); assert.match(text, /failed \[view\]/); assert.match(text, /pay is one of: 'PAID', 'FAILED'/);
});
test('asking Postgres whether a query can run does not run it, and refuses what could change something', async () => {
  assert.deepEqual(await db.checkQuery({ connection, sql: GOOD }), { ok: true }); const t = Date.now(); assert.equal((await db.checkQuery({ connection, sql: 'SELECT pg_sleep(3)' })).ok, true); assert.ok(Date.now() - t < 2000);
  for (const [sql, why] of [['SELECT nope FROM payments', /nope/], ['DELETE FROM payments', /Only queries/], ['SELECT 1; DELETE FROM payments', /multiple commands|cannot insert/i], ['WITH x AS (DELETE FROM payments RETURNING id) SELECT * FROM x', /read-only|DELETE/i]]) {
    const r = await db.checkQuery({ connection, sql }), run = r.ok ? await db.runQuery({ connection, sql, vars: {} }) : r; assert.equal(run.ok, false, sql); assert.match(run.error, why);
  }
  assert.equal((await db.runQuery({ connection, sql: 'SELECT count(*) FROM payments', vars: {} })).rows[0][0], '2'); assert.equal((await db.checkQuery({ connection: { ...connection, database: 'other' }, sql: 'SELECT 1' })).wrong, false);
});
test('of a big database the tables that the question is about come whole, with what they refer to', () => {
  const T = (name, keys = []) => ({ schema: 's', name, kind: 'table', keys, columns: Array.from({ length: 20 }, (_, i) => [`column_${i}`, 'text', false]) });
  const tables = [...Array.from({ length: 900 }, (_, i) => T(`misc_${i}`)), T('failed_payments', ['FOREIGN KEY (c) REFERENCES zz_people(id)']), T('zz_people')], text = schemaText({ tables, enums: [], more: false }, 's', 'Which payments failed?', 5000);
  assert.match(text, /^failed_payments \(/m); assert.match(text, /^zz_people \(/m); assert.match(text, /Also there, without their columns: misc_/); assert.ok(text.length < 32000);
});
test('a question becomes a query, which only runs when asked; its rows stay here', async () => {
  answers = [say({ sql: `${GOOD};`, note: 'Counts <b>FAILED</b> only.' })]; await ask('Who had failed payments?');
  assert.match(jobs()[0], /payments \(id integer/); assert.doesNotMatch(jobs()[0], /ROWDATA|Riverside/); assert.ok(!calls.some(([op]) => op === 'run'));
  let h = databasePageHtml(); assert.match(h, /Who had failed payments\?/); assert.match(h, /&lt;b&gt;/); assert.match(h, /data-action="ask-run"/); assert.match(h, /id="db-settings" >/);
  await act('ask-run'); h = databasePageHtml(); assert.match(h, /Riverside Books/); assert.match(h, /1 row in \d+ ms\. Claude isn't sent these/);
  answers = [say({ sql: 'SELECT 1' })]; await ask('Only this month'); assert.match(jobs()[1], /The question before this one: Who had failed payments\?/); assert.doesNotMatch(jobs()[1], /Riverside/); assert.equal(calls.filter(([op]) => op === 'schema').length, 1);
});
test('a query that Postgres refuses goes back once, with its message', async () => {
  answers = [say({ sql: 'SELECT nope FROM payments' }), say({ sql: GOOD })]; await ask('x?'); assert.equal(jobs().length, 2); assert.match(jobs()[1], /can't run it[\s\S]*SELECT nope[\s\S]*"nope" does not exist/); assert.equal(askOf(d.id).sql, GOOD); assert.equal(askOf(d.id).wrong, '');
  answers = [say({ sql: 'DROP TABLE payments' }), say({ sql: 'DROP TABLE payments' })]; await ask('y?'); assert.equal(answers.length, 0); assert.match(databasePageHtml(), /This can't run: Only queries can run here/); await act('ask-run'); assert.match(databasePageHtml(), /Only queries can run here/);
});
test('no query, a failure, stopping, and a missing connection', async () => {
  answers = [say({ sql: '', note: 'No table holds the weather.' })]; await ask('Weather?'); assert.match(databasePageHtml(), /No table holds the weather/); assert.doesNotMatch(databasePageHtml(), /ask-run/);
  answers = [() => ({ ok: false, error: 'No route', kind: 'unreachable', unsent: true })]; await ask('Again?'); assert.match(databasePageHtml(), /No route\. Check that your VPN[\s\S]*Nothing was sent/); assert.equal(askOf(d.id).draft, 'Again?');
  let done; answers = [() => new Promise((r) => { done = r; })]; const p = ask('Slow?'); while (!done) await new Promise((r) => { setTimeout(r, 5); }); assert.match(databasePageHtml(), /Claude is writing a query/); await act('ask-stop'); done(say({ sql: GOOD })()); await p; assert.equal(askOf(d.id).question, 'Weather?'); assert.equal(askOf(d.id).draft, 'Slow?');
  d.host = ''; calls.length = 0; await ask('z'); assert.equal(calls.length, 0); assert.match(databasePageHtml(), /id="db-settings" open/);
});
test('edit, save, what is sent, Enter, no project, chat off', async () => {
  answers = [say({ sql: GOOD })]; assert.equal(onAskDbKey({ key: 'Enter', target: { id: 'ask-text', value: 'Q?' } }), true); while (askOf(d.id).state !== 'done') await new Promise((r) => { setTimeout(r, 5); });
  await act('ask-edit'); onAskDbInput({ id: 'ask-sql', value: 'SELECT 7 AS seven' }); await act('ask-run'); assert.match(databasePageHtml(), /seven/); await act('ask-sent'); assert.match(databasePageHtml(), /What Claude is sent[\s\S]*customers \(id integer/); await act('ask-sent');
  await act('ask-save'); const q = DB.projects[0].queries[0]; assert.deepEqual([q.name, q.sql, q.databaseId], ['Failed payments', 'SELECT 7 AS seven', d.id]); assert.equal(S.database.kind, 'query');
  S.projectId = null; general().databases.push(d); Object.assign(S.database, { kind: 'database', id: d.id }); assert.match(databasePageHtml(), /id="ask-text"/); DB.settings.chat.on = false; assert.doesNotMatch(databasePageHtml(), /ask-text|db-settings/);
});
