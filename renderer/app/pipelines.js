// Pipelines of a project: steps that run one after another (scripts, tests, requests, database queries, log watches, tasks), their shape
// and the order they run in. What each kind of step does is in actions/pipelines.js. No DOM: tests run it in plain Node.
//
// Project.pipelines: [{ id, name, label, tags (runnables.js), steps: [Step] }]
// Step: { id, kind, name, off, onFail: 'stop' | 'go' (go on, and the run still counts as failed), timeoutSec (0 = none), and by kind:
//   script:   file (relative to the code folder), args, cwd, shell ('' = bash, or Git Bash on Windows), and what it is given: env ('NAME=value'
//             lines, with {{variables}}), databaseId (a connection, as DB_… and PG… variables; '' = none), ask ('NAME, NAME': typed when the
//             run starts, never saved); and what else its result depends on: warnCodes ('1, 3': exit codes that pass with a warning),
//             failOn ('text, /regex/i': it fails when a line has one), mustSay (it fails unless its lines have each); and how it is confirmed:
//             confirm: ask before it runs (one that starts or stops work in AWS always asks, see confirmsWhy), realArg: the argument that makes it
//             real, or dryArg: the one that keeps it from being real. With either, its dry run comes first and is shown with the question;
//             totals ([Total]: numbers in its output that have to be within a limit, shared/jobtotals.js)
//   tests:    command, cwd
//   script and tests: onlyListed: they can reach only the addresses on the project's list (reach.js)
//   requests: folder: id of a folder of requests ('' = all of the project)
//   db:       databaseId ('' = the query's own), queryId, column, op, value (as a preflight rule, database.js)
//   compare:  of: 'tables' | 'queries', left, right (names of tables), queryId, otherId (saved queries), databaseId ('' = the first query's own),
//             keys, ignore ('a, b': columns that rows are matched by, and ones left out), where (tables: a condition on both), rows: how many
//             each should have ('' = any number but none)
//   logs:     sourceId (a task or a log source), mode: 'watch' (fails when a line matches, while later steps run) | 'wait' (until a line does)
//             watch: levels (ERROR and FATAL lines), patterns ('text, /regex/i'), until: id of the last step it covers ('' = the last one)
//             wait: text ('text' or '/regex/'), since: 'run' (lines since the run began count) | 'step'
//   task:     taskId, wait: 'ready' | 'end', stopAfter: stop it when the pipeline ends
//   batch:    queue ('' = the one of the AWS Batch page), jobName: what the job's name begins with, both with {{variables}}. Somebody else starts
//             the job: it is the newest one since the run began (batchwait.js)
//   preflight: preflightId: a check (database.js). A blocked one fails the step, also where a person could override it; warnings pass }
//
// Run: { id, pipelineId, name, startedAt, endedAt, state: 'running' | 'passed' | 'failed' | 'stopped' | 'interrupted' (only when read), steps:
//   [{ id, kind, name, what, warn: it passed with warnings, state: 'waiting' | 'running' | 'watching' | 'passed' | 'failed' | 'stopped' | 'skipped', message, startedAt, ms, lines, table,
//   checks: a script's PASS, WARN and FAIL lines (checkOf), checksCut: there were more
//   now: what a running one is at, in words, job: id of the AWS Batch job it follows or submitted, ask: it waits for a yes: { why, command, dry, code, job }
//   check: what a preflight step found (main/preflight.js), only while the app runs
//   net: what a limited one was refused (reach.js) }] }
import { S, uid, currentPlace } from './store.js';
import { OPS, needsValue, preflightProblem } from './database.js';
import { patternOf } from './logwatch.js';
import { totalsJudge, totalsProblem, foundText } from '../shared/jobtotals.js';
import { isCredentialName } from '../shared/redact.js';

export const SCRIPT_DEFAULTS = { env: '', databaseId: '', ask: '', warnCodes: '', failOn: '', mustSay: '', confirm: false, realArg: '', dryArg: '', totals: [], onlyListed: false };

export const KINDS = {
  script: { label: 'Shell script', icon: 'commands', hint: 'Run a .sh file with arguments', make: { file: '', args: '', cwd: '', shell: '', ...SCRIPT_DEFAULTS, timeoutSec: 600 } },
  tests: { label: 'Tests', icon: 'check', hint: 'Maven, Gradle or any test command', make: { command: '', cwd: '', onlyListed: false, timeoutSec: 1800 } },
  requests: { label: 'Requests', icon: 'requests', hint: 'Send a folder of requests and check them', make: { folder: '', timeoutSec: 600 } },
  db: { label: 'Database query', icon: 'database', hint: 'Run a saved query and check its result', make: { databaseId: '', queryId: '', column: '', op: 'atMost', value: '', timeoutSec: 30 } },
  compare: { label: 'Compare tables', icon: 'database', hint: 'Check that two tables or queries have the same rows', make: { of: 'tables', left: '', right: '', queryId: '', otherId: '', databaseId: '', keys: '', where: '', ignore: '', rows: '', timeoutSec: 60 } },
  logs: { label: 'Watch logs', icon: 'cloudlogs', hint: 'Fail on errors, or wait for a line', make: { sourceId: '', mode: 'watch', levels: true, patterns: '', until: '', text: '', since: 'run', timeoutSec: 120 } },
  task: { label: 'Start a task', icon: 'run', hint: 'Start a service and wait until it is ready', make: { taskId: '', wait: 'ready', stopAfter: false, timeoutSec: 180 } },
  batch: { label: 'AWS Batch job', icon: 'cloud', hint: 'You start it; wait until it has succeeded', make: { queue: '', jobName: '', timeoutSec: 14400 } },
  preflight: { label: 'Preflight', icon: 'database', hint: 'Go on only if a preflight check lets you: database and AWS rules', make: { preflightId: '', timeoutSec: 120 } },
};
export const newStep = (kind, f = {}) => ({ id: uid(), kind, name: '', off: false, onFail: 'stop', ...KINDS[kind].make, ...f });
export const newPipeline = (f = {}) => ({ id: uid(), name: 'New pipeline', label: '', tags: [], steps: [], ...f });
const words = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const NAME = /^[A-Za-z_]\w*$/;
export const askNames = (s) => [...new Set(words(s.ask))];
const envLines = (text) => String(text || '').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).map((x) => { const m = /^(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(x); return { text: x, name: m?.[1] || '', value: m?.[2] || '' }; });
export const isWatch = (s) => s.kind === 'logs' && s.mode === 'watch';

export const columnsOf = words;
const nameIn = (list, id) => list.find((x) => x.id === id)?.name || '';
// The names of what a Compare tables step compares
export const sidesOf = (p, s) => (s.of === 'queries' ? [nameIn(p.queries, s.queryId), nameIn(p.queries, s.otherId)] : [s.left.trim(), s.right.trim()]);
const sourceName = (p, id) => nameIn([...p.tasks, ...p.logSources], id);
const fileName = (f) => f.split(/[\\/]/).pop();
export const stepName = (p, s) => s.name || {
  script: () => fileName(s.file), tests: () => (s.command ? 'Tests' : ''), requests: () => nameIn(p.folders, s.folder) || 'All requests', db: () => nameIn(p.queries, s.queryId), compare: () => { const [a, b] = sidesOf(p, s); return a && b && `${a} and ${b}`; },
  logs: () => s.sourceId && (s.mode === 'watch' ? `Errors in ${sourceName(p, s.sourceId)}` : `A line in ${sourceName(p, s.sourceId)}`), task: () => nameIn(p.tasks, s.taskId), batch: () => s.jobName, preflight: () => nameIn(p.preflights, s.preflightId),
}[s.kind]() || 'New step';

const lineText = (s) => [...(s.levels ? ['errors'] : []), ...s.patterns.split(',').map((x) => x.trim()).filter(Boolean)].join(', ');
// What the step does, in a few words
export function stepWhat(p, s) {
  if (s.kind === 'script') return [s.file, s.args].filter(Boolean).join(' ');
  if (s.kind === 'tests') return s.command;
  if (s.kind === 'requests') { const f = p.folders.find((x) => x.id === s.folder), n = f ? f.requests.length : p.requests.length + p.folders.reduce((k, x) => k + x.requests.length, 0); return `${f ? `folder ${f.name}` : 'the whole project'}, ${n} request${n === 1 ? '' : 's'}`; }
  if (s.kind === 'db') return s.queryId ? `${s.column || (needsValue(s.op) ? 'first column' : nameIn(p.queries, s.queryId))} ${OPS.find(([op]) => op === s.op)?.[1] || s.op}${needsValue(s.op) ? ` ${s.value}` : ''}` : '';
  if (s.kind === 'compare') { const [a, b] = sidesOf(p, s); return a && b ? `${a} with ${b}${words(s.keys).length ? `, by ${words(s.keys).join(', ')}` : ''}` : ''; }
  if (s.kind === 'task') return s.taskId ? `${s.name ? `${nameIn(p.tasks, s.taskId)}, ` : ''}${s.wait === 'end' ? 'until it ends' : 'until it is ready'}` : '';
  if (s.kind === 'batch') return s.jobName ? `until ${s.jobName.replace(/\*$/, '')}* has succeeded, in ${s.queue || p.aws.queue || 'a queue'}` : '';
  if (s.kind === 'preflight') {
    const f = p.preflights.find((x) => x.id === s.preflightId), n = f?.rules.filter((r) => r.aws).length, count = (k, what) => k > 0 && `${k} ${what} rule${k === 1 ? '' : 's'}`;
    return f ? [s.name && f.name, count(f.rules.length - n, 'database'), count(n, 'AWS')].filter(Boolean).join(', ') : '';
  }
  const on = sourceName(p, s.sourceId); if (!on) return '';
  return s.mode === 'wait' ? `wait for "${s.text}" in ${on}` : `${lineText(s) || 'nothing'} in ${on}, ${s.until ? 'while the next steps run' : 'during all the steps below'}`;
}

// Why a step can't run yet, or ''
export function stepProblem(p, s, steps = []) {
  const gone = (list, id, what) => (!id ? `Choose ${what}` : list.some((x) => x.id === id) ? '' : `Choose ${what}: the one it had was deleted`);
  if (s.kind === 'script') {
    if (!s.file.trim()) return 'Choose the script';
    for (const l of envLines(s.env)) {
      if (!l.name) return `Write each variable as NAME=value: ${l.text.slice(0, 40)}`;
      if (isCredentialName(l.name) && l.value && !l.value.includes('{{')) return `${l.name} is a password: use a {{variable}}, or ask for it when it runs`;
    }
    if (askNames(s).some((n) => !NAME.test(n))) return 'Ask for: write names of variables, with commas between';
    if (words(s.warnCodes).some((c) => !/^\d+$/.test(c))) return 'Exit codes are numbers, with commas between';
    if ([s.realArg, s.dryArg].some((a) => a.trim() && !/^-{1,2}[A-Za-z][\w-]*(=[\w.-]+)?$/.test(a.trim()))) return 'For the dry run, write one argument, such as --yes or --dry-run';
    try { [...words(s.failOn), ...words(s.mustSay)].forEach(patternOf); } catch (err) { return err.message; }
    const why = totalsProblem(s.totals); if (why) return why;
    return s.databaseId ? gone(p.databases, s.databaseId, 'a database') : '';
  }
  if (s.kind === 'tests') return s.command.trim() ? '' : 'Enter the command that runs the tests';
  if (s.kind === 'requests') return s.folder ? gone(p.folders, s.folder, 'a folder') : p.requests.length || p.folders.some((f) => f.requests.length) ? '' : 'There are no requests here';
  if (s.kind === 'db') return gone(p.queries, s.queryId, 'a query') || gone(p.databases, s.databaseId || p.queries.find((q) => q.id === s.queryId).databaseId, 'a database') || (needsValue(s.op) && !String(s.value).trim() ? 'Enter the value to compare with' : '');
  if (s.kind === 'compare') {
    const queries = s.of === 'queries', [a, b] = sidesOf(p, s);
    const no = queries ? gone(p.queries, s.queryId, 'the first query') || gone(p.queries, s.otherId, 'the second query') : !a || !b ? 'Enter the names of two tables' : '';
    if (no) return no;
    if (queries ? s.queryId === s.otherId : a === b) return `Choose two different ${queries ? 'queries' : 'tables'}`;
    return gone(p.databases, s.databaseId || (queries ? p.queries.find((q) => q.id === s.queryId).databaseId : ''), 'a database') || (!words(s.keys).length ? 'Enter the columns that rows are matched by' : s.rows.trim() && !/^\d+$/.test(s.rows.trim()) ? 'The number of rows is a number' : '');
  }
  if (s.kind === 'task') return gone(p.tasks, s.taskId, 'a task');
  if (s.kind === 'batch') return !s.jobName.replace(/\*$/, '').trim() ? 'Enter what the job\'s name begins with' : s.queue.trim() || p.aws.queue ? '' : 'Enter the job queue';
  if (s.kind === 'preflight') return gone(p.preflights, s.preflightId, 'a check') || preflightProblem(p.preflights.find((x) => x.id === s.preflightId));
  const no = gone([...p.tasks, ...p.logSources], s.sourceId, 'a log'); if (no) return no;
  if (s.mode === 'wait') return s.text.trim() ? '' : 'Enter the text to wait for';
  if (!s.levels && !s.patterns.trim()) return 'Choose which lines count as a failure';
  if (steps.length && steps.at(-1) === s) return 'Put a step after it: it watches while later steps run';
  const last = steps.findIndex((x) => x.id === s.until);
  return s.until && last <= steps.indexOf(s) ? 'Choose a later step to watch until' : '';
}

// Runs the steps in order. steps: [Step] as they were when it began; from: the first one to run (log watches before it still cover the rest).
// describe(step) → { name, what }
// exec: { run(step, record, signal) → { ok, message, lines?, table?, checks? }, watch(step, record, signal) → the same once it ends: at its first
//   matching line, or ok when the signal says that its last step is over; settle() waits for lines still on their way;
//   ready() → null, or { id: a step, message } when that one can't work, so that nothing is started }
// run() also gets limit: { off(), on() }, which stops its time limit and starts it anew, for a step that waits for a person
// signal.reason: 'stop' (by the user), 'time' (the time limit), 'failed' (another step ended the run) or 'over' (a watch's last step ended)
// → { run, stop(), done: promise of the run }. changed() is called whenever something in it did.
export function startRun({ pipelineId, name, steps, from = 0, describe, exec, changed = () => {}, now = Date.now }) {
  const run = { id: uid(), pipelineId, name, startedAt: now(), endedAt: null, state: 'running',
    steps: steps.map((s) => ({ id: s.id, kind: s.kind, ...describe(s), state: 'waiting', message: '', startedAt: null, ms: null, lines: [], table: null })) };
  let current = null, ending = ''; // the running step's AbortController; why no further step starts
  const watches = new Map(); // index → { ctrl, last, over: promise }
  const end = (why) => { if (ending) return; ending = why; current?.abort(why); };

  const finish = (rec, state, res = {}) => { Object.assign(rec, { state, message: res.message || rec.message, ms: now() - rec.startedAt, ...(state === 'passed' && res.warn && { warn: true }), ...(res.lines && { lines: res.lines }), ...(res.table && { table: res.table }), ...(res.checks && { checks: res.checks }), ...(res.checksCut && { checksCut: true }), ...(res.check && { check: res.check }) }); changed(); };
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
    const limit = { off: () => clearTimeout(timer), on() { clearTimeout(timer); if (s.timeoutSec > 0) timer = setTimeout(() => ctrl.abort('time'), s.timeoutSec * 1000); } };
    limit.on();
    let res = await attempt(() => exec.run(s, rec, ctrl.signal, limit));
    limit.off(); current = null;
    const why = ctrl.signal.aborted ? ctrl.signal.reason : '';
    if (why && !res.ok) {
      if (why === 'time') res = { ...res, message: `${res.message && res.message !== 'Stopped' ? `${res.message}. ` : ''}It took longer than its limit of ${s.timeoutSec} s` };
      else return finish(rec, 'stopped', { ...res, message: why === 'stop' ? 'Stopped' : 'Stopped, as another step failed' });
    }
    finish(rec, res.ok ? 'passed' : 'failed', res);
    if (!res.ok && s.onFail === 'stop') end('failed');
  }

  async function all() {
    const no = await attempt(async () => exec.ready?.()), at = no ? run.steps.find((x) => x.id === no.id) || run.steps[from] : null;
    if (at && !ending) { at.startedAt = now(); finish(at, 'failed', no); ending = 'failed'; }
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i], rec = run.steps[i];
      const covers = isWatch(s) && (steps.findIndex((x) => x.id === s.until) >= from || !s.until);
      if (rec === at) continue;
      if (ending || s.off || (i < from && !covers)) { Object.assign(rec, { state: 'skipped', message: s.off ? 'Turned off' : '' }); changed(); } else if (isWatch(s)) watch(i); else await step(i);
      if (i >= from) await closeWatches(i);
    }
    await closeWatches(Infinity);
    run.endedAt = now();
    run.state = ending === 'stop' ? 'stopped' : run.steps.some((x) => x.state === 'failed') ? 'failed' : 'passed';
    run.warnings = run.steps.filter((x) => x.warn).length;
    changed();
    return run;
  }
  return { run, stop: () => end('stop'), done: Promise.resolve().then(all) };
}

// A line that says how a check went → { state: 'passed' | 'warned' | 'failed', name: what stands before the word, text } | { word, total: a line with a total } | null
const CHECK_STATES = { PASS: 'passed', WARN: 'warned', FAIL: 'failed' };
export function checkOf(line) {
  const total = /^\s*(PASS|WARN|FAIL)(?:ED|INGS?)?\s*[:=]\s*(\d+)(?:\s+(?:passed|warned|warnings?|failed|failures?|checks?))?\s*$/.exec(line);
  if (total) return { word: total[1], total: +total[2] };
  const m = /^\s*(?:\[(PASS|WARN|FAIL)(?:ED|ING)?\]|(PASS|WARN|FAIL)(?:ED|ING)?\s*:)/.exec(line);
  if (m) { const word = m[1] || m[2]; return { word, state: CHECK_STATES[word], name: '', text: line.slice(m[0].length).replace(/^[\s:–-]+/, '').trim().slice(0, 300) || word }; }
  const n = /^\s*([\w.-]+)\s+(PASS|FAIL)\s+(\S.*)/.exec(line);
  return n && { word: n[2], state: CHECK_STATES[n[2]], name: n[1], text: `${n[1]}: ${n[3].trim()}`.slice(0, 300) };
}
const MAX_CHECKS = 2000;

// What a script's output and exit code say. s: its step → { add(line), verdict(exitCode) → { ok, warn, message }, checks() → { checks, checksCut } }
// Counted are lines such as "PASS: …", "[WARN] …" and "health  FAIL  …"; lines that give totals ("WARN: 3 warned") count instead of them, and
// a line "RESULT: …" is quoted. "!! …" is a warning too. job() is the id of the AWS Batch job that it says it submitted, or ''.
const PLURAL = { PASS: () => 'passed', WARN: (n) => `warning${n === 1 ? '' : 's'}`, FAIL: () => 'failed' };
export function scriptResult(s) {
  const bad = words(s.failOn).map((x) => [x, patternOf(x)]), need = new Map(words(s.mustSay).map((x) => [x, patternOf(x)])), codes = words(s.warnCodes).map(Number), judge = totalsJudge(s.totals);
  let marked = 0; // warnings that no total counts
  const each = { PASS: 0, WARN: 0, FAIL: 0 }, sum = { PASS: 0, WARN: 0, FAIL: 0 }; let sums = false, said = '', hit = '', job = ''; const checks = []; let more = false;
  return {
    add({ text }) {
      if (/^[▶■] /.test(text)) return; // the app's own lines
      judge.add({ text });
      if (!hit) { const b = bad.find(([, re]) => re.test(text)); if (b) hit = `Its output has "${b[0]}": ${text.trim().slice(0, 300)}`; }
      for (const [x, re] of need) if (re.test(text)) need.delete(x);
      job ||= /\bjob_?id\b["']?\s*[=:]\s*["']?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\b/i.exec(text)?.[1] || '';
      if (/^\s*!!\s+\S/.test(text)) { each.WARN++; marked++; return; }
      const c = checkOf(text);
      if (c && 'total' in c) { sum[c.word] += c.total; sums = true; return; }
      if (c) { each[c.word]++; if (checks.length < MAX_CHECKS) checks.push({ state: c.state, name: c.name, text: c.text }); else more = true; }
      const r = /^\W*RESULT\s*:\s*(\S.*)$/.exec(text); if (r) said = r[1].trim().slice(0, 200);
    },
    job: () => job,
    checks: () => ({ checks, checksCut: more }),
    verdict(code) {
      const n = sums ? { ...sum, WARN: sum.WARN + marked } : each, counts = Object.entries(n).filter(([, k]) => k).map(([w, k]) => `${k} ${PLURAL[w](k)}`).join(', ');
      const warned = codes.includes(code), ran = code === 0 || warned, { totals, problem } = judge.result(), what = [counts, totals.map(foundText).join(', '), said].filter(Boolean).join('. ');
      if (hit) return { ok: false, message: hit };
      if (ran && need.size) return { ok: false, message: `It ended without the line "${[...need.keys()].join('", "')}"` };
      if (!ran) return { ok: false, message: [code == null ? 'It was ended or couldn\'t be started' : `Exit code ${code}`, what].filter(Boolean).join('. ') };
      if (problem) return { ok: false, message: problem[0].toUpperCase() + problem.slice(1) };
      return { ok: true, warn: warned || n.WARN > 0 || n.FAIL > 0, message: what || (warned ? `Exit code ${code}` : '') };
    },
  };
}

// Steps for a script that was just chosen. scan: what main/pipelines.js scanScript() read in it. One that works in phases (before|after)
// becomes a step for each. Its database comes from the only saved connection there is; without one, a password that the script
// would ask for is asked for when the run starts. One that waits, starts work in AWS, or cleans up at its end, gets no time limit.
export function stepsForScript(p, file, scan) {
  const f = scriptGiven(p, scan), phases = scan.choices.length > 1 && scan.choices.length < 5 ? scan.choices : [''];
  return phases.map((x) => newStep('script', { file, ...f, ...((scan.long || scan.does?.length) && { timeoutSec: 0 }), ...(x && { args: x, name: `${fileName(file)} ${x}` }) }));
}
const DB_NAMES = /^(DB|PG)_?(HOST|PORT|NAME|DATABASE|USER|PASSWORD|SCHEMA)$/;
export function scriptGiven(p, scan) {
  const databaseId = p.databases.length === 1 && scan.env.some((n) => DB_NAMES.test(n)) ? p.databases[0].id : '';
  return { databaseId, ask: !scan.asks ? '' : scan.secrets.filter((n) => !(databaseId && DB_NAMES.test(n))).join(', '), realArg: scan.real || '', dryArg: (!scan.real && scan.dry) || '', confirm: !!(scan.real || scan.does?.length || scan.writes?.length) };
}

// ---- a script that is run only after a person's yes
const word = (arg) => `(^|\\s)${arg.replace(/\./g, '\\.')}(?=\\s|$)`;
const has = (args, arg) => !!arg && new RegExp(word(arg)).test(args), without = (args, arg) => (arg ? args.replace(new RegExp(word(arg), 'g'), '') : args).trim();
export const DOES = { jobs: 'submits AWS Batch jobs', aws: 'starts or stops work in AWS' };
// A dry run is started without a question, so what the step says of one counts only when the script's own text bears it out: it has to handle that
// argument, and in a script that starts work in AWS it also has to be the one that goes by such a name (main/pipelines.js scanScript).
// name: 'real' or 'dry' → the argument, or ''
function knownArg(s, scan, name) {
  const arg = s[`${name}Arg`].trim(); if (!arg || !scan) return '';
  return (scan.does.length ? scan[name] === arg : scan.options.some((o) => o.name === arg && !o.value)) ? arg : '';
}
// Whether arguments are only words, so that one of them is sure to reach the script as itself: no quotes, and nothing else a shell reads
const plainArgs = (args) => /^[\w ./:,=@+-]*$/.test(args.replace(/\{\{[^{}]*\}\}/g, 'x')) && !/(^| )--(?= |$)/.test(args);
// Whether the word before a place in them takes it as its value
const taken = (args, scan) => { const last = args.trim().split(/ +/).pop(); return !!last && /^-/.test(last) && scan.options.find((o) => o.name === last)?.value !== false; };
// It is set to be a dry run, and is sure to be one
function onlyDry(s, scan) {
  const arg = knownArg(s.dryArg.trim() ? s : { ...s, dryArg: scan?.dry || '' }, scan, 'dry');
  if (!arg || !plainArgs(s.args) || !has(s.args, arg) || has(s.args, s.realArg.trim()) || has(s.args, scan.real)) return false;
  return !taken(s.args.slice(0, s.args.search(new RegExp(word(arg)))), scan);
}
// Why a script step asks before it runs, or ''. scan: what is in the script now, or null when it couldn't be read
export function confirmsWhy(s, scan) {
  if (onlyDry(s, scan)) return '';
  if (scan?.does.length) return `It ${scan.does.map((d) => DOES[d]).join(' and ')}`;
  if (scan?.real && has(s.args, scan.real)) return `${scan.real} makes it change things`;
  return s.confirm ? (scan?.writes.length ? 'It has SQL that changes data' : 'This step is set to ask first') : '';
}
// Its arguments → { dry: for a dry run, null when it isn't sure to be one, real }
export function argsOf(s, scan) {
  const real = s.realArg.trim();
  if (!plainArgs(s.args)) return { dry: null, real: !real || has(s.args, real) ? s.args : `${s.args} ${real}` };
  const knownReal = knownArg(s, scan, 'real'), knownDry = knownArg(s, scan, 'dry'), rest = without(without(s.args, real), knownDry);
  const sure = (knownReal || knownDry) && !(knownDry && taken(rest, scan)) && !(scan.real && has(rest, scan.real)) && (knownDry || !real || knownReal);
  return { dry: sure ? `${rest} ${knownDry}`.trim() : null, real: real || knownDry ? `${rest} ${real}`.trim() : s.args };
}

// What Postgres says when a script tries to change data over a saved connection, which is read-only
export const refusedWrite = (text) => /cannot execute ([A-Z][A-Z ]*?) in a read-only transaction/.exec(text)?.[1] || '';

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
export const stateWord = (r) => (r.state === 'passed' && (r.warn || r.warnings) ? 'passed with warnings' : STATE_WORDS[r.state]);
export const STATE_WORDS = { waiting: 'waiting', running: 'running', watching: 'watching', passed: 'passed', failed: 'failed', stopped: 'stopped', skipped: 'not run', interrupted: 'interrupted' };

// A finished run as Markdown
export function reportOf(run) {
  const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const bad = run.steps.filter((s) => s.state === 'failed' && s.lines?.length), fence = '```';
  return `# ${run.name}: ${stateWord(run)}\n\nStarted ${new Date(run.startedAt).toLocaleString()}${run.endedAt ? `, took ${duration(run.endedAt - run.startedAt)}` : ''}\n\n`
    + `| | Step | Kind | Result | Took | |\n|---|---|---|---|---|---|\n${run.steps.map((s, i) => `| ${i + 1} | ${cell(s.name)} | ${KINDS[s.kind].label} | ${stateWord(s)} | ${duration(s.ms)} | ${cell(s.message)} |`).join('\n')}\n`
    + bad.map((s) => `\n## ${s.name}\n\n${fence}\n${s.lines.slice(-100).map((l) => l.text.replace(/```/g, '` ` `')).join('\n')}\n${fence}\n`).join('');
}
