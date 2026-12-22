// main/logscan.js: which log entries count as errors, what groups them, and the ids found in them; the scan on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const calls = [];
const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop, dbRun: async (o) => { calls.push(o); return { ok: true, columns: ['id'], rows: [['<7>']], truncated: false, ms: 1 }; } }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.document ||= { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop };
const { scanLines, LIMITS } = createRequire(import.meta.url)('../main/logscan.js');
const { push, linesSince } = createRequire(import.meta.url)('../main/logs.js');
const { DB, S, normalizeDB, uid } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { restoreBackup } = await import('../renderer/app/backup.js');
const { scanOptions } = await import('../renderer/app/logscan.js');
const { logScanHtml } = await import('../renderer/app/views/logscan.js');
const { logScanActions, scanLog } = await import('../renderer/app/actions/logscan.js');

// Through main/logs.js, so levels and continuation lines are what the app really gives the scan.
const scan = (text, options) => { const id = uid(); push(id, `${text}\n`); return scanLines(linesSince(id), options); };
const trace = (id, line = 42) => `2026-01-02 10:00:0${id % 10} ERROR 71 --- [main] c.e.orders.Job : Order ${id} failed
java.lang.IllegalStateException: Could not save order ${id}
\tat org.springframework.tx.Interceptor.invoke(Interceptor.java:9)
\tat com.example.orders.Job.run(Job.java:${line})
\tSuppressed: java.io.IOException: closing
\t\tat com.example.orders.Files.close(Files.java:1)
\tCaused by: java.lang.Error: inner of the suppressed one
Caused by: java.sql.SQLException: duplicate key ${id}
\tat org.postgresql.Driver.execute(Driver.java:1)
\tat app//com.example.orders.Store$$SpringCGLIB$$0.save(<generated>)
\tat app//com.example.orders.Store.lambda$save$3(Store.java:${line})
\t... 12 more`;

test('stack traces are grouped by the exception behind them and the first line of own code', () => {
  const r = scan(`INFO start\n${trace(1)}\n${trace(2, 43)}\nINFO done`);
  assert.deepEqual([r.entries, r.matched, r.total], [4, 2, 1]);
  const [g] = r.groups;
  assert.deepEqual([g.type, g.where, g.source, g.count, g.level], ['java.sql.SQLException', 'com.example.orders.Store.save', 'Store.java:42', 2, 'ERROR']);
  assert.deepEqual(g.messages, ['duplicate key <n>']);
  assert.deepEqual([g.first.stamp, g.last.stamp], ['2026-01-02 10:00:01', '2026-01-02 10:00:02']);
  assert.match(g.example[0], /Order 1 failed/);
});

test('packages say which code is own; without own code in the cause, the frame that led to it is used', () => {
  assert.equal(scan(trace(1), { packages: ['com.example.orders.Job'] }).groups[0].where, 'com.example.orders.Job.run');
  assert.equal(scan(trace(1), { packages: ['com.example.ord'] }).groups[0].where, 'c.e.orders.Job', 'not a package, so the logger');
  const r = scan('ERROR x\njava.lang.RuntimeException: a\n\tat com.example.A.go(A.java:1)\nCaused by: java.net.ConnectException: refused\n\tat java.base/java.net.Socket.connect(Socket.java:5)\n\t... 3 more');
  assert.deepEqual([r.groups[0].type, r.groups[0].where], ['java.net.ConnectException', 'com.example.A.go']);
});

test('errors without a trace are grouped by logger and message, whatever ids, times and numbers they name', () => {
  const r = scan(['2026-01-02T10:00:00.1Z ERROR 1 --- [exec-1] c.e.Pay : Payment 17 of 9f8b7c6d-1111-2222-3333-444455556666 failed', '2026-01-02T10:00:09Z ERROR 1 --- [exec-9] c.e.Pay : Payment 18 of 0f8b7c6d-1111-2222-3333-444455556667 failed',
    '10:00:00 [main] ERROR c.e.Pay - Payment lost', 'ERROR plain - with a dash'].join('\n'));
  assert.deepEqual(r.groups.map((g) => [g.count, g.where, g.messages[0]]), [[2, 'c.e.Pay', 'Payment <n> of <id> failed'], [1, 'c.e.Pay', 'Payment lost'], [1, '', 'plain - with a dash']]);
});

test('a trace counts at any level; a warning alone only when a log watch pattern matches', () => {
  const text = 'WARN retrying\nINFO tried\njava.io.IOException: gone\n\tat com.example.A.go(A.java:1)\nWARN Timeout waiting';
  assert.deepEqual(scan(text).groups.map((g) => g.type), ['java.io.IOException']);
  const p = { logWatch: { patterns: 'timeout, /[/' } };
  assert.deepEqual(scan(text, scanOptions(p)).groups.map((g) => g.rule), ['', 'timeout']);
  assert.equal(scan('INFO orders.sync: 3 errors').matched, 0);
});

test('exceptions in the log line itself, from the main thread, from Node, and in JSON logs', () => {
  const first = (s) => { const [g] = scan(s).groups; return [g.type, g.where]; };
  assert.deepEqual(first('ERROR c.e.A - java.lang.IllegalStateException: x\n\tat com.example.A.go(A.java:1)'), ['java.lang.IllegalStateException', 'com.example.A.go']);
  assert.deepEqual(first('Exception in thread "main" java.lang.IllegalStateException: x\n\tat com.example.A.go(A.java:1)'), ['java.lang.IllegalStateException', 'com.example.A.go']);
  assert.deepEqual(first('TypeError: x is not a function\n    at node:internal/x:1:1\n    at Object.run (/work/job.js:3:4)'), ['TypeError', 'Object.run']);
  const json = (o) => JSON.stringify({ level: 'ERROR', logger_name: 'c.e.A', message: 'Order 5 failed', ...o });
  assert.deepEqual(first(json({ stack_trace: 'java.io.IOException: x\n\tat com.example.A.go(A.java:1)' })), ['java.io.IOException', 'com.example.A.go']);
  assert.deepEqual(scan(json()).groups[0].messages, ['Order <n> failed']);
});

test('record ids: the first group or the whole match, each once; a bad pattern says so', () => {
  const text = `${trace(1)}\n${trace(2)}\n${trace(1)}`;
  assert.deepEqual(scan(text, { idPattern: 'Order (\\d+)' }).groups[0].ids, ['1', '2']);
  assert.deepEqual(scan('ERROR a A-1 B-2', { idPattern: '[A-Z]-\\d' }).groups[0].ids, ['A-1', 'B-2']);
  assert.deepEqual(scan('ERROR a', { idPattern: 'x*' }).groups[0].ids, []);
  assert.throws(() => scan(text, { idPattern: '(' }), /isn't a valid regular expression/);
});

test('limits: counts stay right when not everything is listed', () => {
  const lines = Array.from({ length: LIMITS.groups + 5 }, (_, i) => `ERROR kind ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} id=${i}`).join('\n');
  const r = scan(lines); assert.deepEqual([r.total, r.groups.length], [LIMITS.groups + 5, LIMITS.groups]);
  const ids = scan(Array.from({ length: LIMITS.ids + 5 }, (_, i) => `ERROR id=${i}`).join('\n'), { idPattern: 'id=(\\d+)' }).groups[0];
  assert.deepEqual([ids.ids.length, ids.idCount], [LIMITS.ids, LIMITS.ids + 5]);
});

test('a long, odd line doesn\'t hold the scan up', () => {
  const t0 = Date.now();
  for (const x of [`\tat ${' '.repeat(9000)}(`, 'a.'.repeat(9000), `ERROR ${'a-'.repeat(9000)}`, `ERROR ${'[a] '.repeat(9000)}`]) scan(`ERROR x\n${x}\n${x}`);
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
});

const CFG = { version: 1, project: { name: 'Orders', logScan: { packages: ['com.example.orders'], idPattern: 'Order (\\d+)', query: 'One order' } },
  databases: [{ name: 'testdb', host: 'db.example.com', database: 'orders', schema: 'app', user: 'reader' }],
  queries: [{ name: 'One order', database: 'testdb', sql: 'select * from orders where id = {{recordId}}' }] };
const apply = (cfg = CFG) => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { openTabs: [], activeTab: null } }); normalizeDB(DB); return applyConfig(structuredClone(cfg), { codeFolder: '/work' }); };

test('settings: applied from api-client.json, exported the same, and kept linked in a restored backup', () => {
  assert.deepEqual(validateSchema(schema, CFG, { root: schema }), []);
  const { project: p, warnings } = apply();
  assert.deepEqual([warnings, p.logScan.queryId], [[], p.queries[0].id]);
  assert.deepEqual(exportConfig(p).config.project.logScan, CFG.project.logScan);
  restoreBackup({ data: structuredClone({ projects: [p] }) }, { projects: [p.id], sameName: 'keep' }, { moved: {}, root: '/r' });
  const q = DB.projects.find((x) => x.id !== p.id);
  assert.equal(q.logScan.queryId, q.queries[0].id); assert.notEqual(q.queries[0].id, p.queries[0].id);
  assert.match(apply({ ...CFG, queries: [] }).warnings.join(), /logScan: no query "One order"/);
});

test('the page: groups and rows with values escaped; an id is looked up as a value', async () => {
  const { project: p } = apply(); S.projectId = p.id; S.tasks.view = 'live';
  const target = { kind: 'live', id: 't' };
  assert.match(logScanHtml(p, target), /↻ Scan</);
  Object.assign(S.scan, { for: 'live:t', open: [0], result: scan('ERROR <b>Order 7', { idPattern: 'Order (\\d+)' }) });
  await logScanActions['log-scan-rows']({ group: '0', id: '7' });
  assert.deepEqual([calls[0].sql, calls[0].vars.recordId, calls[0].connection.host], [CFG.queries[0].sql, '7', 'db.example.com']);
  const html = logScanHtml(p, target);
  assert.match(html, /data-action="log-scan-rows"[^>]*data-id="7"/); assert.match(html, /&lt;7&gt;/); assert.match(html, /&lt;b&gt;Order/); assert.doesNotMatch(html, /<b>Order|<7>/);
  p.queries[0].sql = 'select 1';
  assert.match(logScanHtml(p, target), /doesn't use/); assert.doesNotMatch(logScanHtml(p, target), /data-action="log-scan-rows"/);
  assert.doesNotMatch(logScanHtml(p, { kind: 'live', id: 'other' }), /scan-group/, 'another log\'s scan isn\'t shown');
});

test('only the newest scan is shown', async () => {
  const { project: p } = apply(); S.projectId = p.id;
  const waiting = []; window.electronAPI.logsScan = (o) => new Promise((ok) => waiting.push(() => ok({ ok: true, entries: 0, matched: 0, total: 0, untracked: 0, groups: [], id: o.id })));
  const a = scanLog({ kind: 'live', id: 'a' }), b = scanLog({ kind: 'live', id: 'b' });
  waiting[1](); await b; waiting[0](); await a;
  assert.deepEqual([S.scan.for, S.scan.result.id, S.scan.busy], ['live:b', 'b', false]);
});

test('preload.js and main/logs.js agree on the channel', () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.match(read('preload.js'), /inv\('logs-scan'/); assert.match(read('main/logs.js'), /handle\('logs-scan'/);
});
