// The Projects page: one row for each project, with its code folder, branch, tasks and latest run (views/projects.js draws it,
// actions/projects.js reads it). Everything comes from this computer. No DOM here.
import { DB, S, GENERAL, places } from './store.js';
import { taskInfo } from './tasks.js';
import { lastRun, stateWord } from './pipelines.js';
import { nextTime } from './schedules.js';

export const overview = {
  git: new Map(),       // code folder → what main/git.js brief() says of it, or { error }
  jobs: [],             // recorded runs of tasks, newest first (main/runs.js)
  pipelines: new Map(), // pipeline id → its kept runs, newest first (main/pipelines.js)
  scheduled: {},        // schedule id → its last run (main/schedules.js)
  errors: [],           // what couldn't be read
  at: 0, busy: false, filter: '', open: new Set(),
};
export const ORDERS = [['used', 'Used last first'], ['name', 'By name'], ['added', 'In the order added']];
export const RUNS_SHOWN = 5;
export const order = () => (ORDERS.some(([id]) => id === DB.settings.layout.projectOrder) ? DB.settings.layout.projectOrder : 'used');

const ON = ['starting', 'ready', 'stopping'];
export const tasksOf = (p) => p.tasks.map((t) => ({ t, info: taskInfo(t.id) }));
export const isOn = ({ info }) => ON.includes(info.state);
// The task a closed row shows: one that failed, else one that runs
export const mainTask = (list) => list.find(({ info }) => info.state === 'failed') || list.find(isOn) || null;

const JOB = { finished: 'passed' };
// A project's runs, newest first → [{ kind: 'task' | 'pipeline' | 'schedule', of: id of what ran, id, name, state, word, at, ms, why }]
export function runsOf(p) {
  const tasks = new Map(p.tasks.map((t) => [t.id, t])), ms = (from, to) => (from && to ? to - from : null);
  const jobs = overview.jobs.filter((r) => tasks.has(r.taskId)).map((r) => {
    const state = JOB[r.state] || r.state, at = Date.parse(r.startedAt);
    return { kind: 'task', of: r.taskId, id: r.id, name: tasks.get(r.taskId).name, state, word: state, at, ms: ms(at, Date.parse(r.endedAt)), why: state !== 'failed' ? '' : r.problem || (r.exitCode == null ? '' : `exit code ${r.exitCode}`) };
  });
  const pipes = p.pipelines.flatMap((pl) => {
    const live = lastRun(pl.id), kept = (overview.pipelines.get(pl.id) || []).filter((r) => r.id !== live?.id);
    return [...(live ? [live] : []), ...kept].map((r) => {
      const state = r.state === 'running' && r !== live ? 'interrupted' : r.state, i = state === 'running' ? r.steps.findIndex((s) => s.state === 'running') : -1;
      return { kind: 'pipeline', of: pl.id, id: r.id, live: r === live, name: pl.name, state, word: stateWord({ ...r, state }) || state, at: r.startedAt, ms: ms(r.startedAt, r.endedAt), why: i < 0 ? '' : `step ${i + 1} of ${r.steps.length}` };
    });
  });
  // A scheduled pipeline is among the pipelines' runs, and a recorded task among the tasks'; what is left is a task that isn't recorded.
  const planned = p.schedules.filter((s) => s.kind === 'task' && tasks.has(s.targetId) && !tasks.get(s.targetId).record).flatMap((s) => {
    const r = overview.scheduled[s.id]; if (!r?.startedAt) return [];
    return [{ kind: 'schedule', of: s.targetId, id: s.id, name: tasks.get(s.targetId).name, state: r.state, word: r.state, at: r.startedAt, ms: ms(r.startedAt, r.endedAt), why: r.state === 'failed' ? r.message || '' : '' }];
  });
  return [...jobs, ...pipes, ...planned].sort((a, b) => b.at - a.at);
}

// What a project's schedules start next → { name, at } | null
export function nextOf(p, now = Date.now()) {
  const all = p.schedules.filter((s) => s.on).flatMap((s) => {
    const target = (s.kind === 'task' ? p.tasks : p.pipelines).find((x) => x.id === s.targetId); let at = null;
    try { at = target ? nextTime(s, now) : null; } catch { /* its times aren't filled in right */ }
    return at === null ? [] : [{ name: target.name, at }];
  });
  return all.sort((a, b) => a.at - b.at)[0] || null;
}

export const isNow = (p) => p.id === (S.projectId ?? GENERAL);
// "No project" has a row once something is in it.
const inUse = (p) => p.id !== GENERAL || p.tasks.length || p.pipelines.length || p.logSources.length || p.databases.length;

// The rows in their order; the one without a project is always last.
export function rowsShown() {
  const used = DB.settings.layout.projectUsed || {}, words = overview.filter.trim().toLowerCase();
  const by = { used: (a, b) => isNow(b) - isNow(a) || (used[b.id] || 0) - (used[a.id] || 0), name: (a, b) => a.name.localeCompare(b.name), added: () => 0 }[order()];
  return places().filter(inUse).filter((p) => !words || [p.name, p.codeFolder, overview.git.get(p.codeFolder)?.branch].some((x) => x && x.toLowerCase().includes(words)))
    .sort((a, b) => (a.id === GENERAL) - (b.id === GENERAL) || by(a, b));
}

const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
export function summary() {
  const all = DB.projects; if (!all.length) return 'No projects yet.';
  const on = all.filter((p) => tasksOf(p).some(isOn)).length, bad = all.filter((p) => runsOf(p)[0]?.state === 'failed').length;
  const said = [on && `${on} ${on === 1 ? 'has' : 'have'} tasks running`, bad && `the last run of ${bad} failed`].filter(Boolean).join(', and ');
  return `${count(all.length, 'project')}.${said ? ` ${said[0].toUpperCase()}${said.slice(1)}.` : ''}`;
}

// A branch's changes in words
export function gitText(g) {
  const parts = [g.changes && `${count(g.changes, 'changed file')}`, g.ahead && `${g.ahead} to push`, g.behind && `${g.behind} to pull`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'no changes';
}
