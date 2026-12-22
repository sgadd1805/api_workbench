// main/preflight.js: judging rules, what blocks, and that main/tasks.js won't start a guarded task without a pass.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const require = createRequire(import.meta.url);
const preflight = require('../main/preflight.js');
const tasks = require('../main/tasks.js');
const logs = require('../main/logs.js');
let pg, connection;
before(async () => { pg = await startPostgres(); connection = pg.connection; });
after(() => pg?.stop());

const res = (rows, columns = ['v'], truncated = false) => ({ rows, columns, truncated });
const ok = (rule, result, vars) => preflight.judge(rule, result, vars).ok;

test('equals and oneOf: every row must match', () => {
  assert.equal(ok({ op: 'equals', value: 'N' }, res([['N'], ['N']])), true);
  assert.equal(ok({ op: 'equals', value: 'N' }, res([['N'], ['Y']])), false);
  assert.equal(ok({ op: 'equals', value: 'N' }, res([[null]])), false);
  assert.equal(ok({ op: 'equals', value: 'N' }, res([['n']])), false);
  assert.equal(ok({ op: 'oneOf', value: 'A, B' }, res([['B'], ['A']])), true);
  assert.equal(preflight.judge({ op: 'equals', value: 'N' }, res([['N'], ['Y'], ['Y']])).found, 'N, Y');
});

test('limits: exactly one number, compared as numbers', () => {
  assert.equal(ok({ op: 'atMost', value: '100' }, res([['100']])), true);
  assert.equal(ok({ op: 'atMost', value: '100' }, res([['250']])), false);
  assert.equal(ok({ op: 'atMost', value: '9' }, res([['10']])), false, 'not compared as text');
  assert.equal(ok({ op: 'atMost', value: '9007199254740992' }, res([['9007199254740993']])), false, 'big numbers stay exact');
  assert.equal(ok({ op: 'atLeast', value: '1.5' }, res([['2']])), true);
  assert.equal(ok({ op: 'atMost', value: '{{limit}}' }, res([['5']]), { limit: '6' }), true);
});

test('what can\'t be judged throws instead of passing', () => {
  const bad = (rule, r, re) => assert.throws(() => preflight.judge(rule, r), re);
  bad({ op: 'equals', value: 'N' }, res([]), /no rows/);
  bad({ op: 'atMost', value: '5' }, res([]), /no rows/);
  bad({ op: 'atMost', value: '5' }, res([[null]]), /NULL, not a number/);
  bad({ op: 'atMost', value: '5' }, res([['']]), /not a number/);
  bad({ op: 'atMost', value: 'many' }, res([['5']]), /limit is "many"/);
  bad({ op: 'atMost', value: '5' }, res([['1'], ['2']]), /exactly one/);
  bad({ op: 'atMost', value: '' }, res([['1']]), /no value to compare/);
  bad({ op: 'atMost', value: '{{limit}}' }, res([['1']]), /\{\{limit\}\} has no value/);
  bad({ op: 'equals', value: 'N' }, res([['N']], ['v'], true), /too many rows/);
  bad({ op: 'equals', value: 'N', column: 'x' }, res([['N']]), /no column "x"/);
  bad({ op: 'equals', value: 'N', column: 'v' }, res([['N', 'N']], ['v', 'v']), /more than one column/);
  bad({ op: 'maybe', value: 'N' }, res([['N']]), /Unknown test/);
});

test('noRows, a named column, show', () => {
  assert.equal(ok({ op: 'noRows' }, res([])), true);
  assert.equal(ok({ op: 'noRows' }, res([['x']])), false);
  assert.equal(ok({ op: 'equals', value: 'N', column: 'VALUE' }, res([['send', 'N']], ['name', 'value'])), true);
  assert.equal(ok({ op: 'show' }, res([['x']])), true);
});

const RULES = {
  count: (value, extra) => ({ name: 'rows', sql: "select count(*) from job where status = 'N'", op: 'atMost', value, level: 'block', ...extra }),
  send: { name: 'send', sql: "select value from flag where name = 'send'", op: 'equals', value: 'N', level: 'block' },
  agree: { name: 'agree', sql: 'select name from flag group by name having count(distinct value) > 1', op: 'noRows', level: 'warn' },
  broken: { name: 'broken', sql: 'select nope', op: 'show', level: 'warn', allowOverride: true },
};
const pf = (...rules) => ({ id: 'pf1', name: 'Check', rules });
const evaluate = (...rules) => preflight.evaluate({ connection, preflight: pf(...rules) });

test('outcomes: pass, confirm (warning or an overridable limit), refused', async () => {
  assert.equal((await evaluate(RULES.count('2'), RULES.send)).outcome, 'pass');
  const warned = await evaluate(RULES.send, RULES.agree);
  assert.equal(warned.outcome, 'confirm');
  assert.deepEqual(warned.rules.map((r) => r.status), ['pass', 'warn']);
  assert.deepEqual(warned.rules[1].rows, [['beta']]);
  assert.equal((await evaluate(RULES.count('1', { allowOverride: true }))).outcome, 'confirm');
  assert.equal((await evaluate(RULES.count('1'))).outcome, 'refused');
  assert.equal((await evaluate(RULES.count('1', { allowOverride: true }), RULES.count('1'))).outcome, 'refused');
});

test('an error always refuses, even in a warning that may be overridden, and later rules still run', async () => {
  const r = await evaluate(RULES.broken, RULES.send);
  assert.equal(r.outcome, 'refused');
  assert.deepEqual(r.rules.map((x) => x.status), ['error', 'pass']);
});

test('no rules, no connection, a wrong schema, a deleted check: refused', async () => {
  assert.equal((await evaluate()).outcome, 'refused');
  assert.match((await preflight.evaluate({ connection: undefined, preflight: pf(RULES.send) })).error, /no database connection/);
  assert.match((await preflight.evaluate({ connection: { ...connection, schema: 'x' }, preflight: pf(RULES.send) })).error, /Schema x/);
  assert.equal((await preflight.evaluate({ connection, preflight: null })).outcome, 'refused');
});

// ---- the task runner
const guarded = (extra = {}) => ({ id: 'g1', name: 'Nightly job', command: 'echo ran', cwd: os.tmpdir(), env: [{ k: 'A', v: '1', on: true }], preflight: 'pf1', ...extra });
const check = (task, ...rules) => preflight.run({ connection, preflight: pf(...rules), vars: {}, task });
async function finished(id) { const t0 = Date.now(); while (!['stopped', 'failed'].includes(tasks.stateOf(id).state) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 30)); }

test('a guarded task starts only with a pass, and only once per pass', async () => {
  const task = guarded();
  const none = tasks.start(task);
  assert.deepEqual([none.ok, none.needsPreflight], [false, true]);
  assert.equal(tasks.start({ ...task, pass: { runId: 'made-up' } }).ok, false);
  const { runId, outcome } = await check(task, RULES.send);
  assert.equal(outcome, 'pass');
  assert.equal(tasks.start({ ...task, pass: { runId } }).ok, true);
  await finished('g1');
  assert.ok(logs.linesSince('g1').some((l) => /Preflight "Check" on testdb: passed/.test(l.text)));
  assert.equal(tasks.start({ ...task, pass: { runId } }).ok, false, 'used up');
});

test('restart needs a pass too, and leaves the running task alone without one', { skip: process.platform === 'win32' }, async () => {
  const task = guarded({ id: 'g2', command: 'sleep 20', shell: 'sh' });
  const { runId } = await check(task, RULES.send);
  assert.equal(tasks.start({ ...task, pass: { runId } }).ok, true);
  const { pid } = tasks.stateOf('g2');
  assert.equal((await tasks.restart(task)).ok, false);
  assert.equal(tasks.stateOf('g2').pid, pid, 'still the same process');
  const again = await check(task, RULES.send);
  assert.equal((await tasks.restart({ ...task, pass: { runId: again.runId } })).ok, true);
  assert.notEqual(tasks.stateOf('g2').pid, pid);
  tasks.stop('g2'); await finished('g2');
});

test('a pass is for the exact command, profile and environment checked', async () => {
  for (const change of [{ command: 'echo other' }, { profile: 'prod' }, { env: [{ k: 'A', v: '2', on: true }] }, { cwd: '/' }, { jvmOpts: '-Dx=1' }, { id: 'other' }, { preflight: 'pf2' }]) {
    const { runId } = await check(guarded(), RULES.send);
    assert.match(tasks.start({ ...guarded(change), pass: { runId } }).error, /settings changed/, JSON.stringify(change));
  }
});

test('a refused check gives no pass; a confirm needs the connection\'s name', async () => {
  const refused = await check(guarded(), RULES.count('1'));
  assert.equal(preflight.consume({ ...guarded(), pass: { runId: refused.runId, confirm: 'testdb' } }).ok, false);
  const { runId } = await check(guarded(), RULES.count('1', { allowOverride: true }));
  assert.match(preflight.consume({ ...guarded(), pass: { runId } }).error, /Type the connection's name, testdb/);
  assert.equal(preflight.consume({ ...guarded(), pass: { runId, confirm: 'TESTDB' } }).ok, false);
  const r = preflight.consume({ ...guarded(), pass: { runId, confirm: ' testdb ' } });
  assert.equal(r.ok, true); assert.match(r.note, /by override/);
});

test('a pass expires after two minutes', async () => {
  const { runId } = await check(guarded(), RULES.send);
  assert.equal(preflight.consume({ ...guarded(), pass: { runId } }, Date.now() + preflight.PASS_MS + 1000).ok, false);
});

test('an unguarded task starts as before', async () => {
  assert.equal(tasks.start({ id: 'g3', name: 'Plain', command: 'echo hi', cwd: os.tmpdir(), env: [] }).ok, true);
  await finished('g3');
});

test('checks and starts are recorded without values from the database', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pf-')), 'runs.json');
  preflight.setLogFile(file);
  try {
    const { runId } = await check(guarded(), { ...RULES.agree, name: 'agree' }, { name: 'who', sql: "select 'someone@example.com'", op: 'show' });
    preflight.consume({ ...guarded(), pass: { runId, confirm: 'testdb' } });
    const text = fs.readFileSync(file, 'utf8'), list = JSON.parse(text);
    assert.deepEqual(list.map((e) => e.event), ['checked', 'started with override']);
    assert.deepEqual(list[0].rules, [{ name: 'agree', status: 'warn' }, { name: 'who', status: 'show' }]);
    assert.ok(!text.includes('example.com'));
  } finally { preflight.setLogFile(null); }
});
