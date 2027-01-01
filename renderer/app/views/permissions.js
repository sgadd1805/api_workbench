// A permissions check on the Database page (views/database.js, actions/permissions.js): what a role may do with each table, view and sequence,
// side by side for several connections, and the GRANT for what is missing. main/permissions.js reads and compares.
import { esc } from '../../shared/html.js';
import { S } from '../store.js';
import { icon } from '../../shared/icons.js';

const SHOWN = 500; // rows drawn at once
const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const listed = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

// What each permission lets the role do, in the order shown
const WORDS = { SELECT: 'read', INSERT: 'insert', UPDATE: 'update', DELETE: 'delete', TRUNCATE: 'truncate', USAGE: 'use' };
const wordOf = (kind, privilege) => (kind === 'sequence' && privilege === 'UPDATE' ? 'set' : WORDS[privilege]);
const GROUPS = [['missing', 'Missing somewhere'], ['absent', 'Not in every database'], ['same', 'Same everywhere']];
const nameOf = (x) => (x.kind === 'schema' ? 'The schema itself' : x.name);
const numbered = (list) => listed(list.slice(0, 3).map((x) => x.join('.')).concat(list.length > 3 ? [`${list.length - 3} more`] : []));
const about = (x) => (x.kind === 'schema' ? 'needed for everything in it' : x.numbers.length ? `${x.kind}, numbers ${numbered(x.numbers)}` : x.kind);

export function shownPermissions(r) {
  const { status, find } = S.database, words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return r.items.map((x, i) => ({ x, i })).filter(({ x }) => (status === 'all' || x.status === (status || 'missing')) && words.every((w) => `${nameOf(x)}\n${about(x)}`.toLowerCase().includes(w)));
}

function cellHtml(c) {
  if (!c) return '<span class="hint">not there</span>';
  const has = Object.entries(c.has).filter(([, v]) => v).map(([k, v]) => (v === true ? wordOf(c.kind, k) : `<span title="${esc(v.join(', '))}">${wordOf(c.kind, k)} (${count(v.length, 'column')})</span>`)).join(', ');
  const no = c.lacks.map((l) => `<span class="pm-no">✕ ${!l.columns && Array.isArray(c.has[l.privilege]) ? `not every column: ${wordOf(c.kind, l.privilege)}` : `no ${wordOf(c.kind, l.privilege)}`}${l.columns ? ` <span title="${esc(l.columns.join(', '))}">(${l.columns.length > 2 ? count(l.columns.length, 'column') : esc(l.columns.join(', '))})</span>` : ''}</span>`).join('');
  return has + no || '<span class="hint">nothing</span>';
}

export function permissionListHtml(r) {
  const list = shownPermissions(r), open = S.database.change;
  if (!list.length) return S.database.find || (S.database.status && S.database.status !== 'missing') ? '<p class="hint">Nothing fits this filter.</p>' : '';
  return `<div class="db-table lb-table sd-list pm-list"><table><thead><tr><th>What</th>${r.sides.map((s) => `<th>${esc(s.name)}</th>`).join('')}</tr></thead><tbody>
    ${list.slice(0, SHOWN).map(({ x, i }) => `<tr class="lb-row${i === open ? ' active' : ''}" data-action="pm-open" data-index="${i}"><td>${esc(nameOf(x))}<span class="hint">${esc(about(x))}</span></td>${x.cells.map((c) => `<td>${cellHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${list.length > SHOWN ? `<p class="hint">The first ${SHOWN} of ${list.length.toLocaleString()}. Filter to see the others.</p>` : ''}`;
}

// What goes wrong without it
function matters(x) {
  if (x.kind === 'schema') return 'Without it, the role can\'t use anything in the schema, whatever else it may do.';
  const breaks = x.cells.flatMap((c) => c?.lacks.flatMap((l) => l.breaks) || []), one = breaks[0];
  if (one) return `It numbers ${one.join('.')}. Without it, inserting a row into ${one[0]} fails with "permission denied for sequence ${x.name}", unless the insert gives ${one[1]} itself.`;
  return x.numbers.length ? `It numbers ${numbered(x.numbers)}.` : '';
}

// The row that was clicked: why it matters, and the statement for each database where something is missing.
export function openPermissionHtml(r) {
  const x = r.items[S.database.change]; if (!x) return '';
  const missing = x.cells.map((c, side) => ({ c, side, name: r.sides[side].name })).filter(({ c }) => c?.lacks.length), why = matters(x);
  return `<div class="db-rule lb-open"><div class="spec-row"><b>${esc(x.kind === 'schema' ? nameOf(x) : `${capital(x.kind)} ${x.name}`)}</b>${missing.length ? `<span class="assert-fail">Missing on ${esc(listed(missing.map((m) => m.name)))}</span>` : ''}<span class="grow"></span>
      <button class="btn-ghost small" data-action="lb-close" title="Close" aria-label="Close">✕</button></div>
    ${why ? `<p class="hint">${esc(why)}</p>` : ''}${missing.length ? '' : '<p class="hint">Nothing is missing here.</p>'}
    ${missing.map(({ c, side, name }) => `<div class="spec-row wrap pm-fix"><span class="hint">To fix it, its owner ${esc(c.owner)} can run this on ${esc(name)}:</span><span class="grow"></span><button class="btn-ghost small" data-action="pm-copy" data-side="${side}">Copy</button>
      ${r.items.filter((y) => y.cells[side]?.grant).length > 1 ? `<button class="btn-ghost small" data-action="pm-copy" data-side="${side}" data-all="1">Copy all for ${esc(name)}</button>` : ''}</div>
      <pre class="mono lb-source">${esc(c.grant)}</pre>`).join('')}
    ${missing.length ? '<p class="hint">The app never runs it. First make sure that the role should have it there.</p>' : ''}</div>`;
}

const identity = (x) => { const i = x.identity; return `<b>${esc(x.name)}</b> · ${esc(i.database)} · ${esc(i.schema)} · role ${esc(x.role)} · Postgres ${esc(String(i.version).split(' ')[0])}${!i.encrypted && !i.local ? ' <span class="warn-text">⚠ not encrypted</span>' : ''}`; };

function resultHtml(r) {
  const st = S.database, status = st.status || 'missing', n = (id) => r.items.filter((x) => x.status === id).length, short = r.sides.filter((s) => s.lacking);
  const chip = (id, label, k) => (k || id === 'all' || status === id ? `<button class="btn-ghost small lb-chip" data-action="lb-status" data-status="${id}" aria-pressed="${status === id}">${label} <b>${k.toLocaleString()}</b></button>` : '');
  const notes = [...r.failed.map((f) => `${f.name} isn't in the comparison. ${f.error}`),
    ...r.sides.flatMap((s) => [s.superuser && `${s.role} is a superuser on ${s.name}: it may do everything there, so nothing is called missing elsewhere because of it.`,
      s.without.length && `On ${s.name}, ${s.role} belongs to ${listed(s.without)} without inheriting: it has those permissions only after SET ROLE, so they don't count here.`])].filter(Boolean);
  const empty = r.items.length < 2;
  return `${notes.map((x) => `<p class="warn-text">⚠ ${esc(x)}</p>`).join('')}
    ${short.length ? `<p class="assert-fail pm-verdict">✕ Missing: ${esc(listed(short.map((s, i) => `${i ? s.lacking : count(s.lacking, 'permission')} on ${s.name}`)))}</p>` : empty ? '' : '<p class="assert-pass">✓ Nothing is missing</p>'}
    ${empty ? '<p class="warn-text">⚠ There is no table or sequence to check. Look at the schema of each connection.</p>' : ''}
    <div class="spec-row wrap lb-filter">${GROUPS.map(([id, label]) => chip(id, label, n(id))).join('')}${chip('all', 'All', r.items.length)}<span class="grow"></span>
      <input type="text" id="db-find" value="${esc(st.find)}" placeholder="Filter by table or sequence" aria-label="Filter by table or sequence" spellcheck="false" autocomplete="off"/></div>
    <div id="pm-rows">${permissionListHtml(r)}</div><div id="pm-open">${openPermissionHtml(r)}</div>`;
}

const sideHtml = (p, s, i, { row, pick }) => row(i ? '' : 'Environments', `dbp-${i}-databaseId`, `<select id="dbp-${i}-databaseId" class="grow" aria-label="Connection ${i + 1}">${pick(p.databases, s.databaseId, p.databases.length > 1 ? 'Choose…' : 'Add two connections first')}</select>
  <label class="hint" for="dbp-${i}-role">role</label><input type="text" id="dbp-${i}-role" class="grow" value="${esc(s.role)}" placeholder="${esc(p.databases.find((d) => d.id === s.databaseId)?.user || 'the connection\'s login')}" spellcheck="false" autocomplete="off"/>
  <button class="btn-ghost small" data-action="pm-side-delete" data-index="${i}" title="Remove" aria-label="Remove connection ${i + 1}">✕</button>`);

// parts: what views/database.js draws its forms with
export function permissionsHtml(p, c, parts) {
  const { text, row, errorLine, busy } = parts, st = S.database, r = st.result?.for === c.id ? st.result : null;
  const ready = c.sides.filter((s) => p.databases.some((d) => d.id === s.databaseId)).length > 1, form = st.editing || !r?.ok;
  return `<div class="spec-row lb-head"><h3>${esc(c.name)}</h3><span class="grow"></span>
      ${r?.ok ? `<button class="btn-ghost small" data-action="lb-edit" aria-pressed="${st.editing}">Edit</button>` : ''}
      ${st.runId ? busy('Reading the permissions…') : `<button class="btn-primary small" data-action="pm-check" ${ready ? '' : 'disabled'}>${r ? 'Check again' : `${icon('play')} Check`}</button>`}</div>
    ${r?.ok ? `<p class="hint">Only permissions are read, never rows, and nothing is changed. Checked at ${esc(new Date(r.at).toLocaleTimeString([], { timeStyle: 'short' }))}.</p><p class="db-identity">${r.sides.map(identity).join('<br>')}</p>` : ''}
    ${form ? `<div class="lb-form">${text('name', 'Name', c.name)}${c.sides.map((s, i) => sideHtml(p, s, i, parts)).join('')}
      <div class="spec-row"><span class="net-label"></span><button class="btn-ghost small" data-action="pm-side-add">+ Environment</button></div>
      ${text('ignore', 'Leave out', c.ignore, 'tables and sequences, separated by commas, e.g. tmp_*, *_backup')}
      <div class="spec-row"><span class="net-label"></span><button class="btn-ghost small" data-action="db-delete">Delete</button></div>
      <p class="hint">The role is the login your service uses. It can be another one than the connection's own, and its password isn't needed. Leave it empty to check the connection's login. Only permissions are read, never rows, and nothing is changed.</p>
      <p class="hint">Checks the schema, its tables, views and sequences. Partitions, functions and the sequences of identity columns, which need no permission, are left out.</p></div>` : ''}
    ${r ? `<div class="lb-result">${r.ok ? resultHtml(r) : r.error.split('\n').map(errorLine).join('')}</div>` : ''}`;
}
