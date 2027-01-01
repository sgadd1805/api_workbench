// "Why does it hang?": finds the Java programs on this computer, takes thread dumps of one, and has Claude explain them when asked to
// (hang.js, threads.js, views/hang.js, main/threaddump.js). The program goes on running; nothing in it is changed.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, currentPlace, places, saveDB, uid, GENERAL } from '../store.js';
import { activeVars, resolve } from '../vars.js';
import { actuatorBaseFor } from '../actuator.js';
import { taskDef, taskInfo } from '../tasks.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { scanOptions } from '../logscan.js';
import { showFile } from '../buildfix.js';
import { fullJson, look, readActuator, readDumps, withVirtual } from '../threads.js';
import { APART, TIMES, answerText, given, hangOf, hangTitle, newAi, newTarget, partsOf, programOf, questionText, readAnswer, stackLines, working } from '../hang.js';
import { openModal } from '../modal.js';
import { renderPage, pageEl } from '../views/index.js';
import { renderTabBar } from '../views/editors.js';
import { keepingPlace } from '../views/keep.js';
import { showing } from '../groups.js';
import { setPage } from './core.js';
import { actuatorCall } from './actuator.js';
import { openFile } from './files.js';
import { openSetup, topicAbout } from './chat.js';

const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
const now = () => hangOf(currentPlace().id);
// Stacks that were opened stay open.
function draw() {
  renderTabBar(); // its tab is named after the service
  if (!showing('hang')) return; const el = pageEl('hang'); if (!el) { renderPage('hang'); return; }
  const open = new Set([...el.querySelectorAll('.hang-group[open]')].map((x) => x.dataset.key));
  keepingPlace(el, () => { renderPage('hang'); for (const x of el.querySelectorAll('.hang-group')) if (open.has(x.dataset.key)) x.open = true; });
}
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
// Tried first: the JDK that was chosen, then those of the tasks
const homes = () => [...new Set([DB.settings.jdkHome, ...places().flatMap((p) => p.tasks.map((t) => t.javaHome))].filter(Boolean))];

function leave(h) { h.run = null; if (working(h.ai)) call('stop', { id: h.ai.id }); }
async function readList(h, { silent = false } = {}) {
  const token = h.listing = {}; if (!silent) { h.list = { ...h.list, state: 'reading', error: '' }; draw(); }
  const r = await api().threadDump('list', { homes: homes() }); if (h.listing !== token) return h.list;
  h.list = { state: 'done', error: r.ok ? '' : r.error, kind: r.kind || '', programs: r.programs || [] }; draw(); return h.list;
}
function start(h, target) { leave(h); newTarget(h, target); h.note = ''; return watch(h); }

// Several dumps a few seconds apart: what is at the same place in all of them is stuck.
async function watch(h) {
  const { target } = h, run = h.run = {}, mine = () => h.run === run, dumps = [], raw = []; let hidden = ''; const p = currentPlace(), packages = scanOptions(p).packages;
  if (working(h.ai)) call('stop', { id: h.ai.id });
  Object.assign(h, { error: '', step: 1, ai: newAi() }); draw();
  try {
    for (let i = 0; i < TIMES; i++) {
      if (i) { await wait(APART); if (!mine()) return; h.step = i + 1; draw(); }
      let d, text, problem = '';
      if (target.kind === 'pid') { const r = await api().threadDump('dump', { pid: target.pid, homes: homes(), virtual: !hidden }); if (r.ok) { ({ text } = r); [d] = readDumps(text); if (d) { d.at = r.at; if (r.virtual?.json) { withVirtual(d, r.virtual.json); text += `\n${fullJson(r.virtual.json)}`; } else if (r.virtual) hidden = r.virtual.error; } } problem = r.error; }
      else { const r = await actuatorCall('threaddump', { base: target.base }); if (r.ok) { d = readActuator(r.json, Date.now()); text = JSON.stringify(r.json); } problem = r.error; }
      if (!mine()) return;
      if (!d) { if (dumps.length) break; throw new Error(problem || 'The answer holds no threads.'); }
      dumps.push(d); raw.push(text);
    }
    Object.assign(h, { look: look(dumps, { packages }), raw, hidden, at: dumps.at(-1).at });
  } catch (err) { if (!mine()) return; Object.assign(h, { error: err.message, look: null, raw: [] }); }
  h.run = null; h.step = 0; draw();
}
// A dump from elsewhere. A log can hold several; the last ones of the same program are compared.
function showText(h, text, target, at = 0) {
  const all = readDumps(text); if (!all.length) return notify('No thread dump was found in it. It should have the lines that jstack or jcmd print, starting with "Full thread dump", or what jcmd\'s Thread.dump_to_file wrote.', 'error', 8000);
  const dumps = all.slice(-TIMES), keys = new Set(dumps.at(-1).threads.map((t) => t.key)), near = dumps.filter((d) => d.at && dumps.at(-1).at - d.at < 120_000 && d.threads.filter((t) => keys.has(t.key)).length > d.threads.length / 2);
  leave(h); newTarget(h, target); h.note = '';
  Object.assign(h, { look: look(near.length ? near : dumps.slice(-1), { packages: scanOptions(currentPlace()).packages }), raw: [text], hidden: '', at: dumps.at(-1).at || at }); return draw();
}

// ---- its code
// The folders to look for its code in: its task's, then the project's
function codeOf(h) {
  const at = h.target?.task && places().flatMap((p) => p.tasks.map((t) => ({ p, t }))).find((x) => x.t.id === h.target.task);
  return [...new Set([at && (taskInfo(at.t.id).cwd || taskDef(at.p, at.t).cwd), at?.p.codeFolder, currentPlace().codeFolder].filter(Boolean))];
}
async function filesFor(h, lines) {
  let error = '';
  for (const root of codeOf(h)) { const r = await api().buildFix('find', { root, cwd: root, lines }); if (!r.ok) { error ||= r.error; continue; } const files = r.files.filter((f) => f.lines.length); if (files.length) return { files, error: '' }; }
  return { files: [], error };
}
async function openFrame(h, text) {
  if (!codeOf(h).length) return notify('To open its code, set the project\'s code folder, or the folder of its task.', 'error', 7000);
  const { files: [f], error } = await filesFor(h, [`at ${text}`]); if (!f) return notify(error || 'This file wasn\'t found in the code folder.', 'error', 6000);
  return openFile(f.full, { at: { line: f.lines[0] || 1, col: 1, length: 0 } });
}

// ---- Claude
async function collect(h) {
  const { ai } = h; if (ai.parts) return;
  const { files } = await filesFor(h, stackLines(h.look)), read = (await Promise.all(files.map(async (f) => ({ f, got: await api().projectFile('read', { path: f.full }) })))).filter(({ got }) => got.ok && got.text !== undefined);
  const parts = partsOf(h, []), r = await call('clean', { texts: [...parts.map((x) => x.text), ...read.map(({ got }) => got.text)], secrets: cachedTokenValues() });
  if (!r.ok) throw Object.assign(new Error(r.error), { kind: 'clean' });
  const shown = read.map(({ f, got }, i) => showFile(f, got, r.texts[parts.length + i])).filter(Boolean), all = partsOf(h, shown);
  Object.assign(ai, { files: shown, parts: all.map((x, i) => (i < parts.length ? { ...x, text: r.texts[i] } : x)) });
}
const fail = (ai, err) => Object.assign(ai, { state: 'failed', view: 'answer', problem: { text: err.message, kind: err.kind || '', unsent: err.unsent !== false } });
async function explain() {
  if (!chatOn()) return openSetup();
  const h = now(), { ai } = h; if (!h.look || h.run || working(ai)) return null;
  const id = `hang:${uid()}`, mine = () => h.ai === ai && ai.id === id; Object.assign(ai, { id, state: 'reading', view: 'answer', problem: null }); draw();
  try {
    await collect(h); if (!mine()) return null; ai.state = 'asking'; draw();
    const files = ai.files.filter((f) => !ai.off.has(`file:${f.path}`)), r = await call('job', { id, settings: DB.settings.chat, job: 'hang', text: questionText(ai), secrets: cachedTokenValues() }); if (!mine()) return null;
    if (!r.ok) throw Object.assign(new Error(r.error), { kind: r.kind, unsent: !!r.unsent });
    Object.assign(ai, { state: 'done', answer: readAnswer(r.answer, files) });
  } catch (err) { if (!mine()) return null; fail(ai, err); }
  draw(); return null;
}

function defaultBase(p) {
  if (S.actuator.projectId === p.id && S.actuator.base) return S.actuator.base;
  const base = activeVars(p).baseUrl; return p.actuatorBase || (base && actuatorBaseFor(resolve(base, activeVars(p)))) || '';
}
const fileName = (h) => `threads-${(h.target.name || 'java').replace(/[^\w.-]+/g, '-')}-${new Date(h.at || Date.now()).toISOString().slice(0, 19).replace(/:/g, '-')}`;
export const hangActions = {
  'open-hang'() { const p = currentPlace(), h = now(); h.base ||= defaultBase(p); setPage('hang'); return h.target ? null : readList(h); },
  // From a running task
  async 'hang-task'(d) {
    const p = currentPlace(), h = now(), t = p.tasks.find((x) => x.id === (d.id || S.tasks.id || p.tasks[0]?.id)); if (!t) return null;
    leave(h); newTarget(h, null); h.note = ''; h.base ||= defaultBase(p); setPage('hang');
    const l = await readList(h); if (h.target || !showing('hang')) return null;
    const own = programOf(l.programs, t.id); if (own) return start(h, { kind: 'pid', pid: own.pid, name: t.name, task: t.id });
    if (!l.error) { h.note = `It can't be told for sure which program belongs to ${t.name}. Choose it below.`; h.wanted = t.id; draw(); }
    return null;
  },
  'hang-list'() { const h = now(); leave(h); newTarget(h, null); return readList(h); },
  'hang-tools'() { const h = now(); h.tools = !h.tools; draw(); },
  'hang-pid'(d) {
    const h = now(), x = h.list.programs.find((y) => y.pid === +d.pid); if (!x) return null;
    const task = x.task || (h.note && h.wanted) || '', t = task && places().flatMap((p) => p.tasks).find((y) => y.id === task);
    return start(h, { kind: 'pid', pid: x.pid, name: t?.name || x.name, task });
  },
  'hang-actuator'() { const h = now(), base = h.base.trim(); if (!base) return notify('Enter the Actuator address', 'error'); let name = base; try { name = new URL(resolve(base, activeVars(currentPlace()))).host; } catch { /* shown as it was typed */ } return start(h, { kind: 'actuator', base, name, task: '' }); },
  async 'hang-file'() { const h = now(), file = await api().pickFile({}); if (!file) return null; const r = await api().threadDump('open', { path: file }); return r.ok ? showText(h, r.text, { kind: 'file', name: r.name, task: '' }, r.at) : notify(r.error, 'error', 7000); },
  'hang-paste'() { const h = now(); openModal({ title: 'Paste a thread dump', ok: 'Look at it', fields: [{ key: 'text', label: 'What jstack or jcmd printed', type: 'textarea' }], onOk: (v) => { showText(h, v.text || '', { kind: 'paste', name: 'a pasted dump', task: '' }); } }); },
  async 'hang-jdk'() { const f = await api().pickFolder(); if (!f) return null; DB.settings.jdkHome = f; saveDB(); return readList(now()); },
  'hang-again'() { const h = now(); return h.target && !h.run ? watch(h) : null; },
  'hang-stop'() { const h = now(); leave(h); h.step = 0; if (!h.look) { newTarget(h, null); return readList(h); } return draw(); },
  async 'hang-save'() { const h = now(); if (!h.raw.length) return; const json = h.target.kind === 'actuator', r = await api().saveTextFile(`${fileName(h)}.${json ? 'json' : 'txt'}`, json ? h.raw.at(-1) : h.raw.join('\n')); if (r.ok) notify(`Saved ${r.filePath}`); else if (r.error) notify(r.error, 'error'); },
  'hang-frame': (d) => openFrame(now(), d.frame),
  'hang-idle'() { const h = now(); h.idle = !h.idle; draw(); },
  // ---- Claude
  'hang-explain': explain,
  'hang-explain-again'() { const { ai } = now(); Object.assign(ai, { state: 'idle', answer: null }); return explain(); },
  'hang-explain-stop'() { const { ai } = now(), { id } = ai; Object.assign(ai, { id: '', state: 'idle' }); call('stop', { id }); draw(); },
  async 'hang-sent'() { const h = now(), { ai } = h; ai.view = ai.view === 'sent' ? 'answer' : 'sent'; draw(); if (ai.view !== 'sent' || ai.parts) return; try { await collect(h); } catch (err) { fail(ai, err); } draw(); },
  'hang-place'() { const x = now().ai.answer?.place; return x ? openFile(x.full, { at: { line: x.line, col: 1, length: 0 } }) : null; },
  async 'hang-copy'() { const h = now(); await copyText(answerText(h, h.ai.answer)); notify('Copied'); },
  'hang-ask'() { const h = now(), { ai } = h; return topicAbout({ title: ai.answer?.title || hangTitle(h.place), placeId: h.place === GENERAL ? null : h.place, given: [...given(ai).map((x) => ({ key: x.key, text: `${x.title}\n${x.text}` })), { key: 'hang', text: answerText(h, ai.answer) }] }); },
};
export function onHangInput(el) {
  const h = now();
  if (el.id === 'hang-base') { h.base = el.value; return true; }
  if (el.id !== 'hang-filter') return false;
  h.filter = el.value; const at = el.selectionStart; draw(); const again = document.getElementById('hang-filter'); again?.focus(); again?.setSelectionRange(at, at);
  return true;
}
export function onHangChange(el) {
  const key = el.dataset?.hangPart; if (key === undefined) return false;
  const { off } = now().ai; if (el.checked) off.delete(key); else off.add(key); draw(); return true;
}
