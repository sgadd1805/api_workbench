// DynamoDB: finding tables and their items by key. Signing in is actions/aws.js.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { itemText, itemsText, keyNames, newTable, ordered, searchOf } from '../dynamo.js';
import { ask, isDrawing, loadFor, needsReading, now, onAwsReload, readMe, rerender, here } from './aws.js';
import { setPage } from './core.js';

async function readTables(p, st, { more = false } = {}) {
  const l = st.ddb, asked = l.asked = {}; Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 'ddbTables', { next: more ? l.next : '' });
  if (l.asked !== asked) return;
  Object.assign(l, { loading: false }, r.ok ? { tables: [...(more ? l.tables || [] : []), ...r.tables], next: r.next } : { error: r.error, ...(!more && { tables: null, next: '' }) });
  rerender(st);
}
async function readTable(p, st, o) {
  const r = await ask(p, st, 'ddbTable', { table: o.name });
  if (st.ddb.open !== o) return;
  Object.assign(o, r.ok ? { item: r.item, error: '' } : { error: r.error });
  if (r.ok && o.index && !r.item.indexes.some((i) => i.name === o.index)) o.index = '';
  rerender(st);
}
export async function loadDdb({ again = false } = {}) {
  const p = currentPlace(), st = now();
  if (!await readMe(p, st, again)) return;
  st.read.ddb = true;
  if (!st.ddb.tables || again) readTables(p, st);
  if (st.ddb.open && (again || !st.ddb.open.item)) readTable(p, st, st.ddb.open);
}
onAwsReload(() => { if (showing('ddb')) loadDdb({ again: true }); });
export function followDdb() { if (showing('ddb') && needsReading(now(), 'ddb')) loadFor(now(), 'ddb', loadDdb); }

const open = (p, st, name) => { const o = st.ddb.open = newTable(name); rerender(st); return readTable(p, st, o); };
// few: a first look. more: goes on with the search that the list is the answer to, whatever is typed by now
async function find(p, st, o, { few = false, more = false } = {}) {
  const what = more ? o.asked : few ? { table: o.name, index: o.index } : searchOf(o), turn = o.turn = {};
  const empty = !few && !more && what.keys.find((k) => !k.value); if (empty) { o.loading = false; o.findError = `Fill in the value of ${empty.name}: items are found by their whole key.`; rerender(st); return; }
  Object.assign(o, { loading: true, findError: '' }, !more && { list: null, next: null, units: 0, picked: -1, few, more: false, asked: what, columns: keyNames(o) }); rerender(st);
  const r = await ask(p, st, few ? 'ddbFew' : 'ddbFind', { ...what, ...(more && { next: o.next }) });
  if (o.turn !== turn) return;
  Object.assign(o, { loading: false }, r.ok ? { list: [...(more ? o.list : []), ...r.items], next: r.next, units: o.units + r.units, more: !!r.more } : { findError: r.error });
  if (st.ddb.open === o) rerender(st);
}

const inOpen = (fn) => here((p, st, d) => { const o = st.ddb.open; return o?.item ? fn(p, st, o, d) : null; });
const inItem = (fn) => inOpen((p, st, o) => { const item = o.list?.[o.picked]; return item ? fn(p, st, o, item) : null; });
export const dynamoActions = {
  'open-ddb'() { setPage('ddb'); return loadDdb(); },
  'ddb-refresh'() { return loadDdb({ again: true }); },
  'ddb-more-tables': here((p, st) => readTables(p, st, { more: true })),
  'ddb-open': here((p, st, d) => open(p, st, d.id)),
  'ddb-keep': inOpen((p, st, o) => { const had = p.aws.dynamoTables; p.aws.dynamoTables = had.includes(o.name) ? had.filter((x) => x !== o.name) : [...had, o.name]; saveDB(); rerender(st); }),
  'ddb-search': inOpen((p, st, o) => find(p, st, o)),
  'ddb-few': inOpen((p, st, o) => find(p, st, o, { few: true })),
  'ddb-more': inOpen((p, st, o) => (o.next && !o.loading ? find(p, st, o, { more: true }) : null)),
  'ddb-item': inOpen((_p, st, o, d) => { o.picked = +d.id; rerender(st); }),
  'ddb-close': inOpen((_p, st, o) => { o.picked = -1; rerender(st); }),
  'ddb-types': inOpen((_p, st, o) => { o.types = !o.types; rerender(st); }),
  'ddb-copy': inItem(async (_p, _st, o, item) => { await copyText(o.types ? JSON.stringify(ordered(item, o.columns), null, 2) : itemText(item, o.columns)); notify('Copied the item'); }),
  'ddb-save': inOpen(async (_p, _st, o) => {
    if (!o.list?.length) return;
    const r = await window.electronAPI.saveTextFile(`${o.name.replace(/[^\w.-]/g, '_')}-items.json`, itemsText(o.list, o.columns));
    if (r.ok) notify(`Saved ${r.filePath}`); else if (!r.canceled) notify(`Could not save it: ${r.error}`, 'error', 8000);
  }),
};

// What is typed is kept as it is typed, so that it is there when the page is drawn again.
export function onDdbInput(el) {
  if (!el.id?.startsWith('ddb-')) return false;
  const l = now().ddb, o = l.open; if (el.id === 'ddb-find') { l.find = el.value.trim(); l.typed[el.id] = el.value; rerender(now()); } else if (!o) return false; else if (el.id === 'ddb-sort' || el.id === 'ddb-to') o[el.id.slice(4)] = el.value; else if (el.dataset.key) o.values[el.dataset.key] = el.value;
  return true;
}
// Enter in a key's field searches. In the list's field it opens the table of that name, which also works when the role may not list them.
export function onDdbChange(el, { enter = false } = {}) {
  if (isDrawing() || !el.id?.startsWith('ddb-')) return false;
  const p = currentPlace(), st = now(), l = st.ddb, o = l.open;
  if (el.id === 'ddb-find') { const v = el.value.trim(); if (enter && v && (!l.tables || l.next || l.tables.includes(v))) open(p, st, v); return true; }
  if (!o?.item) return false;
  if (el.id === 'ddb-index') { Object.assign(o, { index: el.value, sort: '', to: '', how: '' }); rerender(st); } else if (el.id === 'ddb-how') { o.how = el.value; rerender(st); } else if (el.id === 'ddb-last') o.last = el.value === 'last'; else if (enter) find(p, st, o);
  return true;
}
