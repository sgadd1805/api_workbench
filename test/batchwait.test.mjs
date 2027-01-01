// A pipeline's step that waits for an AWS Batch job (renderer/app/batchwait.js): against main/aws.js and the stand-in for AWS, and with
// answers made up here for what the stand-in can't do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import schema from '../docs/api-client.schema.json' with { type: 'json' };
import { startAws, PASTED } from './fixtures/aws.mjs';

globalThis.window = { electronAPI: { storageSet() {} } };
const { DB, S, normalizeDB, addProject, general } = await import('../renderer/app/store.js');
const { batchMark, waitForBatch } = await import('../renderer/app/batchwait.js');
const { newPipeline, newStep, startRun, stepName, stepProblem, stepWhat, runs } = await import('../renderer/app/pipelines.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');
const require = createRequire(import.meta.url), { createAws } = require('../main/aws.js');

// jobs: what AWS has now, changed by each look: turn(n) is called before the nth question
function fake(jobs, turn = () => {}) {
  const asked = []; let n = 0;
  const ask = async (op, a) => {
    asked.push(op); const over = turn(++n, op); if (over) return over;
    if (op === 'jobs') return { ok: true, jobs: jobs.filter((j) => j.name.startsWith(a.name)).map((j) => ({ ...j })), next: '' };
    if (op === 'job') { const j = jobs.find((x) => x.id === a.job); return j ? { ok: true, item: { logs: [], why: '', reason: '', kind: '', children: 0, exitCode: null, started: 0, stopped: 0, ...j } } : { ok: false, error: 'gone' }; }
    if (op === 'children') return { ok: true, jobs: [{ status: 'FAILED' }, { status: 'SUCCEEDED' }] };
    return { ok: false, error: 'no log', missing: true };
  };
  return { ask, asked };
}
const job = (id, created, status, f = {}) => ({ id, name: `load-${id}`, created, status, ...f });
const go = (ask, f = {}) => waitForBatch({ ask, queue: 'q', name: 'load', signal: new AbortController().signal, every: 2, ...f });

test('a job started after the pipeline began is waited for, not one that was there', async () => {
  const jobs = [job('old', 100, 'SUCCEEDED')], told = [], seen = new Set();
  const { ask } = fake(jobs, (n, op) => { if (n === 4) jobs.push(job('new', 200, 'RUNNABLE')); if (op === 'job' && n > 6) Object.assign(jobs[1], { status: 'SUCCEEDED', started: 1000, stopped: 73000 }); });
  const mark = await batchMark(ask, { queue: 'q', name: 'load' }); assert.deepEqual(mark, { ok: true, after: 100 });
  const r = await go(ask, { after: mark.after, tell: (w) => told.push(w), seen: (x) => seen.add(x.now) });
  assert.deepEqual([r.ok, r.message, r.mark, told], [true, 'load-new succeeded after 1 min 12 s', 200, ['start']]);
  assert.ok(seen.has('waiting for you to start the job') && seen.has('load-new is runnable'), [...seen].join());
});

test('one that fails says why; a failed one isn\'t picked up again, one still going is', async () => {
  let r = await go(fake([job('a', 200, 'FAILED', { exitCode: 3, reason: 'Out of stock', kind: 'array', children: 2 })]).ask, { after: 100 });
  assert.equal(r.ok, false); assert.equal(r.message, 'load-a failed. Exit code 3. Out of stock. 1 of its 2 jobs failed. It was started before the steps above were done'); assert.equal(r.mark, 200);
  const ctrl = new AbortController(), going = fake([job('b', 200, 'RUNNING')], (n) => { if (n === 4) ctrl.abort('time'); });
  r = await go(going.ask, { after: 100, signal: ctrl.signal }); assert.deepEqual([r.ok, r.mark], [false, 100]); assert.match(r.message, /still running, and goes on in AWS/);
});

test('one already going counts only when nothing ran before it, and one that is over never does', async () => {
  const both = () => [job('over', 300, 'SUCCEEDED'), job('on', 200, 'RUNNING')];
  const jobs = both(), a = fake(jobs, (n, op) => { if (op === 'job') jobs[1].status = 'SUCCEEDED'; });
  assert.match((await go(a.ask, { after: 300, going: true })).message, /^load-on succeeded$/);
  const ctrl = new AbortController(), b = fake(both(), (n) => { if (n === 3) ctrl.abort('stop'); });
  assert.equal((await go(b.ask, { after: 300, signal: ctrl.signal })).message, 'No job was started'); assert.ok(!b.asked.includes('job'));
});

test('no answer for a while, and a sign-in that ends, are waited out; no permission is not', async () => {
  const told = [], jobs = [job('x', 200, 'SUCCEEDED')];
  const { ask } = fake(jobs, (n) => (n < 3 ? { ok: false, error: 'offline' } : n < 5 ? { ok: false, error: 'expired', signIn: true } : null));
  const r = await go(ask, { tell: (w) => told.push(w) }); assert.equal(r.ok, true); assert.deepEqual(told, ['signIn']);
  assert.ok(r.lines.some((l) => /Signed in to AWS again/.test(l.text)));
  assert.equal((await go(fake(jobs, () => ({ ok: false, error: 'expired', signIn: true })).ask, { patient: false })).message, 'expired');
  const no = fake(jobs, () => ({ ok: false, error: 'not allowed', denied: true })); assert.equal((await go(no.ask)).message, 'not allowed'); assert.equal(no.asked.length, 1);
  const never = fake(jobs, () => ({ ok: false, error: 'offline' })); assert.equal((await go(never.ask)).message, 'offline'); assert.equal(never.asked.length, 30);
});

test('through main/aws.js: the job, its log, and only reading', async () => {
  const cloud = await startAws(); cloud.state.lines = 5;
  try {
    const aws = createAws({ env: { AWS_CONFIG_FILE: '/none', AWS_SHARED_CREDENTIALS_FILE: '/none', AWS_ENDPOINT_URL: cloud.url }, wait: async () => {} }), at = { project: 'p', source: 'pasted', region: 'eu-west-1' };
    const ask = (op, a) => aws(op, { ...a, ...at }).then((r) => ({ ok: true, ...r }), (e) => ({ ok: false, error: e.message, signIn: e.signIn }));
    assert.equal((await batchMark(ask, { queue: 'nightly', name: 'orders' })).signIn, true);
    await aws('signIn', { ...at, text: PASTED });
    let looks = 0;
    const r = await waitForBatch({ ask, queue: 'nightly', name: 'orders-export-1', going: true, signal: new AbortController().signal, every: 5, seen: () => { if (++looks === 3) { cloud.state.fresh = ['ERROR late line']; cloud.state.running = false; } } });
    assert.equal(r.ok, true, r.message); assert.match(r.message, /^orders-export-1 succeeded after/);
    const text = r.lines.map((l) => l.text); assert.equal(text.filter((t) => t === 'line 4').length, 1, 'no line twice');
    assert.equal(r.lines.find((l) => l.text === 'ERROR late line')?.level, 'ERROR');
    assert.ok(cloud.calls.every((c) => !/submit|cancel|terminate/i.test(c.path + c.target)));
  } finally { await cloud.stop(); }
});

test('when AWS can\'t be asked, nothing is run', async () => {
  const steps = [newStep('script', { file: 'a.sh' }), newStep('batch', { jobName: 'x' }), newStep('script', { file: 'b.sh' })], ran = [];
  const { run } = await startRun({ pipelineId: 'p', name: 'P', steps, describe: () => ({}), exec: { run: async (s) => { ran.push(s.id); return { ok: true }; }, ready: async () => ({ id: steps[1].id, message: 'Sign in' }) } }).done.then((r) => ({ run: r }));
  assert.deepEqual([run.state, run.steps.map((s) => s.state).join(' '), run.steps[1].message, ran], ['failed', 'skipped failed skipped', 'Sign in', []]);
});

test('the step in words, in the setup file and on the page, also without a project', () => {
  Object.assign(DB, { projects: [], settings: { openTabs: [] } }); normalizeDB(DB);
  const p = addProject('Shop'), s = newStep('batch');
  assert.match(stepProblem(p, s), /name begins with/); s.jobName = 'load-*'; assert.match(stepProblem(p, s), /queue/);
  p.aws.queue = 'nightly'; assert.equal(stepProblem(p, s), ''); assert.equal(stepWhat(p, s), 'until load-* has succeeded, in nightly'); assert.equal(stepName(p, s), 'load-*');
  const step = { type: 'batch', queue: 'nightly', jobName: 'load-{{env}}', timeoutSec: 60 }, cfg = { version: 1, project: { name: 'Q' }, pipelines: [{ name: 'V', steps: [step] }] };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  assert.deepEqual(exportConfig(applyConfig(cfg, { codeFolder: '/w' }).project).config.pipelines[0].steps, [step]);
  S.projectId = null; const pl = newPipeline({ steps: [newStep('batch', { jobName: '<b>' })] }); general().pipelines.push(pl); S.tasks.id = pl.id; S.pipelines.open = new Set([pl.steps[0].id]);
  assert.match(tasksPageHtml(), new RegExp(`id="pls-${pl.steps[0].id}-queue"`)); assert.ok(!tasksPageHtml().includes('<b>"'));
  runs.set(pl.id, { run: { id: 'r', pipelineId: pl.id, name: 'V', startedAt: 1, state: 'running', steps: [{ id: pl.steps[0].id, kind: 'batch', name: 'load', state: 'running', startedAt: Date.now() - 125000, now: 'load-1 is running', job: 'job-1', message: '', lines: [] }] } });
  S.pipelines.tab = 'run'; const html = tasksPageHtml(); assert.match(html, /load-1 is running, 2 min 5 s/); assert.match(html, /data-action="pipeline-job" data-id="job-1"/);
});
