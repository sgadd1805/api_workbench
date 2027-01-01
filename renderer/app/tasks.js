// Tasks (local services under test) and log sources: their live state and log lines on this side,
// fed by main/tasks.js and main/logs.js.
//
// Project.tasks: [{ id, name, label, tags (runnables.js), command, cwd, javaHome, profile, jvmOpts, env: [Row], readyLog, readyUrl, waitForReady,
//   preflight: id of the check that must pass before it starts (database.js),
//   mavenSettings: the settings.xml for its Maven calls ('' = the one in the app's settings),
//   totals: [Total]: numbers in its log that a run is judged by besides its exit code (shared/jobtotals.js),
//   localAws: its AWS calls go to the project's stand-in (localaws.js),
//   record: keep each run (main/runs.js), snapshots: id of the snapshot set to take before and after a recorded run,
//   repeat, repeats: its runs with different options: what was last filled in, and the record of each time (repeat.js),
//   onlyListed: it can reach only the addresses on the project's list (reach.js) }]
// Project.logSources: [{ id, name, type: 'file' | 'command', path, command, running }]
import { DB, uid, findReq, general, GENERAL } from './store.js';
import { otelEnvFor } from './actions/otel.js';
import { connectionDef, snapshotDef } from './database.js';
import { activeVars } from './vars.js';
import { localAwsDef } from './localaws.js';
import { networkFor } from './reach.js';

const MAX_LINES = 5000;
const states = new Map(); // task id → { state: 'starting' | 'ready' | 'stopping' | 'stopped' | 'failed', port, … }
const lines = new Map();  // task / log source id → [line]
const listeners = new Set();
const waiters = new Map(); // task id → [resolve] waiting for 'ready' (or a final state)

export const taskState = (id) => states.get(id)?.state || 'stopped';
export const taskInfo = (id) => states.get(id) || { state: 'stopped' };
// Why it ended badly
export const endedWhy = (info) => info.problem || (info.exitCode == null ? 'It was ended or couldn\'t be started' : `Exit code ${info.exitCode}`);
export const logLines = (id) => lines.get(id) || [];
// Emptied where they are: a view may hold a list.
export function forgetLines() { for (const [id, list] of lines) { list.length = 0; changed({ log: id }); } }
export const onTasksChanged = (fn) => { listeners.add(fn); return () => listeners.delete(fn); }; // → stops it
const changed = (what) => { for (const fn of listeners) fn(what); };

export function initTasks() {
  window.electronAPI.onTaskState((s) => {
    states.set(s.id, s);
    if (['ready', 'stopped', 'failed'].includes(s.state)) { for (const done of waiters.get(s.id) || []) done(s.state); waiters.delete(s.id); }
    changed({ task: s.id });
  });
  window.electronAPI.onLogLines(({ id, lines: added }) => {
    const list = lines.get(id) || [];
    list.push(...added);
    if (list.length > MAX_LINES) list.splice(0, list.length - MAX_LINES);
    lines.set(id, list);
    changed({ log: id });
  });
  window.electronAPI.taskStates().then((all) => { for (const s of all) states.set(s.id, s); changed({}); });
}

export const newTask = (fields = {}) => ({ id: uid(), name: 'New task', label: '', tags: [], command: '', cwd: '', javaHome: '', profile: '', jvmOpts: '', env: [], readyLog: '', readyUrl: '', waitForReady: true, preflight: '', record: false, snapshots: '', mavenSettings: '', totals: [], localAws: false, onlyListed: false, repeat: null, repeats: [], ...fields });
export const newLogSource = (fields = {}) => ({ id: uid(), name: 'New log source', type: 'ssh', path: '', command: '', ...sourceParts(), ...fields });

// The per-type settings of a log source (older sources may lack them).
// type: 'ssh' (files on a server) | 'kubernetes' | 'docker' | 'file' (this computer) | 'command'
export function sourceParts(s = {}) {
  return {
    ssh: { host: '', user: '', port: '', identityFile: '', paths: '', ...s.ssh },
    k8s: { context: '', namespace: '', target: '', selector: '', container: '', ...s.k8s },
    docker: { container: '', ...s.docker },
  };
}

// What main/logs.js and main/serverlogs.js need to follow or search a source.
export function sourceDef(p, s) {
  return { id: s.id, name: s.name, type: s.type, path: s.path, command: s.command, cwd: p?.codeFolder || undefined, ...sourceParts(s) };
}

// Sources whose logs can be searched where they live (a command source only has its live lines).
export const SEARCHABLE = new Set(['ssh', 'kubernetes', 'docker', 'file']);

// The definition main/tasks.js runs: a relative working folder or settings.xml is resolved against the project's code folder.
export function taskDef(p, t) {
  const base = p.codeFolder || '';
  const at = (path) => (/^([/\\]|[A-Za-z]:|~([/\\]|$))/.test(path) || !base ? path : `${base.replace(/[/\\]$/, '')}/${path}`);
  const own = (t.mavenSettings || '').trim();
  return { ...t, network: networkFor(p, t), cwd: t.cwd ? at(t.cwd) : base, mavenSettings: own ? at(own) : DB.settings.mavenSettings || '', localAws: t.localAws ? localAwsDef(p) : null, env: [...t.env.filter((r) => r.on && r.k), ...otelEnvFor(t)] };
}

// What starting it takes: a recorded task also carries what its snapshots read. Nothing for a set that no longer
// exists, which main/runs.js refuses.
export function startDef(p, t) {
  const def = taskDef(p, t);
  if (!t.record || !t.snapshots) return def;
  const set = p.dbSnapshots.find((x) => x.id === t.snapshots);
  return { ...def, recording: set ? { connection: connectionDef(p, set.databaseId), set: snapshotDef(p, set.id), vars: activeVars(p) } : null };
}

// Waits until the task is ready (or ends), up to ms. → final state or 'timeout'.
export function whenReady(id, ms = 180000) {
  if (taskState(id) !== 'starting') return Promise.resolve(taskState(id));
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms);
    const list = waiters.get(id) || [];
    list.push((s) => { clearTimeout(timer); resolve(s); });
    waiters.set(id, list);
  });
}

// Log ids searched for a request's lines: the tasks and log sources of its project, and those of no project.
export const logIdsFor = (p) => [...(p && p.id !== GENERAL ? [p] : []), general()].flatMap((x) => [...(x.tasks || []), ...(x.logSources || [])]).map((x) => x.id);

// ---- correlation ids stamped on each send (when the project has them on)
const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
export function newCorrelation() {
  const traceId = hex(16), spanId = hex(8);
  return { requestId: crypto.randomUUID(), traceId, traceparent: `00-${traceId}-${spanId}-01` };
}

export const projectOf = (reqId) => findReq(reqId)?.p || null;
