// Markdown history (S.page === 'mdhistory'; actions/mdhistory.js): every Markdown file that was opened, by day or by file.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { baseName, dirName } from '../files.js';
import { mdHistory, matching, filesOf, daysOf, ROWS } from '../mdhistory.js';
import { btn, plural } from './gitpage.js';

const TIMES = 4;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const full = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function rowHtml(f, when) {
  const gone = mdHistory.gone.has(f.path), all = f.times.slice(0, 40).map(full).join('\n') + (f.times.length > 40 ? '\n…' : '');
  return `<div class="mh-row"><button class="mh-open" data-action="mdhistory-pick" data-path="${esc(f.path)}" title="${esc(f.path)}">${icon('file')}<span class="mh-name">${esc(baseName(f.path))}</span><span class="hint mh-dir">${esc(dirName(f.path))}</span>${gone ? '<span class="warn-text">no longer on disk</span>' : ''}<span class="hint mh-when" title="${esc(all)}">${esc(when(f.times))}</span></button>
    <button class="row-btn" data-action="mdhistory-forget" data-path="${esc(f.path)}" title="Remove this file from the history" aria-label="${esc(`Remove ${baseName(f.path)} from the history`)}">${icon('close', { size: 11 })}</button></div>`;
}
const inDay = (times) => times.slice(0, TIMES).map(clock).join(', ') + (times.length > TIMES ? ` and ${times.length - TIMES} more` : '');
const inAll = (times) => (!times.length ? 'date not known' : `${full(times[0])}${times.length > 1 ? `, opened ${times.length} times` : ''}`);

function listHtml(entries) {
  const { by, rows } = mdHistory; let left = rows, more = 0;
  const some = (files) => { const shown = files.slice(0, left); left -= shown.length; more += files.length - shown.length; return shown; };
  const html = by === 'file' ? some(filesOf(entries)).map((f) => rowHtml(f, inAll)).join('')
    : daysOf(entries).map((d) => { const shown = some(d.files); return shown.length ? `<h4 class="section-title mh-day">${esc(d.label || 'Earlier')}</h4>${d.label ? '' : '<p class="hint">Opened before this page kept dates.</p>'}${shown.map((f) => rowHtml(f, d.label ? inDay : () => '')).join('')}` : ''; }).join('');
  return html + (more ? `<p>${btn('mdhistory-more', `Show ${Math.min(ROWS, more)} more`)} <span class="hint">${more} not shown</span></p>` : '');
}

export function mdHistoryPageHtml() {
  const { entries, error, filter, by } = mdHistory, some = entries?.length, found = some ? matching(entries, filter) : [];
  const mode = (id, label) => `<button class="${by === id ? 'on' : ''}" data-action="mdhistory-by" data-by="${id}" aria-pressed="${by === id}">${label}</button>`;
  return `<div class="page-head gp-head-bar"><h3>Markdown history</h3>${some ? `<span class="hint">${plural(filesOf(found).length, 'file')}</span>` : ''}<span class="grow"></span>
      ${some ? `<input type="text" id="mh-filter" value="${esc(filter)}" placeholder="Filter by name or folder…" aria-label="Filter files" spellcheck="false"/><span class="md-modes" role="group" aria-label="List">${mode('day', 'By day')}${mode('file', 'By file')}</span>${btn('mdhistory-clear', 'Clear…', 'Empty this list. The files stay as they are.')}` : ''}</div>
    ${error ? `<p class="error-text">${esc(error)}</p>` : !entries ? '<p class="hint">Reading…</p>' : !some ? '<p class="hint">Every Markdown file you open is listed here, from any folder, with when you opened it. Nothing yet.</p>' : listHtml(found) || '<p class="hint">No file matches.</p>'}`;
}
