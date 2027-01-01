'use strict';
// Recorded job runs: what a task was started with, its whole log, how it ended, and the snapshots of the database
// taken before and after it (main/dbsnapshots.js), kept on this computer so runs can be reopened and compared later.
//
// main/tasks.js drives it: begin() before the process starts, add() for each log line, finish() once it has ended.
// Stored as userData/job-runs/<task id>/<run id>.json: { version, id, taskId, task, startedAt, endedAt, state, exitCode, signal,
//   errors, lines, setId, before, after, pending, afterFailed, logFailed, body }, and <run id>.log.
//   totals: [{ name, value, op, limit, ok }] found in its log, problem: why it failed by them (renderer/shared/jobtotals.js)
//   state: 'running' | 'finished' (exit code 0, and its totals are good) | 'failed' | 'stopped' (by the user) | 'interrupted' (only when read: the
//          app closed before the run ended)
//   before / after: snapshot ids; pending: the snapshot after the run isn't there yet
//   repeat: { id, option, n } when the run is one of several with different options (renderer/app/repeat.js): which of them, and its place
//   body: { settings, set, notes }: what may hold data or settings worth protecting; encrypted, like each part of the
//         log, when the app encrypts its secrets (main/vault.js).
// The log is one JSON value per line, each a list of [at, level, continuation, text], so a crash loses about a second.
// Known secrets and values that look like credentials are removed from settings and log lines before they're written.
// Must not require Electron at load time (tests run it in plain Node).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const snapshots = require('./dbsnapshots');
const { scanner } = require('./logscan');
const { redactText, isSecretName } = require('./secrets');
const { replaceFile } = require('./fsutil');
const { usesMaven } = require('./maven');

const LIMITS = { log: 100 * 1024 * 1024, tail: 2000, flushMs: 500, flushBytes: 256 * 1024 }; // log: characters kept from the start of a run
const SHOWN = 2000; // log entries sent to the page
const HIDDEN = '[REDACTED]';
let store = null;   // { dir, vault, secrets() → [known secret values], changed(taskId), git(folder) → { commit, branch, changes } | null, ended?() once a run is completely saved }, set by register()

const live = new Map();     // run id → its record as it is now
const settling = new Map(); // task id → promise: its last run is completely saved

// ---- files

const safe = (id) => { const s = String(id ?? ''); if (!/^[\w-]+$/.test(s)) throw new Error('Bad run id'); return s; };
const runDir = (taskId) => path.join(store.dir, safe(taskId));
const fileOf = (taskId, id, ext) => path.join(runDir(taskId), `${safe(id)}.${ext}`);

async function seal(value) {
  const text = JSON.stringify(value);
  return store.vault.active() ? { $secret: await store.vault.encrypt(text) } : value;
}
const unseal = async (value) => (value?.$secret ? JSON.parse(await store.vault.decrypt(value.$secret)) : value);

async function write({ body, ...meta }) {
  replaceFile(fileOf(meta.taskId, meta.id, 'json'), JSON.stringify({ version: 1, ...meta, body: await seal(body) }), { mode: 0o600 });
}

// A record that still says running, or waits for its last snapshot, with nothing here working on it was cut short.
function settled({ body: _body, version: _version, ...meta }) {
  const now = live.get(meta.id);
  if (now) return { ...meta, errors: now.errors, lines: now.lines };
  if (meta.state === 'running') return { ...meta, state: 'interrupted', pending: false, afterFailed: !!meta.setId };
  return meta.pending ? { ...meta, pending: false, afterFailed: true } : meta;
}

function readFile(taskId, id) {
  try { return JSON.parse(fs.readFileSync(fileOf(taskId, id, 'json'), 'utf8')); } catch (err) {
    if (/Bad run id/.test(err.message)) throw err;
    throw new Error('That run can\'t be read: its file is missing or damaged');
  }
}

// → { …summary, settings, set, notes }
async function open(taskId, id) {
  const file = readFile(taskId, id);
  await store.vault.ready();
  let body;
  try { body = await unseal(file.body); } catch { throw new Error('That run can\'t be decrypted here: it was recorded on another computer or user account'); }
  const run = { ...settled(file), ...body };
  if (run.afterFailed && !run.notes.length) run.notes = ['The app closed before the snapshot after this run was saved'];
  return run;
}

// Runs of some tasks, newest first → summaries
function list(taskIds) {
  return taskIds.flatMap((taskId) => {
    let names = [];
    try { names = fs.readdirSync(runDir(taskId)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return names.filter((n) => n.endsWith('.json')).flatMap((n) => { try { return [settled(readFile(taskId, n.slice(0, -5)))]; } catch { return []; } });
  }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function remove(taskId, id) {
  if (live.has(id)) throw new Error('This run is still going: stop it first');
  let file = null;
  try { file = readFile(taskId, id); } catch (err) { if (/Bad run id/.test(err.message)) throw err; }
  // The snapshots were taken for this run only.
  for (const x of [file?.before, file?.after]) if (x) snapshots.remove(file.setId, x);
  for (const ext of ['log', 'json']) fs.rmSync(fileOf(taskId, id, ext), { force: true });
  try { fs.rmdirSync(runDir(taskId)); } catch { /* others are left */ }
}

const eachRun = (fn) => {
  let tasks = []; try { tasks = fs.readdirSync(store.dir); } catch { /* none yet */ }
  for (const taskId of tasks) { let names = []; try { names = fs.readdirSync(path.join(store.dir, taskId)); } catch { continue; } for (const id of new Set(names.map((n) => n.replace(/\.(json|log)$/, '')))) fn(taskId, id); }
};
// All of them, except one still going, and the record of preflight checks.
function clearAll() {
  const from = new Set();
  eachRun((taskId, id) => { if (!live.has(id)) { remove(taskId, id); from.add(taskId); } });
  fs.rmSync(path.join(path.dirname(store.dir), 'preflight-runs.json'), { force: true });
  for (const taskId of from) store.changed(taskId);
}
// Ids of the snapshots that belong to a run
function snapshotsUsed() {
  const ids = new Set(), add = (x) => { for (const s of [x?.before, x?.after]) if (s) ids.add(s); };
  eachRun((taskId, id) => { try { add(readFile(taskId, id)); } catch { /* damaged */ } });
  for (const x of live.values()) add(x);
  return ids;
}

// ---- what is written, without secrets

// The value after a secret-named option: -Dspring.datasource.password=x, --db-password x
const OPTION = /((?:^|\s|["'])--?)([A-Za-z][\w.-]*)(=|\s+)("[^"]*"|'[^']*'|[^\s"']+)/g;
const secretOption = (name) => name.replace(/^D(?=[a-z])/, '').split('.').some(isSecretName) || isSecretName(name.replace(/\./g, ''));
function clean(text, known = []) {
  return redactText(String(text ?? '').replace(OPTION, (m, dash, name, sep) => (secretOption(name) ? `${dash}${name}${sep}${HIDDEN}` : m)), known);
}

// Values of the task's own variables that are secrets by name.
const secretEnv = (def) => (def.env || []).filter((r) => r.on && r.k && isSecretName(r.k)).map((r) => String(r.v ?? ''));

function settingsOf(def, known, extra) {
  const env = Object.fromEntries((def.env || []).filter((r) => r.on && r.k).map((r) => [r.k, isSecretName(r.k) ? HIDDEN : clean(r.v, known)]));
  return { command: clean(def.command, known), cwd: def.cwd || '', profile: def.profile || '', jvmOpts: clean(def.jvmOpts, known), javaHome: def.javaHome || '', mavenSettings: usesMaven(def.command, def.shell) ? def.mavenSettings || '' : '', aws: def.standIn?.url || '', env, ...extra };
}

// ---- one run

// Runs with different options only compare from the same rows. Throws, with the changed rows, when a snapshot isn't like the one before the first run.
async function sameStart(def, set, before) {
  const { taskId, id } = def.repeat.first;
  let rows;
  try { rows = snapshots.compare(set, await snapshots.open(set.id, readFile(taskId, id).before), await snapshots.open(set.id, before.id)); }
  catch (err) { throw new Error(`${def.name} was not started: its starting data couldn't be compared with the first run's. ${err.message}`); }
  const bad = rows.queries.find((q) => q.status === 'error');
  if (bad) throw new Error(`${def.name} was not started: its starting data couldn't be compared with the first run's. ${bad.name}: ${bad.error}`);
  if (rows.status === 'different' || rows.warnings.length) throw Object.assign(new Error(`${def.name} was not started: the starting data isn't the same as before the first run`), { startingData: rows });
}

// Takes the snapshot before the job and creates the record. Nothing may start unless this succeeds.
// def.recording (renderer/app/tasks.js startDef): { connection, set, vars } when the task has a snapshot set.
// def.repeat: { id, option, n, first: { taskId, id } | null }: it must start from the same rows as the run `first`.
// allowed: what main/preflight.js answered. → a run for add() / finish() / discard()
async function begin(def, { allowed = {}, snapshotId } = {}) {
  await store.vault.ready();
  const rec = def.recording || {};
  if (def.snapshots && !(rec.set && rec.connection)) throw new Error(`${def.name}'s snapshot set was deleted or has no connection. Choose another in the task's settings, or None.`);
  const known = [...await store.secrets(), ...secretEnv(def)];
  const git = await store.git(def.cwd).catch(() => null);
  const id = crypto.randomUUID();
  const label = (when) => `${when} ${def.name}`;
  const take = (when, runId) => snapshots.take({ id: runId, connection: rec.connection, set: rec.set, vars: rec.vars, label: label(when) }).then(snapshots.save);
  let before = null;
  if (def.snapshots) {
    try { before = await take('Before', snapshotId); } catch (err) { throw err.message === 'Canceled' ? err : new Error(`${def.name} was not started: the snapshot before it failed. ${err.message}`); }
    if (def.repeat?.first) try { await sameStart(def, rec.set, before); } catch (err) { snapshots.remove(rec.set.id, before.id); throw err; }
  }
  const meta = { id, taskId: def.id, task: def.name, startedAt: new Date().toISOString(), endedAt: null, state: 'running', exitCode: null, signal: null, errors: 0, lines: 0,
    setId: before ? rec.set.id : null, before: before?.id || null, after: null, pending: !!before, afterFailed: false, logFailed: false,
    ...(def.repeat && { repeat: { id: def.repeat.id, option: def.repeat.option, n: def.repeat.n } }),
    body: { settings: settingsOf(def, known, { git, preflight: allowed.note || '' }), set: before ? rec.set : null, notes: [] } };
  try {
    fs.mkdirSync(runDir(def.id), { recursive: true, mode: 0o700 });
    fs.writeFileSync(fileOf(def.id, id, 'log'), '', { mode: 0o600 });
    await write(meta);
  } catch (err) {
    if (before) snapshots.remove(rec.set.id, before.id);
    throw new Error(`${def.name} was not started: its run can't be recorded. ${err.message}`);
  }
  live.set(id, meta);
  store.changed(def.id);

  let batch = [], size = 0, kept = 0, timer = null, queue = Promise.resolve(), inKey = false;
  let tail = [], left = 0; // past the limit: the latest lines, and how many before them were let go
  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!batch.length) return queue;
    const part = batch; batch = []; size = 0;
    queue = queue.then(async () => {
      try { await fs.promises.appendFile(fileOf(def.id, id, 'log'), JSON.stringify(await seal(part)) + '\n'); }
      catch (err) { if (!meta.logFailed) { meta.logFailed = true; meta.body.notes.push(`Part of the log couldn't be saved: ${err.message}`); } }
    });
    return queue;
  };
  const keep = (line) => {
    batch.push(line); size += line[3].length;
    if (size >= LIMITS.flushBytes) flush(); else timer ||= setTimeout(flush, LIMITS.flushMs);
  };
  const add = ({ at, text, level, cont }) => {
    // A private key spans lines, so it's followed from its first to its last.
    const starts = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text), ends = /-----END [A-Z ]*PRIVATE KEY-----/.test(text);
    const line = [at, level, cont ? 1 : 0, inKey || starts ? HIDDEN : clean(text, known)];
    inKey = (inKey || starts) && !ends;
    meta.lines++;
    if (!cont && /^(ERROR|FATAL)$/.test(level)) meta.errors++;
    if (kept < LIMITS.log) { kept += line[3].length + 1; return keep(line); }
    tail.push(line);
    if (tail.length >= LIMITS.tail * 2) { left += tail.length - LIMITS.tail; tail = tail.slice(-LIMITS.tail); }
  };

  async function complete({ state, exitCode = null, signal = null, totals = [], problem = '' }) {
    if (left) keep([Date.now(), 'system', 0, `… ${left} lines not kept: the log is over ${Math.round(LIMITS.log / 1024 / 1024)} MB …`]);
    for (const line of tail) keep(line);
    tail = [];
    Object.assign(meta, { state, exitCode, signal, ...(totals.length && { totals, problem: clean(problem, known) }), endedAt: new Date().toISOString() });
    await flush();
    const saveMeta = () => write(meta).catch((err) => { console.error('Job run not saved:', err.message); });
    await saveMeta(); // how it ended is safe before the last snapshot is tried
    store.changed(def.id);
    if (before) {
      try { meta.after = (await take('After')).id; } catch (err) { meta.afterFailed = true; meta.body.notes.push(`The snapshot after the run failed: ${err.message}`); }
      meta.pending = false;
      await saveMeta();
    }
    live.delete(id);
    store.changed(def.id);
    store.ended?.();
  }
  let ending = null;
  return {
    id, add,
    finish: (how) => {
      if (ending) return ending;
      ending = complete(how);
      const done = ending.catch(() => {}).then(() => { live.delete(id); if (settling.get(def.id) === done) settling.delete(def.id); });
      settling.set(def.id, done);
      return ending;
    },
    // The process never started, so there is nothing to keep.
    async discard() { await flush(); live.delete(id); remove(def.id, id); store.changed(def.id); },
  };
}

// Resolves once the task's last run is saved, with its snapshot: another start would change the rows it reads.
const whenSettled = (taskId) => settling.get(taskId) || Promise.resolve();

// ---- reading a log

const RANK = { TRACE: 0, DEBUG: 1, INFO: 2, '': 2, STDERR: 3, WARN: 3, ERROR: 4, FATAL: 4 }; // as renderer/shared/logview.js
// Calls fn with each entry (a line with its stack trace): [{ at, level, cont, text }]. → how many parts couldn't be read
async function eachEntry(taskId, id, fn) {
  await store.vault.ready();
  const file = fileOf(taskId, id, 'log');
  if (!fs.existsSync(file)) throw new Error('This run\'s log is missing');
  let entry = null, damaged = 0;
  for await (const text of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    if (!text) continue;
    let part;
    try { part = await unseal(JSON.parse(text)); } catch { damaged++; continue; }
    for (const [at, lvl, cont, line] of part) {
      const l = { at, level: lvl, cont: !!cont, text: line };
      if (cont && entry) entry.push(l); else { if (entry) fn(entry); entry = [l]; }
    }
  }
  if (entry) fn(entry);
  return damaged;
}

// The latest entries that match. → { lines, entries, matched, damaged }
async function readLog(taskId, id, { filter = '', level = 'all' } = {}) {
  const q = String(filter).trim().toLowerCase(), min = level === 'all' ? -1 : RANK[level] ?? -1;
  let shown = [], entries = 0, matched = 0;
  const damaged = await eachEntry(taskId, id, (entry) => {
    entries++;
    if ((RANK[entry[0].level] ?? 2) < min || (q && !entry.some((l) => l.text.toLowerCase().includes(q)))) return;
    matched++; shown.push(entry);
    if (shown.length >= SHOWN * 2) shown = shown.slice(-SHOWN);
  });
  return { lines: shown.slice(-SHOWN).flat(), entries, matched, damaged };
}

// Its errors, grouped by cause (main/logscan.js).
async function scan(taskId, id, options) {
  const s = scanner(options), damaged = await eachEntry(taskId, id, s.add);
  return { ...s.result(), damaged };
}

// ---- comparing

// Rows before and after one run. → main/dbsnapshots.js compare()
async function changes(taskId, id) {
  const run = await open(taskId, id);
  if (!run.setId) throw new Error('This run has no snapshots');
  if (!run.after) throw new Error(run.pending ? 'The snapshot after this run isn\'t ready yet' : `This run has no snapshot after it. ${run.notes.join('. ')}`);
  return snapshots.compare(run.set, await snapshots.open(run.setId, run.before), await snapshots.open(run.setId, run.after));
}

const git = (g) => (g ? `${g.commit.slice(0, 10)}${g.branch && g.branch !== 'HEAD' ? ` (${g.branch})` : ''}${g.changes ? `, ${g.changes} uncommitted file${g.changes === 1 ? '' : 's'}` : ''}` : '');
const FIELDS = [['Task', (r) => r.task], ['Command', (r) => r.settings.command], ['Folder', (r) => r.settings.cwd], ['Spring profile', (r) => r.settings.profile], ['JVM options', (r) => r.settings.jvmOpts],
  ['JAVA_HOME', (r) => r.settings.javaHome], ['Maven settings', (r) => r.settings.mavenSettings || ''], ['Local AWS', (r) => r.settings.aws || ''], ['Code', (r) => git(r.settings.git)], ['Preflight', (r) => r.settings.preflight],
  ['Result', (r) => (r.exitCode === null ? r.state : `${r.state}, exit code ${r.exitCode}`)], ['Error lines', (r) => String(r.errors)]];

// Two runs, the earlier one first: how they were started and ended, and the rows each left behind.
// pairs, for a set that pairs an old query with a new one: 'forward' (the first run was the old version), 'reverse' (the
// second was), or '' to compare each query with itself.
// → { first, second, settings: [{ name, first, second }], pairs (null when the set has none), rows: compare() | null, rowsError }
async function compare(x, y, { pairs = 'forward' } = {}) {
  let [a, b] = [await open(x.taskId, x.id), await open(y.taskId, y.id)];
  if (a.id === b.id) throw new Error('Choose two different runs');
  if (a.startedAt > b.startedAt) [a, b] = [b, a];
  const settings = FIELDS.flatMap(([name, get]) => (get(a) === get(b) ? [] : [{ name, first: get(a), second: get(b) }]));
  for (const k of [...new Set([...Object.keys(a.settings.env), ...Object.keys(b.settings.env)])].sort()) {
    const [first, second] = [a, b].map((r) => (Object.hasOwn(r.settings.env, k) ? r.settings.env[k] || '(empty)' : '(not set)'));
    if (first !== second) settings.push({ name: k, first, second });
  }
  const total = (r, name) => { const t = (r.totals || []).find((x) => x.name === name); return !t ? '' : t.value === null ? 'not found' : String(t.value); };
  for (const name of new Set([a, b].flatMap((r) => (r.totals || []).map((t) => t.name)))) if (total(a, name) !== total(b, name)) settings.push({ name, first: total(a, name), second: total(b, name) });
  const out = { first: { id: a.id, task: a.task, startedAt: a.startedAt }, second: { id: b.id, task: b.task, startedAt: b.startedAt }, settings, pairs: b.set?.queries?.some((q) => q.other) ? pairs : null, rows: null, rowsError: '' };
  try {
    if (!a.setId && !b.setId) throw new Error('Neither run has snapshots, so their rows can\'t be compared');
    const without = [a, b].find((r) => !r.setId || !r.after);
    if (without) throw new Error(`The ${without === a ? 'first' : 'second'} run has no snapshot after it, so their rows can't be compared`);
    if (a.setId !== b.setId) throw new Error('The two runs used different snapshot sets, so their rows can\'t be compared');
    const get = (r, which) => snapshots.open(r.setId, r[which]);
    out.rows = snapshots.compare(b.set, await get(a, 'after'), await get(b, 'after'), { pairs: !!pairs, swap: pairs === 'reverse' });
    // Two versions of a job only compare fairly from the same rows.
    let from = 'error';
    try { from = snapshots.compare(b.set, await get(a, 'before'), await get(b, 'before')).status; } catch { /* a snapshot is gone */ }
    if (from === 'different') out.rows.warnings.unshift('The two runs started from different rows, so a difference below may not come from the job');
    else if (from !== 'same') out.rows.warnings.unshift(from === 'nothing' ? 'At least one query had no rows before either run' : 'It couldn\'t be checked that both runs started from the same rows');
  } catch (err) { out.rowsError = err.message; }
  return out;
}

const guard = (fn) => async (_e, opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };

function register(ipcMain) {
  const { knownSecrets } = require('./claude'), { headState } = require('./git'), { broadcast } = require('./windows');
  store = { dir: path.join(require('electron').app.getPath('userData'), 'job-runs'), vault: require('./vault'), secrets: knownSecrets, git: headState, changed: (taskId) => broadcast('job-run', { taskId }), ended: () => require('./retention').soon() };
  ipcMain.handle('job-run-list', guard(({ taskIds }) => ({ runs: list(taskIds) })));
  ipcMain.handle('job-run-open', guard(async ({ taskId, id }) => ({ run: await open(taskId, id) })));
  ipcMain.handle('job-run-log', guard(({ taskId, id, filter, level }) => readLog(taskId, id, { filter, level })));
  ipcMain.handle('job-run-scan', guard(({ taskId, id, options }) => scan(taskId, id, options)));
  ipcMain.handle('job-run-changes', guard(async ({ taskId, id }) => ({ rows: await changes(taskId, id) })));
  ipcMain.handle('job-run-compare', guard(({ a, b, pairs }) => compare(a, b, { pairs })));
  ipcMain.handle('job-run-delete', guard(({ taskId, id }) => { remove(taskId, id); return {}; }));
}

const isLive = (id) => live.has(id);

module.exports = { begin, isLive, whenSettled, list, open, eachEntry, readLog, scan, changes, compare, remove, clearAll, snapshotsUsed, clean, LIMITS, SHOWN, setStore: (s) => { store = s; }, register };
