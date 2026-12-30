// The question box above a connection's settings, Claude's query and its rows (actions/askdb.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S } from '../store.js';
import { chatOn, modelName, offlineHint, wayName } from '../chats.js';
import { askOf, keyOf, schemaText, working } from '../askdb.js';
import { btn, plural } from './gitpage.js';

const STEP = { reading: 'Reading the names of the tables…', asking: 'Claude is writing a query…', checking: 'Asking Postgres whether it can run…' };

// d: the connection; parts of the page that calls it: { busy, identityLine, errorLine, rowsTable, planHtml }
export function askDbHtml(d, { busy, identityLine, errorLine, rowsTable, planHtml }) {
  if (!chatOn()) return '';
  const a = askOf(d.id), st = S.database, r = st.result?.for === `ask:${d.id}` ? st.result : null, on = working(a);
  const box = `<div class="ai-box"><textarea id="ask-text" rows="1" placeholder="${a.sql ? 'Ask another question, or change this one…' : 'Ask this database a question…'}" aria-label="Question about this database" ${on ? 'disabled' : ''}>${esc(a.draft)}</textarea>
    ${on ? `<button class="ai-send" data-action="ask-stop" title="Stop" aria-label="Stop">${icon('stop')}</button>` : `<button class="ai-send" data-action="ask-send" title="Ask (Enter)" aria-label="Ask">${icon('send')}</button>`}</div>`;
  const lock = `<div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}. Claude gets the names of tables and columns, not their rows.</span><span class="grow"></span><button class="link-btn" data-action="ask-sent">${a.view === 'sent' ? 'Back' : 'See what\'s sent'}</button></div>`;
  const card = (inner) => `<section class="ai-card ask-card" aria-label="Claude's query"><div class="ai-log">${inner}</div></section>`;
  let body = '';
  if (a.view === 'sent') {
    const k = a.key === keyOf(d) && a.known, text = k && schemaText(k, d.schema, a.draft || a.question);
    body = card(`<h4>What Claude is sent</h4><p class="hint">Your question, the query before it, and this list. When Postgres refuses Claude's query, its message too. No rows.</p>${k ? `<pre>${esc(text)}</pre><div class="ai-row"><span class="hint grow">${plural(k.tables.length, 'table')} that ${esc(d.user)} can read</span>${btn('ask-refresh', 'Read the names again', 'After tables were added or changed')}</div>` : '<p class="hint" role="status">Reading…</p>'}`);
  } else if (on) body = card(`<div class="ai-row">${icon('chat', { size: 16 })}<b class="grow">${esc(a.asking)}</b></div><div class="hint" role="status">${STEP[a.state]}</div>`);
  else if (a.state === 'failed') body = card(`<div class="ai-row">${icon('warning', { size: 16 })}<b>Claude didn't write a query</b></div><div>${esc(a.problem.text)}${/[.!?]$/.test(a.problem.text) ? '' : '.'}${offlineHint(a.problem.kind)}${a.problem.unsent ? ' Nothing was sent.' : ''}</div><div class="ai-row">${btn('ask-send', 'Try again', '', { cls: 'btn-primary' })}${a.problem.kind === 'database' ? '' : btn('chat-setup', 'Chat settings')}</div>`);
  else if (a.state === 'done') {
    const head = `<div class="ai-row">${icon('chat', { size: 16 })}<b class="grow">${esc(a.question)}</b></div>`, note = a.note ? `<div>${esc(a.note)}</div>` : '';
    body = card(!a.sql && !a.editing ? `${head}${note || '<div>These tables can\'t answer that.</div>'}` : `${head}${a.editing ? `<textarea id="ask-sql" class="mono db-sql" rows="${Math.min(16, a.sql.split('\n').length + 1)}" spellcheck="false" aria-label="Query">${esc(a.sql)}</textarea>` : `<pre class="ask-sql">${esc(a.sql)}</pre>`}${note}
      ${a.wrong ? `<div class="warn-text">This can't run: ${esc(a.wrong)}</div>` : ''}
      <div class="ai-row">${st.runId ? busy(st.doing) : `${btn('ask-run', `${icon('play')} Run`, '', { cls: 'btn-primary' })}${btn('ask-edit', a.editing ? 'Done editing' : 'Edit')}${btn('ask-explain', 'Why is it slow?', 'Shows how Postgres would run it, and which index might help. Doesn\'t run it, and Claude isn\'t sent it.')}${btn('ask-save', 'Save query', 'Keep it under Queries')}`}<span class="grow"></span><span class="hint">Read-only. It can't change the database.</span></div>`);
  }
  const rows = !r || a.view === 'sent' ? '' : r.plan ? planHtml(r, { action: 'ask-explain', identityLine, busy: !!st.runId }) : r.ok ? `${rowsTable(r)}<p class="${r.truncated ? 'warn-text' : 'hint'}">${r.truncated ? `⚠ Only the first ${plural(r.rows.length, 'row')}: there are more` : plural(r.rows.length, 'row')} in ${r.ms} ms. Claude isn't sent these.</p>${identityLine(r.identity)}` : errorLine(r.error);
  return `<div class="ask-db">${box}${body}${rows}${lock}</div>`;
}
