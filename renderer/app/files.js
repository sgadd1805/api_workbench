// Project files: the ones open in the editor, the Files view's tree, and what the file index says about each folder
// (views/files.js and views/filesearch.js draw them, actions/files.js and actions/filesearch.js change them).
import { relPath } from '../shared/paths.js';

export const baseName = (p) => p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
export const dirName = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/'), p.lastIndexOf('\\')));
// One way of writing each path, so a file has one tab however it was reached.
export const onePath = (p) => (/^[A-Za-z]:|^\\\\/.test(p) ? p.replace(/\//g, '\\').replace(/^[a-z]:/, (d) => d.toUpperCase()) : p.replace(/(?!^)\/{2,}/g, '/'));

// ---- open files. path → { path, state: 'new' | 'loading' | 'ready' | 'cannot', cannot: why it can't be shown, image,
//   bom, eol, readOnly, seen: { mtimeMs, size } its text is based on, view: the editor (codeeditor.js), saved: its text on
//   disk, mode: a Markdown file's 'live' | 'source' | 'read', reading: the element it's read in, dirty, outside: '' | 'edited' | 'gone' (changed by something else while dirty, or deleted), el, top, goto }
export const openFiles = new Map();
export function fileDoc(path) {
  if (!openFiles.has(path)) openFiles.set(path, { path, state: 'new', cannot: '', image: '', bom: false, eol: '\n', readOnly: '', seen: null, view: null, saved: null, dirty: false, outside: '', el: null, top: 0, goto: null });
  return openFiles.get(path);
}
export const isDirty = (path) => !!openFiles.get(path)?.dirty;
// A new file that hasn't been saved anywhere: its path only names it (main/projectfiles.js says in which folder).
export const isUntitled = (path) => /[\\/]untitled[\\/]Untitled-\d+$/.test(path);
// The file in front, when it's shown as text to edit rather than as an image or a page to read.
export const frontDoc = (S) => { const doc = S.page === 'file' && openFiles.get(S.file); return doc?.view && doc.mode !== 'read' ? doc : null; };
// The file opened with one click: the next one takes its tab, unless it's edited or double-clicked.
export const preview = { path: null };

// The smallest edit that turns one text into the other → { from, to, insert }, or null when they're the same.
export function editBetween(a, b) {
  if (a === b) return null;
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

// What a file indents with, from its own lines: '\t', or 2 / 4 / 8 spaces.
export function indentOf(text) {
  let tabs = 0, last = 0;
  const steps = {};
  for (const line of text.slice(0, 60000).split('\n')) {
    if (!line.trim()) continue;
    if (line[0] === '\t') { tabs++; continue; }
    const n = /^ */.exec(line)[0].length, by = Math.abs(n - last);
    if (by > 1 && by <= 8) steps[by] = (steps[by] || 0) + 1;
    last = n;
  }
  const [by, times] = Object.entries(steps).sort((a, b) => b[1] - a[1])[0] || [2, 0];
  return tabs > times ? '\t' : ' '.repeat([2, 4, 8].includes(+by) ? +by : 2);
}

// "Order.java:42" or "Order.java:42:7" → { query, line, col }
export function placeIn(typed) {
  const m = /^(.*?)(?::(\d+))?(?::(\d+)?)?$/.exec(typed.trim());
  return { query: m[1], line: +m[2] || 0, col: +m[3] || 1 };
}

// ---- the Files view, one tree per code folder for the session. Paths in it are from the folder, with "/".
const trees = new Map();
// vault: the folder as an Obsidian vault, which leaves out hidden folders
export function treeOf(folder, vault = false) {
  const key = vault ? `vault:${folder}` : folder;
  if (!trees.has(key)) trees.set(key, { folder, vault, open: new Set(['']), kids: new Map(), error: '', at: '' }); // at: the row in focus
  return trees.get(key);
}

// The rows on screen, top to bottom → [{ path, name, dir, ignored, open, level }], or { more } where a folder is cut short.
const MOST = 2000;
export function rowsOf(tree) {
  const out = [];
  (function add(dir, level) {
    const kids = tree.kids.get(dir) || [];
    for (const k of kids.slice(0, MOST)) {
      const path = dir ? `${dir}/${k.name}` : k.name, open = k.dir && tree.open.has(path);
      out.push({ path, name: k.name, dir: k.dir, ignored: k.ignored, open, level });
      if (open) add(path, level + 1);
    }
    if (kids.length > MOST) out.push({ more: kids.length - MOST, level });
  })('', 1);
  return out;
}

// Changed files of the Git page's overview, for the tree → Map(path from the folder → 'M' | 'A' | '?' | 'R' | 'D' | '!').
// The folders above them are in it too, as '.'.
export function gitMarks(folder, overview) {
  const marks = new Map(); if (!overview) return marks;
  for (const f of overview.files) {
    const full = `${overview.repo}/${f.path}`, rel = relPath(folder, full); if (rel === full) continue;
    marks.set(rel, f.conflict ? '!' : f.untracked ? '?' : (f.unstaged ? f.y : f.x));
    for (let i = rel.lastIndexOf('/'); i > 0; i = rel.lastIndexOf('/', i - 1)) { const d = rel.slice(0, i); if (marks.has(d)) break; marks.set(d, '.'); }
  }
  return marks;
}

// ---- the index: folder → { files, building: { done, of } | null }
export const indexes = new Map();

// ---- searching in files: one search for the app, shown in the Search view
export const find = { query: '', to: '', caseSensitive: false, word: false, regex: false, include: '', exclude: '', folder: '', result: null, error: '', running: false, closed: new Set(), at: '' };
