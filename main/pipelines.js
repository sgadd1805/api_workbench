'use strict';
// Pipelines (renderer/app/pipelines.js runs their steps in order): the command lines of the steps that start a program, and the
// record of earlier runs. The programs themselves run as tasks do (main/tasks.js), so their output is a log like any other.
//
// {{variables}} never become part of a command line, where a value could run something of its own: a Unix shell gets each as an
// environment variable, and cmd and PowerShell only take values made of harmless characters.
//
// Runs are kept as userData/pipeline-runs/<pipeline id>/<run id>.json: { version, id, pipelineId, startedAt, endedAt, state, body }
//   body: { name, steps: [{ id, kind, name, state, message, ms, lines: [{ level, text, cont }] }] }, encrypted when the app encrypts its
//   secrets. Known secrets are removed first, and a database step's rows are never in it.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listShells } = require('./terminal');
const { shq } = require('./serverlogs');
const { clean } = require('./runs');
const { replaceFile } = require('./fsutil');

const KEEP = 30, LINES = 1000, TEXT = 4000;
const WINDOWS_SHELLS = ['cmd', 'powershell', 'pwsh'];
const HARMLESS = /^[\w .:/\\@,+=-]*$/;
let store = null; // { dir, vault, secrets() → [known secret values] }, set by register()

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

const NEVER = '(?!)'; // a step is never "ready", only over
function start(def) {
  const { command, shell, cwd, env } = commandOf(def);
  return require('./tasks').launch({ id: def.id, name: def.name, command, shell, cwd, env, mavenSettings: def.mavenSettings || '', readyLog: NEVER });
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

async function save({ id, pipelineId, name, startedAt, endedAt = null, state, steps }) {
  await store.vault.ready();
  const known = await store.secrets(), text = (s) => clean(String(s ?? '').slice(0, TEXT), known);
  const failed = steps.find((s) => s.state === 'failed');
  let inKey = false; // a private key spans lines
  const line = (l) => {
    const starts = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(l.text), ends = /-----END [A-Z ]*PRIVATE KEY-----/.test(l.text), hide = inKey || starts;
    inKey = hide && !ends;
    return { level: l.level || '', text: hide ? '[REDACTED]' : text(l.text), ...(l.cont && { cont: true }) };
  };
  const body = { name, steps: steps.map((s) => ({ id: s.id, kind: s.kind, name: s.name, state: s.state, message: text(s.message), ms: s.ms ?? null, lines: (s.lines || []).slice(-LINES).map(line) })) };
  const sealed = store.vault.active() ? { $secret: await store.vault.encrypt(JSON.stringify(body)) } : body;
  fs.mkdirSync(dirOf(pipelineId), { recursive: true, mode: 0o700 });
  replaceFile(fileOf(pipelineId, id), JSON.stringify({ version: 1, id, pipelineId, startedAt, endedAt, state, failed: failed ? steps.indexOf(failed) + 1 : 0, count: steps.length, body: sealed }), { mode: 0o600 });
  for (const old of list(pipelineId).slice(KEEP)) fs.rmSync(fileOf(pipelineId, old.id), { force: true });
}

async function open(pipelineId, id) {
  let file;
  try { file = read(pipelineId, id); } catch (err) { throw new Error(/Bad run id/.test(err.message) ? err.message : 'That run can\'t be read: its file is missing or damaged'); }
  await store.vault.ready();
  try { return { ...summary(file), ...(file.body?.$secret ? JSON.parse(await store.vault.decrypt(file.body.$secret)) : file.body) }; } catch { throw new Error('That run can\'t be decrypted here: it was saved on another computer or user account'); }
}

const remove = (pipelineId) => fs.rmSync(dirOf(pipelineId), { recursive: true, force: true });
const clearAll = () => { if (store) fs.rmSync(store.dir, { recursive: true, force: true }); };

const guard = (fn) => async (_e, opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };

function register(ipcMain) {
  store = { dir: path.join(require('electron').app.getPath('userData'), 'pipeline-runs'), vault: require('./vault'), secrets: require('./claude').knownSecrets };
  ipcMain.handle('pipeline-shells', guard(() => ({ shells: scriptShells() })));
  ipcMain.handle('pipeline-step-start', guard((def) => start(def)));
  ipcMain.handle('pipeline-run-save', guard(async (run) => { await save(run); }));
  ipcMain.handle('pipeline-run-list', guard(({ pipelineId }) => ({ runs: list(pipelineId) })));
  ipcMain.handle('pipeline-run-open', guard(async ({ pipelineId, id }) => ({ run: await open(pipelineId, id) })));
  ipcMain.handle('pipeline-run-delete', guard(({ pipelineId }) => { remove(pipelineId); }));
}

module.exports = { scriptShells, fillIn, commandOf, start, save, list, open, remove, clearAll, KEEP, setStore: (s) => { store = s; }, register };
