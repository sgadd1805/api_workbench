// Database page (S.page === 'database'; actions/database.js): connections, Liquibase changelogs (views/changelog.js), saved read-only queries, snapshots of
// their rows to compare, and the preflight checks that guard tasks. main/db.js runs the queries, main/dbsnapshots.js
// keeps and compares snapshots, main/preflight.js judges the checks.
import { pinButton, limitsHint } from '../retention.js';
import { esc } from '../../shared/html.js';
import { S, currentPlace, viewOpen } from '../store.js';
import { TLS_MODES, OPS, needsValue, hasPairs, otherSchemas } from '../database.js';
import { asReport } from '../dbreport.js';
import { icon } from '../../shared/icons.js';
import { changelogHtml } from './changelog.js';
import { askDbHtml } from './askdb.js';
import { planHtml } from './queryplan.js';
import { codeState } from '../codequery.js';
import { codeQueryHtml, codeSectionHtml } from './codequery.js';

const LISTS = [['database', 'databases', 'Connections'], ['changelog', 'changelogs', 'Liquibase'], ['query', 'queries', 'Queries'], ['snapshot', 'dbSnapshots', 'Snapshots'], ['preflight', 'preflights', 'Preflight checks']];
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
const pick = (list, value, none) => options([['', none], ...list.map((x) => [x.id, x.name])], value);
const row = (label, id, control) => `<div class="spec-row"><label class="hint net-label" for="${id}">${label}</label>${control}</div>`;
const text = (key, label, value, ph = '', type = 'text') => row(label, `db-${key}`, `<input type="${type}" id="db-${key}" value="${esc(value || '')}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off" class="grow"/>`);

// The selected item, or the first there is. → { kind, item } | null
export function selectedDb(p = currentPlace()) {
  if (S.database.kind === 'code') { const st = codeState(p), item = st.items.get(st.open); if (item) return { kind: 'code', item }; }
  const list = p[LISTS.find(([k]) => k === S.database.kind)?.[1]];
  const item = list?.find((x) => x.id === S.database.id);
  if (item) return { kind: S.database.kind, item };
  for (const [kind, key] of LISTS) if (p[key].length) return { kind, item: p[key][0] };
  return null;
}

// marked: the places of columns that stand out
export function rowsTable({ columns = [], rows = [], marked = [] }) {
  return `<div class="db-table"><table><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r) => `<tr>${r.map((v, i) => (v === null ? '<td class="hint">NULL</td>' : v === '' ? '<td class="hint">(empty)</td>' : `<td${marked.includes(i) ? ' class="warn-text"' : ''} title="${esc(v.slice(0, 1000))}">${esc(v.length > 200 ? v.slice(0, 200) + '…' : v)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// Where a result came from, as the server itself said.
const identityLine = (i) => `<p class="db-identity"><b>${esc(i.database)}</b> · ${esc(i.schema)} · user ${esc(i.user)}${i.server ? ` · ${esc(i.server)}` : ''} · Postgres ${esc(i.version)}</p>
  ${i.canWrite ? '<p class="hint">Queries run read-only, but this login could change data elsewhere. A read-only login is safer.</p>' : ''}
  ${!i.encrypted && !i.local ? '<p class="warn-text">⚠ This connection isn\'t encrypted.</p>' : ''}`;
const errorLine = (error) => `<p class="assert-fail">${esc(error)}</p>`;
const busy = (label) => `<button class="btn-ghost small" data-action="db-cancel">${icon('stop')} Cancel</button><span class="hint">${label}</span>`;

function connectionHtml(d) {
  const st = S.database, r = st.result;
  const ask = askDbHtml(d, { busy, identityLine, errorLine, rowsTable, planHtml }), form = `${text('name', 'Name', d.name, 'e.g. test database')}
    ${text('host', 'Host', d.host, 'db.example.com')}${text('port', 'Port', d.port, '5432')}
    ${text('database', 'Database', d.database)}${text('schema', 'Schema', d.schema, 'checked before every run; queries can leave it out')}
    ${text('user', 'User', d.user, 'a login with read-only rights is safest')}
    ${text('password', 'Password', d.password, d.passwordCommand ? 'not used: the command below is' : '', 'password')}
    ${text('passwordCommand', 'or command', d.passwordCommand, 'prints the password, e.g. aws rds generate-db-auth-token …')}
    ${row('Encryption', 'db-tls', `<select id="db-tls">${options(TLS_MODES, d.tls)}</select>`)}
    ${text('caFile', 'CA file', d.caFile, 'extra trusted certificate (PEM), e.g. the RDS bundle')}
    <div class="spec-row"><span class="net-label"></span>${st.runId ? busy('Connecting…') : `<button class="btn-primary small" data-action="db-test">Test connection</button>`}
      <button class="btn-ghost small" data-action="db-delete">Delete</button></div>
    ${r?.for === d.id ? (r.ok ? `<p class="assert-pass">✓ Connected</p>${identityLine(r.identity)}` : errorLine(r.error)) : ''}`;
  return ask ? `${ask}<details class="task-editor" id="db-settings" ${st.settings || r?.for === d.id ? 'open' : ''}><summary class="section-title" style="cursor:pointer" data-action="db-settings">Connection settings</summary>${form}</details>` : form;
}

// The rows of one query: as a table, or as a report with headings and checked rows (dbreport.js).
const LONG = 90; // a heading longer than this is a note
function reportTable(x) {
  return `<div class="db-table db-report"><table><thead><tr>${x.columns.map((c, i) => `<th${i ? ' class="num"' : ''}>${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${x.rows.map((r) => (r.kind === 'gap' ? `<tr class="db-gap"><td colspan="${x.columns.length}"></td></tr>`
    : r.kind === 'heading' ? `<tr class="${r.name.length > LONG ? 'db-note' : 'db-heading'}"><td colspan="${x.columns.length}">${esc(r.name)}</td></tr>`
      : `<tr${r.checked ? ' class="db-check"' : ''}><td>${esc(r.name)}</td>${r.values.map((v, i) => `<td class="num${r.off.includes(i) ? ' db-off' : ''}">${v === null ? '<span class="hint">NULL</span>' : esc(v)}</td>`).join('')}</tr>`)).join('')}</tbody></table></div>`;
}
// → { result, report: null when it is shown as a table, can: a report is possible } of the query on screen
export function shownRows(q, r = S.database.result) {
  const result = r?.results?.[S.database.part] || r?.results?.[0], report = result?.columns ? asReport(result, q.mark) : null;
  return { result, can: !!report, report: report && (q.show ? q.show === 'report' : report.shaped) ? report : null };
}
const counted = (n) => `${n} row${n === 1 ? '' : 's'}`;
export function queryRowsHtml(q) {
  const { result: x, report, can } = shownRows(q); if (!x) return '';
  if (x.error) return errorLine(x.error);
  const want = q.mark.value.trim() || '0', off = report?.off || [], bad = off.reduce((n, r) => n + r.off.length, 0);
  const verdict = !report || !q.mark.rows.trim() ? '' : !report.checked ? `<p class="hint">No row starts with "${esc(q.mark.rows.trim())}".</p>`
    : !bad ? `<p class="assert-pass">✓ ${report.checked === 1 ? 'The checked row is' : `All ${report.checked} checked rows are`} ${esc(want)}</p>`
      : `<p class="warn-text">⚠ ${bad} value${bad === 1 ? ' isn\'t' : 's aren\'t'} ${esc(want)}: ${esc(off.slice(0, 3).map((r) => `${r.name.trim()} (${r.off.map((i) => report.columns[i + 1]).join(', ')})`).join('; '))}${off.length > 3 ? ' …' : ''}</p>`;
  return `<p class="${x.truncated ? 'warn-text' : 'hint'}">${x.truncated ? `⚠ Only the first ${counted(x.rows.length)}: there are more${x.would ? ` that ${x.would}` : ''}` : x.would ? `<b>${counted(x.rows.length)} ${x.would}</b>` : counted(x.rows.length)} · ${x.ms} ms</p>${verdict}
    ${report ? reportTable(report) : rowsTable(x)}
    <div class="spec-row wrap"><button class="btn-ghost small" data-action="db-copy" title="Paste it as a table into an email, a document or a spreadsheet">Copy</button><button class="btn-ghost small" data-action="db-csv">Save as CSV…</button>
      ${can ? `<label class="hint" for="db-show">Show as</label><select id="db-show" class="db-short">${options([['table', 'a table'], ['report', 'a report']], report ? 'report' : 'table')}</select>` : ''}</div>`;
}
function queryResultHtml(q, r) {
  const st = S.database, many = r.results.length > 1, at = r.results[st.part] ? st.part : 0;
  const tabs = !many ? '' : `<div class="tabs db-parts">${r.results.map((x, i) => `<button class="tab${i === at ? ' active' : ''}" data-action="db-part" data-index="${i}">${i + 1}. ${esc(x.title || 'Query')} <span class="${x.error ? 'assert-fail' : 'hint'}">${x.error ? 'failed' : `${x.rows.length}${x.truncated ? '+' : ''}`}</span></button>`).join('')}</div>`;
  const { report } = shownRows(q, r);
  return `${identityLine(r.identity)}${tabs}
    ${report ? `<div class="spec-row wrap"><label class="hint" for="db-markRows">Check the rows that start with</label><input type="text" id="db-markRows" value="${esc(q.mark.rows)}" placeholder="nothing is checked" class="db-column" spellcheck="false"/><label class="hint" for="db-markValue">Their values should be</label><input type="text" id="db-markValue" value="${esc(q.mark.value)}" placeholder="0" class="db-value" spellcheck="false"/></div>` : ''}
    <div id="db-rows">${queryRowsHtml(q)}</div>`;
}

const SECONDS = [[30, '30 seconds'], [120, '2 minutes'], [300, '5 minutes'], [900, '15 minutes']];
function queryHtml(p, q) {
  const st = S.database, r = st.result, on = p.databases.find((d) => d.id === q.databaseId), ready = q.sql.trim() && q.databaseId && !st.fileError ? '' : 'disabled';
  const schemas = otherSchemas(q, on).map((x) => `<div class="spec-row wrap db-schema"><span>${q.file ? 'The file' : 'This query'} names the schema <b>${esc(x.name)}</b>, but ${esc(on.name)} uses <b>${esc(x.to)}</b>.</span>
      <select data-schema="${esc(x.name)}" id="db-schema" aria-label="Schema to read for ${esc(x.name)}" class="db-short">${options([['swap', `Read ${x.to} instead`], ['keep', `Read ${x.name}, as written`]], x.swap ? 'swap' : 'keep')}</select>
      ${x.swap && x.quoted ? `<span class="warn-text">⚠ Quoted text in it names ${esc(x.name)} too. That part stays as written.</span>` : ''}</div>`).join('');
  const sec = SECONDS.some(([n]) => n === q.sec) ? SECONDS : [...SECONDS, [q.sec, `${q.sec} seconds`]];
  return `${text('name', 'Name', q.name)}
    ${row('Connection', 'db-databaseId', `<select id="db-databaseId">${pick(p.databases, q.databaseId, 'Choose…')}</select>`)}
    ${q.file ? `${row('SQL file', 'db-file', `<input type="text" id="db-file" value="${esc(q.file)}" class="grow" spellcheck="false" autocomplete="off"/><button class="btn-ghost small" data-action="db-file-pick">Choose…</button><button class="btn-ghost small" data-action="db-file-edit">Edit</button><button class="btn-ghost small" data-action="db-file-drop" title="Keep the text here, and stop reading the file">Write it here instead</button>`)}
      ${st.fileError ? errorLine(st.fileError) : `<details class="db-source"><summary class="hint">SQL</summary><pre class="log-view small">${esc(q.sql)}</pre></details>`}`
    : `<textarea id="db-sql" class="mono db-sql" rows="10" spellcheck="false" placeholder="SELECT count(*) FROM job WHERE status = {{status}}">${esc(q.sql)}</textarea>`}
    ${schemas}
    <p class="hint">${q.file ? 'The file is read again at each run. All of its queries run' : 'One or more queries (SELECT, WITH, VALUES or TABLE) with <code>;</code> between them,'} in a read-only transaction that is always rolled back: it can't change the database. <code>{{variables}}</code> come from the active environment and are sent as values: don't put quotes around them.</p>
    <div class="spec-row wrap">${st.runId ? busy(st.doing) : `<button class="btn-primary small" data-action="db-run" ${ready}>${icon('play')} Run</button>
      <button class="btn-ghost small" data-action="db-explain" ${ready} title="Shows how Postgres would run it, and which index might help. Doesn't run it.">Why is it slow?</button>
      <label class="hint" for="db-limit">Show up to</label><select id="db-limit" class="db-short">${options([['50', '50'], ['200', '200'], ['1000', '1,000'], ['5000', '5,000']], String(st.limit))}</select><span class="hint">rows</span>
      <label class="hint" for="db-sec">Stop a query after</label><select id="db-sec" class="db-short">${options(sec.map(([n, l]) => [String(n), l]), String(q.sec))}</select>`}
      <span class="grow"></span>${q.file ? '' : '<button class="btn-ghost small" data-action="db-file-pick">Use a .sql file…</button>'}<button class="btn-ghost small" data-action="db-delete">Delete</button></div>
    ${r?.for === q.id ? (r.plan ? planHtml(r, { action: 'db-explain', identityLine, busy: !!st.runId }) : r.ok ? queryResultHtml(q, r) : errorLine(r.error)) : ''}`;
}

function ruleHtml(p, r, i) {
  const id = (k) => `dbr-${i}-${k}`;
  return `<div class="db-rule"><div class="spec-row"><input type="text" id="${id('name')}" aria-label="Rule name" value="${esc(r.name)}" placeholder="What this checks" class="grow"/>
      <button class="btn-ghost small" data-action="db-rule-delete" data-index="${i}" title="Delete rule" aria-label="Delete rule">✕</button></div>
    <div class="spec-row wrap"><select id="${id('queryId')}" aria-label="Query">${pick(p.queries, r.queryId, 'Choose a query…')}</select>
      <input type="text" id="${id('column')}" aria-label="Column" value="${esc(r.column)}" placeholder="column (empty = first)" class="db-column"/>
      <select id="${id('op')}" aria-label="Test" class="db-short">${options(OPS, r.op)}</select>
      ${needsValue(r.op) ? `<input type="text" id="${id('value')}" aria-label="Value" value="${esc(r.value)}" placeholder="value or {{variable}}" class="db-column"/>` : ''}</div>
    ${r.op === 'show' ? '' : `<div class="spec-row"><label class="hint" for="${id('level')}">If not</label><select id="${id('level')}" class="db-short">${options([['block', 'block the start'], ['warn', 'warn']], r.level)}</select>
      ${r.level === 'block' ? `<label class="hint"><input type="checkbox" id="${id('allowOverride')}" ${r.allowOverride ? 'checked' : ''}/> can be overridden by typing the connection's name</label>` : ''}</div>`}</div>`;
}

const STATUS = { pass: ['PASS', 'assert-pass'], show: ['SHOW', 'hint'], warn: ['WARN', 'warn-text'], block: ['BLOCK', 'assert-fail'], error: ['ERROR', 'assert-fail'] };
const HEAD = { pass: ['assert-pass', '✓ All rules passed'], confirm: ['warn-text', '⚠ Not all rules passed'], refused: ['assert-fail', '✕ Blocked'] };

function resultHtml(r, task) {
  const [cls, head] = HEAD[r.outcome];
  let start = '';
  if (task) {
    const label = S.database.restart ? 'Restart' : 'Start', name = esc(task.name);
    if (r.used) start = '<p class="hint">Started. Run the check again for another start.</p>';
    else if (r.expired) start = '<p class="hint">This check is more than two minutes old: run it again to start.</p>';
    else if (r.outcome === 'pass') start = `<div class="spec-row"><button class="btn-primary small" data-action="db-start">${icon('play')} ${label} ${name}</button></div>`;
    else if (r.outcome === 'confirm') start = `<div class="spec-row wrap"><label class="hint" for="db-confirm">To ${label.toLowerCase()} ${name} anyway, type <b>${esc(r.connection)}</b></label>
      <input type="text" id="db-confirm" value="${esc(S.database.confirm)}" autocomplete="off" spellcheck="false" class="db-column"/>
      <button class="btn-primary danger small" data-action="db-start" ${S.database.confirm.trim() === r.connection ? '' : 'disabled'}>${label} anyway</button></div>`;
    else start = `<p class="hint">${name} can't start until this passes.</p>`;
  }
  return `<div class="db-checked"><h4 class="${cls}">${head}</h4>${r.identity ? identityLine(r.identity) : ''}${r.error ? errorLine(r.error) : ''}
    <div class="db-results">${r.rules.map((x) => `<div class="db-result"><b class="db-status ${STATUS[x.status][1]}">${STATUS[x.status][0]}</b><span class="grow">${esc(x.name)}</span><span class="mono db-found">${esc(x.found)}</span></div>
      ${x.rows ? `<details ${x.status === 'pass' ? '' : 'open'}><summary class="hint">Rows${x.more ? ` (first ${x.rows.length})` : ''}</summary>${rowsTable(x)}</details>` : ''}`).join('')}</div>${start}</div>`;
}

function preflightHtml(p, f) {
  const st = S.database, r = st.result;
  const guarded = p.tasks.filter((t) => t.preflight === f.id);
  const task = guarded.find((t) => t.id === st.taskId) || null;
  const chooser = guarded.length ? `<label class="hint" for="db-taskId">for</label><select id="db-taskId">${pick(guarded, task?.id || '', 'no task: only check')}</select>`
    : '<span class="hint">No task uses this check yet: choose it under Preflight in a task\'s settings.</span>';
  return `<div class="spec-row wrap">${st.runId ? busy('Checking…') : `<button class="btn-primary small" data-action="db-check" ${f.rules.length && f.databaseId ? '' : 'disabled'}>${icon('play')} Run check</button>${chooser}`}</div>
    ${r?.for === f.id ? resultHtml(r, task) : ''}
    <details class="task-editor" ${r?.for === f.id || st.taskId ? '' : 'open'}><summary class="section-title" style="cursor:pointer">Rules (${f.rules.length})</summary>
      ${text('name', 'Name', f.name)}
      ${row('Connection', 'db-databaseId', `<select id="db-databaseId">${pick(p.databases, f.databaseId, 'Choose…')}</select>`)}
      ${f.rules.map((x, i) => ruleHtml(p, x, i)).join('')}
      <div class="spec-row"><button class="btn-ghost small" data-action="db-rule-add">+ Rule</button><span class="grow"></span><button class="btn-ghost small" data-action="db-delete">Delete check</button></div>
      <p class="hint">A query that fails, or finds nothing where a value is expected, always blocks. The check uses its own connection: make sure it is the database the task uses.</p></details>`;
}

// ---- snapshots
const rowCount = (n) => `${n} row${n === 1 ? '' : 's'}`;
const when = (at) => new Date(at).toLocaleString();
export const snapshotTitle = (x) => `${x.label || 'Snapshot'} · ${when(x.at)}`;

const COMPARED = { same: ['assert-pass', '✓ No differences'], different: ['warn-text', 'Differences found'], nothing: ['warn-text', '⚠ Nothing to compare in at least one query'], error: ['assert-fail', '✕ Could not be compared'] };
const QUERY_STATUS = { same: ['SAME', 'assert-pass'], different: ['DIFF', 'warn-text'], nothing: ['NONE', 'warn-text'], error: ['ERROR', 'assert-fail'] };
const cell = (v) => (v === null ? '<span class="hint">NULL</span>' : v === '' ? '<span class="hint">(empty)</span>' : `<span title="${esc(v.slice(0, 1000))}">${esc(v.length > 200 ? v.slice(0, 200) + '…' : v)}</span>`);

const BEFORE_AFTER = { before: 'before', after: 'after', added: 'Added', removed: 'Removed' };
function changesTable(q, words) {
  return `<div class="db-table"><table><thead><tr>${q.keys.map((k) => `<th>${esc(k)}</th>`).join('')}<th>column</th><th>${words.before}</th><th>${words.after}</th></tr></thead><tbody>
    ${q.changed.map((r) => r.cells.map((c, i) => `<tr>${r.key.map((v) => `<td>${i ? '' : cell(v)}</td>`).join('')}<td>${esc(c.column)}</td><td>${cell(c.before)}</td><td>${cell(c.after)}</td></tr>`).join('')).join('')}</tbody></table></div>`;
}

function comparedHtml(q, words) {
  if (q.sides) { const [a, b] = q.sides.map(esc); words = { before: a, after: b, added: `Only in ${b}`, removed: `Only in ${a}` }; }
  const [label, cls] = QUERY_STATUS[q.status], n = q.counts;
  const part = (count, list, title, table) => (count ? `<details open><summary class="hint">${title}: ${rowCount(count)}${list.length < count ? ` (first ${list.length} shown)` : ''}</summary>${table}</details>` : '');
  const found = q.status === 'error' ? q.error : q.status === 'nothing' ? `no rows in either ${q.sides ? 'query' : 'snapshot'}` : q.sides ? `${n.changed} differ, ${n.added} only in the second, ${n.removed} only in the first, ${n.same} the same` : `${n.changed} changed, ${n.added} ${words.added.toLowerCase()}, ${n.removed} ${words.removed.toLowerCase()}, ${n.same} the same`;
  return `<div class="db-result"><b class="db-status ${cls}">${label}</b><span class="grow">${esc(q.name)}</span><span class="mono db-found">${esc(found)}</span></div>
    ${q.ignored.length ? `<p class="hint">Not compared: ${esc(q.ignored.join(', '))}</p>` : ''}
    ${part(n.changed, q.changed, q.sides ? 'Different' : 'Changed', changesTable(q, words))}${part(n.added, q.added, words.added, rowsTable({ columns: q.columns, rows: q.added }))}${part(n.removed, q.removed, words.removed, rowsTable({ columns: q.columns, rows: q.removed }))}`;
}

// main/dbsnapshots.js compare()'s answer, also for recorded runs (views/runs.js)
export const comparedSetHtml = (r, words = BEFORE_AFTER) => `<div class="db-checked"><h4 class="${COMPARED[r.status][0]}">${COMPARED[r.status][1]}</h4>
      ${r.warnings.map((w) => `<p class="warn-text">⚠ ${esc(w)}</p>`).join('')}<div class="db-results">${r.queries.map((q) => comparedHtml(q, words)).join('')}</div></div>`;

function snapshotQueryHtml(p, x, i) {
  const id = (k) => `dbs-${i}-${k}`;
  return `<div class="db-rule"><div class="spec-row wrap"><select id="${id('queryId')}" aria-label="Query">${pick(p.queries, x.queryId, 'Choose a query…')}</select>
      <input type="text" id="${id('keys')}" aria-label="Key columns" value="${esc(x.keys)}" placeholder="key columns, e.g. id" class="db-column" spellcheck="false"/>
      <input type="text" id="${id('ignore')}" aria-label="Ignored columns" value="${esc(x.ignore)}" placeholder="ignore, e.g. updated_at" class="db-column" spellcheck="false"/>
      <label class="hint" for="${id('otherId')}">against</label><select id="${id('otherId')}">${x.otherId && !p.queries.some((q) => q.id === x.otherId) ? `<option value="${esc(x.otherId)}" selected>(deleted query)</option>` : ''}${pick(p.queries.filter((q) => q.id !== x.queryId || q.id === x.otherId), x.otherId, 'itself')}</select>
      <button class="btn-ghost small" data-action="db-snap-query-delete" data-index="${i}" title="Remove query" aria-label="Remove query">✕</button></div></div>`;
}

function snapshotHtml(p, s) {
  const st = S.database, r = st.result?.for === s.id ? st.result : null;
  const taken = st.taken?.for === s.id ? st.taken.list : null;
  const ready = s.databaseId && s.queries.length && s.queries.every((x) => x.queryId && x.keys.trim());
  const paired = hasPairs(s), pairs = paired && st.pairs;
  const choices = (value) => pick((taken || []).map((x) => ({ id: x.id, name: snapshotTitle(x) })), value, 'Choose…');
  const compared = r?.queries ? comparedSetHtml(r) : '';
  return `<div class="spec-row wrap">${st.runId ? busy('Reading…') : `<button class="btn-primary small" data-action="db-snap-take" ${ready ? '' : 'disabled'}>Take snapshot</button>
      <input type="text" id="db-label" aria-label="Label" value="${esc(st.label)}" placeholder="label, e.g. before the job" class="db-column" maxlength="100"/>`}</div>
    ${r && !r.ok ? errorLine(r.error) : ''}
    ${!taken ? '<p><button class="btn-ghost small" data-action="db-snap-list">Show saved snapshots</button></p>' : !taken.length ? '<p class="hint">None taken yet. Take one before the job and one after it, then compare them.</p>' : `
      <div class="db-taken">${taken.slice().reverse().map((x) => `<div class="db-result"><span class="grow">${esc(x.label || 'Snapshot')} <span class="hint">${esc(when(x.at))} · ${esc(x.connection)} · ${esc(x.counts.map((c) => `${c.name}: ${c.rows}`).join(', '))}</span></span>
        ${pinButton('snapshots', x.id)}<button class="btn-ghost small" data-action="db-snap-delete" data-id="${esc(x.id)}" title="Delete snapshot" aria-label="Delete snapshot">✕</button></div>`).join('')}</div>${limitsHint('snapshots')}`}
    ${taken?.length > (paired ? 0 : 1) ? `<div class="spec-row wrap">${paired ? `<label class="hint" for="db-pairs">Compare</label><select id="db-pairs">${options([['1', 'the first query against the second'], ['', 'each query with itself']], pairs ? '1' : '')}</select><label class="hint" for="db-before">${pairs ? 'first query from' : 'from'}</label>` : '<label class="hint" for="db-before">Compare</label>'}<select id="db-before">${choices(st.before)}</select><label class="hint" for="db-after">${pairs ? 'second query from' : paired ? 'to' : 'with'}</label><select id="db-after">${choices(st.after)}</select>
      <button class="btn-primary small" data-action="db-snap-compare" ${st.before && st.after && (pairs || st.before !== st.after) ? '' : 'disabled'}>Compare</button></div>` : ''}
    ${compared}
    <details class="task-editor" ${r || taken?.length ? '' : 'open'}><summary class="section-title" style="cursor:pointer">What it reads (${s.queries.length})</summary>
      ${text('name', 'Name', s.name)}
      ${row('Connection', 'db-databaseId', `<select id="db-databaseId">${pick(p.databases, s.databaseId, 'Choose…')}</select>`)}
      ${s.queries.map((x, i) => snapshotQueryHtml(p, x, i)).join('')}
      <div class="spec-row"><button class="btn-ghost small" data-action="db-snap-query-add">+ Query</button><span class="grow"></span><button class="btn-ghost small" data-action="db-delete">Delete set</button></div>
      <p class="hint">Key columns together identify a row; separate several with commas. All queries see the same moment. To check a new version that writes to another table, choose its query under <b>against</b>: rows are matched by the same key and column names, so rename columns with <code>AS</code> where they differ. Other people's changes on a shared database show up too. The rows are kept on this computer, and are left out of exports and backups.</p></details>`;
}

// The page's list, or the sidebar's Database view (activity.js).
export function databaseListHtml() {
  const p = currentPlace();
  const sel = selectedDb(p);
  const list = ([kind, key, title]) => `<div class="section-title">${title}</div>
    ${p[key].map((x) => `<div class="sidebar-item${sel?.item === x ? ' active' : ''}" data-action="db-select" data-kind="${kind}" data-id="${esc(x.id)}"><span class="item-name">${esc(x.name)}</span></div>`).join('')}
    <button class="btn-ghost small db-new" data-action="db-new" data-kind="${kind}">+ ${{ database: 'Connection', changelog: 'Changelog', query: 'Query', snapshot: 'Snapshot set', preflight: 'Check' }[kind]}</button>${kind === 'query' ? '<button class="btn-ghost small db-new" data-action="db-open-sql" title="Run a .sql file and see its rows">Open .sql file…</button>' : ''}`;
  return LISTS.map((x) => list(x) + (x[0] === 'query' ? codeSectionHtml(p) : '')).join('');
}

export function databasePageHtml() {
  const p = currentPlace();
  const sel = selectedDb(p);
  const body = !sel ? '<p class="hint">Add a Postgres connection, then see which Liquibase changes have run, save read-only queries, compare their rows before and after a job, and build checks that must pass before a task starts.</p>'
    : sel.kind === 'code' ? codeQueryHtml(p, sel.item, { busy, identityLine, errorLine, planHtml, queryRowsHtml, pick, row, options })
    : sel.kind === 'database' ? connectionHtml(sel.item) : sel.kind === 'query' ? queryHtml(p, sel.item) : sel.kind === 'snapshot' ? snapshotHtml(p, sel.item) : sel.kind === 'changelog' ? changelogHtml(p, sel.item, { text, row, pick, identityLine, errorLine, busy }) : preflightHtml(p, sel.item);
  // Opened from the code, beside it: there is little room for the list.
  if (S.database.alone && sel?.kind === 'code') return `<div class="page-head"><button class="link-btn" data-action="cq-all">‹ Database: ${esc(p.name)}</button></div><div class="db-main cq-alone">${body}</div>`;
  return `<div class="page-head"><h3>Database: ${esc(p.name)}</h3></div>
    <div class="tasks-layout">${viewOpen('database') ? '' : `<div class="tasks-list">${databaseListHtml()}</div>`}<div class="tasks-main db-main">${body}</div></div>`;
}
