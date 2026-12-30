// A question about a database in plain words: Claude writes the query, the person runs it (askdb.js, views/askdb.js).
import { notify } from '../../shared/notify.js';
import { DB, S, currentPlace, saveDB, uid } from '../store.js';
import { activeVars } from '../vars.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { connectionDef, newQuery } from '../database.js';
import { askOf, canAsk, keyOf, questionText, schemaText, working } from '../askdb.js';
import { renderPage } from '../views/index.js';
import { selectedDb } from '../views/database.js';
import { openSetup } from './chat.js';
import { databaseActions, execute, explain } from './database.js';

const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
const failed = (kind, text) => Object.assign(new Error(text), { kind });
const draw = () => renderPage('database');
const now = () => { const sel = selectedDb(); return sel?.kind === 'database' ? { d: sel.item, a: askOf(sel.item.id) } : null; };
const resultId = (d) => `ask:${d.id}`;

async function known(d, a, id) {
  if (a.known && a.key === keyOf(d)) return a.known;
  const r = await api().dbSchema({ id, connection: connectionDef(currentPlace(), d.id) });
  if (!r.ok) throw failed('database', r.error);
  if (!r.tables.length) throw failed('database', `${r.identity.user} can't read any table in ${r.identity.database}`);
  a.key = keyOf(d); a.known = { tables: r.tables, enums: r.enums, more: r.more, version: r.identity.version }; return a.known;
}
async function ask(question) {
  if (!chatOn()) return openSetup();
  const at = now(); if (!at || working(at.a) || !question.trim()) return null;
  const { d, a } = at, id = `sql:${uid()}`, mine = () => a.id === id && working(a), before = a.sql && !a.wrong ? { question: a.question, sql: a.sql } : null, secrets = cachedTokenValues();
  if (!canAsk(d)) { S.database.settings = true; draw(); return notify('Fill in this connection\'s host, database, schema and user first', 'error'); }
  Object.assign(a, { id, state: 'reading', view: 'ask', problem: null, asking: question.trim(), draft: '' }); if (S.database.result?.for === resultId(d)) S.database.result = null; draw();
  try {
    const k = await known(d, a, id); if (!mine()) return null;
    const tables = schemaText(k, d.schema, `${a.asking} ${before?.question || ''}`); let wrong = null, answer;
    // A query that Postgres refuses goes back once, with what it says.
    for (let go = 0; go < 2; go++) {
      a.state = 'asking'; draw();
      const r = await call('job', { id, settings: DB.settings.chat, job: 'sql', text: questionText({ question: a.asking, tables, version: k.version, before, wrong }), secrets }); if (!mine()) return null;
      if (!r.ok) throw Object.assign(failed(r.kind, r.error), { unsent: r.unsent && !go });
      answer = { title: String(r.answer.title || '').trim().slice(0, 80), sql: String(r.answer.sql || '').trim().replace(/;\s*$/, ''), note: String(r.answer.note || '').trim() }; wrong = null;
      if (!answer.sql) break;
      a.state = 'checking'; draw();
      const c = await api().dbCheck({ id, connection: connectionDef(currentPlace(), d.id), sql: answer.sql }); if (!mine()) return null;
      if (c.ok) break;
      if (!c.wrong) throw failed('database', c.error);
      wrong = { sql: answer.sql, error: c.error };
    }
    Object.assign(a, answer, { state: 'done', question: a.asking, wrong: wrong?.error || '', editing: false });
  } catch (err) { if (!mine()) return null; Object.assign(a, { state: 'failed', draft: a.draft || a.asking, problem: { text: err.message, kind: err.kind || '', unsent: !!err.unsent } }); }
  draw(); return null;
}

export const askDbActions = {
  'ask-send': () => ask(now()?.a.draft || ''),
  'ask-stop'() { const { a } = now(), { id } = a; Object.assign(a, { id: '', state: a.question ? 'done' : 'idle', draft: a.draft || a.asking }); call('stop', { id }); api().dbCancel(id); draw(); },
  'ask-edit'() { const { a } = now(); a.editing = !a.editing; draw(); if (a.editing) document.getElementById('ask-sql')?.focus(); },
  // Only what is on screen, and only when asked: main/db.js runs it read-only.
  async 'ask-run'() {
    const at = now(); if (!at?.a.sql.trim()) return;
    const { d, a } = at, connection = connectionDef(currentPlace(), d.id);
    await execute({ id: resultId(d) }, (id) => api().dbRun({ id, connection, sql: a.sql, vars: activeVars(currentPlace()), limit: S.database.limit }));
  },
  async 'ask-explain'(o) {
    const at = now(); if (!at?.a.sql.trim()) return;
    await explain({ id: resultId(at.d) }, { connection: connectionDef(currentPlace(), at.d.id), sql: at.a.sql, measure: !!o.measure });
  },
  'ask-save'() {
    const { d, a } = now(), p = currentPlace(), q = newQuery({ name: a.title || a.question.slice(0, 60), databaseId: d.id, sql: a.sql });
    p.queries.push(q); saveDB(); notify(`Saved ${q.name}`); return databaseActions['db-select']({ kind: 'query', id: q.id });
  },
  async 'ask-sent'() {
    const { d, a } = now(); a.view = a.view === 'sent' ? 'ask' : 'sent'; draw(); if (a.view !== 'sent' || working(a)) return;
    try { await known(d, a, `names:${uid()}`); } catch (err) { Object.assign(a, { view: 'ask', state: 'failed', problem: { text: err.message, kind: 'database' } }); } draw();
  },
  'ask-refresh'() { const { a } = now(); a.known = null; a.view = 'ask'; return askDbActions['ask-sent'](); },
  'db-settings'(d, el) { S.database.settings = !el?.closest?.('details')?.open; },
};
export function onAskDbInput(el) {
  if (el.id !== 'ask-text' && el.id !== 'ask-sql') return false;
  const at = now(); if (!at) return false;
  if (el.id === 'ask-text') at.a.draft = el.value; else { at.a.sql = el.value; at.a.wrong = ''; }
  return true;
}
export function onAskDbKey(e) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.target?.id !== 'ask-text') return false;
  ask(e.target.value); return true;
}
