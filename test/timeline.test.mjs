// Record timeline: times compared across zones, the log entries that name a record, and the page.
process.env.TZ = 'America/New_York';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const calls = [], answers = {};
const noop = () => {};
const require = createRequire(import.meta.url), logs = require('../main/logs.js'), timeline = require('../main/timeline.js'), runs = require('../main/runs.js'), { stampOf } = require('../main/logscan.js');
globalThis.window = { electronAPI: new Proxy({ storageSet: noop, dbRun: async (o) => { calls.push(o); return answers[o.sql]; }, timelineLogs: async (o) => { calls.push(o); return { ok: true, ...await timeline.collect(o) }; }, jobRunList: async () => ({ ok: true, runs: [] }) }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.document ||= { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop };
const { DB, S, normalizeDB, uid } = await import('../renderer/app/store.js');
const { parseTime, rowEvents, logEvents, merge, gap, clockOf } = await import('../renderer/app/timeline.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { restoreBackup } = await import('../renderer/app/backup.js');
const { timelinePageHtml } = await import('../renderer/app/views/timeline.js');
const { showTimeline } = await import('../renderer/app/actions/timeline.js');
const live = (name, text) => { const id = uid(); logs.push(id, `${text}\n`); return { id, name }; };

test('times: with a zone, without one, summer time, microseconds, dates alone, and what is not a time', () => {
  const at = (s) => Date.parse(s);
  assert.equal(parseTime('2026-01-02 10:00:00+00').t, at('2026-01-02T10:00:00Z'));
  assert.equal(parseTime('2026-01-02T10:00:00.5Z').t, at('2026-01-02T10:00:00.5Z'));
  for (const z of ['+05:30', '+0530']) assert.equal(parseTime(`2026-01-02 10:00:00${z}`).t, at('2026-01-02T04:30:00Z'));
  assert.equal(parseTime('2026-01-02 10:00:00-03').t, at('2026-01-02T13:00:00Z'));
  assert.equal(parseTime('2026-01-02 10:00:00,250').t, at('2026-01-02T15:00:00.25Z'), 'winter in New York');
  assert.equal(parseTime('2026-07-02 10:00:00').t, at('2026-07-02T14:00:00Z'), 'summer');
  assert.equal(parseTime('2026-07-02 10:00:00', 'utc').t, at('2026-07-02T10:00:00Z'));
  assert.ok(parseTime('2026-01-02 10:00:00.123457').t > parseTime('2026-01-02 10:00:00.123456').t);
  assert.deepEqual(parseTime('2026-01-02', 'utc'), { t: at('2026-01-02T05:00:00Z'), dateOnly: true }, 'a date is that day here');
  for (const x of [null, '', 'infinity', '0044-03-15 BC', '2026-02-30', '10:00:00', '2026-01-02 25:00:00', 'soon']) assert.equal(parseTime(x), null, String(x));
});

test('rows and log entries of different zones end up in one order; what has no time is kept apart', () => {
  const rows = rowEvents({ source: 'Q', time: 'At', title: 'what', columns: ['id', 'at', 'what'], rows: [['1', '2026-01-02 15:00:01+00', 'saved'], ['2', null, 'planned']] }, 'local');
  const log = logEvents({ source: 'job', entries: [{ at: 5, stamp: '2026-01-02 10:00:00', lines: ['first'] }, { at: Date.parse('2026-01-02T15:00:02Z'), stamp: '', lines: ['third'] }] }, 'local');
  const { dated, undated } = merge([...rows, ...log]);
  assert.deepEqual(dated.map((e) => [e.title, !!e.received]), [['first', false], ['saved', false], ['third', true]]);
  assert.deepEqual(undated.map((e) => e.title), ['planned']);
  assert.equal(clockOf(dated[0].t), '10:00:00.000');
  assert.throws(() => rowEvents({ source: 'Q', time: 'nope', columns: ['id'], rows: [] }), /no column "nope": it has id/);
  assert.deepEqual([12, 1500, 90000, 3700e3, 90000e3].map(gap), ['+12 ms', '+2 s', '+1 min 30 s', '+1 h 1 min', '+1 d 1 h']);
});

test('a log line\'s own time: at its start or in JSON, never a date in its message', () => {
  assert.equal(stampOf('2026-01-02 10:00:00,123 INFO x'), '2026-01-02 10:00:00,123');
  assert.equal(stampOf('[pod/a] [ERROR] 2026-01-02T10:00:00Z x'), '2026-01-02T10:00:00Z');
  assert.equal(stampOf('[2026-01-02 10:00:00] x'), '2026-01-02 10:00:00');
  assert.equal(stampOf('INFO order 5 is due 2026-01-02 10:00:00'), '');
  assert.equal(stampOf('{"level":"INFO","@timestamp":"2026-01-02T10:00:00Z"}'), '2026-01-02T10:00:00Z');
  assert.equal(stampOf('{"time":1767348000000}'), '2026-01-02T10:00:00.000Z');
});

test('log entries that name the record: as a word of its own, not in the date; or by the project\'s pattern', async () => {
  const a = live('job', '2026-01-12 10:00:00 INFO order 12 read\n2026-01-12 10:00:01 INFO order 123 read\nINFO took 5 s\nERROR order failed\njava.lang.Error: id=12\n\tat a.B.c(B.java:1)');
  const texts = async (o) => (await timeline.collect({ recordId: '12', live: [a], ...o })).logs[0].entries.map((e) => e.lines[0].slice(-12));
  assert.deepEqual(await texts(), ['rder 12 read', 'order failed']);
  assert.deepEqual(await texts({ idPattern: 'order (\\d+)|ref (\\d+)' }), ['rder 12 read']);
  assert.deepEqual(await texts({ idPattern: 'ref (\\d+)|id=(\\d+)' }), ['order failed'], 'the second alternative\'s group counts');
  assert.deepEqual(await texts({ recordId: 'a.B' }), ['order failed']);
  await assert.rejects(timeline.collect({ recordId: ' ', live: [a] }), /Enter a record id/);
  await assert.rejects(timeline.collect({ recordId: '1', idPattern: '(', live: [a] }), /regular expression/);
});

test('many entries: the latest are kept and the number found is right', async () => {
  const n = timeline.LIMITS.entries * 2 + 7, a = live('job', Array.from({ length: n }, (_, i) => `INFO rec-1 step ${i}`).join('\n'));
  const { logs: [r] } = await timeline.collect({ recordId: 'rec-1', live: [a] });
  assert.deepEqual([r.found, r.entries.length, r.entries.at(-1).lines[0]], [n, timeline.LIMITS.entries, `INFO rec-1 step ${n - 1}`]);
});

const CFG = { version: 1, project: { name: 'Orders', timeline: { queries: [{ query: 'Events', time: 'at', title: 'what' }, { query: 'All', time: 'at' }], databaseZone: 'utc' } },
  databases: [{ name: 'testdb', host: 'db.example.com', database: 'orders', schema: 'app', user: 'reader' }],
  queries: [{ name: 'Events', database: 'testdb', sql: 'select * from e where id = {{recordId}}' }, { name: 'All', database: 'testdb', sql: 'select * from e' }] };
const apply = (cfg = CFG) => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { openTabs: [], activeTab: null } }); normalizeDB(DB); return applyConfig(structuredClone(cfg), { codeFolder: '/work' }); };

test('settings: applied from api-client.json, exported the same, and kept linked in a restored backup', () => {
  assert.deepEqual(validateSchema(schema, CFG, { root: schema }), []);
  const { project: p, warnings } = apply(); assert.deepEqual(warnings, []);
  const { config } = exportConfig(p);
  assert.deepEqual(config.project.timeline, CFG.project.timeline); assert.deepEqual(validateSchema(schema, config, { root: schema }), []);
  restoreBackup({ data: structuredClone({ projects: [p] }) }, { projects: [p.id], sameName: 'keep' }, { moved: {}, root: '/r' });
  const q = DB.projects.find((x) => x.id !== p.id);
  assert.equal(q.timeline.queries[0].queryId, q.queries[0].id); assert.notEqual(q.queries[0].id, p.queries[0].id);
  assert.equal(exportConfig(apply({ version: 1, project: { name: 'Plain' } }).project).config.project.timeline, undefined);
});

test('the page: rows and log lines in order, problems named, values escaped, the id sent as a value', async () => {
  const { project: p } = apply(); S.projectId = p.id; p.logSources.push({ ...live('<log>', '2026-01-02 05:00:01 INFO <7> read'), type: 'file' });
  answers[p.queries[0].sql] = { ok: true, columns: ['id', 'at', 'what'], rows: [['7', '2026-01-02 10:00:00', '<created>'], ['7', '2026-01-02 10:00:02', 'paid']], truncated: true };
  S.timeline.recordId = ' 7 '; calls.length = 0;
  await showTimeline();
  assert.deepEqual([calls.length, calls[0].vars.recordId, calls[1].recordId], [2, '7', '7'], 'a query without {{recordId}} isn\'t run');
  const html = timelinePageHtml(), order = ['&lt;created&gt;', 'INFO &lt;7&gt; read', '>paid<'].map((x) => html.indexOf(x));
  assert.ok(order.every((x) => x > 0) && order[0] < order[1] && order[1] < order[2], String(order));
  assert.doesNotMatch(html, /<created>|<7>|<log>/); assert.match(html, /only the first 500 rows/); assert.match(html, /All wasn(&#39;|')t run/); assert.match(html, /05:00:00\.000/);
  answers[p.queries[0].sql] = { ok: false, error: 'no table <e>' };
  await showTimeline();
  assert.match(timelinePageHtml(), /Events: no table &lt;e&gt;/); assert.match(timelinePageHtml(), /0 rows and 1 log entry/);
});

test('preload.js, main.js and the module agree on the channel', () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.match(read('preload.js'), /inv\('timeline-logs'/); assert.match(read('main/timeline.js'), /handle\('timeline-logs'/); assert.match(read('main.js'), /'\.\/main\/timeline'/);
  assert.ok(runs.eachEntry);
});
