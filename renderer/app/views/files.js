// Files: the sidebar's tree of the project's code folder, and the pane of each open file, which keeps its editor for as
// long as its tab is open.
import { $, esc } from '../../shared/html.js';
import { modeButtons } from './markdown.js';
import { scrollButtons, scrollable } from '../autoscroll.js';
import { icon } from '../../shared/icons.js';
import { DB, currentProject } from '../store.js';
import { copyOf, branchLabel, copyCount } from '../copies.js';
import { gitPage } from '../gitpage.js';
import { fileDoc, openFiles, treeOf, rowsOf, gitMarks, baseName, dirName, indexes } from '../files.js';
import { relPath } from '../../shared/paths.js';
import { recentFiles } from '../recentfiles.js';
import { vaultOf, vaultTitle } from '../vault.js';
import { S } from '../store.js';

// ---- the tree
const MARKS = { M: 'Changed', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', '?': 'New', '!': 'Conflict' };
const btn = (action, name, title) => `<button class="row-btn" data-action="${action}" title="${title}" aria-label="${title}">${icon(name)}</button>`;

export function noFolderHtml() {
  const p = currentProject();
  if (!p) return '<div class="gp-pad"><p class="hint">Create a project first.</p></div>';
  return p.codeFolder ? '' : `<div class="gp-pad"><p class="mb-8 hint">Choose the folder that holds this project's code.</p><button class="btn-primary small" data-action="gp-folder">Choose code folder…</button></div>`;
}

function rowHtml(r, tree, marks, front) {
  const name = tree.vault && !r.dir ? (r.name || '').replace(/\.md$/i, '') : r.name; // as Obsidian shows it
  const pad = `padding-left:${4 + r.level * 12}px`;
  if (r.more) return `<div class="ft-row hint" style="${pad}">${r.more} more: open them by name</div>`;
  const mark = marks.get(r.path), letter = mark && mark !== '.' ? mark : '';
  const cls = ['ft-row', r.ignored && 'ft-ignored', mark && `ft-git-${mark === '?' ? 'A' : mark === '.' ? 'dir' : mark === '!' ? 'D' : mark}`, r.path === front && 'active'].filter(Boolean).join(' ');
  const inFocus = tree.at ? tree.at === r.path : r.first;
  return `<div class="${cls}" role="treeitem" id="ft:${esc(r.path)}" data-action="ft-open" data-path="${esc(r.path)}"${r.dir ? ` data-dir="1" aria-expanded="${r.open}"` : ''} aria-level="${r.level}" tabindex="${inFocus ? 0 : -1}" style="${pad}" title="${esc(r.path)}">
    <span class="ft-chevron">${r.dir ? icon(r.open ? 'chevron-down' : 'chevron-right', { size: 11 }) : ''}</span>${icon(r.dir ? 'folder' : 'file')}<span class="item-name">${esc(name)}</span>${letter ? `<b class="gp-st gp-st-${letter === '?' ? 'A' : letter}" title="${MARKS[letter] || ''}">${letter === '?' ? '+' : letter}</b>` : mark ? '<span class="ft-dot" title="Has changed files"></span>' : ''}</div>`;
}

// Below the tree, and there without a project too: the files last in front, whichever folder they're in.
function recentRowHtml(path) {
  const folder = currentProject()?.codeFolder, dir = dirName(folder ? relPath(folder, path) : path);
  return `<div class="ft-row rf-row${S.page === 'file' && S.file === path ? ' active' : ''}" data-action="rf-open" data-file="${esc(path)}" title="${esc(path)}">${icon('file')}<span class="item-name">${esc(baseName(path))}</span><span class="hint rf-dir">${esc(dir)}</span><button class="row-btn" data-action="rf-forget" data-file="${esc(path)}" title="Remove from this list" aria-label="Remove from this list">${icon('close', { size: 11 })}</button></div>`;
}
function recentHtml() {
  const open = DB.settings.layout.recentOpen, files = open ? recentFiles() : [];
  return `<div class="side-section rf-section${open ? ' open' : ''}"><div class="rf-head"><button class="grow side-section-head" data-action="rf-toggle" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 12 })}Recent files</button>${files.length ? '<button class="btn-ghost small" data-action="rf-clear" title="Empty this list. The files stay as they are.">Clear</button>' : ''}</div>
    ${open ? `<div class="rf-list" data-scroll="recent-files">${files.map(recentRowHtml).join('') || '<p class="gp-pad hint">Files you open are listed here.</p>'}</div>` : ''}</div>`;
}

export const filesViewHtml = () => fileTreeHtml() + recentHtml();
function fileTreeHtml() {
  const p = currentProject(), none = noFolderHtml(); if (none) return `<div class="grow">${none}</div>`;
  const tree = treeOf(p.codeFolder), marks = gitMarks(p.codeFolder, gitPage(p.codeFolder).overview);
  const copy = copyCount(p.codeFolder) > 1 && copyOf(p.codeFolder), at = S.page === 'file' && relPath(p.codeFolder, S.file);
  return `<div class="ft-head" title="${esc(p.codeFolder)}"><b class="item-name">${esc(baseName(p.codeFolder.replace(/[\\/]+$/, '')))}</b>${copy ? `<span class="hint item-name">⎇ ${esc(branchLabel(copy))}</span>` : ''}
      ${btn('ft-new-file', 'plus', 'New file')}${btn('ft-find', 'search', 'Open a file by name')}${btn('ft-collapse', 'chevron-up', 'Close all folders')}${btn('ft-more', 'more', 'More')}</div>
    ${treeRowsHtml(tree, marks, at, 'This folder is empty.')}`;
}
// at: the file in front, from the folder
export function treeRowsHtml(tree, marks, at, empty) {
  const rows = rowsOf(tree);
  if (rows.length) { if (!rows.some((r) => r.path === tree.at)) tree.at = ''; rows[0].first = true; }
  return `<div class="ft-list" role="tree" aria-label="${tree.vault ? 'Notes' : 'Files'}" data-scroll="${tree.vault ? 'vault' : 'files'}">${tree.error ? `<p class="gp-pad error-text">${esc(tree.error)}</p>` : rows.map((r) => rowHtml(r, tree, marks, at)).join('') || `<p class="gp-pad hint">${tree.kids.has('') ? empty : 'Reading…'}</p>`}</div>`;
}

// ---- an open file
let shown = () => {};
export const onFileShown = (fn) => { shown = fn; };

export function filePane(path) {
  const doc = fileDoc(path);
  if (!doc.el) {
    doc.el = document.createElement('div');
    doc.el.className = 'file-pane'; doc.el.dataset.file = path;
    doc.el.innerHTML = '<div class="file-head"></div><div class="file-note" hidden></div><div class="file-body"></div>';
    drawFile(doc);
  }
  scrollable(`file:${path}`, { find: () => fileScroller(doc) });
  return doc.el;
}
export const fileScroller = (doc) => (doc.mode === 'read' && doc.reading) || doc.view?.scrollDOM || doc.el?.querySelector('.file-body');
// Out of sight an element forgets where it was scrolled to.
export function fileLeaves(el) { const doc = openFiles.get(el.dataset.file), s = doc && fileScroller(doc); if (s) doc.top = [s.scrollTop, s.scrollLeft]; }
export function fileEnters(el) {
  const doc = openFiles.get(el.dataset.file); if (!doc) return;
  const s = fileScroller(doc);
  if (doc.view) { doc.view.setRoot(el.ownerDocument); doc.view.requestMeasure(); } // it may be in another window now
  if (doc.top && s) [s.scrollTop, s.scrollLeft] = doc.top;
  shown(doc);
}

const note = (text, ...buttons) => `<span class="grow">${esc(text)}</span>${buttons.map(([action, label]) => `<button class="btn-ghost small" data-action="${action}">${label}</button>`).join('')}`;
function noteOf(doc) {
  if (doc.outside === 'edited') return note('This file changed on disk while you were editing it.', ['file-compare', 'Compare'], ['file-reload', "Use the disk's version"], ['file-overwrite', 'Save mine over it']);
  if (doc.outside === 'gone') return note('This file is no longer on disk. Saving puts it back.', ['file-overwrite', 'Save']);
  if (doc.readOnly) return note(`Read-only. ${doc.readOnly}`);
  return '';
}

// Everything around the editor: the path, the buttons, a note, and what stands in for the text when there's none.
export function drawFile(doc) {
  if (!doc.el) return;
  const v = vaultOf(doc.path), copy = !v && copyOf(doc.path), root = [copy?.path, currentProject()?.codeFolder, ...DB.projects.map((p) => p.codeFolder)].find((f) => f && relPath(f, doc.path) !== doc.path);
  const rel = root ? relPath(root, doc.path) : doc.path, parts = v ? vaultTitle(v, doc.path) : rel.split(/[\\/]/).filter(Boolean);
  doc.el.querySelector('.file-head').innerHTML = `<span class="file-path" title="${esc(doc.path)}">${parts.map((x, i) => (i === parts.length - 1 ? `<b>${esc(x)}</b>` : `<span class="hint">${esc(x)} ›</span>`)).join(' ')}</span>
    ${copy && copyCount(doc.path) > 1 ? `<span class="req-tab-copy" title="${esc(copy.path)}">${esc(copy.name)} ⎇ ${esc(branchLabel(copy))}</span>` : ''}<span class="grow"></span>
    ${modeButtons(doc)}${v ? '<button class="btn-ghost small" data-action="vault-obsidian" title="Show this note in Obsidian">Open in Obsidian</button>' : ''}${doc.view ? scrollButtons(`file:${doc.path}`) : ''}<span class="hint file-place"></span><span class="hint file-kind"></span>
    ${doc.dirty ? `<button class="btn-ghost small" data-action="file-save" title="Save (${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}S)">Save</button>` : ''}
    <button class="row-btn" data-action="file-menu" title="More" aria-label="More">${icon('more')}</button>`;
  const html = noteOf(doc), el = doc.el.querySelector('.file-note');
  el.innerHTML = html; el.hidden = !html;
  const body = doc.el.querySelector('.file-body');
  if (doc.view) { const now = (doc.mode === 'read' && doc.reading) || doc.view.dom; if (now.parentElement !== body) body.replaceChildren(now); } else {
    body.innerHTML = doc.image ? `<div class="file-image"><img src="${esc(doc.image)}" alt="${esc(baseName(doc.path))}" /></div>`
      : `<div class="file-none hint">${doc.state === 'cannot' ? `${esc(doc.cannot)}<br><button class="btn-ghost small" data-action="file-reload">Try again</button>` : 'Opening…'}</div>`;
  }
  drawPlace(doc);
}
export const EOLS = { '\n': 'LF', '\r\n': 'CRLF', mixed: 'Mixed line ends' };
let placeText = () => '';
let kindText = () => '';
export const describeWith = (place, kind) => { placeText = place; kindText = kind; };
export function drawPlace(doc) {
  if (!doc.el || !doc.view) return;
  doc.el.querySelector('.file-place').textContent = placeText(doc.view);
  doc.el.querySelector('.file-kind').textContent = [kindText(doc.path), EOLS[doc.eol], doc.bom && 'BOM'].filter(Boolean).join(' · ');
}

// ---- the status bar: only while the index is being built
export function indexStatusItem() {
  const i = indexes.get(currentProject()?.codeFolder)?.building;
  return i && i.of > 500 ? `<span class="status-item" title="Searching works meanwhile, only slower">Indexing files ${Math.floor((i.done / i.of) * 100)}%</span>` : '';
}

// Only the tree's rows, when the view is open.
export const treeEl = () => $('other-view')?.querySelector('.side-files, .side-vault') || null;
