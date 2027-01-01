// Queries in Java code on the Database page: their values, the SQL and rows as they are shown, and the page's own steps
// (renderer/app/codequery.js, actions/codequery.js, views/codequery.js). test/springquery.test.mjs has what main does.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const calls = []; let answer = {};
const api = {
  springQuery: async (op, args) => { calls.push([op, args]); return typeof answer[op] === 'function' ? answer[op](args) : answer[op]; },
  dbRunAll: async (o) => { calls.push(['run', o]); return { ok: true, identity: {}, results: [{ ok: true, columns: ['a', 'b', 'id', 'status'], rows: [['NEW', 'PAID', '7', 'NEW']] }] }; },
  dbExplain: async (o) => { calls.push(['explain', o]); return { ok: false, error: 'no plan' }; }, pickFolder: async () => '/code/shop', dbCancel: async (id) => { calls.push(['dbCancel', id]); },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject, currentPlace } = await import('../renderer/app/store.js');
const { codeState, connectionId, valuesOf, arranged, inlined, pretty } = await import('../renderer/app/codequery.js');
const { codeQueryActions, openCodeQuery, onCodeQueryInput, onCodeQueryChange } = await import('../renderer/app/actions/codequery.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { newDatabase } = await import('../renderer/app/database.js');
const { buildBackup, restoreBackup } = await import('../renderer/app/backup.js');

const param = (key, type, more = {}) => ({ key, name: key.slice(1), type, many: false, primitive: false, expr: false, ...more });
const query = (more = {}) => ({ id: '/code/shop/R.java:R.move', key: 'R.move', repo: 'R', method: 'move', file: '/code/shop/R.java', line: 9, top: 8, entity: 'Order', native: false, does: 'update', paged: false, problem: '',
  text: 'update Order o set o.status = :to where o.id in (:ids)', params: [param(':to', 'Status', { options: ['NEW', 'PAID'] }), param(':ids', 'Long', { many: true })], ...more });
const MADE = { ok: true, sql: 'select 1 from shop.orders where id = {{p1}}', vars: { p1: '7' }, changes: ['status'], columns: ['status now', 'status after', 'id', 'status'], does: 'update', hibernate: '6.5.3.Final', stale: false };
const html = () => databasePageHtml(), item = () => [...codeState().items.values()].at(-1);
beforeEach(() => {
  Object.assign(DB, normalizeDB({ projects: [] })); const p = addProject('Shop'); S.projectId = p.id; S.page = 'database'; S.database.runId = null;
  p.databases.push(newDatabase({ id: 'd1', name: 'Local', schema: 'shop' })); calls.length = 0;
  answer = { at: { ok: true, query: query() }, again: (a) => ({ ok: true, query: a.query }), sql: MADE, find: { ok: true, root: '/code/shop', queries: [query()], more: false } };
});

test('values: lists, null, and what is still empty', () => {
  const q = { params: [param(':ids', 'Long', { many: true }), param(':since', 'LocalDate'), param(':name', 'String'), param(':n', 'int', { primitive: true })] };
  const of = (ids, since, name, n) => valuesOf({ query: q, values: { ':ids': ids, ':since': since, ':name': name, ':n': n } }), v = (text, none = false) => ({ text, none });
  assert.deepEqual(of(v(' 1, 2 ,'), v('', true), v(''), v('3', true)), { values: { ':ids': ['1', '2'], ':since': null, ':name': '', ':n': '3' } });
  assert.deepEqual(of(v(''), v(''), v('x'), v('')), { missing: ['ids', 'since', 'n'] });
});

test('SQL to read: values written in with their quotes kept apart, and one long line broken at its parts only', () => {
  assert.equal(inlined('a = {{p1}} and b = \'{{p2}}\' -- {{p1}}', { p1: 'O\'Hara', p2: 'x' }), 'a = \'O\'\'Hara\' and b = \'{{p2}}\' -- {{p1}}');
  assert.equal(pretty('select a from t where x = \'from y\' and y in (select z from u where q) order by a'), 'select a\nfrom t\nwhere x = \'from y\'\n  and y in (select z from u where q)\norder by a');
});

test('rows of a changing query: the first column, then each value now and after', () => {
  const r = arranged({ columns: ['a', 'b', 'c', 'd'], rows: [['NEW', 'PAID', '7', 'NEW']] }, MADE);
  assert.deepEqual([r.columns, r.rows, r.marked, r.would], [['id', 'status now', 'status after'], [['7', 'NEW', 'PAID']], [2], 'would change']);
});

test('opened from the code: asks for values, says it is never run, and runs only the query for its rows', async () => {
  await openCodeQuery({ file: '/code/shop/R.java', line: 9 });
  assert.equal(calls.some(([op]) => op === 'sql'), false, 'nothing runs before the values are there');
  assert.match(html(), /it's never run\. You can see the rows it would change/); assert.match(html(), /<option selected>NEW<\/option>/);
  await codeQueryActions['cq-run'](); assert.match(html(), /Give a value for ids/); assert.equal(calls.some(([op]) => op === 'run'), false);
  onCodeQueryInput({ id: 'cq-v-1', tagName: 'INPUT', value: '7, 8' }); onCodeQueryChange({ id: 'cq-v-0', tagName: 'SELECT', value: 'PAID' });
  await codeQueryActions['cq-run']();
  assert.deepEqual(calls.find(([op]) => op === 'sql')[1].values, { ':to': 'PAID', ':ids': ['7', '8'] });
  const run = calls.find(([op]) => op === 'run')[1]; assert.deepEqual([run.sql, run.vars], [MADE.sql, MADE.vars]);
  assert.match(html(), /1 row would change/); assert.match(html(), /status after/); assert.match(html(), /own Hibernate 6\.5/);
  onCodeQueryInput({ id: 'cq-v-1', tagName: 'INPUT', value: '9' }); assert.doesNotMatch(html(), /1 row would change/, 'rows of other values are gone');
  assert.doesNotMatch(JSON.stringify(DB), /7, 8/, 'typed values are not saved');
});

test('a project that isn\'t compiled is built only when asked to', async () => {
  await openCodeQuery({ file: '/code/shop/R.java', line: 9 }); onCodeQueryInput({ id: 'cq-v-1', tagName: 'INPUT', value: '7' });
  answer.sql = (a) => (a.build ? MADE : { ok: false, kind: 'build', error: 'This project isn\'t compiled yet.' });
  await codeQueryActions['cq-run'](); assert.match(html(), /data-action="cq-build"/); assert.deepEqual(calls.filter(([op]) => op === 'sql').map(([, a]) => a.build), [false]);
  await codeQueryActions['cq-build'](); assert.match(html(), /1 row would change/); assert.deepEqual(calls.filter(([op]) => op === 'sql').map(([, a]) => a.build), [false, true]);
});

test('a query the app never runs has no button for it, and text from the code is escaped', async () => {
  answer.at = { ok: true, query: query({ does: 'other', text: 'call <b>tidy</b>()', params: [] }) };
  await openCodeQuery({ file: '/code/shop/R.java', line: 9 });
  assert.match(html(), /The app never runs it/); assert.match(html(), /call &lt;b&gt;tidy/); assert.doesNotMatch(html(), /data-action="cq-(run|show|save|explain)"/); assert.equal(calls.length, 1);
});

test('without a project: the folder, its queries, the filter, and one saved with its values', async () => {
  S.projectId = null; const p = currentPlace(); p.databases.push(newDatabase({ id: 'd9', name: 'Other', schema: 'shop' }));
  answer.find.queries = [query({ does: 'read', text: 'select o from Order o', params: [] })];
  await codeQueryActions['cq-folder'](); assert.equal(p.codeQueries.folder, '/code/shop'); assert.match(html(), /Filter 1 query/);
  onCodeQueryInput({ id: 'cq-filter', value: 'zzz' }); assert.match(html(), /None has that/); onCodeQueryInput({ id: 'cq-filter', value: '' });
  codeQueryActions['cq-select']({ id: query().id }); await codeQueryActions['cq-save']();
  assert.deepEqual(p.queries.map((q) => [q.name, q.databaseId, q.sql]), [['move', 'd9', 'select 1\nfrom shop.orders\nwhere id = \'7\'']]);
  assert.ok(item());
});

test('backup: the chosen connection is still the right one in a copy', () => {
  const p = currentPlace(); p.databases.push(newDatabase({ id: 'd2', name: 'Second' })); p.codeQueries = { folder: '', databaseId: 'd2' };
  const b = JSON.parse(JSON.stringify(buildBackup())); restoreBackup(b, { projects: [p.id], sameName: 'copy' });
  const copy = DB.projects.find((x) => x !== p); assert.notEqual(copy.codeQueries.databaseId, 'd2'); assert.equal(copy.databases.find((d) => d.id === connectionId(copy)).name, 'Second');
});
