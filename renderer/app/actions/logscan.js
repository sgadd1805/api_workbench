// Tasks page: scanning a live log (Errors tab) or a recorded run for errors, and looking up the records they name.
import { notify } from '../../shared/notify.js';
import { S, currentPlace, saveDB, uid } from '../store.js';
import { LOG_SCAN_DEFAULTS, RECORD_VAR, scanOptions } from '../logscan.js';
import { connectionDef } from '../database.js';
import { activeVars } from '../vars.js';
import { renderPage } from '../views/index.js';
import { currentSql } from './queryfiles.js';

const st = () => S.scan;
const api = () => window.electronAPI;
const rerender = () => { if (S.tasks.view === 'scan' || S.tasks.view === 'runs') renderPage('tasks'); };

// target: { kind: 'live', id } or { kind: 'run', id, taskId }. The newest scan wins.
let asked = 0;
export async function scanLog(target) {
  const p = currentPlace(); if (!target) return;
  const key = `${target.kind}:${target.id}`, n = ++asked;
  Object.assign(st(), { for: key, busy: true, error: '', result: null, open: [], rows: null }); rerender();
  const options = scanOptions(p);
  const r = await (target.kind === 'run' ? api().jobRunScan({ taskId: target.taskId, id: target.id, options }) : api().logsScan({ id: target.id, options }));
  if (n !== asked) return;
  Object.assign(st(), { busy: false }, r.ok ? { result: r } : { error: r.error });
  rerender();
}

// The log on screen, as its Scan button says.
const shown = (d = document.querySelector('[data-action="log-scan"]')?.dataset) => d && { kind: d.kind, id: d.id, taskId: d.task };

export const logScanActions = {
  'log-scan'(d) { return scanLog(shown(d)); },
  'log-scan-settings'() { st().editing = !st().editing; },
  'log-scan-open'(d) { const i = +d.group, open = st().open; st().open = open.includes(i) ? open.filter((x) => x !== i) : [...open, i]; },
  'job-run-scan'() { const { run } = S.runs; if (run) return scanLog({ kind: 'run', id: run.id, taskId: run.taskId }); },
  async 'log-scan-rows'(d) {
    const p = currentPlace(), q = p.queries.find((x) => x.id === p.logScan?.queryId); if (!q) return;
    const connection = connectionDef(p, q.databaseId);
    if (!connection) return notify(`Choose a connection for the query ${q.name}`, 'error');
    if (st().rows?.busy) api().dbCancel(st().rows.runId);
    const mine = { group: +d.group, id: d.id, runId: uid(), busy: true };
    st().rows = mine; rerender();
    let r; try { r = await api().dbRun({ id: mine.runId, connection, sql: await currentSql(p, q), vars: { ...activeVars(p), [RECORD_VAR]: d.id }, limit: 200 }); } catch (err) { r = { ok: false, error: err.message }; }
    if (st().rows !== mine) return;
    st().rows = { ...r, group: mine.group, id: mine.id, query: q.name, connection: connection.name }; rerender();
  },
};

// Settings are saved as typed; leaving a field scans again.
const KEY = /^scan-(packages|idPattern|queryId)$/;
const set = (el) => { const p = currentPlace(), key = KEY.exec(el.id || '')?.[1]; if (!key) return ''; p.logScan = { ...LOG_SCAN_DEFAULTS, ...p.logScan, [key]: el.value }; saveDB(); return key; };
export const onLogScanInput = (el) => !!set(el);
export function onLogScanChange(el) {
  const key = set(el); if (!key) return false;
  st().editing = true;
  if (key === 'queryId') { st().rows = null; rerender(); } else scanLog(shown());
  return true;
}
