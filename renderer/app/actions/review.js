// Asking Claude to review what the Compare branches page compares (review.js, views/review.js, main/aijobs.js).
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, currentProject, uid } from '../store.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { ALL, AROUND, EACH, given, nextNote, readNotes, reviewFiles, reviewOf, reviewText, working, worthReading } from '../review.js';
import { branchState } from '../branches.js';
import { openBranchFile, rerenderBranches, sideArgs } from './branches.js';
import { openSetup, topicAbout } from './chat.js';

const now = () => branchState(currentProject()?.codeFolder || '');
const call = (op, args) => window.electronAPI.claudeChat(op, args);
const sideName = (s) => (s.kind === 'commit' ? s.name.slice(0, 7) : s.name);
const failed = (kind, text) => Object.assign(new Error(text), { kind });

// The changed lines between two commits, without the secrets → { files, skipped } as reviewFiles() gives them. a, b: as main/gitcompare.js takes them
export async function readChanges({ folder, a, b, result, spaces = true }) {
  const { from, to, files } = result, wanted = worthReading(files);
  const r = wanted.length ? await window.electronAPI.gitRepo('comparePatches', { folder, a, b, from, to, files: wanted.map((f) => ({ path: f.path, from: f.from || '' })), spaces, each: EACH, all: ALL, around: AROUND }) : { ok: true, patches: [] };
  if (!r.ok) throw failed('git', `The changes couldn't be read: ${r.error}`);
  return reviewFiles(files, r.patches, async (texts) => { const c = await call('clean', { texts, secrets: cachedTokenValues() }); if (!c.ok) throw failed('clean', c.error); return c.texts; });
}
// Once for each state of the branches.
async function collect(st, rv) {
  const { from, to } = st.result; if (rv.files && rv.from === from && rv.to === to) return;
  Object.assign(rv, await readChanges({ folder: st.folder, a: sideArgs(st.a), b: sideArgs(st.b), result: st.result, spaces: st.spaces }), { from, to });
}
async function start(st) {
  if (!chatOn()) return openSetup();
  const rv = reviewOf(st); if (working(rv) || !st.result) return null;
  const id = `review:${uid()}`, mine = () => rv.id === id && working(rv);
  Object.assign(rv, { id, state: 'reading', view: 'notes', problem: null }); rerenderBranches();
  try {
    await collect(st, rv); if (!mine()) return null;
    if (!given(rv).length) throw failed('empty', 'There is nothing to read in these changes');
    rv.state = 'asking'; rerenderBranches();
    const files = given(rv), text = reviewText(rv, { a: sideName(st.a), b: sideName(st.b) });
    const r = await call('job', { id, settings: DB.settings.chat, job: 'review', text, secrets: cachedTokenValues() }); if (!mine()) return null;
    if (!r.ok) throw Object.assign(failed(r.kind, r.error), { unsent: r.unsent });
    Object.assign(rv, { state: 'done', summary: String(r.answer.summary || '').trim(), notes: readNotes(r.answer, files), read: { from: rv.from, to: rv.to, files: files.length, lines: files.reduce((n, f) => n + f.lines, 0) }, at: null, dismissed: false });
  } catch (err) { if (!mine()) return null; Object.assign(rv, { state: 'failed', problem: { text: err.message, kind: err.kind || '', unsent: !!err.unsent } }); }
  rerenderBranches(); return null;
}
async function goTo(st, rv, n) {
  rv.at = n.id; rv.view = 'notes';
  const f = st.result?.files.find((x) => x.path === n.file); if (!f) return notify(`${n.file} is no longer among the changes`);
  if (st.diff?.file !== n.file || !st.diff.patch) await openBranchFile(st, f); else rerenderBranches();
  const el = document.querySelector(`[data-note="${n.id}"]`); el?.scrollIntoView({ block: 'center' }); el?.focus({ preventScroll: true }); return null;
}
const note = (fn) => (d) => { const st = now(), rv = reviewOf(st), n = rv.notes.find((x) => x.id === d.id); return n ? fn(n, rv, st) : null; };

export const reviewActions = {
  'rv-start': () => start(now()),
  'rv-stop'() { const rv = reviewOf(now()), { id } = rv; Object.assign(rv, { id: '', state: rv.read ? 'done' : 'idle' }); call('stop', { id }); rerenderBranches(); },
  'rv-next'() { const st = now(), rv = reviewOf(st), n = nextNote(rv); return n && goTo(st, rv, n); },
  'rv-fix': note((n) => { n.open = !n.open; rerenderBranches(); }),
  'rv-copy': note(async (n) => { await copyText(n.fix.code.join('\n')); notify('Copied'); }),
  'rv-dismiss': note((n, rv) => { rv.notes = rv.notes.filter((x) => x !== n); rv.dismissed = true; rerenderBranches(); }),
  // A topic of its own, which knows the note and the file it is about.
  'rv-ask': note((n, rv) => {
    const f = rv.files?.find((x) => x.path === n.file);
    topicAbout({ title: n.title, placeId: currentProject()?.id || null, given: [{ key: 'note', text: `${n.file}${n.line ? `, ${n.side === 'old' ? 'removed line' : 'line'} ${n.line}` : ''}: ${n.title} ${n.text}${n.fix ? `\nSuggested in place of lines ${n.fix.from}-${n.fix.to}:\n${n.fix.code.join('\n')}` : ''}` }, ...(f ? [{ key: 'changes', text: `${f.path}\n${f.text}` }] : [])] });
  }),
  async 'rv-sent'() {
    const st = now(), rv = reviewOf(st); rv.view = rv.view === 'sent' ? 'notes' : 'sent'; rerenderBranches();
    if (rv.view !== 'sent' || working(rv)) return;
    try { await collect(st, rv); } catch (err) { rv.problem = { text: err.message, kind: err.kind || '' }; } rerenderBranches();
  },
};
export function onReviewChange(el) {
  const path = el.dataset?.reviewFile; if (path === undefined) return false;
  const { off } = reviewOf(now()); if (el.checked) off.delete(path); else off.add(path);
  rerenderBranches(); return true;
}
