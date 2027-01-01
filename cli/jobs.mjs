// `api-workbench pipeline <name>` and `api-workbench task <name>`: run one as the app does, and say how it went for scripts and build
// servers. → exit code: 0 it passed (also with warnings), 1 it failed or was stopped, 2 it couldn't begin.
import { runPipeline, runTaskOnce } from '../renderer/app/actions/pipelines.js';
import { runs, lastRun, duration, stateWord } from '../renderer/app/pipelines.js';
import { logLines, taskInfo } from '../renderer/app/tasks.js';
import { triedOut } from '../renderer/app/reach.js';
import { SetupError, VAR_PREFIX, useEnv, applyOverrides } from './load.mjs';
import { findItem, usePasswords, useAwsSignIn, readQueryFiles, startPrograms, stopPrograms, cleaner, onInterrupt } from './app.mjs';
import { painter, writeFile, toJUnit, githubError } from './report.mjs';

const SHOWN = 30;      // lines of a failed step's output, without --verbose
const QUIET_MS = 5000; // a step that takes longer is named while it runs
const OVER = ['passed', 'failed', 'stopped', 'skipped'];

// What both need before they run: shows the warnings → { envName, tasks: main/tasks.js }
async function setUp(p, args, { warn, warnings, processEnv, cwd }) {
  const { env, warnings: more } = applyOverrides(p, useEnv(p, args.env), { vars: args.vars, network: args.network, processEnv, cwd });
  const all = [...warnings, ...more, ...usePasswords(p, processEnv)];
  useAwsSignIn(p, processEnv);
  const { tasks } = startPrograms((m) => warn(cleaner(processEnv)(m)));
  for (const w of [...all, ...await readQueryFiles(p)]) warn(w);
  return { envName: env?.name || '', tasks };
}

// Prints a log's lines, each once. print(line), and → how many it has printed
const printer = (print) => { let last = 0; return (lines) => { for (const l of lines) if (l.n > last) { last = l.n; print(l.text); } }; };

export async function runPipelineCommand(only, args, io) {
  const { stdout, processEnv, color } = io, { p, item: pl } = findItem('pipelines', 'pipeline', args.name, only);
  const { envName } = await setUp(p, args, io);
  // Recorded runs would go into the app's data.
  for (const t of p.tasks) t.record = false;
  const given = Object.fromEntries([...Object.entries(processEnv).filter(([k]) => k.startsWith(VAR_PREFIX)).map(([k, v]) => [k.slice(VAR_PREFIX.length), v]), ...args.vars]);
  const c = painter(color), line = (s = '') => stdout.write(`${s}\n`);
  line(c.bold(`Pipeline: ${pl.name}`) + (envName ? c.dim(` · environment ${envName}`) : ''));

  const named = new Set(), done = new Set(), outputs = [];
  const LABEL = { passed: ['PASS', 'green'], failed: ['FAIL', 'red'], stopped: ['STOP', 'yellow'], skipped: ['SKIP', 'dim'] };
  const tick = () => {
    const run = lastRun(pl.id); if (!run) return;
    const hide = cleaner(processEnv), title = (s, i) => `${i + 1}/${run.steps.length} ${hide(s.name)}`;
    run.steps.forEach((s, i) => {
      if (done.has(i) || s.state === 'waiting') return;
      const over = OVER.includes(s.state);
      if (!named.has(i) && s.state !== 'skipped' && (args.verbose || (!over && Date.now() - s.startedAt > QUIET_MS))) { named.add(i); line(c.dim(`RUN   ${title(s, i)}${s.what ? `  ${hide(s.what)}` : ''}`)); }
      if (args.verbose) (outputs[i] ||= printer((text) => line(c.dim(`      | ${hide(text)}`))))(s.lines || []);
      if (!over) return;
      done.add(i);
      const [label, tint] = s.warn ? ['WARN', 'yellow'] : LABEL[s.state], message = hide(s.message || '');
      line(`${c[tint](label)}  ${title(s, i)}${message ? `  ${message}` : ''}${s.ms == null ? '' : c.dim(`  ${duration(s.ms)}`)}`);
      if (s.state !== 'failed') return;
      if (!args.verbose) for (const l of (s.lines || []).slice(-SHOWN)) line(c.dim(`      | ${hide(l.text)}`));
      if (processEnv.GITHUB_ACTIONS === 'true') stdout.write(githubError(hide(`${pl.name}: ${s.name}`), message || 'Failed'));
    });
  };
  const timer = setInterval(tick, 250), off = onInterrupt(() => runs.get(pl.id)?.stop());
  let result;
  try { result = await runPipeline(p, pl, { unattended: true, given }); } finally { clearInterval(timer); await stopPrograms(); off(); }
  const hide = cleaner(processEnv), { run } = result;
  if (!run) throw new SetupError(hide(result.message));
  tick();
  const code = run.state === 'passed' ? 0 : 1, took = run.endedAt - run.startedAt;
  line(); line(c[code ? 'red' : 'green'](c.bold(`${pl.name}: ${stateWord(run)}`)) + c.dim(` (${duration(took)})`));

  const steps = run.steps.map(({ table: _rows, net, ...s }) => ({ kind: s.kind, name: hide(s.name), what: hide(s.what || ''), state: s.state, ...(s.warn && { warnings: true }), message: hide(s.message || ''), ...triedOut(net), ms: s.ms, lines: (s.lines || []).map((l) => hide(l.text)) }));
  if (args.json) writeFile(args.json, JSON.stringify({ pipeline: pl.name, project: p.name, environment: envName || null, startedAt: new Date(run.startedAt).toISOString(), ms: took, state: run.state, warnings: run.warnings || 0, exitCode: code, steps }, null, 2) + '\n');
  if (args.junit) {
    writeFile(args.junit, toJUnit(pl.name, steps.map((s, i) => ({ method: `${i + 1}.`, name: s.name, time: s.ms || 0, passed: s.state === 'passed', failures: [s.message || s.state, ...s.lines.slice(-SHOWN)], ...(s.state === 'skipped' && { skipped: s.message || 'not run' }) }))));
  }
  return code;
}

export async function runTaskCommand(only, args, io) {
  const { stdout, processEnv, color } = io, { p, item: t } = findItem('tasks', 'task', args.name, only);
  if (t.record) io.warnings.push(`"${t.name}" records its runs in the app. This run isn't recorded${t.snapshots ? ', and its snapshots aren\'t taken: see api-workbench snapshot' : ''}`);
  const { envName, tasks } = await setUp(p, args, io);
  const c = painter(color), line = (s = '') => stdout.write(`${s}\n`), print = printer((text) => line(cleaner(processEnv)(text)));
  t.record = false;
  line(c.bold(`Task: ${t.name}`) + (envName ? c.dim(` · environment ${envName}`) : ''));
  const started = Date.now(), timer = setInterval(() => { if (args.verbose) print(logLines(t.id)); }, 250), off = onInterrupt(() => tasks.stop(t.id));
  let r;
  try { r = await runTaskOnce(p, t); } finally { clearInterval(timer); await stopPrograms(); off(); }
  const hide = cleaner(processEnv), lines = logLines(t.id), code = r.state === 'passed' ? 0 : 1, message = hide(r.message || ''), ms = Date.now() - started;
  if (args.verbose) print(lines); else if (r.state === 'failed') print(lines.slice(-SHOWN));
  if (code && processEnv.GITHUB_ACTIONS === 'true') stdout.write(githubError(hide(t.name), message || r.state));
  line(c[code ? 'red' : 'green'](c.bold(`${t.name}: ${r.state}${message ? `. ${message}` : ''}`)) + c.dim(` (${duration(ms)})`));
  if (args.json) writeFile(args.json, JSON.stringify({ task: t.name, project: p.name, environment: envName || null, state: r.state, message, ...triedOut(taskInfo(t.id).net), ms, exitCode: code, lines: lines.map((l) => hide(l.text)) }, null, 2) + '\n');
  return code;
}
