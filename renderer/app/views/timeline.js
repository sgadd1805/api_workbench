// Record timeline page (S.page === 'timeline'; actions/timeline.js): one record's rows and log lines in time order.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S, currentProject } from '../store.js';
import { ZONES, merge, dayOf, clockOf, gap } from '../timeline.js';
import { RECORD_VAR, usesRecordId } from '../logscan.js';
import { rowsTable } from './database.js';
import { runWhen } from './runs.js';

const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('');

function queryRow(p, x, i) {
  const q = p.queries.find((y) => y.id === x.queryId), id = (k) => `tl-${i}-${k}`;
  return `<div class="db-rule"><div class="spec-row wrap"><select id="${id('queryId')}" aria-label="Query"><option value="">Choose a query…</option>${x.queryId && !q ? `<option value="${esc(x.queryId)}" selected>(deleted query)</option>` : ''}${options(p.queries.map((y) => [y.id, y.name]), x.queryId)}</select>
      <input type="text" id="${id('time')}" aria-label="Time column" value="${esc(x.time)}" placeholder="time column, e.g. created_at" class="db-column" spellcheck="false"/>
      <input type="text" id="${id('title')}" aria-label="Title column" value="${esc(x.title)}" placeholder="title column, e.g. status" class="db-column" spellcheck="false"/>
      <button class="btn-ghost small" data-action="timeline-query-delete" data-index="${i}" title="Remove query" aria-label="Remove query">✕</button></div>
    ${q && !usesRecordId(q.sql) ? `<p class="warn-text">⚠ ${esc(q.name)} doesn't use <code>{{${RECORD_VAR}}}</code>, so it isn't run.</p>` : ''}</div>`;
}

function settingsHtml(p) {
  const t = p.timeline;
  return `<details class="task-editor" ${S.timeline.editing || !t.queries.length ? 'open' : ''}><summary class="section-title" style="cursor:pointer" data-action="timeline-settings">What it reads</summary>
    ${t.queries.map((x, i) => queryRow(p, x, i)).join('')}
    <div class="spec-row"><button class="btn-ghost small" data-action="timeline-query-add">+ Query</button>${p.queries.length ? '' : '<span class="hint">Save a query on the Database page first.</span>'}</div>
    <div class="spec-row wrap"><label class="hint" for="tl-databaseZone">Times without a zone are, in the database,</label><select id="tl-databaseZone">${options(ZONES, t.databaseZone)}</select>
      <label class="hint" for="tl-logZone">and in logs</label><select id="tl-logZone">${options(ZONES, t.logZone)}</select></div>
    <p class="hint">Each query gets the record's id as <code>{{${RECORD_VAR}}}</code>. Log lines are found by ${p.logScan?.idPattern ? `the record id pattern <code>${esc(p.logScan.idPattern)}</code>` : 'the id as a separate word, or by a record id pattern if you set one'} (Tasks &amp; logs → Errors → Scan settings).</p></details>`;
}

function eventHtml(e, i, before) {
  const open = S.timeline.open.includes(i), time = e.t === null ? '' : e.dateOnly ? '' : clockOf(e.t);
  const note = e.t === null ? `${e.when}: ${e.written === null ? 'NULL' : e.written || '(empty)'}` : e.dateOnly ? 'date only' : e.received ? 'when received' : '';
  return `<details class="tl-event tl-${e.kind}${/^(ERROR|FATAL)$/.test(e.level || '') ? ' tl-error' : ''}" ${open ? 'open' : ''}><summary data-action="timeline-open" data-index="${i}">
      <span class="mono tl-time" title="${esc(e.written || '')}">${time}</span><span class="hint tl-gap">${before && e.t !== null && !e.dateOnly && !before.dateOnly ? esc(gap(e.t - before.t)) : ''}</span>
      <span class="tl-source">${icon(e.kind === 'row' ? 'database' : 'run', { size: 12 })} ${esc(e.source)}</span><span class="grow tl-title${e.kind === 'log' ? ' mono' : ''}">${esc(e.title === '' ? '(empty)' : e.title)}</span>${note ? `<span class="hint">${esc(note)}</span>` : ''}</summary>
    ${e.kind === 'row' ? rowsTable({ columns: e.columns, rows: [e.row] }) : `<div class="log-view small">${e.lines.map((l) => `<div class="log-line">${esc(l)}</div>`).join('')}${e.more ? `<div class="hint">… ${e.more} more lines</div>` : ''}</div>`}</details>`;
}

function resultHtml(r) {
  const { dated, undated } = merge(r.events), rows = r.events.filter((e) => e.kind === 'row').length;
  let day = '';
  const list = dated.map((e, i) => { const d = dayOf(e.t), head = d === day ? '' : `<h4 class="tl-day">${d}</h4>`; day = d; return head + eventHtml(e, i, dated[i - 1]); }).join('');
  return `<p class="hint">Record <b>${esc(r.recordId)}</b>: ${rows} row${rows === 1 ? '' : 's'} and ${r.events.length - rows} log entr${r.events.length - rows === 1 ? 'y' : 'ies'}. Times are shown in this computer's zone.</p>
    ${r.problems.map((x) => `<p class="warn-text">⚠ ${esc(x)}</p>`).join('')}
    ${list || (undated.length ? '' : '<p class="hint">Nothing found for this record.</p>')}
    ${undated.length ? `<h4 class="tl-day">Without a time</h4>${undated.map((e, i) => eventHtml(e, dated.length + i, null)).join('')}` : ''}`;
}

export function timelinePageHtml() {
  const p = currentProject();
  if (!p) return '<p class="hint">Select a project first.</p>';
  const st = S.timeline, runs = st.runs?.for === p.id ? st.runs.list : [];
  return `<div class="page-head"><h3>Record timeline: ${esc(p.name)}</h3></div>
    <div class="spec-row wrap"><label class="hint" for="tl-recordId">Record id</label><input type="text" id="tl-recordId" value="${esc(st.recordId)}" class="db-column mono" spellcheck="false"/>
      <label class="hint" for="tl-runId">Logs</label><select id="tl-runId"><option value="">live logs</option>${options(runs.map((x) => [x.id, `run of ${x.task}, ${runWhen(x.startedAt)}`]), st.runId)}</select>
      ${st.busy ? '<button class="btn-ghost small" data-action="timeline-cancel">Cancel</button><span class="hint">Reading…</span>' : `<button class="btn-primary small" data-action="timeline-show" ${st.recordId.trim() ? '' : 'disabled'}>Show</button>`}</div>
    ${settingsHtml(p)}${st.result?.for === p.id ? resultHtml(st.result) : ''}`;
}
