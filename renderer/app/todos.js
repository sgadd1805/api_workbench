// The to-do list (sidebar → To-do list): one list for the whole app, kept in db.json and nowhere else.
// Todo: { id, text, done, tickets: ['US1234'], createdAt, doneAt | null }, in the order shown. tickets are Rally IDs
// typed by hand; what Rally says about them is in rally.js.
import { DB, uid } from './store.js';

// The IDs read out of ordinary text: user stories, defects and tasks. In the Tickets field any letters + number will do.
const ID = '(?:US|DE|TA)\\d+', IN_TEXT = new RegExp(`(?<![\\w-])${ID}(?![\\w-])`, 'gi');
const AT_START = new RegExp(`^[[(#]*${ID}[\\])]*(?:[\\s,;:]+(?:[-–]\\s+)?|$)`, 'i'), AT_END = new RegExp(`(?:^|[\\s,;:]+(?:[-–]\\s+)?)[[(#]*${ID}[\\])]*$`, 'i');
const unique = (list) => [...new Set(list.map((x) => x.toUpperCase()))];

export const ticketsIn = (text) => unique(text.match(IN_TEXT) || []);

// 'us1234, DE7 nonsense' → { tickets: ['US1234', 'DE7'], unknown: ['nonsense'] }
export function parseTickets(text) {
  const words = text.split(/[\s,;]+/).map((w) => w.replace(/^#/, '')).filter(Boolean), good = (w) => /^[a-z]{1,3}\d+$/i.test(w);
  return { tickets: unique(words.filter(good)), unknown: words.filter((w) => !good(w)) };
}

// What was typed → { text, tickets }. IDs at either end become tags and leave the text; one inside a sentence is tagged
// and stays where it is, so the sentence still reads.
export function readTodo(typed) {
  const whole = typed.trim(), tickets = ticketsIn(whole);
  let text = whole;
  while (AT_START.test(text)) text = text.replace(AT_START, '').trim();
  while (AT_END.test(text)) text = text.replace(AT_END, '').trim();
  return { text: text || whole, tickets };
}

export const todo = (id) => DB.todos.find((t) => t.id === id) || null;

// extra: tickets to add beside the typed ones. → the new to-do on top of the list, or null when nothing was typed
export function addTodo(typed, extra = []) {
  const { text, tickets } = readTodo(typed); if (!text) return null;
  const t = { id: uid(), text, done: false, tickets: unique([...tickets, ...extra]), createdAt: Date.now(), doneAt: null };
  DB.todos.unshift(t);
  return t;
}

export function setDone(t, done) { t.done = done; t.doneAt = done ? Date.now() : null; }

// Takes out the to-dos that match. → a function that puts them back where they were
export function removeTodos(match) {
  const before = DB.todos, gone = new Set(before.filter(match));
  DB.todos = before.filter((t) => !gone.has(t));
  return () => {
    for (const t of gone) {
      const next = before.slice(before.indexOf(t) + 1).find((x) => DB.todos.includes(x));
      DB.todos.splice(next ? DB.todos.indexOf(next) : DB.todos.length, 0, t);
    }
  };
}

// The to-dos to show: open ones in list order, done ones with the latest first.
export function shownTodos({ filter = '', ticket = '' } = {}) {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const list = DB.todos.filter((t) => (!ticket || t.tickets.includes(ticket)) && words.every((w) => `${t.text} ${t.tickets.join(' ')}`.toLowerCase().includes(w)));
  return { open: list.filter((t) => !t.done), done: list.filter((t) => t.done).sort((a, b) => b.doneAt - a.doneAt) };
}

// Moves t past its neighbour among the to-dos shown (by: -1 up, 1 down). → whether there was one
export function moveTodo(t, by, shown) {
  const other = shown[shown.indexOf(t) + by]; if (!other) return false;
  DB.todos = DB.todos.filter((x) => x !== t);
  DB.todos.splice(DB.todos.indexOf(other) + (by > 0 ? 1 : 0), 0, t);
  return true;
}
