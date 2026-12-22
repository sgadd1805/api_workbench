// Tasks page: the log scan of a live log (Errors tab) or a recorded run: errors grouped by cause, with the records they
// name and those records' rows (actions/logscan.js; main/logscan.js does the grouping).
import { esc } from '../../shared/html.js';
import { S } from '../store.js';
import { LOG_SCAN_DEFAULTS, RECORD_VAR, usesRecordId } from '../logscan.js';
import { rowsTable } from './database.js';

const times = (n) => `${n.toLocaleString()} time${n === 1 ? '' : 's'}`;
const when = (t) => t.stamp || new Date(t.at).toLocaleString();

function settingsHtml(p) {
  const s = { ...LOG_SCAN_DEFAULTS, ...p.logScan }, q = p.queries.find((x) => x.id === s.queryId);
  const field = (key, label, ph) => `<div class="spec-row"><label class="hint net-label" for="scan-${key}">${label}</label><input type="text" id="scan-${key}" value="${esc(s[key])}" placeholder="${esc(ph)}" spellcheck="false" class="grow mono"/></div>`;
  return `<details class="task-editor" id="scan-settings" ${S.scan.editing ? 'open' : ''}><summary class="section-title" style="cursor:pointer" data-action="log-scan-settings">Scan settings</summary>
    ${field('packages', 'Your packages', 'com.example.orders (empty = anything that isn\'t a known library)')}
    ${field('idPattern', 'Record id', 'regular expression, e.g. order[ =](\\d+): the part in brackets is the id')}
    <div class="spec-row"><label class="hint net-label" for="scan-queryId">Look up with</label><select id="scan-queryId"><option value="">No query</option>
      ${s.queryId && !q ? `<option value="${esc(s.queryId)}" selected>(deleted query)</option>` : ''}
      ${p.queries.map((x) => `<option value="${esc(x.id)}" ${x.id === s.queryId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    ${q && !usesRecordId(q.sql) ? `<p class="warn-text">⚠ ${esc(q.name)} doesn't use <code>{{${RECORD_VAR}}}</code>, so it can't look up one record.</p>` : `<p class="hint">Clicking an id runs that saved query with the id as <code>{{${RECORD_VAR}}}</code>, or opens its timeline when there is none. Patterns under Flagged are scanned for too.</p>`}</details>`;
}

// Opens the record's timeline, with the log this scan is of.
const timelineButton = (id, label) => `<button class="btn-ghost small" data-action="open-timeline" data-id="${esc(id)}" data-run="${esc(/^run:(.*)/.exec(S.scan.for)?.[1] || '')}" title="This record's rows and log lines in time order">${esc(label)}</button>`;

function rowsHtml(r) {
  if (r.busy) return '<p class="hint">Reading…</p>';
  if (!r.ok) return `<p class="assert-fail">${esc(r.error)}</p>`;
  return `<p class="hint">${esc(r.query)}, ${esc(r.connection)}: ${r.truncated ? `only the first ${r.rows.length} rows` : r.rows.length ? `${r.rows.length} row${r.rows.length === 1 ? '' : 's'}` : `no rows for ${esc(r.id)}`}</p>${r.rows.length ? rowsTable(r) : ''}`;
}

function groupHtml(g, i, lookUp) {
  const st = S.scan, title = g.type ? g.type.split('.').at(-1) : g.messages[0];
  const id = (x) => (lookUp ? `<button class="btn-ghost small${st.rows?.group === i && st.rows.id === x ? ' active' : ''}" data-action="log-scan-rows" data-group="${i}" data-id="${esc(x)}">${esc(x)}</button>` : timelineButton(x, x));
  return `<details class="scan-group" ${st.open.includes(i) ? 'open' : ''}><summary data-action="log-scan-open" data-group="${i}"><b class="scan-count">${g.count.toLocaleString()}×</b>
      <span class="grow"><b title="${esc(g.type)}">${esc(title)}</b>${g.where ? ` <span class="mono hint">${esc(g.where)}${g.source ? ` (${esc(g.source)})` : ''}</span>` : ''}${g.type && g.messages[0] ? `<br/><span class="scan-message">${esc(g.messages[0])}</span>` : ''}</span>
      <span class="log-flag-rule">${esc(g.rule || g.level || 'trace')}</span></summary>
    <p class="hint">${times(g.count)}, ${g.count > 1 ? `from ${esc(when(g.first))} to ${esc(when(g.last))}` : `at ${esc(when(g.first))}`}</p>
    ${g.messages.length > 1 ? `<p class="hint">Also with: ${g.messages.slice(1).map((m) => `<span class="mono">${esc(m || '(no message)')}</span>`).join(' · ')}</p>` : ''}
    ${g.idCount ? `<div class="spec-row wrap scan-ids"><span class="hint">Records (${g.idCount.toLocaleString()}${g.ids.length < g.idCount ? `, first ${g.ids.length} shown` : ''})</span>${g.ids.map(id).join(' ')}</div>` : ''}
    ${st.rows?.group === i ? `${rowsHtml(st.rows)}<p>${timelineButton(st.rows.id, `Timeline of ${st.rows.id}`)}</p>` : ''}
    <div class="log-view small">${g.example.map((l) => `<div class="log-line">${esc(l)}</div>`).join('')}${g.more ? `<div class="hint">… ${g.more.toLocaleString()} more lines</div>` : ''}</div></details>`;
}

// target: the log shown: { kind: 'live', id } or { kind: 'run', id, taskId }
export function logScanHtml(p, target) {
  const key = `${target.kind}:${target.id}`, st = S.scan, r = st.for === key ? st.result : null;
  const q = p.queries.find((x) => x.id === p.logScan?.queryId), lookUp = !!q && usesRecordId(q.sql);
  const head = `<div class="spec-row wrap"><button class="btn-ghost small" data-action="log-scan" data-kind="${target.kind}" data-id="${esc(target.id)}" data-task="${esc(target.taskId || '')}" ${st.busy ? 'disabled' : ''}>↻ ${r ? 'Scan again' : 'Scan'}</button>
    <span class="hint">${st.for === key && st.busy ? 'Scanning…' : r ? `${r.matched.toLocaleString()} of ${r.entries.toLocaleString()} log entries, ${r.total.toLocaleString()} cause${r.total === 1 ? '' : 's'}${r.groups.length < r.total ? `, the ${r.groups.length} most frequent shown` : ''}` : ''}</span></div>`;
  const warn = r ? `${r.damaged ? `<p class="warn-text">⚠ ${r.damaged} part${r.damaged === 1 ? '' : 's'} of the log couldn't be read</p>` : ''}${r.untracked ? `<p class="warn-text">⚠ ${r.untracked.toLocaleString()} entries with rarer causes aren't listed</p>` : ''}` : '';
  const body = st.for === key && st.error ? `<p class="assert-fail">${esc(st.error)}</p>` : !r ? '' : r.groups.length ? r.groups.map((g, i) => groupHtml(g, i, lookUp)).join('') : `<p class="hint">${r.entries ? 'No errors found.' : 'No output yet.'}</p>`;
  return `<div class="log-scan">${head}${settingsHtml(p)}${warn}${body}</div>`;
}
