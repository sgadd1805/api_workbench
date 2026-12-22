// The sidebar's To-do list (todos.js).
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S } from '../store.js';
import { shownTodos } from '../todos.js';
import { ticketsShown, titleOf, stateWord } from '../rally.js';
import { dot } from './rally.js';

// With Rally connected, a tag shows how far the ticket is and opens it; otherwise it narrows the list to it.
const ticketHtml = (id, of) => { const x = titleOf(id); return x ? `<button id="todo-tag-${esc(of)}-${esc(id)}" class="todo-tag" data-action="rally-open" data-id="${esc(id)}" title="${esc(`${x.name}\n${stateWord(x.state)}${x.blocked ? ', blocked' : ''}${x.owner ? `, ${x.owner}` : ''}`)}">${dot(x)}${esc(id)}</button>` : tagHtml(id, of); };
const tagHtml = (id, of = 'only') => `<button id="todo-tag-${esc(of)}-${esc(id)}" class="todo-tag${S.todos.ticket === id ? ' on' : ''}" data-action="todo-ticket" data-ticket="${esc(id)}" aria-pressed="${S.todos.ticket === id}" title="${S.todos.ticket === id ? 'Show every to-do' : `Show only the to-dos for ${esc(id)}`}">${esc(id)}</button>`;

const rowHtml = (t) => `<div class="todo${t.done ? ' done' : ''}" data-id="${esc(t.id)}">
    <button class="todo-check" id="todo-check-${esc(t.id)}" role="checkbox" aria-checked="${t.done}" aria-label="Done: ${esc(t.text)}" data-action="todo-toggle" data-id="${esc(t.id)}">${t.done ? icon('check', { size: 12 }) : ''}</button>
    <div class="todo-main"><button class="todo-text" id="todo-text-${esc(t.id)}" data-action="todo-edit" data-id="${esc(t.id)}" title="Edit">${esc(t.text)}</button>${t.tickets.length ? `<div class="todo-tags">${t.tickets.map((x) => ticketHtml(x, t.id)).join('')}</div>` : ''}</div>
    <button class="todo-more" id="todo-more-${esc(t.id)}" data-action="todo-menu" data-id="${esc(t.id)}" title="More">${icon('more')}</button></div>`;

export function todosHtml() {
  const { ticket, filter } = S.todos;
  ticketsShown(DB.todos.flatMap((t) => t.tickets));
  return `<div class="fs-form"><input type="text" id="todo-new" placeholder="${ticket ? `Add a to-do for ${esc(ticket)}` : 'Add a to-do, e.g. Fix totals US1234'}" title="Enter adds it. Ticket IDs such as US1234 or DE1234 become tags." autocomplete="off"/>
      ${DB.todos.length ? `<input type="text" id="todo-filter" placeholder="Filter by words or ticket" spellcheck="false" autocomplete="off" value="${esc(filter)}"/>` : ''}
      ${ticket ? `<div class="hint todo-only">Only ${tagHtml(ticket)}<button class="btn-ghost small" data-action="todo-ticket" data-ticket="${esc(ticket)}">Show all</button></div>` : ''}</div>
    <div id="todo-list" class="todo-list" data-scroll="todos">${todoListHtml()}</div>`;
}

function todoListHtml() {
  if (!DB.todos.length) return '<p class="gp-pad hint">Nothing to do yet. Type a ticket ID with a to-do, such as US1234 or DE1234, to tag it.</p>';
  const { open, done } = shownTodos(S.todos), narrowed = S.todos.filter.trim() || S.todos.ticket;
  if (!open.length && !done.length) return '<p class="gp-pad hint">Nothing matches.</p>';
  return `${open.map(rowHtml).join('') || `<p class="gp-pad hint">${narrowed ? 'Nothing open matches.' : 'All done.'}</p>`}
    ${done.length ? `<div class="todo-done-head"><button class="todo-fold" id="todo-fold" data-action="todo-show-done" aria-expanded="${S.todos.showDone}">${icon(S.todos.showDone ? 'chevron-down' : 'chevron-right', { size: 11 })}Done (${done.length})</button>
      ${S.todos.showDone ? `<button class="btn-ghost small" data-action="todo-clear-done" title="Delete the done to-dos listed here">Clear</button>` : ''}</div>${S.todos.showDone ? done.map(rowHtml).join('') : ''}` : ''}`;
}

// The list alone, so that typing in the filter goes on undisturbed.
export function renderTodoList() { const el = $('todo-list'); if (el) el.innerHTML = todoListHtml(); }
