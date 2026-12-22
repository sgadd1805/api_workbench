'use strict';
// Files open in the editor and the Files view's operations on them. Text goes back exactly as it was read, apart from
// the edits: byte order mark and line ends included. What can't be kept that way opens read-only. Unsaved text is kept
// in drafts/ until it's saved or thrown away, so closing the app never loses it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { replaceFile } = require('./fsutil');
const { replaceText } = require('./filesearch');

const MAX_TEXT = 5 * 1024 * 1024, MAX_IMAGE = 20 * 1024 * 1024;
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon' };
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const stamp = (st) => ({ mtimeMs: st.mtimeMs, size: st.size });
const same = (st, seen) => st.mtimeMs === seen.mtimeMs && st.size === seen.size;
const full = (p) => { if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw new Error('Not a file path'); return path.resolve(p); };
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

// → { text, bom, eol: '\n' | '\r\n' | 'mixed', readOnly: why, mtimeMs, size }, { image: data URL } or { cannot: why }
async function read({ path: p }) {
  const file = full(p), st = await fs.promises.stat(file);
  if (!st.isFile()) return { cannot: 'This is not a file.' };
  const image = IMAGES[path.extname(file).toLowerCase()];
  if (st.size > (image ? MAX_IMAGE : MAX_TEXT)) return { cannot: `This file is too large to open here (${mb(st.size)}).`, ...stamp(st) };
  const raw = await fs.promises.readFile(file);
  if (image) return { image: `data:${image};base64,${raw.toString('base64')}`, ...stamp(st) };
  if ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff)) {
    return { text: new TextDecoder(raw[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(raw), bom: false, eol: '\n', readOnly: 'It is stored as UTF-16, which can only be viewed here.', ...stamp(st) };
  }
  if (raw.subarray(0, 8000).includes(0)) return { cannot: 'This is a binary file.', ...stamp(st) };
  const bom = raw.subarray(0, 3).equals(BOM), body = bom ? raw.subarray(3) : raw;
  let text, readOnly = '';
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body); } catch { text = body.toString('latin1'); readOnly = 'It is not stored as UTF-8, so it can only be viewed here.'; }
  const rest = text.replace(/\r\n/g, ''), crlf = rest.length !== text.length;
  const eol = rest.includes('\r') || (crlf && rest.includes('\n')) ? 'mixed' : crlf ? '\r\n' : '\n';
  return { text, bom, eol, readOnly, ...stamp(st) };
}

// seen: { mtimeMs, size } the edits are based on, or null to write regardless. → the new ones, or { changed: 'edited' |
// 'gone' } when the file isn't that any more. Written in place, which keeps links, permissions and owner.
async function write({ path: p, text, bom, seen }) {
  const file = full(p);
  if (seen) {
    const st = await fs.promises.stat(file).catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
    if (!st) return { changed: 'gone' };
    if (!same(st, seen)) return { changed: 'edited' };
  } else await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, bom ? Buffer.concat([BOM, Buffer.from(text)]) : text);
  return stamp(await fs.promises.stat(file));
}

// Replaces what a search found in one file. what: as filesearch.js's compile() takes it. → { count } or { count: 0, why }
async function replace({ path: p, what, to, save = write }) {
  const r = await read({ path: p });
  if (r.text === undefined || r.readOnly) return { count: 0, why: r.cannot || r.readOnly || 'This is not a text file.' };
  const { text, count } = replaceText(r.text, what, to);
  if (!count) return { count };
  const w = await save({ path: p, text, bom: r.bom, seen: r });
  return w.changed ? { count: 0, why: 'It changed just now.' } : { count };
}

// → for each path its { mtimeMs, size }, or null when it's gone
const check = async ({ paths }) => ({ now: await Promise.all(paths.map((p) => fs.promises.stat(full(p)).then(stamp, (err) => (err.code === 'ENOENT' || err.code === 'ENOTDIR' ? null : { unknown: true })))) });

async function create({ path: p, dir }) {
  const at = full(p);
  if (dir) {
    if (await fs.promises.lstat(at).catch(() => null)) throw new Error(`${path.basename(at)} is already there`);
    await fs.promises.mkdir(at, { recursive: true });
    return {};
  }
  await fs.promises.mkdir(path.dirname(at), { recursive: true });
  await fs.promises.writeFile(at, '', { flag: 'wx' }).catch((err) => { throw err.code === 'EEXIST' ? new Error(`${path.basename(at)} is already there`) : err; });
  return {};
}

async function rename({ from, to }) {
  const a = full(from), b = full(to), there = await fs.promises.lstat(b).catch(() => null);
  if (b.startsWith(a + path.sep)) throw new Error('A folder can\'t go inside itself');
  if (there) {
    // Only the letters' case changes, on a disk that ignores it: that's the same file.
    const now = await fs.promises.lstat(a);
    if (a === b || a.toLowerCase() !== b.toLowerCase() || now.ino !== there.ino || now.dev !== there.dev) throw new Error(`${path.basename(b)} is already there`);
  }
  await fs.promises.mkdir(path.dirname(b), { recursive: true });
  await fs.promises.rename(a, b);
  return {};
}

// ---- unsaved text: drafts/<hash of the path>.json { path, text, seen }
function draftsIn(dir) {
  const fileOf = (p) => path.join(dir, crypto.createHash('sha256').update(p).digest('hex').slice(0, 32) + '.json');
  let last = Promise.resolve(); // one after another, so an older text never lands on a newer one
  const inOrder = (work) => { const now = last.then(work); last = now.catch(() => {}); return now; };
  return {
    async get(p) {
      await last;
      try { const d = JSON.parse(await fs.promises.readFile(fileOf(p), 'utf8')); return d.path === p && typeof d.text === 'string' ? { text: d.text, seen: d.seen || null } : null; } catch { return null; }
    },
    async list() {
      const out = [];
      for (const name of await fs.promises.readdir(dir).catch(() => [])) if (name.endsWith('.json')) try { out.push(JSON.parse(await fs.promises.readFile(path.join(dir, name), 'utf8')).path); } catch { /* unreadable */ }
      return { paths: out.filter((p) => typeof p === 'string') };
    },
    keep: ({ path: p, text, seen }) => inOrder(async () => {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      await replaceFile(fileOf(p), JSON.stringify({ path: p, text, seen }), { mode: 0o600 });
      return {};
    }),
    drop: ({ path: p }) => inOrder(async () => { await fs.promises.rm(fileOf(p), { force: true }); return {}; }),
  };
}

function register(ipcMain) {
  const { app, shell } = require('electron');
  const drafts = draftsIn(path.join(app.getPath('userData'), 'drafts'));
  const history = require('./localhistory').localHistory();
  const save = async (o) => { await history.note(o.path, 'opened'); const r = await write(o); if (!r.changed) history.note(o.path, 'saved'); return r; };
  const ops = {
    read: async (o) => { const draft = await drafts.get(o.path); try { const r = await read(o); if (r.text !== undefined) history.note(o.path, 'opened'); return { ...r, draft }; } catch (err) { if (err.code === 'ENOENT') return { gone: true, draft }; throw err; } },
    // What a save replaces is kept too.
    write: save,
    replace: (o) => replace({ ...o, save }),
    // The same on text that isn't on disk yet
    replaceIn: async ({ text, what, to }) => replaceText(text, what, to),
    // Where new files live until they're saved somewhere: only a name, nothing is written there.
    untitled: async () => ({ dir: path.join(app.getPath('userData'), 'untitled') }),
    rename: async (o) => { const r = await rename(o); await history.moved(o.from, o.to); return r; },
    check, create, drafts: drafts.list, keep: drafts.keep, drop: drafts.drop,
    trash: async ({ path: p }) => { await history.note(p, 'deleted'); await shell.trashItem(full(p)); return {}; },
    reveal: async ({ path: p }) => { shell.showItemInFolder(full(p)); return {}; },
  };
  ipcMain.handle('project-file', async (_e, { op, ...args }) => {
    try { if (!Object.hasOwn(ops, op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...(await ops[op](args)) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { read, write, replace, check, create, rename, draftsIn, register };
