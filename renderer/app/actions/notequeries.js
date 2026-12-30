// Running the SQL blocks of a vault's notes: only when Run is pressed, on a saved connection, read-only (main/db.js sees to that).
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, uid, choosePlace } from '../store.js';
import { openFiles } from '../files.js';
import { activeVars } from '../vars.js';
import { connectionDef } from '../database.js';
import { stem } from '../mdlinks.js';
import { connections, connectionOf, resultOf, setResult, sqlBlocks, asMarkdown, asTabs } from '../notequeries.js';
import { openMenu } from '../views/menu.js';
import { databaseActions, runQuery } from './database.js';

const LIMIT = 200;
let redraw = () => {}; // markdown.js: the note's queries are drawn again
export const onQueriesChanged = (fn) => { redraw = fn; };
const here = (el) => ({ doc: openFiles.get(el.closest('.file-pane')?.dataset.file || S.file), sql: el.closest('[data-sql]')?.dataset.sql || '' });

async function run(doc, sql) {
  const on = connectionOf(doc.path); if (!on || resultOf(doc.path, sql)?.runId) return;
  const runId = uid(), path = doc.path;
  setResult(path, sql, { runId }); redraw(doc);
  let r;
  try { r = await window.electronAPI.dbRun({ id: runId, connection: connectionDef(on.place, on.database.id), sql, vars: activeVars(on.place), limit: LIMIT }); } catch (err) { r = { ok: false, error: err.message }; }
  if (resultOf(path, sql)?.runId !== runId) return; // canceled, or the note was closed
  setResult(path, sql, { ...r, on: on.database.name }); redraw(doc);
}

export const noteQueryActions = {
  'nq-run'(_d, el) { const { doc, sql } = here(el); if (doc && sql) return run(doc, sql); return null; },
  'nq-cancel'(_d, el) {
    const { doc, sql } = here(el), r = doc && resultOf(doc.path, sql); if (!r?.runId) return;
    window.electronAPI.dbCancel(r.runId); setResult(doc.path, sql, null); redraw(doc);
  },
  'nq-connection'(_d, el) {
    const { doc } = here(el); if (!doc) return;
    const now = connectionOf(doc.path)?.database;
    openMenu([{ head: 'Run this note\'s queries on' }, ...connections().map((c) => ({ label: (c.database === now ? '✓ ' : '') + c.database.name, hint: [c.database.database, c.where].filter(Boolean).join(', '), run: () => {
      DB.settings.noteDatabases = { ...DB.settings.noteDatabases, [doc.path]: [c.place.id, c.database.id] }; saveDB();
      for (const b of sqlBlocks(doc.view.state.doc.toString())) if (!resultOf(doc.path, b.sql)?.runId && c.database !== now) setResult(doc.path, b.sql, null); // rows of the other one
      redraw(doc);
    } }))], el);
  },
  'nq-add'() { databaseActions['db-new']({ kind: 'database' }); },
  'nq-close'(_d, el) { const { doc, sql } = here(el); setResult(doc.path, sql, null); redraw(doc); },
  'nq-copy'(_d, el) { const { doc, sql } = here(el); copyText(asTabs(resultOf(doc.path, sql))); notify('Rows copied', 'info', 2000); },
  'nq-insert'(_d, el) {
    const { doc, sql } = here(el), r = resultOf(doc.path, sql), { state } = doc.view, block = sqlBlocks(state.doc.toString()).find((b) => b.sql === sql); if (!r?.ok || !block || doc.readOnly) return;
    doc.view.dispatch({ changes: { from: block.to, insert: state.toText(`\n\n${asMarkdown(r)}\n`) }, userEvent: 'input' });
    notify('Added below the query. Undo takes it out again.', 'info', 4000);
  },
  'nq-open'(_d, el) {
    const { doc, sql } = here(el), on = connectionOf(doc.path); if (!on) return null;
    choosePlace(on.place);
    return runQuery({ name: `From ${stem(doc.path)}`, sql, databaseId: on.database.id });
  },
};
