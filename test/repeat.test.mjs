// Repeat runs: their order, what ends them, the options filled in, the numbers in the table, and that changed starting data stops a real run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

globalThis.localStorage ||= { getItem: () => null, setItem() {} };
const { newRepeat, newOption, optionTask, optionName, optionWhat, repeatProblem, sequence, startRepeat, repeatTable } = await import('../renderer/app/repeat.js');

const rep = (f = {}) => { const r = newRepeat({ vary: [{ id: 'c', kind: 'command', name: '' }, { id: 'w', kind: 'env', name: 'WORKERS' }], times: 2, ...f }); r.options = [newOption({ name: 'As it is now' }), newOption({ name: 'Chunk', values: { c: '--chunk=5' } }), newOption({ values: { w: '8' } })]; return r; };
const task = (f = {}) => ({ id: 't', name: 'Job', command: 'run.sh --a ', jvmOpts: '-Xmx1g', profile: 'local', env: [{ k: 'WORKERS', v: '4', on: true }, { k: 'X', v: '1', on: true }], record: false, snapshots: 'own', ...f });
const place = { tasks: [{ id: 't' }, { id: 'reset' }], dbSnapshots: [{ id: 'set' }] };

test('options take turns, or go one after the other', () => {
  assert.deepEqual(sequence(3, 2, 'turns'), [0, 1, 2, 0, 1, 2]);
  assert.deepEqual(sequence(3, 2, 'blocks'), [0, 0, 1, 1, 2, 2]);
});

test('an option changes only what it fills in, and leaves the task alone', () => {
  const r = rep({ snapshots: 'set' }), t = task(), copy = structuredClone(t);
  assert.deepEqual([0, 1, 2].map((i) => { const x = optionTask(t, r, i); return [x.command, x.env.find((e) => e.k === 'WORKERS').v, x.record, x.snapshots]; }),
    [['run.sh --a ', '4', true, 'set'], ['run.sh --a --chunk=5', '4', true, 'set'], ['run.sh --a ', '8', true, 'set']]);
  assert.deepEqual(t, copy);
  r.vary.push({ id: 'j', kind: 'jvmOpts' }, { id: 'p', kind: 'profile' }); Object.assign(r.options[1].values, { j: '-Xmx2g', p: 'fast' });
  assert.deepEqual([optionTask(t, r, 1).jvmOpts, optionTask(t, r, 1).profile], ['-Xmx1g -Xmx2g', 'fast']);
  assert.deepEqual([optionName(r, 2), optionWhat(r, 0)], ['WORKERS=8', '']);
  r.options[1].values.c = '--password=hunter2'; assert.doesNotMatch(optionWhat(r, 1), /hunter2/);
});

test('says what is missing before it starts', () => {
  const why = (change) => { const r = rep(); change(r); return repeatProblem(place, task(), r); };
  assert.equal(why(() => {}), '');
  assert.match(why((r) => { r.options[1].values = {}; }), /Chunk changes nothing/);
  assert.match(why((r) => { r.options[2].values = { c: '--chunk=5' }; }), /same as Chunk/);
  assert.match(why((r) => { r.vary[1].name = 'DB_PASSWORD'; }), /looks like a password/);
  assert.match(why((r) => { r.times = 1.5; }), /whole number/);
  assert.match(why((r) => { r.times = 100; }), /300 runs/);
  assert.match(why((r) => { r.resetId = 't'; }), /its own reset/);
  assert.match(why((r) => { r.resetId = 'gone'; }), /deleted/);
  assert.match(why((r) => { r.snapshots = 'gone'; }), /deleted/);
});

// A made-up run of each, which ends as `ends` says by its number
async function go(r, ends = {}, reset = () => ({ ok: true })) {
  const seen = []; let handle;
  const exec = { reset: async () => { seen.push('reset'); return reset(seen); }, run: async ({ option, n, first }) => { seen.push([option, n, first]); if (ends[n] === 'stop') { handle.stop(); return { ok: true, id: `r${n}`, state: 'stopped' }; } return { ok: true, id: `r${n}`, state: 'finished', ...ends[n] }; } };
  handle = startRepeat({ rep: r, exec });
  return { record: await handle.done, seen };
}

test('runs all of them, each after its reset, and compares each with the first', async () => {
  const { record, seen } = await go(rep({ resetId: 'reset' }));
  assert.deepEqual(seen.filter((x) => x !== 'reset'), [[0, 1, null], [1, 2, 'r1'], [2, 3, 'r1'], [0, 4, 'r1'], [1, 5, 'r1'], [2, 6, 'r1']]);
  assert.equal(seen.filter((x) => x === 'reset').length, 6); assert.equal(seen[0], 'reset');
  assert.ok(record.ended); assert.equal(record.stop, null);
});

test('what ends it early, and what doesn\'t', async () => {
  const stops = async (...a) => { const { record, seen } = await go(...a); return [record.stop && [record.stop.kind, record.stop.n], seen.filter((x) => x !== 'reset').length]; };
  assert.deepEqual(await stops(rep(), { 2: { state: 'failed' } }), [null, 6]);
  assert.deepEqual(await stops(rep({ onFail: 'stop' }), { 2: { state: 'failed' } }), [['failed', 2], 2]);
  assert.deepEqual(await stops(rep(), { 3: { ok: false, changed: true, message: 'x' } }), [['data', 3], 3]);
  assert.deepEqual(await stops(rep(), { 3: { ok: false, message: 'x' } }), [['error', 3], 3]);
  assert.deepEqual(await stops(rep(), { 2: 'stop' }), [['user', 2], 2]);
  assert.deepEqual(await stops(rep(), { 2: { state: 'stopped' } }), [['user', 2], 2], 'the task\'s own Stop button');
  assert.deepEqual(await stops(rep({ resetId: 'reset' }), {}, (seen) => ({ ok: seen.length < 4, message: 'exit code 1' })), [['error', 3], 2]);
  const { record } = await go(rep(), { 2: { state: 'stopped', late: true } });
  assert.deepEqual([record.stop, record.late], [null, ['r2']], 'a run over its time limit isn\'t the person\'s stop');
});

test('the table: middle times, overlaps, failures and totals', () => {
  const record = { id: 'x', options: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }], late: ['late'] };
  const at = Date.parse('2027-01-01T09:00:00Z'); let n = 0;
  const run = (option, s, f = {}) => ({ id: `r${++n}`, state: 'finished', errors: 0, startedAt: new Date(at).toISOString(), endedAt: new Date(at + s * 1000).toISOString(), repeat: { id: 'x', option }, totals: [{ name: 'failed', value: 0, ok: true }], ...f });
  const { totals, rows } = repeatTable(record, [run(0, 100), run(0, 90), run(0, 110), run(1, 50), run(1, 60), run(1, 1, { state: 'failed', errors: 7, totals: [{ name: 'failed', value: null, ok: false }] }),
    run(2, 95), run(2, 80), run(3, 20, { state: 'failed', totals: [{ name: 'failed', value: 13, ok: false }] }), run(3, 5, { id: 'late', state: 'stopped', totals: undefined }), run(3, 1, { state: 'stopped' }), run(0, 1, { repeat: { id: 'other', option: 0 } })]);
  assert.deepEqual(totals, ['failed']);
  assert.deepEqual(rows.map((r) => [r.done, r.failed, r.timed, r.time.middle / 1000, r.against]), [[3, 0, 3, 100, null], [3, 1, 2, 55, { percent: 45, faster: true }], [2, 0, 2, 87.5, 'close'], [2, 2, 1, 20, 'few']]);
  assert.deepEqual(rows[1].errors, { min: 0, max: 7 });
  assert.deepEqual(rows[1].totals, [{ min: 0, max: 0, ok: false, missing: 1 }]);
  assert.deepEqual(rows[3].totals, [{ min: 13, max: 13, ok: false, missing: 0 }]);
});

// ---- with real runs and a database

const require = createRequire(import.meta.url);
const runs = require('../main/runs.js'), tasks = require('../main/tasks.js'), snaps = require('../main/dbsnapshots.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repeat-')), vault = { ready: async () => {}, active: () => false };
let pg;
before(async () => { pg = await startPostgres(); runs.setStore({ dir: path.join(root, 'job-runs'), vault, secrets: async () => [], git: async () => null, changed: () => {} }); snaps.setStore({ dir: path.join(root, 'snaps'), vault }); });
after(() => pg?.stop());

test('a run that would start from other rows is not started, and says which', async () => {
  const set = { id: 'set1', name: 'Jobs', queries: [{ id: 'q1', name: 'Jobs', sql: 'select id, status from job', keys: ['id'], ignore: [] }] };
  const mark = path.join(root, 'ran'); fs.writeFileSync(path.join(root, 'job.js'), `require('fs').appendFileSync(${JSON.stringify(mark)}, 'x')`);
  const def = (repeat) => ({ id: 'job', name: 'Job', command: 'node job.js', cwd: root, env: [], record: true, snapshots: 'set1', recording: { connection: pg.connection, set, vars: {} }, repeat });
  const launch = async (n, first) => { const r = await tasks.launch(def({ id: 'rep', option: 0, n, first: first && { taskId: 'job', id: first } })); while (r.ok && tasks.stateOf('job').state !== 'stopped') await new Promise((d) => setTimeout(d, 20)); await runs.whenSettled('job'); return r; };
  const one = await launch(1, null); assert.equal(one.ok, true, one.error);
  const two = await launch(2, one.runId); assert.equal(two.ok, true, two.error);
  assert.deepEqual(runs.list(['job']).find((r) => r.id === two.runId).repeat, { id: 'rep', option: 0, n: 2 });
  const kept = snaps.list('set1').length;
  await pg.admin("update aw_test.job set status = 'X' where id = 2");
  const three = await launch(3, one.runId);
  assert.equal(three.ok, false); assert.match(three.error, /starting data isn't the same/);
  assert.deepEqual(three.startingData.queries[0].changed, [{ key: ['2'], cells: [{ column: 'status', before: 'N', after: 'X' }] }]);
  assert.deepEqual([fs.readFileSync(mark, 'utf8'), runs.list(['job']).length, snaps.list('set1').length], ['xx', 2, kept], 'nothing ran and nothing is left behind');
  runs.remove('job', one.runId);
  assert.match((await launch(3, one.runId)).error, /couldn't be compared/, 'without the first run there is nothing to go by');
});

// ---- the pages

test('the Runs tab: choosing the options, the table with its runs, and nothing unescaped', async () => {
  globalThis.window = { electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: true }) }) }; globalThis.navigator ||= { platform: 'Linux' };
  const { S, DB, general, normalizeDB } = await import('../renderer/app/store.js');
  const { newTask } = await import('../renderer/app/tasks.js'), { runsHtml } = await import('../renderer/app/views/runs.js'), { tableMarkdown, going } = await import('../renderer/app/views/repeat.js');
  Object.assign(DB, { projects: [], settings: DB.settings || {} }); normalizeDB(DB);
  const p = general(), t = newTask({ id: 't', name: 'Job', command: 'run.sh', env: [{ k: 'WORKERS', v: '4', on: true }] }); p.tasks.push(t);
  Object.assign(S.runs, { for: p.id, list: [], id: null, repeat: null });
  assert.match(runsHtml(p, t), /Repeat with different options…[\s\S]*No recorded runs yet/);
  t.repeat = rep(); S.runs.repeat = 'setup'; t.repeat.options[1].name = '<b>x</b>';
  let html = runsHtml(p, t);
  assert.match(html, /Start 6 runs/); assert.match(html, /as in the task \(4\)/); assert.doesNotMatch(html, /<b>x<\/b>/);
  t.repeat.options[1].values = {}; html = runsHtml(p, t); assert.match(html, /data-action="repeat-start" disabled/); assert.match(html, /changes nothing/);

  const run = (n, option, f = {}) => ({ id: `r${n}`, taskId: 't', state: 'finished', exitCode: 0, errors: 0, startedAt: '2027-01-01T09:00:00.000Z', endedAt: '2027-01-01T09:04:12.000Z', repeat: { id: 'x', option, n }, ...f });
  t.repeats = [{ id: 'x', at: 0, ended: 5, options: [{ name: 'As it is now', what: '' }, { name: 'a|b <i>', what: '--c' }], times: 1, order: 'turns', set: 'Orders', rows: 3, late: [], stop: null }];
  S.runs.list = [run(1, 0), run(2, 1, { state: 'failed', problem: 'failed is 13', totals: [{ name: 'failed', value: 13, op: 'atMost', limit: 0, ok: false }] }), { ...run(3, 0), id: 'other', repeat: undefined }];
  S.runs.repeat = 'x'; html = runsHtml(p, t);
  assert.match(html, /All 2 runs started from the same rows \(Orders, 3 rows\)/); assert.match(html, /✗ 1 of 1 failed/); assert.match(html, /13 ✗/); assert.match(html, /4 min 12 s/); assert.doesNotMatch(html, /<i>/);
  assert.match(tableMarkdown(t, t.repeats[0]), /\| a\\\|b <i> \| --c \| ✗ 1 of 1 failed \| 4 min 12 s \|/);
  for (const [stop, says] of [[{ kind: 'data', n: 2, text: '' }, /Stopped before run 2: the starting data changed/], [{ kind: 'error', n: 2, text: 'no <disk>' }, /no &lt;disk&gt;/], [{ kind: 'user', n: 2, text: '' }, /You stopped it at run 2/], [{ kind: 'failed', n: 2, text: '' }, /as it failed/]]) { t.repeats[0].stop = stop; html = runsHtml(p, t); assert.match(html, says); assert.doesNotMatch(html, /from the same rows \(/); }
  Object.assign(t.repeats[0], { stop: null, ended: null }); assert.match(runsHtml(p, t), /Cut short: the app closed/);
  Object.assign(going, { id: 'x', taskId: 't', option: 1, n: 2 }); html = runsHtml(p, t); assert.match(html, /Run 2 of 2: a\|b/); assert.match(html, /Stop all/); assert.doesNotMatch(html, /Cut short|repeat-delete/); Object.assign(going, { id: null, taskId: null });
  S.runs.repeat = null; html = runsHtml(p, t);
  assert.equal(html.match(/data-action="job-run-open"/g).length, 1, 'runs of a repeat are only in its table');
  t.repeats = []; assert.equal(runsHtml(p, t).match(/data-action="job-run-open"/g).length, 3, 'without its table they are listed');
});
