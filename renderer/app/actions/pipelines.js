// Pipelines on the Tasks page (pipelines.js has their shape and runs the steps in order; views/pipelines.js draws them): editing them, and
// what each kind of step does. Scripts and tests run as a task does (main/pipelines.js, main/tasks.js), so Stop ends all they started.
import { loadKept } from '../retention.js';
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace, places, choosePlace, folder, allRequests, findReq, GENERAL, uid, viewOpen } from '../store.js';
import { showing } from '../groups.js';
import { endedWhy as exited, taskInfo, taskState, taskDef, startDef, sourceDef, logLines, onTasksChanged } from '../tasks.js';
import { connectionDef, preflightDef, needsValue, ruleLines, awsPlace } from '../database.js';
import { activeVars, resolve } from '../vars.js';
import { awsState, signInOf } from '../aws.js';
import { batchMark, waitForBatch } from '../batchwait.js';
import { inEnv } from '../envview.js';
import { patternOf } from '../logwatch.js';
import { foundText } from '../../shared/jobtotals.js';
import { isCredentialName } from '../../shared/redact.js';
import { parseTags } from '../../shared/notesview.js';
import { runCollection } from '../runner.js';
import { limitNew, networkFor, triedText } from '../reach.js';
import { send, newSendId, cancelSend } from '../http.js';
import { attachValidation } from '../verify.js';
import { recordHistory } from '../history.js';
import { undoable } from '../undo.js';
import { openModal } from '../modal.js';
import { renderPage, renderSideView } from '../views/index.js';
import { refreshTaskLists } from '../views/tasks.js';
import { openMenu } from '../views/menu.js';
import { refreshRun, refreshChips, runShown, takesText } from '../views/pipelines.js';
import { columnsOf, sidesOf, scriptResult, refusedWrite, scriptGiven, confirmsWhy, argsOf, stepsForScript, askNames, stateWord, KINDS, runs, lastRun, selectedPipeline, newPipeline, newStep, stepName, stepWhat, stepProblem, startRun, testCounts, reportOf, duration, isWatch, runChanged } from '../pipelines.js';
import { compareRuns, compareReport } from '../pipelinecompare.js';
import { setPage } from './core.js';
import { showView } from './panel.js';
import { signInForRun } from './tokens.js';
import { ask as askAws, awsActions } from './aws.js';
import { closeToScript } from '../jobschedules.js';
import { currentSql, readFilesOf } from './queryfiles.js';

const api = () => window.electronAPI;
const P = () => S.pipelines;
const isAbs = (f) => /^([/\\]|[A-Za-z]:|~([/\\]|$))/.test(f);
const inCode = (p, path) => (!path || isAbs(path) || !p.codeFolder ? path || p.codeFolder || '' : `${p.codeFolder.replace(/[/\\]$/, '')}/${path}`);
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

const running = () => [...runs.values()].find((r) => r.run.state === 'running') || null;

// ---- what the steps do

const SETTLE = 250;    // the page gets log lines in batches, a moment after they were written
const KEPT_LINES = 1000;

// Resolves once ready() gives something, asked at every change of a task or a log; null when the signal ends it first.
export function until(ready, signal) {
  return new Promise((resolve) => {
    let off = () => {};
    const over = (x) => { off(); clearInterval(timer); signal.removeEventListener('abort', gone); resolve(x); };
    const gone = () => over(null), look = () => { const x = ready(); if (x) over(x); };
    const timer = setInterval(look, 1000);
    off = onTasksChanged(look); signal.addEventListener('abort', gone);
    if (signal.aborted) gone(); else look();
  });
}
// What starts a task without anyone there: its preflight check is run as Start does, and one that asks for a person's confirmation doesn't
// pass here. → { def } | { problem }
export async function checkedDef(p, t) {
  const def = startDef(p, t); if (!t.preflight) return { def };
  const f = p.preflights.find((x) => x.id === t.preflight); if (!f) return { problem: `${t.name}'s preflight check was deleted` };
  const r = await api().preflightRun({ id: uid(), connection: connectionDef(p, f.databaseId), preflight: preflightDef(p, f.id), vars: activeVars(p), task: taskDef(p, t) });
  if (r.outcome !== 'pass') return { problem: `The preflight check "${f.name}" didn't pass${r.error ? `: ${r.error}` : `: ${r.rules.filter((x) => !['pass', 'show'].includes(x.status)).map((x) => `${x.name}: ${x.found}`).join('; ')}`}` };
  return { def: { ...def, pass: { runId: r.runId, confirm: '' } } };
}
const linesAfter = (id, n) => logLines(id).filter((l) => l.n > n);

// → exec for startRun(), with prepare() and cleanup() around it. p: the project (or none's); steps: those that will run
// asked: { NAME: value } typed for this run. before: the last run, which one that begins at a 'batch' step goes on from. person: somebody pressed
// Run on this page and can say yes to a step that asks. tell(text, asks): says something on screen; asks: a step waits for a yes
function executor(p, steps, { asked = {}, before = null, person = false, tell = () => {} } = {}) {
  const batch = new Map(), firstOne = steps.find((s) => !isWatch(s)); // batch: step id → { queue, name, after }
  const askBatch = (op, args) => askAws(p, awsState(p.id), op, args), awsPage = () => { choosePlace(p); awsActions['open-aws'](); };
  const marks = new Map(), problems = new Map(), missing = new Set(), started = [], toStop = new Set(); // marks: log id → the last line before the run
  const sources = [...new Set(steps.filter((s) => s.kind === 'logs' && !s.off).map((s) => s.sourceId))];
  const source = (id) => p.logSources.find((x) => x.id === id);
  const nameOf = (id) => (source(id) || p.tasks.find((t) => t.id === id))?.name || 'the log';
  const markNow = async (id) => (await api().logsLines(id, 0)).at(-1)?.n || 0;

  // Runs a program and waits for its end. onLine gets each of its lines, also those no longer kept. earlier: lines to show before its own.
  // It gives true to end the program. → { info, lines }
  async function program(def, rec, signal, onLine = () => {}, earlier = []) {
    const id = `step-${uid()}`;
    let over = null, seen = 0;
    const all = () => [...earlier, ...logLines(id)].slice(-KEPT_LINES);
    const look = () => { for (const l of linesAfter(id, seen)) { seen = l.n; if (onLine(l) === true) halt(); } };
    const ended = new Promise((r) => { over = r; });
    const off = onTasksChanged((what) => {
      if (what.log === id) { look(); rec.lines = all(); refreshSoon(); }
      if (what.task === id && taskInfo(id).net) { rec.net = taskInfo(id).net; refreshSoon(); }
      if (what.task === id && ['stopped', 'failed'].includes(taskState(id))) over();
    });
    const halt = () => api().taskStop(id);
    try {
      const r = await api().pipelineStepStart({ ...def, id, name: rec.name, cwd: inCode(p, def.cwd), base: p.codeFolder || '', vars: activeVars(p) });
      if (!r.ok) return { error: r.error };
      if (signal.aborted) halt(); else signal.addEventListener('abort', halt);
      await ended; await wait(SETTLE); look();
      return { info: taskInfo(id), lines: all() };
    } finally {
      off(); signal.removeEventListener('abort', halt);
      api().logsClear(id); logLines(id).length = 0;
    }
  }

  const own = (text) => ({ n: 0, at: Date.now(), level: '', text: `■ ${text}` }); // a line of the app's own
  // Does the script's dry run if it is sure to have one (argsOf), shows what that said, and waits for a yes → { ok, lines, message }
  async function confirmed(s, scan, why, def, rec, signal, limit) {
    const { dry, real } = argsOf(s, scan); let lines = [], code = null;
    if (dry !== null) {
      rec.now = 'dry run';
      const r = await program({ ...def, args: dry }, rec, signal);
      if (r.error) return { ok: false, lines, message: r.error };
      lines = r.lines; code = r.info.exitCode;
      if (signal.aborted) return { ok: false, lines, message: 'Its dry run was ended, and nothing was run for real' };
      if (r.info.problem) return { ok: false, lines, message: r.info.problem };
    }
    const was = before?.steps.find((x) => x.id === s.id);
    limit.off();
    Object.assign(rec, { now: 'waiting for your yes', ask: { why, command: `${s.file} ${real}`.trim(), dry: dry !== null, code, job: was?.job && was.state !== 'passed' ? was.job : '' } }); refreshSoon();
    // Whether AWS starts the same job soon is asked meanwhile; the answer isn't waited for. Without AWS set up there is nobody to ask.
    const { ask } = rec; if (scan?.does.includes('jobs') && p.aws.source) { ask.close = null; closeToScript(p, scan.jobs).then((c) => { ask.close = c; if (rec.ask === ask) refreshSoon(); }); }
    tell(`${rec.name} waits for your yes before it runs`, true);
    const yes = await new Promise((resolve) => { const no = () => resolve(false); if (signal.aborted) { no(); return; } signal.addEventListener('abort', no, { once: true }); waiting = { ask: rec.ask, yes: () => resolve(true) }; });
    waiting = null; Object.assign(rec, { ask: null, now: '' }); limit.on(); refreshSoon();
    return yes ? { ok: true, lines: [...lines, own(`You said yes at ${new Date().toLocaleTimeString()}, so it runs for real`)], message: '' } : { ok: false, lines: [...lines, own('It wasn\'t run for real')], message: 'Stopped' };
  }

  const RUN = {
    async script(s, rec, signal, limit) {
      const result = scriptResult(s), names = askNames(s), scan = await scanOf(p, s.file), why = confirmsWhy(s, scan); let refused = '';
      // Without its change, the rest of the script would work on data that isn't as it expects: it is ended there.
      const line = (l) => { result.add(l); rec.job = result.job(); if (!s.databaseId || refused) return false; refused = refusedWrite(l.text); return !!refused; };
      const def = { kind: 'script', network: networkFor(p, s), file: s.file, args: s.args, cwd: s.cwd, shell: s.shell, env: s.env, connection: s.databaseId ? connectionDef(p, s.databaseId) : null,
        asked: Object.fromEntries(names.map((n) => [n, asked[n] ?? ''])) };
      let earlier = [];
      if (why) {
        if (!person) return { ok: false, message: onlyByHand(why) };
        const c = await confirmed(s, scan, why, def, rec, signal, limit); if (!c.ok) return c;
        earlier = c.lines;
      }
      const r = await program({ ...def, args: why ? argsOf(s, scan).real : s.args }, rec, signal, line, earlier);
      if (r.error) return { ok: false, lines: earlier, message: r.error };
      if (refused) return { ok: false, lines: r.lines, message: `It was ended at its first change to the database (${refused}). A saved connection only reads` };
      if (signal.aborted && rec.job) r.lines.push(own(`The AWS Batch job ${rec.job} isn't ended with the script: it goes on in AWS`));
      if (r.info.problem) return { ok: false, lines: r.lines, message: r.info.problem };
      const v = { ...result.verdict(r.info.exitCode), ...result.checks() }; if (v.ok || signal.aborted) return { ...v, lines: r.lines };
      const has = (re) => r.lines.some((l) => re.test(l.text));
      const hint = r.lines.some((l) => /\\r|\r/.test(l.text) && /command not found|syntax error|invalid option/.test(l.text)) ? 'The script has Windows line endings (CRLF): save it with LF'
        : has(/declare: -A: invalid option/) ? 'It needs bash 4 or newer, and macOS comes with 3.2: install a newer one, for example with "brew install bash"'
          : has(/\[@\]: unbound variable/) ? 'It needs bash 4.4 or newer, and macOS comes with 3.2: install a newer one, for example with "brew install bash"'
            : r.lines.length < 20 && !/\d (?:passed|warnings?|failed)\b/.test(v.message) && scan?.asks ? 'If it asks for something it wasn\'t given, give it as an argument or a variable: nothing can be typed into a step' : '';
      return { ...v, lines: r.lines, message: [v.message, hint].filter(Boolean).join('. ') };
    },
    async tests(s, rec, signal) {
      const r = await program({ kind: 'tests', network: networkFor(p, s), command: s.command, cwd: s.cwd, mavenSettings: taskDef(p, { mavenSettings: '', env: [], cwd: '' }).mavenSettings }, rec, signal);
      if (r.error) return { ok: false, message: r.error };
      if (r.info.problem) return { ok: false, lines: r.lines, message: r.info.problem };
      const ok = r.info.exitCode === 0, n = testCounts(r.lines), tests = (k) => `${k} test${k === 1 ? '' : 's'}`;
      return { ok, lines: r.lines, message: ok ? (n ? `${tests(n.total)} passed` : '') : n?.failed ? `${n.failed} of ${tests(n.total)} failed` : exited(r.info) };
    },
    async requests(s, rec, signal) {
      const list = s.folder ? folder(p, s.folder)?.requests || [] : allRequests(p), locs = list.map((r) => findReq(r.id)).filter(Boolean).map((loc) => ({ ...loc, p }));
      if (!locs.length) return { ok: false, message: 'There are no requests in it' };
      if (!(await signInForRun(locs))) return { ok: false, message: 'The sign-in for these requests didn\'t finish' };
      let sending = null; const halt = () => { if (sending) cancelSend(sending); };
      signal.addEventListener('abort', halt);
      const lines = [], add = (text, level = '', cont = false) => lines.push({ n: lines.length + 1, at: Date.now(), text, level, cont });
      const results = await runCollection(locs, async (loc, vars) => {
        const res = await attachValidation(loc, await send(loc, sending = newSendId(), { vars }));
        sending = null; recordHistory(loc, res, { envId: loc.p.activeEnv });
        return res;
      }, { shouldStop: () => signal.aborted }, (r) => {
        add(`${r.passed ? '✓' : '✗'} ${r.method} ${r.name}  ${r.status ?? 'no answer'}  ${r.time} ms`, r.passed ? '' : 'ERROR');
        for (const f of r.failures) add(`    ${f}`, 'ERROR', true);
        rec.lines = lines; refreshSoon();
      });
      signal.removeEventListener('abort', halt);
      if (signal.aborted) return { ok: false, lines, message: 'Stopped' };
      const bad = results.filter((r) => !r.passed).length, all = `${results.length} request${results.length === 1 ? '' : 's'}`;
      return { ok: !bad, lines, message: bad ? `${bad} of ${all} failed` : `${all} passed` };
    },
    // Judged as a rule of a preflight check is (main/preflight.js); main/db.js only reads.
    async db(s, _rec, signal) {
      const q = p.queries.find((x) => x.id === s.queryId), connection = q && connectionDef(p, s.databaseId || q.databaseId);
      if (!connection) return { ok: false, message: 'Its query or its connection was deleted' };
      const id = uid(), halt = () => api().dbCancel(id), sql = await currentSql(p, q, connection.id);
      signal.addEventListener('abort', halt);
      const r = await api().preflightRun({ id, connection, vars: activeVars(p), preflight: { id: s.id, name: q.name, rules: [{ name: q.name, sql, column: s.column, op: s.op, value: s.value, level: 'block' }] } });
      signal.removeEventListener('abort', halt);
      const x = r.rules?.[0]; if (!x) return { ok: false, message: r.error || 'The query couldn\'t be run' };
      const ok = x.status === 'pass' || x.status === 'show', col = s.column || 'The value', judged = x.status !== 'error' && needsValue(s.op);
      const message = !judged ? x.found : ok ? `${col} is ${x.found.replace(/ \(.*\)$/, '')}` : `${col} is ${x.found.replace(/ \(.*\)$/, '')}, but should be ${{ atMost: 'at most ', atLeast: 'at least ', oneOf: 'one of ' }[s.op] || ''}${s.value}`;
      return { ok, message, table: { sql, connection: connection.name, columns: x.columns || null, rows: x.rows || [], more: !!x.more } };
    },
    // main/dbsnapshots.js reads both at one moment and compares them.
    async compare(s, _rec, signal) {
      const queries = s.of === 'queries', byId = (x) => p.queries.find((q) => q.id === x), [a, b] = sidesOf(p, s);
      const connection = connectionDef(p, s.databaseId || (queries ? byId(s.queryId)?.databaseId : '')); if (!connection) return { ok: false, message: 'Its connection was deleted' };
      const id = uid(), halt = () => api().dbCancel(id), side = async (name, q) => ({ name, ...(queries && { sql: await currentSql(p, byId(q), connection.id) }) });
      const left = await side(a, s.queryId), right = await side(b, s.otherId); if (signal.aborted) return { ok: false, message: 'Stopped' };
      signal.addEventListener('abort', halt);
      const r = await api().dbCompareTables({ id, connection, left, right, keys: columnsOf(s.keys), ignore: columnsOf(s.ignore), where: queries ? '' : s.where, rows: s.rows, vars: activeVars(p) });
      signal.removeEventListener('abort', halt);
      return r.ok ? { ok: r.same, message: r.message, table: { ...r.table, connection: connection.name } } : { ok: false, message: r.error };
    },
    async logs(s, rec, signal) {
      if (problems.has(s.sourceId)) return { ok: false, message: problems.get(s.sourceId) };
      let test; try { test = patternOf(s.text.trim()); } catch (err) { return { ok: false, message: err.message }; }
      const from = s.since === 'step' ? logLines(s.sourceId).at(-1)?.n || marks.get(s.sourceId) || 0 : marks.get(s.sourceId) || 0, src = source(s.sourceId);
      let seen = from, late = 0;
      const found = await until(() => {
        const lines = linesAfter(s.sourceId, seen), hit = lines.find((l) => test.test(l.text));
        if (lines.length) { seen = lines.at(-1).n; rec.lines = linesAfter(s.sourceId, from).slice(-KEPT_LINES); refreshSoon(); }
        if (hit) return { hit };
        // Its last lines can come a moment after its end
        if (src ? src.running : !['stopped', 'failed'].includes(taskState(s.sourceId))) { late = 0; return null; }
        late ||= Date.now(); return Date.now() - late > 900 ? { ended: true } : null;
      }, signal);
      const lines = linesAfter(s.sourceId, from).slice(-KEPT_LINES);
      if (found?.hit) return { ok: true, lines, message: 'Found' };
      if (found?.ended) return { ok: false, lines, message: src ? `${src.name} is no longer followed, and the line hadn't come` : `${nameOf(s.sourceId)} isn't running, and the line hadn't come` };
      return { ok: false, lines, message: missing.has(s.sourceId) && !lines.length ? `File not found: ${src?.path}` : signal.reason === 'time' ? 'The line didn\'t come' : 'Stopped' };
    },
    // The rules are judged by main/preflight.js. Nobody is asked to override here: what blocks ends the step.
    async preflight(s, _rec, signal) {
      const f = p.preflights.find((x) => x.id === s.preflightId); if (!f) return { ok: false, message: 'Its preflight check was deleted' };
      const id = uid(), gone = new Promise((r) => { signal.addEventListener('abort', () => { api().dbCancel(id); r(null); }, { once: true }); });
      const r = await Promise.race([(async () => { await readFilesOf(p, f.rules.map((x) => x.queryId)); return api().preflightRun({ id, connection: connectionDef(p, f.databaseId), preflight: preflightDef(p, f.id), vars: activeVars(p) }); })(), gone]);
      if (!r) return { ok: false, message: 'Stopped' };
      if (r.error) return { ok: false, message: r.error };
      const at = (...states) => r.rules.filter((x) => states.includes(x.status)), bad = at('block', 'error'), warned = at('warn');
      const places = [r.identity && `${r.identity.database} · ${r.identity.schema} · user ${r.identity.user}`, r.aws?.identity && awsPlace(r.aws.identity)].filter(Boolean);
      const lines = [...places.map((text) => ({ text, level: '' })), ...ruleLines(r.rules)].map((l, i) => ({ n: i + 1, at: Date.now(), cont: false, ...l }));
      const said = (bad.length ? bad : warned).map((x) => `${x.name}: ${x.found}`).join('; ');
      return { ok: !bad.length, warn: !!warned.length, lines, check: r, message: bad.length ? `Blocked. ${said}` : said || 'All rules passed' };
    },
    async task(s, rec, signal) {
      const t = p.tasks.find((x) => x.id === s.taskId); if (!t) return { ok: false, message: 'Its task was deleted' };
      const up = ['starting', 'ready'].includes(taskState(t.id));
      if (up && s.wait === 'end') return { ok: false, message: `${t.name} is already running` };
      const from = await markNow(t.id), lines = () => linesAfter(t.id, from).slice(-KEPT_LINES);
      const off = onTasksChanged((what) => { if (what.log === t.id) rec.lines = lines(); else if (what.task === t.id && taskInfo(t.id).net) rec.net = taskInfo(t.id).net; else return; refreshSoon(); });
      const halt = () => { if (!up) api().taskStop(t.id); };
      if (up && taskInfo(t.id).net) rec.net = taskInfo(t.id).net;
      try {
        if (!up) {
          const { def, problem } = await checkedDef(p, t); if (problem) return { ok: false, message: problem };
          if (signal.aborted) return { ok: false, message: 'Stopped' };
          const r = await api().taskStart(def); if (!r.ok) return { ok: false, message: r.error };
          if (s.stopAfter) toStop.add(t.id);
          await until(() => taskInfo(t.id).startedAt === r.startedAt, signal); // the page knows of this start, not of an earlier one's end
        }
        if (signal.aborted) halt(); else signal.addEventListener('abort', halt);
        if (s.wait !== 'end') {
          const state = await until(() => (taskState(t.id) === 'starting' ? '' : taskState(t.id)), signal);
          await wait(SETTLE);
          const info = taskInfo(t.id);
          return state === 'ready' ? { ok: true, lines: lines(), message: up ? 'It was already running' : 'Ready' } : { ok: false, lines: lines(), message: state ? `It ended before it was ready. ${exited(info)}` : 'It wasn\'t ready' };
        }
        const info = await until(() => (['stopped', 'failed'].includes(taskState(t.id)) ? taskInfo(t.id) : null), signal);
        await wait(SETTLE);
        return info ? { ok: info.exitCode === 0 && !info.problem, lines: lines(), message: info.exitCode !== 0 || info.problem ? exited(info) : (info.totals || []).map(foundText).join(', ') } : { ok: false, lines: lines(), message: 'Stopped' };
      } finally { off(); signal.removeEventListener('abort', halt); }
    },
    // The job is started by somebody else: the app only reads from AWS.
    async batch(s, rec, signal) {
      const { mark, ...r } = await waitForBatch({ ask: askBatch, ...batch.get(s.id), going: s === firstOne, patient: p.aws.source !== 'env', signal,
        seen(x) { Object.assign(rec, x); refreshSoon(); },
        tell(what, text) {
          if (what === 'start') tell(`Start the job now. This waits for ${text}`);
          else notify(`${text}. The pipeline still waits for ${batch.get(s.id).name}, and goes on once you are signed in`, 'error', 15000, { label: 'Sign in', run: awsPage });
        } });
      rec.batch = { ...batch.get(s.id), after: mark };
      return r;
    },
  };

  return {
    // Nothing is run when a script needs a yes and there is nobody to give it, or when AWS can't be asked about the jobs to wait for. Which
    // jobs were there already is known from here too.
    async ready() {
      for (const s of person ? [] : steps.filter((x) => x.kind === 'script')) { const why = confirmsWhy(s, await scanOf(p, s.file)); if (why) return { id: s.id, message: `Nothing was run. ${onlyByHand(why)}` }; }
      for (const s of steps.filter((x) => x.kind === 'batch')) {
        const missing = new Set(), of = (v) => resolve(v, activeVars(p), missing).trim(), queue = of(s.queue || p.aws.queue), name = of(s.jobName).replace(/\*$/, '');
        if (missing.size || !queue || !name) return { id: s.id, message: missing.size ? `{{${[...missing][0]}}} has no value in the active environment` : 'The job queue or the job\'s name is empty' };
        const r = await batchMark(askBatch, { queue, name });
        if (!r.ok) return { id: s.id, message: `Nothing was run, as AWS can't be asked. ${r.error}${r.signIn ? '. Sign in on the AWS Batch page' : ''}` };
        const was = s === firstOne && before?.steps.find((x) => x.id === s.id)?.batch;
        batch.set(s.id, { queue, name, after: was && was.queue === queue && was.name === name ? was.after : r.after });
      }
      return null;
    },
    // The logs that steps look at are followed from the start, so that a line written by an earlier step isn't missed.
    async prepare() {
      const followed = new Set(await api().logsRunning());
      await Promise.all(sources.map(async (id) => {
        const src = source(id);
        if (src && !followed.has(id)) {
          const r = await api().logsSourceStart({ ...sourceDef(p, src), fresh: true });
          if (!r.ok) { problems.set(id, r.error); return; }
          started.push(id); src.running = true;
          if (r.missing) missing.add(id);
          // A server's lines begin once it is connected (main/serverlogs.js FOLLOWING).
          const joined = () => logLines(id).findLast((l) => l.text === '[following]');
          for (let k = 0; src.type === 'ssh' && k < 60 && src.running && !joined(); k++) await wait(250);
        } else if (src) src.running = true;
        marks.set(id, await markNow(id));
      }));
      if (started.length) saveDB();
    },
    async cleanup() {
      for (const id of started) { await api().logsSourceStop(id); const src = source(id); if (src) src.running = false; }
      if (started.length) saveDB();
      for (const id of toStop) await api().taskStop(id);
    },
    settle: () => wait(SETTLE * 2),
    async run(s, rec, signal, limit) {
      const r = await RUN[s.kind](s, rec, signal, limit), refused = triedText(rec.net);
      return refused ? { ...r, message: [r.message, refused].filter(Boolean).join('. ') } : r;
    },
    async watch(s, rec, signal) {
      if (problems.has(s.sourceId)) return { ok: false, message: problems.get(s.sourceId) };
      const tests = s.patterns.split(',').map((x) => x.trim()).filter(Boolean).map(patternOf), src = source(s.sourceId), name = nameOf(s.sourceId);
      if (!src && ['stopped', 'failed'].includes(taskState(s.sourceId))) return { ok: false, message: `${name} isn't running, so there is nothing to watch. Start it first, or put a Start a task step before this one` };
      const from = logLines(s.sourceId).at(-1)?.n || marks.get(s.sourceId) || 0; let seen = from;
      const lines = () => linesAfter(s.sourceId, from).slice(-KEPT_LINES);
      const bad = await until(() => {
        const fresh = linesAfter(s.sourceId, seen);
        if (fresh.length) { seen = fresh.at(-1).n; rec.lines = lines(); refreshSoon(); }
        const hit = fresh.find((l) => (s.levels && !l.cont && /^(ERROR|FATAL)$/.test(l.level)) || tests.some((t) => t.test(l.text)));
        if (hit) return hit.text.trim().slice(0, 300);
        if (src && !src.running) return `${name} is no longer followed`;
        return !src && taskState(s.sourceId) === 'failed' ? `${name} ended. ${exited(taskInfo(s.sourceId))}` : '';
      }, signal);
      if (bad) { await wait(SETTLE); return { ok: false, lines: lines(), message: bad }; }
      if (missing.has(s.sourceId) && !lines().length) return { ok: false, message: `File not found: ${src?.path}` };
      return { ok: true, lines: lines(), message: signal.reason === 'over' ? 'No errors' : '' };
    },
  };
}

// ---- running one

let refreshTimer = 0;
const refreshSoon = () => { refreshTimer ||= setTimeout(() => { refreshTimer = 0; refreshRun(); }, 200); };
let clock = 0; // the running step's seconds

const saved = (r) => api().pipelineRunSave({ ...r, steps: r.steps.map(({ table: _table, check: _check, ask: _ask, ...s }) => s) }).then((x) => { if (!x.ok) notify(`This run of ${r.name} isn't kept: ${x.error}`, 'error', 8000); });

let waiting = null; // the step that waits for a yes: { ask: its record's, yes() }
const onlyByHand = (why) => `${why}, so it only runs when you press Run on the pipeline's page and say yes there`;

export const pipelineRunning = () => running()?.run || null;

// What a script takes, as main/pipelines.js reads it from its text → scan | null
const scanOf = async (p, file) => { const r = await api().pipelineScriptScan({ file, base: p.codeFolder || '' }); return (r.ok && r.scan) || null; };

// Asks for the values that steps want typed → { NAME: value } | null when canceled
const askFor = (title, names) => new Promise((resolve) => {
  let done = false; const end = (v) => { if (!done) { done = true; clearInterval(timer); resolve(v); } };
  const spec = { title, ok: 'Run', hint: 'Handed to the scripts for this run only, and not saved.', fields: names.map((n) => ({ key: n, label: n, type: isCredentialName(n) ? 'password' : 'text' })), onOk: end };
  openModal(spec);
  const timer = setInterval(() => { if (S.modal !== spec) setTimeout(() => end(null)); }, 200); // closed without OK
});

// envId: an environment to use instead of the active one. quiet: it leaves what is on screen alone and says nothing. unattended: a schedule
// started it (actions/schedules.js) or the command line (cli/jobs.mjs), so it is quiet and nobody can be asked for a value: given has them. signal: ended before it starts, it doesn't.
// → { state, message, run: what startRun gave, if it got that far }
export async function runPipeline(project, pl, { from = 0, envId = '', unattended = false, quiet = unattended, given = {}, signal = null } = {}) {
  const p = envId ? inEnv(project, envId) : project;
  const refuse = (message) => { if (!quiet) notify(message, 'error', 8000); return { state: 'failed', message }; };
  const show = () => { if (!quiet) return renderPage('tasks'); refreshChips(); if (S.tasks.id === pl.id && P().tab !== 'steps') renderPage('tasks'); };
  const other = running(); if (other) return refuse(`${other.run.name} is still running. One pipeline runs at a time.`);
  const steps = structuredClone(pl.steps);
  const covers = (s, i) => i >= from || (isWatch(s) && (!s.until || steps.findIndex((x) => x.id === s.until) >= from));
  const wanted = steps.filter((s, i) => !s.off && covers(s, i));
  if (!wanted.length) return refuse('Add a step first');
  for (const s of wanted) {
    const why = stepProblem(p, s, steps.filter((x) => !x.off || x.id === s.until)); if (!why) continue;
    if (!quiet) { P().open.add(s.id); P().tab = 'steps'; renderPage('tasks'); }
    return refuse(`Step ${steps.indexOf(s) + 1}, ${stepName(p, s)}: ${why}`);
  }
  const names = [...new Set(wanted.filter((s) => s.kind === 'script').flatMap(askNames))]; let asked = {};
  if (names.length) {
    const open = names.filter((n) => !Object.hasOwn(given, n));
    if (unattended && open.length) return refuse(`It asks for ${open.join(', ')} when it runs, and nobody is there to type it. Use a saved database connection or a secret variable instead.`);
    asked = unattended ? given : await askFor(`Run ${pl.name}`, names); if (!asked || signal?.aborted) return { state: 'stopped', message: '' };
    const started = running(); if (started) return refuse(`${started.run.name} is still running. One pipeline runs at a time.`);
  }
  const toRun = () => { choosePlace(p); S.tasks.id = pl.id; Object.assign(P(), { tab: 'run', pick: null, earlier: null, cmp: null }); setPage('tasks'); };
  const exec = executor(p, wanted, { asked, before: lastRun(pl.id), person: !quiet && !unattended, tell(text, asks = false) {
    if (quiet) return;
    if (!asks) notify(`${pl.name}. ${text}`, 'info', 15000);
    else if (showing('tasks') && S.tasks.id === pl.id && P().tab === 'run') P().pick = null; else notify(`${pl.name}: ${text}`, 'info', 15000, { label: 'Show', run: toRun });
  } });
  let ready = null;
  const first = (fn) => async (...a) => { await (ready ||= exec.prepare()); return fn(...a); };
  const r = startRun({ pipelineId: pl.id, name: pl.name, steps, from, describe: (s) => ({ name: stepName(p, s), what: stepWhat(p, s) }), exec: { run: first(exec.run), watch: first(exec.watch), settle: exec.settle, ready: exec.ready },
    changed: () => { refreshChips(); refreshSoon(); runChanged(); } });
  runs.set(pl.id, r);
  if (!quiet) Object.assign(P(), { tab: 'run', pick: null, earlier: null });
  clearInterval(clock); clock = setInterval(refreshSoon, 1000);
  show();
  saved(r.run);
  try { await r.done; } finally { clearInterval(clock); await exec.cleanup(); }
  const bad = r.run.steps.findIndex((s) => s.state === 'failed'), took = duration(r.run.endedAt - r.run.startedAt);
  await saved(r.run);
  if (P().list?.for === pl.id) loadEarlier(pl.id);
  if (S.tasks.id === pl.id && P().tab !== 'steps' && runShown()?.id === r.run.id) loadCompare();
  show(); runChanged();
  const outcome = { state: r.run.state, message: bad < 0 ? '' : `step ${bad + 1}, ${r.run.steps[bad].name}, failed${r.run.steps[bad].message ? `: ${r.run.steps[bad].message}` : ''}`, run: r.run };
  if (quiet) return outcome;
  if (r.run.state === 'stopped') { notify(`${pl.name}: stopped`); return outcome; }
  notify(bad < 0 ? `${pl.name}: ${stateWord(r.run)} in ${took}` : `${pl.name}: step ${bad + 1}, ${r.run.steps[bad].name}, failed`, bad < 0 ? 'info' : 'error', 8000,
    showing('tasks') && S.tasks.id === pl.id ? undefined : { label: 'Show', run: () => { choosePlace(p); S.tasks.id = pl.id; P().tab = 'run'; setPage('tasks'); loadCompare(); } });
  return outcome;
}

// A task a schedule starts, until it has ended. → { state, message }
export async function runTaskOnce(project, t, { envId = '' } = {}) {
  const p = envId ? inEnv(project, envId) : project, before = taskInfo(t.id).startedAt;
  const r = await executor(p, []).run({ kind: 'task', taskId: t.id, wait: 'end', stopAfter: false }, {}, new AbortController().signal);
  const info = taskInfo(t.id); // one that was stopped by hand didn't fail
  return { state: r.ok ? 'passed' : info.startedAt !== before && info.state === 'stopped' ? 'stopped' : 'failed', message: r.message };
}

// A task that Claude starts, until it is ready or has ended, for at most ms: after that it runs on. signal: stops it if this started it.
// seen(lines): its lines so far. → { state: 'ready' | 'running' | 'passed' | 'failed' | 'stopped', message, lines }
export async function startTaskFor(p, t, { signal, ms, seen = () => {} }) {
  const before = taskInfo(t.id).startedAt, rec = {}; let timer = 0;
  const off = onTasksChanged((what) => { if (what.log === t.id && rec.lines) seen(rec.lines); });
  try {
    const late = new Promise((r) => { timer = setTimeout(r, ms, null); });
    const r = await Promise.race([executor(p, []).run({ kind: 'task', taskId: t.id, wait: 'ready', stopAfter: false }, rec, signal), late]);
    if (!r) return { state: 'running', message: 'It hasn\'t ended, and hasn\'t said that it is ready', lines: rec.lines || [] };
    const info = taskInfo(t.id), ended = info.startedAt !== before && ['stopped', 'stopping'].includes(info.state), lines = r.lines || [];
    if (r.ok) return { state: 'ready', message: r.message === 'Ready' ? '' : r.message, lines };
    if (ended && info.state === 'stopped' && info.exitCode === 0) return { state: 'passed', message: 'It ended with exit code 0', lines };
    return ended || signal.aborted ? { state: 'stopped', message: '', lines } : { state: 'failed', message: info.problem || r.message, lines };
  } finally { clearTimeout(timer); off(); }
}

// Programs of a run that a reload of the page cut short have nobody waiting for them.
export async function initPipelines() {
  for (const t of await api().taskStates()) if (/^step-/.test(t.id) && ['starting', 'ready'].includes(t.state)) api().taskStop(t.id);
}

async function loadEarlier(id) {
  const [r] = await Promise.all([api().pipelineRunList({ pipelineId: id }), loadKept()]);
  if (!r.ok) return notify(r.error, 'error');
  const now = lastRun(id);
  P().list = { for: id, runs: r.runs.map((x) => (x.state === 'running' && !(now?.id === x.id && now.state === 'running') ? { ...x, state: 'interrupted' } : x)) };
  if (P().tab === 'earlier') renderPage('tasks');
}

// The run on screen against an earlier one of its pipeline: other's id, or the one before it. Both are read as they were kept, so that what was
// removed from one (secrets) is missing from the other too.
const asKept = async (pipelineId, id) => { const r = await api().pipelineRunOpen({ pipelineId, id }); if (!r.ok) throw new Error(r.error); return r.run; };
async function loadCompare(other = '') {
  const r = runShown(), was = P().cmp?.for === r?.id ? P().cmp : null;
  if (!r?.endedAt) { P().cmp = null; return; } // one that runs, or was cut short, has no results to compare
  const cmp = P().cmp = { for: r.id, runs: was?.runs || [], other, open: !!was?.open, result: null, error: '' };
  try {
    const l = await api().pipelineRunList({ pipelineId: r.pipelineId }); if (!l.ok) throw new Error(l.error);
    cmp.runs = l.runs.filter((x) => x.endedAt && x.startedAt < r.startedAt); cmp.other = other || cmp.runs[0]?.id || '';
    if (cmp.other) cmp.result = compareRuns(...await Promise.all([asKept(r.pipelineId, cmp.other), asKept(r.pipelineId, r.id)]));
  } catch (err) { cmp.error = err.message; }
  if (P().cmp === cmp && showing('tasks') && runShown()?.id === r.id) renderPage('tasks');
}

async function loadShells() {
  if (P().shells) return;
  const r = await api().pipelineShells(); if (!r.ok) return;
  P().shells = r.shells || []; renderPage('tasks');
}

// ---- buttons and fields

const changed = () => { saveDB(); renderPage('tasks'); };
const stepAt = (d) => { const pl = selectedPipeline(), i = pl ? pl.steps.findIndex((s) => s.id === d.id) : -1; return i < 0 ? null : { pl, i, s: pl.steps[i] }; };
const move = (pl, i, to) => { if (to < 0 || to >= pl.steps.length || to === i) return; pl.steps.splice(to, 0, ...pl.steps.splice(i, 1)); changed(); };
const selected = (id) => { if (S.tasks.id !== id) Object.assign(P(), { open: new Set(), pick: null, earlier: null, list: null, tab: lastRun(id)?.state === 'running' ? 'run' : 'steps' }); S.tasks.id = id; };

export const pipelineActions = {
  // The left bar's: the list in the sidebar, and the pipeline chosen last or the first in the Tasks page.
  'pipelines-toggle'() {
    const open = viewOpen('pipelines'), list = currentPlace().pipelines; showView('pipelines', { toggle: true });
    if (!open && list.length) pipelineActions['pipeline-select']({ id: (list.find((x) => x.id === S.tasks.id) || list[0]).id });
  },
  'pipeline-select'(d) { selected(d.id); if (showing('tasks')) renderPage('tasks'); else setPage('tasks'); loadShells(); },
  'pipeline-new'() {
    const pl = newPipeline(); currentPlace().pipelines.push(pl); saveDB();
    pipelineActions['pipeline-select']({ id: pl.id }); $('pl-name')?.select();
  },
  // From the list, Run goes by the row and leaves what's open as it is, unless something in it isn't filled in yet.
  // Scripts that are already there, as a pipeline: a step for each, with what it takes read from its text.
  async 'pipeline-import'() {
    const p = currentPlace(), files = await api().pickFile({ title: 'Scripts for a pipeline', many: true, ...(p.codeFolder && { from: p.codeFolder }), filters: SCRIPT_FILES }); if (!files?.length) return;
    const steps = [];
    for (const path of files) { const file = inside(p, path); steps.push(...stepsForScript(p, file, await scanOf(p, file) || { options: [], choices: [], env: [], secrets: [] }).map((s) => limitNew(p, s))); }
    const pl = newPipeline({ name: files.length === 1 ? files[0].split(/[\\/]/).pop().replace(/\.\w+$/, '') : 'Imported scripts', steps }); p.pipelines.push(pl); saveDB();
    pipelineActions['pipeline-select']({ id: pl.id }); for (const s of steps.slice(0, 1)) P().open.add(s.id); renderPage('tasks'); loadScans();
    notify(`${pl.name}: ${steps.length} step${steps.length === 1 ? '' : 's'}. Check their arguments and variables, then run it.`, 'info', 7000);
  },
  'pipeline-run'(d) {
    const id = d.id || S.tasks.id, p = places().find((x) => x.pipelines.some((y) => y.id === id)); if (!p) return;
    choosePlace(p); selected(id); if (!showing('tasks')) setPage('tasks');
    return runPipeline(p, p.pipelines.find((x) => x.id === id), { from: +d.from || 0 });
  },
  'pipeline-yes'() { if (waiting && runShown()?.steps.some((s) => s.ask === waiting.ask)) waiting.yes(); },
  'pipeline-stop'(d) { runs.get(d.id || S.tasks.id)?.stop(); },
  'pipeline-run-from'(_d, el) {
    const pl = selectedPipeline(), p = currentPlace(); if (!pl) return;
    openMenu(pl.steps.map((s, i) => ({ label: `${i + 1}. ${stepName(p, s)}`, hint: KINDS[s.kind].label, disabled: s.off, run: () => runPipeline(p, pl, { from: i }) })), el);
  },
  'pipeline-duplicate'() {
    const pl = selectedPipeline(); if (!pl) return;
    const ids = new Map(pl.steps.map((s) => [s.id, uid()]));
    const copy = newPipeline({ name: `${pl.name} copy`, label: pl.label, tags: [...pl.tags], steps: structuredClone(pl.steps).map((s) => ({ ...s, id: ids.get(s.id), ...(s.until && { until: ids.get(s.until) || '' }) })) });
    currentPlace().pipelines.push(copy); saveDB(); pipelineActions['pipeline-select']({ id: copy.id }); $('pl-name')?.select();
  },
  'pipeline-delete'() {
    const pl = selectedPipeline(), p = currentPlace(); if (!pl) return;
    if (lastRun(pl.id)?.state === 'running') return notify('Stop it first', 'error');
    openModal({ title: `Delete pipeline "${pl.name}"?`, ok: 'Delete', cancel: true, hint: 'Its earlier runs are deleted too. The scripts, queries and tasks it uses stay.', fields: [], async onOk() {
      const r = await api().pipelineRunDelete({ pipelineId: pl.id }); if (!r.ok) return notify(r.error, 'error');
      runs.delete(pl.id); p.pipelines = p.pipelines.filter((x) => x !== pl); S.tasks.id = null; changed();
    } });
  },
  'pipeline-tab'(d) { Object.assign(P(), { tab: d.tab, earlier: null, pick: null, cmp: null }); renderPage('tasks'); if (d.tab === 'earlier') loadEarlier(S.tasks.id); if (d.tab === 'run') loadCompare(); },
  'pipeline-job'(d) { awsActions['open-aws'](); return awsActions['aws-open']({ id: d.id }); },
  'pipeline-pick'(d) { P().pick = +d.i; renderPage('tasks'); },
  async 'pipeline-earlier-open'(d) {
    const pipelineId = S.tasks.id, r = await api().pipelineRunOpen({ pipelineId, id: d.id });
    if (!r.ok) return notify(r.error, 'error'); if (S.tasks.id !== pipelineId) return;
    Object.assign(P(), { earlier: { ...r.run, state: r.run.state === 'running' ? 'interrupted' : r.run.state }, pick: null, cmp: null }); renderPage('tasks'); loadCompare();
  },
  'pipeline-compare'() { if (P().cmp) { P().cmp.open = !P().cmp.open; renderPage('tasks'); } },
  'pipeline-earlier-close'() { Object.assign(P(), { earlier: null, pick: null, cmp: null }); renderPage('tasks'); },
  async 'pipeline-report'() {
    const r = runShown(), c = P().cmp; if (!r) return;
    const res = await api().saveTextFile(`${r.name.replace(/[^\w.-]+/g, '_')}-run.md`, reportOf(r) + (c?.open && c.for === r.id && c.result ? compareReport(c.result) : ''));
    if (res.ok) notify('Saved ' + res.filePath); else if (!res.canceled) notify(res.error, 'error');
  },

  // ---- its steps
  'pl-add'(_d, el) {
    const pl = selectedPipeline(), p = currentPlace(); if (!pl) return;
    const only = (list) => (list.length === 1 ? list[0].id : '');
    openMenu(Object.entries(KINDS).filter(([k]) => k !== 'requests' || p.id !== GENERAL).map(([kind, k]) => ({ label: k.label, hint: k.hint, run: () => {
      const s = limitNew(p, newStep(kind, { ...(kind === 'db' && { queryId: only(p.queries) }), ...(kind === 'compare' && { databaseId: only(p.databases) }), ...(kind === 'task' && { taskId: only(p.tasks) }), ...(kind === 'preflight' && { preflightId: only(p.preflights) }), ...(kind === 'batch' && { jobName: p.aws.jobName }), ...(kind === 'logs' && { sourceId: only([...p.tasks, ...p.logSources]) }) }));
      pl.steps.push(s); P().open.add(s.id); changed(); document.querySelector(`[data-step="${s.id}"]`)?.scrollIntoView({ block: 'nearest' });
    } })), el);
  },
  'pl-more'(d) { const o = P().more; if (o.has(d.id)) o.delete(d.id); else o.add(d.id); renderPage('tasks'); },
  'pl-open'(d) { const o = P().open; if (o.has(d.id)) o.delete(d.id); else { o.add(d.id); P().scans.clear(); } renderPage('tasks'); loadScans(); },
  'pl-menu'(d, el) {
    const at = stepAt(d); if (!at) return;
    const { pl, i, s } = at, p = currentPlace();
    openMenu([
      { label: 'Run from here', disabled: s.off, run: () => runPipeline(p, pl, { from: i }) }, { sep: true },
      { label: 'Move up', disabled: !i, run: () => move(pl, i, i - 1) }, { label: 'Move down', disabled: i === pl.steps.length - 1, run: () => move(pl, i, i + 1) },
      { label: 'Duplicate', run: () => { pl.steps.splice(i + 1, 0, { ...structuredClone(s), id: uid() }); changed(); } },
      { label: s.off ? 'Turn on' : 'Turn off', hint: s.off ? '' : 'skipped when it runs', run: () => { s.off = !s.off; changed(); } }, { sep: true },
      { label: 'Delete step', danger: true, run: () => undoable(`Deleted step ${stepName(p, s)}`, () => { pl.steps.splice(i, 1); }) },
    ], el);
  },
  async 'pl-browse'(d) {
    const at = stepAt(d), p = currentPlace(); if (!at) return;
    const path = await api().pickFile({ title: 'Script', filters: SCRIPT_FILES }); if (!path) return;
    const { s } = at; s.file = inside(p, path);
    if (!s.env && !s.ask && !s.databaseId) { const scan = await scanOf(p, s.file); if (scan) Object.assign(s, scriptGiven(p, scan)); }
    changed(); loadScans();
  },
  async 'pl-detect'(d, el) {
    const at = stepAt(d), p = currentPlace(); if (!at) return;
    const dir = inCode(p, at.s.cwd); if (!dir) return notify('Set the project\'s code folder or the step\'s folder first', 'error', 7000);
    const cmds = [...new Set((await api().taskDetect(dir)).map((f) => /^(\S*(?:mvn|gradle)\S*) /.exec(f.command)?.[1]).filter(Boolean))].map((tool) => `${tool} test`);
    if (!cmds.length) return notify(`No Maven or Gradle build found in ${dir}. Type the command that runs your tests.`, 'error', 7000);
    openMenu(cmds.map((c) => ({ label: c, run: () => { at.s.command = c; changed(); } })), el);
  },
};

const SCRIPT_FILES = [{ name: 'Shell scripts', extensions: ['sh', 'bash'] }, { name: 'All files', extensions: ['*'] }];
// A chosen file, relative to the code folder when it is in it
function inside(p, path) {
  const base = p.codeFolder.replace(/[/\\]$/, '');
  return base && path.startsWith(base) && /[/\\]/.test(path[base.length] || '') ? path.slice(base.length + 1).replace(/\\/g, '/') : path;
}
// What the open script steps take, for the line below their arguments (views/pipelines.js)
export async function loadScans() {
  const p = currentPlace(), pl = selectedPipeline(), files = pl ? pl.steps.filter((s) => s.kind === 'script' && P().open.has(s.id) && s.file.trim()).map((s) => s.file) : [];
  const want = [...new Set(files)].filter((f) => !P().scans.has(`${p.codeFolder}|${f}`)); if (!want.length) return;
  for (const f of want) P().scans.set(`${p.codeFolder}|${f}`, null);
  await Promise.all(want.map(async (f) => P().scans.set(`${p.codeFolder}|${f}`, await scanOf(p, f))));
  if (selectedPipeline() !== pl) return;
  for (const s of pl.steps) { const el = document.getElementById(`pl-takes-${s.id}`); if (el) el.textContent = takesText(P().scans.get(`${p.codeFolder}|${s.file}`)); }
}

const FIELD = /^pls-([a-z\d]+)-(\w+)$/;
const NUMBERS = new Set(['timeoutSec']);
// Text as it is typed: only the step's heading follows, so the caret stays.
export function onPipelineInput(el) {
  const pl = selectedPipeline(); if (!pl || !el.id) return false;
  if (el.id === 'pl-label') { pl.label = el.value; saveDB(); return true; }
  if (el.id === 'pl-tags') { pl.tags = parseTags(el.value); saveDB(); refreshTaskLists(); renderSideView(); return true; }
  if (el.id === 'pl-name') { pl.name = el.value; saveDB(); for (const x of document.querySelectorAll(`[data-pl-name="${pl.id}"]`)) x.textContent = el.value; return true; }
  const m = FIELD.exec(el.id), s = m && pl.steps.find((x) => x.id === m[1]);
  if (!s || !(m[2] in s) || el.matches('select, [type=checkbox], [type=radio]')) return false;
  s[m[2]] = NUMBERS.has(m[2]) ? Math.max(0, Math.round(+el.value) || 0) : el.value; saveDB();
  const p = currentPlace(), head = document.querySelector(`[data-step="${s.id}"]`);
  if (head) { head.querySelector('.pl-step-name').textContent = stepName(p, s); head.querySelector('.pl-what').textContent = stepWhat(p, s);
    const said = head.querySelector('.pl-problem'), why = said && stepProblem(p, s, pl.steps.filter((x) => !x.off || x === s || x.id === s.until)); if (said) { said.textContent = why && `⚠ ${why}`; said.title = why; } }
  return true;
}
export function onPipelineChange(el) {
  if (el.id === 'pl-compare') { loadCompare(el.value); return true; }
  const pl = selectedPipeline(), m = pl && FIELD.exec(el.dataset?.field || el.id || ''), s = m && pl.steps.find((x) => x.id === m[1]);
  if (!s || !(m[2] in s) || !el.matches('select, [type=checkbox], [type=radio]')) return false;
  s[m[2]] = el.type === 'checkbox' ? el.checked : el.value; changed();
  return true;
}

// Dragging a step by its handle
export function wirePipelines() {
  let dragged = null;
  const over = (e) => (dragged ? e.target.closest?.('.pl-step') : null), clear = () => { for (const x of document.querySelectorAll('.pl-step.drop-before, .pl-step.drop-after')) x.classList.remove('drop-before', 'drop-after'); };
  const below = (el, e) => { const r = el.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  document.addEventListener('dragstart', (e) => { const g = e.target.closest?.('.pl-grip'); if (!g) return; dragged = g.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); });
  document.addEventListener('dragover', (e) => { const el = over(e); if (!el) return; e.preventDefault(); clear(); el.classList.add(below(el, e) ? 'drop-after' : 'drop-before'); });
  document.addEventListener('dragend', () => { dragged = null; clear(); });
  document.addEventListener('drop', (e) => {
    const el = over(e); if (!el) return;
    e.preventDefault(); clear();
    const pl = selectedPipeline(), i = pl ? pl.steps.findIndex((s) => s.id === dragged) : -1; dragged = null; if (i < 0) return;
    const at = pl.steps.findIndex((s) => s.id === el.dataset.step) + (below(el, e) ? 1 : 0);
    move(pl, i, at > i ? at - 1 : at);
  });
}

export const openPipeline = (p, id) => { choosePlace(p); pipelineActions['pipeline-select']({ id }); };
