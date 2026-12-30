'use strict';
// Every time a Markdown file was opened, here or in VS Code (its extension adds a line of its own, also while its backend isn't
// running): userData/md-history.jsonl, a line { path, at } each, the newest last. Nothing is dropped by age or number. at is 0 for a
// file that was opened before this was kept. A line is appended in one write, so several programs can add to the file.
// Must not require Electron at load time.
const fs = require('fs');
const path = require('path');
const { replaceFile } = require('./fsutil');

const FILE = 'md-history.jsonl';
const isMarkdown = (p) => typeof p === 'string' && /\.(md|markdown)$/i.test(p);
// One way of writing a path: VS Code has Windows drives in lower case, the app in upper.
const onePath = (p) => { if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw new Error('Not a file path'); return path.normalize(p).replace(/^[a-z]:/, (d) => d.toUpperCase()); };
// The path from a folder that was there → where it is now, for the file itself or any inside a folder; null when it's neither.
const under = (from, p, to) => (p === from ? to : p.startsWith(from + path.sep) ? to + p.slice(from.length) : null);

function createMdHistory({ dir, now = Date.now }) {
  const file = path.join(dir, FILE);
  const read = () => {
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return text.split('\n').flatMap((line) => { try { const { path: p, at } = JSON.parse(line); return isMarkdown(p) && Number.isFinite(at) ? [{ path: p, at }] : []; } catch { return []; } }); // cut short
  };
  const lines = (list) => list.map((e) => `${JSON.stringify(e)}\n`).join('');
  const add = (list) => { if (!list.length) return; fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.appendFileSync(file, lines(list), { mode: 0o600 }); };
  const change = (fn) => { const old = read(), list = fn(old); if (list.length !== old.length || list.some((e, i) => e !== old[i])) replaceFile(file, lines(list), { mode: 0o600 }); };
  return {
    note(p) { if (isMarkdown(p)) add([{ path: onePath(p), at: now() }]); },
    // Files known from before, newest first, that aren't in it yet.
    before(paths) { const known = new Set(read().map((e) => e.path)); add([...new Set(paths.filter(isMarkdown).map(onePath))].filter((p) => !known.has(p)).reverse().map((p) => ({ path: p, at: 0 }))); },
    // → { entries: newest first, gone: [path] no longer on disk }
    async list() {
      const entries = read().reverse().sort((a, b) => b.at - a.at), gone = [];
      await Promise.all([...new Set(entries.map((e) => e.path))].map((p) => fs.promises.stat(p).catch((err) => { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') gone.push(p); })));
      return { entries, gone };
    },
    moved(from, to) { const a = onePath(from), b = onePath(to); change((list) => list.map((e) => { const p = under(a, e.path, b); return p && isMarkdown(p) ? { ...e, path: p } : e; })); },
    forget(p) { const gone = onePath(p); change((list) => list.filter((e) => e.path !== gone)); },
    clear() { fs.rmSync(file, { force: true }); },
  };
}

let made = null;
const mdHistory = () => (made ||= createMdHistory({ dir: require('electron').app.getPath('userData') }));

function register(ipcMain) {
  const OPS = {
    note: ({ path: p }) => mdHistory().note(p), before: ({ paths }) => mdHistory().before(paths), list: () => mdHistory().list(),
    moved: ({ from, to }) => mdHistory().moved(from, to), forget: ({ path: p }) => mdHistory().forget(p), clear: () => mdHistory().clear(),
    open: () => ({ here: true }), // the page opens it itself; the VS Code extension answers this with VS Code's own editor
  };
  ipcMain.handle('md-history', async (_e, args) => {
    try { if (!Object.hasOwn(OPS, args?.op)) throw new Error('Unknown operation'); return { ok: true, ...await OPS[args.op](args) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { createMdHistory, isMarkdown, mdHistory, register, FILE };
