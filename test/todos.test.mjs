// The to-do list (renderer/app/todos.js): ticket IDs in text, order, filtering, deleting with undo, backups.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {} } };
const { DB, normalizeDB } = await import('../renderer/app/store.js');
const { readTodo, parseTickets, addTodo, setDone, removeTodos, moveTodo, shownTodos } = await import('../renderer/app/todos.js');
const { buildBackup, parseBackup, backupContents, restoreBackup } = await import('../renderer/app/backup.js');

const fresh = () => { Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: {} }); normalizeDB(DB); };
const texts = (list = DB.todos) => list.map((t) => t.text);

test('ticket IDs at the ends become tags, inside a sentence they also stay', () => {
  for (const [typed, text, tickets] of [
    ['Fix totals US1234', 'Fix totals', ['US1234']],
    ['us1234 de7: Fix totals', 'Fix totals', ['US1234', 'DE7']],
    ['Fix totals (US1234, DE7)', 'Fix totals', ['US1234', 'DE7']],
    ['Compare US1 with DE2 again US1', 'Compare US1 with DE2 again', ['US1', 'DE2']],
    ['US1234', 'US1234', ['US1234']],
    ['US1 - check it', 'check it', ['US1']],
    ['Fix totals - US1', 'Fix totals', ['US1']],
    ['Check BUS12, US12A, a-US3 and USB3', 'Check BUS12, US12A, a-US3 and USB3', []],
    ['Press F7', 'Press F7', []],
    ['   ', '', []],
  ]) assert.deepEqual(readTodo(typed), { text, tickets }, typed);
  assert.deepEqual(parseTickets('us1234, #DE7 nonsense  F12;US1234'), { tickets: ['US1234', 'DE7', 'F12'], unknown: ['nonsense'] });
});

test('adding, filtering, ordering', () => {
  fresh();
  assert.equal(addTodo('  '), null);
  const [c, b, a] = [addTodo('Third DE2'), addTodo('Second US1'), addTodo('First', ['us1'])];
  assert.deepEqual(texts(), ['First', 'Second', 'Third']);
  assert.deepEqual(a.tickets, ['US1']);
  assert.deepEqual(texts(shownTodos({ ticket: 'US1' }).open), ['First', 'Second']);
  assert.deepEqual(texts(shownTodos({ filter: 'de2 thi' }).open), ['Third']);
  assert.ok(moveTodo(a, 1, shownTodos().open)); assert.deepEqual(texts(), ['Second', 'First', 'Third']);
  assert.ok(!moveTodo(b, -1, shownTodos().open));
  // Moving past the neighbour that's shown also passes the hidden ones between them.
  assert.ok(moveTodo(c, -1, [b, c])); assert.deepEqual(texts(), ['Third', 'Second', 'First']);
  setDone(c, true); c.doneAt = 1; setDone(a, true);
  assert.deepEqual([texts(shownTodos().open), texts(shownTodos().done)], [['Second'], ['First', 'Third']]);
  setDone(c, false); assert.equal(c.doneAt, null);
});

test('deleting can be undone, also after other changes', () => {
  fresh();
  for (const t of ['e', 'd', 'c', 'b', 'a']) addTodo(t);
  const putBack = removeTodos((t) => 'bce'.includes(t.text));
  assert.deepEqual(texts(), ['a', 'd']);
  addTodo('new'); removeTodos((t) => t.text === 'd');
  putBack();
  assert.deepEqual(texts(), ['new', 'a', 'b', 'c', 'e']);
});

test('older data gets a list; a full backup carries it and restoring twice adds nothing', () => {
  assert.deepEqual(normalizeDB({ projects: [] }).todos, []);
  fresh(); addTodo('Fix totals US1234');
  const b = parseBackup(JSON.stringify(buildBackup()));
  assert.equal(backupContents(b).todos, 1);
  fresh();
  assert.deepEqual(restoreBackup(b, { projects: [], todos: true }).summary, { 'to-dos': 1 });
  assert.deepEqual(restoreBackup(b, { projects: [], todos: true }).summary, {});
  assert.deepEqual(DB.todos.map((t) => [t.text, t.tickets]), [['Fix totals', ['US1234']]]);
});
