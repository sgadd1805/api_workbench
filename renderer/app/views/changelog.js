// A Liquibase changelog on the Database page (views/database.js, actions/changelog.js): which of its changesets have run on a
// connection's database and which haven't. main/liquibase.js reads the files and the database.
import { esc } from '../../shared/html.js';
import { S } from '../store.js';
import { icon } from '../../shared/icons.js';

export const STATUSES = [['pending', 'Not run', 'warn-text'], ['ran', 'Ran', 'assert-pass'], ['again', 'Runs again', 'warn-text'], ['skipped', 'Skipped', 'hint'], ['missing', 'Not in files', 'warn-text']];
const META = new Map(STATUSES.map(([id, label, cls]) => [id, { label, cls }]));
const SHOWN = 500; // rows drawn at once

// Liquibase stores the time without its zone, so it's shown as it's written.
function when(at) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(at || '');
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : at || '';
}
const ran = (c) => `${{ MARK_RAN: 'Marked as run', RERAN: 'Last ran' }[c.type] || 'Ran'} ${when(c.at)}`.trim();
function details(c) {
  if (c.status === 'pending') return c.elsewhere ? `${c.does}. Ran under another path` : c.does;
  if (c.status === 'again') return 'Set to run on every update';
  return c.status === 'skipped' ? c.why : ran(c);
}

export function shownChanges(r) {
  const { status, find } = S.database, words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return r.changes.map((c, i) => ({ c, i })).filter(({ c }) => (!status || c.status === status) && words.every((w) => `${c.id}\n${c.author}\n${c.file}\n${c.does || ''}`.toLowerCase().includes(w)));
}

export function changesHtml(r) {
  const list = shownChanges(r), open = S.database.change;
  if (!list.length) return `<p class="hint">${r.changes.length ? 'No change fits this filter.' : 'The changelog has no changes, and the database has none on record.'}</p>`;
  return `<div class="db-table lb-table"><table><thead><tr><th>Status</th><th>Change</th><th>Author</th><th>File</th><th>Details</th></tr></thead><tbody>
    ${list.slice(0, SHOWN).map(({ c, i }) => `<tr class="lb-row${i === open ? ' active' : ''}" data-action="lb-open" data-index="${i}"><td class="${META.get(c.status).cls}"><b>${META.get(c.status).label}</b></td><td>${esc(c.id)}</td><td>${esc(c.author)}</td><td>${esc(c.file)}</td><td class="hint">${esc(details(c))}</td></tr>`).join('')}</tbody></table></div>
    ${list.length > SHOWN ? `<p class="hint">The first ${SHOWN} of ${list.length.toLocaleString()}. Filter to see the others.</p>` : ''}`;
}

export function openHtml(r, connection) {
  const st = S.database, c = r.changes[st.change]; if (!c) return '';
  const says = { pending: `Not run on ${connection}`, again: `${ran(c)}, and runs again on every update`, ran: ran(c), skipped: `Not run on ${connection}. ${c.why}`, missing: ran(c) }[c.status];
  const notes = [c.elsewhere && `${connection} has a change with this id and author, but under ${c.elsewhere}. To Liquibase that's another change, so it would run this one too.`,
    c.onChange && c.at && 'Set to run again when it\'s edited. Whether it was edited since isn\'t checked here.',
    c.status === 'missing' && 'The database has it on record, but the changelog doesn\'t have it: it was removed or renamed, or belongs to another changelog or branch.',
    c.tag && `Tag: ${c.tag}`].filter(Boolean);
  return `<div class="db-rule lb-open"><div class="spec-row"><b>${esc(c.id)}</b><span class="${META.get(c.status).cls}">${esc(says)}</span><span class="grow"></span>
      ${c.disk ? '<button class="btn-ghost small" data-action="lb-file">Open file</button>' : ''}<button class="btn-ghost small" data-action="lb-close" title="Close" aria-label="Close">✕</button></div>
    ${notes.map((n) => `<p class="hint">${esc(n)}</p>`).join('')}
    ${c.index >= 0 ? `<pre class="mono lb-source">${st.source === null ? '' : esc(st.source)}</pre>` : ''}</div>`;
}

function resultHtml(r, connection) {
  const st = S.database, total = r.changes.length;
  const chip = (id, label, n) => (n || !id || id === 'pending' || st.status === id ? `<button class="btn-ghost small lb-chip" data-action="lb-status" data-status="${id}" aria-pressed="${st.status === id}">${label} <b>${n.toLocaleString()}</b></button>` : '');
  const notes = [r.lock && `Liquibase's lock on this database is held${r.lock.by ? ` by ${r.lock.by}` : ''}${r.lock.at ? ` since ${when(r.lock.at)}` : ''}: an update is running, or one stopped halfway.`,
    !r.table && `There is no Liquibase table in the schema ${r.identity.schema}, so every change shows as not run. ${r.others.length ? `There is one in ${r.others.join(', ')}: if that's the one, put its schema before the table's name in the settings.` : 'Liquibase hasn\'t run here yet, or its table has another name or schema.'}`,
    ...r.warnings].filter(Boolean);
  return `${notes.map((n) => `<p class="warn-text">⚠ ${esc(n)}</p>`).join('')}
    <div class="spec-row wrap lb-filter">${STATUSES.map(([id, label]) => chip(id, label, r.counts[id])).join('')}${chip('', 'All', total)}<span class="grow"></span>
      <input type="text" id="db-find" value="${esc(st.find)}" placeholder="Filter by id, author or file" aria-label="Filter by id, author or file" spellcheck="false" autocomplete="off"/></div>
    <div id="lb-changes">${changesHtml(r)}</div><div id="lb-change">${openHtml(r, connection)}</div>`;
}

// parts: what views/database.js draws its forms with
export function changelogHtml(p, c, { text, row, pick, identityLine, errorLine, busy }) {
  const st = S.database, r = st.result?.for === c.id ? st.result : null, on = p.databases.find((d) => d.id === c.databaseId);
  const ready = c.file.trim() && on, form = st.editing || !r?.ok;
  return `<div class="spec-row lb-head"><h3>${esc(c.name)}</h3><span class="grow"></span>
      ${r?.ok ? `<button class="btn-ghost small" data-action="lb-edit" aria-pressed="${st.editing}">Edit</button>` : ''}
      ${st.runId ? busy('Checking…') : `<button class="btn-primary small" data-action="lb-check" ${ready ? '' : 'disabled'}>${r ? 'Check again' : `${icon('play')} Check`}</button>`}</div>
    ${r?.ok ? `<p class="hint">${esc(c.file)} compared with <b>${esc(on?.name || '')}</b>, checked ${esc(new Date(r.at).toLocaleTimeString([], { timeStyle: 'short' }))}. This only reads: it never runs a change.</p>${identityLine(r.identity)}` : ''}
    ${form ? `<div class="lb-form">${text('name', 'Name', c.name)}
      ${row('Connection', 'db-databaseId', `<select id="db-databaseId">${pick(p.databases, c.databaseId, p.databases.length ? 'Choose…' : 'Add a connection first')}</select>`)}
      <div class="spec-row"><label class="hint net-label" for="db-file">Changelog</label><input type="text" id="db-file" value="${esc(c.file)}" placeholder="${p.codeFolder ? 'the main file, e.g. src/main/resources/db/changelog/db.changelog-master.yaml' : 'full path of the main file, e.g. db.changelog-master.yaml'}" spellcheck="false" autocomplete="off" class="grow"/>
        <button class="btn-ghost small" data-action="lb-browse">Browse…</button></div>
      ${text('contexts', 'Contexts', c.contexts, 'as given to Liquibase, e.g. prod (empty = none given, so all run)')}
      ${text('labels', 'Label filter', c.labels, 'as given to Liquibase (empty = none)')}
      ${text('table', 'Table', c.table, 'databasechangelog, or schema.table')}
      <div class="spec-row"><span class="net-label"></span><button class="btn-ghost small" data-action="db-delete">Delete</button></div>
      <p class="hint">XML, YAML, JSON, formatted SQL and Groovy changelogs are read with everything they include, and compared with the table where Liquibase records what ran. Nothing is run or changed, so changes that Groovy code makes in a loop or condition aren\'t listed: a note says where. A change that was edited after it ran shows as run.</p></div>` : ''}
    ${r ? `<div class="lb-result">${r.ok ? resultHtml(r, on?.name || r.identity.database) : errorLine(r.error)}</div>` : ''}`;
}
