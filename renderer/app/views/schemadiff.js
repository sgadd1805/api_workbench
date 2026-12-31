// A schema comparison on the Database page (views/database.js, actions/schemadiff.js): which tables, columns, indexes and constraints differ
// between two connections, and which Liquibase change explains it. main/schemadiff.js reads and compares.
import { esc } from '../../shared/html.js';
import { S } from '../store.js';
import { icon } from '../../shared/icons.js';

const SHOWN = 500; // differences drawn at once
const LONG = 160;  // a longer text is shown in full below the list
const time = (at) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(at || ''); // Liquibase stores it without its zone
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : at || '';
};
const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// The filters: which reasons each one takes in
const GROUPS = [['none', 'Not explained', ['none']], ['maybe', 'Maybe explained', ['maybe']], ['explained', 'Explained by Liquibase', ['sure', 'edited']], ['name', 'Only the name differs', ['name']]];
const inGroup = (d, id) => !id || GROUPS.find(([g]) => g === id)?.[2].includes(d.why.how);

const KIND = (d) => (d.kind === 'whole' ? d.tableKind : d.kind);
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const titleOf = (d) => (d.kind === 'whole' ? capital(d.tableKind) : d.renamed ? capital(d.kind) : `${capital(d.kind)} ${d.name}`);
const named = (c) => `${c.id} by ${c.author}`;

// What became of a change in one database, after its name: "ran on test on …", "not run on preprod"
function sideText(name, s) {
  if (s.status === 'ran') return `ran on ${name}${s.at ? ` on ${time(s.at)}` : ''}`;
  if (s.status === 'marked') return `was only marked as run on ${name}`;
  return s.status === 'skipped' ? `is skipped on ${name} (${s.why.replace(/^./, (x) => x.toLowerCase())})` : `hasn't run on ${name}`;
}
const storyOf = (r, c) => {
  const a = [r.first.name, c.first], b = [r.second.name, c.second], [x, y] = c.first.status === 'ran' ? [a, b] : [b, a];
  return c.edited ? `ran on both, but its text wasn't the same each time` : `${sideText(...x)}, ${sideText(...y)}`;
};

function whyOf(r, d) {
  const { how, changes, more, touched } = d.why, first = r.changes[changes[0]], others = changes.length - 1 + more;
  const story = first ? `Change ${named(first)} ${storyOf(r, first)}${others ? `, and ${count(others, 'more change')}` : ''}` : '';
  if (how === 'name') return ['hint', 'Only the name differs', d.first];
  if (how === 'sure') return ['assert-pass', 'Liquibase explains it', story];
  if (how === 'edited') return ['warn-text', 'Edited after it ran', story];
  if (how === 'maybe') return ['warn-text', 'Maybe explained', `${story}. It changes ${d.table}, but it isn't clear that it did this`];
  if (!r.explained) return null;
  return ['warn-text', 'No change explains it', touched ? `${touched === 1 ? 'The change that names it' : `The ${touched} changes that name it`} ran on both` : d.first === null || d.second === null ? `Maybe made by hand on ${d.first === null ? r.second.name : r.first.name}, or taken away on the other` : 'Maybe changed by hand on one of them'];
}

export function shownDifferences(r) {
  const { status, find } = S.database, words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return r.differences.map((d, i) => ({ d, i })).filter(({ d }) => inGroup(d, status) && words.every((w) => `${d.table}\n${KIND(d)}\n${d.name}\n${d.renamed?.second || ''}\n${d.first || ''}\n${d.second || ''}`.toLowerCase().includes(w)));
}

const short = (text) => { const lines = text.split('\n').length; return text.length <= LONG ? esc(text) : lines > 3 ? `<span class="hint">${count(lines, 'line')} of SQL, click to compare</span>` : `${esc(text.slice(0, LONG))}…`; };
const cell = (d, side) => (d.renamed ? esc(d.renamed[side]) : d[side] === null ? '<span class="hint">none</span>' : short(d[side]));

export function differencesHtml(r) {
  const list = shownDifferences(r), open = S.database.change;
  if (!list.length) return r.differences.length ? '<p class="hint">No difference fits this filter.</p>' : '';
  let before = null; const inTable = new Map(), keyOf = (d) => `${d.tableKind}\n${d.table}`;
  for (const { d } of list) inTable.set(keyOf(d), (inTable.get(keyOf(d)) || 0) + 1);
  const about = (d) => (d.kind === 'whole' && (d.first === null || d.second === null) ? `${d.tableKind}, only in ${d.first === null ? r.second.name : r.first.name}` : count(inTable.get(keyOf(d)), 'difference'));
  const rows = list.slice(0, SHOWN).map(({ d, i }) => {
    const head = keyOf(d) === before ? '' : `<tr class="sd-table"><td colspan="${r.explained ? 4 : 3}">${esc(d.table)} <span class="hint">${esc(about(d))}</span></td></tr>`, why = whyOf(r, d);
    before = keyOf(d);
    return `${head}<tr class="lb-row${i === open ? ' active' : ''}" data-action="sd-open" data-index="${i}"><td>${esc(titleOf(d))}</td><td>${cell(d, 'first')}</td><td>${cell(d, 'second')}</td>${r.explained ? `<td class="sd-why"><b class="${why[0]}">${why[1]}</b><span class="hint">${esc(why[2])}</span></td>` : ''}</tr>`;
  }).join('');
  return `<div class="db-table lb-table sd-list"><table><thead><tr><th>What</th><th>${esc(r.first.name)}</th><th>${esc(r.second.name)}</th>${r.explained ? '<th>Why</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
    ${list.length > SHOWN ? `<p class="hint">The first ${SHOWN} of ${list.length.toLocaleString()}. Filter to see the others.</p>` : ''}`;
}

// The difference that was clicked: both sides in full, and the changes that explain it.
export function openDifferenceHtml(r) {
  const st = S.database, d = r.differences[st.change]; if (!d) return '';
  const side = (x, text, name) => `<div class="sd-side"><div class="hint">${esc(x)}${name ? `: ${esc(name)}` : ''}</div><pre class="mono lb-source">${text === null ? 'none' : esc(text)}</pre></div>`;
  const why = whyOf(r, d), changes = d.why.changes.map((i) => r.changes[i]);
  return `<div class="db-rule lb-open"><div class="spec-row"><b>${esc(d.kind === 'whole' ? `${capital(d.tableKind)} ${d.table}` : `${titleOf(d)} of ${d.table}`)}</b>${why ? `<span class="${why[0]}">${why[1]}</span>` : ''}<span class="grow"></span>
      <button class="btn-ghost small" data-action="lb-close" title="Close" aria-label="Close">✕</button></div>
    <div class="sd-sides">${side(r.first.name, d.first, d.renamed?.first)}${side(r.second.name, d.second, d.renamed?.second)}</div>
    ${why && !changes.length && d.why.how !== 'name' ? `<p class="hint">${esc(why[2])}.</p>` : ''}
    ${changes.map((c) => `<div class="spec-row sd-change"><b>Change ${esc(named(c))}</b><span class="hint">${esc(c.file)}</span><span class="grow"></span><button class="btn-ghost small" data-action="sd-file" data-index="${c.index}">Open file</button></div>
      <p class="hint">It ${esc(storyOf(r, c))}.${c.edited ? ' Liquibase recorded another checksum in each database.' : ''}</p><pre class="mono lb-source">${esc(st.source?.[c.index] ?? '')}</pre>`).join('')}
    ${d.why.more ? `<p class="hint">And ${count(d.why.more, 'more change')}.</p>` : ''}</div>`;
}

const identity = (x) => { const i = x.identity; return `<b>${esc(x.name)}</b> · ${esc(i.database)} · ${esc(i.schema)} · user ${esc(i.user)} · Postgres ${esc(String(i.version).split(' ')[0])}${!i.encrypted && !i.local ? ' <span class="warn-text">⚠ not encrypted</span>' : ''}`; };

function resultHtml(r) {
  const st = S.database, n = r.differences.length, how = (id) => r.differences.filter((d) => inGroup(d, id)).length;
  const chip = (id, label, k) => (k || !id || st.status === id ? `<button class="btn-ghost small lb-chip" data-action="lb-status" data-status="${id}" aria-pressed="${st.status === id}">${label} <b>${k.toLocaleString()}</b></button>` : '');
  const ids = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;
  const notes = [...[r.first, r.second].flatMap((x) => [r.explained && !x.table && `There is no Liquibase table in the schema ${x.identity.schema} of ${x.name}, so no change counts as run there.${x.others.length ? ` There is one in ${x.others.join(', ')}: put its schema before the table's name in the changelog's settings.` : ''}`,
    x.lock && `Liquibase's lock on ${x.name} is held: an update is running, or one stopped halfway.`]),
  ...(r.unknown ? [[r.first, r.unknown.first], [r.second, r.unknown.second]].map(([x, list]) => list.length && `${count(list.length, 'change')} ran only on ${x.name} and ${list.length === 1 ? 'isn\'t' : 'aren\'t'} in your changelog files, so what ${list.length === 1 ? 'it' : 'they'} did isn't known here: ${ids(list)}`) : []),
  ...r.warnings].filter(Boolean);
  const alike = r.total ? `${count(r.same, 'table, view or type', 'tables, views and types')} ${r.same === 1 ? 'is' : 'are'} the same.` : '';
  return `${notes.map((x) => `<p class="warn-text">⚠ ${esc(x)}</p>`).join('')}
    ${!r.total ? '<p class="warn-text">⚠ Neither schema has a table to compare. Check the schema of each connection.</p>' : n ? '' : '<p class="assert-pass">✓ No differences</p>'}
    ${n ? `<div class="spec-row wrap lb-filter">${r.explained ? GROUPS.map(([id, label]) => chip(id, label, how(id))).join('') : how('name') ? chip('name', 'Only the name differs', how('name')) : ''}${chip('', 'All differences', n)}<span class="grow"></span>
      <input type="text" id="db-find" value="${esc(st.find)}" placeholder="Filter by table, column or index" aria-label="Filter by table, column or index" spellcheck="false" autocomplete="off"/></div>` : ''}
    <div id="sd-differences">${differencesHtml(r)}</div><p class="hint">${alike}</p><div id="sd-open">${openDifferenceHtml(r)}</div>`;
}

// parts: what views/database.js draws its forms with
export function schemaDiffHtml(p, c, { text, row, pick, errorLine, busy }) {
  const st = S.database, r = st.result?.for === c.id ? st.result : null, has = (id) => p.databases.some((d) => d.id === id);
  const ready = has(c.databaseId) && has(c.otherId) && c.databaseId !== c.otherId, form = st.editing || !r?.ok;
  const choose = (key, value) => row({ databaseId: 'First', otherId: 'Second' }[key], `db-${key}`, `<select id="db-${key}">${pick(p.databases, value, p.databases.length > 1 ? 'Choose…' : 'Add two connections first')}</select>`);
  return `<div class="spec-row lb-head"><h3>${esc(c.name)}</h3><span class="grow"></span>
      ${r?.ok ? `<button class="btn-ghost small" data-action="lb-edit" aria-pressed="${st.editing}">Edit</button>` : ''}
      ${st.runId ? busy('Reading both databases…') : `<button class="btn-primary small" data-action="sd-compare" ${ready ? '' : 'disabled'}>${r ? 'Compare again' : `${icon('play')} Compare`}</button>`}</div>
    ${r?.ok ? `<p class="hint">Only the structure is read, never rows, and nothing is changed. Compared at ${esc(new Date(r.at).toLocaleTimeString([], { timeStyle: 'short' }))}.</p><p class="db-identity">${identity(r.first)}<br>${identity(r.second)}</p>` : ''}
    ${form ? `<div class="lb-form">${text('name', 'Name', c.name)}${choose('databaseId', c.databaseId)}${choose('otherId', c.otherId)}
      ${has(c.databaseId) && c.databaseId === c.otherId ? '<p class="warn-text">Choose two different connections.</p>' : ''}
      ${row('Explain with', 'db-changelogId', `<select id="db-changelogId">${pick(p.changelogs, c.changelogId, p.changelogs.length ? 'no changelog: only show what differs' : 'add a Liquibase changelog to see why they differ')}</select>`)}
      ${text('ignore', 'Leave out', c.ignore, 'tables, separated by commas, e.g. tmp_*, *_backup')}
      <div class="spec-row"><span class="net-label"></span><button class="btn-ghost small" data-action="db-delete">Delete</button></div>
      <p class="hint">Compares tables, views, columns, indexes, constraints and enum types. The two schemas can have different names. Liquibase's own tables and partitions are left out. Functions, triggers, permissions, sequences and the order of columns aren't compared.</p></div>` : ''}
    ${r ? `<div class="lb-result">${r.ok ? resultHtml(r) : r.error.split('\n').map(errorLine).join('')}</div>` : ''}`;
}
