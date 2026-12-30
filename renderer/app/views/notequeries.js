// Around a SQL block of a note: the connection and Run above it, its rows below. The live and the reading view both show these.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { rowsTable } from './database.js';
import { connections, connectionOf, resultOf } from '../notequeries.js';

const btn = (action, label, more = '') => `<button class="btn-ghost small" data-action="${action}"${more}>${label}</button>`;
const count = (n) => `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'}`;

export function queryBarHtml(path, sql) {
  const on = connectionOf(path), r = resultOf(path, sql), some = connections().length;
  const pick = some ? `<button class="btn-ghost small btn-menu" data-action="nq-connection" title="The connection this note's queries run on">${esc(on ? on.database.name : 'Choose a connection')}</button>` : btn('nq-add', 'Add a connection…');
  return `<div class="nq-bar" data-sql="${esc(sql)}">${icon('database')}${pick}<span class="hint nq-safe" title="Queries run in a read-only transaction that is always rolled back">${icon('lock', { size: 12 })}Read only</span><span class="grow"></span>${
    r?.runId ? `<span class="hint">Running…</span>${btn('nq-cancel', 'Cancel')}` : `<button class="${r ? 'btn-ghost' : 'btn-primary'} small" data-action="nq-run"${on ? '' : ' disabled title="Choose a connection first"'}>${icon('play', { size: 12 })} ${r ? 'Run again' : 'Run'}</button>`}</div>`;
}
// readOnly: the note can't be written to
export function queryResultHtml(path, sql, { readOnly = false } = {}) {
  const r = resultOf(path, sql); if (!r || r.runId) return '';
  if (!r.ok) return `<div class="nq-result" data-sql="${esc(sql)}" role="alert"><p class="error-text">${esc(r.error)}</p></div>`;
  return `<div class="nq-result" data-sql="${esc(sql)}">${r.columns.length ? rowsTable(r) : ''}
    <div class="nq-foot"><span class="hint grow">${r.truncated ? `The first ${count(r.rows.length)}, there are more` : count(r.rows.length)} in ${r.ms} ms from ${esc(r.on)}. Not saved in the note.</span>${btn('nq-copy', 'Copy')}${readOnly ? '' : btn('nq-insert', 'Put in the note as a table')}${btn('nq-open', 'Open on the Database page')}${btn('nq-close', 'Hide', ' title="Hide these rows"')}</div></div>`;
}
