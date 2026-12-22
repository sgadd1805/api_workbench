// The Search view (text in the project's files) and opening a file by name (Ctrl/⌘+P). The file index answers both.
import { $ } from '../../shared/html.js';
import { joinPath, relPath, isAbsPath } from '../../shared/paths.js';
import { S, currentProject, viewOpen } from '../store.js';
import { fileTabs } from '../groups.js';
import { find, placeIn, openFiles } from '../files.js';
import { renderSideView } from '../views/index.js';
import { renderFound, finderHtml, finderListHtml } from '../views/filesearch.js';
import { showView } from './panel.js';
import { openFile } from './files.js';

const index = (op, opts) => window.electronAPI.fileIndex(op, opts);
const folderNow = () => currentProject()?.codeFolder || '';

// ---- text in files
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
  Object.assign(find, r.ok ? { result: r, error: '' } : { result: null, error: r.error.replace(/^Invalid regular expression: /, 'Not a valid expression: ') });
  if (!r.ok || JSON.stringify(r.found) !== before || !$('fs-results')?.querySelector('.fs-count')) renderFound();
}
// The files changed, or the project's folder did.
export function searchAgain() { if (find.query && viewOpen('search')) soon(500); else if (find.folder !== folderNow()) find.result = null; }

export function openFileSearch({ text = '', include = null } = {}) {
  if (text) find.query = text;
  if (include !== null) find.include = include;
  if (!viewOpen('search')) showView('search'); else renderSideView();
  const el = $('fs-query'); el?.focus(); el?.select();
  if (find.query) run();
}
export const searchIn = (dir) => openFileSearch({ include: dir });

export function onFileSearchInput(el) {
  const key = { 'fs-query': 'query', 'fs-include': 'include', 'fs-exclude': 'exclude' }[el.id]; if (!key) return false;
  find[key] = el.value; if (key === 'query') find.closed.clear();
  soon(); return true;
}

// ---- by name
const F = { items: [], at: 0, folder: '', asked: null };
export function openFinder(query = '') {
  F.folder = folderNow(); F.items = []; F.at = 0;
  S.search.open = false;
  $('search-root').innerHTML = finderHtml(query);
  $('file-find-input').focus();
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
  if (!F.folder) { F.items = []; draw('Choose this project\'s code folder first (the Files icon on the left).'); return; }
  let { query } = placeIn(typed);
  if (isAbsPath(query)) query = relPath(F.folder, query);
  const open = fileTabs().map((p) => relPath(F.folder, p)).filter((p, i) => p !== fileTabs()[i]).reverse();
  F.at = 0;
  if (!query) { F.items = typed.startsWith(':') ? [] : open.map((path) => ({ path, open: true })); draw(typed.startsWith(':') ? 'Enter goes to that line of the file in front.' : 'Type part of a file\'s name.'); return; }
  const r = await index('find', { folder: F.folder, query });
  if (F.asked !== asked) return;
  F.items = r.ok ? r.paths.map((path) => ({ path, open: open.includes(path) })) : [];
  draw(r.ok ? 'No file matches.' : r.error);
}
function pick(i) {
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
  'fs-fold'(d) { if (!find.closed.delete(d.path)) find.closed.add(d.path); renderFound(); },
  'fs-open'(d, _el, e) { openFile(joinPath(find.folder, d.path), { at: { line: +d.line, col: +d.col, length: +d.length }, once: e.detail === 1, focus: e.detail !== 1 }); },
};
