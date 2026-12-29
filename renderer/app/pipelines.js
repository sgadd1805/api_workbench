// Pipelines of a project: steps that run one after another (scripts, tests, requests, database queries, log watches, tasks), their shape
// and the order they run in. What each kind of step does is in actions/pipelines.js. No DOM: tests run it in plain Node.
//
// Project.pipelines: [{ id, name, steps: [Step] }]
// Step: { id, kind, name, off, onFail: 'stop' | 'go' (go on, and the run still counts as failed), timeoutSec (0 = none), and by kind:
//   script:   file (relative to the code folder), args, cwd, shell ('' = bash, or Git Bash on Windows)
//   tests:    command, cwd
//   requests: folder: id of a folder of requests ('' = all of the project)
//   db:       databaseId ('' = the query's own), queryId, column, op, value (as a preflight rule, database.js)
//   logs:     sourceId (a task or a log source), mode: 'watch' (fails when a line matches, while later steps run) | 'wait' (until a line does)
//             watch: levels (ERROR and FATAL lines), patterns ('text, /regex/i'), until: id of the last step it covers ('' = the last one)
//             wait: text ('text' or '/regex/'), since: 'run' (lines since the run began count) | 'step'
//   task:     taskId, wait: 'ready' | 'end', stopAfter: stop it when the pipeline ends }
//
// Run: { id, pipelineId, name, startedAt, endedAt, state: 'running' | 'passed' | 'failed' | 'stopped' | 'interrupted' (only when read), steps:
//   [{ id, kind, name, what, state: 'waiting' | 'running' | 'watching' | 'passed' | 'failed' | 'stopped' | 'skipped', message, startedAt, ms, lines, table }] }
import { S, uid, currentPlace } from './store.js';
import { OPS, needsValue } from './database.js';

export const KINDS = {
  script: { label: 'Shell script', icon: 'commands', hint: 'Run a .sh file with arguments', make: { file: '', args: '', cwd: '', shell: '', timeoutSec: 600 } },
  tests: { label: 'Tests', icon: 'check', hint: 'Maven, Gradle or any test command', make: { command: '', cwd: '', timeoutSec: 1800 } },
  requests: { label: 'Requests', icon: 'requests', hint: 'Send a folder of requests and check them', make: { folder: '', timeoutSec: 600 } },
  db: { label: 'Database query', icon: 'database', hint: 'Run a saved query and check its result', make: { databaseId: '', queryId: '', column: '', op: 'atMost', value: '', timeoutSec: 30 } },
  logs: { label: 'Watch logs', icon: 'cloudlogs', hint: 'Fail on errors, or wait for a line', make: { sourceId: '', mode: 'watch', levels: true, patterns: '', until: '', text: '', since: 'run', timeoutSec: 120 } },
  task: { label: 'Start a task', icon: 'run', hint: 'Start a service and wait until it is ready', make: { taskId: '', wait: 'ready', stopAfter: false, timeoutSec: 180 } },
};
export const newStep = (kind, f = {}) => ({ id: uid(), kind, name: '', off: false, onFail: 'stop', ...KINDS[kind].make, ...f });
export const newPipeline = (f = {}) => ({ id: uid(), name: 'New pipeline', steps: [], ...f });
export const isWatch = (s) => s.kind === 'logs' && s.mode === 'watch';

const nameIn = (list, id) => list.find((x) => x.id === id)?.name || '';
const sourceName = (p, id) => nameIn([...p.tasks, ...p.logSources], id);
const fileName = (f) => f.split(/[\\/]/).pop();
export const stepName = (p, s) => s.name || {
  script: () => fileName(s.file), tests: () => (s.command ? 'Tests' : ''), requests: () => nameIn(p.folders, s.folder) || 'All requests', db: () => nameIn(p.queries, s.queryId),
  logs: () => s.sourceId && (s.mode === 'watch' ? `Errors in ${sourceName(p, s.sourceId)}` : `A line in ${sourceName(p, s.sourceId)}`), task: () => nameIn(p.tasks, s.taskId),
}[s.kind]() || 'New step';

const lineText = (s) => [...(s.levels ? ['errors'] : []), ...s.patterns.split(',').map((x) => x.trim()).filter(Boolean)].join(', ');
// What the step does, in a few words
export function stepWhat(p, s) {
  if (s.kind === 'script') return [s.file, s.args].filter(Boolean).join(' ');
  if (s.kind === 'tests') return s.command;
  if (s.kind === 'requests') { const f = p.folders.find((x) => x.id === s.folder), n = f ? f.requests.length : p.requests.length + p.folders.reduce((k, x) => k + x.requests.length, 0); return `${f ? `folder ${f.name}` : 'the whole project'}, ${n} request${n === 1 ? '' : 's'}`; }
  if (s.kind === 'db') return s.queryId ? `${s.column || (needsValue(s.op) ? 'first column' : nameIn(p.queries, s.queryId))} ${OPS.find(([op]) => op === s.op)?.[1] || s.op}${needsValue(s.op) ? ` ${s.value}` : ''}` : '';
  if (s.kind === 'task') return s.taskId ? `${s.name ? `${nameIn(p.tasks, s.taskId)}, ` : ''}${s.wait === 'end' ? 'until it ends' : 'until it is ready'}` : '';
  const on = sourceName(p, s.sourceId); if (!on) return '';
  return s.mode === 'wait' ? `wait for "${s.text}" in ${on}` : `${lineText(s) || 'nothing'} in ${on}, ${s.until ? 'while the next steps run' : 'during all the steps below'}`;
}

// Why a step can't run yet, or ''
export function stepProblem(p, s, steps = []) {
  const gone = (list, id, what) => (!id ? `Choose ${what}` : list.some((x) => x.id === id) ? '' : `Choose ${what}: the one it had was deleted`);
  if (s.kind === 'script') return s.file.trim() ? '' : 'Choose the script';
  if (s.kind === 'tests') return s.command.trim() ? '' : 'Enter the command that runs the tests';
  if (s.kind === 'requests') return s.folder ? gone(p.folders, s.folder, 'a folder') : p.requests.length || p.folders.some((f) => f.requests.length) ? '' : 'There are no requests here';
  if (s.kind === 'db') return gone(p.queries, s.queryId, 'a query') || gone(p.databases, s.databaseId || p.queries.find((q) => q.id === s.queryId).databaseId, 'a database') || (needsValue(s.op) && !String(s.value).trim() ? 'Enter the value to compare with' : '');
  if (s.kind === 'task') return gone(p.tasks, s.taskId, 'a task');
  const no = gone([...p.tasks, ...p.logSources], s.sourceId, 'a log'); if (no) return no;
  if (s.mode === 'wait') return s.text.trim() ? '' : 'Enter the text to wait for';
  if (!s.levels && !s.patterns.trim()) return 'Choose which lines count as a failure';
  if (steps.length && steps.at(-1) === s) return 'Put a step after it: it watches while later steps run';
  const last = steps.findIndex((x) => x.id === s.until);
  return s.until && last <= steps.indexOf(s) ? 'Choose a later step to watch until' : '';
}

// Runs the steps in order. steps: [Step] as they were when it began; from: the first one to run (log watches before it still cover the rest).
// describe(step) → { name, what }
// exec: { run(step, record, signal) → { ok, message, lines?, table? }, watch(step, record, signal) → the same once it ends: at its first
//   matching line, or ok when the signal says that its last step is over; settle() waits for lines still on their way }
// signal.reason: 'stop' (by the user), 'time' (the time limit), 'failed' (another step ended the run) or 'over' (a watch's last step ended)
// → { run, stop(), done: promise of the run }. changed() is called whenever something in it did.
export function startRun({ pipelineId, name, steps, from = 0, describe, exec, changed = () => {}, now = Date.now }) {
  const run = { id: uid(), pipelineId, name, startedAt: now(), endedAt: null, state: 'running',
    steps: steps.map((s) => ({ id: s.id, kind: s.kind, ...describe(s), state: 'waiting', message: '', startedAt: null, ms: null, lines: [], table: null })) };
  let current = null, ending = ''; // the running step's AbortController; why no further step starts
  const watches = new Map(); // index → { ctrl, last, over: promise }
  const end = (why) => { if (ending) return; ending = why; current?.abort(why); };

  const finish = (rec, state, res = {}) => { Object.assign(rec, { state, message: res.message || rec.message, ms: now() - rec.startedAt, ...(res.lines && { lines: res.lines }), ...(res.table && { table: res.table }) }); changed(); };
  const attempt = async (fn) => { try { return await fn(); } catch (err) { return { ok: false, message: err.message }; } };
  const begin = (rec, state) => { Object.assign(rec, { state, startedAt: now() }); changed(); };

  function watch(i) {
    const s = steps[i], rec = run.steps[i], ctrl = new AbortController(), until = steps.findIndex((x) => x.id === s.until);
    begin(rec, 'watching');
    const over = attempt(() => exec.watch(s, rec, ctrl.signal)).then((res) => {
      finish(rec, res.ok ? (ending === 'stop' ? 'stopped' : 'passed') : 'failed', res);
      if (!res.ok && s.onFail === 'stop') end('failed');
    });
    watches.set(i, { ctrl, over, last: until > i ? until : steps.length - 1 });
  }
  // The watches whose last step this was
  async function closeWatches(i) {
    const due = [...watches].filter(([, w]) => w.last <= i); if (!due.length) return;
    await exec.settle?.();
    for (const [k, w] of due) { w.ctrl.abort('over'); await w.over; watches.delete(k); }
  }

  async function step(i) {
    const s = steps[i], rec = run.steps[i]; let timer = 0;
    const ctrl = current = new AbortController();
    begin(rec, 'running');
    if (s.timeoutSec > 0) timer = setTimeout(() => ctrl.abort('time'), s.timeoutSec * 1000);
    let res = await attempt(() => exec.run(s, rec, ctrl.signal));
    clearTimeout(timer); current = null;
    const why = ctrl.signal.aborted ? ctrl.signal.reason : '';
    if (why && !res.ok) {
      if (why === 'time') res = { ...res, message: `${res.message && res.message !== 'Stopped' ? `${res.message}. ` : ''}It took longer than its limit of ${s.timeoutSec} s` };
      else return finish(rec, 'stopped', { ...res, message: why === 'stop' ? 'Stopped' : 'Stopped, as another step failed' });
    }
    finish(rec, res.ok ? 'passed' : 'failed', res);
    if (!res.ok && s.onFail === 'stop') end('failed');
  }

  async function all() {
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i], rec = run.steps[i];
      const covers = isWatch(s) && (steps.findIndex((x) => x.id === s.until) >= from || !s.until);
      if (ending || s.off || (i < from && !covers)) { Object.assign(rec, { state: 'skipped', message: s.off ? 'Turned off' : '' }); changed(); } else if (isWatch(s)) watch(i); else await step(i);
      if (i >= from) await closeWatches(i);
    }
    await closeWatches(Infinity);
    run.endedAt = now();
    run.state = ending === 'stop' ? 'stopped' : run.steps.some((x) => x.state === 'failed') ? 'failed' : 'passed';
    changed();
    return run;
  }
  return { run, stop: () => end('stop'), done: Promise.resolve().then(all) };
}

// How many tests ran, from the output of Maven, Gradle, Jest, Vitest, pytest or node:test → { total, failed } | null
export function testCounts(lines) {
  let total = 0, failed = 0, found = false;
  const add = (t, f) => { total += t; failed += f; found = true; }, last = (re) => { for (let i = lines.length - 1; i >= 0; i--) { const m = re.exec(lines[i].text); if (m) return m; } return null; };
  // Maven: a line per class, which says how long it took, and one per module, which doesn't
  for (const { text } of lines) { const m = /Tests run: (\d+), Failures: (\d+), Errors: (\d+)/.exec(text); if (m && !/Time elapsed/.test(text)) add(+m[1], +m[2] + +m[3]); }
  if (found) return { total, failed };
  for (const { text } of lines) { const m = /^\s*(\d+) tests? completed(?:, (\d+) failed)?/.exec(text); if (m) add(+m[1], +(m[2] || 0)); }
  if (found) return { total, failed };
  const js = last(/^\s*Tests:?\s+(?=.*\b(?:passed|failed)\b)(.*)/), py = last(/^=+ (.*\b(?:passed|failed)\b.*) in [\d.]+/), of = (s, w) => +(new RegExp(`(\\d+) ${w}`).exec(s)?.[1] || 0);
  const said = js?.[1] || py?.[1];
  if (said) return { total: of(said, 'passed') + of(said, 'failed'), failed: of(said, 'failed') };
  const pass = last(/^(?:#|ℹ) pass (\d+)/), fail = last(/^(?:#|ℹ) fail (\d+)/);
  return pass && fail ? { total: +pass[1] + +fail[1], failed: +fail[1] } : null;
}

export const runs = new Map(); // pipeline id → what startRun gave: the last run of each since the app started
const runListeners = new Set();
export const onRunChanged = (fn) => runListeners.add(fn);
export const runChanged = () => { for (const fn of runListeners) fn(); };
export const lastRun = (id) => runs.get(id)?.run || null;
export const selectedPipeline = () => currentPlace().pipelines.find((x) => x.id === S.tasks.id) || null;

const duration = (ms) => (ms == null ? '' : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
export { duration };
export const STATE_WORDS = { waiting: 'waiting', running: 'running', watching: 'watching', passed: 'passed', failed: 'failed', stopped: 'stopped', skipped: 'not run', interrupted: 'interrupted' };

// A finished run as Markdown
export function reportOf(run) {
  const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const bad = run.steps.filter((s) => s.state === 'failed' && s.lines?.length), fence = '```';
  return `# ${run.name}: ${STATE_WORDS[run.state]}\n\nStarted ${new Date(run.startedAt).toLocaleString()}${run.endedAt ? `, took ${duration(run.endedAt - run.startedAt)}` : ''}\n\n`
    + `| | Step | Kind | Result | Took | |\n|---|---|---|---|---|---|\n${run.steps.map((s, i) => `| ${i + 1} | ${cell(s.name)} | ${KINDS[s.kind].label} | ${STATE_WORDS[s.state]} | ${duration(s.ms)} | ${cell(s.message)} |`).join('\n')}\n`
    + bad.map((s) => `\n## ${s.name}\n\n${fence}\n${s.lines.slice(-100).map((l) => l.text.replace(/```/g, '` ` `')).join('\n')}\n${fence}\n`).join('');
}
