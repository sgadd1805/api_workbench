// Queries in Java code (@Query of Spring Data) on the Database page: what is kept of them, their values, and their SQL and rows as they
// are shown. main/springquery.js finds them and gets their SQL. No DOM: actions/codequery.js does the work, views/codequery.js draws it.
//
// Project.codeQueries: { folder: '' = the code folder, databaseId } | null. The values typed in are never saved.
import { currentPlace } from './store.js';

const state = new Map(); // place id → what is known of its queries
// { root: the folder that was read, list: [query] | null, finding, error, find: the filter, items: id → what the page shows of one, open: its id }
export function codeState(p = currentPlace()) {
  const id = p.id || ''; if (!state.has(id)) state.set(id, { root: '', list: null, more: false, finding: false, error: '', find: '', items: new Map(), open: '' });
  return state.get(id);
}
export const folderOf = (p = currentPlace()) => p.codeQueries?.folder || p.codeFolder || '';
export const settingsOf = (p) => (p.codeQueries ||= { folder: '', databaseId: '' });
// The connection to use: the chosen one, or the only one there is
export const connectionId = (p) => (p.databases.some((d) => d.id === p.codeQueries?.databaseId) ? p.codeQueries.databaseId : p.databases.length === 1 ? p.databases[0].id : '');

// A query as the page has it: values: { key: { text, none } }, made: the SQL for them | null, problem: { text, kind, detail, param }
const firstValue = (p) => ({ text: p.options?.length && !p.many ? p.options[0] : '', none: false });
export function itemOf(st, q) {
  const old = st.items.get(q.id), values = Object.fromEntries(q.params.map((p) => [p.key, old?.values[p.key] || firstValue(p)]));
  const same = old && JSON.stringify(old.query) === JSON.stringify(q);
  const item = same ? old : { id: `code:${q.id}`, name: q.key, query: q, values, schemas: old?.schemas || {}, made: null, problem: null, showSql: old?.showSql || false, mark: { rows: '', value: '0' }, show: 'table' };
  item.values = values; st.items.set(q.id, item); return item;
}

const LIST = (text) => (text.includes('\n') ? text.split('\n') : text.split(',')).map((x) => x.trim()).filter(Boolean);
// → { values: { key: text | [text] | null } } | { missing: the names of those that were left empty }
export function valuesOf(item) {
  const values = {}, missing = [];
  for (const p of item.query.params) {
    const v = item.values[p.key]; if (v.none && !p.primitive) { values[p.key] = null; continue; }
    if (p.many) { values[p.key] = LIST(v.text); if (!values[p.key].length) missing.push(p.name); continue; }
    if (v.text === '' && !/^(String|CharSequence|)$/.test(p.type)) missing.push(p.name);
    values[p.key] = v.text;
  }
  return missing.length ? { missing } : { values };
}

export const DOES = { read: '', update: 'change', insert: 'be added', delete: 'be deleted' };
// Rows of a changing query: its first column, then what changes, now and after, then the rest. marked: the columns with a new value
export function arranged(r, { changes = [], columns = null, does = 'read', upsert = false }) {
  if (r.error || !r.columns) return r;
  const names = columns?.length === r.columns.length ? columns : r.columns, n = changes.length * 2, would = DOES[does] ? `would ${DOES[does]}${upsert ? ', or be updated where they exist' : ''}` : '';
  if (!n) return { ...r, columns: names, would };
  const rest = names.map((_x, i) => i).slice(n).filter((i) => !changes.includes(names[i])), order = [...rest.slice(0, 1), ...Array.from({ length: n }, (_x, i) => i), ...rest.slice(1)];
  return { ...r, columns: order.map((i) => names[i]), rows: r.rows.map((row) => order.map((i) => row[i])), marked: order.flatMap((i, at) => (i < n && i % 2 ? [at] : [])), would };
}

const PIECE = /('(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/)|\{\{(\w+)\}\}/g;
// The SQL with its values in it, to read, copy or save
export const inlined = (sql, vars) => sql.replace(PIECE, (m, other, name) => (other !== undefined ? m : name in vars ? `'${String(vars[name]).replace(/'/g, '\'\'')}'` : m));
// Hibernate writes one long line
const BREAK = /('(?:''|[^'])*'|"(?:""|[^"])*")|([()])|\s+(?=(?:from|where|order by|group by|having|union|(?:(?:left|right|inner|cross|full)\s+(?:outer\s+)?)?join|limit|and)\b)/gi;
export function pretty(sql) {
  if (sql.includes('\n')) return sql; let depth = 0;
  return sql.replace(BREAK, (m, quoted, bracket) => { if (quoted) return m; if (bracket) { depth += bracket === '(' ? 1 : -1; return m; } return depth ? m : '\n'; }).replace(/\nand /gi, '\n  and ');
}
