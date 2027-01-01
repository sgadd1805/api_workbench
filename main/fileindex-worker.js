'use strict';
// The file index (main/fileindex.js starts this as a worker thread, so a large project never holds the app up): for each
// folder in use, its files as git sees them (not the ignored ones), and a small filter per file that says which files
// can hold a text (main/filesearch.js). Watches the folder, and keeps the filters on disk for the next start.
// An Obsidian vault (vault: true) is listed as Obsidian does: every file, whatever Git ignores, but nothing in a hidden folder.
const { parentPort, workerData } = require('worker_threads');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { filterOf, mayHold, compile, search, globs, rank, piecesOf } = require('./filesearch');
const { tagsIn, hasTag } = require('./notetags');
const { readNote } = require('./dataview/notes');
const { Vault, answer } = require('./dataview/engine');
const { SETTINGS } = require('./dataview/values');

const MAX_FILES = 300000, MAX_TEXT = 3 * 1024 * 1024, AT_ONCE = 24, MAX_ROOTS = 6, MAX_WATCHES = 6000;
const SKIP = new Set(['.git', 'node_modules', 'target', 'build', 'dist', 'out', '.gradle', '.idea', '.venv', 'venv', '__pycache__']);
const hidden = (p) => p.split('/').some((x) => x[0] === '.' || x === 'node_modules'); // in a vault
const roots = new Map(); // folder (and whether as a vault) → Root, the most recently used last

const git = (cwd, args) => new Promise((resolve, reject) => {
  execFile('git', args, { cwd, maxBuffer: 256 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } }, (err, out) => (err ? reject(err) : resolve(out.split('\0').filter(Boolean))));
});

async function inTurns(list, work, atOnce = AT_ONCE) {
  let i = 0;
  await Promise.all(Array.from({ length: atOnce }, async () => { while (i < list.length) await work(list[i++]); }));
}

// → { files: [path from the folder, with "/"], ignored: folders git ignores, ending in "/" (null outside a repository) }
async function listFiles(root, vault) {
  if (!vault) try {
    const [files, gone, ignored] = await Promise.all([
      git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']), git(root, ['ls-files', '-z', '--deleted']),
      git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']),
    ]);
    const missing = new Set(gone);
    return { files: [...new Set(files)].filter((f) => !missing.has(f) && !f.endsWith('/')).slice(0, MAX_FILES), ignored: ignored.filter((d) => d.endsWith('/')) };
  } catch { /* not a repository, or no git */ }
  const files = [];
  let dirs = [''];
  while (dirs.length && files.length < MAX_FILES) {
    const next = [];
    await inTurns(dirs, async (dir) => {
      for (const d of await fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])) {
        const rel = dir ? `${dir}/${d.name}` : d.name;
        if (vault ? hidden(d.name) : d.isDirectory() && SKIP.has(d.name)) continue;
        if (d.isDirectory()) next.push(rel); else if (d.isFile()) files.push(rel);
      }
    });
    dirs = next;
  }
  return { files: files.slice(0, MAX_FILES), ignored: null };
}

class Root {
  constructor(folder, vault) {
    this.folder = folder; this.vault = vault;
    this.files = new Map(); // path → { lower, size, mtime, filter: Uint8Array | null (not read yet), skip: binary or too large }
    this.ignored = null; this.watchers = new Map(); this.touched = new Set(); this.dirty = false; this.closed = false;
    this.cache = path.join(workerData.dir, crypto.createHash('sha256').update(vault ? `${folder}\0vault` : folder).digest('hex').slice(0, 24) + '.idx');
    this.listed = this.list().then(() => { this.reading = this.read([...this.files.keys()], true); });
  }

  // Reads the list again → the files that are new or gone
  async list() {
    const began = Date.now(), { files, ignored } = await listFiles(this.folder, this.vault);
    this.ignored = ignored;
    const now = new Set(files), added = [], removed = [];
    for (const f of this.files.keys()) if (!now.has(f)) { this.files.delete(f); removed.push(f); }
    for (const f of files) if (!this.files.has(f)) { this.files.set(f, { lower: f.toLowerCase(), size: 0, mtime: 0, filter: null, skip: false }); added.push(f); }
    if (added.length || removed.length) this.asVault = null;
    this.listTook = Date.now() - began; this.listedAt = Date.now();
    this.watch();
    return { added, removed };
  }

  // Brings the filters of these files up to date.
  async read(paths, first = false) {
    if (first) { await this.load(); this.building = { done: 0, of: paths.length }; this.tell('state'); }
    let at = Date.now();
    await inTurns(paths, async (p) => {
      if (this.closed) return;
      await this.readOne(p);
      if (!first) return;
      this.building.done++;
      if (Date.now() - at > 400) { at = Date.now(); this.tell('state'); }
    });
    if (first) { this.building = null; this.tell('state'); }
    if (this.dirty && !this.closed) this.saveSoon();
  }
  async readOne(p) {
    const f = this.files.get(p); if (!f) return;
    try {
      const file = path.join(this.folder, p), st = await fs.promises.stat(file);
      if (!st.isFile()) { this.files.delete(p); return; } // a submodule
      if ((f.filter || f.skip) && f.size === st.size && f.mtime === st.mtimeMs) return;
      let filter = null, skip = st.size > MAX_TEXT;
      if (!skip) { const text = textOf(await fs.promises.readFile(file)); if (text == null) skip = true; else filter = filterOf(text); }
      Object.assign(f, { size: st.size, mtime: st.mtimeMs, filter, skip }); this.dirty = true;
    } catch (err) { if (err.code === 'ENOENT') this.files.delete(p); else Object.assign(f, { filter: null, skip: false }); }
  }

  // ---- on disk: a line of JSON, then every filter
  async load() {
    const raw = await fs.promises.readFile(this.cache).catch(() => null); if (!raw) return;
    try {
      const end = raw.indexOf(10), head = JSON.parse(raw.subarray(0, end).toString());
      if (head.version !== 1 || head.folder !== this.folder) return;
      let at = end + 1;
      for (const [p, size, mtime, length] of head.files) {
        const f = this.files.get(p);
        if (f && at + length <= raw.length) Object.assign(f, { size, mtime, skip: !length, filter: length ? new Uint8Array(raw.subarray(at, at + length)) : null });
        at += length;
      }
    } catch { /* unreadable: it's built again */ }
  }
  saveSoon() { clearTimeout(this.saving); this.saving = setTimeout(() => this.save().catch(() => { /* only a cache */ }), 5000); }
  async save() {
    this.dirty = false;
    const done = [...this.files].filter(([, f]) => f.filter || f.skip);
    const head = JSON.stringify({ version: 1, folder: this.folder, files: done.map(([p, f]) => [p, f.size, f.mtime, f.filter?.length || 0]) });
    await fs.promises.mkdir(workerData.dir, { recursive: true });
    const tmp = `${this.cache}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, Buffer.concat([Buffer.from(head + '\n'), ...done.filter(([, f]) => f.filter).map(([, f]) => f.filter)]));
    await fs.promises.rename(tmp, this.cache);
  }

  // ---- following changes
  watch() {
    if (this.closed) return;
    const on = (dir, opts) => {
      try {
        const w = fs.watch(path.join(this.folder, dir), opts, (_type, name) => this.touch(name == null ? '' : [dir, String(name).replace(/\\/g, '/')].filter(Boolean).join('/')));
        w.on('error', () => { w.close(); this.watchers.delete(dir); });
        this.watchers.set(dir, w);
      } catch { /* gone, or the system's limit on watches */ }
    };
    // macOS and Windows watch a whole tree at once. Linux needs a watch per folder: only those with files that count.
    if (process.platform !== 'linux') { if (!this.watchers.size) on('', { recursive: true }); return; }
    const want = new Set(['']);
    for (const p of this.files.keys()) for (let i = p.lastIndexOf('/'); i > 0 && !want.has(p.slice(0, i)); i = p.lastIndexOf('/', i - 1)) want.add(p.slice(0, i));
    for (const [dir, w] of this.watchers) if (!want.has(dir)) { w.close(); this.watchers.delete(dir); }
    for (const dir of want) if (!this.watchers.has(dir) && this.watchers.size < MAX_WATCHES) on(dir, {});
  }
  touch(p) {
    if (p === '.git' || p.startsWith('.git/') || this.isIgnored(p)) return;
    this.touched.add(p);
    if (!this.timer) this.timer = setTimeout(() => this.update(), 250);
  }
  isIgnored(p) { return this.vault ? hidden(p) : this.ignored ? this.ignored.some((d) => p.startsWith(d) || p + '/' === d) : p.split('/').some((x) => SKIP.has(x)); }
  async update() {
    // Something new or gone means asking git for the list again, though not over and over in a slow repository.
    const rest = this.listedAt + Math.min(10000, this.listTook * 4) - Date.now();
    const paths = [...this.touched], known = paths.filter((p) => this.files.has(p));
    const stay = new Set();
    await inTurns(known, async (p) => { if (await fs.promises.stat(path.join(this.folder, p)).then((s) => s.isFile(), () => false)) stay.add(p); });
    const list = paths.some((p) => !stay.has(p) || /(^|\/)\.gitignore$/.test(p));
    if (list && rest > 0) { this.timer = setTimeout(() => this.update(), rest); return; }
    for (const p of paths) this.touched.delete(p);
    this.timer = null;
    await this.listed;
    const { added, removed } = list ? await this.list() : { added: [], removed: [] };
    const changed = [...stay];
    await this.read([...changed, ...added]);
    if (added.length || removed.length || changed.length) this.tell('changed', { paths: [...changed, ...added, ...removed].slice(0, 500), list: added.length + removed.length > 0 });
    if (this.touched.size && !this.timer) this.timer = setTimeout(() => this.update(), 250);
  }
  tell(event, extra = {}) { if (!this.closed) parentPort.postMessage({ event, folder: this.folder, ...this.state(), ...extra }); }
  state() { return { files: this.files.size, building: this.building || null }; }
  close() { this.closed = true; clearTimeout(this.timer); clearTimeout(this.saving); for (const w of this.watchers.values()) w.close(); return this.dirty ? this.save().catch(() => { /* only a cache */ }) : null; }
}

// A file's text, or null for a binary one.
function textOf(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  return buf.subarray(0, 8000).includes(0) ? null : buf.toString('utf8');
}

async function rootOf(folder, vault = false) {
  const at = path.resolve(folder), key = vault ? `${at}\0vault` : at;
  let r = roots.get(key);
  if (!r) { if (!(await fs.promises.stat(at)).isDirectory()) throw new Error(`${folder} is not a folder`); r = roots.get(key) || new Root(at, vault); }
  roots.delete(key); roots.set(key, r);
  for (const [k, old] of roots) { if (roots.size <= MAX_ROOTS) break; old.close(); roots.delete(k); }
  await r.listed;
  return r;
}

// Each note's tags, read once for as long as the note stays the same.
async function tagsOf(r, each) {
  await inTurns([...r.files].filter(([p, f]) => MARKDOWN.test(p) && !f.skip), async ([p, f]) => {
    const file = path.join(r.folder, p), st = await fs.promises.stat(file).catch(() => null); if (!st) return;
    if (!f.tags || f.tags.size !== st.size || f.tags.mtime !== st.mtimeMs) {
      const buf = st.size <= MAX_TEXT ? await fs.promises.readFile(file).catch(() => null) : null;
      f.tags = { size: st.size, mtime: st.mtimeMs, list: tagsIn((buf && textOf(buf)) || '') };
    }
    if (f.tags.list.length) each(p, f.tags.list);
  });
}

// What each note holds for Dataview, read once for as long as the note stays the same.
async function notesOf(r) {
  const notes = new Map(); let changed = false;
  await inTurns([...r.files].filter(([p, f]) => MARKDOWN.test(p) && !f.skip), async ([p, f]) => {
    const file = path.join(r.folder, p), st = await fs.promises.stat(file).catch(() => null); if (!st) { changed ||= !!f.note; f.note = null; return; }
    if (!f.note || f.note.size !== st.size || f.note.mtime !== st.mtimeMs) {
      const buf = st.size <= MAX_TEXT ? await fs.promises.readFile(file).catch(() => null) : null;
      f.note = { size: st.size, mtime: st.mtimeMs, ctime: st.birthtimeMs || Math.min(st.ctimeMs, st.mtimeMs), note: readNote((buf && textOf(buf))?.replace(/^\ufeff/, '') || '') }; changed = true;
    }
    notes.set(p, f.note);
  });
  if (changed || !r.asVault) r.asVault = new Vault(notes, r.files.keys());
  return r.asVault;
}
const jsonIn = async (r, file) => { try { return JSON.parse(await fs.promises.readFile(path.join(r.folder, '.obsidian', file), 'utf8')) || {}; } catch { return {}; } };
const bookmarked = (items) => (Array.isArray(items) ? items.flatMap((i) => (i?.type === 'file' ? [i.path] : bookmarked(i?.items))) : []);

const MARKDOWN = /\.(md|markdown)$/i, LINKED = /\.(md|markdown|png|jpe?g|gif|webp|bmp|ico)$/i;
let searching = 0;
const OPS = {
  async open({ folder, vault }) { return (await rootOf(folder, vault)).state(); },
  // Files whose path fits what was typed, best first → [path]
  async find({ folder, vault, query, limit = 60 }) {
    const r = await rootOf(folder, vault), q = query.toLowerCase().replace(/\\/g, '/').replace(/\s+/g, '');
    if (!q) return { paths: [] };
    const out = [];
    for (const [p, f] of r.files) { const score = rank(p, f.lower, q); if (score >= 0) out.push([score, p]); }
    return { paths: out.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1)).slice(0, limit).map((x) => x[1]), of: out.length };
  },
  // Text in files. A newer search ends this one. → { found: [{ path, matches }], matches, more, looked (files read), ms }
  async search({ folder, vault, include, exclude, max = 2000, ...what }) {
    const mine = ++searching, began = Date.now(), r = await rootOf(folder, vault), { re, pieces } = compile(what);
    const yes = globs(include), no = globs(exclude), found = [];
    const paths = [...r.files].filter(([p, f]) => !f.skip && (!f.filter || mayHold(f.filter, pieces)) && (!yes || yes(p)) && !(no && no(p))).map(([p]) => p).sort();
    let matches = 0, looked = 0;
    await inTurns(paths, async (p) => {
      if (mine !== searching || matches >= max) return;
      const buf = await fs.promises.readFile(path.join(r.folder, p)).catch(() => null), text = buf && buf.length <= MAX_TEXT ? textOf(buf) : null;
      if (text == null || matches >= max) return;
      looked++;
      const list = search(text, re, max - matches);
      if (list.length) { found.push({ path: p, matches: list }); matches += list.length; }
    });
    if (mine !== searching) return { canceled: true };
    return { found: found.sort((a, b) => (a.path < b.path ? -1 : 1)), matches, more: matches >= max, looked, ms: Date.now() - began, building: r.building || null };
  },
  // The Markdown files and images (in a vault every file: a note can link to a PDF), for what links and [[names]] mean → [path]
  async names({ folder, vault }) { const r = await rootOf(folder, vault); return { paths: [...r.files.keys()].filter((p) => vault || LINKED.test(p)) }; },
  // How many notes have each tag, the most used first → { tags: [[tag, count]] }
  async tags({ folder, vault }) {
    const r = await rootOf(folder, vault), count = new Map();
    await tagsOf(r, (_p, tags) => { for (const t of tags) { const k = t.toLowerCase(), n = count.get(k) || [t, 0]; n[1]++; count.set(k, n); } });
    return { tags: [...count.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) };
  },
  // The notes with a tag, or one nested in it → [path]
  async tagged({ folder, vault, tag }) {
    const r = await rootOf(folder, vault), paths = [];
    await tagsOf(r, (p, tags) => { if (hasTag(tags, tag)) paths.push(p); });
    return { paths: paths.sort() };
  },
  // Reads the notes for the queries that come next, which may take a while the first time.
  async notes({ folder, vault }) { await notesOf(await rootOf(folder, vault)); return {}; },
  // Dataview queries in the note `file` (its path from the vault): [{ text, inline }] → { answers: [dataview/engine.js's] }
  async dataview({ folder, vault, file, asked }) {
    const r = await rootOf(folder, vault), notes = await notesOf(r), own = await jsonIn(r, 'plugins/dataview/data.json');
    notes.starred = new Set(bookmarked((await jsonIn(r, 'bookmarks.json')).items)); notes.pages.clear();
    return { answers: answer(notes, file, asked, Object.fromEntries(Object.entries(own).filter(([k, v]) => k in SETTINGS && typeof v === typeof SETTINGS[k]))) };
  },
  // Lines of Markdown files that hold a link and one of `texts`, outside code blocks → { found: [{ path, lines: [{ line, text }] }] }
  async linking({ folder, vault, texts }) {
    const r = await rootOf(folder, vault), low = texts.map((x) => x.toLowerCase()), pieces = low.map((x) => piecesOf([x])), found = [];
    await inTurns([...r.files].filter(([p, f]) => MARKDOWN.test(p) && !f.skip && (!f.filter || pieces.some((x) => mayHold(f.filter, x)))).map(([p]) => p), async (p) => {
      const buf = await fs.promises.readFile(path.join(r.folder, p)).catch(() => null), text = buf && buf.length <= MAX_TEXT ? textOf(buf) : null; if (text == null) return;
      const lines = []; let fence = '', n = 0;
      for (const l of text.split('\n')) {
        n++;
        const f = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(l)?.[1];
        if (f) { if (!fence) fence = f; else if (f[0] === fence[0] && f.length >= fence.length) fence = ''; continue; }
        if (!fence && l.length < 20000 && /\[\[|\]\(/.test(l)) { const s = l.toLowerCase(); if (low.some((x) => s.includes(x))) lines.push({ line: n, text: l.replace(/\r$/, '') }); }
      }
      if (lines.length) found.push({ path: p, lines });
    });
    return { found: found.sort((a, b) => (a.path < b.path ? -1 : 1)) };
  },
  // What a folder holds, folders first → [{ name, dir, ignored }]
  async children({ folder, vault, dir = '' }) {
    const r = await rootOf(folder, vault);
    const list = (await fs.promises.readdir(path.join(r.folder, dir), { withFileTypes: true })).filter((d) => (vault ? !hidden(d.name) : d.name !== '.git' && d.name !== '.DS_Store'));
    const entries = await Promise.all(list.map(async (d) => {
      const p = dir ? `${dir}/${d.name}` : d.name, isDir = d.isDirectory() || (d.isSymbolicLink() && await fs.promises.stat(path.join(r.folder, p)).then((s) => s.isDirectory(), () => false));
      return { name: d.name, dir: isDir, ignored: isDir ? r.isIgnored(p) : r.ignored != null && !r.files.has(p) };
    }));
    return { entries: entries.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })) };
  },
  async close() { await Promise.all([...roots.values()].map((r) => r.close())); roots.clear(); return {}; },
};

parentPort.on('message', async ({ id, op, args }) => {
  try { parentPort.postMessage({ id, ok: true, ...(await OPS[op](args)) }); } catch (err) { parentPort.postMessage({ id, ok: false, error: err.message }); }
});
