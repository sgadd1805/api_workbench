// shared/jobtotals.js: reading a job's totals from its log and judging them, and with main/tasks.js and main/runs.js what a run then is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { totalsJudge, totalProblem, totalsIn, totalName, lastRunLines, TOTAL_DEFAULTS } from '../renderer/shared/jobtotals.js';
globalThis.window = { electronAPI: {} };
const { S, DB, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig, riskyChanges } = await import('../renderer/app/config.js');
const { scriptResult, SCRIPT_DEFAULTS, newStep, stepProblem } = await import('../renderer/app/pipelines.js');

const require = createRequire(import.meta.url);
const tasks = require('../main/tasks.js'), runs = require('../main/runs.js'), logs = require('../main/logs.js');
const total = (find, f = {}) => ({ id: 'x', ...TOTAL_DEFAULTS, find, ...f });
const judge = (t, ...lines) => { const j = totalsJudge([t]); for (const text of lines) j.add({ text }); const r = j.result(); return { value: r.totals[0].value, ok: r.totals[0].ok, problem: r.problem }; };
const value = (find, ...lines) => judge(total(find), ...lines).value;

test('a number right after the text', () => {
  for (const line of ['failed=13', 'failed: 13', 'Failed 13', '{"failed":13}', "'failed' => 13", 'read=5, failed = 13, ok=2', 'failed=13.', 'failed=13%', 'failed: 13 (see above)']) assert.equal(value('failed', line), 13, line);
  for (const line of ['failed to reach host 10', 'notfailed=13', 'failed: 13ms', 'failed: 10.0.0.1', 'failed 2027-01-01', 'failed: none', 'failed after 13 tries']) assert.equal(value('failed', line), null, line);
  assert.equal(value('failed', 'failed=1,200'), 1200);
  assert.equal(value('failed', 'failed=0,written=5'), 0);
  assert.equal(value('failed', 'failed=0,12 skipped'), 0);
  assert.equal(value('balance', 'balance=-2.5'), -2.5);
  assert.equal(value('records failed', 'Records  failed: 4'), 4);
  assert.equal(value('failed (total)', 'failed (total): 4'), 4);
});

test('{n} where the number stands, and a regex with a group', () => {
  assert.equal(value('{n} records failed', '2027-01-01 09:00:01 INFO : 13 records failed'), 13);
  assert.equal(value('{n} failed', 'x13 failed'), null);
  assert.equal(value('{n} failed', '13 failedover'), null);
  assert.equal(value('wrote {n} of', 'Wrote 1,187 of 1,200'), 1187);
  assert.equal(value('failed[{n}]', 'failed[7]'), 7);
  assert.equal(value('/bad=(\\d+)/', 'bad=3'), 3);
  assert.equal(totalName(total('{n} records failed')), 'records failed');
  assert.match(totalProblem(total('/bad=\\d+/')), /in brackets/);
  assert.match(totalProblem(total('/(/')), /Invalid regular expression/);
  assert.match(totalProblem(total('{n}')), /words next to/);
  assert.match(totalProblem(total('{n} a {n}')), /only once/);
  assert.match(totalProblem(total('failed', { limit: 'x' })), /Enter a number for "failed"/);
  assert.equal(totalProblem(total('')), ''); // not filled in yet: left out
  assert.deepEqual(totalsJudge([total('')]).result(), { totals: [], problem: '' });
});

test('limits, the last one or the sum, and a total that never comes', () => {
  assert.deepEqual(judge(total('failed'), 'failed=5', 'failed=0'), { value: 0, ok: true, problem: '' });
  assert.deepEqual(judge(total('failed', { take: 'sum' }), 'failed=5', 'failed=8'), { value: 13, ok: false, problem: 'failed is 13, but should be at most 0' });
  assert.equal(judge(total('x', { take: 'sum', op: 'equals', limit: '0.3' }), 'x=0.1', 'x=0.2').ok, true);
  assert.deepEqual(judge(total('written', { op: 'atLeast', limit: '1,000' }), 'written=999').problem, 'written is 999, but should be at least 1,000');
  assert.deepEqual(judge(total('failed')), { value: null, ok: false, problem: '"failed" never came in its log' });
  assert.equal(judge(total('failed', { need: false })).ok, true);
  assert.equal(value('failed', '▶ job.sh failed=3', '■ failed: 3'), null); // the app's own lines
});

test('numbers that may be totals are offered, the latest first', () => {
  const lines = ['▶ old', 'skipped=9', '▶ job', '2027-01-01 09:00:02 INFO  c.e.Job : Partition 1: 600 records read', '2027-01-01T09:00:04 took 15 ms, 13 records failed', 'written=1187, failed=0'].map((text) => ({ text }));
  assert.deepEqual(totalsIn(lastRunLines(lines)).map((x) => [x.find, x.value]), [['written', '1187'], ['failed', '0'], ['{n} records failed', '13'], ['{n} records read', '600']]);
  for (const x of totalsIn(lastRunLines(lines))) assert.equal(String(value(x.find, x.line)), x.value, x.find); // each finds its own number
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'totals-'));
runs.setStore({ dir: path.join(root, 'job-runs'), vault: { ready: async () => {}, active: () => false }, secrets: async () => [], git: async () => null, changed: () => {} });
let n = 0;
async function run(code, totals, { stop = false } = {}) {
  const id = `total${++n}`; fs.writeFileSync(path.join(root, `${id}.js`), code);
  const r = await tasks.launch({ id, name: 'Job', command: `node ${id}.js`, cwd: root, env: [], record: true, totals }); if (!r.ok) return r;
  if (stop) setTimeout(() => tasks.stop(id), 300);
  const t0 = Date.now(); while (!['stopped', 'failed'].includes(tasks.stateOf(id).state)) { assert.ok(Date.now() - t0 < 15000, 'timed out'); await new Promise((x) => setTimeout(x, 20)); }
  await runs.whenSettled(id);
  return { state: tasks.stateOf(id), run: runs.list([id])[0], log: logs.linesSince(id).map((l) => l.text) };
}

test('a run that ends with exit code 0 over a limit has failed, and its record says why', async () => {
  const [bad, good, code, stopped] = await Promise.all([
    run("console.log('failed=13')", [total('failed')]), run("process.stdout.write('failed=0')", [total('failed')]), // a last line without a newline counts
    run("console.log('failed=13'); process.exitCode = 3", [total('failed')]), run('setInterval(() => {}, 1000)', [total('failed')], { stop: true })]);
  assert.deepEqual([bad.state.state, bad.state.exitCode, bad.state.problem], ['failed', 0, 'failed is 13, but should be at most 0']);
  assert.deepEqual([bad.run.state, bad.run.exitCode, bad.run.problem, bad.run.totals], ['failed', 0, bad.state.problem, [{ name: 'failed', value: 13, op: 'atMost', limit: 0, ok: false }]]);
  assert.equal(bad.log.at(-1), '■ failed, though its exit code is 0: failed is 13, but should be at most 0');
  assert.equal((await runs.readLog(bad.run.taskId, bad.run.id)).lines.at(-1).text, bad.log.at(-1));
  assert.deepEqual([good.state.state, good.run.state, good.run.totals[0].ok], ['stopped', 'finished', true]);
  assert.deepEqual([code.run.state, code.run.exitCode, code.run.problem, code.run.totals[0].value], ['failed', 3, '', 13]); // the exit code is why
  if (process.platform !== 'win32') assert.deepEqual([stopped.state.state, stopped.run.state, stopped.run.totals], ['stopped', 'stopped', undefined]);
  const c = await runs.compare({ taskId: bad.run.taskId, id: bad.run.id }, { taskId: good.run.taskId, id: good.run.id });
  const x = c.settings.find((s) => s.name === 'failed'); assert.deepEqual([x.first, x.second].sort(), ['0', '13']);
});

test('a task whose total can\'t be read doesn\'t start', async () => {
  assert.deepEqual(await run('', [total('/x/')]), { ok: false, error: 'Job\'s job result: Put the number of /x/ in brackets, as in /failed (\\d+)/' });
});

test('a script step is judged by its totals too', () => {
  const of = (lines, code, f) => { const r = scriptResult({ ...SCRIPT_DEFAULTS, ...f }); for (const text of lines) r.add({ text }); return r.verdict(code); };
  const totals = [total('failed')];
  assert.deepEqual(of(['failed=2'], 0, { totals }), { ok: false, message: 'Failed is 2, but should be at most 0' });
  assert.deepEqual(of(['failed=0'], 0, { totals }), { ok: true, warn: false, message: 'failed 0' });
  assert.match(of(['failed=2'], 1, { totals }).message, /^Exit code 1\. failed 2/);
  const p = { tasks: [], queries: [], databases: [], logSources: [], folders: [], requests: [] };
  assert.match(stepProblem(p, newStep('script', { file: 'a.sh', totals: [total('failed', { limit: '' })] })), /Enter a number/);
});

test('api-client.json: a task\'s totals come back as they were, and a change is listed for review', () => {
  Object.assign(DB, { projects: [] }); normalizeDB(DB); S.expanded?.clear?.();
  const totals = [{ find: 'failed', limit: 0 }, { find: '{n} read', op: 'atLeast', limit: 1000, take: 'sum', need: false }];
  const cfg = (x) => ({ version: 1, project: { name: 'Shop' }, tasks: [{ name: 'Export', command: 'x', ...x }] }), { project } = applyConfig(cfg({ totals: [{ find: 'failed' }, totals[1]] }), { codeFolder: '/w' });
  assert.deepEqual(exportConfig(project).config.tasks[0].totals, totals);
  const risky = (x) => riskyChanges(cfg(x), { codeFolder: '/w', project }).filter((c) => c.field === 'totals' || /totals/.test(JSON.stringify(c)));
  assert.equal(risky({ totals }).length, 0); assert.equal(risky({}).length, 0);
  assert.equal(risky({ totals: [] }).length, 1); assert.equal(risky({ totals: [{ find: 'failed', limit: 50 }] }).length, 1);
});
