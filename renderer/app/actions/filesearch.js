// The Search view (text in the project's files) and opening a file by name (Ctrl/⌘+P). The file index answers both.
import { $ } from '../../shared/html.js';
import { joinPath, relPath, isAbsPath } from '../../shared/paths.js';
import { DB, S, currentProject, viewOpen } from '../store.js';
import { fileTabs } from '../groups.js';
import { find, placeIn, openFiles } from '../files.js';
import { renderSideView } from '../views/index.js';
import { renderFound, finderHtml, finderListHtml } from '../views/filesearch.js';
import { showView } from './panel.js';
import { notify } from '../../shared/notify.js';
import { openModal } from '../modal.js';
import { openFile, replaceInFiles, symbolsNow } from './files.js';

const index = (op, opts) => window.electronAPI.fileIndex(op, opts);
const folderNow = () => currentProject()?.codeFolder || '';

// ---- text in files
// What the results are of: replacing waits for them to match what's typed.
const lookedFor = () => JSON.stringify([find.folder, find.query, find.regex, find.word, find.caseSensitive, find.include, find.exclude]);
let timer = 0;
const soon = (ms = 180) => { clearTimeout(timer); timer = setTimeout(run, ms); };
async function run() {
  const folder = folderNow(), asked = find.asked = {};
  find.folder = folder;
  if (!folder || !find.query) { Object.assign(find, { result: null, error: '', running: false }); renderFound(); return; }
  const { query, caseSensitive, word, regex, include, exclude } = find;
  const r = await index('search', { folder, query, caseSensitive, word, regex, include, exclude });
  if (find.asked !== asked || r.canceled) return;
  const before = JSON.stringify(find.result?.found);
  find.done = lookedFor();
  Object.assign(find, r.ok ? { result: r, error: '' } : { result: null, error: r.error.replace(/^Invalid regular expression: /, 'Not a valid expression: ') });
  if (!r.ok || JSON.stringify(r.found) !== before || !$('fs-results')?.querySelector('.fs-count')) renderFound();
}
// The files changed, or the project's folder did.
export function searchAgain() { if (find.query && viewOpen('search')) soon(500); else if (find.folder !== folderNow()) find.result = null; }

export function openFileSearch({ text = '', include = null, replace = false } = {}) {
  if (replace) find.replacing = true;
  if (text) find.query = text;
  if (include !== null) find.include = include;
  if (!viewOpen('search')) showView('search'); else renderSideView();
  const el = $(replace && find.query ? 'fs-to' : 'fs-query'); el?.focus(); el?.select();
  if (find.query) run();
}
export const searchIn = (dir) => openFileSearch({ include: dir });

export function onFileSearchInput(el) {
  if (el.id === 'fs-to') { find.to = el.value; return true; }
  const key = { 'fs-query': 'query', 'fs-include': 'include', 'fs-exclude': 'exclude' }[el.id]; if (!key) return false;
  find[key] = el.value; if (key === 'query') find.closed.clear();
  soon(); return true;
}

// Replaces in the files named, or in all that were found. Each file as it was stays in its local history.
function replaceFound(paths) {
  const r = find.result; if (!r?.matches || !find.query || find.done !== lookedFor()) return;
  const what = { query: find.query, regex: find.regex, word: find.word, caseSensitive: find.caseSensitive }, to = find.to;
  const n = r.found.filter((f) => paths.includes(f.path)).reduce((sum, f) => sum + f.matches.length, 0), files = paths.length === 1 ? paths[0] : `${paths.length} files`;
  openModal({ title: `Replace ${n} ${n === 1 ? 'match' : 'matches'} in ${files}?`, ok: 'Replace', cancel: true, fields: [],
    hint: `"${find.query}" becomes ${to ? `"${to}"` : 'nothing'}. The files are saved. Files with unsaved changes are changed in their editor and stay unsaved.${DB.settings.localHistory?.on === false ? '' : ' Local history keeps each file as it was.'}`,
    onOk: async () => {
      const done = await replaceInFiles(paths, what, to);
      notify(`Replaced ${done.count} in ${done.files} ${done.files === 1 ? 'file' : 'files'}${done.left.length ? `. Not changed: ${done.left.slice(0, 5).join('; ')}` : ''}`, done.left.length ? 'error' : 'info', done.left.length ? 9000 : 4000);
      soon(300);
    } });
}

// ---- by name
const F = { items: [], at: 0, folder: '', asked: null };
export function openFinder(query = '') {
  F.folder = folderNow(); F.items = []; F.at = 0; F.symbols = null;
  S.search.open = false;
  $('search-root').innerHTML = finderHtml(query);
  const box = $('file-find-input'); box.focus(); box.setSelectionRange(query.length, query.length);
  look(query);
}
const closeFinder = () => { F.asked = null; $('search-root').innerHTML = ''; };
function draw(empty = '') {
  const el = $('ff-results'); if (!el) return;
  el.innerHTML = finderListHtml(F.items, F.at, empty);
  el.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
async function look(typed) {
  const asked = F.asked = {};
  if (typed[0] === '@') { // what the file in front declares
    F.symbols ||= symbolsNow(); F.at = 0;
    const q = typed.slice(1).trim().toLowerCase();
    F.items = F.symbols.filter((s) => s.name.toLowerCase().includes(q)).slice(0, 500).map((symbol) => ({ symbol }));
    return draw(F.symbols.length ? 'Nothing in this file has that name.' : openFiles.has(S.file) && S.page === 'file' ? 'Found no classes, functions or headings in this file.' : 'Open a file first.');
  }
  if (typed[0] === ':') { F.items = []; return draw(S.page === 'file' ? 'Enter goes to that line of the file in front.' : 'Open a file first.'); }
  if (!F.folder) { F.items = []; draw('Choose this project\'s code folder first (the Files icon on the left).'); return; }
  let { query } = placeIn(typed);
  if (isAbsPath(query)) query = relPath(F.folder, query);
  const open = fileTabs().map((p) => relPath(F.folder, p)).filter((p, i) => p !== fileTabs()[i]).reverse();
  F.at = 0;
  if (!query) { F.items = open.map((path) => ({ path, open: true })); draw('Type part of a file\'s name.'); return; }
  const r = await index('find', { folder: F.folder, query });
  if (F.asked !== asked) return;
  F.items = r.ok ? r.paths.map((path) => ({ path, open: open.includes(path) })) : [];
  draw(r.ok ? 'No file matches.' : r.error);
}
function pick(i) {
  if (F.items[i]?.symbol) { const { line, col, name } = F.items[i].symbol; closeFinder(); return openFile(S.file, { at: { line, col, length: name.length }, keep: true }); }
  const typed = $('file-find-input').value, { query, line, col } = placeIn(typed), item = F.items[i], at = line ? { line, col } : null;
  const path = item ? joinPath(F.folder, item.path) : !query && line && openFiles.has(S.file) && S.page === 'file' ? S.file : null;
  if (!path) return;
  closeFinder(); openFile(path, { at });
}
export const onFinderInput = (el) => { if (el.id !== 'file-find-input') return false; look(el.value); return true; };
export function onFinderKey(e) {
  const n = F.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (n) F.at = (F.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; draw(); return true; }
  if (e.key === 'Enter') { pick(F.at); return true; }
  if (e.key === 'Escape') { closeFinder(); return true; }
  return false;
}

export const fileSearchActions = {
  'file-find'() { openFinder(); },
  'file-search'() { openFileSearch(); },
  'ff-pick'(d) { pick(+d.idx); },
  'ff-backdrop'(_d, el, e) { if (e.target === el) closeFinder(); },
  'fs-option'(d) { find[d.key] = !find[d.key]; renderSideView(); run(); $('fs-query')?.focus(); },
  'fs-replacing'() { find.replacing = !find.replacing; renderSideView(); $(find.replacing ? 'fs-to' : 'fs-query')?.focus(); },
  'fs-replace-all'() { if (find.result) replaceFound(find.result.found.map((f) => f.path)); },
  'fs-replace-file'(d) { replaceFound([d.path]); },
  'fs-fold'(d) { if (!find.closed.delete(d.path)) find.closed.add(d.path); renderFound(); },
  'fs-open'(d, _el, e) { openFile(joinPath(find.folder, d.path), { at: { line: +d.line, col: +d.col, length: +d.length }, once: e.detail === 1, focus: e.detail !== 1 }); },
};
