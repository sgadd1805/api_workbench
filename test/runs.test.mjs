// main/runs.js with main/tasks.js: what a recorded run keeps, that a job doesn't start without its snapshot, and comparing runs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startPostgres } from './fixtures/postgres.mjs';

const require = createRequire(import.meta.url);
const runs = require('../main/runs.js');
const tasks = require('../main/tasks.js');
const snaps = require('../main/dbsnapshots.js');
const preflight = require('../main/preflight.js');
const { headState } = require('../main/git.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-')), dir = path.join(root, 'job-runs'), work = path.join(root, 'work');
fs.mkdirSync(work);
const plain = { ready: async () => {}, active: () => false };
const sealed = { ready: async () => {}, active: () => true, encrypt: async (s) => Buffer.from(s).toString('base64'), decrypt: async (s) => Buffer.from(s, 'base64').toString() };
const useStore = (extra = {}) => { const vault = extra.vault || plain; runs.setStore({ dir, vault, secrets: async () => ['known-secret-1'], git: headState, changed: () => {}, ...extra }); snaps.setStore({ dir: path.join(root, 'snaps'), vault }); };
let pg;
before(async () => { pg = await startPostgres(); useStore(); });
after(() => pg?.stop());

const set = { id: 'set1', name: 'Jobs', queries: [{ id: 'q1', name: 'Jobs', sql: 'select id, status from job', keys: ['id'], ignore: [] }] };
// A job as a script file, so one command line works in every shell.
let n = 0;
function job(code, extra = {}) {
  const id = `job${++n}`; fs.writeFileSync(path.join(work, `${id}.js`), code);
  return { id, name: `Job ${n}`, command: `node ${id}.js`, cwd: work, env: [], record: true, ...extra };
}
const withRows = () => ({ snapshots: 'set1', recording: { connection: pg.connection, set, vars: {} } });
const until = async (ok, what) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > 10000) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 20)); } };
async function finish(id) { await until(() => ['stopped', 'failed'].includes(tasks.stateOf(id).state), id); await runs.whenSettled(id); return runs.list([id])[0]; }
async function record(def) { const r = await tasks.launch(def); assert.equal(r.ok, true, r.error); return finish(def.id); }
// Holds a job until the test has changed the database, as the job itself would.
const HOLD = "const fs = require('fs'); console.log('working'); const t = setInterval(() => { if (fs.existsSync(process.argv[1] + '.go')) { clearInterval(t); console.log('done'); } }, 20);";
async function recordChanging(def, sql) {
  assert.equal((await tasks.launch(def)).ok, true);
  await pg.admin(sql);
  fs.writeFileSync(path.join(work, `${def.id}.js.go`), '');
  return finish(def.id);
}

test('a recorded log is scanned for its errors, also when it is encrypted', async () => {
  useStore({ vault: sealed });
  try {
    const def = job("for (const id of [1, 2]) { console.log(`ERROR Order ${id} failed`); console.log('java.io.IOException: gone'); console.log('\\tat com.example.Job.run(Job.java:1)'); } console.log('INFO end')"), x = await record(def);
    const r = await runs.scan(def.id, x.id, { idPattern: 'Order (\\d+)' });
    assert.deepEqual([r.matched, r.damaged, r.groups.map((g) => [g.type, g.where, g.count, g.ids])], [2, 0, [['java.io.IOException', 'com.example.Job.run', 2, ['1', '2']]]]);
    await assert.rejects(runs.scan(def.id, x.id, { idPattern: '(' }), /regular expression/);
  } finally { useStore(); }
});

test('keeps the settings, the whole log with its last line, the error count and the exit code', async () => {
  const def = job("console.log('INFO start'); console.log('ERROR boom'); console.log('\\tat a.b.C(C.java:1)'); process.stdout.write('no newline'); process.exitCode = 3", { profile: 'new', env: [{ k: 'MODE', v: 'true', on: true }, { k: 'OFF', v: 'x', on: false }] });
  const x = await record(def);
  assert.deepEqual([x.state, x.exitCode, x.errors, x.setId, x.pending], ['failed', 3, 1, null, false]);
  assert.ok(x.endedAt >= x.startedAt);
  const run = await runs.open(def.id, x.id);
  assert.deepEqual([run.settings.command, run.settings.profile, run.settings.env, run.settings.git], [def.command, 'new', { MODE: 'true' }, null]);
  const { lines, damaged } = await runs.readLog(def.id, x.id);
  const text = lines.map((l) => l.text);
  assert.match(text[0], /^▶ node/); assert.deepEqual(text.slice(1, 5), ['INFO start', 'ERROR boom', '\tat a.b.C(C.java:1)', 'no newline']); assert.match(text.at(-1), /■ exited with code 3/);
  assert.equal(lines.length, x.lines); assert.equal(damaged, 0);
  if (process.platform !== 'win32') for (const f of fs.readdirSync(path.join(dir, def.id))) assert.equal(fs.statSync(path.join(dir, def.id, f)).mode & 0o777, 0o600);
});

test('a log is filtered like the live one: whole entries, by text or level', async () => {
  const def = job("console.log('INFO one'); console.log('ERROR two'); console.log('\\tat x.Needle(N.java)'); console.log('WARN three')");
  const x = await record(def);
  const read = async (o) => { const r = await runs.readLog(def.id, x.id, o); return [r.lines.map((l) => l.text.trim()), r.matched]; };
  assert.deepEqual(await read({ filter: 'needle' }), [['ERROR two', 'at x.Needle(N.java)'], 1]);
  assert.deepEqual(await read({ level: 'WARN' }), [['ERROR two', 'at x.Needle(N.java)', 'WARN three'], 2]);
  assert.deepEqual(await read({ filter: 'absent' }), [[], 0]);
});

test('secrets are removed from the command, variables and log', async () => {
  const def = job("console.log('login known-secret-1 ' + process.env.DB_PASSWORD); console.log('-----BEGIN PRIVATE KEY-----'); console.log('MIIabc'); console.log('-----END PRIVATE KEY-----'); console.log('after')",
    { jvmOpts: '-Dspring.datasource.password=jvmsecret -Dx=1', env: [{ k: 'DB_PASSWORD', v: 'hunter2222', on: true }] });
  def.command += ' --db-password cmdsecret --size 5';
  const x = await record(def);
  const disk = fs.readdirSync(path.join(dir, def.id)).map((f) => fs.readFileSync(path.join(dir, def.id, f), 'utf8')).join('');
  for (const s of ['known-secret-1', 'hunter2222', 'jvmsecret', 'cmdsecret', 'MIIabc']) assert.ok(!disk.includes(s), s);
  const run = await runs.open(def.id, x.id);
  assert.match(run.settings.command, /--db-password \[REDACTED\] --size 5$/); assert.match(run.settings.jvmOpts, /-Dx=1$/);
  assert.ok((await runs.readLog(def.id, x.id)).lines.some((l) => l.text === 'after'));
});

test('snapshots before and after show what the job changed', async () => {
  const def = job(HOLD, withRows());
  const x = await recordChanging(def, "update aw_test.job set status = 'P' where id = 1");
  assert.deepEqual([x.state, x.pending, x.afterFailed], ['finished', false, false]);
  const r = await runs.changes(def.id, x.id);
  assert.deepEqual(r.queries[0].changed, [{ key: ['1'], cells: [{ column: 'status', before: 'N', after: 'P' }] }]);
  await pg.admin("update aw_test.job set status = 'N' where id = 1");
  assert.equal(snaps.list('set1').length, 2);
  runs.remove(def.id, x.id);
  assert.deepEqual([snaps.list('set1'), runs.list([def.id])], [[], []], 'its snapshots go with it');
});

test('without its snapshot, or a place to record, the job does not start', async () => {
  const mark = path.join(work, 'ran'), code = `require('fs').writeFileSync(${JSON.stringify(mark)}, '')`;
  const refused = async (extra, re) => { const def = job(code, extra); const r = await tasks.launch(def); assert.equal(r.ok, false); assert.match(r.error, re); assert.equal(tasks.stateOf(def.id).state, 'stopped'); useStore(); assert.deepEqual(runs.list([def.id]), []); };
  await refused({ snapshots: 'set1', recording: null }, /snapshot set was deleted/);
  await refused({ snapshots: 'set1', recording: { connection: { ...pg.connection, schema: 'nope' }, set, vars: {} } }, /not started: the snapshot before it failed/);
  const file = path.join(root, 'a-file'); fs.writeFileSync(file, '');
  useStore({ dir: file });
  await refused(withRows(), /can't be recorded/);
  assert.equal(snaps.list('set1').length, 0, 'no snapshot left behind');
  await refused({ ...withRows(), cwd: path.join(root, 'gone') }, /Folder not found/);
  assert.equal(snaps.list('set1').length, 0);
  assert.equal(fs.existsSync(mark), false);
});

test('a job that ends is kept even if the snapshot after it fails', async () => {
  const def = job(HOLD, withRows());
  assert.equal((await tasks.launch(def)).ok, true);
  def.recording.connection.schema = 'gone'; // the def is this process's own copy in the app
  fs.writeFileSync(path.join(work, `${def.id}.js.go`), '');
  const x = await finish(def.id);
  assert.deepEqual([x.state, x.exitCode, x.after, x.afterFailed, x.pending], ['finished', 0, null, true, false]);
  assert.match((await runs.open(def.id, x.id)).notes[0], /snapshot after the run failed/);
  await assert.rejects(runs.changes(def.id, x.id), /no snapshot after it/);
  pg.connection.schema = 'aw_test';
  runs.remove(def.id, x.id);
});

test('a guarded task: no pass, no snapshot; with one it is recorded with its result', async () => {
  const def = job('', { ...withRows(), preflight: 'pf1' });
  assert.equal((await tasks.launch(def)).needsPreflight, true);
  assert.equal(snaps.list('set1').length, 0);
  const { runId } = await preflight.run({ connection: pg.connection, preflight: { id: 'pf1', name: 'Check', rules: [{ name: 'one', sql: 'select 1', op: 'equals', value: '1', level: 'block' }] }, task: def });
  const x = await record({ ...def, pass: { runId } });
  assert.match((await runs.open(def.id, x.id)).settings.preflight, /"Check" on testdb: passed/);
  runs.remove(def.id, x.id);
});

test('stopping: recorded as stopped; two starts at once run the job once', async () => {
  const def = job('setInterval(() => {}, 1000)');
  const both = await Promise.all([tasks.launch(def), tasks.launch(def)]);
  assert.deepEqual(both.map((r) => r.ok), [true, false]);
  assert.equal(runs.list([def.id])[0].state, 'running');
  assert.throws(() => runs.remove(def.id, runs.list([def.id])[0].id), /still going/);
  tasks.stop(def.id);
  assert.equal((await finish(def.id)).state, 'stopped');
});

test('stop while the first snapshot is taken: the job never starts', async () => {
  const def = job('', withRows());
  const started = tasks.launch(def);
  assert.equal(tasks.stateOf(def.id).preparing, true);
  tasks.stop(def.id);
  assert.match((await started).error, /canceled/);
  assert.deepEqual([runs.list([def.id]), snaps.list('set1')], [[], []]);
});

test('restart waits for the last run and its snapshot', async () => {
  const def = job(HOLD, withRows());
  assert.equal((await tasks.launch(def)).ok, true);
  assert.equal((await tasks.launch(def, { again: true })).ok, true);
  const [second, first] = runs.list([def.id]);
  assert.deepEqual([first.state, !!first.after, second.state], ['stopped', true, 'running']);
  assert.ok(first.endedAt <= second.startedAt);
  tasks.stop(def.id); await finish(def.id);
  for (const x of runs.list([def.id])) runs.remove(def.id, x.id);
});

test('two runs with paired queries: the old one after one run against the new one after the other', async () => {
  const pair = { ...set, queries: [{ id: 'o', name: 'Old', sql: 'select id, status from job', keys: ['id'], ignore: [], other: { id: 'n', name: 'New', sql: 'select id, note as status from job' } }] };
  const def = job(HOLD, { ...withRows(), recording: { ...withRows().recording, set: pair } }), ref = (x) => ({ taskId: def.id, id: x.id });
  const a = await recordChanging(def, "update aw_test.job set status = 'old1' where id = 1"), b = await recordChanging(def, "update aw_test.job set status = 'old2' where id = 1");
  const cell = async (pairs) => { const r = await runs.compare(ref(a), ref(b), { pairs }); return [r.pairs, r.rows.queries.map((q) => q.name).join(), r.rows.queries[0].changed.find((x) => x.key[0] === '1')?.cells[0].before]; };
  assert.deepEqual(await cell(), ['forward', 'Old → New', 'old1']);
  assert.deepEqual(await cell('reverse'), ['reverse', 'Old → New', 'old2']);
  assert.deepEqual(await cell(''), ['', 'Old,New', 'old1']);
  assert.deepEqual((await runs.changes(def.id, a.id)).queries.map((q) => [q.name, q.status]), [['Old', 'different'], ['New', 'same']], 'one run: what it changed in each');
  await pg.admin("update aw_test.job set status = 'N' where id = 1");
  for (const x of [a, b]) runs.remove(def.id, x.id);
});

test('two runs compared: settings, results and the rows each left; different starting rows are pointed out', async () => {
  const first = job(HOLD, { ...withRows(), profile: 'old' }), second = job(HOLD, { ...withRows(), profile: 'new', env: [{ k: 'MODE', v: 'true', on: true }] });
  const reset = () => pg.admin("update aw_test.job set status = 'N' where id < 3");
  const a = await recordChanging(first, "update aw_test.job set status = 'P' where id < 3"); await reset();
  const b = await recordChanging(second, "update aw_test.job set status = 'P' where id < 2"); await reset();
  const ref = (d, x) => ({ taskId: d.id, id: x.id });
  const r = await runs.compare(ref(second, b), ref(first, a));
  assert.equal(r.first.id, a.id, 'the earlier run comes first');
  const seen = Object.fromEntries(r.settings.map((s) => [s.name, [s.first, s.second]]));
  assert.deepEqual([seen['Spring profile'], seen.MODE, seen.Result], [['old', 'new'], ['(not set)', 'true'], undefined]);
  assert.deepEqual(r.rows.queries[0].changed, [{ key: ['2'], cells: [{ column: 'status', before: 'P', after: 'N' }] }]);
  assert.deepEqual(r.rows.warnings, []);
  await pg.admin("update aw_test.job set status = 'X' where id = 3");
  const c = await recordChanging(first, 'select 1'); // its .go file is there already, so it ends by itself
  assert.match((await runs.compare(ref(first, a), ref(first, c))).rows.warnings[0], /started from different rows/);
  const bare = job(''), d = await record(bare);
  assert.match((await runs.compare(ref(first, a), ref(bare, d))).rowsError, /second run has no snapshot/);
  await assert.rejects(runs.compare(ref(first, a), ref(first, a)), /two different runs/);
  for (const [t, x] of [[first, a], [second, b], [first, c]]) runs.remove(t.id, x.id);
});

test('cut short: a run the app did not see end is interrupted, never finished', async () => {
  const def = job('console.log(1)'), x = await record(def), file = path.join(dir, def.id, `${x.id}.json`);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...saved, state: 'running', endedAt: null, exitCode: null }));
  assert.equal(runs.list([def.id])[0].state, 'interrupted');
  fs.writeFileSync(file, JSON.stringify({ ...saved, setId: 'set1', pending: true }));
  const y = await runs.open(def.id, x.id);
  assert.deepEqual([y.pending, y.afterFailed], [false, true]); assert.match(y.notes[0], /app closed/);
  fs.appendFileSync(path.join(dir, def.id, `${x.id}.log`), '[[1,"IN');
  const log = await runs.readLog(def.id, x.id);
  assert.equal(log.damaged, 1); assert.ok(log.lines.some((l) => l.text === '1'), 'the rest still reads');
});

test('encrypted on disk when the app encrypts its secrets', async () => {
  useStore({ vault: sealed });
  const def = job("console.log('customer 12345')", { profile: 'secret-profile' }), x = await record(def);
  const disk = fs.readdirSync(path.join(dir, def.id)).map((f) => fs.readFileSync(path.join(dir, def.id, f), 'utf8')).join('');
  assert.ok(!/customer|secret-profile/.test(disk));
  assert.ok((await runs.readLog(def.id, x.id)).lines.some((l) => l.text === 'customer 12345'));
  useStore({ vault: { ...sealed, decrypt: async () => { throw new Error('x'); } } });
  await assert.rejects(runs.open(def.id, x.id), /another computer/);
  useStore();
});

test('a very long log keeps its start and its end, and says so', async () => {
  const limit = runs.LIMITS.log, tail = runs.LIMITS.tail;
  Object.assign(runs.LIMITS, { log: 200, tail: 5 });
  try {
    const def = job("for (let i = 0; i < 500; i++) console.log('line ' + i)"), x = await record(def);
    const text = (await runs.readLog(def.id, x.id)).lines.map((l) => l.text);
    assert.ok(text.includes('line 0') && text.includes('line 499')); assert.ok(text.some((t) => /lines not kept/.test(t))); assert.ok(text.length < 60);
    assert.match(text.at(-1), /exited/);
    const gone = Number(/… (\d+) lines not kept/.exec(text.join('\n'))[1]);
    assert.equal(gone + text.length - 1, x.lines, 'every line is kept or counted');
  } finally { Object.assign(runs.LIMITS, { log: limit, tail }); }
});

test('the code\'s commit and uncommitted files are kept', async () => {
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'feature'); fs.writeFileSync(path.join(repo, 'a'), '1'); git('add', '.'); git('commit', '-qm', 'x'); fs.writeFileSync(path.join(repo, 'b'), '2');
  assert.deepEqual(await headState(repo), { commit: git('rev-parse', 'HEAD'), branch: 'feature', changes: 1 });
  assert.equal(await headState(root), null);
});

test('ids can\'t lead outside the folder', async () => {
  for (const id of ['../x', 'a/b', '..', '']) { assert.throws(() => runs.remove('job1', id), /Bad run id/); assert.throws(() => runs.remove(id, 'a'), /Bad run id/); await assert.rejects(runs.open(id, 'a'), /Bad run id/); }
});
