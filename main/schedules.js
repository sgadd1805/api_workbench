'use strict';
// What the Dashboard's schedules ran (renderer/app/schedules.js says when they are due, renderer/app/actions/schedules.js starts them).
// One file per run, userData/schedule-runs/<schedule id>/<the time it was due>.json: { due, state, message, startedAt, endedAt, pid, page }
//   state: 'running' | 'passed' | 'failed' | 'stopped' | 'skipped' | 'missed'; when read also 'interrupted', where whoever ran it is gone
// Making the file is what claims the run: the desktop app and each VS Code window that share the folder all look at the same
// schedules, and only the one that could make it starts anything.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const path = require('path');
const { replaceFile } = require('./fsutil');

const KEEP = 20, KEEP_FAILED = 7 * 86400000; // the last runs, and before them up to as many that failed in a week
let dir = null;

const safe = (id) => { const s = String(id ?? ''); if (!/^[\w-]+$/.test(s)) throw new Error('Bad schedule id'); return s; };
const fileOf = (id, due) => { if (!Number.isSafeInteger(due) || due <= 0) throw new Error('Bad time'); return path.join(dir, safe(id), `${due}.json`); };
const times = (id) => { try { return fs.readdirSync(path.join(dir, safe(id))).map((n) => +/^(\d+)\.json$/.exec(n)?.[1]).filter(Boolean).sort((a, b) => b - a); } catch (err) { if (err.code === 'ENOENT') return []; throw err; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// page: which load of the page asks. A run of this program that another load began has nobody waiting for its end.
function read(id, due, page) {
  let r; try { r = JSON.parse(fs.readFileSync(fileOf(id, due), 'utf8')); } catch { return { due, state: 'interrupted', message: '' }; } // cut short while it was written
  const { pid, page: by, ...run } = r;
  if (run.state === 'running' && (pid === process.pid ? page != null && by !== page : !alive(pid))) run.state = 'interrupted';
  return run;
}
const list = (ids, page, n = 1) => Object.fromEntries(ids.map((id) => [id, times(id).slice(0, n).map((due) => read(id, due, page))]));

// → whether it was this caller that got it
function claim({ id, due, state = 'running', message = '', page = '' }) {
  const file = fileOf(id, due), now = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(file, JSON.stringify({ due, state, message, startedAt: now, endedAt: state === 'running' ? null : now, pid: process.pid, page }), { flag: 'wx', mode: 0o600 }); } catch (err) { if (err.code === 'EEXIST') return false; throw err; }
  let more = 0;
  for (const old of times(id).slice(KEEP)) if (now - old > KEEP_FAILED || more >= KEEP || read(id, old).state !== 'failed') fs.rmSync(fileOf(id, old), { force: true }); else more++;
  return true;
}
function finish({ id, due, state, message = '' }) {
  const file = fileOf(id, due); if (!fs.existsSync(file)) return; // its schedule was deleted meanwhile
  const r = JSON.parse(fs.readFileSync(file, 'utf8'));
  replaceFile(file, JSON.stringify({ ...r, state, message: String(message).slice(0, 500), endedAt: Date.now() }), { mode: 0o600 });
}
// The runs of schedules that were deleted a while ago. (Not at once: a deleted one can be brought back, and would run again what it had run.)
function tidy(ids, now = Date.now()) {
  let names; try { names = fs.readdirSync(dir); } catch { return; }
  for (const id of names) if (!ids.includes(id) && now - fs.statSync(path.join(dir, id)).mtimeMs > 30 * 86400000) fs.rmSync(path.join(dir, id), { recursive: true, force: true });
}

const guard = (fn) => async (_e, opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };
// How a run ended can quote a line of a log.
const cleaned = async (text) => require('./runs').clean(text, await require('./claude').knownSecrets());
function register(ipcMain) {
  dir = path.join(require('electron').app.getPath('userData'), 'schedule-runs');
  ipcMain.handle('schedule-runs', guard(({ ids, page, all }) => ({ runs: list(ids, page, all ? 2 * KEEP : 1) })));
  ipcMain.handle('schedule-claim', guard((o) => ({ claimed: claim(o) })));
  ipcMain.handle('schedule-finish', guard(async (o) => { finish({ ...o, message: await cleaned(o.message) }); }));
  ipcMain.handle('schedule-tidy', guard(({ ids }) => { tidy(ids); }));
}

module.exports = { cleaned, list, claim, finish, tidy, KEEP, setDir: (d) => { dir = d; }, register };
