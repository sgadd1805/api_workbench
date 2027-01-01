// The menu bar (menus.js says what is in it, main/menu.js shows it): what can be chosen now, running it by click or by key,
// and the commands that had no other home: Back and Forward, Reopen Closed Tab, Open File and Folder, Zen mode, running a file.
import { notify } from '../../shared/notify.js';
import { joinPath, relPath } from '../../shared/paths.js';
import { DB, S, saveDB, addProject, currentProject, currentPlace, activeTab } from '../store.js';
import { isFile, idOf, currentKey, moveKey, newSide, nextSide, sides, MAX_GROUPS } from '../groups.js';
import { canPopOut } from '../tabwindows.js';
import { openFiles, fileDoc, frontDoc, baseName, dirName, onePath } from '../files.js';
import { places, lastEdit } from '../places.js';
import { canShow as alive, noteVisit, lastClosed } from '../tabhistory.js';
import { recentFiles, clearRecent } from '../recentfiles.js';
import { menus, forSystem, commandFor, commandsOf, keyOf, keyLabel, canRun, runLine } from '../menus.js';
import { taskInfo } from '../tasks.js';
import { runIn, runCommand, shellKind } from '../terminal.js';
import { renderAll } from '../views/index.js';
import { showSide } from '../views/editors.js';
import { VIEWS } from '../views/activity.js';
import { openFile, saveFile, editorDo, chosenInEditor, autoSaveNow } from './files.js';
import { openFinder, openFileSearch } from './filesearch.js';
import { closeTabs, cycleTab, showTab, sendCurrent } from './core.js';
import { openPanel, closePanel, focusSide, showView, switchProject } from './panel.js';
import { applyAppearance } from './layout.js';
import { openSearch } from './search.js';
import { stepDiff } from './gitpage.js';

const mac = globalThis.navigator?.platform?.startsWith('Mac') || false, windows = globalThis.navigator?.platform?.startsWith('Win') || false;
const api = () => window.electronAPI;
const L = () => DB.settings.layout;
let actions = {};
export const bindMenu = (table) => { actions = table; };

// ---- what's in the menus, and what can be chosen
const list = () => menus({ projects: DB.projects, recent: recentFiles().slice(0, 12), views: VIEWS, tasks: currentPlace().tasks.map((t) => ({ id: t.id, name: t.name || 'Task', running: running(t) })) });
const running = (t) => ['ready', 'starting'].includes(taskInfo(t.id).state);
export function menuState() {
  const p = currentProject(), front = frontDoc(S), key = currentKey(), group = S.groups[S.focus], l = L(), s = DB.settings;
  return {
    project: !!p, folder: !!p?.codeFolder, tab: !!key, request: S.page === 'request' && !!S.req && !activeTab()?.sending,
    editor: !!front, writable: !!front && !front.readOnly, dirty: !!front?.dirty, anyDirty: [...openFiles.values()].some((d) => d.dirty), runnable: S.page === 'file' && canRun(S.file),
    diff: ['git', 'branches', 'stories', 'versions', 'gitlab'].includes(S.page), canSplit: !group?.win && newSide(key) >= 0, canCross: !group?.win && sides().length > 1, ...Object.fromEntries(Array.from({ length: MAX_GROUPS }, (_, i) => [`side-${i + 1}`, i < sides().length])),
    canPopOut: canPopOut() && !!key && !(group?.win && group.tabs.length < 2), poppedOut: S.groups.some((g) => g.win),
    closed: !!lastClosed(), back: places.look(-1, alive) >= 0, forward: places.look(1, alive) >= 0, edited: !!lastEdit.path && alive(`f:${lastEdit.path}`), recent: !!recentFiles().length,
    autoSave: !!s.autoSave, wrap: !!s.editorWrap, zen: !!l.zen, sidebar: l.barOpen, sidePanel: l.sideOpen, panel: l.panelOpen, statusBar: l.statusBar !== false, session: l.session, [`theme-${s.theme}`]: true,
    ...Object.fromEntries(currentPlace().tasks.map((t) => [`task:${t.id}`, running(t)])),
  };
}
let sent = '', timer = 0;
function tell() { const now = forSystem(list(), menuState(), mac), text = JSON.stringify(now); if (text !== sent) { sent = text; api().menuSet(now); } }
const soon = () => { clearTimeout(timer); timer = setTimeout(tell, 120); };

// After every full draw.
export function followMenu() {
  const key = currentKey(); if (key) { places.visit(key); noteVisit(key); }
  document.body.classList.toggle('zen', !!L().zen);
  document.body.classList.toggle('no-status', L().statusBar === false);
  soon();
}
export function initMenu() {
  if (L().zen) leaveZen(); // the app was closed in it
  for (const what of ['keyup', 'pointerup', 'focusin']) document.addEventListener(what, soon);
  api().onMenu((id) => { const x = commandsOf(list()).find((c) => c.id === id); if (x) run(x); });
  followMenu();
}

// ---- running one
function run(x) {
  const [name, data = {}] = [].concat(x.run);
  if (S.modal && !['window-do', 'edit-do'].includes(name)) return; // a dialog is answered first
  actions[name]?.(data, document.body, { target: document.body });
  soon();
}
// A key that belongs to a menu. → true when handled
export function onCommandKey(e, inEditor = false) {
  if (S.modal || S.menu || e.key.length > 1 && !/^(F\d+|Arrow\w+)$/.test(e.key) || !(e.ctrlKey || e.metaKey || e.altKey || /^F\d/.test(e.key))) return false;
  const x = commandFor(list(), e, { mac, state: menuState(), inEditor: inEditor || (S.page === 'file' && !e.target.closest?.('input, textarea, select, [contenteditable], .xterm')) });
  if (!x || (x.id === 'close-window' && e.target.closest?.('.xterm'))) return false;
  run(x); return true;
}
// The menus' commands for the ⌘K palette, and for the list of shortcuts.
export function menuCommands() {
  const state = menuState();
  return list().flatMap((m) => commandsOf(m.items).filter((x) => x.listed !== false && !x.role && !(mac && x.not === 'mac') && (!x.when || state[x.when]))
    .map((x) => ({ kind: 'command', group: m.label, title: x.label, hint: keyLabel(keyOf(x, mac), mac), state: x.on ? (state[x.on] ? 'on' : 'off') : '', keywords: 'menu', run: () => run(x) })));
}

// ---- Zen mode: the file alone, on the whole screen. What was open around it comes back.
function enterZen() {
  const { barOpen, sideOpen, panelOpen } = L();
  L().zen = { barOpen, sideOpen, panelOpen }; Object.assign(L(), { barOpen: false, sideOpen: false });
  if (panelOpen) closePanel();
  saveDB(); api().windowDo('fullscreen-on'); renderAll();
  notify('Zen mode: press Esc twice to leave it', 'info', 4000);
}
function leaveZen() {
  const { barOpen, sideOpen, panelOpen } = L().zen;
  Object.assign(L(), { zen: null, barOpen, sideOpen }); saveDB();
  api().windowDo('fullscreen-off'); renderAll();
  if (panelOpen) openPanel();
}
let escAt = 0;
export function onZenKey(e) {
  if (e.key !== 'Escape' || !L()?.zen || e.repeat) return false;
  if (Date.now() - escAt < 600) { escAt = 0; leaveZen(); return true; }
  escAt = Date.now(); return false;
}

// ---- moving around
function go(place) { if (!place) return; if (isFile(place.key)) openFile(idOf(place.key), { at: place.line ? { line: place.line } : null, keep: true }); else showTab(place.key); }
function reopenTab() {
  const key = lastClosed();
  if (key) { if (isFile(key)) openFile(idOf(key)); else showTab(key); }
}
async function openFolder() {
  const picked = await api().pickFolder(); if (!picked) return;
  const folder = onePath(picked), known = DB.projects.find((p) => p.codeFolder && onePath(p.codeFolder) === folder);
  if (known) switchProject(known.id);
  else {
    const p = addProject(baseName(folder) || folder); p.codeFolder = folder; saveDB();
    switchProject(p.id); notify(`${p.name} is a new project here, for this folder`);
  }
  showView('files');
}
async function runFile() {
  const path = S.file; if (S.page !== 'file' || !canRun(path)) return;
  if (openFiles.get(path)?.dirty && !await saveFile(path)) return;
  const root = currentProject()?.codeFolder, cwd = root && relPath(root, path) !== path ? root : dirName(path);
  await openPanel('terminal');
  await runIn({ name: 'Run', cwd, command: runLine(path, { shell: shellKind(), windows }) });
}
function editDo({ name }) {
  const el = document.activeElement;
  if (el?.closest?.('.cm-content')) return editorDo(name);
  if (el?.matches?.('input, textarea, [contenteditable]')) return document.execCommand(name);
  if (frontDoc(S)) return editorDo(name);
  if (name !== 'selectAll' && !S.modal) actions[`${name}-edit`]();
}
const zoom = (by) => { DB.settings.zoom = Math.round(Math.min(1.6, Math.max(0.7, DB.settings.zoom + by)) * 100) / 100; saveDB(); applyAppearance(); };

export const menuActions = {
  'window-do'(d) { api().windowDo(d.what); },
  'edit-do'(d) { editDo(d); },
  'editor-do'(d) { editorDo(d.name); },
  async 'file-open'() { const path = await api().pickFile({ title: 'Open file' }); if (path) openFile(path); },
  'folder-open'() { return openFolder(); },
  'file-recent'(d) { openFile(d.path); },
  'recent-clear'() { clearRecent(); renderAll(); },
  'project-switch'(d) { switchProject(d.id); showView('files'); },
  'tab-reopen'() { reopenTab(); },
  'tab-close'() { const key = currentKey(); if (key) closeTabs([key]); },
  'tab-step'(d) { cycleTab(d.by); },
  'auto-save'() { DB.settings.autoSave = !DB.settings.autoSave; saveDB(); if (DB.settings.autoSave) autoSaveNow(); notify(`Auto save is ${DB.settings.autoSave ? 'on: files are saved a second after your last edit' : 'off'}`, 'info', 3000); },
  'theme-set'(d) { DB.settings.theme = d.theme; saveDB(); applyAppearance(); renderAll(); },
  'wrap-toggle'() { DB.settings.editorWrap = !DB.settings.editorWrap; saveDB(); renderAll(); },
  palette() { openSearch('>'); },
  zen() { if (L().zen) leaveZen(); else enterZen(); },
  'status-toggle'() { L().statusBar = L().statusBar === false; saveDB(); renderAll(); },
  'zoom-by'(d) { zoom(d.by); },
  'tab-split'() { const key = currentKey(); if (key && !S.groups[S.focus].win && moveKey(key, 'side')) renderAll(); },
  'tab-across'() { const key = currentKey(); if (key && !S.groups[S.focus].win && sides().length > 1 && moveKey(key, nextSide(S.focus))) renderAll(); },
  'groups-join'() {
    if (sides().length < 2) return;
    const key = currentKey();
    for (const k of sides().slice(1).flatMap((g) => g.tabs)) moveKey(k, 0);
    renderAll(); if (key) showTab(key);
  },
  'side-focus'(d) { focusSide(d.i); showSide(); },
  'go-back'() { go(places.step(-1, alive)); },
  'go-forward'() { go(places.step(1, alive)); },
  'go-last-edit'() { if (lastEdit.path) openFile(lastEdit.path, { at: { line: lastEdit.line, col: lastEdit.col }, keep: true }); },
  'go-symbol'() { openFinder('@'); },
  'go-line'() { openFinder(':'); },
  'change-step'(d) { stepDiff(d.by); },
  'file-replace'() { openFileSearch({ replace: true }); },
  'send-now'() { sendCurrent(); },
  'run-file'() { return runFile(); },
  async 'run-selected'() { const text = chosenInEditor(); if (!text.trim()) return; await openPanel('terminal'); await runCommand(text); },
  async 'term-new'() {
    const first = !DB.settings.termTabs?.length; // opening the panel makes the first one
    await openPanel('terminal'); if (!first) actions['term-tab-new']();
  },
  async 'term-split-new'() { await openPanel('terminal'); actions['term-split'](); },
  async 'help-docs'() { const path = onePath(joinPath(await api().appRoot(), 'README.md')); fileDoc(path).mode ||= 'read'; openFile(path); },
  'help-report'() { window.open('https://github.com/sgadd1805/api_workbench/issues/new'); },
};
