// Starts the built program, checks that its page opens the desktop app's data and saves it in a folder of its own, and
// measures it beside the Electron app. For a computer you don't use the app on: it writes to the app's data folders.
//   cargo build --release --manifest-path rust/Cargo.toml -p api-workbench && node rust/check.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..'), win = process.platform === 'win32', mac = process.platform === 'darwin';
const config = win ? process.env.APPDATA : mac ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const theirs = path.join(config, 'api-workbench'), ours = path.join(config, 'api-workbench-rust');
for (const dir of [theirs, ours]) if (fs.existsSync(dir)) { console.error(`${dir} exists: this check only runs where neither app has data`); process.exit(1); }
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 });

// Every process: Map of pid → { parent, mb, name }. mb: memory that isn't shared with others (Linux: its share of what is).
function processes() {
  const out = new Map();
  if (win) {
    const list = JSON.parse(run('powershell', '-NoProfile', '-Command', 'Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object IDProcess,CreatingProcessID,WorkingSetPrivate,Name | ConvertTo-Json -Compress'));
    for (const p of list) if (p.IDProcess) out.set(p.IDProcess, { parent: p.CreatingProcessID, mb: p.WorkingSetPrivate / 1048576, name: p.Name });
  } else if (mac) {
    const unit = { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 };
    for (const line of run('top', '-l', '1', '-stats', 'pid,ppid,mem,command').split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)([BKMG])[+-]?\s+(.*\S)/.exec(line);
      if (m) out.set(+m[1], { parent: +m[2], mb: m[3] * unit[m[4]], name: m[5] });
    }
  } else {
    for (const line of run('ps', '-eo', 'pid=,ppid=,comm=').split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)/.exec(line); let kb = 0;
      if (!m) continue;
      try { kb = +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${m[1]}/smaps_rollup`, 'utf8'))[1]; } catch { /* gone, or another user's */ }
      out.set(+m[1], { parent: +m[2], mb: kb / 1024, name: m[3] });
    }
  }
  return out;
}

const data = () => ({ db: { projects: [{ id: 'p1', name: 'Check', cookies: 'sid=check-secret', folders: [], envs: [], requests: [{ id: 'r1', name: 'One', method: 'GET', url: 'http://localhost/', headers: [], body: { type: 'none' }, auth: { type: 'inherit' } }] }], settings: {} } });
// The page fills in the settings when it opens and saves: by then it has loaded, run and got its data.
const saved = (file) => { try { return !!JSON.parse(fs.readFileSync(file, 'utf8')).db.settings.layout; } catch { return false; } };

async function measure(name, exe, args, file) {
  const times = [], sizes = []; let count = 0;
  for (let i = 0; i < 4; i++) {
    fs.rmSync(ours, { recursive: true, force: true }); fs.rmSync(theirs, { recursive: true, force: true });
    fs.mkdirSync(theirs, { recursive: true });
    fs.writeFileSync(path.join(theirs, 'db.json'), JSON.stringify(data()));
    const before = processes(), start = performance.now(), child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: !win });
    let errors = '';
    child.stderr.on('data', (d) => { errors += d; });
    while (!saved(file)) {
      if (performance.now() - start > 60_000 || child.exitCode !== null) throw new Error(`${name} didn't open its data (${child.exitCode === null ? 'still running' : `ended with ${child.exitCode}`})\n${errors.slice(-3000)}`);
      await sleep(10);
    }
    times.push(performance.now() - start);
    await sleep(5000);
    // Its own processes, and on macOS WebKit's, which the system starts.
    const now = processes(), mine = new Set([child.pid]);
    for (let grew = true; grew;) { grew = false; for (const [pid, p] of now) if (!mine.has(pid) && mine.has(p.parent)) { mine.add(pid); grew = true; } }
    if (mac) for (const [pid, p] of now) if (!before.has(pid) && /WebKit/i.test(p.name)) mine.add(pid);
    sizes.push([...mine].reduce((sum, pid) => sum + (now.get(pid)?.mb || 0), 0)); count = mine.size;
    if (win) try { run('taskkill', '/pid', String(child.pid), '/t', '/f'); } catch { /* ended */ } else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ended */ }
    await sleep(1500);
  }
  // The first start is a cold one and isn't counted.
  const middle = (list) => list.slice(1).sort((a, b) => a - b)[1];
  console.log(`${name}: data open and saved after ${(middle(times) / 1000).toFixed(2)} s (first start ${(times[0] / 1000).toFixed(2)} s), ${Math.round(middle(sizes))} MB in ${count} processes`);
}

const exe = path.join(root, 'rust', 'target', 'release', `api-workbench${win ? '.exe' : ''}`);
await measure('Rust', exe, [], path.join(ours, 'db.json'));
const mineNow = fs.readFileSync(path.join(ours, 'db.json'), 'utf8'), original = fs.readFileSync(path.join(theirs, 'db.json'), 'utf8');
assert.equal(original, JSON.stringify(data()), "the Electron app's data is as it was");
assert.match(mineNow, /"name":"Check"/);
// Runners on Linux have no key store: there the secret stays plain in a file only this user can read.
if (win || mac) assert.doesNotMatch(mineNow, /check-secret/, 'secrets are sealed');
else assert.equal(fs.statSync(path.join(ours, 'db.json')).mode & 0o777, 0o600);
console.log(`Rust: secrets are ${mineNow.includes('$secret') ? 'sealed' : 'plain, in a file only this user can read'}; the Electron app's folder is untouched`);
await measure('Electron', createRequire(import.meta.url)('electron'), [root, ...(win || mac ? [] : ['--no-sandbox'])], path.join(theirs, 'db.json'));
fs.rmSync(ours, { recursive: true, force: true }); fs.rmSync(theirs, { recursive: true, force: true });
process.exit(0);
