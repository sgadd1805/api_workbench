'use strict';
// Automatic cleanup: recorded runs, pipeline runs and database snapshots past the limits the person chose (the Stored data page) are
// deleted when the app opens and after each run. Off until they have seen what would go: turnOn() takes the ids that were on the list
// and deletes no others then.
//
// The desktop app and the VS Code extension can share the data folder, so nothing here is only in memory:
//   retention.json: { version, on, seen: limits were once agreed to, limits: { runs, pipelines, snapshots: { last, days } }, lastRun: { at, count, bytes } | null }
//     last: how many of each task, pipeline or snapshot set stay; days: how old they may get; null: no limit
//   pins/<kind>/<id>: an empty file for each pinned one, so two programs can't overwrite each other's pins
//
// Always kept: what is pinned, the latest of each task and pipeline, the latest that worked, and a run that is going on, here or in
// another program. The snapshots of a recorded run stay and go with it. The runs of one repeat (run.repeat.id) stay and go together and
// count as one. What can't be read is left alone.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const path = require('path');
const { replaceFile } = require('./fsutil');

const KINDS = ['runs', 'pipelines', 'snapshots'];
const DIRS = { runs: 'job-runs', pipelines: 'pipeline-runs', snapshots: 'db-snapshots' };
const LIMITS = { runs: { last: 30, days: 90 }, pipelines: { last: 30, days: 90 }, snapshots: { last: 20, days: null } }; // suggested, until the person chooses
const DAY = 24 * 60 * 60 * 1000;
const GOING = 7 * DAY;       // a record that says running may be another program's, unless nothing was written to it for this long
const FRESH = 10 * 60 * 1000; // a snapshot this new may be one that a run is about to claim
const HEAD = 64 * 1024;

const safe = (id) => { const s = String(id ?? ''); if (!/^[\w-]+$/.test(s)) throw new Error('Bad id'); return s; };
const kindOf = (kind) => { if (!KINDS.includes(kind)) throw new Error(`Unknown kind ${kind}`); return kind; };
const absent = (err) => err.code === 'ENOENT' || err.code === 'ENOTDIR';

// ---- choosing

// items: [{ id, at (ms), good?, going?, pinned?, group? }] of one task, pipeline or set; always: keep the latest and the latest good one
// → { gone: [{ ...item, why: 'last' | 'days' }] newest first, pinned: how many stay only because they are pinned }
function choose(items, { last = null, days = null }, { now = Date.now(), always = true } = {}) {
  const units = new Map();
  for (const x of items) { const k = x.group ? `g:${x.group}` : `i:${x.id}`; if (!units.has(k)) units.set(k, []); units.get(k).push(x); }
  const at = (u) => Math.max(...u.map((x) => x.at));
  const sorted = [...units.values()].sort((a, b) => at(b) - at(a)), good = sorted.find((u) => u.some((x) => x.good));
  const out = { gone: [], pinned: 0 };
  sorted.forEach((u, i) => {
    const why = last !== null && i >= last ? 'last' : days !== null && now - at(u) > days * DAY ? 'days' : '';
    if (!why || u.some((x) => x.going) || (always && (i === 0 || u === good))) return;
    if (u.some((x) => x.pinned)) { out.pinned += u.length; return; }
    out.gone.push(...u.sort((a, b) => b.at - a.at).map((x) => ({ ...x, why })));
  });
  return out;
}

const limit = (v, what) => { if (v === null) return null; if (!Number.isInteger(v) || v < 1 || v > 100000) throw new Error(`Not a limit for ${what}: ${v}`); return v; };
const limitsOf = (given) => Object.fromEntries(KINDS.map((k) => [k, { last: limit(given?.[k]?.last, k), days: limit(given?.[k]?.days, k) }]));

// ---- reading the folders

// The part of a saved file before its body, which can be many megabytes. → null when it is gone or damaged; other problems throw
async function head(file) {
  let handle;
  try { handle = await fs.promises.open(file, 'r'); } catch (err) { if (absent(err)) return null; throw err; }
  let text;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD), 0, HEAD, 0);
    text = buffer.toString('utf8', 0, bytesRead);
    // In a string the quotes would be escaped, so this is the key itself
    const end = text.indexOf(',"body":');
    text = end > 0 ? `${text.slice(0, end)}}` : bytesRead < HEAD ? text : await fs.promises.readFile(file, 'utf8');
  } finally { await handle.close(); }
  try { const x = JSON.parse(text); return x && typeof x === 'object' ? x : null; } catch { return null; }
}
const names = async (dir) => { try { return await fs.promises.readdir(dir); } catch (err) { if (absent(err)) return []; throw err; } };
const stat = async (file) => { try { return await fs.promises.stat(file); } catch (err) { if (absent(err)) return null; throw err; } };

// use: { runs, pipelines, snapshots }: their remove(folder, id); live(id): whether a run is going on in this program; changed(taskId)
function createRetention({ dir, use, now = Date.now }) {
  const file = path.join(dir, 'retention.json'), pinFile = (kind, id) => path.join(dir, 'pins', kindOf(kind), safe(id));

  function settings() {
    const none = { on: false, seen: false, limits: LIMITS, lastRun: null };
    try {
      const x = JSON.parse(fs.readFileSync(file, 'utf8'));
      return x.version === 1 ? { on: x.on === true, seen: x.seen === true, limits: limitsOf(x.limits), lastRun: x.lastRun || null } : none;
    } catch { return none; } // none yet, or damaged: then nothing is deleted
  }
  const save = (change) => { const next = { version: 1, ...settings(), ...change }; replaceFile(file, JSON.stringify(next, null, 1), { mode: 0o600 }); return settings(); };

  const pinned = (kind, id) => fs.existsSync(pinFile(kind, id));
  function pin({ kind, id, on }) {
    const f = pinFile(kind, id);
    if (on) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, '', { mode: 0o600 }); } else fs.rmSync(f, { force: true });
  }
  const pins = async () => Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, await names(path.join(dir, 'pins', k))])));

  // Everything of one kind → [{ folder, items }], with unreadable: how many files couldn't be understood
  async function readAll(kind, one) {
    const base = path.join(dir, DIRS[kind]), out = { folders: [], unreadable: 0 };
    for (const folder of await names(base)) {
      const items = [];
      for (const n of await names(path.join(base, folder))) {
        if (!n.endsWith('.json')) continue;
        const id = n.slice(0, -5), f = path.join(base, folder, n), st = await stat(f); if (!st) continue;
        const x = await head(f), item = x && x.id === id ? await one(x, { f, st, folder }) : null;
        if (item && Number.isFinite(item.at)) items.push({ id, ...item }); else if (await stat(f)) out.unreadable++;
      }
      if (items.length) out.folders.push({ folder, items });
    }
    return out;
  }

  async function read() {
    const used = new Set(), t = now();
    const snapBytes = async (setId, id) => (setId && id ? (await stat(path.join(dir, DIRS.snapshots, String(setId), `${id}.json`)))?.size || 0 : 0);
    const runs = await readAll('runs', async (x, { f, st }) => {
      const own = [x.before, x.after].filter(Boolean), log = await stat(f.replace(/\.json$/, '.log'));
      for (const s of own) used.add(s);
      const written = Math.max(st.mtimeMs, log?.mtimeMs || 0), at = Date.parse(x.startedAt), open = x.state === 'running' || x.pending;
      return { at, name: x.task || '', state: open && !use.live(x.id) ? 'interrupted' : x.state, exitCode: x.exitCode ?? null, good: x.state === 'finished', group: x.repeat?.id || null,
        going: use.live(x.id) || (open && t - written < GOING) || (!!x.repeat && t - written < DAY),
        pinned: pinned('runs', x.id) || own.some((s) => pinned('snapshots', s)), bytes: st.size + (log?.size || 0) + await snapBytes(x.setId, x.before) + await snapBytes(x.setId, x.after) };
    });
    const pipelines = await readAll('pipelines', async (x, { st }) => ({ at: x.startedAt, state: x.state, good: x.state === 'passed', going: x.state === 'running' && t - st.mtimeMs < GOING, pinned: pinned('pipelines', x.id), bytes: st.size }));
    const snapshots = await readAll('snapshots', async (x, { st }) => ({ at: Date.parse(x.at), label: x.label || '', going: t - st.mtimeMs < FRESH, pinned: pinned('snapshots', x.id), bytes: st.size }));
    for (const s of snapshots.folders) s.items = s.items.filter((x) => !used.has(x.id));
    return { runs, pipelines, snapshots };
  }

  // What these limits would delete → { groups: [{ kind, folder, name, total, pinned, bytes, gone }], count, bytes, notes }
  async function plan(given = settings().limits) {
    const limits = limitsOf(given), all = await read(), groups = [], notes = [];
    for (const kind of KINDS) {
      // Whose snapshots a damaged run had isn't known, and they would look like the person's own
      if (kind === 'snapshots' && all.runs.unreadable) { notes.push('A recorded run can\'t be read, so no snapshots are deleted: one of them may be its own.'); continue; }
      for (const { folder, items } of all[kind].folders) {
        const { gone, pinned: stay } = choose(items, limits[kind], { now: now(), always: kind !== 'snapshots' });
        if (gone.length || stay) groups.push({ kind, folder, name: items.reduce((a, b) => (b.at > a.at ? b : a)).name || '', total: items.length, pinned: stay, bytes: gone.reduce((n, x) => n + x.bytes, 0), gone: gone.map(({ id, at, state, exitCode, label, bytes, why }) => ({ id, at, state, exitCode, label, bytes, why })) });
      }
    }
    return { groups, notes, count: groups.reduce((n, g) => n + g.gone.length, 0), bytes: groups.reduce((n, g) => n + g.bytes, 0) };
  }

  // only: ids that may go, or null for all of the plan's
  async function remove(p, only = null) {
    const done = { count: 0, bytes: 0 }, failed = [], tasks = new Set();
    for (const g of p.groups) for (const x of g.gone) {
      if ((only && !only.has(x.id)) || pinned(g.kind, x.id)) continue; // pinned since the plan was made
      try { use[g.kind].remove(g.folder, x.id); done.count++; done.bytes += x.bytes; if (g.kind === 'runs') tasks.add(g.folder); } catch (err) { failed.push(err.message); }
      await new Promise((r) => setImmediate(r));
    }
    for (const id of tasks) use.changed(id);
    return { ...done, failed };
  }

  let queue = Promise.resolve();
  const inTurn = (fn) => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };
  const note = (r) => (r.count ? save({ lastRun: { at: now(), count: r.count, bytes: r.bytes } }) : settings());

  // limits as they were on the page with the list, and seen: the ids on it
  const turnOn = ({ limits, seen }) => inTurn(async () => {
    if (!Array.isArray(seen)) throw new Error('The list of what would be deleted has to be seen first');
    const agreed = limitsOf(limits), p = await plan(agreed);
    save({ on: true, seen: true, limits: agreed });
    const r = await remove(p, new Set(seen));
    return { ...r, settings: note(r) };
  });
  const turnOff = () => save({ on: false });
  const sweep = () => inTurn(async () => {
    const s = settings(); if (!s.on) return { count: 0, bytes: 0, failed: [] };
    const r = await remove(await plan(s.limits)); note(r); return r;
  });

  // main/pipelines.js asks after each save, also while this is off: it has always kept the last 30 only. Once higher limits were
  // agreed to, turning the cleanup off doesn't bring the 30 back.
  function pipelineExcess(list, keep) {
    const s = settings(), last = !s.seen ? keep : s.on ? s.limits.pipelines.last : s.limits.pipelines.last === null ? null : Math.max(keep, s.limits.pipelines.last);
    return choose(list.map((x) => ({ id: x.id, at: x.startedAt, good: x.state === 'passed', going: x.state === 'running', pinned: pinned('pipelines', x.id) })), { last }, { now: now() }).gone.map((x) => x.id);
  }
  return { settings, pins, pin, plan, turnOn, turnOff, sweep, pipelineExcess };
}

// ---- in the app

let made = null, timer = null;
const shared = () => (made ||= (() => {
  const runs = require('./runs'), pipelines = require('./pipelines'), snapshots = require('./dbsnapshots'), { broadcast } = require('./windows');
  return createRetention({ dir: require('electron').app.getPath('userData'), use: { runs, pipelines: { remove: pipelines.removeRun }, snapshots, live: runs.isLive, changed: (taskId) => broadcast('job-run', { taskId }) } });
})());
// Shortly after the app opened or a run ended, several at once as one
function soon(ms = 5000) {
  clearTimeout(timer);
  timer = setTimeout(() => { shared().sweep().then((r) => { if (r.failed.length) console.error('Automatic cleanup:', r.failed.join('. ')); }, (err) => console.error('Automatic cleanup:', err.message)); }, ms);
  timer.unref?.();
}

function register(ipcMain) {
  const OPS = {
    state: async () => ({ settings: shared().settings(), pins: await shared().pins() }),
    plan: async ({ limits }) => ({ plan: await shared().plan(limits) }),
    on: (args) => shared().turnOn(args),
    off: () => ({ settings: shared().turnOff() }),
    pin: (args) => { shared().pin(args); },
  };
  ipcMain.handle('retention', async (_e, { op, ...args } = {}) => {
    try { if (!Object.hasOwn(OPS, op)) throw new Error('Unknown'); return { ok: true, ...await OPS[op](args) }; } catch (err) { return { ok: false, error: err.message }; }
  });
  soon(30_000);
}

module.exports = { createRetention, choose, LIMITS, excess: (list, keep) => shared().pipelineExcess(list, keep), soon, register };
