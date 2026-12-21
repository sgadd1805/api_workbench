// Database page (S.page === 'database'; actions/database.js): connections, saved read-only queries, and the preflight
// checks that guard tasks. main/db.js runs the queries, main/preflight.js judges the checks.
import { esc } from '../../shared/html.js';
import { S, currentProject } from '../store.js';
import { TLS_MODES, OPS, needsValue } from '../database.js';
import { icon } from '../../shared/icons.js';

const LISTS = [['database', 'databases', 'Connections'], ['query', 'queries', 'Queries'], ['preflight', 'preflights', 'Preflight checks']];
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
const pick = (list, value, none) => options([['', none], ...list.map((x) => [x.id, x.name])], value);
const row = (label, id, control) => `<div class="spec-row"><label class="hint net-label" for="${id}">${label}</label>${control}</div>`;
const text = (key, label, value, ph = '', type = 'text') => row(label, `db-${key}`, `<input type="${type}" id="db-${key}" value="${esc(value || '')}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off" class="grow"/>`);

// The selected item, or the first there is. → { kind, item } | null
export function selectedDb(p = currentProject()) {
  if (!p) return null;
  const list = p[LISTS.find(([k]) => k === S.database.kind)[1]];
  const item = list.find((x) => x.id === S.database.id);
  if (item) return { kind: S.database.kind, item };
  for (const [kind, key] of LISTS) if (p[key].length) return { kind, item: p[key][0] };
  return null;
}

export function rowsTable({ columns = [], rows = [] }) {
  return `<div class="db-table"><table><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r) => `<tr>${r.map((v) => (v === null ? '<td class="hint">NULL</td>' : v === '' ? '<td class="hint">(empty)</td>' : `<td title="${esc(v.slice(0, 1000))}">${esc(v.length > 200 ? v.slice(0, 200) + '…' : v)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// Where a result came from, as the server itself said.
const identityLine = (i) => `<p class="db-identity"><b>${esc(i.database)}</b> · ${esc(i.schema)} · user ${esc(i.user)}${i.server ? ` · ${esc(i.server)}` : ''} · Postgres ${esc(i.version)}</p>
  ${i.canWrite ? '<p class="hint">Queries run read-only, but this login could change data elsewhere. A read-only login is safer.</p>' : ''}
  ${!i.encrypted && !i.local ? '<p class="warn-text">⚠ This connection isn\'t encrypted.</p>' : ''}`;
const errorLine = (error) => `<p class="assert-fail">${esc(error)}</p>`;
const busy = (label) => `<button class="btn-ghost small" data-action="db-cancel">${icon('stop')} Cancel</button><span class="hint">${label}</span>`;

function connectionHtml(d) {
  const st = S.database, r = st.result;
  return `${text('name', 'Name', d.name, 'e.g. test database')}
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
}

function queryHtml(p, q) {
  const st = S.database, r = st.result;
  const count = (n) => `${n} row${n === 1 ? '' : 's'}`;
  return `${text('name', 'Name', q.name)}
    ${row('Connection', 'db-databaseId', `<select id="db-databaseId">${pick(p.databases, q.databaseId, 'Choose…')}</select>`)}
    <textarea id="db-sql" class="mono db-sql" rows="10" spellcheck="false" placeholder="SELECT count(*) FROM job WHERE status = {{status}}">${esc(q.sql)}</textarea>
    <p class="hint">One query (SELECT, WITH, VALUES or TABLE), in a read-only transaction that is always rolled back. <code>{{variables}}</code> come from the active environment and are sent as values: don't put quotes around them.</p>
    <div class="spec-row">${st.runId ? busy('Running…') : `<button class="btn-primary small" data-action="db-run" ${q.sql.trim() && q.databaseId ? '' : 'disabled'}>${icon('play')} Run</button>
      <label class="hint" for="db-limit">Show up to</label><select id="db-limit" class="db-short">${options([['50', '50'], ['200', '200'], ['1000', '1,000'], ['5000', '5,000']], String(st.limit))}</select><span class="hint">rows</span>`}
      <span class="grow"></span><button class="btn-ghost small" data-action="db-delete">Delete</button></div>
    ${r?.for === q.id ? (r.ok ? `${identityLine(r.identity)}<p class="${r.truncated ? 'warn-text' : 'hint'}">${r.truncated ? `⚠ Only the first ${count(r.rows.length)}: there are more` : count(r.rows.length)} · ${r.ms} ms</p>${rowsTable(r)}` : errorLine(r.error)) : ''}`;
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

export function databasePageHtml() {
  const p = currentProject();
  if (!p) return '<p class="hint">Select a project first.</p>';
  const sel = selectedDb(p);
  const list = ([kind, key, title]) => `<div class="section-title">${title}</div>
    ${p[key].map((x) => `<div class="sidebar-item${sel?.item === x ? ' active' : ''}" data-action="db-select" data-kind="${kind}" data-id="${esc(x.id)}"><span class="item-name">${esc(x.name)}</span></div>`).join('')}
    <button class="btn-ghost small db-new" data-action="db-new" data-kind="${kind}">+ ${{ database: 'Connection', query: 'Query', preflight: 'Check' }[kind]}</button>`;
  const body = !sel ? '<p class="hint">Add a Postgres connection, then save read-only queries and build checks that must pass before a task starts.</p>'
    : sel.kind === 'database' ? connectionHtml(sel.item) : sel.kind === 'query' ? queryHtml(p, sel.item) : preflightHtml(p, sel.item);
  return `<div class="page-head"><button class="btn-ghost small" data-action="close-page">${icon('back')} Back</button><h3>Database: ${esc(p.name)}</h3></div>
    <div class="tasks-layout"><div class="tasks-list">${LISTS.map(list).join('')}</div><div class="tasks-main db-main">${body}</div></div>`;
}
