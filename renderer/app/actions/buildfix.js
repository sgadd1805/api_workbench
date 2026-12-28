// "Why did this fail?" on a task that failed: asking Claude, and applying its change once the person says so
// (buildfix.js, views/buildfix.js, main/buildfix.js, main/aijobs.js).
import { notify } from '../../shared/notify.js';
import { isInsideRel, relPath } from '../../shared/paths.js';
import { DB, S, currentPlace, uid, GENERAL } from '../store.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { isDirty } from '../files.js';
import { taskDef, taskInfo, logLines } from '../tasks.js';
import { NEXT, applyEdits, changedFiles, excerpt, fixOf, given, lastRun, questionText, readEdits, showFile, startOver, working } from '../buildfix.js';
import { renderPage } from '../views/index.js';
import { refreshLogView } from '../views/tasks.js';
import { openFile, checkOpen } from './files.js';
import { openSetup, topicAbout } from './chat.js';

const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
const failed = (kind, text) => Object.assign(new Error(text), { kind });
const draw = () => { renderPage('tasks'); refreshLogView(); };
const taskNow = () => { const p = currentPlace(); return p.tasks.find((t) => t.id === (S.tasks.id || p.tasks[0]?.id)) || null; };
const now = () => { const t = taskNow(); return t && { t, info: taskInfo(t.id), fx: fixOf(t.id, taskInfo(t.id)) }; };
const nameOf = (path) => path.split('/').pop();

// Where its code is: the project's folder when the task runs in it, else the task's own.
function placeOf(t) {
  const p = currentPlace(), { cwd } = taskDef(p, t), code = p.codeFolder || '';
  return { cwd, root: code && (cwd === code || isInsideRel(relPath(code, cwd))) ? code : cwd };
}
// Reads the output and the files it names, and takes the secrets out.
async function collect(t, fx) {
  if (fx.output !== null) return;
  const lines = lastRun(logLines(t.id)), { cwd, root } = placeOf(t);
  if (!cwd) throw failed('folder', 'Set the folder of this task\'s code in its settings first');
  if (!lines.length) throw failed('empty', 'There is no output to read. Run the task again.');
  const r = await api().buildFix('find', { root, cwd, lines: lines.map((l) => l.text) }); if (!r.ok) throw failed('files', r.error);
  const read = (await Promise.all(r.files.map(async (f) => ({ f, got: await api().projectFile('read', { path: f.full }) })))).filter(({ got }) => got.ok && got.text !== undefined && !got.readOnly);
  const c = await call('clean', { texts: [t.command, excerpt(lines), ...read.map(({ got }) => got.text)], secrets: cachedTokenValues() }); if (!c.ok) throw failed('clean', c.error);
  const [command, output, ...texts] = c.texts;
  Object.assign(fx, { command, output, files: read.map(({ f, got }, i) => showFile(f, got, texts[i])).filter(Boolean) });
}
async function start() {
  if (!chatOn()) return openSetup();
  const at = now(); if (!at || working(at.fx)) return null;
  const { t, info } = at, fx = at.fx.after || at.fx.state === 'done' ? startOver(t.id, info) : at.fx, id = `fix:${uid()}`, mine = () => fx.id === id && working(fx);
  Object.assign(fx, { id, state: 'reading', view: 'fix', problem: null }); draw();
  try {
    await collect(t, fx); if (!mine()) return null;
    fx.state = 'asking'; draw();
    const files = given(fx), r = await call('job', { id, settings: DB.settings.chat, job: 'fix', text: questionText(fx), secrets: cachedTokenValues() }); if (!mine()) return null;
    if (!r.ok) throw Object.assign(failed(r.kind, r.error), { unsent: r.unsent });
    const edits = readEdits(r.answer.edits, files), test = edits?.length && !t.preflight ? await testOf(t, r.answer.test, fx.files) : null; if (!mine()) return null;
    Object.assign(fx, { state: 'done', title: String(r.answer.title || '').trim(), text: String(r.answer.text || '').trim(), edits: edits || [], unusable: !edits, test });
  } catch (err) { if (!mine()) return null; Object.assign(fx, { state: 'failed', problem: { text: err.message, kind: err.kind || '', unsent: !!err.unsent } }); }
  draw(); return null;
}
// The command that runs one test, made here and not by Claude → { command, type, method } | null
async function testOf(t, test, files) {
  const f = test && files.find((x) => nameOf(x.path).replace(/\.\w+$/, '') === test.type); if (!f) return null;
  const r = await api().buildFix('test', { ...placeOf(t), command: t.command, file: f.path, test }); return r.ok && r.command ? { command: r.command, type: test.type, method: test.method } : null;
}

// ---- applying
const write = (f, text, seen) => api().projectFile('write', { path: f.full, text, bom: f.bom, seen });
// All of it or nothing: when one file can't be written, those before it are put back.
async function apply(fx) {
  const files = changedFiles(fx), open = files.find((f) => isDirty(f.full)); if (open) { notify(`${nameOf(open.path)} has unsaved changes. Save or undo them first.`, 'error'); return false; }
  const done = [], back = async () => { for (const d of done) await write(d, d.was, d.seen); };
  for (const f of files) {
    const text = applyEdits(f.raw, fx.edits.filter((e) => e.file === f.path)), r = await write(f, text, f.seen);
    if (!r.ok || r.changed) { await back(); notify(r.ok ? `${nameOf(f.path)} changed since Claude read it. Ask again.` : `${nameOf(f.path)} couldn't be saved: ${r.error}`, 'error', 8000); return false; }
    done.push({ path: f.path, full: f.full, bom: f.bom, was: f.raw, seen: { mtimeMs: r.mtimeMs, size: r.size } });
  }
  Object.assign(fx, { applied: done, after: NEXT, tries: 'all' }); checkOpen(); return true;
}
async function undo(fx) {
  const open = fx.applied.find((f) => isDirty(f.full)); if (open) return notify(`${nameOf(open.path)} has unsaved changes. Save or undo them first.`, 'error');
  const left = [];
  for (const f of fx.applied) { const r = await write(f, f.was, f.seen); if (!r.ok || r.changed) left.push(f); }
  if (left.length) notify(`${left.map((f) => nameOf(f.path)).join(', ')} changed since, so ${left.length === 1 ? 'it was' : 'they were'} left as ${left.length === 1 ? 'it is' : 'they are'}`, 'error', 8000); else notify('Undone');
  startOver(fx.taskId, taskInfo(fx.taskId)); checkOpen(); return draw();
}
async function runTest(t, fx) {
  const { command, type, method } = fx.test; fx.tries = 'test';
  const res = await api().taskStart({ ...taskDef(currentPlace(), t), command, record: false, snapshots: '', readyUrl: '' });
  if (!res.ok) notify(res.error, 'error', 8000); else notify(`Running ${type}${method ? `.${method}` : ''}`);
}
// The next run belongs to this change too, and the one before it is done with.
const awaitRun = (t, fx) => Object.assign(fx, { run: taskInfo(t.id).startedAt || 0, after: NEXT });
let busy = false; // one click, one change
const once = (fn) => async () => { const at = now(); if (!at || busy) return; busy = true; try { await fn(at); } finally { busy = false; } draw(); };
const runAll = async () => { const { taskActions } = await import('./tasks.js'); await taskActions['task-start'](); };

export const buildFixActions = {
  'bf-start': start,
  'bf-stop'() { const { fx } = now(), { id } = fx; Object.assign(fx, { id: '', state: 'idle' }); call('stop', { id }); draw(); },
  'bf-apply': once(async ({ fx }) => { if (fx.edits.length && !fx.applied) await apply(fx); }),
  'bf-apply-run': once(async ({ t, fx }) => { if (fx.edits.length && !fx.applied && await apply(fx)) await (fx.test ? runTest(t, fx) : runAll()); }),
  'bf-test': once(async ({ t, fx }) => { if (fx.test && fx.applied) { awaitRun(t, fx); await runTest(t, fx); } }),
  'bf-run': once(async ({ t, fx }) => { awaitRun(t, fx); fx.tries = 'all'; await runAll(); }),
  'bf-undo': once(async ({ fx }) => { if (fx.applied) await undo(fx); }),
  'bf-close'() { const at = now(); if (at) { startOver(at.t.id, at.info); draw(); } },
  'bf-open'(d) { const f = now()?.fx.files.find((x) => x.path === d.file); if (f) openFile(f.full, { at: { line: +d.line || 1, col: 1, length: 0 } }); },
  'bf-ask'() {
    const at = now(); if (!at) return null; const { fx } = at, p = currentPlace();
    return topicAbout({ title: fx.title || `${at.t.name} failed`, placeId: p.id === GENERAL ? null : p.id, given: [
      { key: 'output', text: `${fx.command}\n${fx.output}` }, ...(given(fx).length ? [{ key: 'files', text: given(fx).map((f) => `${f.path}\n${f.text}`).join('\n\n') }] : []),
      { key: 'fix', text: `${fx.title}\n${fx.text}${fx.edits.map((e) => `\n${e.file}, lines ${e.from}-${e.to} become:\n${e.code.join('\n')}`).join('')}${fx.applied ? '\nThis change was applied.' : ''}` }] });
  },
  async 'bf-sent'() {
    const at = now(); if (!at) return; const { t, fx } = at; fx.view = fx.view === 'sent' ? 'fix' : 'sent'; draw();
    if (fx.view !== 'sent' || working(fx)) return;
    try { await collect(t, fx); } catch (err) { Object.assign(fx, { state: 'failed', view: 'fix', problem: { text: err.message, kind: err.kind || '', unsent: true } }); } draw();
  },
};
export function onBuildFixChange(el) {
  const path = el.dataset?.fixFile; if (path === undefined) return false;
  const { off } = now().fx; if (el.checked) off.delete(path); else off.add(path);
  draw(); return true;
}
