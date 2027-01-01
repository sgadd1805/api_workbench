// Checking a branch against a Rally ticket's acceptance criteria (storycheck.js, views/storycheck.js, main/aijobs.js). Rally is only read.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, saveDB, uid, viewOpen } from '../store.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { rally, codeFolderFor } from '../rally.js';
import { given } from '../review.js';
import { branchKey, checkOf, chosen, mergeQuestion, openPoints, questionFor, readPoints, sidesFor, ticketText, working } from '../storycheck.js';
import { addTodo } from '../todos.js';
import { renderSideView } from '../views/activity.js';
import { readChanges } from './review.js';
import { readCode, rerenderRally } from './rally.js';
import { openFile } from './files.js';
import { openSetup } from './chat.js';

// What the ticket's path knows (actions/storypath.js): how the tests went, and how to open its last step
let pathFact = () => '', toMerge = () => {};
export const bindPath = (x) => { pathFact = x.testsFact; toMerge = x.toMerge; };

const call = (op, args) => window.electronAPI.claudeChat(op, args);
export const failed = (kind, text, unsent = true) => Object.assign(new Error(text), { kind, unsent });
export const problemOf = (err) => ({ text: err.message, kind: err.kind || '', unsent: !!err.unsent });
function now() {
  const o = rally.open, folder = codeFolderFor(); if (!o?.item || !folder) return null;
  return { o, folder, ch: checkOf(folder, o.id) };
}

// Reads the ticket and the branch as they are now, and takes the secrets out. → the two sides, as they were compared
export async function collect({ o, folder, ch }) {
  await readCode(o);
  if (!o.refs) throw failed('git', 'This folder has no Git repository to compare in');
  const sides = sidesFor(o.refs, o.id), branch = chosen(ch, sides), { main } = sides;
  if (!main) throw failed('git', 'There is no main branch to compare with');
  if (!branch) throw failed('git', `${main.name} is the only branch. Make one for this ticket first`);
  const ref = (s) => ({ folder, ref: { kind: s.kind, name: s.name } }), result = await window.electronAPI.gitRepo('compareBranches', { folder, a: ref(main), b: ref(branch), since: true, spaces: true });
  if (!result.ok) throw failed('git', result.error);
  const key = [branchKey(branch), result.from, result.to, ticketText(o.item)].join('\n');
  if (ch.key !== key) {
    const got = await readChanges({ folder, a: ref(main), b: ref(branch), result });
    const c = await call('clean', { texts: [ticketText(o.item)], secrets: cachedTokenValues() }); if (!c.ok) throw failed('clean', c.error);
    Object.assign(ch, got, { story: c.texts[0], key });
  }
  return { main, branch, from: result.from, to: result.to, ticket: ticketText(o.item) };
}
export async function ask(ch, id, job, text) {
  const r = await call('job', { id, settings: DB.settings.chat, job, text, secrets: cachedTokenValues() });
  if (!r.ok) throw failed(r.kind, r.error, r.unsent);
  return r.answer;
}

async function start() {
  if (!chatOn()) return openSetup();
  const at = now(); if (!at || working(at.ch)) return null;
  const { ch } = at, id = `story:${uid()}`, mine = () => ch.id === id;
  Object.assign(ch, { id, state: 'reading', view: 'points', problem: null }); rerenderRally();
  try {
    const got = await collect(at); if (!mine()) return null;
    const files = given(ch); if (!files.length) throw failed('empty', `${got.branch.name} has no changes to read that ${got.main.name} doesn't have. Only what you have committed counts`);
    ch.state = 'asking'; rerenderRally();
    const asked = questionFor(ch, { branch: got.branch.name, main: got.main.name }), answer = await ask(ch, id, 'story', asked); if (!mine()) return null;
    Object.assign(ch, { state: 'done', points: readPoints(answer, files), read: { ...got, files: files.length, asked }, added: null }); // a description that was written stays: it may have been changed by hand
  } catch (err) { if (!mine()) return null; Object.assign(ch, { state: 'failed', problem: problemOf(err) }); }
  rerenderRally(); return null;
}
// The description is written from the same lines that were checked.
async function describe() {
  const was = now()?.ch.merge || null;
  const at = now(); if (!at || working(at.ch) || !at.ch.read) return null;
  const { ch } = at, id = `merge:${uid()}`, merge = { state: 'asking', title: '', text: '', was }; Object.assign(ch, { id, merge, problem: null }); rerenderRally();
  try {
    const answer = await ask(ch, id, 'merge', mergeQuestion(ch, pathFact())); if (ch.merge !== merge) return null;
    Object.assign(merge, { state: 'done', title: String(answer.title || '').trim(), text: String(answer.text || '').trim() });
  } catch (err) { if (ch.merge !== merge) return null; Object.assign(ch, { merge: was, problem: problemOf(err) }); }
  rerenderRally(); return null;
}
const copy = async (text) => { await copyText(text); notify('Copied'); };

export const storyCheckActions = {
  'story-check': start,
  'story-stop'() {
    const at = now(); if (!at) return; const { ch } = at, { id } = ch;
    if (ch.merge?.state === 'asking') Object.assign(ch, { id: '', merge: ch.merge.was }); else Object.assign(ch, { id: '', state: ch.read ? 'done' : 'idle' });
    call('stop', { id }); rerenderRally();
  },
  async 'story-sent'() {
    const at = now(); if (!at) return; const { ch } = at; ch.view = ch.view === 'sent' ? 'points' : 'sent'; ch.problem = null; rerenderRally();
    if (ch.view !== 'sent' || working(ch)) return;
    if (!ch.files) try { await collect(at); } catch (err) { ch.problem = problemOf(err); }
    rerenderRally();
  },
  'story-open'(d) {
    const at = now(), p = at?.ch.points[+d.i]?.places[+d.n]; if (!p) return null;
    return openFile(`${at.o.refs?.repo || at.folder}/${p.file}`, { at: { line: p.line || 1, col: 1, length: 0 } });
  },
  'story-todos'() {
    const at = now(); if (!at || at.ch.added !== null) return; const { ch, o } = at, list = openPoints(ch);
    for (const p of [...list].reverse()) addTodo(p.todo || p.title, [o.id]); // each goes on top
    ch.added = list.length; saveDB(); rerenderRally(); if (viewOpen('todos')) renderSideView();
  },
  'story-merge'() { toMerge(); return describe(); },
  'story-copy-title'() { return copy(now().ch.merge.title); },
  'story-copy-text'() { return copy(now().ch.merge.text); },
};
export function onStoryCheckChange(el) {
  const file = el.dataset?.storyFile; if (file === undefined) return false;
  const at = now(); if (!at) return true; const { ch } = at;
  if (el.checked) ch.off.delete(file); else ch.off.add(file);
  rerenderRally(); return true;
}
