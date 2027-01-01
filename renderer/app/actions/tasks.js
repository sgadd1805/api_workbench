// Tasks page: run local services and follow log sources.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { parseTags } from '../../shared/notesview.js';
import { S, saveDB, currentPlace, GENERAL, uid, viewOpen } from '../store.js';
import { showing } from '../groups.js';
import { newTask, newLogSource, taskDef, startDef, taskState, logIdsFor, sourceDef, sourceParts, SEARCHABLE } from '../tasks.js';
import { renderPage, renderSideView, renderStatusBar } from '../views/index.js';
import { refreshLogView, refreshTaskLists, searchResultsHtml } from '../views/tasks.js';
import { markSeen } from '../logwatch.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { setPage } from './core.js';
import { showView } from './panel.js';
import { startItem, stopItem } from './logwindows.js';
import { openPreflightFor } from './database.js';
import { logScanActions, scanLog, onLogScanInput, onLogScanChange } from './logscan.js';
import { pickMavenSettings } from './maven.js';
import { totalActions, onTotalInput } from './totals.js';
import { limitNew } from '../reach.js';
import { runActions, loadRuns, onRunInput, onRunChange } from './runs.js';
import { repeatActions, isRepeating } from './repeat.js';

const p = () => currentPlace();
const selected = () => {
  const proj = p();
  const id = S.tasks.id || proj.tasks[0]?.id || proj.logSources[0]?.id;
  const task = proj.tasks.find((t) => t.id === id);
  if (task) return { kind: 'task', item: task };
  const src = proj.logSources.find((s) => s.id === id);
  return src ? { kind: 'source', item: src } : null;
};
const api = window.electronAPI;
const toFront = () => (showing('tasks') ? renderPage('tasks') : setPage('tasks')); // chosen in the sidebar

async function startTask(t) {
  if (t.preflight) return openPreflightFor(t);
  const res = await api.taskStart(startDef(p(), t));
  if (!res.ok) notify(res.error, 'error', 8000);
  renderPage('tasks'); renderStatusBar();
}

export const taskActions = {
  ...runActions, ...repeatActions, ...logScanActions, ...totalActions,
  'open-tasks'() { setPage('tasks'); if (S.tasks.view === 'runs') loadRuns(); },
  'tasks-toggle'() {
    const open = viewOpen('run'); if (!open && p().pipelines.some((x) => x.id === S.tasks.id)) S.tasks.id = null; // those are the Pipelines view's
    showView('run', { toggle: true }); if (!open && !showing('tasks')) taskActions['open-tasks']();
  },
  'task-select'(d) { S.tasks.id = d.id; S.runs.repeat = null; if (S.runs.id) runActions['job-run-close'](); toFront(); refreshLogView(); if (S.tasks.view === 'runs') loadRuns(); if (S.tasks.view === 'scan') scanLog({ kind: 'live', id: d.id }); },
  // The buttons on the list's rows; Stop doesn't change what's selected.
  'list-start'(d) { return startItem(d.id); },
  'list-stop'(d) { return stopItem(d.id); },
  'task-new'() {
    const proj = p();
    const t = limitNew(proj, newTask()); proj.tasks.push(t); S.tasks.id = t.id; S.tasks.editing = true; saveDB(); toFront();
    $('task-name')?.select();
  },
  async 'task-delete'() {
    const sel = selected(); if (sel?.kind !== 'task') return;
    if (isRepeating(sel.item.id)) return notify(`${sel.item.name} is being repeated with different options: stop that first (Runs tab)`, 'error', 8000);
    // Its runs would stay behind with nothing to show them.
    const r = await api.jobRunList({ taskIds: [sel.item.id] });
    if (!r.ok || r.runs?.length) return notify(r.ok ? `Delete ${sel.item.name}'s recorded runs first (Runs tab)` : r.error, 'error', 8000);
    openModal({ title: `Delete task "${sel.item.name}"?`, ok: 'Delete', fields: [], onOk: () => {
      api.taskStop(sel.item.id);
      p().tasks = p().tasks.filter((t) => t !== sel.item); S.tasks.id = null; saveDB(); renderPage('tasks');
    } });
  },
  'task-tag'(d) { S.tasks.tag = S.tasks.tag === d.tag ? '' : d.tag; renderPage('tasks'); },
  'task-edit-toggle'() { S.tasks.editing = !S.tasks.editing; },
  async 'task-detect'(_d, el) {
    const proj = p(), sel = selected(); if (sel?.kind !== 'task') return;
    const folder = taskDef(proj, sel.item).cwd;
    if (!folder) return notify(proj.id === GENERAL ? 'Set the task\'s folder first' : 'Set the project\'s code folder (Project → Project settings) or the task\'s folder first', 'error', 7000);
    const found = await api.taskDetect(folder);
    if (!found.length) return notify(`No Maven / Gradle build or jar found in ${folder}`, 'error', 7000);
    openMenu(found.map((f) => ({ label: f.command, hint: f.name, run: () => {
      sel.item.command = f.command; if (sel.item.name === 'New task') sel.item.name = f.name;
      saveDB(); renderPage('tasks');
    } })), el);
  },
  async 'task-maven-browse'() {
    const sel = selected(); if (sel?.kind !== 'task') return;
    const path = await pickMavenSettings();
    if (path) { sel.item.mavenSettings = path; S.tasks.editing = true; saveDB(); renderPage('tasks'); }
  },
  'task-start'() { const sel = selected(); if (sel?.kind === 'task') startTask(sel.item); },
  async 'task-stop'() { const sel = selected(); if (sel?.kind === 'task') { await api.taskStop(sel.item.id); renderPage('tasks'); } },
  async 'task-restart'() {
    const sel = selected(); if (sel?.kind !== 'task') return;
    if (sel.item.preflight) return openPreflightFor(sel.item, { restart: true });
    const res = await api.taskRestart(startDef(p(), sel.item));
    if (!res.ok) notify(res.error, 'error', 8000);
    renderPage('tasks');
  },
  // ---- log sources
  'ls-new'() {
    const proj = p();
    const s = newLogSource(); proj.logSources.push(s); S.tasks.id = s.id; saveDB(); toFront();
  },
  'ls-delete'() {
    const sel = selected(); if (sel?.kind !== 'source') return;
    api.logsSourceStop(sel.item.id);
    p().logSources = p().logSources.filter((s) => s !== sel.item); S.tasks.id = null; saveDB(); renderPage('tasks');
  },
  async 'ls-start'() {
    const sel = selected(); if (sel?.kind !== 'source') return;
    const s = sel.item;
    const res = await api.logsSourceStart(sourceDef(p(), s));
    if (!res.ok) return notify(res.error, 'error', 8000);
    s.running = true; saveDB(); renderPage('tasks');
  },
  async 'ls-stop'() {
    const sel = selected(); if (sel?.kind !== 'source') return;
    await api.logsSourceStop(sel.item.id); sel.item.running = false; saveDB(); renderPage('tasks');
  },
  async 'ls-browse'() {
    const sel = selected(); if (sel?.kind !== 'source') return;
    const path = await api.pickFile({ title: 'Log file', filters: [{ name: 'Logs', extensions: ['log', 'txt', 'out'] }, { name: 'All files', extensions: ['*'] }] });
    if (path) { sel.item.path = path; saveDB(); renderPage('tasks'); }
  },
  'log-view'(d) { S.tasks.view = d.view; if (d.view === 'flagged') { markSeen(); renderStatusBar(); } if (d.view === 'runs') loadRuns(); if (d.view === 'scan') { const sel = selected(); if (sel) scanLog({ kind: 'live', id: sel.item.id }); } renderPage('tasks'); if (d.view === 'live') refreshLogView(); else document.getElementById('ls-q')?.focus(); },
  async 'log-search'() {
    const q = S.tasks.search, proj = p(), sel = selected();
    if (q.running) return;
    if (!q.pattern.trim()) return notify('Enter something to search for', 'error');
    const sources = q.scope === 'source' && sel?.kind === 'source' && SEARCHABLE.has(sel.item.type) ? [sel.item] : proj.logSources.filter((x) => SEARCHABLE.has(x.type));
    if (!sources.length) return notify('There are no searchable log sources here', 'error');
    q.running = true;
    q.results = sources.map((src) => ({ name: src.name, running: true, hits: [], searchId: uid() }));
    renderPage('tasks');
    await searchSources(proj, sources, q);
  },
  'log-search-cancel'() { for (const r of S.tasks.search.results) if (r.running) api.logsSearchCancel(r.searchId); },
  async 'log-clear'() { const sel = selected(); if (sel) { await api.logsClear(sel.item.id); (await import('../tasks.js')).logLines(sel.item.id).length = 0; refreshLogView(); } },
};

// Runs a search in each source at once; each source's results appear as they arrive.
async function searchSources(proj, sources, q) {
  const query = { pattern: q.pattern, regex: q.regex, ignoreCase: q.ignoreCase, context: q.context, since: q.since, max: q.max };
  const show = () => { const el = document.getElementById('log-search-results'); if (el) el.innerHTML = searchResultsHtml(q.results, q); };
  await Promise.all(sources.map(async (src, i) => {
    const r = q.results[i];
    const res = await api.logsSearch(r.searchId, sourceDef(proj, src), query);
    Object.assign(r, res.ok ? res : { error: res.error }, { running: false });
    show();
  }));
  q.running = false;
  renderPage('tasks');
  const total = q.results.reduce((n, r) => n + (r.hits?.length || 0), 0);
  notify(`Log search: ${total} match${total === 1 ? '' : 'es'} in ${sources.length} source${sources.length === 1 ? '' : 's'}`, q.results.some((r) => r.error) ? 'error' : 'info');
}

// Field edits on the Tasks page.
export function onTaskInput(el) {
  const sel = selected();
  if (onRunInput(el) || onLogScanInput(el) || onTotalInput(el)) return true;
  if (el.id === 'log-filter') { S.tasks.filter = el.value; refreshLogView(); return true; }
  if (el.id === 'ls-q') { S.tasks.search.pattern = el.value; return true; }
  if (!sel) return false;
  if (sel.kind === 'task' && el.id?.startsWith('task-')) {
    const key = el.id.slice(5);
    if (!(key in sel.item)) return false;
    if (key === 'tags') { sel.item.tags = parseTags(el.value); saveDB(); refreshTaskLists(); renderSideView(); return true; }
    sel.item[key] = el.type === 'checkbox' ? el.checked : el.value;
    saveDB(); return true;
  }
  if (sel.kind === 'source' && el.id?.startsWith('ls-')) {
    const key = el.id.slice(3);
    // Per-type settings: ls-ssh-host → item.ssh.host
    const [part, field] = key.split('-');
    if (field && ['ssh', 'k8s', 'docker'].includes(part)) {
      Object.assign(sel.item, sourceParts(sel.item));
      sel.item[part][field] = el.value; saveDB(); return true;
    }
    if (!(key in sel.item)) return false;
    sel.item[key] = el.value; saveDB(); return true;
  }
  return false;
}
export function onTaskChange(el) {
  if (onRunChange(el) || onLogScanChange(el)) return true;
  if (el.id === 'log-level') { S.tasks.level = el.value; refreshLogView(); return true; }
  if (el.id === 'log-follow') { S.tasks.follow = el.checked; refreshLogView(); return true; }
  const q = S.tasks.search;
  const searchFields = { 'ls-q-regex': () => { q.regex = el.checked; }, 'ls-q-icase': () => { q.ignoreCase = el.checked; }, 'ls-q-context': () => { q.context = +el.value; },
    'ls-q-since': () => { q.since = el.value; }, 'ls-q-max': () => { q.max = +el.value; }, 'ls-q-scope': () => { q.scope = el.value; } };
  if (searchFields[el.id]) { searchFields[el.id](); return true; }
  const sel = selected(); if (!sel) return false;
  if (el.name === 'ls_type' && sel.kind === 'source') { Object.assign(sel.item, sourceParts(sel.item), { type: el.value }); S.tasks.editing = true; saveDB(); renderPage('tasks'); return true; }
  if (el.id === 'task-preflight' && sel.kind === 'task') { sel.item.preflight = el.value; S.tasks.editing = true; saveDB(); renderPage('tasks'); return true; }
  if (el.id === 'task-record' && sel.kind === 'task') { sel.item.record = el.checked; S.tasks.editing = true; saveDB(); renderPage('tasks'); return true; }
  if (el.id === 'task-snapshots' && sel.kind === 'task') { sel.item.snapshots = el.value; S.tasks.editing = true; saveDB(); renderPage('tasks'); return true; }
  if (el.id === 'task-localAws' && sel.kind === 'task') { sel.item.localAws = el.checked; S.tasks.editing = true; saveDB(); return true; }
  if (el.id === 'task-onlyListed' && sel.kind === 'task') { sel.item.onlyListed = el.checked; S.tasks.editing = true; saveDB(); renderPage('tasks'); return true; }
  if (el.id === 'task-waitForReady' && sel.kind === 'task') { sel.item.waitForReady = el.checked; saveDB(); return true; }
  if (el.id === 'task-name' || el.id === 'ls-name') { renderPage('tasks'); return true; } // refresh the list label
  return false;
}

// Before sending: tasks of the project that are still starting (and set to hold sends) are awaited.
export async function waitForTasks(proj) {
  const waiting = (proj?.tasks || []).filter((t) => t.waitForReady && taskState(t.id) === 'starting');
  if (!waiting.length) return;
  notify(`Waiting for ${waiting.map((t) => t.name).join(', ')} to be ready…`, 'info', 6000);
  const { whenReady } = await import('../tasks.js');
  const results = await Promise.all(waiting.map((t) => whenReady(t.id)));
  results.forEach((r, i) => { if (r !== 'ready') notify(`${waiting[i].name}: ${r === 'timeout' ? 'still not ready after 3 minutes' : r} — sending anyway`, 'error', 8000); });
}

export { logIdsFor };
