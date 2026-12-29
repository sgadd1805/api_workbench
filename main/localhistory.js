'use strict';
// Local history: a file's text each time it's saved here or changes on disk, without Git. Kept in userData/local-history, a folder
// per file: index.json { path, versions: [{ id, at, size, why }], oldest first } and each text as <id>.gz, id being its hash.
// at tells two versions apart: a text can come back, and is kept once.
// why: 'opened' (as it was before this app touched it) | 'saved' | 'disk' | 'restored' | 'deleted'
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { replaceFile } = require('./fsutil');

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip), DAY = 864e5;
const MAX_FILE = 2 * 1024 * 1024, MAX_VERSIONS = 100, MAX_TOTAL = 300 * 1024 * 1024;
const TOGETHER = 10 * 1000; // saves this close count as one
const MANY = 200; // more files than this at once is a branch switch or a build: Git has the one, nobody wants the other
const SECRET = /^(\.env(\..*)?|\.netrc|\.pgpass|\.npmrc|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|jks|keystore|kdbx))$/i;
const full = (p) => { if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw new Error('Not a file path'); return path.resolve(p); };
const inside = (folder, p) => { const rel = path.relative(folder, p); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
const KEY = /^[0-9a-f]{32}$/, ID = /^[0-9a-f]{32}$/;
const hashOf = (x) => crypto.createHash('sha256').update(x).digest('hex').slice(0, 32);

function createLocalHistory({ dir, now = Date.now }) {
  let on = false, days = 30, sinceSweep = 0;
  let last = Promise.resolve(); // one after another
  const inOrder = (work) => { const it = last.then(work); last = it.catch(() => {}); return it; };
  const folderOf = (p) => path.join(dir, hashOf(p));
  const blob = (folder, id) => { if (!ID.test(id)) throw new Error('No such version'); return path.join(folder, `${id}.gz`); };
  const load = async (folder) => { try { const x = JSON.parse(await fs.promises.readFile(path.join(folder, 'index.json'), 'utf8')); return typeof x.path === 'string' && Array.isArray(x.versions) ? x : null; } catch { return null; } };
  const save = (folder, x) => replaceFile(path.join(folder, 'index.json'), JSON.stringify(x), { mode: 0o600 });
  const drop = (folder, gone, kept) => Promise.all([...new Set(gone.map((v) => v.id))].filter((id) => !kept.some((v) => v.id === id)).map((id) => fs.promises.rm(blob(folder, id), { force: true })));

  // Too many or too old go, but never the newest.
  function trim(versions) {
    const from = now() - days * DAY, keep = versions.filter((v, i) => i === versions.length - 1 || v.at >= from).slice(-MAX_VERSIONS);
    return { keep, gone: versions.filter((v) => !keep.includes(v)) };
  }

  // The file as it is on disk becomes a version, unless it's the newest already.
  async function take(p, why) {
    if (!on || SECRET.test(path.basename(p))) return;
    const st = await fs.promises.stat(p).catch(() => null); if (!st?.isFile() || st.size > MAX_FILE) return;
    const bytes = await fs.promises.readFile(p); if (bytes.subarray(0, 8000).includes(0)) return;
    const folder = folderOf(p), x = await load(folder) || { path: p, versions: [] }, newest = x.versions.at(-1), id = hashOf(bytes);
    if (newest?.id === id) { if (why === 'deleted' || why === 'restored') { newest.why = why; save(folder, x); } return; }
    if (!newest) await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(blob(folder, id), await gzip(bytes), { mode: 0o600 });
    if (why === 'opened' && newest) why = 'disk'; // it moved on while nobody was looking
    // Several quick saves are one version, but what was there before them stays.
    const gone = newest && x.versions.length > 1 && newest.why === why && (why === 'saved' || why === 'disk') && now() - newest.at < TOGETHER ? [x.versions.pop()] : [];
    x.versions.push({ id, at: Math.max(now(), (x.versions.at(-1)?.at || 0) + 1), size: bytes.length, why });
    const t = trim(x.versions); x.versions = t.keep;
    save(folder, x);
    await drop(folder, [...gone, ...t.gone], x.versions);
    if (++sinceSweep >= 300) await sweep();
  }
  // Never in the way of what it's recording.
  const note = (p, why) => inOrder(() => take(full(p), why)).catch(() => { /* full disk, no permission */ });
  function changed(folder, paths) { if (paths.length <= MANY) for (const rel of paths) note(path.join(folder, rel), 'disk'); }

  async function all() {
    const out = [];
    for (const name of await fs.promises.readdir(dir).catch(() => [])) if (KEY.test(name)) { const x = await load(path.join(dir, name)); if (x?.versions.length) out.push({ folder: path.join(dir, name), ...x }); }
    return out;
  }
  // Old versions go, then whole files, the longest untouched first, until it fits.
  async function sweep() {
    sinceSweep = 0;
    const files = await all(); let total = 0;
    for (const f of files) {
      const t = trim(f.versions), old = now() - f.versions.at(-1).at > days * DAY;
      if (old && !fs.existsSync(f.path)) { await fs.promises.rm(f.folder, { recursive: true, force: true }); f.bytes = 0; continue; }
      if (t.gone.length) { save(f.folder, { path: f.path, versions: t.keep }); await drop(f.folder, t.gone, t.keep); }
      f.bytes = 0; for (const n of await fs.promises.readdir(f.folder)) f.bytes += (await fs.promises.stat(path.join(f.folder, n)).catch(() => ({ size: 0 }))).size;
      total += f.bytes;
    }
    for (const f of files.filter((x) => x.bytes).sort((a, b) => a.versions.at(-1).at - b.versions.at(-1).at)) { if (total <= MAX_TOTAL) break; await fs.promises.rm(f.folder, { recursive: true, force: true }); total -= f.bytes; }
    return total;
  }

  return {
    note, changed,
    set(s) { on = !!s.on; days = Math.min(3650, Math.max(1, Number(s.days) || 30)); if (on) inOrder(sweep).catch(() => {}); return {}; },
    list: ({ path: p }) => inOrder(async () => ({ versions: ((await load(folderOf(full(p))))?.versions || []).reverse() })), // newest first
    get: ({ path: p, id }) => inOrder(async () => ({ text: (await gunzip(await fs.promises.readFile(blob(folderOf(full(p)), id)))).toString('utf8') })),
    // Files of a folder that have versions, the last changed first
    recent: ({ folder }) => inOrder(async () => ({ files: (await all()).filter((f) => inside(full(folder), f.path)).map((f) => ({ path: path.relative(folder, f.path).split(path.sep).join('/'), count: f.versions.length, at: f.versions.at(-1).at, why: f.versions.at(-1).why, gone: !fs.existsSync(f.path) })).sort((a, b) => b.at - a.at) })),
    // What's on disk now becomes a version first, so this can be undone the same way.
    restore: ({ path: p, id }) => inOrder(async () => {
      const file = full(p), bytes = await gunzip(await fs.promises.readFile(blob(folderOf(file), id)));
      if (on) await take(file, 'opened');
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, bytes);
      await take(file, 'restored');
      return {};
    }),
    remove: ({ path: p }) => inOrder(async () => { await fs.promises.rm(folderOf(full(p)), { recursive: true, force: true }); return {}; }),
    clear: () => inOrder(async () => { for (const name of await fs.promises.readdir(dir).catch(() => [])) if (KEY.test(name)) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true }); }),
    // A renamed file, or a folder's files, keep their versions.
    moved: (from, to) => inOrder(async () => {
      const a = full(from), b = full(to);
      const one = await load(folderOf(a)), files = one ? [{ folder: folderOf(a), ...one }] : (await all()).filter((f) => inside(a, f.path));
      for (const f of files) {
        const p = f.path === a ? b : path.join(b, path.relative(a, f.path)), next = folderOf(p), there = await load(next); if (next === f.folder) continue;
        await fs.promises.mkdir(next, { recursive: true, mode: 0o700 });
        for (const id of new Set(f.versions.map((v) => v.id))) await fs.promises.rename(blob(f.folder, id), blob(next, id));
        save(next, { path: p, versions: [...(there?.versions || []), ...f.versions].sort((x, y) => x.at - y.at) });
        await fs.promises.rm(f.folder, { recursive: true, force: true });
      }
    }).catch(() => {}),
    done: () => last,
  };
}

let shared = null;
// The app's one, for what saves files and follows folders
const localHistory = () => (shared ||= createLocalHistory({ dir: path.join(require('electron').app.getPath('userData'), 'local-history') }));

const OPS = new Set(['set', 'list', 'get', 'recent', 'restore', 'remove']);
function register(ipcMain) {
  ipcMain.handle('local-history', async (_e, { op, ...args }) => {
    try { if (!OPS.has(op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...(await localHistory()[op](args)) }; } catch (err) { return { ok: false, error: err.code === 'ENOENT' ? 'This version is no longer kept' : err.message }; }
  });
}

module.exports = { createLocalHistory, localHistory, SECRET, register };
