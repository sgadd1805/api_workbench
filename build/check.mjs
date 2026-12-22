// Tries the packaged app as a user has it (.github/workflows/package.yml; it installs the app and writes to its data, so
// not for a computer you use it on). Windows and Linux: builds this version and the next one, installs the first, makes an
// edit, restarts to update, and checks that the new version came up with the edit. macOS, whose updates need a signature:
// starts what npm run dist built.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import yaml from 'js-yaml';

const root = path.resolve(import.meta.dirname, '..'), require = createRequire(import.meta.url);
const { version } = require('../package.json'), [major, minor, patch] = version.split('.').map(Number), next = `${major}.${minor}.${patch + 1}`;
const FEED = 8901, DEBUG = 9331, win = process.platform === 'win32', mac = process.platform === 'darwin';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-check-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function until(what, fn, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) { try { const r = await fn(); if (r) return r; } catch { /* not yet */ } }
  throw new Error(`Waited too long for ${what}`);
}

function build(v) {
  const config = { ...yaml.load(fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')), publish: { provider: 'generic', url: `http://127.0.0.1:${FEED}` } };
  config.directories.output = path.join(temp, v);
  config.extraMetadata = { version: v };
  const file = path.join(temp, `${v}.json`);
  fs.writeFileSync(file, JSON.stringify(config));
  execFileSync(process.execPath, [require.resolve('electron-builder/cli.js'), win ? '--win' : '--linux', ...(win ? [] : ['AppImage']), '--publish', 'never', '--config', file], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  return config.directories.output;
}
const fileIn = (dir, end) => path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith(end)));

// Starts the app and runs expressions in its page.
async function open(exe) {
  spawn(exe, [`--remote-debugging-port=${DEBUG}`], { detached: true, stdio: 'ignore' }).unref();
  return attach();
}
async function attach() {
  const page = await until('the window', async () => (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find((p) => p.url.includes('index.html')));
  const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map();
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); };
  const run = async (expression) => {
    const id = waiting.size + 1;
    const { result } = await new Promise((r) => { waiting.set(id, r); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await until('the page', () => run('!!document.querySelector("#status-bar .status-item")'));
  return run;
}
async function looksRight(run) {
  assert.deepEqual(await run('[...document.styleSheets].map((s) => { try { return s.cssRules.length > 0; } catch { return s.href; } }).filter((x) => x === false)'), [], 'every stylesheet is in the package');
  const term = await run(`electronAPI.termStart({ id: 'check', shell: '${win ? 'cmd' : 'sh'}', cols: 80, rows: 24 })`);
  assert.ok(term.ok, `the terminal starts: ${term.error}`);
  await run("electronAPI.termKill('check')");
}

if (mac) {
  const dir = path.join(root, 'dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'API Workbench.app');
  const run = await open(path.join(dir, 'Contents/MacOS/API Workbench'));
  await looksRight(run);
  console.log('Starts, and updates are', (await run('electronAPI.updateState()')).how);
  process.exit(0);
}

const old = build(version), fresh = build(next);
let exe;
if (win) {
  execFileSync(fileIn(old, '.exe'), ['/S']);
  exe = await until('the installation', () => { const f = path.join(process.env.LOCALAPPDATA, 'Programs', 'api-workbench', 'API Workbench.exe'); return fs.existsSync(f) && f; });
} else { exe = path.join(temp, 'API-Workbench.AppImage'); fs.copyFileSync(fileIn(old, '.AppImage'), exe); fs.chmodSync(exe, 0o755); }

http.createServer((req, res) => {
  const file = path.join(fresh, path.basename(decodeURIComponent(req.url.split('?')[0])));
  if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Length': fs.statSync(file).size }); fs.createReadStream(file).pipe(res);
}).listen(FEED, '127.0.0.1');

let run = await open(exe);
await looksRight(run);
assert.equal((await run('electronAPI.updateState()')).current, version);
await run('electronAPI.updateCheck()');
await until('the download', async () => (await run('electronAPI.updateState()')).phase === 'ready', 120_000);
const pids = () => (win ? execSync('tasklist /FI "IMAGENAME eq API Workbench.exe" /FO CSV /NH').toString().match(/"API Workbench\.exe","\d+"/g) || [] : []);
// Ending the main process takes its helpers with it, and taskkill fails for one that is already gone: what counts is that none is left.
const closeAll = () => until('the app to close', () => { try { execSync('taskkill /F /IM "API Workbench.exe"', { stdio: 'ignore' }); } catch { /* looked at below */ } return !pids().length; });
const before = new Set(pids());
// The restart comes before the page would have saved the edit by itself.
run(`import('./renderer/app/store.js').then((s) => { s.addProject('Made before the update'); s.saveDB(); document.querySelector('.status-item[data-action=update-restart]').click(); })`);
await sleep(3000);
if (win) { // the installer starts the app without this script's arguments
  await until('the new version to start by itself', () => pids().some((p) => !before.has(p)), 120_000);
  await sleep(5000);
  await closeAll();
  run = await open(exe);
} else run = await attach();
assert.equal((await run('electronAPI.updateState()')).current, next);
assert.deepEqual(await run("import('./renderer/app/store.js').then((s) => s.DB.projects.map((p) => p.name))"), ['Made before the update']);
await looksRight(run);
console.log(`Updated from ${version} to ${next} with the last edit kept`);
if (win) await closeAll(); else execSync("pkill -f 'remote-debugging-port=[9]331' || true");
process.exit(0);
