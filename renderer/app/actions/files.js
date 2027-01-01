// Files: opening, editing and saving them, following what changes on disk, and the Files view's tree and menus.
// main/projectfiles.js reads and writes; main/fileindex.js says what a folder holds and when it changes.
import { copyText, esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { joinPath, relPath, isInsideRel } from '../../shared/paths.js';
import { lineDiff, diffHtml } from '../../shared/diff.js';
import { DB, S, currentProject, viewOpen, saveDB } from '../store.js';
import { fileKey, isFile, idOf, closeKey, replaceKey, fileTabs, syncGroups } from '../groups.js';
import { openFiles, fileDoc, preview, treeOf, rowsOf, indexes, baseName, dirName, onePath, editBetween, find, isUntitled, frontDoc } from '../files.js';
import { renderAll, renderTabBar, renderSideView, renderStatusBar } from '../views/index.js';
import { fileScroller, drawFile, drawPlace, onFileShown, describeWith, treeEl } from '../views/files.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { openTerminalAt } from '../terminal.js';
import { scrollable } from '../autoscroll.js';
import { showView, openPanel } from './panel.js';
import { gitMoved, showFileHistory } from './gitpage.js';
import { openDoc } from './swagger.js';
import { openCodeQuery } from './codequery.js';
import { useEditor, firstMode, hooksFor, markdownReady, markdownEdited, markdownMoved, markdownShown, arriveReading, tableItem } from './markdown.js';
import { places, lastEdit } from '../places.js';
import { noteMoved } from '../tabhistory.js';
import { noteRecent, recentMoved, forgetRecent, clearRecent } from '../recentfiles.js';
import { noteMarkdown, markdownFilesMoved } from '../mdhistory.js';
import { onCommandKey } from './menubar.js';
import { searchIn, searchAgain, openFinder } from './filesearch.js';
import { openVersions, versionsMoved } from './localhistory.js';
import { openInVscode } from './vscode.js';
import { vaultNow } from '../vault.js';
import { vaultMoved } from './vault.js';
import { forgetResults } from '../notequeries.js';
import { forgetAnswers } from '../dataview.js';
import { hasEditor } from '../views/vscode.js';

const api = (op, opts) => window.electronAPI.projectFile(op, opts);
const index = (op, opts) => window.electronAPI.fileIndex(op, opts);
const folderNow = () => currentProject()?.codeFolder || '';
// The tree the sidebar shows: the project's folder, or in the vault view the vault's
const inVault = () => viewOpen('vault');
const treeFolder = () => (inVault() ? vaultNow()?.path || '' : folderNow());
const treeNow = () => treeOf(treeFolder(), inVault());
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
let editor = null; // codeeditor.js, once a file has been opened

// ---- opening
// at: { line, col, length } to go to. keep: a tab that's there already. once: opened with one click, so the next such file takes the tab. focus: type in it.
export function openFile(where, { at = null, once = false, focus = true, keep = false } = {}) {
  const path = onePath(where), known = fileTabs().includes(path), doc = fileDoc(path);
  if (at) doc.goto = at;
  doc.focus = focus;
  if (!known && once && preview.path && fileTabs().includes(preview.path)) {
    const old = preview.path;
    replaceKey(fileKey(old), fileKey(path)); forget(old);
  }
  if (!known && once) preview.path = path; else if (!once && !keep && preview.path === path) preview.path = null;
  S.file = path; S.page = 'file';
  if (!isUntitled(path)) { noteRecent(path); if (!known) noteMarkdown(path); }
  reveal(path);
  renderAll();
  arrive(doc);
}
const keepTab = (path) => { if (preview.path === path) { preview.path = null; renderTabBar(); } };

function arrive(doc) {
  if (!doc.view || arriveReading(doc)) return;
  if (doc.goto) { editor.goTo(doc.view, doc.goto); doc.goto = null; doc.top = 0; }
  if (doc.focus) { doc.focus = false; doc.view.focus(); }
}

// "Run query" above each @Query of a Java file (querymarks.js)
const queryHooks = (doc) => ({
  find: async (text) => (await window.electronAPI.springQuery('marks', { text })).marks || [],
  run: (view, line, show) => openCodeQuery({ file: doc.path, line, show, ...(doc.dirty && { text: view.state.doc.toString() }) }),
});

async function load(doc) {
  if (doc.state === 'loading') return;
  doc.state = 'loading';
  const [r, cm] = await Promise.all([api('read', { path: doc.path }), editor || import('../codeeditor.js').catch(() => null)]);
  if (!cm) { Object.assign(doc, { state: 'cannot', cannot: 'The editor\'s packages are missing. Run npm install in the app\'s folder, then start the app again.' }); drawFile(doc); return; }
  if (!editor) { editor = cm; useEditor(cm); describeWith(cm.placeOf, cm.languageName); }
  if (openFiles.get(doc.path) !== doc) return; // closed meanwhile
  const draft = r.ok && !r.cannot && !r.readOnly ? r.draft : null;
  if (!r.ok || r.cannot || (r.gone && !draft && !isUntitled(doc.path))) {
    Object.assign(doc, { state: 'cannot', cannot: !r.ok ? r.error : r.cannot || 'This file is no longer on disk.', seen: r.seen || null });
    drawFile(doc); return;
  }
  const { mtimeMs, size } = r;
  Object.assign(doc, { state: 'ready', cannot: '', image: r.image || '', seen: r.gone ? null : { mtimeMs, size }, outside: '' });
  if (!r.image) {
    Object.assign(doc, { bom: !!r.bom, eol: r.eol || '\n', readOnly: r.readOnly || '' });
    doc.mode ||= firstMode(doc.path);
    doc.view = editor.makeEditor({ live: doc.mode === 'live', path: doc.path, text: r.text || '', eol: doc.eol, readOnly: !!doc.readOnly, wrap: !!DB.settings.editorWrap, on: { change: () => edited(doc), place: () => { drawPlace(doc); moveTo(doc); }, key: onCommandKey, md: hooksFor(doc), queries: queryHooks(doc) } });
    doc.wrap = !!DB.settings.editorWrap;
    doc.saved = doc.view.state.doc;
    if (!doc.readOnly && editor.textIn(doc.saved, doc.eol) !== (r.text || '')) doc.readOnly = 'Its line ends can\'t be kept as they are.'; // never expected
    if (draft) {
      put(doc, draft.text);
      if (r.gone) { if (!isUntitled(doc.path)) doc.outside = 'gone'; }
      else if (draft.seen && (draft.seen.mtimeMs !== mtimeMs || draft.seen.size !== size)) { doc.outside = 'edited'; }
      if (!doc.dirty) dropDraft(doc);
    }
  }
  if (doc.view) markdownReady(doc);
  drawFile(doc); renderTabBar();
  if (doc.el?.closest('.editor-body')) arrive(doc);
}
// Replaces the text by its smallest edit, so carets, folds and undo stay.
function put(doc, text) {
  const eol = doc.eol === '\r\n' ? '\r\n' : '\n', plain = eol === '\r\n' ? text.replace(/\r\n/g, '\n') : text;
  const e = editBetween(editor.textIn(doc.view.state.doc, '\n'), plain);
  if (e) doc.view.dispatch({ changes: { from: e.from, to: e.to, insert: editor.asText(doc.view, e.insert) } });
}

function forget(path) {
  const doc = openFiles.get(path); if (!doc) return;
  scrollable(`file:${path}`, null);
  clearTimeout(doc.keeping); clearTimeout(doc.saveIn);
  doc.view?.destroy(); doc.el?.remove();
  openFiles.delete(path); forgetResults(path); forgetAnswers(path);
  if (preview.path === path) preview.path = null;
}

// ---- edits, and the draft kept of them
const lineOf = (doc) => doc.view.state.doc.lineAt(doc.view.state.selection.main.head);
function moveTo(doc) { if (S.page === 'file' && S.file === doc.path) places.visit(fileKey(doc.path), lineOf(doc).number); }
function edited(doc) {
  const l = lineOf(doc);
  if (doc.view.hasFocus) Object.assign(lastEdit, { path: doc.path, line: l.number, col: doc.view.state.selection.main.head - l.from + 1 });
  saveSoon(doc);
  markdownEdited(doc);
  const dirty = doc.outside === 'gone' || !doc.view.state.doc.eq(doc.saved);
  if (dirty) { keepTab(doc.path); keepDraft(doc); } else dropDraft(doc);
  if (dirty === doc.dirty) return;
  doc.dirty = dirty;
  if (!dirty) doc.outside = '';
  drawFile(doc); renderTabBar();
}
// File → Auto Save: a second after the last edit. What changed on disk too, or was never saved, still waits for you.
function saveSoon(doc) {
  clearTimeout(doc.saveIn);
  if (DB.settings.autoSave && !isUntitled(doc.path)) doc.saveIn = setTimeout(() => { if (openFiles.get(doc.path) === doc && doc.dirty && !doc.outside) { if (doc.saving) saveSoon(doc); else saveFile(doc.path); } }, 1000);
}
export function autoSaveNow() { for (const doc of openFiles.values()) if (doc.dirty) saveSoon(doc); }
function keepDraft(doc) { clearTimeout(doc.keeping); doc.keeping = setTimeout(() => writeDraft(doc), 600); }
function writeDraft(doc) {
  clearTimeout(doc.keeping); doc.keeping = null;
  if (doc.dirty) { doc.drafted = true; api('keep', { path: doc.path, text: editor.textIn(doc.view.state.doc, doc.eol), seen: doc.seen }).then((r) => { if (!r.ok && !doc.warned) { doc.warned = true; notify(`Unsaved text of ${baseName(doc.path)} can't be kept: ${r.error}`, 'error', 9000); } }); }
}
function dropDraft(doc) { clearTimeout(doc.keeping); doc.keeping = null; doc.drafted = false; api('drop', { path: doc.path }); }

// ---- saving. → whether the file on disk is now what's in the editor
export async function saveFile(path = S.file, { over = false } = {}) {
  const doc = openFiles.get(path); if (!doc?.view || doc.readOnly || doc.saving) return false;
  if (isUntitled(path)) return saveAs(path);
  if (!doc.dirty && !over) return true;
  if (doc.outside === 'edited' && !over) { notify(`${baseName(path)} changed on disk too: choose which version to keep`, 'error'); return false; }
  editor.endStep(doc.view);
  const text = doc.view.state.doc;
  doc.saving = true;
  let r;
  try { r = await api('write', { path, text: editor.textIn(text, doc.eol), bom: doc.bom, seen: over || doc.outside === 'gone' ? null : doc.seen }); } finally { doc.saving = false; }
  if (!r.ok) { notify(`Can't save ${baseName(path)}: ${r.error}`, 'error', 9000); return false; }
  if (r.changed) { doc.outside = r.changed; drawFile(doc); renderTabBar(); notify(r.changed === 'gone' ? `${baseName(path)} is no longer on disk: save again to put it back` : `${baseName(path)} changed on disk too: choose which version to keep`, 'error'); return false; }
  Object.assign(doc, { seen: { mtimeMs: r.mtimeMs, size: r.size }, saved: text, outside: '' });
  doc.dirty = !doc.view.state.doc.eq(text);
  if (doc.dirty) keepDraft(doc); else dropDraft(doc);
  drawFile(doc); renderTabBar(); versionsMoved();
  return !doc.dirty;
}

// Under another name: the tab goes on with that file, and the one it was stays as it is on disk.
export async function saveAs(path = S.file) {
  const doc = openFiles.get(path); if (!doc?.view || doc.readOnly || doc.saving) return false;
  const picked = await window.electronAPI.pickSave(isUntitled(path) ? joinPath(folderNow(), `${baseName(path)}.txt`) : path);
  if (!picked || openFiles.get(path) !== doc) return false;
  const to = onePath(picked);
  if (to === path) return saveFile(path, { over: true });
  if (openFiles.get(to)?.dirty) { notify(`${baseName(to)} is open with unsaved changes: save or close it first`, 'error'); return false; }
  const text = doc.view.state.doc;
  const r = await api('write', { path: to, text: editor.textIn(text, doc.eol), bom: doc.bom, seen: null });
  if (!r.ok) { notify(`Can't save ${baseName(to)}: ${r.error}`, 'error', 9000); return false; }
  if (fileTabs().includes(to)) { closeKey(fileKey(to)); forget(to); }
  dropDraft(doc);
  movedTab(path, to);
  Object.assign(doc, { seen: { mtimeMs: r.mtimeMs, size: r.size }, saved: text, outside: '', dirty: !doc.view.state.doc.eq(text) });
  if (doc.dirty) keepDraft(doc);
  else if (/\.(md|markdown)$/i.test(to) !== /\.(md|markdown)$/i.test(path)) { doc.mode = ''; reopen(doc); } // another kind of editor
  noteRecent(to); noteMarkdown(to); versionsMoved(); renderAll();
  return !doc.dirty;
}
export async function saveAll() { for (const doc of [...openFiles.values()]) if (doc.dirty && !await saveFile(doc.path)) return; }
export async function newUntitled() {
  const { dir } = await api('untitled'), taken = new Set([...openFiles.keys(), ...fileTabs()].map(baseName));
  let n = 1; while (taken.has(`Untitled-${n}`)) n++;
  openFile(joinPath(dir, `Untitled-${n}`));
}
// Back to what's on disk; Undo brings the edits back.
function revert(doc) {
  if (doc.outside) { fileActions['file-reload'](); return; }
  put(doc, editor.textIn(doc.saved, '\n'));
  doc.view.focus();
}
// Runs one of codeeditor.js's commands on the file in front.
export function editorDo(name) { const doc = frontDoc(S); if (!doc) return; doc.view.focus(); editor.COMMANDS[name]?.(doc.view); }
export const symbolsNow = () => { const doc = frontDoc(S); return doc ? editor.symbolsIn(doc.view) : []; };
// What's selected, or the line the caret is on.
export function chosenInEditor() {
  const doc = frontDoc(S); if (!doc) return '';
  const { state } = doc.view, { from, to } = state.selection.main;
  return from === to ? state.doc.lineAt(from).text : state.sliceDoc(from, to);
}
// Replaces what the search found in these files (from the code folder). Ones with unsaved text change in their editor and stay unsaved.
export async function replaceInFiles(paths, what, to) {
  let count = 0, files = 0; const left = [];
  for (const rel of paths) {
    const path = onePath(joinPath(find.folder, rel)), doc = openFiles.get(path);
    let r;
    if (doc?.dirty) {
      if (doc.outside) r = { ok: true, count: 0, why: 'It changed on disk too.' };
      else { r = await api('replaceIn', { text: editor.textIn(doc.view.state.doc, '\n'), what, to }); if (r.ok && r.count) put(doc, r.text); }
    } else r = await api('replace', { path, what, to });
    if (r.ok && r.count) { count += r.count; files++; } else if (!r.ok || r.why) left.push(`${baseName(rel)}: ${r.error || r.why}`);
  }
  checkOpen(); versionsMoved();
  return { count, files, left };
}

// Asks about unsaved files before their tabs close; then() closes them. → whether it asked
export function askUnsaved(keys, then) {
  const dirty = keys.filter((k) => isFile(k) && openFiles.get(idOf(k))?.dirty).map(idOf);
  if (!dirty.length) return false;
  const names = dirty.map(baseName).join(', ');
  openModal({ title: dirty.length === 1 ? `Save the changes to ${names}?` : `Save the changes to ${dirty.length} files?`, ok: 'Save', cancel: true, fields: [], hint: dirty.length === 1 ? 'They are lost if you don\'t.' : `${names}. Changes you don't save are lost.`,
    danger: { label: "Don't save", run: () => { for (const p of dirty) { dropDraft(openFiles.get(p)); openFiles.get(p).dirty = false; } then(); } },
    onOk: async () => { let all = true; for (const p of dirty) all = await saveFile(p) && all; if (all) then(); } });
  return true;
}
export function filesClosed(keys) { for (const k of keys) if (isFile(k)) forget(idOf(k)); }

// ---- what changes on disk
let checking = false, again = false;
export async function checkOpen() {
  if (checking) { again = true; return; }
  checking = true;
  try {
    const docs = [...openFiles.values()].filter((d) => d.state === 'ready' || d.state === 'cannot');
    if (docs.length) {
      const r = await api('check', { paths: docs.map((d) => d.path) });
      if (r.ok) await Promise.all(docs.map((d, i) => moved(d, r.now[i])));
    }
  } finally { checking = false; }
  if (again) { again = false; checkOpen(); }
}
async function moved(doc, now) {
  if (openFiles.get(doc.path) !== doc || doc.saving || now?.unknown || (!now && isUntitled(doc.path))) return;
  if (doc.state === 'cannot') { if (now && doc.cannot === 'This file is no longer on disk.') { doc.state = 'new'; load(doc); } return; }
  if (!now) {
    if (doc.outside === 'gone') return;
    if (!doc.view) { Object.assign(doc, { state: 'cannot', image: '', cannot: 'This file is no longer on disk.' }); drawFile(doc); return; }
    // Its text may be the last copy: it counts as unsaved from here.
    Object.assign(doc, { outside: 'gone', dirty: true, seen: null }); keepDraft(doc); drawFile(doc); renderTabBar(); return;
  }
  if (doc.seen && doc.seen.mtimeMs === now.mtimeMs && doc.seen.size === now.size) return;
  const r = await api('read', { path: doc.path });
  if (!r.ok || r.gone || doc.saving || openFiles.get(doc.path) !== doc) return;
  if (r.cannot || r.image || !doc.view || r.eol !== doc.eol || !!r.bom !== doc.bom || r.readOnly !== doc.readOnly) {
    if (doc.dirty && doc.outside !== 'gone') { doc.outside = 'edited'; drawFile(doc); return; }
    reopen(doc); return;
  }
  const text = editor.textIn(doc.view.state.doc, doc.eol), seen = { mtimeMs: r.mtimeMs, size: r.size };
  if (doc.dirty && text !== r.text) { // yours and the disk's both moved on, unless only the time did
    if (doc.outside !== 'gone' && editor.textIn(doc.saved, doc.eol) === r.text) doc.seen = seen; else doc.outside = 'edited';
    drawFile(doc); return;
  }
  takeDisk(doc, r.text, seen);
}
function takeDisk(doc, text, seen) {
  doc.outside = '';
  const was = doc.saved;
  put(doc, text);
  Object.assign(doc, { saved: doc.view.state.doc, seen });
  if (doc.dirty || was !== doc.saved) dropDraft(doc);
  doc.dirty = false;
  drawFile(doc); renderTabBar();
}
// From scratch: another encoding or other line ends, or it couldn't be read before.
function reopen(doc) {
  if (doc.view) fileLeft(doc);
  doc.view?.destroy();
  Object.assign(doc, { view: null, reading: null, image: '', state: 'new', dirty: false, outside: '' });
  drawFile(doc); load(doc);
}
const fileLeft = (doc) => { const s = fileScroller(doc); doc.top = [s.scrollTop, s.scrollLeft]; };

// The copies of the repository, or their branches, are known now or have changed.
export function redrawFiles() { for (const doc of openFiles.values()) drawFile(doc); drawTree(); }

// ---- the tree
let drawn = '';
export async function refreshTree({ always = false } = {}) {
  const folder = treeFolder(); if (!folder || !(viewOpen('files') || inVault())) return;
  const tree = treeNow(), dirs = [...tree.open];
  const all = await Promise.all(dirs.map((dir) => index('children', { folder, vault: tree.vault, dir })));
  tree.error = all[dirs.indexOf('')].ok ? '' : all[dirs.indexOf('')].error;
  dirs.forEach((dir, i) => { if (all[i].ok) tree.kids.set(dir, all[i].entries); else if (dir) { tree.kids.delete(dir); tree.open.delete(dir); } });
  if (tree !== treeNow()) return; // another view meanwhile
  const now = tree.vault + folder + JSON.stringify([...tree.kids]) + tree.error;
  if (now !== drawn || always) { drawn = now; drawTree(); }
}
function drawTree() { if ((viewOpen('files') || inVault()) && treeEl()) renderSideView(); }
async function expand(tree, dir) {
  tree.open.add(dir);
  const r = await index('children', { folder: tree.folder, vault: tree.vault, dir });
  if (!r.ok) { tree.open.delete(dir); notify(r.error, 'error'); return; }
  tree.kids.set(dir, r.entries);
  // A folder that only holds another one opens with it.
  if (r.entries.length === 1 && r.entries[0].dir) await expand(tree, `${dir}/${r.entries[0].name}`);
}
// Shows a file in the tree, opening the folders above it.
async function reveal(path) {
  const folder = treeFolder(), rel = folder && relPath(onePath(folder), path); if (!rel || rel === path || !(viewOpen('files') || inVault())) return;
  const tree = treeNow(), up = rel.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/')).filter((d) => !tree.open.has(d));
  tree.at = rel;
  if (up.length) { for (const d of up) tree.open.add(d); await refreshTree({ always: true }); }
  document.getElementById(`ft:${rel}`)?.scrollIntoView({ block: 'nearest' });
}
function focusRow(path) {
  const el = document.getElementById(`ft:${path}`); if (!el) return;
  const tree = treeNow(), old = document.getElementById(`ft:${tree.at}`);
  if (old) old.tabIndex = -1;
  tree.at = path; el.tabIndex = 0; el.focus();
}
async function toggleDir(path, on) {
  const tree = treeNow();
  tree.at = path;
  if (on) await expand(tree, path); else tree.open.delete(path);
  drawTree();
}

// ---- operations on files and folders. rel: from the code folder, '' for the folder itself
const at = (rel) => (rel ? joinPath(treeFolder(), rel) : treeFolder());
async function done(op, opts, after) {
  const r = await api(op, opts);
  if (!r.ok) { notify(r.error, 'error', 7000); return; }
  await after?.();
  await refreshTree(); gitMoved(); checkOpen();
}
const badName = (rel) => { if (isInsideRel(rel) && !/[\0]/.test(rel)) return false; notify('That name can\'t be used here', 'error'); return true; };
export function make(dir, folder = false) {
  const note = inVault() && !folder;
  openModal({ title: folder ? 'New folder' : note ? 'New note' : 'New file', ok: 'Create', hint: dir ? `In ${dir}. Folders in the name are created too.` : 'Folders in the name are created too, e.g. docs/notes.md.', fields: [{ key: 'name', label: 'Name' }],
    onOk: (v) => {
      let name = v.name.trim().replace(/[\\/]+$/, ''); if (!name) return;
      if (note && !/\.(md|markdown|canvas|txt)$/i.test(name)) name += '.md';
      const rel = (dir ? `${dir}/` : '') + name.replace(/\\/g, '/'); if (badName(rel)) return;
      const tree = treeNow(), parts = rel.split('/');
      done('create', { path: at(rel), dir: folder }, () => {
        for (let i = 1; i < parts.length; i++) tree.open.add(parts.slice(0, i).join('/'));
        tree.at = rel;
        if (!folder) openFile(at(rel));
      });
    } });
}
function rename(rel, isDir) {
  openModal({ title: `Rename or move ${baseName(rel)}`, ok: 'Rename', hint: inVault() ? 'Its path from the vault. Links to it in other notes stay as they are: rename it in Obsidian to have them changed too.' : 'Its path from the code folder. Changing the folders moves it.', fields: [{ key: 'to', label: 'Path', value: rel }],
    onOk: (v) => {
      const to = v.to.trim().replace(/\\/g, '/').replace(/\/+$/, ''); if (!to || to === rel || badName(to)) return;
      const from = onePath(at(rel)), next = onePath(at(to));
      done('rename', { from, to: next }, () => {
        for (const path of fileTabs()) {
          const under = path === from ? '' : isDir ? relPath(from, path) : path;
          if (under === path) continue;
          movedTab(path, under ? onePath(joinPath(next, under)) : next);
        }
        recentMoved(from, next); markdownFilesMoved(from, next);
        const tree = treeNow();
        if (isDir) for (const d of [...tree.open]) if (d === rel || d.startsWith(`${rel}/`)) { tree.open.delete(d); tree.kids.delete(d); tree.open.add(to + d.slice(rel.length)); }
        for (let i = to.indexOf('/'); i > 0; i = to.indexOf('/', i + 1)) tree.open.add(to.slice(0, i));
        tree.at = to;
        renderAll();
      });
    } });
  const box = document.getElementById('mf-to'), start = rel.length - baseName(rel).length, dot = rel.lastIndexOf('.');
  box?.setSelectionRange(start, !isDir && dot > start ? dot : rel.length);
}
// An open file goes on under its new name, with its edits.
function movedTab(from, to) {
  const doc = openFiles.get(from);
  replaceKey(fileKey(from), fileKey(to)); noteMoved(fileKey(from), fileKey(to));
  if (preview.path === from) preview.path = to;
  if (!doc) return;
  if (doc.dirty) dropDraft(doc);
  openFiles.delete(from); openFiles.set(to, doc);
  doc.path = to; if (doc.el) doc.el.dataset.file = to;
  if (doc.dirty) keepDraft(doc);
  if (doc.view) editor.setLanguage(doc.view, to);
  drawFile(doc);
}
function trash(rel, isDir) {
  const path = onePath(at(rel)), open = fileTabs().filter((p) => p === path || (isDir && relPath(path, p) !== p));
  const unsaved = open.filter((p) => openFiles.get(p)?.dirty);
  openModal({ title: `Delete ${baseName(rel)}?`, ok: 'Move to trash', cancel: true, fields: [], hint: `${isDir ? 'The folder and everything in it go' : 'It goes'} to the trash, where you can get ${isDir ? 'them' : 'it'} back.${unsaved.length ? ` Unsaved changes to ${unsaved.map(baseName).join(', ')} are lost.` : ''}`,
    onOk: () => done('trash', { path }, () => {
      for (const p of open) { const doc = openFiles.get(p); if (doc?.dirty) dropDraft(doc); closeKey(fileKey(p)); forget(p); }
      forgetRecent(path);
      renderAll();
    }) });
}
const terminalIn = async (path) => { await openPanel('terminal'); openTerminalAt(path); };
const trashName = () => (navigator.platform.startsWith('Win') ? 'Recycle Bin' : 'Trash');
const say = (text, what) => { copyText(text); notify(`${what} copied`, 'info', 2000); };
const revealLabel = () => (navigator.platform.startsWith('Mac') ? 'Show in Finder' : navigator.platform.startsWith('Win') ? 'Show in Explorer' : 'Show in file manager');

export function rowMenu(rel, isDir, place) {
  const vault = inVault(), dir = isDir ? rel : dirName(rel), path = at(rel);
  openMenu([...(rel ? [{ head: baseName(rel) }] : []),
    ...(isDir ? [] : [{ label: 'Open', run: () => openFile(path) }]),
    { label: vault ? 'New note…' : 'New file…', run: () => make(dir) }, { label: 'New folder…', run: () => make(dir, true) },
    ...(isDir ? (vault ? [] : [{ label: 'Search in this folder', run: () => searchIn(dir) }]) : [{ label: 'Local history', run: () => openVersions(path) }, ...(vault ? [] : [{ label: 'History in Git', run: () => historyOf(path) }])]),
    ...(isDir ? [] : openInItem(path)),
    { label: 'Open a terminal here', run: () => terminalIn(at(dir)) },
    { label: revealLabel(), run: () => api('reveal', { path }) },
    { sep: true }, { label: 'Copy path', run: () => say(path, 'Path') }, ...(rel ? [{ label: `Copy path from the ${vault ? 'vault' : 'code folder'}`, run: () => say(rel, 'Path') },
      { sep: true }, { label: 'Rename or move…', hint: 'F2', run: () => rename(rel, isDir) }, { label: 'Delete…', hint: trashName(), danger: true, run: () => trash(rel, isDir) }] : [...(vault ? [] : [{ label: 'Local history of all files', run: () => openVersions('') }]), { label: 'Read again', run: () => refreshTree({ always: true }) }])], place);
}
const openInItem = (path) => (hasEditor() ? [{ label: 'Open in VS Code', hint: 'its page here', run: () => openInVscode(path, openFiles.get(path)?.view ? lineOf(openFiles.get(path)).number : 0) }] : []);
const historyOf = (path) => showFileHistory(path, { full: true });

export const fileActions = {
  async 'ft-open'(d, _el, e) {
    const tree = treeNow();
    if (d.dir) { await toggleDir(d.path, !tree.open.has(d.path)); if (e.detail === 0) focusRow(d.path); return; }
    openFile(at(d.path), { once: e.detail === 1, focus: e.detail !== 1 });
  },
  'ft-new-file'() { const tree = treeNow(), row = rowsOf(tree).find((r) => r.path === tree.at); make(!row ? '' : row.dir ? row.path : dirName(row.path)); },
  'ft-collapse'() { const tree = treeNow(); tree.open = new Set(['']); tree.at = ''; drawTree(); },
  'ft-more'(_d, el) { rowMenu('', true, el); },
  'ft-find'() { openFinder(); },
  'rf-toggle'() { const l = DB.settings.layout; l.recentOpen = !l.recentOpen; saveDB(); renderSideView(); },
  'rf-open'(d) { openFile(d.file); },
  'rf-forget'(d) { forgetRecent(d.file); renderSideView(); },
  'rf-clear'() { clearRecent(); renderSideView(); },
  'open-files'() { showView('files'); },
  'file-save'() { saveFile(); },
  'file-save-as'() { saveAs(); },
  'file-save-all'() { saveAll(); },
  'file-new-text'() { newUntitled(); },
  'file-revert'() { const doc = frontDoc(S); if (doc?.dirty) revert(doc); },
  'file-overwrite'() { saveFile(S.file, { over: true }); },
  'file-reload'() { const doc = openFiles.get(S.file); if (!doc) return; if (doc.dirty) dropDraft(doc); reopen(doc); },
  async 'file-compare'() {
    const doc = openFiles.get(S.file), r = await api('read', { path: S.file }); if (!doc?.view || r.text == null) return;
    const rows = lineDiff(r.text, editor.textIn(doc.view.state.doc, doc.eol));
    openModal({ title: baseName(doc.path), ok: 'Close', wide: true, fields: [], hint: 'Red: only on disk. Green: only in your unsaved text.', html: `<div class="file-diff">${diffHtml(rows, { numbers: true, context: 3 })}</div>` });
  },
  'file-menu'(_d, el) {
    const path = el.closest('.file-pane').dataset.file, doc = openFiles.get(path);
    openMenu([{ label: 'Save', disabled: !doc?.dirty, run: () => saveFile(path) }, { label: 'Find in this file', hint: navigator.platform.startsWith('Mac') ? '⌘F' : 'Ctrl+F', disabled: !doc?.view, run: () => editor.openSearch(doc.view) },
      { label: `${DB.settings.editorWrap ? '✓ ' : ''}Wrap long lines`, run: () => { DB.settings.editorWrap = !DB.settings.editorWrap; saveDB(); renderAll(); } },
      ...tableItem(doc), ...(/\.(json|ya?ml)$/i.test(path) ? [{ label: 'Read as API documentation', hint: 'Swagger, OpenAPI', run: () => openDoc({ type: 'file', location: path }) }] : []), { sep: true }, ...openInItem(path), { label: 'Local history', run: () => openVersions(path) }, { label: 'History in Git', run: () => historyOf(path) }, { label: 'Open a terminal in its folder', run: () => terminalIn(dirName(path)) }, { label: revealLabel(), run: () => api('reveal', { path }) }, { label: 'Copy path', run: () => say(path, 'Path') }], el);
  },
};

// Keys in the tree. → true when handled
export function onFileTreeKey(e) {
  const el = e.target; if (!el.classList?.contains('ft-row') || e.ctrlKey || e.metaKey || e.altKey) return false;
  const tree = treeNow(), rows = rowsOf(tree).filter((r) => r.path), i = rows.findIndex((r) => r.path === el.dataset.path), row = rows[i]; if (!row) return false;
  const go = (j) => { if (rows[j]) focusRow(rows[j].path); return true; };
  const flip = (on) => { toggleDir(row.path, on).then(() => focusRow(row.path)); return true; };
  switch (e.key) {
    case 'ArrowDown': return go(i + 1);
    case 'ArrowUp': return go(i - 1);
    case 'Home': return go(0);
    case 'End': return go(rows.length - 1);
    case 'ArrowRight': return row.dir && !row.open ? flip(true) : row.dir ? go(i + 1) : true;
    case 'ArrowLeft': return row.open ? flip(false) : (focusRow(dirName(row.path)), true);
    case 'Enter': case ' ': el.click(); return true;
    case 'F2': rename(row.path, row.dir); return true;
    case 'Delete': trash(row.path, row.dir); return true;
    case 'ContextMenu': case 'F10': if (e.key === 'F10' && !e.shiftKey) return false; rowMenu(row.path, row.dir, el); return true;
    default: return false;
  }
}

// ---- following the project's folder
let following = '', followingVault = '';
// After every full draw: a project, or its worktree, may have changed.
export function followFolder() {
  for (const doc of openFiles.values()) if (doc.view && doc.wrap !== !!DB.settings.editorWrap) { doc.wrap = !!DB.settings.editorWrap; editor.setWrap(doc.view, doc.wrap); }
  // A vault is followed from when the sidebar first shows it; a note that is open has it read too.
  const vault = inVault() ? treeFolder() : '';
  if (vault && vault !== followingVault) { followingVault = vault; index('open', { folder: vault, vault: true }); refreshTree({ always: true }); }
  const folder = folderNow(); if (folder === following) return;
  following = folder;
  if (!folder) return;
  index('open', { folder }).then((r) => { if (r.ok) { indexes.set(folder, { files: r.files, building: r.building }); renderStatusBar(); } });
  refreshTree({ always: true });
  if (find.folder && find.folder !== folder) searchAgain();
}
let gitTimer = 0;
export async function initFiles() {
  window.electronAPI.onFileIndex((m) => {
    indexes.set(m.folder, { files: m.files, building: m.building });
    if (m.event === 'state') { if (m.folder === folderNow()) renderStatusBar(); return; }
    checkOpen(); versionsMoved();
    markdownMoved(m.folder, m.list);
    if (m.folder === vaultNow()?.path && inVault()) { if (m.list) refreshTree(); vaultMoved(); }
    if (m.folder !== folderNow()) return;
    if (m.list && !inVault()) refreshTree();
    searchAgain();
    clearTimeout(gitTimer); gitTimer = setTimeout(gitMoved, 300);
  });
  onFileShown((doc) => { if (doc.state === 'new') load(doc); else { checkOpen(); markdownShown(doc); } });
  for (const g of S.groups) if (isFile(g.active)) { const doc = fileDoc(idOf(g.active)); if (doc.state === 'new') load(doc); } // drawn before this
  window.addEventListener('focus', () => { checkOpen(); refreshTree(); });
  window.addEventListener('beforeunload', () => { for (const doc of openFiles.values()) if (doc.keeping) writeDraft(doc); });
  document.addEventListener('contextmenu', (e) => {
    const el = e.target.closest?.('.ft-row[data-path], .ft-list'); if (!el || el.closest('.vt-found')) return;
    e.preventDefault();
    rowMenu(el.dataset.path || '', !el.dataset.path || !!el.dataset.dir, { x: e.clientX, y: e.clientY });
  });
  // Unsaved text from last time: its tabs are there again, marked, also if the app ended before it noted them.
  const r = await api('drafts', {});
  for (const path of r.ok ? r.paths || [] : []) {
    if (!fileTabs().includes(path)) S.groups[0].tabs.push(fileKey(path));
    const doc = fileDoc(path); if (doc.state === 'new') load(doc);
  }
  syncGroups(); renderTabBar();
}
