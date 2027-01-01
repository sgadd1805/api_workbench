// Queries in Java code: finds them, asks main/springquery.js for their SQL and runs it read-only, as the Database page runs any
// (codequery.js, views/codequery.js). A query that changes data is never run: its SQL here is one for the rows it would change.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, currentPlace, saveDB } from '../store.js';
import { moveKey, pageKey, isOpen, sides } from '../groups.js';
import { connectionDef, newQuery, otherSchemas } from '../database.js';
import { swapSchema } from '../sqltext.js';
import { codeState, connectionId, folderOf, settingsOf, itemOf, valuesOf, arranged, inlined, pretty } from '../codequery.js';
import { renderPage, renderAll } from '../views/index.js';
import { selectedDb } from '../views/database.js';
import { codeListHtml } from '../views/codequery.js';
import { databaseActions, execute, explain, selectIn } from './database.js';
import { openFile } from './files.js';

const api = (op, args) => window.electronAPI.springQuery(op, args);
const draw = () => renderPage('database');
const now = () => { const sel = selectedDb(); return sel?.kind === 'code' ? sel.item : null; };
const homesOf = (p) => [...new Set(p.tasks.map((t) => t.javaHome).filter(Boolean))];

async function find(root = folderOf()) {
  const p = currentPlace(), st = codeState(p); if (st.finding) return;
  if (!root) { codeQueryActions['cq-folder'](); return; }
  S.database.alone = false; Object.assign(st, { finding: true, error: '' }); draw();
  const r = await api('find', { root });
  st.finding = false;
  if (!r.ok) Object.assign(st, { error: r.error, list: null }); else {
    Object.assign(st, { root: r.root, list: r.queries, more: r.more });
    for (const q of r.queries) if (st.items.has(q.id)) itemOf(st, q);
  }
  draw();
}
// The query as its file has it now: it may have been edited since.
async function fresh(item) {
  const q = item.query; if (q.unsaved) return item;
  const r = await api('again', { query: q }); if (!r.ok) throw Object.assign(new Error(r.error), { kind: 'query' });
  return itemOf(codeState(), r.query);
}
const failure = (r) => Object.assign(new Error(r.error), r);

// Its SQL for the values on the page → what main/springquery.js says, with the schema that is read instead of the code's
async function makeSql(item, id, p, { build = false } = {}) {
  const v = valuesOf(item); if (v.missing) throw Object.assign(new Error(`Give a value for ${v.missing.join(', ')}${v.missing.length === 1 ? ', or tick null' : ', or tick null for them'}`), { kind: 'value' });
  const r = await api('sql', { id, query: item.query, values: v.values, homes: homesOf(p), mavenSettings: DB.settings.mavenSettings || '', build }); if (!r.ok) throw failure(r);
  item.made = r; return r;
}
function sqlFor(item, p) {
  const on = p.databases.find((d) => d.id === connectionId(p)); return otherSchemas({ sql: item.made.sql, file: 'x', schemas: item.schemas }, on).filter((x) => x.swap).reduce((sql, x) => swapSchema(sql, x.name, x.to), item.made.sql);
}
// Gets the SQL, then does `work` with it. What goes wrong before Postgres is asked is shown by the query, with what helps.
async function withSql(work, { build = false, doing = '' } = {}) {
  const p = currentPlace(); let item = now(); if (!item) return;
  const label = doing || (item.query.native ? 'Running…' : 'Asking the project\'s Hibernate for the SQL…');
  await execute(item, async (id) => {
    item.problem = null; item.made = null;
    try { item = await fresh(item); item.problem = null; item.made = null; await makeSql(item, id, p, { build }); } catch (err) { if (err.kind !== 'canceled') item.problem = { text: err.message, kind: err.kind, detail: err.detail, param: err.param }; return { ok: false, error: '' }; }
    return work ? work({ id, item, p, sql: sqlFor(item, p), vars: item.made.vars }) : { ok: false, error: '' };
  }, label);
}
const run = async ({ id, item, p, sql, vars }) => {
  const r = await window.electronAPI.dbRunAll({ id, connection: connectionDef(p, connectionId(p)), sql, vars, limit: S.database.limit, sec: 30 });
  return r.ok ? { ...r, results: [arranged(r.results[0], item.made)] } : r;
};

// A query opened from the code, in the app's editor or VS Code's. text: what the file says now, where it isn't saved
export async function openCodeQuery({ file, line, text = null, show = '' }) {
  const r = await api('at', { file, line, text }); if (!r.ok) return notify(r.error, 'error');
  const p = currentPlace(), st = codeState(p), q = r.query;
  const item = itemOf(st, q), was = S.file, beside = S.page === 'file' && !isOpen(pageKey('database'));
  st.open = q.id; selectIn('code', item.id); S.database.alone = true; S.page = 'database'; renderAll();
  if (beside && was && moveKey(pageKey('database'), sides().length > 1 ? sides().findIndex((_g, i) => i !== S.focus) : 'side')) renderAll();
  if (show === 'sql') { item.showSql = true; if (!valuesOf(item).missing) return codeQueryActions['cq-show'](); } else if (!item.query.params.length && connectionId(p) && !q.problem && q.does !== 'other') return codeQueryActions['cq-run']();
  $('cq-v-0')?.focus(); return null;
}

export const codeQueryActions = {
  'cq-find': () => find(codeState().root || folderOf()),
  async 'cq-folder'() { const p = currentPlace(), folder = await window.electronAPI.pickFolder(); if (!folder) return; settingsOf(p).folder = folder; saveDB(); await find(folder); },
  'cq-select'({ id }) { const st = codeState(), q = st.list?.find((x) => x.id === id); if (!q) return null; const item = itemOf(st, q); st.open = id; selectIn('code', item.id); return databaseActions['open-database-front'](); },
  'cq-all'() { S.database.alone = false; draw(); },
  'cq-run': () => (connectionId(currentPlace()) ? withSql(run) : notify('Choose a connection for this query', 'error')),
  'cq-show'() { const item = now(); if (item) item.showSql = true; return withSql(null); },
  'cq-build': () => withSql(connectionId(currentPlace()) ? run : null, { build: true, doing: 'Building the project…' }),
  async 'cq-explain'(o) {
    await withSql(({ id, p, sql, vars }) => window.electronAPI.dbExplain({ id, connection: connectionDef(p, connectionId(p)), sql, vars, measure: !!o?.measure, part: 0, sec: 30 }), o?.measure ? { doing: 'Running it to measure…' } : {});
  },
  async 'cq-save'() {
    const p = currentPlace(); let item = now(); if (!item) return;
    await withSql(null); item = now(); if (!item?.made) return;
    const q = newQuery({ name: item.query.method, databaseId: connectionId(p), sql: pretty(inlined(sqlFor(item, p), item.made.vars)) }); p.queries.push(q); saveDB(); notify(`Saved ${q.name}`, 'info'); databaseActions['db-select']({ kind: 'query', id: q.id });
  },
  'cq-sql'(_d, el) { const item = now(); if (item) item.showSql = !el?.closest?.('details')?.open; },
  'cq-code'() { const q = now()?.query; if (q) openFile(q.file, { at: { line: q.line } }); },
};

// What was found was for the values as they were.
function edited(item) { item.made = null; item.problem = null; S.database.result = null; for (const el of document.querySelectorAll('.cq-sql, .cq-problem, .db-main .db-identity, #db-rows')) el.remove(); }
export function onCodeQueryInput(el) {
  if (el.id === 'cq-filter') { codeState().find = el.value; const box = $('cq-list'); if (box) box.innerHTML = codeListHtml(currentPlace()); return true; }
  const m = /^cq-v-(\d+)$/.exec(el.id || ''), item = m && el.tagName !== 'SELECT' && now(); if (!item) return false;
  item.values[item.query.params[+m[1]].key].text = el.value; edited(item); return true;
}
export function onCodeQueryChange(el) {
  const m = /^cq-v-(\d+)(-none)?$/.exec(el.id || ''), item = now(); if (!item || !/^cq-/.test(el.id || '')) return false;
  if (el.id === 'cq-databaseId') { settingsOf(currentPlace()).databaseId = el.value; S.database.result = null; saveDB(); draw(); return true; }
  if (el.id === 'cq-schema') { item.schemas = { ...item.schemas, [el.dataset.schema]: el.value }; S.database.result = null; draw(); return true; }
  if (!m) return true;
  const v = item.values[item.query.params[+m[1]].key]; if (m[2]) v.none = el.checked; else if (el.tagName === 'SELECT') v.text = el.value; else return true;
  edited(item); draw(); return true;
}
