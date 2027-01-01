// Knowledge (views/knowledge.js): keeping what was said in Claude Code's sessions, searching it and reading it.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { openModal } from '../modal.js';
import { knowledge as K, ROWS, sinceOf, wordsIn } from '../knowledge.js';
import { cachedTokenValues } from '../tokens.js';
import { foundHtml, statusHtml } from '../views/knowledge.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { setPage } from './core.js';

const api = (op, args) => window.electronAPI.knowledge(op, args);
const on = () => DB.settings.knowledge.on;
const draw = () => { const el = pageEl('knowledge'); if (!el) return; keepingPlace(el, () => renderPage('knowledge')); if (K.open?.items) K.open.place = markWords(el); };
// Marks the words that were found in the message that is opened → where most of them are together, or null.
function markWords(el) {
  const here = el.querySelector('.kb-here'), { words } = K.open; if (!here || !words?.length) return null;
  const walk = document.createTreeWalker(here, NodeFilter.SHOW_TEXT), nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode);
  const isWord = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}_])`, 'giu'), by = new Map();
  for (const node of nodes) for (const m of [...node.data.matchAll(isWord)].reverse()) { // from the end, so that the places before stay right
    const r = document.createRange(), mark = document.createElement('mark'); r.setStart(node, m.index); r.setEnd(node, m.index + m[0].length); r.surroundContents(mark);
    const block = mark.parentElement, got = by.get(block) || { words: new Set() }; got.words.add(m[0].toLowerCase()); got.mark = mark; by.set(block, got);
  }
  return [...by.values()].reduce((a, b) => (b.words.size > (a?.words.size || 0) ? b : a), null)?.mark || null;
}
const fill = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

async function search() {
  const asked = K.asked = {}, { query, folder, days, rows } = K;
  const r = await api('search', { query, folder, since: sinceOf(days), limit: rows }); if (K.asked !== asked) return;
  if (r.ok) { K.found = r; if (!K.open && on()) fill('kb-found', foundHtml()); } else { K.found = { hits: [] }; K.error = r.error; draw(); }
}
let waiting = null;
const searchSoon = () => { clearTimeout(waiting); waiting = setTimeout(search, 120); };
const searchNow = () => { clearTimeout(waiting); K.rows = ROWS; return search(); };

const takeState = ({ source, sessions, gone, folders, updatedAt, failed }) => { K.state = { source, sessions, gone, folders, updatedAt, failed }; if (K.folder && !folders.some((f) => f.cwd === K.folder)) K.folder = ''; };
async function update() {
  if (K.busy || !on()) return;
  K.busy = { done: 0, total: 0 }; K.error = ''; draw();
  let r; try { r = await api('update', { leaveOut: DB.settings.knowledge.leaveOut, secrets: cachedTokenValues() }); } catch (err) { r = { ok: false, error: err.message }; }
  K.busy = null; if (r.ok) takeState(r); else K.error = `Couldn't update: ${r.error}`;
  draw(); if (on() && showing('knowledge')) await search();
}
async function load() {
  const r = await api('state'); if (r.ok) takeState(r); else K.error = r.error;
  draw();
  if (on()) { await search(); await update(); }
}
async function open(id, message, all = false) {
  const o = K.open = { id, message, words: K.open?.id === id ? K.open.words : wordsIn(K.found, id, message), session: K.open?.id === id ? K.open.session : null, items: null, before: 0, after: 0 }; draw();
  const r = await api('open', { id, message: message ?? 0, all }); if (K.open !== o) return;
  if (!r.ok) { K.open = null; notify(r.error, 'error', 8000); draw(); return; }
  Object.assign(o, { session: r.session, items: r.items, before: r.before, after: r.after }); draw();
  const el = pageEl('knowledge'); if (message === null || !el) return;
  (o.place || el.querySelector('.kb-here'))?.scrollIntoView({ block: 'center' });
}
// Stored data deleted it.
export function knowledgeCleared() { DB.settings.knowledge.on = false; saveDB(); Object.assign(K, { state: null, found: null, open: null, error: '', query: '', folder: '', days: '', rows: ROWS }); draw(); }
async function clear() { const r = await api('clear'); if (!r.ok) { notify(`Not everything was deleted: ${r.error}`, 'error', 9000); return; } knowledgeCleared(); notify('The kept sessions were deleted'); }

export function initKnowledge() {
  window.electronAPI.onKnowledge?.((m) => { if (m.event === 'progress' && K.busy) { K.busy = { done: m.done, total: m.total }; fill('kb-status', statusHtml()); } });
  if (on()) setTimeout(update, 5000); // after the start has settled
}
export function onKnowledgeInput(el) { if (el.id !== 'kb-query') return false; K.query = el.value; K.rows = ROWS; searchSoon(); return true; }
export function onKnowledgeChange(el) {
  if (el.id === 'kb-folder') K.folder = el.value; else if (el.id === 'kb-days') K.days = el.value; else return false;
  searchNow(); return true;
}

export const knowledgeActions = {
  'open-knowledge'() { setPage('knowledge'); return load(); },
  'knowledge-on'() { DB.settings.knowledge.on = true; saveDB(); K.found = null; return update(); },
  'knowledge-update'() { return update(); },
  'knowledge-more'() { K.rows += ROWS; return search(); },
  'knowledge-open'({ id, n }) { return open(id, n === '' || n === undefined ? null : +n); },
  'knowledge-all'() { return open(K.open.id, K.open.message, true); },
  'knowledge-back'() { K.open = null; draw(); },
  async 'knowledge-resume'() { const text = `claude --resume ${K.open.id}`; await copyText(text); notify(`Copied ${text}`); },
  'knowledge-remove'() {
    const { id, session } = K.open;
    openModal({ title: 'Delete this kept copy?', ok: 'Delete', cancel: true, fields: [], hint: `"${session.title}" is deleted here and isn't kept again. ${session.gone ? 'Claude Code no longer has it, so this is the last copy.' : 'Claude Code\'s own file stays.'} This cannot be undone.`,
      onOk: async () => { const r = await api('remove', { id }); if (!r.ok) { notify(r.error, 'error', 8000); return; } takeState(r); K.open = null; draw(); await search(); notify('The kept copy was deleted'); } });
  },
  'knowledge-settings'() {
    const at = DB.settings.knowledge;
    openModal({ title: 'Knowledge settings', ok: 'Save', fields: [
      { key: 'keep', label: 'Keep what is said in Claude Code sessions', type: 'radio', value: 'on', options: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off', hint: 'What was kept stays until you delete it' }] },
      { key: 'leave', label: 'Folders to leave out, one on each line', type: 'textarea', value: at.leaveOut.join('\n'), hint: 'Sessions started in one of these, or in a folder inside it, are not kept from now on. What was kept of them stays.' }],
    danger: { label: 'Turn off and delete all…', run: () => knowledgeActions['knowledge-clear']() },
    onOk: ({ keep, leave }) => { at.on = keep === 'on'; at.leaveOut = [...new Set(leave.split('\n').map((x) => x.trim()).filter(Boolean))]; saveDB(); K.error = ''; draw(); if (at.on) update(); } });
  },
  'knowledge-clear'() {
    const gone = K.state?.gone || 0;
    openModal({ title: 'Delete everything that was kept?', ok: 'Delete', cancel: true, fields: [], onOk: () => { clear(); },
      hint: `${K.state?.sessions || 0} kept sessions are deleted, and nothing new is kept.${gone ? ` Claude Code no longer has ${gone} of them, so those are gone for good.` : ''} Claude Code's own files stay. This cannot be undone.` });
  },
};
