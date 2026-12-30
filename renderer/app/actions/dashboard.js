// Dashboard page (views/dashboard.js): reading its panels' data, and adding, changing and arranging them. Databases are only read (main/db.js).
import { esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace, uid, GENERAL } from '../store.js';
import { showing } from '../groups.js';
import { activeVars } from '../vars.js';
import { connectionDef, sqlOf } from '../database.js';
import { SOURCES, SHAPES, WIDTHS, REFRESH, BUILT_IN, PANEL_DEFAULTS, firstPanels } from '../dashboard.js';
import { onRunChanged, lastRun, runs } from '../pipelines.js';
import { onTasksChanged } from '../tasks.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { openMenu } from '../views/menu.js';
import { renderPage } from '../views/index.js';
import { refreshPanels, resultHtml, panelName } from '../views/dashboard.js';
import { pipelineActions, runPipeline } from './pipelines.js';
import { seenAlerts } from './watches.js';
import { setPage } from './core.js';
import { readQueryFile } from './queryfiles.js';

const D = () => S.dashboard, api = () => window.electronAPI;
const ROWS = 500, AT_ONCE = 3;
const visible = () => showing('dashboard') && !document.hidden;
let timer = 0;
const refreshSoon = () => { if (showing('dashboard')) timer ||= setTimeout(() => { timer = 0; if (showing('dashboard')) refreshPanels(); }, 250); };

// ---- its data
const reading = (p, queryId) => { const q = p.queries.find((x) => x.id === queryId), connection = q && connectionDef(p, q.databaseId); return connection && { connection, sql: sqlOf(p, q), vars: activeVars(p), limit: ROWS }; };
// What a result was read with: another environment or an edited query makes it out of date.
const keyOf = (r) => JSON.stringify([r.connection.id, r.connection.host, r.connection.database, r.sql, r.vars]);
async function readPanel(p, x) {
  if (D().data.get(x.id)?.busy) return;
  const unread = await readQueryFile(p, p.queries.find((q) => q.id === x.queryId));
  const r = reading(p, x.queryId), was = D().data.get(x.id); if (!r || was?.busy) return;
  const key = keyOf(r), kept = was?.key === key ? was : null;
  D().data.set(x.id, { ...kept, key, busy: true }); refreshSoon();
  let res; if (unread) res = { ok: false, error: unread }; else try { res = await api().dbRun({ id: uid(), ...r }); } catch (err) { res = { ok: false, error: err.message }; }
  D().data.set(x.id, res.ok ? { key, at: Date.now(), result: { columns: res.columns, rows: res.rows, truncated: res.truncated } } : { key, at: Date.now(), error: res.error }); refreshSoon();
}
async function readPanels({ all = false } = {}) {
  const p = currentPlace(), now = Date.now();
  const due = p.dashboard.filter((x) => { if (x.source !== 'query') return false; const r = reading(p, x.queryId), d = D().data.get(x.id); return r && !d?.busy && (all || !d || d.key !== keyOf(r) || (x.refreshSec > 0 && now - d.at >= x.refreshSec * 1000)); });
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (due.length) await readPanel(p, due.shift()); }));
}
async function readEarlier() {
  const p = currentPlace();
  await Promise.all(p.pipelines.map(async (pl) => { const r = await api().pipelineRunList({ pipelineId: pl.id }); if (r?.ok) D().runs.set(pl.id, r.runs); }));
  refreshSoon();
}

let place = null, ended = '';
// After each redraw of everything: another project may be in front now.
export function followDashboard() {
  if (!showing('dashboard')) { place = null; return; }
  seenAlerts();
  if (place === currentPlace().id) return;
  place = currentPlace().id; readEarlier(); readPanels();
}
export function initDashboard() {
  onRunChanged(() => {
    refreshSoon();
    const now = [...runs.keys()].map((id) => { const r = lastRun(id); return r.state === 'running' ? '' : r.id; }).join();
    if (now !== ended) { ended = now; if (showing('dashboard')) setTimeout(readEarlier, 300); } // it is kept a moment after it ends
  });
  onTasksChanged(refreshSoon);
  setInterval(() => { if (visible()) { readPanels(); refreshSoon(); } }, 5000);
}

// ---- adding and changing panels
const option = ([value, label]) => ({ value: String(value), label });
function openPanelForm(old = null, draft = null) {
  const p = currentPlace(), x = { ...PANEL_DEFAULTS, ...(draft || old || { queryId: p.queries[0]?.id || '' }) }, is = (...v) => (get) => v.includes(get('source'));
  const chart = (get) => get('source') === 'query' && ['bar', 'line'].includes(get('as')), logs = [...p.tasks.map((t) => [t.id, `${t.name} (task)`]), ...p.logSources.map((s) => [s.id, s.name])];
  const list = (now, all, none) => [...(now && !all.some(([v]) => v === now) ? [[now, '(deleted: choose another)']] : []), ...(none ? [['', none]] : []), ...all].map(option);
  const read = new Map(); let seen = '', asked = 0;
  openModal({ title: old ? 'Change panel' : 'New data panel', ok: old ? 'Save' : 'Add panel', wide: true, fields: [
    { key: 'source', label: 'Show', type: 'radio', inline: true, value: x.source, options: SOURCES.filter(([v]) => v !== 'requests' || p.id !== GENERAL).map(option) },
    { key: 'queryId', label: 'Saved query (from the Database page, where it can only read)', type: 'select', value: x.queryId, options: list(x.queryId, p.queries.map((q) => [q.id, q.name]), p.queries.length ? '' : 'No saved queries yet: add one on the Database page'), when: is('query') },
    { key: 'as', label: 'As', type: 'radio', inline: true, value: x.as, options: SHAPES.map(option), when: is('query') },
    { key: 'x', label: 'Column across (empty = the first)', value: x.x, suggest: [], when: chart },
    { key: 'y', label: 'Column with the value (empty = the last, or the first for a number)', value: x.y, suggest: [], when: is('query') },
    { key: 'limitOp', label: 'Mark red', type: 'select', value: x.limitOp, options: [['', 'Never'], ['above', 'When the value is above'], ['below', 'When the value is below']].map(option), when: is('query') },
    { key: 'limit', label: 'Limit', value: x.limit, when: (get) => get('source') === 'query' && !!get('limitOp') },
    { key: 'refreshSec', label: 'Read it again', type: 'select', value: String(x.refreshSec), options: REFRESH.map(option), when: is('query') },
    { key: 'sourceId', label: 'Log', type: 'select', value: x.sourceId, options: list(x.sourceId, logs, 'All tasks and log sources'), when: is('logs') },
    { key: 'folder', label: 'Requests', type: 'select', value: x.folder, options: list(x.folder, p.folders.map((f) => [f.id, f.name]), 'All requests of the project'), when: is('requests') },
    { key: 'taskId', label: 'Task', type: 'select', value: x.taskId || p.tasks[0]?.id || '', options: list(x.taskId, p.tasks.map((t) => [t.id, t.name]), p.tasks.length ? '' : 'No tasks yet'), when: is('task') },
    { key: 'name', label: 'Title (empty = the name of what it shows)', value: x.name },
    { key: 'w', label: 'Width', type: 'select', value: String(x.w), options: WIDTHS.map(option) },
    { key: 'preview', label: 'Preview', type: 'note', when: is('query') },
  ],
  follow(get, put) {
    if (get('source') !== 'query') return;
    const id = get('queryId'), panel = { id: '', as: get('as'), x: get('x'), y: get('y'), limitOp: get('limitOp'), limit: get('limit'), w: 8 };
    const res = read.get(id), draw = (html) => { if (html !== seen) { seen = html; put('preview', html); } };
    if (res) { put.suggest('x', res.columns || []); put.suggest('y', res.columns || []); return draw(res.ok ? resultHtml(panel, res) : `<span class="warn-text">${esc(res.error)}</span>`); }
    const r = reading(p, id); if (!r) return draw(`<span class="hint">${p.queries.length ? 'This query has no connection yet: choose one on the Database page.' : 'Save a query on the Database page first.'}</span>`);
    draw('<span class="hint">Reading…</span>'); if (asked === id) return; asked = id;
    api().dbRun({ id: uid(), ...r }).catch((err) => ({ ok: false, error: err.message })).then((out) => { read.set(id, out); if (S.modal?.follow && document.getElementById('mf-preview')) S.modal.follow(get, put); });
  },
  onOk(v) {
    const n = { ...x, ...v, refreshSec: +v.refreshSec, w: +v.w, name: v.name.trim() }; delete n.preview;
    const why = n.source === 'query' && !n.queryId ? 'Choose a query' : n.source === 'task' && !n.taskId ? 'Choose a task' : n.source === 'query' && n.limitOp && !(String(n.limit).trim() && Number.isFinite(+n.limit)) ? 'Enter the limit as a number' : '';
    if (why) { notify(why, 'error', 6000); return openPanelForm(old, n); }
    if (old) { const at = p.dashboard.find((k) => k.id === old.id); if (at) Object.assign(at, n, { id: at.id }); } else p.dashboard.push({ ...n, id: uid() });
    saveDB(); setPage('dashboard'); readPanels();
  } });
}

const find = (d) => currentPlace().dashboard.find((x) => x.id === d.id);
const move = (x, to) => { const list = currentPlace().dashboard, i = list.indexOf(x); if (i < 0 || to < 0 || to >= list.length) return; list.splice(to, 0, ...list.splice(i, 1)); saveDB(); renderPage('dashboard'); };
export const dashboardActions = {
  'open-dashboard'() { setPage('dashboard'); followDashboard(); },
  'dash-refresh'() { readPanels({ all: true }); },
  'dash-arrange'() { D().arrange = !D().arrange; renderPage('dashboard'); },
  'dash-rows'(d) { const r = D().rows; if (r.has(d.id)) r.delete(d.id); else r.add(d.id); refreshPanels(); },
  'dash-add'(_d, el) {
    const p = currentPlace(), gone = firstPanels().filter((x) => !p.dashboard.some((y) => y.id === x.id));
    if (!gone.length) return openPanelForm();
    openMenu([{ label: 'Data panel…', run: () => openPanelForm() }, ...gone.map((x) => ({ label: BUILT_IN[x.id], run: () => { p.dashboard.push(x); saveDB(); renderPage('dashboard'); } }))], el);
  },
  'dash-menu'(d, el) {
    const x = find(d), p = currentPlace(); if (!x) return;
    const i = p.dashboard.indexOf(x);
    openMenu([
      ...(BUILT_IN[x.source] ? [] : [{ label: 'Change…', run: () => openPanelForm(x) }]),
      ...(x.source === 'query' ? [{ label: 'Refresh', run: () => readPanel(p, x) }, { label: 'Open its query', disabled: !p.queries.some((q) => q.id === x.queryId), run: () => import('./database.js').then((m) => m.databaseActions['db-select']({ kind: 'query', id: x.queryId })) }] : []),
      ...(BUILT_IN[x.source] ? [] : [{ sep: true }]),
      { label: 'Move back', disabled: !i, run: () => move(x, i - 1) }, { label: 'Move on', disabled: i === p.dashboard.length - 1, run: () => move(x, i + 1) }, { head: 'Width' },
      ...WIDTHS.map(([w, label]) => ({ label, hint: w === x.w ? 'now' : '', run: () => { x.w = w; saveDB(); renderPage('dashboard'); } })), { sep: true },
      { label: 'Remove panel', danger: true, hint: BUILT_IN[x.source] ? 'what it shows stays' : '', run: () => undoable(`Removed ${panelName(p, x)}`, () => { p.dashboard = p.dashboard.filter((y) => y.id !== x.id); }) },
    ], el);
  },
  'dash-pipeline'(d) { return pipelineActions['pipeline-select']({ id: d.id }); },
  // Runs it without leaving the page
  async 'dash-pipeline-run'(d) {
    const p = currentPlace(), pl = p.pipelines.find((x) => x.id === d.id); if (!pl) return;
    const r = await runPipeline(p, pl, { unattended: true });
    if (r.state === 'failed') notify(`${pl.name}: ${r.message}`, 'error', 9000, { label: 'Show', run: () => { pipelineActions['pipeline-select']({ id: pl.id }); if (lastRun(pl.id)) pipelineActions['pipeline-tab']({ tab: 'run' }); } });
  },
};

export function wireDashboard() {
  document.addEventListener('change', (e) => { const id = e.target.dataset?.dashWidth, x = id && find({ id }); if (x) { x.w = +e.target.value; saveDB(); renderPage('dashboard'); } });
  let dragged = null;
  const clear = () => { for (const x of document.querySelectorAll('.ds-panel.drop')) x.classList.remove('drop'); };
  document.addEventListener('dragstart', (e) => { const el = D().arrange && e.target.closest?.('.ds-panel'); if (!el) return; dragged = el.dataset.panel; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); });
  document.addEventListener('dragover', (e) => { const el = dragged && e.target.closest?.('.ds-panel'); if (!el) return; e.preventDefault(); clear(); el.classList.add('drop'); });
  document.addEventListener('dragend', () => { dragged = null; clear(); });
  document.addEventListener('drop', (e) => {
    const el = dragged && e.target.closest?.('.ds-panel'); if (!el) return;
    e.preventDefault(); clear(); const x = find({ id: dragged }), to = currentPlace().dashboard.findIndex((y) => y.id === el.dataset.panel); dragged = null;
    if (x) move(x, to);
  });
}
