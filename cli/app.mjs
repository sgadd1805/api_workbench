// What the commands that work with saved pipelines, tasks and snapshot sets share: finding one by name, passwords of database
// connections, and the app's own modules for running programs, without its window.
//
// Pipelines and tasks run with the same code as in the app (renderer/app/actions/pipelines.js and main/), so a step means the same in
// both. Nothing is written to the app's data: no kept run, no recorded run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { places } from '../renderer/app/store.js';
import { initTasks } from '../renderer/app/tasks.js';
import { readQueryFile } from '../renderer/app/actions/queryfiles.js';
import { onNotificationsChanged, notifications } from '../renderer/shared/notify.js';
import { nodeApi } from './node-api.mjs';
import { SetupError } from './load.mjs';
import { knownSecrets } from './report.mjs';

const require = createRequire(import.meta.url);

// ---- by name

// key: the list in a project ('pipelines', 'tasks' …), also of what belongs to no project. only: one project. → { p, item }
export function findItem(key, label, name, only) {
  const all = (only ? [only] : places()).flatMap((p) => (p[key] || []).map((item) => ({ p, item })));
  const exact = all.filter((x) => x.item.name === name), hits = exact.length ? exact : all.filter((x) => x.item.name.toLowerCase() === name.toLowerCase());
  if (hits.length === 1) return hits[0];
  if (hits.length) {
    const where = [...new Set(hits.map((x) => x.p.name))];
    throw new SetupError(where.length > 1 ? `More than one project has a ${label} "${name}" (${where.join(', ')}): add --project <name>` : `There is more than one ${label} "${name}" in "${where[0]}": give each its own name`);
  }
  throw new SetupError(`No ${label} "${name}"${only ? ` in "${only.name}"` : ''}. ${all.length ? `Available: ${all.map((x) => `"${x.item.name}"`).join(', ')}` : 'There are none.'}`);
}

// ---- passwords

export const PASSWORD_VAR = 'AW_DB_PASSWORD';
export const passwordVar = (name) => `${PASSWORD_VAR}_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
// Gives connections the passwords from the environment: AW_DB_PASSWORD_<CONNECTION>, or AW_DB_PASSWORD when there is only one it can
// mean, so that a password is never sent to another server. id: the only connection that is used. → warnings
export function usePasswords(p, processEnv, id = null) {
  const list = p.databases.filter((d) => !id || d.id === id), plain = processEnv[PASSWORD_VAR], warnings = [];
  for (const d of list) {
    const password = processEnv[passwordVar(d.name)] || (list.length === 1 ? plain : '');
    if (password) Object.assign(d, { password, passwordCommand: '' });
  }
  if (plain && list.length > 1) warnings.push(`${PASSWORD_VAR} isn't used, as "${p.name}" has ${list.length} database connections. Use ${list.map((d) => passwordVar(d.name)).join(', ')}`);
  return warnings;
}

// How AWS is signed in to. What was pasted into the app stays in the app, so without a profile in the project it is the command's own sign-in.
export function useAwsSignIn(p, processEnv) {
  if (p.aws.source === 'profile') return;
  Object.assign(p.aws, processEnv.AWS_ACCESS_KEY_ID || !processEnv.AWS_PROFILE ? { source: 'env' } : { source: 'profile', profile: processEnv.AWS_PROFILE });
}

// Queries kept in .sql files, as the files are now. → warnings: one that no step uses may be missing
export async function readQueryFiles(p) {
  const out = [];
  for (const q of p.queries.filter((x) => x.file)) { const error = await readQueryFile(p, q); if (error) { q.sql = ''; out.push(`Query "${q.name}": ${error}`); } }
  return out;
}

// ---- running programs

let main = null; // { tasks, pipelines }, once loaded
const handlers = {};
const on = (channel) => (cb) => { (handlers[channel] ||= []).push(cb); };

// Loads the app's modules for it. warn(message): what the app would show as a notice.
export function startPrograms(warn) {
  say = warn;
  if (main) return main;
  // main/windows.js sends log lines and task states to the app's windows, and needs Electron. Here they go to the modules in this process.
  const file = require.resolve('../main/windows.js'), broadcast = (channel, payload) => { for (const fn of handlers[channel] || []) fn(payload); };
  require.cache[file] ||= { id: file, filename: file, loaded: true, children: [], paths: [], exports: { broadcast, windows: {}, alive: () => null } };
  const logs = require('../main/logs.js'), tasks = require('../main/tasks.js'), pipelines = require('../main/pipelines.js'), preflight = require('../main/preflight.js'), db = require('../main/db.js');
  const { aws } = require('../main/aws.js'), { compareTables } = require('../main/dbsnapshots.js');
  // What limited programs need (main/netguard.js) goes with the command's end.
  const limits = fs.mkdtempSync(path.join(os.tmpdir(), 'api-workbench-')); require('../main/netguard.js').setBase(limits);
  process.on('exit', () => { try { fs.rmSync(limits, { recursive: true, force: true }); } catch { /* still in use */ } });
  const guard = (fn) => async (opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };
  Object.assign(nodeApi, {
    onTaskState: on('task-state'), onLogLines: on('log-lines'),
    taskStart: async (def) => tasks.launch(def), taskStop: async (id) => tasks.stop(id), taskStates: async () => [],
    pipelineStepStart: guard((def) => pipelines.start(def)), pipelineScriptScan: guard((opts) => ({ scan: pipelines.scan(opts) })),
    pipelineRunSave: async () => ({ ok: true }),
    logsLines: async (id, after) => logs.linesSince(id, after), logsRunning: async () => [], logsClear: async (id) => { logs.clear(id); return true; },
    logsSourceStart: async (def) => logs.startSource(def), logsSourceStop: async (id) => { logs.stopSource(id); return true; },
    preflightRun: async (opts) => preflight.run(opts), dbCancel: async (id) => db.cancel(id), dbCompareTables: guard((opts) => compareTables(opts)),
    // As main/aws.js answers the app's pages. Only reading is offered.
    aws: async (op, args) => {
      if (!['state', 'jobs', 'job', 'children', 'log'].includes(op)) return { ok: false, error: 'Unknown operation' };
      try { return { ok: true, ...await aws()(op, args) }; } catch (err) { return { ok: false, error: err.message, signIn: !!err.signIn, denied: !!err.denied, sso: !!err.sso }; }
    },
  });
  // A log source that ended by itself
  on('log-source-state')(({ id, running }) => { const s = places().flatMap((p) => p.logSources).find((x) => x.id === id); if (s) s.running = running; });
  // There is no page: what the app redraws during a run isn't there.
  const nothing = () => ({ setAttribute() {}, append() {}, addEventListener() {} });
  globalThis.document ||= { getElementById: () => null, querySelectorAll: () => [], createElement: nothing, body: nothing() };
  onNotificationsChanged(() => say(notifications()[0].message));
  initTasks();
  return (main = { tasks, pipelines });
}
let say = () => {};

// Nothing that was started goes on after the command: its output has nowhere to go.
export async function stopPrograms() {
  const { tasks } = main;
  for (const { id } of tasks.processes()) tasks.stop(id);
  for (let k = 0; k < 120 && tasks.processes().length; k++) await new Promise((r) => { setTimeout(r, 100); }); // killed after 10 s
  await require('../main/localaws.js').stopAll();
}

// Text without secrets, also those that were handed to scripts.
export function cleaner(processEnv) {
  const { clean } = require('../main/runs.js'), known = [...knownSecrets(processEnv), ...(main?.pipelines.handedOut() || []), ...require('../main/aws.js').heldSecrets()];
  return (text) => clean(text, known);
}

// Ctrl+C, or a build server that cancels the job, ends what runs in an orderly way. → stops listening
export function onInterrupt(fn) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const s of signals) process.on(s, fn);
  return () => { for (const s of signals) process.removeListener(s, fn); };
}
