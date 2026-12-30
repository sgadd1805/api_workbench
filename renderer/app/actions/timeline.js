// Record timeline page (views/timeline.js): reads one record's rows with the project's saved queries, and its log entries
// from the live logs or a recorded run (main/timeline.js).
import { S, currentPlace, saveDB, uid } from '../store.js';
import { newTimelineQuery, rowEvents, logEvents } from '../timeline.js';
import { RECORD_VAR, usesRecordId } from '../logscan.js';
import { connectionDef } from '../database.js';
import { activeVars } from '../vars.js';
import { renderPage } from '../views/index.js';
import { setPage } from './core.js';
import { currentSql } from './queryfiles.js';

const st = () => S.timeline;
const api = () => window.electronAPI;
const rerender = () => renderPage('timeline');
const ROWS = 500;

async function loadRuns() {
  const p = currentPlace();
  const r = await api().jobRunList({ taskIds: p.tasks.map((t) => t.id) });
  if (!r.ok || currentPlace() !== p) return;
  st().runs = { for: p.id, list: r.runs || [] };
  if (!st().runs.list.some((x) => x.id === st().runId)) st().runId = '';
  rerender();
}

// Reads everything for the record; what fails is named and the rest is still shown. The newest request wins.
let asked = 0;
export async function showTimeline() {
  const p = currentPlace(), recordId = st().recordId.trim(); if (!recordId) return;
  const n = ++asked, events = [], problems = [], run = st().runs?.for === p.id ? st().runs.list.find((x) => x.id === st().runId) : null;
  Object.assign(st(), { busy: true, result: null, open: [] }); rerender();
  // One at a time: they may share a database that allows few connections.
  for (const x of p.timeline.queries) {
    const q = p.queries.find((y) => y.id === x.queryId), name = q?.name || 'A query';
    if (!q) { problems.push('A query was deleted or not chosen'); continue; }
    if (!usesRecordId(q.sql)) { problems.push(`${name} wasn't run: it doesn't use {{${RECORD_VAR}}}`); continue; }
    const connection = connectionDef(p, q.databaseId);
    if (!connection) { problems.push(`${name} wasn't run: it has no connection`); continue; }
    st().dbRunId = uid();
    let sql; try { sql = await currentSql(p, q); } catch (err) { problems.push(`${name}: ${err.message}`); continue; }
    const r = await api().dbRun({ id: st().dbRunId, connection, sql, vars: { ...activeVars(p), [RECORD_VAR]: recordId }, limit: ROWS });
    if (n !== asked) return;
    if (!r.ok) { problems.push(`${name}: ${r.error}`); continue; }
    if (r.truncated) problems.push(`${name}: only the first ${ROWS} rows are shown`);
    try { events.push(...rowEvents({ source: name, time: x.time.trim(), title: x.title.trim(), columns: r.columns, rows: r.rows }, p.timeline.databaseZone)); } catch (err) { problems.push(`${name}: ${err.message}`); }
  }
  // A run made since the app opened is in its task's live log too.
  const live = [...p.tasks.filter((t) => t.id !== run?.taskId), ...p.logSources].map(({ id, name }) => ({ id, name }));
  const r = await api().timelineLogs({ recordId, idPattern: p.logScan?.idPattern?.trim() || '', live, run: run ? { taskId: run.taskId, id: run.id, name: run.task } : null });
  if (n !== asked) return;
  if (!r.ok) problems.push(`Logs: ${r.error}`);
  for (const log of r.logs || []) {
    if (log.found > log.entries.length) problems.push(`${log.source}: only the latest ${log.entries.length} of ${log.found} log entries are shown`);
    if (log.damaged) problems.push(`${log.source}: ${log.damaged} part${log.damaged === 1 ? '' : 's'} of the log couldn't be read`);
    events.push(...logEvents(log, p.timeline.logZone));
  }
  Object.assign(st(), { busy: false, dbRunId: null, result: { for: p.id, recordId, events, problems } }); rerender();
}

function cancel() { asked++; if (st().dbRunId) api().dbCancel(st().dbRunId); Object.assign(st(), { busy: false, dbRunId: null }); }

export const timelineActions = {
  // d.id: a record to show at once, d.run: the recorded run it was found in
  async 'open-timeline'(d = {}) {
    if (d.id) { cancel(); Object.assign(st(), { recordId: d.id, runId: d.run || '', result: null }); }
    setPage('timeline');
    await loadRuns();
    if (d.id) return showTimeline();
  },
  'timeline-show'() { return showTimeline(); },
  'timeline-cancel'() { cancel(); rerender(); },
  'timeline-settings'() { st().editing = !st().editing; },
  'timeline-open'(d) { const i = +d.index, open = st().open; st().open = open.includes(i) ? open.filter((x) => x !== i) : [...open, i]; },
  'timeline-query-add'() { const p = currentPlace(); p.timeline.queries.push(newTimelineQuery()); st().editing = true; saveDB(); rerender(); },
  'timeline-query-delete'(d) { const p = currentPlace(); p.timeline.queries.splice(+d.index, 1); st().editing = true; saveDB(); rerender(); },
};

export function onTimelineInput(el) {
  if (el.id === 'tl-recordId') { st().recordId = el.value; const b = document.querySelector('[data-action="timeline-show"]'); if (b) b.disabled = !el.value.trim(); return true; }
  const m = /^tl-(\d+)-(time|title)$/.exec(el.id || ''), p = currentPlace(); if (!m) return false;
  p.timeline.queries[+m[1]][m[2]] = el.value; saveDB(); return true;
}
export function onTimelineChange(el) {
  const p = currentPlace();
  if (el.id === 'tl-runId') { st().runId = el.value; return true; }
  if (el.id === 'tl-databaseZone' || el.id === 'tl-logZone') { p.timeline[el.id.slice(3)] = el.value; saveDB(); if (st().result) showTimeline(); return true; }
  const m = /^tl-(\d+)-queryId$/.exec(el.id || '');
  if (m) { p.timeline.queries[+m[1]].queryId = el.value; st().editing = true; saveDB(); rerender(); return true; }
  return /^tl-/.test(el.id || '');
}
