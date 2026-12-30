// Two runs of a pipeline against each other (renderer/app/pipelinecompare.js), how checks are kept (main/pipelines.js), and the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const main = createRequire(import.meta.url)('../main/pipelines.js');
globalThis.window = { electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: true }) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const { DB, S, normalizeDB, addProject, currentPlace } = await import('../renderer/app/store.js');
const { scriptResult, newPipeline, newStep, runs, reportOf } = await import('../renderer/app/pipelines.js');
const { compareRuns, compareReport, summaryOf } = await import('../renderer/app/pipelinecompare.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');

const lines = (text) => text.split('\n').map((x) => ({ level: '', text: x }));
const said = (text) => { const r = scriptResult(newStep('script')); for (const l of lines(text)) r.add(l); return r.checks(); };
const step = (id, f = {}) => ({ id, kind: 'script', name: id, state: 'passed', message: '', ms: 1000, lines: [], ...f });
const script = (id, text, f = {}) => step(id, { ...said(text), ...f });
const run = (steps, f = {}) => ({ id: 'r', pipelineId: 'p', name: 'P', startedAt: 1000, endedAt: 3000, state: 'passed', steps, ...f });
const of = (was, is) => compareRuns(run(was), run(is, { id: 'r2', startedAt: 9000, endedAt: 9900 }));
const rows = (c, g) => c.rows.filter((r) => !g || r.group === g).map((r) => [r.check, r.wasWord, r.isWord].join('|'));
const checks = (was, is, g) => rows(of([script('a', was)], [script('a', is)]), g);

test('steps: newly failing, warning, better, still, not run, new and deleted ones', () => {
  const c = of([step('a'), step('b'), step('c', { state: 'failed', message: 'no' }), step('d', { state: 'failed' }), step('e'), step('old')],
    [step('a', { state: 'failed', message: 'Exit code 1' }), step('b', { warn: true }), step('c'), step('d', { state: 'failed' }), step('e', { state: 'skipped' }), step('new')]);
  assert.deepEqual(c.rows.map((r) => [r.step, r.group]), [['a', 'fails'], ['b', 'warns'], ['c', 'better'], ['d', 'still'], ['e', 'notrun']]);
  assert.deepEqual([c.rows[0].isText, c.rows[2].wasText], ['Exit code 1', 'no']);
  assert.deepEqual(c.steps.slice(-2).map((s) => [s.step, s.wasWord, s.isWord]), [['new', 'not in it', 'passed'], ['old', 'passed', 'not in it']]);
  assert.equal(summaryOf(c).text, '1 step newly fails, 1 step newly warns, 1 step not run, 1 step still fails or warns, 1 step better');
  assert.equal(of([step('x', { name: 'Load' })], [step('y', { name: 'Load', state: 'failed' })]).rows[0].wasWord, 'passed', 'made again under the same name');
  assert.equal(of([step('a', { state: 'skipped' })], [step('a', { state: 'failed' })]).rows[0].wasWord, 'not run');
  assert.equal(of([step('a', { state: 'skipped' })], [step('a', { state: 'skipped' })]).rows.length, 0);
  assert.equal(summaryOf(of([step('a')], [step('a')])).text, 'nothing newly fails or warns');
});

test('checks: the same one is found though its result and its numbers differ', () => {
  assert.deepEqual(checks('PASS: orders exist\n[PASS] items', 'FAIL: orders exist\n[WARN] items'), ['orders exist|passed|failed', 'items|passed|warning']);
  assert.deepEqual(checks('PASS: 120 rows loaded on 2026-12-29', 'FAIL: 0 rows loaded on 2026-12-30'), ['0 rows loaded on 2026-12-30|passed|failed']);
  assert.deepEqual(checks('PASS: orders: all present', 'FAIL: orders: 3 missing'), ['orders: 3 missing|passed|failed']);
  assert.deepEqual(checks('health  PASS  HTTP 200', 'health  FAIL  no answer'), ['health: no answer|passed|failed']);
  assert.deepEqual(checks('FAIL: a\nWARN: b\nFAIL: c', 'PASS: a\nWARN: b\nWARN: c'), ['a|failed|passed', 'b|warning|warning', 'c|failed|warning']);
  assert.deepEqual(checks('FAIL: a\nWARN: b\nFAIL: c', 'PASS: a\nWARN: b\nWARN: c', 'better').length, 2);
  assert.deepEqual(checks('PASS: a', 'PASS: a\nPASS: b'), [], 'a new one that passes is no news');
});

test('checks: none is taken for another', () => {
  // Order 3 isn't order 1 or 2: it is new, and those two weren't reported
  assert.deepEqual(checks('PASS: order 1\nPASS: order 2', 'FAIL: order 3'), ['order 3|not reported|failed', 'order 1|passed|not reported', 'order 2|passed|not reported']);
  assert.deepEqual(checks('PASS: batch 1 ok\nPASS: batch 2 ok', 'PASS: batch 1 ok\nFAIL: batch 2 ok'), ['batch 2 ok|passed|failed']);
  assert.deepEqual(checks('PASS: ok\nPASS: ok\nFAIL: ok', 'FAIL: ok\nPASS: ok'), ['ok|failed|failed', 'ok|passed|not reported'], 'the same words several times');
  // A step that was stopped says nothing of the checks it didn't get to
  assert.deepEqual(rows(of([script('a', 'PASS: x\nPASS: y')], [script('a', 'FAIL: x', { state: 'stopped' })])), ['|passed|stopped', 'x|passed|failed']);
});

test('requests and tests are compared by name; runs kept before checks were are read from their lines', () => {
  const req = (text, state = 'passed') => step('r', { kind: 'requests', state, lines: lines(text) });
  assert.deepEqual(rows(of([req('✓ GET List orders  200  12 ms\n✓ GET One  200  9 ms')], [req('✗ GET List orders  500  80 ms\n    Status is 500\n✓ GET One  200  7 ms', 'failed')])).slice(1), ['GET List orders|passed|failed']);
  const t = (text, state = 'failed') => step('t', { kind: 'tests', state, lines: lines(text) }), a = '[ERROR]   OrderTest.adds:12 expected 1', b = '[ERROR]   OrderTest.removes:20 boom';
  assert.deepEqual(rows(of([t('', 'passed')], [t(a)])).slice(1), ['OrderTest.adds|didn\'t fail|failed']);
  const c = of([t(a)], [t(b)]); assert.deepEqual([rows(c, 'fails'), rows(c, 'better')], [['OrderTest.removes|didn\'t fail|failed'], ['OrderTest.adds|failed|doesn\'t fail']]);
  assert.deepEqual(rows(of([t(a)], [t('COMPILATION ERROR')])), ['|failed|failed'], 'a build that broke doesn\'t mean that the test passes');
  assert.deepEqual(rows(of([step('a', { lines: lines('PASS: x') })], [step('a', { lines: lines('FAIL: x') })])), ['x|passed|failed']);
  const many = lines(Array(1000).fill('PASS: x').join('\n')), cut = of([step('a', { lines: lines('PASS: early\nPASS: x') })], [step('a', { lines: many })]);
  assert.deepEqual([rows(cut), cut.notes.length], [[], 1], 'checks that may only be missing from what is kept');
});

test('checks are kept with a run, without secrets, though its lines are not all kept', async () => {
  const sealed = { ready: async () => {}, active: () => false };
  main.setStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-')), vault: sealed, secrets: async () => ['s3cr3t-value'] });
  const all = `FAIL: early s3cr3t-value\n${Array(1500).fill('log').join('\n')}\nPASS: late`;
  await main.save(run([script('a', all, { lines: lines(all) })]));
  const [s] = (await main.open('p', 'r')).steps;
  assert.equal(s.lines.length, 1000); assert.deepEqual(s.checks.map((c) => c.state), ['failed', 'passed']); assert.ok(!JSON.stringify(s).includes('s3cr3t-value'));
});

test('the page: what changed since the run before, the comparison, and its report, also without a project', () => {
  for (const own of [true, false]) {
    Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB);
    S.projectId = own ? addProject('Shop').id : null;
    const pl = newPipeline({ name: 'Check', steps: [newStep('script', { file: 'a.sh' })] }); currentPlace().pipelines.push(pl); S.tasks.id = pl.id;
    const was = run([script('<i>a', 'PASS: <b>rows: 4')]), now = run([script('<i>a', 'FAIL: <b>rows: 0 | 1', { state: 'failed', message: 'Exit code 1' })], { id: 'r2', state: 'failed', startedAt: 9000, endedAt: 9500 });
    runs.set(pl.id, { run: now }); Object.assign(S.pipelines, { tab: 'run', earlier: null, cmp: { for: 'r2', runs: [was], other: 'r', open: false, error: '', result: compareRuns(was, now) } });
    let html = tasksPageHtml();
    assert.match(html, /1 step and 1 check newly fail<\/span>/); assert.match(html, /id="pl-run"/);
    S.pipelines.cmp.open = true; html = tasksPageHtml();
    assert.ok(!html.includes('id="pl-run"') && !/<b>rows|<i>a/.test(html)); assert.match(html, /Newly fails \(2\)/); assert.match(html, /id="pl-compare"/); assert.match(html, /the run before/);
    S.pipelines.cmp.for = 'another'; assert.ok(tasksPageHtml().includes('id="pl-run"'), 'another run\'s comparison doesn\'t show');
    const md = reportOf(now) + compareReport(compareRuns(was, now)); assert.match(md, /### Newly fails \(2\)/); assert.match(md, /rows: 0 \\\| 1 \| passed: <b>rows: 4 \| failed \|/);
  }
});
