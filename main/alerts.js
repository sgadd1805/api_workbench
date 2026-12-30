'use strict';
// Watching AWS Batch jobs and GitLab pipelines for failures, and telling about them with a system notification. It only reads, with the
// same questions as the AWS Batch and GitLab pages, and only what a watch names (renderer/app/watches.js: Project.watches). It runs here
// and not in the page, so that it goes on while the page is closed (macOS, VS Code).
//
// What was found is kept in userData/alerts/<watch id>.json, which the desktop app and every VS Code window on the same data share:
//   { key: what is watched, known: [ids of failures that were there before or were told], floor: GitLab ids below it are older than the watch,
//     checkedAt: when it last worked, by: the pid that did, failures: [{ id, name, why, at, foundAt, url }] newest first,
//     problem: null | { message, act: whether the person has to do something, signIn, at, toldAt } }
// A new failure is one whose id wasn't there at the last check, so no clocks are compared and none is missed while the app was closed.
// <watch id>.lock is held during a check, so each failure is told once; <watch id>.seen has the time the person last looked.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const path = require('path');
const { replaceFile } = require('./fsutil');

const TICK = 10_000, EVERY = 60_000, AFTER_PROBLEM = 5 * 60_000, OTHERS = 3 * EVERY, LOCK = 5 * 60_000;
const KEEP = 50, BATCH_PAGES = 20, MOST_KNOWN = 5000;

const safe = (id) => /^[\w-]+$/.test(String(id ?? ''));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const json = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const mtime = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
// What makes it another watch: what was known then says nothing any more.
const keyOf = (p, w) => JSON.stringify(w.kind === 'batch' ? [w.since, w.queue, w.name, p.aws?.region, p.aws?.source, p.aws?.profile, p.aws?.filesDir] : [w.since, w.server, w.path, w.ref, w.mine]);

// ---- reading what has failed → { items: [{ id, name, why, at, url }], cut: there were more than were read }
const READ = {
  async batch(p, w, { aws, proxy }) {
    const a = p.aws || {}, at = { project: p.id, source: a.source, profile: a.profile, region: a.region, filesDir: a.filesDir, caFile: a.caFile, proxy: await proxy(a.proxy) };
    const items = [], begins = String(w.name || '').trim().replace(/\*$/, '').toLowerCase(); let next = '';
    for (let i = 0; i < BATCH_PAGES; i++) {
      const r = await aws('jobs', { ...at, queue: w.queue, show: 'FAILED', next });
      for (const j of r.jobs) if (String(j.name).toLowerCase().startsWith(begins)) items.push({ id: j.id, name: j.name, why: j.exitCode ? (j.why ? `${j.why} (exit code ${j.exitCode})` : `Exit code ${j.exitCode}`) : j.why, at: j.stopped || j.created, url: '' });
      next = r.next; if (!next) break;
    }
    return { items, cut: !!next };
  },
  async gitlab(_p, w, { gitlab }) {
    const r = await gitlab('pipelines', { server: w.server, path: w.path, ref: w.ref, status: 'failed', mine: w.mine });
    return { items: r.list.filter((x) => x.status === 'failed').map((x) => ({ id: x.id, name: x.name || x.ref, why: `${x.name ? `${x.ref}, ` : ''}#${x.id} in ${w.path}`, at: Date.parse(x.updated || x.created) || 0, url: x.url || '' })), cut: !!r.next };
  },
};

// What is new since `was` → { known, floor, fresh }
function compare(was, { items, cut }, kind) {
  const ids = items.map((x) => x.id), low = kind === 'gitlab' && cut ? Math.min(...ids) : 0;
  if (!was) return { known: ids, floor: low, fresh: [] };
  const had = new Set(was.known), here = new Set(ids), floor = was.floor || 0;
  // A pipeline that isn't among the failed any more was started again, so its next failure is new. One that is only further back than what
  // was read stays known; so does a job when there are more than were read.
  const gone = was.known.filter((id) => !here.has(id) && cut && (kind === 'gitlab' ? id < low : true));
  return { known: [...ids, ...gone].slice(0, MOST_KNOWN), floor, fresh: items.filter((x) => !had.has(x.id) && !(kind === 'gitlab' && x.id < floor)) };
}

const NOUN = { batch: ['Batch job', 'Batch jobs'], gitlab: ['Pipeline', 'Pipelines'] };
const namesOf = (list) => { const n = [...new Set(list.map((x) => x.name))]; return n.slice(0, 3).join(', ') + (n.length > 3 ? ` and ${n.length - 3} more` : ''); };
function failureText(p, w, list) {
  const where = p.id === 'general' ? '' : p.name, [one, many] = NOUN[w.kind];
  if (list.length === 1) return { title: `${one} failed: ${list[0].name}`, body: [list[0].why, where].filter(Boolean).join('. ') };
  return { title: `${list.length} ${many.toLowerCase().replace('batch', 'Batch')} failed`, body: [namesOf(list), where].filter(Boolean).join('. ') };
}

// options: { dir, places() → [Project] as saved, aws(op, args), gitlab(op, args), proxy(value) → text, tell({ title, body, target, kind }), changed(), now }
function createWatcher({ dir, places, aws, gitlab, proxy = async (v) => v || '', tell, changed = () => {}, now = Date.now }) {
  const started = now(), tried = new Map(); // watch id → { at, key } of this program's last try
  const file = (id, ext = 'json') => path.join(dir, `${id}.${ext}`);
  const write = (id, state) => { replaceFile(file(id), JSON.stringify(state), { mode: 0o600 }); };
  const watched = () => places().flatMap((p) => (p?.watches || []).filter((w) => w.on && READ[w.kind] && safe(w.id)).map((w) => ({ p, w })));

  function lock(id) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = file(id, 'lock'), had = mtime(f);
    if (had && (Date.now() - had > LOCK || !alive(json(f)))) fs.rmSync(f, { force: true });
    try { fs.writeFileSync(f, String(process.pid), { flag: 'wx', mode: 0o600 }); return true; } catch (err) { if (err.code === 'EEXIST') return false; throw err; }
  }
  // Whether it's time. Where another program checks it (it may be the only one that is signed in), it is left to that one.
  function due(p, w, again) {
    const s = json(file(w.id)), key = keyOf(p, w), mine = tried.get(w.id), t = now();
    if (s?.key === key && s.by !== process.pid && !s.problem && t - s.checkedAt < OTHERS && alive(s.by)) return false;
    if (again || mine?.key !== key) return true;
    return t - mine.at >= (s?.problem?.act ? AFTER_PROBLEM : EVERY) - 1000;
  }

  async function check(p, w, troubles) {
    if (!lock(w.id)) return;
    try {
      const key = keyOf(p, w), old = json(file(w.id)), was = old?.key === key ? old : null, keep = { key, known: was?.known || null, floor: was?.floor || 0, checkedAt: was?.checkedAt || 0, by: was?.by || 0, failures: was?.failures || [] };
      tried.set(w.id, { at: now(), key });
      let found;
      try { found = await READ[w.kind](p, w, { aws, gitlab, proxy }); } catch (err) {
        const signIn = !!err.signIn || err.status === 401, act = signIn || !!err.denied || [403, 404].includes(err.status) || !!err.gone;
        const toldAt = was?.problem?.act ? was.problem.toldAt : 0, problem = { message: err.message, act, signIn, at: was?.problem?.at || now(), toldAt };
        // Told once, and again after a restart, as it is then easily forgotten that nothing is watched.
        if (act && toldAt < started) { problem.toldAt = now(); troubles.push({ p, w, problem }); }
        write(w.id, { ...keep, problem }); return;
      }
      const c = compare(keep.known ? was : null, found, w.kind), t = now(), fresh = c.fresh.map((x) => ({ ...x, foundAt: t }));
      write(w.id, { ...keep, known: c.known, floor: c.floor, checkedAt: t, by: process.pid, problem: null, failures: [...fresh, ...keep.failures].slice(0, KEEP) });
      if (fresh.length) tell({ ...failureText(p, w, fresh), kind: 'failed', target: { place: p.id, watch: w.id, kind: w.kind, item: fresh.length === 1 ? fresh[0].id : '', url: fresh.length === 1 ? fresh[0].url : '' } });
    } finally { fs.rmSync(file(w.id, 'lock'), { force: true }); }
  }

  let busy = null;
  // again: also those that were checked just now (the person signed in, or asks for it)
  function look({ again = false } = {}) {
    if (busy) return again ? busy.then(() => look({ again })) : busy;
    busy = (async () => {
      const list = watched().filter(({ p, w }) => due(p, w, again)), troubles = [];
      for (const { p, w } of list) try { await check(p, w, troubles); } catch (err) { console.warn('Alerts:', err.message); }
      // One sign-in that is over stops several watches: that is one message.
      const by = new Map(); for (const x of troubles) { const k = `${x.w.kind}\n${x.w.kind === 'batch' ? x.p.id : x.w.server}\n${x.problem.message}`; by.set(k, [...(by.get(k) || []), x]); }
      for (const [{ p, w, problem }] of by.values()) tell({ title: `Not watching ${w.kind === 'batch' ? 'AWS Batch' : 'GitLab'} any more`, body: problem.message, kind: 'trouble', target: { place: p.id, watch: w.id, kind: w.kind, signIn: problem.signIn } });
      if (list.length) changed();
    })().finally(() => { busy = null; });
    return busy;
  }
  // For the page: watch id → { checkedAt, problem, failures, unseen }
  function states() {
    return Object.fromEntries(places().flatMap((p) => p?.watches || []).filter((w) => safe(w.id)).flatMap((w) => {
      const s = json(file(w.id)); if (!s) return [];
      const seen = json(file(w.id, 'seen')) || 0; return [[w.id, { checkedAt: s.checkedAt, problem: s.problem, failures: s.failures, unseen: s.failures.filter((f) => f.foundAt > seen).length }]];
    }));
  }
  function seen(ids) {
    for (const id of ids.filter(safe)) if (fs.existsSync(file(id))) replaceFile(file(id, 'seen'), String(now()), { mode: 0o600 });
  }
  // Files of watches that were deleted a while ago (not at once: a deleted one can be brought back).
  function tidy() {
    let names; try { names = fs.readdirSync(dir); } catch { return; }
    const ids = new Set(places().flatMap((p) => p?.watches || []).map((w) => w.id));
    for (const n of names) if (!ids.has(n.replace(/\.\w+$/, '')) && Date.now() - mtime(path.join(dir, n)) > 30 * 86400000) fs.rmSync(path.join(dir, n), { force: true });
  }
  return { look, states, seen, tidy };
}

// The projects as they were last saved, by any program, with only what is needed here. Read again only when the file has changed, and taken
// apart only when there is an alert in it: that holds the app up, for a fifth of a second with many large requests.
function savedPlaces(dbFile) {
  let read = { at: -1, places: [] };
  return () => {
    const at = mtime(dbFile);
    if (at !== read.at) {
      let text = ''; try { text = fs.readFileSync(dbFile, 'utf8'); } catch { /* being replaced */ }
      if (/\}\s*$/.test(text.slice(-20)) && !/"watches"\s*:\s*\[\s*\{/.test(text)) read = { at, places: [] };
      else {
        let d = null; try { d = JSON.parse(text); } catch { /* half written */ }
        const db = d?.db || d; if (db && Array.isArray(db.projects)) read = { at, places: [...db.projects, db.general].filter((p) => p?.watches?.length).map(({ id, name, aws, watches }) => ({ id, name, aws, watches })) };
      }
    }
    return read.places;
  };
}

let opening = null; // what a clicked notification asks for, until the page takes it
const shown = new Set(); // a notification that isn't kept loses its click
function register(ipcMain) {
  const electron = require('electron'), { app } = electron, { windows, alive: open, showMainWindow } = require('./windows');
  const page = () => open(windows.main), changed = () => page()?.webContents.send('alerts-changed');
  function tell({ title, body, target, kind = 'failed', quiet = false }) {
    const looking = !!page()?.isFocused?.();
    if (!quiet) page()?.webContents.send('alert', { title, body, target, kind, looking });
    if (looking) return;
    const reveal = () => { opening = target; showMainWindow(); changed(); };
    // An unsigned Mac app gets no notifications from the system: its icon in the Dock and the message in the window are left.
    const unheard = () => app.dock?.bounce('critical');
    app.dock?.setBadge('!'); if (process.platform !== 'darwin') page()?.flashFrame?.(true);
    const { Notification } = electron;
    if (Notification?.isSupported()) {
      const n = new Notification({ title, body }); shown.add(n);
      const done = () => shown.delete(n);
      n.on('click', () => { done(); reveal(); }); n.on('close', done); n.on('failed', () => { done(); unheard(); }); n.show();
    } else unheard();
  }
  app.on('browser-window-focus', () => app.dock?.setBadge(''));

  const dir = app.getPath('userData'), { openValue } = require('./secrets'), vault = require('./vault');
  const watcher = createWatcher({ dir: path.join(dir, 'alerts'), places: savedPlaces(path.join(dir, 'db.json')), tell, changed,
    aws: (op, args) => require('./aws').aws()(op, args), gitlab: (op, args) => require('./gitlab').gitlab()(op, args),
    proxy: async (v) => { if (!v) return ''; await vault.ready(); return (await openValue(v, vault.decrypt)).value || ''; } });
  const guard = (fn) => async (_e, opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };
  ipcMain.handle('alerts-state', guard(() => { const o = opening; opening = null; return { states: watcher.states(), opening: o }; }));
  ipcMain.handle('alerts-check', guard(async () => { await watcher.look({ again: true }); return {}; }));
  ipcMain.handle('alerts-seen', guard(({ ids }) => { watcher.seen(Array.isArray(ids) ? ids : []); changed(); }));
  // A schedule's own message, which the page shows itself (renderer/app/actions/schedules.js)
  ipcMain.handle('alerts-tell', guard(async ({ title, body, target }) => { tell({ title: String(title), body: await require('./schedules').cleaned(body || ''), target, quiet: true }); }));
  const timer = setInterval(() => watcher.look(), TICK); timer.unref?.();
  setTimeout(() => { watcher.tidy(); watcher.look(); }, 5000).unref?.();
  app.on('before-quit', () => clearInterval(timer));
}

module.exports = { createWatcher, savedPlaces, compare, failureText, register };
