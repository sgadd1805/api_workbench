// Markdown history (S.page === 'mdhistory'): every Markdown file that was opened, and when. main/mdhistory.js keeps it;
// views/mdhistory.js draws it, actions/mdhistory.js reads it.
import { groupByDay } from './history.js';

export const isMarkdown = (p) => /\.(md|markdown)$/i.test(p);
export const ROWS = 300; // drawn at first, and with each "Show more"
export const mdHistory = { entries: null, gone: new Set(), error: '', filter: '', by: 'day', rows: ROWS }; // entries: [{ path, at }], newest first

// Tells main; a failure (a full disk) never gets in the way of opening the file.
const tell = (op, args) => Promise.resolve(window.electronAPI.mdHistory?.(op, args)).catch(() => {});
let changed = () => {};
export const onMdHistory = (fn) => { changed = fn; };
export function noteMarkdown(path) { if (isMarkdown(path)) tell('note', { path }).then(() => changed()); }
export const markdownFilesMoved = (from, to) => tell('moved', { from, to }).then(() => changed());

export const matching = (entries, filter) => { const words = filter.toLowerCase().split(/\s+/).filter(Boolean); return words.length ? entries.filter((e) => { const p = e.path.toLowerCase(); return words.every((w) => p.includes(w)); }) : entries; };
// One row per file, the last opened first → [{ path, times: [at], newest first, without the unknown ones }]
export function filesOf(entries) {
  const files = new Map();
  for (const { path, at } of entries) { if (!files.has(path)) files.set(path, { path, times: [] }); if (at) files.get(path).times.push(at); }
  return [...files.values()];
}
// → [{ label, files }]: a file once in each day it was opened. The ones from before this was kept come last, under label ''.
export function daysOf(entries, now = Date.now()) {
  const days = groupByDay(entries.filter((e) => e.at), now).map((d) => ({ label: d.label, files: filesOf(d.entries) })), before = filesOf(entries.filter((e) => !e.at));
  return before.length ? [...days, { label: '', files: before }] : days;
}
