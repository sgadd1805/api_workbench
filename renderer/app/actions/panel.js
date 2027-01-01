// The frame around the editors: which sidebar view is open, the bottom panel and its tabs, and moving tabs between
// the sides (views/activity.js, views/panel.js, groups.js).
import { $ } from '../../shared/html.js';
import { markAllSeen, clearNotifications } from '../../shared/notify.js';
import { DB, S, saveDB, project, currentProject, viewOpen } from '../store.js';
import { isReq, moveKey, newSide, focusGroup, liveGroup, sides, mainSide, bringHome } from '../groups.js';
import { canPopOut, newWindowId, onTabWindow, onFront, outside, raise } from '../tabwindows.js';
import { renderAll, renderTopbar, renderSidebar, renderPage, renderStatusBar, renderPanel, renderSideView, swappingFocus } from '../views/index.js';
import { nameOf, pressedSide } from '../views/editors.js';
import { renderActivityBar } from '../views/activity.js';
import { refreshPanelLog, panelShows } from '../views/panel.js';
import { openMenu, closeMenu } from '../views/menu.js';
import { showTerminal } from '../terminal.js';
import { closeTabs, setPage } from './core.js';
import { loadRuns, runActions } from './runs.js';
import { refreshGit } from './gitpage.js';
import { refreshTree } from './files.js';
import { loadCommands } from './commands.js';
import { searchAgain } from './filesearch.js';
import { checkConfig } from './config.js';
import { pushNotes } from './notes.js';
import { groupOf } from '../bar.js';

const L = () => DB.settings.layout;

// ---- sidebar views
export function showView(view, { toggle = false } = {}) {
  const same = L().barOpen && L().view === view;
  Object.assign(L(), { barOpen: !(same && toggle), view, barLast: { ...L().barLast, [groupOf(view).id]: view } }); saveDB();
  // The page a view belongs to gives up its own copy of the lists, or takes it back.
  renderActivityBar(); renderSidebar(); renderPage(); renderTopbar();
  if (!L().barOpen) return;
  if (view === 'git') refreshGit();
  if (view === 'files') refreshTree({ always: true });
  if (view === 'search') { searchAgain(); $('fs-query')?.focus(); }
  if (view === 'commands') { loadCommands(); $('cmd-filter')?.focus(); }
  if (view === 'todos') $('todo-new')?.focus();
}
export function showSection(name) {
  if (!L().sections.includes(name)) L().sections = [...L().sections, name];
  showView('requests');
}

// ---- bottom panel
export async function openPanel(tab = L().panelTab) {
  Object.assign(L(), { panelOpen: true, panelTab: tab }); saveDB();
  if (tab === 'messages') markAllSeen();
  renderPanel(); renderTopbar(); renderStatusBar();
  await showTerminal(tab === 'terminal');
  if (tab === 'runs') loadRuns();
}
export function closePanel() { L().panelOpen = false; saveDB(); renderPanel(); renderTopbar(); showTerminal(false); }
export const togglePanel = (tab) => (L().panelOpen && (!tab || L().panelTab === tab) ? closePanel() : openPanel(tab));

export const panelActions = {
  'show-view'(d) { showView(d.view, { toggle: true }); },
  'open-view'(d) { showView(d.view); },
  'bar-toggle'() { L().barOpen = !L().barOpen; saveDB(); renderAll(); },
  'sidebar-mode'(d) { showSection(d.mode); if (d.mode === 'history') $('history-search')?.focus(); },
  'sidebar-section'(d) {
    const open = L().sections;
    L().sections = open.includes(d.mode) ? open.filter((x) => x !== d.mode) : [...open, d.mode];
    saveDB(); renderSidebar();
  },
  'menu-pick-project'(_d, el) {
    const now = currentProject()?.id ?? null;
    openMenu([...DB.projects.map((p) => ({ label: (p.id === now ? '✓ ' : '') + p.name, run: () => switchProject(p.id) })), { sep: true },
      { label: (now ? '' : '✓ ') + 'No project', hint: 'tasks, logs, AWS and commands of their own', run: () => switchProject(null) }], el);
  },

  'panel-toggle'() { togglePanel(); },
  'panel-tab'(d) { openPanel(d.tab); },
  'term-toggle'() { togglePanel('terminal'); },
  notifications() { openPanel('messages'); },
  'notifications-clear'() { clearNotifications(); renderPanel(); },
  'panel-log'(d) { S.panel.logId = d.id; renderPanel(); },
  async 'panel-run'(d) {
    Object.assign(S.tasks, { id: d.task, view: 'runs' }); S.runs.repeat = null;
    setPage('tasks');
    await loadRuns(); return runActions['job-run-open']({ id: d.id });
  },

  // ---- tabs and the sides
  'tab-other-side'(d, el) {
    const key = S.groups[+d.group]?.active; if (!key) return;
    if (sides().length > 1) openMenu(sideItems(key), el); else if (moveKey(key, 'side')) renderAll();
  },
  // The tab in front, or all the tabs that are in windows of their own
  'tab-window'() { const key = S.groups[S.focus]?.active; if (key) popOut(key); },
  'tab-home'(_d, el) { const g = S.groups[+(el?.dataset?.group ?? el?.closest?.('.editor-group')?.dataset.group ?? S.focus)]; if (g?.win && moveKey(g.active, mainSide())) renderAll(); },
  'tabs-home'() { for (const g of S.groups.filter((x) => x.win)) bringHome(g.win); renderAll(); },
};

// id: null for no project
export function switchProject(id) {
  if (id === (currentProject()?.id ?? null) || (id && !project(id))) return;
  S.projectId = id; if (id) S.projectOpen[id] = true;
  renderAll(); if (id) checkConfig(project(id)); pushNotes(); refreshGit();
  if (panelShows('runs')) loadRuns();
}

export function onPanelInput(el) {
  if (el.id !== 'panel-filter') return false;
  S.panel.filter = el.value; refreshPanelLog(); return true;
}
export function onPanelChange(el) {
  if (el.id !== 'panel-level') return el.id === 'panel-filter';
  S.panel.level = el.value; refreshPanelLog(); return true;
}

// at: where on the screen the tab was dropped; without it the window opens over the main one.
function popOut(key, at = null) {
  if (!canPopOut()) return;
  const el = document.querySelector('#editors .editor-group'), width = Math.min(1100, Math.max(640, el?.offsetWidth || 900)), height = Math.min(800, Math.max(480, el?.offsetHeight || 700));
  const place = at ? { x: at.screenX - 80, y: at.screenY - 20 } : { x: window.screenX + 60, y: window.screenY + 60 };
  if (moveKey(key, { win: newWindowId(), at: { ...place, width, height } })) renderAll();
}

// Where in the main window a tab of it can go
function sideItems(key) {
  const all = sides(), to = (place) => () => { if (moveKey(key, place)) renderAll(); };
  return [{ label: 'Move to a new side', disabled: newSide(key) < 0, run: to('side') },
    ...all.flatMap((g, i) => (g.tabs.includes(key) ? [] : [{ label: all.length > 2 ? `Move to side ${i + 1}` : 'Move to the other side', hint: all.length > 2 ? nameOf(g.active) : '', run: to(i) }]))];
}
function tabMenu(key, at) {
  const i = S.groups.findIndex((g) => g.tabs.includes(key)), g = S.groups[i]; if (!g) return;
  const right = g.tabs.slice(g.tabs.indexOf(key) + 1);
  openMenu([{ label: 'Close', run: () => closeTabs([key]) },
    { label: 'Close the others', disabled: g.tabs.length < 2, run: () => closeTabs(g.tabs.filter((k) => k !== key)) },
    { label: 'Close those to the right', disabled: !right.length, run: () => closeTabs(right) },
    { sep: true },
    ...(g.win ? [{ label: 'Move back to the main window', run: () => { if (moveKey(key, mainSide())) renderAll(); } }]
      : sideItems(key)),
    ...(canPopOut() ? [{ label: 'Move to its own window', disabled: !!g.win && g.tabs.length < 2, run: () => popOut(key) }] : [])], at);
}

// Brings a group forward. A page keeps its elements, so a click on it goes through; a still copy of a request is
// swapped for the live editor first, and the click is then passed to what's now under the pointer.
export function focusSide(i, at = null) {
  if (i < 0 || i === S.focus || !S.groups[i]) return;
  const key = S.groups[i].active, still = !key || (isReq(key) && liveGroup() !== i); // no tab: a request in another window is a picture meanwhile
  if (!still) {
    focusGroup(i);
    for (const el of document.querySelectorAll('#editors .editor-group')) el.classList.toggle('focused', +el.dataset.group === i);
    if (viewOpen('claude')) renderSideView(); // it marks the topic in front
    raise(); return;
  }
  if (at) pressedSide(i);
  swappingFocus(key, () => { focusGroup(i); renderAll(); });
  if (!at) return;
  addEventListener('mouseup', (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('#workspace :is(button, input, select, textarea, summary, label, [data-action])');
    if (!el || Math.hypot(e.clientX - at.x, e.clientY - at.y) > 5) return;
    setTimeout(() => { el.focus?.(); if (!el.matches('select, textarea, input:not([type=checkbox], [type=radio])')) el.click(); });
  }, { once: true });
}

// Middle-click closes a tab, right-click opens its menu; tabs drag along a strip, to another one, onto a side,
// into another window, or out of all of them into a new one.
export function wireEditorTabs() {
  wireStrips($('editors'));
  onTabWindow(({ doc }) => wireStrips(doc.body));
  onFront(comesForward);
}
function comesForward(id, e) {
  if (e) dragged = null;
  // Letting go of a tab over a window brings that forward first. Drawn again now, what is under the pointer would be gone before the drop.
  if (dragged) { late = id; return; }
  if (S.menu) closeMenu();
  const i = id ? S.groups.findIndex((g) => g.win === id) : mainSide();
  // A press on something else than a request's picture is drawn after it, so that what was pressed is still there for the click.
  if (!e || e.target.closest?.('.still')) focusSide(i, e && { x: e.clientX, y: e.clientY });
  else if (i >= 0 && focusGroup(i)) addEventListener('pointerup', () => setTimeout(renderAll), { once: true });
}
export function tabsHome(win) { bringHome(win); renderAll(); }
let dragged = null; // the tab's key, in whichever window the pointer is now
let late; // the window that came forward meanwhile
const endDrag = () => { const key = dragged, id = late; dragged = null; late = undefined; clear(); return () => { if (key && id !== undefined) comesForward(id); }; };
const clear = () => { for (const el of document.querySelectorAll('.drop-side')) el.classList.remove('drop-side', 'drop-half'); };
function wireStrips(root) {
  const groupAt = (e) => { const el = e.target.closest?.('.editor-group'); return el ? +el.dataset.group : -1; };
  root.addEventListener('mousedown', (e) => { if (e.target.closest('.editor-body')) focusSide(groupAt(e), { x: e.clientX, y: e.clientY }); }, true);
  root.addEventListener('focusin', (e) => { if (e.target.closest('.editor-body') && !e.target.closest('.still')) focusSide(groupAt(e)); });
  root.addEventListener('auxclick', (e) => {
    const tab = e.target.closest('.req-tab');
    if (tab && e.button === 1) { e.preventDefault(); closeTabs([tab.dataset.key]); }
  });
  root.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.req-tab'); if (!tab) return;
    e.preventDefault(); tabMenu(tab.dataset.key, { x: e.clientX, y: e.clientY });
  });
  // Dropping on the right part of a side opens a new one after it.
  const target = (e) => {
    const i = groupAt(e); if (i < 0) return null;
    if (e.target.closest('.tab-bar')) return { to: i, over: e.target.closest('.req-tab')?.dataset.key };
    const box = e.target.closest('.editor-group').getBoundingClientRect();
    const here = S.groups[i].tabs.includes(dragged);
    const one = sides().length === 1;
    if (!S.groups[i].win && S.groups[i].tabs.length && newSide(dragged, { side: i + 1 }) >= 0 && e.clientX > box.left + box.width * (one ? 0.6 : 0.7)) return { to: { side: i + 1 }, half: true };
    return here ? null : { to: i };
  };
  root.addEventListener('dragstart', (e) => { dragged = e.target.closest?.('.req-tab')?.dataset.key || null; if (dragged) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); } });
  root.addEventListener('dragover', (e) => {
    if (!dragged) return;
    clear();
    const t = target(e); if (!t) return;
    e.preventDefault();
    if (!e.target.closest('.tab-bar')) { const el = e.target.closest('.editor-group').querySelector('.editor-body'); el.classList.add('drop-side'); el.classList.toggle('drop-half', !!t.half); }
  });
  root.addEventListener('dragend', (e) => {
    const key = dragged, settle = endDrag();
    if (key && outside(e)) popOut(key, e); else settle();
  });
  root.addEventListener('drop', (e) => {
    const t = dragged && target(e), key = dragged, settle = endDrag();
    if (!t) return settle();
    e.preventDefault();
    if (t.over === key) return settle();
    if (moveKey(key, t.to, t.over ? S.groups[t.to].tabs.indexOf(t.over) : undefined)) renderAll(); else settle();
  });
}
