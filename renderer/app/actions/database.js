// Database page (S.page === 'database'; views/database.js): edit connections, queries, snapshot sets and preflight checks,
// run them, take and compare snapshots, and start a guarded task once its check allows it (main/preflight.js decides; this only asks).
import { loadKept } from '../retention.js';
import { $, copyTable, copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace, uid } from '../store.js';
import { showing } from '../groups.js';
import { activeVars } from '../vars.js';
import { taskDef, startDef } from '../tasks.js';
import { readQueryFile, readFilesOf } from './queryfiles.js';
import { openFile } from './files.js';
import { toCsv, toClipboard } from '../dbreport.js';
import { isAbsPath, joinPath } from '../../shared/paths.js';
import { newDatabase, newQuery, newPreflight, newRule, newAwsRule, awsLevel, AWS_RULES, ruleLines, awsPlace, newSnapshotSet, newSnapshotQuery, newChangelog, newSchemaComparison, newPermissionCheck, newPermissionSide, connectionDef, preflightDef, snapshotDef, sqlOf, otherSchemas, hasPairs, DATABASE_FIELDS, CHANGELOG_FIELDS } from '../database.js';
import { renderPage, renderStatusBar } from '../views/index.js';
import { selectedDb, snapshotTitle, shownRows, queryRowsHtml } from '../views/database.js';
import { typedFor } from '../views/preflight.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { changelogActions, onChangelogFind } from './changelog.js';
import { schemaDiffActions, onSchemaFind } from './schemadiff.js';
import { permissionActions, onPermissionFind } from './permissions.js';
import { setPage } from './core.js';

const D = () => S.database;
const p = () => currentPlace();
const api = () => window.electronAPI;
const LIST = { database: 'databases', changelog: 'changelogs', schema: 'schemaComparisons', permission: 'permissionChecks', query: 'queries', snapshot: 'dbSnapshots', preflight: 'preflights' };
const MAKE = { database: newDatabase, changelog: newChangelog, schema: newSchemaComparison, permission: newPermissionCheck, query: newQuery, snapshot: newSnapshotSet, preflight: newPreflight };
const rerender = () => renderPage('database');
const toFront = () => (showing('database') ? rerender() : setPage('database')); // chosen in the sidebar

function select(kind, id) { cancelRun(); Object.assign(D(), { kind, id, result: null, taskId: null, restart: false, confirm: '', taken: null, label: '', before: '', after: '', pairs: true, status: '', find: '', change: null, source: null, editing: false, part: 0, fileError: '', alone: false }); }
export const selectIn = (kind, id) => select(kind, id);
function cancelRun() { if (D().runId) { api().dbCancel(D().runId); if (D().kind === 'code') api().springQuery('cancel', { id: D().runId }); } D().runId = null; }

// Runs work(run id) and shows its result, unless something else was selected or canceled meanwhile.
export async function execute(item, work, doing = 'Running…') {
  const st = D(); if (st.runId) return null;
  const runId = st.runId = uid();
  st.result = null; st.confirm = ''; st.doing = doing;
  rerender();
  let result;
  try { result = await work(runId); } catch (err) { result = { ok: false, outcome: 'refused', rules: [], error: err.message }; }
  if (st.runId !== runId) return null;
  st.runId = null;
  st.result = { ...result, for: item.id };
  rerender();
  return st.result;
}

// Why a query is slow: Postgres's plan, and with measure the query is run for it too (main/db.js explainQuery).
export const explain = (item, { connection, sql, measure, part, sec }) => execute(item, (id) => api().dbExplain({ id, connection, sql, vars: activeVars(p()), measure, part, sec }), measure ? 'Running it to measure…' : 'Asking Postgres for its plan…');

// The saved snapshots of the selected set; the two latest are offered for comparing.
async function loadTaken({ latest = true } = {}) {
  const sel = selectedDb(); if (sel?.kind !== 'snapshot') return;
  const [r] = await Promise.all([api().dbSnapshotList({ setId: sel.item.id }), loadKept()]);
  if (!r.ok) return notify(r.error, 'error');
  if (selectedDb()?.item !== sel.item) return;
  const st = D(), has = (id) => r.snapshots.some((x) => x.id === id);
  st.taken = { for: sel.item.id, list: r.snapshots };
  if (latest || !has(st.before) || !has(st.after)) { st.before = (r.snapshots.at(-2) || (hasPairs(sel.item) && r.snapshots[0]))?.id || ''; st.after = r.snapshots.at(-1)?.id || ''; }
  rerender();
}

// A query from a .sql file is shown as the file is now.
async function showFile() {
  const sel = selectedDb(); if (sel?.kind !== 'query' || !sel.item.file) return;
  const was = sel.item.sql, error = await readQueryFile(p(), sel.item);
  if (selectedDb()?.item !== sel.item || (error === D().fileError && was === sel.item.sql)) return;
  D().fileError = error; rerender();
}
const SQL_FILES = [{ name: 'SQL', extensions: ['sql'] }];
const pickSql = () => api().pickFile({ title: 'SQL file', from: p().codeFolder || '', filters: SQL_FILES });
const setFile = (q, file) => { Object.assign(q, { file, schemas: {} }); Object.assign(D(), { result: null, fileError: '' }); saveDB(); return showFile(); };

async function runCheck(f) {
  const proj = p(), st = D();
  const task = proj.tasks.find((t) => t.id === st.taskId && t.preflight === f.id);
  const r = await execute(f, async (id) => { await readFilesOf(proj, f.rules.map((x) => x.queryId)); return api().preflightRun({ id, connection: connectionDef(proj, f.databaseId), preflight: preflightDef(proj, f.id), vars: activeVars(proj), ...(task && { task: taskDef(proj, task) }) }); });
  if (r && task && r.outcome !== 'refused') setTimeout(() => { if (D().result === r) { r.expired = true; rerender(); } }, Math.max(0, r.expiresAt - Date.now()));
}

// Start or Restart of a task with a preflight check: shows the check and runs it at once.
export function openPreflightFor(t, { restart = false } = {}) {
  const f = p().preflights.find((x) => x.id === t.preflight);
  if (!f) return notify(`${t.name}'s preflight check was deleted. Choose another in its settings, or None.`, 'error', 9000);
  select('preflight', f.id);
  Object.assign(D(), { taskId: t.id, restart });
  setPage('database');
  return runCheck(f);
}

// A query from elsewhere (Project Commands): saved with the queries of the project, or of none, once, and run if it's clear on which connection.
// databaseId: the connection it must run on.
export function runQuery({ name, sql, writtenFor = '', databaseId = '' }) {
  const proj = p();
  let q = proj.queries.find((x) => !x.file && x.sql.trim() === sql && (!databaseId || x.databaseId === databaseId));
  if (!q) {
    const fit = proj.databases.filter((d) => d.database === writtenFor), one = fit.length === 1 ? fit[0] : proj.databases.length === 1 ? proj.databases[0] : null;
    q = newQuery({ name, sql, databaseId: databaseId || one?.id || '' });
    proj.queries.push(q); saveDB();
  }
  select('query', q.id); toFront();
  const on = proj.databases.find((d) => d.id === q.databaseId);
  if (!on) return notify(proj.databases.length ? 'Choose a connection for this query, then press Run' : 'Add a connection first, then choose it for this query', 'info', 7000);
  if (writtenFor && on.database !== writtenFor) return notify(`This query was written for the database ${writtenFor}, but ${on.name} is ${on.database || 'another one'}. Press Run if that's right.`, 'info', 9000);
  return databaseActions['db-run']();
}

export const databaseActions = {
  ...changelogActions(execute),
  ...schemaDiffActions(execute),
  ...permissionActions(execute),
  'open-database'() { setPage('database'); showFile(); return loadTaken(); },
  // The first changelog, or a new one to fill in.
  'open-changelogs'() { const first = p().changelogs[0]; return first ? databaseActions['db-select']({ kind: 'changelog', id: first.id }) : databaseActions['db-new']({ kind: 'changelog' }); },
  'open-schema-comparisons'() { const first = p().schemaComparisons[0]; return first ? databaseActions['db-select']({ kind: 'schema', id: first.id }) : databaseActions['db-new']({ kind: 'schema' }); },
  'open-permission-checks'() { const first = p().permissionChecks[0]; return first ? databaseActions['db-select']({ kind: 'permission', id: first.id }) : databaseActions['db-new']({ kind: 'permission' }); },
  'open-database-front': toFront,
  'db-select'(d) { select(d.kind, d.id); toFront(); showFile(); return loadTaken(); },
  'db-new'(d) {
    const proj = p();
    const only = proj.databases.length === 1 && d.kind !== 'database' ? { databaseId: proj.databases[0].id } : {};
    if (d.kind === 'schema') Object.assign(only, { ...(proj.databases.length === 2 && { databaseId: proj.databases[0].id, otherId: proj.databases[1].id }), ...(proj.changelogs.length === 1 && { changelogId: proj.changelogs[0].id }) });
    const few = proj.databases.length > 1 && proj.databases.length < 5 ? proj.databases.map((x) => x.id) : ['', ''];
    const item = MAKE[d.kind](d.kind === 'permission' ? { sides: few.map((databaseId) => newPermissionSide({ databaseId })) } : only);
    proj[LIST[d.kind]].push(item); saveDB();
    select(d.kind, item.id); toFront(); loadTaken();
    $('db-name')?.select();
  },
  async 'db-delete'() {
    const sel = selectedDb(); if (!sel || sel.kind === 'code') return;
    if (sel.kind === 'snapshot') { // its files would stay behind with nothing to show them
      const r = await api().dbSnapshotList({ setId: sel.item.id });
      if (!r.ok || r.snapshots.length) return notify(r.ok ? 'Delete its saved snapshots first' : r.error, 'error');
    }
    const key = LIST[sel.kind];
    select(sel.kind, null);
    undoable(`Deleted ${sel.item.name}`, () => { p()[key] = p()[key].filter((x) => x !== sel.item); });
  },
  'db-cancel'() { cancelRun(); rerender(); },
  async 'db-test'() {
    const sel = selectedDb(); if (sel?.kind !== 'database') return;
    await execute(sel.item, (id) => api().dbTest({ id, connection: connectionDef(p(), sel.item.id) }));
  },
  async 'db-run'() {
    const sel = selectedDb(), proj = p(); if (sel?.kind !== 'query') return;
    const connection = connectionDef(proj, sel.item.databaseId);
    if (!connection) return notify('Choose a connection for this query', 'error');
    const q = sel.item; D().part = 0;
    await execute(q, async (id) => {
      D().fileError = await readQueryFile(proj, q); if (D().fileError) return { ok: false, error: '' };
      return api().dbRunAll({ id, connection, sql: sqlOf(proj, q), vars: activeVars(proj), limit: D().limit, sec: q.sec });
    });
  },
  async 'db-open-sql'() {
    const file = await pickSql(); if (!file) return;
    const proj = p(); let q = proj.queries.find((x) => x.file && (x.file === file || (proj.codeFolder && !isAbsPath(x.file) && joinPath(proj.codeFolder, x.file) === file)));
    if (!q) { q = newQuery({ name: file.split(/[\\/]/).pop().replace(/\.sql$/i, ''), file, databaseId: proj.databases.length === 1 ? proj.databases[0].id : '' }); proj.queries.push(q); saveDB(); }
    return databaseActions['db-select']({ kind: 'query', id: q.id });
  },
  async 'db-file-pick'() {
    const sel = selectedDb(); if (sel?.kind !== 'query') return;
    const file = await pickSql(); if (!file || selectedDb()?.item !== sel.item) return;
    const r = await api().dbFile({ file }); if (!r.ok) return notify(r.error, 'error');
    Object.assign(D(), { result: null, fileError: '' });
    undoable(`${sel.item.name} now comes from ${file.split(/[\\/]/).pop()}`, () => { Object.assign(sel.item, { file, sql: r.sql, schemas: {} }); });
  },
  'db-file-edit'() { const sel = selectedDb(), f = sel?.item.file; if (f) openFile(isAbsPath(f) || f.startsWith('~') || !p().codeFolder ? f : joinPath(p().codeFolder, f)); },
  'db-file-drop'() { const sel = selectedDb(); if (sel?.kind !== 'query') return; const q = sel.item; q.schemas = Object.fromEntries(otherSchemas(q, p().databases.find((x) => x.id === q.databaseId)).map((x) => [x.name, x.swap ? 'swap' : 'keep'])); q.file = ''; D().fileError = ''; saveDB(); rerender(); },
  'db-part'(d) { D().part = +d.index; rerender(); },
  async 'db-copy'() {
    const sel = selectedDb(), { result, report } = shownRows(sel.item); if (!result?.columns) return;
    try { await copyTable(toClipboard(result, report)); notify(`Copied ${result.rows.length} row${result.rows.length === 1 ? '' : 's'}${result.truncated ? ', but there are more: raise "Show up to" for all' : ''}`, 'info'); } catch (err) { notify(`Couldn't copy: ${err.message}`, 'error'); }
  },
  async 'db-csv'() {
    const sel = selectedDb(), { result } = shownRows(sel.item), many = D().result.results.length > 1; if (!result?.columns) return;
    const r = await api().saveTextFile(`${sel.item.name.replace(/[^\w.-]+/g, '-')}${many ? `-${D().part + 1}` : ''}.csv`, toCsv(result));
    if (r.ok) notify(`Saved ${r.filePath}${result.truncated ? '. There are more rows: raise "Show up to" for all' : ''}`, 'info'); else if (!r.canceled) notify(r.error, 'error');
  },
  async 'db-explain'(o) {
    const sel = selectedDb(); if (sel?.kind !== 'query') return;
    const connection = connectionDef(p(), sel.item.databaseId);
    if (!connection) return notify('Choose a connection for this query', 'error');
    const error = await readQueryFile(p(), sel.item); if (error) { D().fileError = error; return rerender(); }
    await explain(sel.item, { connection, sql: sqlOf(p(), sel.item), measure: !!o?.measure, part: D().part, sec: sel.item.sec });
  },
  'db-rule-add'() { const sel = selectedDb(); if (sel?.kind !== 'preflight') return; sel.item.rules.push(newRule()); D().result = null; saveDB(); renderPage('database'); },
  // The first time the three about the queue and the job, then one that isn't there yet.
  'db-rule-add-aws'() {
    const sel = selectedDb(); if (sel?.kind !== 'preflight') return;
    const f = sel.item, kinds = AWS_RULES.map(([v]) => v), left = kinds.filter((v) => !f.rules.some((r) => r.aws === v));
    for (const v of left.length === kinds.length ? kinds.slice(0, 3) : [left[0] || 'queue']) f.rules.push(newAwsRule(v));
    f.queue ||= p().aws.queue; D().result = null; saveDB(); renderPage('database');
  },
  async 'db-check-copy'() {
    const r = D().result, sel = selectedDb(); if (!r?.rules || sel?.kind !== 'preflight') return;
    const places = [r.identity && `${r.identity.database} · ${r.identity.schema}`, r.aws?.identity && awsPlace(r.aws.identity)].filter(Boolean);
    try { await copyText([`Preflight check: ${sel.item.name}`, ...places, ...ruleLines(r.rules).map((l) => l.text)].join('\n')); notify('Copied', 'info'); } catch (err) { notify(`Couldn't copy: ${err.message}`, 'error'); }
  },
  'db-rule-delete'(d) { const sel = selectedDb(); if (sel?.kind !== 'preflight') return; sel.item.rules.splice(+d.index, 1); D().result = null; saveDB(); renderPage('database'); },
  'db-snap-query-add'() { const sel = selectedDb(); if (sel?.kind !== 'snapshot') return; sel.item.queries.push(newSnapshotQuery()); D().result = null; saveDB(); renderPage('database'); },
  'db-snap-query-delete'(d) { const sel = selectedDb(); if (sel?.kind !== 'snapshot') return; sel.item.queries.splice(+d.index, 1); D().result = null; saveDB(); renderPage('database'); },
  'db-snap-list'() { return loadTaken(); },
  async 'db-snap-take'() {
    const sel = selectedDb(), proj = p(); if (sel?.kind !== 'snapshot') return;
    const r = await execute(sel.item, async (id) => { await readFilesOf(proj, sel.item.queries.flatMap((x) => [x.queryId, x.otherId])); return api().dbSnapshotTake({ id, connection: connectionDef(proj, sel.item.databaseId), set: snapshotDef(proj, sel.item.id), vars: activeVars(proj), label: D().label }); });
    if (r?.ok) { D().label = ''; D().result = null; await loadTaken(); }
  },
  async 'db-snap-compare'() {
    const sel = selectedDb(), st = D(); if (sel?.kind !== 'snapshot') return;
    await execute(sel.item, () => api().dbSnapshotCompare({ set: snapshotDef(p(), sel.item.id), before: st.before, after: st.after, pairs: st.pairs && hasPairs(sel.item) }));
  },
  'db-snap-delete'(d) {
    const sel = selectedDb(), x = D().taken?.list.find((y) => y.id === d.id); if (sel?.kind !== 'snapshot' || !x) return;
    openModal({ title: `Delete "${snapshotTitle(x)}"?`, ok: 'Delete', hint: 'Its rows can\'t be read again: the database has moved on.', cancel: true, fields: [], async onOk() {
      const r = await api().dbSnapshotDelete({ setId: sel.item.id, id: x.id });
      if (!r.ok) return notify(r.error, 'error');
      D().result = null; await loadTaken({ latest: false });
    } });
  },
  async 'db-check'() { const sel = selectedDb(); if (sel?.kind === 'preflight') await runCheck(sel.item); },
  async 'db-start'() {
    const st = D(), r = st.result, proj = p(), task = proj.tasks.find((t) => t.id === st.taskId);
    if (!task || !r?.runId || r.used) return;
    const def = { ...startDef(proj, task), pass: { runId: r.runId, confirm: st.confirm } };
    const res = await (st.restart ? api().taskRestart(def) : api().taskStart(def));
    if (!res.ok) { if (res.needsPreflight) st.result = null; rerender(); return notify(res.error, 'error', 9000); }
    r.used = true;
    S.tasks.id = task.id; S.tasks.view = 'live'; S.runs.id = S.runs.repeat = null;
    setPage('tasks'); renderStatusBar();
  },
};

// The check on screen was for the rules as they were: any edit drops it (without a re-render, which would take the
// caret, or the click that ended the edit).
function edited() { D().result = null; document.querySelector('.db-checked')?.remove(); }

export function onDatabaseInput(el) {
  if (el.type === 'checkbox' || el.tagName === 'SELECT') return false;
  if (el.id === 'db-confirm') {
    D().confirm = el.value;
    const b = document.querySelector('[data-action="db-start"]'); if (b) b.disabled = el.value.trim() !== D().result?.confirm;
    return true;
  }
  if (el.id === 'db-label') { D().label = el.value; return true; }
  if (el.id === 'db-find') { ({ schema: onSchemaFind, permission: onPermissionFind }[selectedDb()?.kind] || onChangelogFind)(el.value); return true; }
  const sel = selectedDb(); if (!sel) return false;
  const mark = { 'db-markRows': 'rows', 'db-markValue': 'value' }[el.id];
  if (mark) { if (sel.kind === 'query') { sel.item.mark[mark] = el.value; saveDB(); const box = $('db-rows'); if (box) box.innerHTML = queryRowsHtml(sel.item); } return true; }
  const snap = /^dbs-(\d+)-(keys|ignore)$/.exec(el.id);
  if (snap && sel.kind === 'snapshot') {
    sel.item.queries[+snap[1]][snap[2]] = el.value; edited(); saveDB();
    const b = document.querySelector('[data-action="db-snap-take"]'); if (b) b.disabled = !sel.item.databaseId || !sel.item.queries.every((x) => x.queryId && x.keys.trim());
    return true;
  }
  const side = /^dbp-(\d+)-role$/.exec(el.id);
  if (side && sel.kind === 'permission') { sel.item.sides[+side[1]].role = el.value; D().result = null; document.querySelector('.lb-result')?.remove(); saveDB(); return true; }
  const rule = /^dbr-(\d+)-(name|column|value)$/.exec(el.id);
  if (rule && sel.kind === 'preflight') { sel.item.rules[+rule[1]][rule[2]] = el.value; edited(); saveDB(); return true; }
  const key = /^db-(\w+)$/.exec(el.id)?.[1];
  const allowed = sel.kind === 'database' ? ['name', 'password', ...DATABASE_FIELDS] : sel.kind === 'query' ? ['name', 'sql'] : sel.kind === 'changelog' ? ['name', ...CHANGELOG_FIELDS] : sel.kind === 'schema' || sel.kind === 'permission' ? ['name', 'ignore'] : sel.kind === 'preflight' ? ['name', 'queue', 'definition'] : ['name'];
  if (!allowed.includes(key)) return false;
  sel.item[key] = el.value;
  if (key === 'name') { const label = document.querySelector(':is(.tasks-list, .side-database) .sidebar-item.active .item-name'); if (label) label.textContent = el.value; }
  if (['changelog', 'schema', 'permission'].includes(sel.kind)) { if (key === 'name') { const h = document.querySelector('.lb-head h3'); if (h) h.textContent = el.value; } else { D().result = null; document.querySelector('.lb-result')?.remove(); } }
  if (key === 'file') { const b = document.querySelector('[data-action="lb-check"]'); if (b) b.disabled = !el.value.trim() || !p().databases.some((d) => d.id === sel.item.databaseId); }
  if (key === 'sql') { for (const b of document.querySelectorAll('.db-main :is([data-action="db-run"], [data-action="db-explain"])')) b.disabled = !el.value.trim() || !sel.item.databaseId; }
  if (sel.kind === 'preflight' && key !== 'name') { edited(); for (const x of document.querySelectorAll('.db-typed')) x.textContent = typedFor(sel.item); }
  saveDB(); return true;
}

export function onDatabaseChange(el) {
  const st = D(), sel = selectedDb();
  if (el.id === 'db-limit') { st.limit = +el.value; return true; }
  if (el.id === 'db-taskId') { st.taskId = el.value || null; st.restart = false; st.result = null; renderPage('database'); return true; }
  if (el.id === 'db-before' || el.id === 'db-after') { st[el.id.slice(3)] = el.value; st.result = null; renderPage('database'); return true; }
  if (el.id === 'db-pairs') { st.pairs = !!el.value; st.result = null; renderPage('database'); return true; }
  if (!sel) return false;
  if (sel.kind === 'code' && el.id === 'db-show') { sel.item.show = el.value; rerender(); return true; }
  if (sel.kind === 'query' && ['db-file', 'db-schema', 'db-show', 'db-sec'].includes(el.id)) {
    const q = sel.item;
    if (el.id === 'db-file') { const file = el.value.trim(); if (file) setFile(q, file).then(rerender); else { q.file = ''; st.fileError = ''; st.result = null; } } else if (el.id === 'db-schema') { q.schemas = { ...q.schemas, [el.dataset.schema]: el.value }; st.result = null; } else if (el.id === 'db-show') q.show = el.value; else q.sec = +el.value;
    saveDB(); rerender(); return true;
  }
  const snap = /^dbs-(\d+)-(queryId|otherId)$/.exec(el.id);
  if (snap && sel.kind === 'snapshot') { sel.item.queries[+snap[1]][snap[2]] = el.value; st.result = null; saveDB(); renderPage('database'); return true; }
  const side = /^dbp-(\d+)-databaseId$/.exec(el.id);
  if (side && sel.kind === 'permission') { sel.item.sides[+side[1]].databaseId = el.value; st.result = null; saveDB(); rerender(); return true; }
  const rule = /^dbr-(\d+)-(queryId|op|level|allowOverride|aws|some)$/.exec(el.id);
  if (rule && sel.kind === 'preflight') {
    const list = sel.item.rules, i = +rule[1], r = list[i];
    if (rule[2] === 'aws') list[i] = newAwsRule(el.value, { id: r.id, level: r.level === awsLevel(r.aws) ? awsLevel(el.value) : r.level, ...(r.name && !AWS_RULES.some(([, , n]) => n === r.name) && { name: r.name }) });
    else r[rule[2]] = el.type === 'checkbox' ? el.checked : el.value;
    st.result = null; saveDB(); renderPage('database'); return true;
  }
  if (['db-tls', 'db-databaseId', 'db-otherId', 'db-changelogId'].includes(el.id)) { sel.item[el.id.slice(3)] = el.value; st.result = null; saveDB(); renderPage('database'); return true; }
  return /^db[rsp]?-/.test(el.id || '');
}
