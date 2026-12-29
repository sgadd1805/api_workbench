// The frame around the editors: which sidebar view is open, the bottom panel and its tabs, and moving tabs between the
// two sides (views/activity.js, views/panel.js, groups.js).
import { $ } from '../../shared/html.js';
import { markAllSeen, clearNotifications } from '../../shared/notify.js';
import { DB, S, saveDB, project, currentProject, viewOpen } from '../store.js';
import { isReq, moveKey, otherGroup, focusGroup, liveGroup } from '../groups.js';
import { renderAll, renderTopbar, renderSidebar, renderPage, renderStatusBar, renderPanel, renderSideView, swappingFocus } from '../views/index.js';
import { renderActivityBar } from '../views/activity.js';
import { refreshPanelLog, panelShows } from '../views/panel.js';
import { openMenu } from '../views/menu.js';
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
    Object.assign(S.tasks, { id: d.task, view: 'runs' });
    setPage('tasks');
    await loadRuns(); return runActions['job-run-open']({ id: d.id });
  },

  // ---- tabs and the two sides
  'tab-other-side'(d) {
    const from = +d.group, key = S.groups[from]?.active;
    if (key && moveKey(key, S.groups.length > 1 ? otherGroup(from) : from + 1)) renderAll();
  },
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

function tabMenu(key, at) {
  const i = S.groups.findIndex((g) => g.tabs.includes(key)), g = S.groups[i]; if (!g) return;
  const right = g.tabs.slice(g.tabs.indexOf(key) + 1), two = S.groups.length > 1;
  openMenu([{ label: 'Close', run: () => closeTabs([key]) },
    { label: 'Close the others', disabled: g.tabs.length < 2, run: () => closeTabs(g.tabs.filter((k) => k !== key)) },
    { label: 'Close those to the right', disabled: !right.length, run: () => closeTabs(right) },
    { sep: true },
    { label: two ? 'Move to the other side' : 'Move to a new side', disabled: !two && g.tabs.length < 2, run: () => { if (moveKey(key, two ? otherGroup(i) : i + 1)) renderAll(); } }], at);
}

// Brings a group forward. A page keeps its elements, so a click on it goes through; a still copy of a request is
// swapped for the live editor first, and the click is then passed to what's now under the pointer.
export function focusSide(i, at = null) {
  if (i < 0 || i === S.focus || !S.groups[i]) return;
  const still = isReq(S.groups[i].active) && liveGroup() !== i;
  if (!still) {
    focusGroup(i);
    for (const el of document.querySelectorAll('.editor-group')) el.classList.toggle('focused', +el.dataset.group === i);
    if (viewOpen('claude')) renderSideView(); // it marks the topic in front
    return;
  }
  swappingFocus(() => { focusGroup(i); renderAll(); });
  if (!at) return;
  addEventListener('mouseup', (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('#workspace :is(button, input, select, textarea, summary, label, [data-action])');
    if (!el || Math.hypot(e.clientX - at.x, e.clientY - at.y) > 5) return;
    setTimeout(() => { el.focus?.(); if (!el.matches('select, textarea, input:not([type=checkbox], [type=radio])')) el.click(); });
  }, { once: true });
}

// Middle-click closes a tab, right-click opens its menu; tabs drag along a strip, to the other one, or onto a side.
export function wireEditorTabs() {
  const root = $('editors');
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
  let dragged = null;
  const clear = () => { for (const el of root.querySelectorAll('.drop-side')) el.classList.remove('drop-side', 'drop-half'); };
  // With one group, dropping on its right third opens the second.
  const target = (e) => {
    const i = groupAt(e); if (i < 0) return null;
    if (e.target.closest('.tab-bar')) return { to: i, over: e.target.closest('.req-tab')?.dataset.key };
    const box = e.target.closest('.editor-group').getBoundingClientRect();
    if (S.groups.length === 1) return e.clientX > box.left + box.width * 0.6 && S.groups[0].tabs.length > 1 ? { to: 1, half: true } : null;
    return { to: i };
  };
  root.addEventListener('dragstart', (e) => { dragged = e.target.closest?.('.req-tab')?.dataset.key || null; if (dragged) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); } });
  root.addEventListener('dragover', (e) => {
    if (!dragged) return;
    clear();
    const t = target(e); if (!t) return;
    e.preventDefault();
    if (!e.target.closest('.tab-bar')) { const el = e.target.closest('.editor-group').querySelector('.editor-body'); el.classList.add('drop-side'); el.classList.toggle('drop-half', !!t.half); }
  });
  root.addEventListener('dragend', () => { dragged = null; clear(); });
  root.addEventListener('drop', (e) => {
    const t = dragged && target(e), key = dragged; dragged = null; clear();
    if (!t) return;
    e.preventDefault();
    if (t.over === key) return;
    if (moveKey(key, t.to, t.over ? S.groups[t.to].tabs.indexOf(t.over) : undefined)) renderAll();
  });
}
