// Sidebar → To-do list: adding, ticking off, editing, tagging with Rally ticket IDs, ordering and deleting.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB } from '../store.js';
import { todo, addTodo, setDone, removeTodos, moveTodo, shownTodos, parseTickets } from '../todos.js';
import { renderSideView } from '../views/activity.js';
import { renderTodoList } from '../views/todos.js';
import { openMenu } from '../views/menu.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { showing } from '../groups.js';
import { openModal } from '../modal.js';

const changed = () => { saveDB(); renderSideView(); if (showing('rally')) renderPage('rally'); if (showing('morning')) keepingPlace(pageEl('morning'), () => renderPage('morning')); };

function remove(match, message) {
  const putBack = removeTodos(match);
  changed();
  notify(message, 'info', 8000, { label: 'Undo', run: () => { putBack(); changed(); } });
}

function edit(t) {
  openModal({ title: 'To-do', ok: 'Save', fields: [
    { key: 'text', label: 'What to do', value: t.text },
    { key: 'tickets', label: 'Rally tickets, such as US1234, DE1234', value: t.tickets.join(', ') }],
  onOk: (v) => {
    const { tickets, unknown } = parseTickets(v.tickets);
    Object.assign(t, { text: v.text.trim() || t.text, tickets });
    // The last to-do of the ticket being shown may just have lost its tag.
    changed();
    if (unknown.length) notify(`Not a ticket ID, left out: ${unknown.join(', ')}`, 'error', 7000);
  } });
}

function move(t, by) { if (moveTodo(t, by, shownTodos(S.todos).open)) changed(); }

export const todoActions = {
  'todo-toggle'(d) {
    const t = todo(d.id); if (!t) return;
    setDone(t, !t.done); changed();
  },
  'todo-edit'(d) { const t = todo(d.id); if (t) edit(t); },
  'todo-ticket'(d) { S.todos.ticket = S.todos.ticket === d.ticket ? '' : d.ticket; renderSideView(); },
  'todo-show-done'() { S.todos.showDone = !S.todos.showDone; renderSideView(); },
  'todo-clear-done'() {
    const gone = new Set(shownTodos(S.todos).done);
    remove((t) => gone.has(t), `Deleted ${gone.size} done to-do${gone.size === 1 ? '' : 's'}`);
  },
  'todo-menu'(d, el) {
    const t = todo(d.id); if (!t) return;
    const { open } = shownTodos(S.todos), at = open.indexOf(t);
    openMenu([
      { label: 'Edit and tag…', run: () => edit(t) },
      ...t.tickets.filter((id) => id !== S.todos.ticket).map((id) => ({ label: `Show only the to-dos for ${id}`, run: () => { S.todos.ticket = id; renderSideView(); } })),
      ...(t.done ? [] : [{ label: 'Move up', disabled: at < 1, run: () => move(t, -1) }, { label: 'Move down', disabled: at === open.length - 1, run: () => move(t, 1) }]),
      { sep: true },
      { label: 'Delete', run: () => remove((x) => x === t, `Deleted "${t.text}"`) },
    ], el);
  },
};

// Enter in the box at the top. The new to-do gets the ticket the list is narrowed to, so it doesn't vanish from it.
export function submitTodo() {
  const input = $('todo-new');
  if (!addTodo(input.value, S.todos.ticket ? [S.todos.ticket] : [])) return;
  S.todos.filter = '';
  changed();
  $('todo-new')?.focus();
}

export function onTodoInput(el) {
  if (el.id !== 'todo-filter') return false;
  S.todos.filter = el.value; renderTodoList();
  return true;
}
