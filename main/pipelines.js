'use strict';
// Pipelines (renderer/app/pipelines.js runs their steps in order): the command lines of the steps that start a program, and the
// record of earlier runs. The programs themselves run as tasks do (main/tasks.js), so their output is a log like any other.
//
// {{variables}} never become part of a command line, where a value could run something of its own: a Unix shell gets each as an
// environment variable, and cmd and PowerShell only take values made of harmless characters.
//
// A script can also be given variables (its step's env), a saved database connection (connectionEnv) and what the person typed when the
// run started (asked). None of it is in the command line or the log, and passwords among it are removed from the kept run.
//
// Runs are kept as userData/pipeline-runs/<pipeline id>/<run id>.json: { version, id, pipelineId, startedAt, endedAt, state, body }
//   body: { name, steps: [{ id, kind, name, state, message, ms, lines: [{ level, text, cont }], checks: a script's own }] }, encrypted when the app encrypts its
//   secrets. Known secrets are removed first, and a database step's rows are never in it.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listShells } = require('./terminal');
const { shq } = require('./serverlogs');
const { clean } = require('./runs');
const { replaceFile } = require('./fsutil');
const { isSecretName } = require('./secrets');

const KEEP = 30, LINES = 1000, TEXT = 4000;
const WINDOWS_SHELLS = ['cmd', 'powershell', 'pwsh'];
const HARMLESS = /^[\w .:/\\@,+=-]*$/;
const given = new Set(); // passwords handed to steps since the app started, in memory only: save() removes them
let store = null; // { dir, vault, secrets() → [known secret values], excess?(runs, KEEP) → [ids to delete], ended?() after each save }, set by register()

// ---- command lines

// The shells that can run a .sh file here → [{ id, label }], the best first. None on a Windows computer without Git Bash.
const scriptShells = (shells = listShells()) => {
  const fit = shells.filter((s) => !WINDOWS_SHELLS.includes(s.id)), bash = fit.find((s) => s.id === 'bash');
  return [...(bash ? [bash] : []), ...fit.filter((s) => s !== bash)].map(({ id, label }) => ({ id, label }));
};

const VAR = /\{\{\s*([^{}]+?)\s*\}\}/g;
// A command line with its {{variables}} → { text, env: [Row] }
function fillIn(text, vars, shell) {
  const env = new Map(), unix = !WINDOWS_SHELLS.includes(shell);
  let quote = '', out = '', last = 0;
  // Which quotes the shell is inside of after this much more text
  const follow = (s) => { for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '\\' && quote !== '\'') i++; else if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === '\'') quote = c; } };
  for (const m of String(text).matchAll(VAR)) {
    const name = m[1], before = text.slice(last, m.index);
    out += before; last = m.index + m[0].length;
    if (!Object.hasOwn(vars, name)) throw new Error(`{{${name}}} has no value in the active environment`);
    const value = String(vars[name] ?? '');
    if (unix) {
      follow(before);
      if (!env.has(name)) env.set(name, { k: `AW_VAR_${env.size + 1}`, v: value, on: true });
      const ref = `\${${env.get(name).k}}`;
      out += quote === '"' ? ref : quote === '\'' ? `'"${ref}"'` : `"${ref}"`;
    } else {
      if (!HARMLESS.test(value)) throw new Error(`The value of {{${name}}} has characters that ${shell === 'cmd' ? 'the Command Prompt' : 'PowerShell'} could take as a command. Use a Shell script step for it instead.`);
      out += value;
    }
  }
  return { text: out + String(text).slice(last), env: [...env.values()] };
}

const home = (p) => (/^~(?=[/\\]|$)/.test(p) ? path.join(os.homedir(), p.slice(1)) : p);
// def: { kind: 'script', file, args, shell } or { kind: 'tests', command }, with cwd, base (the code folder, for a relative file) and vars
// → { command, shell, cwd, env }, as main/tasks.js starts it
function commandOf(def, shells = listShells()) {
  const vars = def.vars || {}, base = home(def.base || '') || os.homedir(), cwd = home(def.cwd || '') || base;
  if (def.kind !== 'script') {
    if (!String(def.command || '').trim()) throw new Error('This step has no command yet');
    const shell = shells[0]?.id, { text, env } = fillIn(def.command, vars, shell);
    return { command: text, shell, cwd, env };
  }
  const fit = scriptShells(shells), shell = (fit.find((s) => s.id === def.shell) || fit[0])?.id;
  if (!shell) throw new Error('A .sh script needs Git Bash on Windows, and it wasn\'t found. It comes with Git for Windows (gitforwindows.org).');
  if (!String(def.file || '').trim()) throw new Error('This step has no script yet');
  const file = path.resolve(base, home(def.file.trim()));
  if (!fs.existsSync(file)) throw new Error(`Script not found: ${file}`);
  if (!fs.statSync(file).isFile()) throw new Error(`Not a file: ${file}`);
  const { text, env } = fillIn(def.args || '', vars, shell);
  return { command: `${shell === 'gitbash' ? 'bash' : shell} ${shq(shell === 'gitbash' ? file.replace(/\\/g, '/') : file)}${text.trim() ? ` ${text.trim()}` : ''}`, shell, cwd, env };
}

// 'NAME=value' lines, each value with its {{variables}} → [Row]. Nothing in a value is run.
function envRows(text, vars = {}) {
  return String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const m = /^(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(l); if (!m) throw new Error(`Not a variable: ${l.split('=')[0].slice(0, 60)}. Write NAME=value`);
    const v = m[2].replace(/^(["'])(.*)\1$/, '$2').replace(VAR, (_all, name) => {
      if (!Object.hasOwn(vars, name)) throw new Error(`{{${name}}} has no value in the active environment`);
      return String(vars[name] ?? '');
    });
    return { k: m[1], v, on: true };
  });
}

// A saved connection as a script gets it: the names psql and other Postgres programs read, and the DB_ ones scripts often use.
// PGOPTIONS makes the sessions of psql (and all that use libpq) read-only from their start. A script could still ask for more, so
// a login with read-only rights is the strongest guard, as in main/db.js.
async function connectionEnv(c) {
  if (!c) return [];
  const password = await require('./db').passwordFor(c) || '', port = String(c.port || 5432), ca = c.caFile ? home(c.caFile) : '';
  const all = { DB_HOST: c.host, DB_PORT: port, DB_NAME: c.database, DB_USER: c.user, DB_SCHEMA: c.schema, DB_PASSWORD: password,
    PGHOST: c.host, PGPORT: port, PGDATABASE: c.database, PGUSER: c.user, PGPASSWORD: password, PGOPTIONS: '-c default_transaction_read_only=on',
    PGSSLMODE: { off: 'disable', 'no-verify': 'require' }[c.tls] || (ca ? 'verify-full' : 'require'), PGSSLROOTCERT: ca };
  return Object.entries(all).filter(([, v]) => v).map(([k, v]) => ({ k, v: String(v), on: true }));
}

const NEVER = '(?!)'; // a step is never "ready", only over
// connection: a database connection for the script; env: its own variables, as text; asked: { NAME: value } typed for this run
async function start(def) {
  const { command, shell, cwd, env } = commandOf(def);
  const own = def.kind === 'script' ? [...await connectionEnv(def.connection), ...envRows(def.env, def.vars), ...Object.entries(def.asked || {}).map(([k, v]) => ({ k, v: String(v), on: true }))] : [];
  for (const r of own) if (r.v && (isSecretName(r.k) || Object.hasOwn(def.asked || {}, r.k))) given.add(r.v);
  return require('./tasks').launch({ id: def.id, name: def.name, command, shell, cwd, env: [...own, ...env], mavenSettings: def.mavenSettings || '', readyLog: NEVER, noInput: true, network: def.network || null });
}

const handedOut = () => [...given]; // for the command line, which prints what steps say

// ---- what a script takes, read from its text (it isn't run)

const SCAN_BYTES = 1024 * 1024;
const WRITES = /\b(INSERT(?=\s+INTO\s)|UPDATE(?=\s+(?:ONLY\s+)?[\w."$\{\}]+(?:\s+(?:AS\s+)?\w+)?\s+SET\s)|DELETE(?=\s+FROM\s)|MERGE(?=\s+INTO\s)|TRUNCATE(?=\s+(?:TABLE\s+)?[\w."$\{\}]+)|(?:CREATE|ALTER|DROP)(?=\s+TABLE\s))/g;
// → { options: [{ name, value }], choices: ['before', 'after'] (its first word, from a Usage line), env: [names it reads when they are set],
//     secrets: [those of env that are passwords], asks: it asks for input,
//     long: it waits for something, or puts things back when it ends, so a time limit could cut it off half-way,
//     writes: ['UPDATE', …]: what its own SQL would change data with. Only a hint: it can't be seen what a program it runs does,
//     does: ['jobs': it submits AWS Batch jobs, 'aws': it starts or stops other work in AWS], real: the argument without which it only says
//     what it would do, jobs: [{ queue, definition }] of the jobs it submits, '' where the script works it out, dry: the one with which it does, both going by their names, or '' }
const REAL = /^--(?:i-(?:understand|know|am-sure|really)[\w-]*|yes|apply|execute|for-real|no-dry-run|really[\w-]*)$/, DRY = /^--(?:dry-?run|preview|what-?if|no-?op|simulate)$/;
// Commands of the AWS CLI that start or stop something
const AWS_WORK = /\b(?:batch\s+(?:cancel|terminate)-job|stepfunctions\s+(?:start|stop)-(?:sync-)?execution|glue\s+(?:start-(?:job-run|crawler|workflow-run)|batch-stop-job-run)|ecs\s+(?:run|start|stop)-task|ecs\s+update-service|lambda\s+invoke|codebuild\s+(?:start|stop)-build|codepipeline\s+(?:start|stop)-pipeline-execution|emr\s+add-steps|ec2\s+(?:run|start|stop|reboot|terminate)-instances|sqs\s+send-message|sns\s+publish|events\s+put-events)\b/;
// A name that is written out in a submit-job command; '' for one with a variable
function submitted(code) {
  const word = (cmd, option) => { const m = new RegExp(`--${option}(?:\\s+|=)(?:"([^"]*)"|'([^']*)'|(\\S+))`).exec(cmd), v = m ? m[1] ?? m[2] ?? m[3] : ''; return /^[\w:/-]+$/.test(v) ? v : ''; };
  const out = [...code.replace(/\\\n/g, ' ').matchAll(/\bbatch\s+submit-job\b([^\n]*)/g)].map((m) => ({ queue: word(m[1], 'job-queue'), definition: word(m[1], 'job-definition') }));
  return out.filter((x, i) => out.findIndex((y) => y.queue === x.queue && y.definition === x.definition) === i);
}
function scanScript(text) {
  const src = String(text).replace(/\r/g, ''), code = src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const options = [], seen = new Set();
  for (const m of code.matchAll(/^[ \t]*(-{1,2}[A-Za-z][\w-]*(?:[ \t]*\|[ \t]*-{1,2}[A-Za-z][\w-]*)*)\)([\s\S]*?);;/gm)) {
    const names = m[1].split('|').map((x) => x.trim()), name = names.find((x) => x.startsWith('--')) || names[0];
    if (seen.has(name) || names.includes('--help')) continue;
    if (names.filter((x) => x.startsWith('--')).length > 1 && !/\bshift\b/.test(m[2])) continue; // a check of several, before the one that reads them
    seen.add(name); options.push({ name, value: /\$\{?2\b|shift\s+2/.test(m[2]) });
  }
  const choices = /usage:\s*\S+\s+<?([a-z][\w-]*(?:\|[a-z][\w-]*)+)>?(?=\s|$)/im.exec(src)?.[1].split('|') || [];
  // Read from outside when the first the script says of a name is a fallback for it: ${DB_HOST:-localhost}
  const env = [...new Set([...code.matchAll(/\$\{([A-Z][A-Z\d_]*):?[-?=]/g)].map((m) => m[1]))].filter((n) => {
    const first = code.search(new RegExp(`\\$\\{${n}:?[-?=]`)), set = code.search(new RegExp(`(?:^|[;&|\\s])(?:${n}=|(?:read|for|local|declare)\\b[^\\n;]*\\b${n}\\b)`, 'm'));
    return n !== 'BASH_SOURCE' && (set < 0 || first <= set || new RegExp(`^\\s*(?:export\\s+)?${n}=["']?\\$\\{${n}:?-`, 'm').test(code));
  });
  const writes = [...new Set([...code.matchAll(WRITES)].map((m) => m[1].toUpperCase()))], long = /(?:^|[;&|{(\s])(?:sleep\s+["$\d]|trap\s+(?!-)[^\n]{0,1000}\bEXIT\b)/m.test(code);
  return { options, choices, env, long, writes, secrets: env.filter(isSecretName), asks: /(?:^|[;&|{(\s])read\s+(?:-\w+\s+)*-\w*p/m.test(code),
    jobs: submitted(code), does: [...(/\bbatch\s+(?:\\\n\s*)?submit-job\b/.test(code) ? ['jobs'] : []), ...(AWS_WORK.test(code.replace(/\\\n/g, ' ')) ? ['aws'] : [])],
    real: options.find((o) => !o.value && REAL.test(o.name))?.name || '', dry: options.find((o) => !o.value && DRY.test(o.name))?.name || '' };
}
function scan({ file, base }) {
  const full = path.resolve(home(base || '') || os.homedir(), home(String(file || '').trim())), st = fs.statSync(full, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new Error(`Script not found: ${full}`);
  if (st.size > SCAN_BYTES) throw new Error('The script is larger than 1 MB, so it isn\'t read');
  return scanScript(fs.readFileSync(full, 'utf8'));
}

// ---- earlier runs

const safe = (id) => { const s = String(id ?? ''); if (!/^[\w-]+$/.test(s)) throw new Error('Bad run id'); return s; };
const dirOf = (pipelineId) => path.join(store.dir, safe(pipelineId));
const fileOf = (pipelineId, id) => path.join(dirOf(pipelineId), `${safe(id)}.json`);
const read = (pipelineId, id) => JSON.parse(fs.readFileSync(fileOf(pipelineId, id), 'utf8'));
const summary = ({ body: _body, version: _version, ...meta }) => meta;

function list(pipelineId) {
  let names = [];
  try { names = fs.readdirSync(dirOf(pipelineId)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return names.filter((n) => n.endsWith('.json')).flatMap((n) => { try { return [summary(read(pipelineId, n.slice(0, -5)))]; } catch { return []; } })
    .sort((a, b) => b.startedAt - a.startedAt);
}

async function save({ id, pipelineId, name, startedAt, endedAt = null, state, warnings = 0, steps }) {
  await store.vault.ready();
  const known = [...await store.secrets(), ...given], text = (s) => clean(String(s ?? '').slice(0, TEXT), known);
  const failed = steps.find((s) => s.state === 'failed');
  let inKey = false; // a private key spans lines
  const line = (l) => {
    const starts = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(l.text), ends = /-----END [A-Z ]*PRIVATE KEY-----/.test(l.text), hide = inKey || starts;
    inKey = hide && !ends;
    return { level: l.level || '', text: hide ? '[REDACTED]' : text(l.text), ...(l.cont && { cont: true }) };
  };
  const body = { name, steps: steps.map((s) => ({ id: s.id, kind: s.kind, name: s.name, state: s.state, message: text(s.message), ms: s.ms ?? null, ...(s.warn && { warn: true }), ...(s.job && { job: String(s.job).slice(0, 200) }), ...(s.checks && { checks: s.checks.map((c) => ({ state: c.state, name: text(c.name), text: text(c.text) })) }), ...(s.checksCut && { checksCut: true }), ...(s.net && { net: s.net }), lines: (s.lines || []).slice(-LINES).map(line) })) };
  const sealed = store.vault.active() ? { $secret: await store.vault.encrypt(JSON.stringify(body)) } : body;
  fs.mkdirSync(dirOf(pipelineId), { recursive: true, mode: 0o700 });
  replaceFile(fileOf(pipelineId, id), JSON.stringify({ version: 1, id, pipelineId, startedAt, endedAt, state, ...(warnings && { warnings }), failed: failed ? steps.indexOf(failed) + 1 : 0, count: steps.length, body: sealed }), { mode: 0o600 });
  const all = list(pipelineId), old = store.excess ? store.excess(all, KEEP) : all.slice(KEEP).map((x) => x.id); // main/retention.js: pinned ones and other limits
  for (const x of old) removeRun(pipelineId, x);
  store.ended?.();
}

async function open(pipelineId, id) {
  let file;
  try { file = read(pipelineId, id); } catch (err) { throw new Error(/Bad run id/.test(err.message) ? err.message : 'That run can\'t be read: its file is missing or damaged'); }
  await store.vault.ready();
  try { return { ...summary(file), ...(file.body?.$secret ? JSON.parse(await store.vault.decrypt(file.body.$secret)) : file.body) }; } catch { throw new Error('That run can\'t be decrypted here: it was saved on another computer or user account'); }
}

const removeRun = (pipelineId, id) => fs.rmSync(fileOf(pipelineId, id), { force: true });
const remove = (pipelineId) => fs.rmSync(dirOf(pipelineId), { recursive: true, force: true });
const clearAll = () => { if (store) fs.rmSync(store.dir, { recursive: true, force: true }); };

const guard = (fn) => async (_e, opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };

function register(ipcMain) {
  store = { dir: path.join(require('electron').app.getPath('userData'), 'pipeline-runs'), vault: require('./vault'), secrets: require('./claude').knownSecrets,
    excess: (runs, keep) => require('./retention').excess(runs, keep), ended: () => require('./retention').soon() };
  ipcMain.handle('pipeline-shells', guard(() => ({ shells: scriptShells() })));
  ipcMain.handle('pipeline-script-scan', guard((opts) => ({ scan: scan(opts) })));
  ipcMain.handle('pipeline-step-start', guard((def) => start(def)));
  ipcMain.handle('pipeline-run-save', guard(async (run) => { await save(run); }));
  ipcMain.handle('pipeline-run-list', guard(({ pipelineId }) => ({ runs: list(pipelineId) })));
  ipcMain.handle('pipeline-run-open', guard(async ({ pipelineId, id }) => ({ run: await open(pipelineId, id) })));
  ipcMain.handle('pipeline-run-delete', guard(({ pipelineId }) => { remove(pipelineId); }));
}

module.exports = { handedOut, scriptShells, fillIn, commandOf, envRows, connectionEnv, scanScript, scan, start, save, list, open, remove, removeRun, clearAll, KEEP, setStore: (s) => { store = s; }, register };
