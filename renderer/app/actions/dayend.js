// The end of the day on the Morning page (dayend.js, views/dayend.js): reading what was done, and Claude's version of it when asked.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, places, uid, GENERAL } from '../store.js';
import { showing } from '../groups.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { baseName } from '../files.js';
import { rally, currentIteration, stateKind, stateWord } from '../rally.js';
import { day, startDay, commitRows, mrRows, storyDayRows, runRows, todoRows, questionText, readAnswer, summaryText, plainText, hasAny } from '../dayend.js';
import { openModal } from '../modal.js';
import { pageEl, renderPage } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { startRally } from './rally.js';
import { openSetup } from './chat.js';

const OLD = 10 * 60_000;
const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
const failed = (r) => Object.assign(new Error(r.error), { kind: r.kind, unsent: r.unsent });
export function rerenderDay() { const el = day.shown && showing('morning') && pageEl('morning'); if (el) keepingPlace(el, () => renderPage('morning')); }
const nameOf = (p) => (p.id === GENERAL ? '' : p.name);

// ---- reading. Each → { rows, problems, none? }
async function readCommits({ from, until }) {
  // The projects' code folders, and in VS Code the ones that are open
  const names = new Map(((await api().openFolders()) || []).map((f) => [f, baseName(f)])), problems = [];
  for (const p of places()) if (p.codeFolder) names.set(p.codeFolder, nameOf(p) || baseName(p.codeFolder));
  if (!names.size) return { rows: [], problems, none: 'commits' };
  const repos = await Promise.all([...names].map(async ([folder, name]) => {
    const r = await api().gitRepo('mine', { folder, since: from, until });
    if (r.ok) return { name: baseName(r.repo), commits: r.commits };
    if (!/not a git repository/i.test(r.error)) problems.push(`${name}: its commits weren't read. ${r.error}`);
    return null;
  }));
  return { rows: commitRows(repos.filter(Boolean)), problems };
}
async function readMrs(span) {
  const s = await api().gitlab('servers'); if (!s.ok) return { rows: [], problems: [s.error] };
  if (!s.servers.length) return { rows: [], problems: [], none: 'mrs' };
  const list = [], problems = [];
  await Promise.all(s.servers.map(async (x) => {
    const host = x.url.replace(/^https?:\/\//, '');
    if (x.unreadable || !x.user) { problems.push(`${host}: ${x.unreadable ? 'its token can\'t be read here. Enter it again on the GitLab page.' : 'it has no token, so it can\'t say which merge requests are yours.'}`); return; }
    const r = await api().gitlab('mine', { server: x.id, since: span.from });
    if (!r.ok) { problems.push(`${host}: ${r.error}`); return; }
    list.push(...r.list.map((m) => ({ ...m, server: x.id }))); if (r.more) problems.push(`${host}: there are more merge requests than could be read.`);
  }));
  return { rows: mrRows(list, span), problems };
}
async function readStories(span) {
  await startRally();
  if (rally.error) return { rows: [], problems: [rally.error] };
  if (!rally.server) return { rows: [], problems: [], none: 'stories' };
  const at = DB.settings.rally; if (!at?.workspace) return { rows: [], problems: [], none: 'choose' };
  const r = await api().rally('items', { server: rally.server.id, workspace: at.workspace.id, team: at.team?.id, iteration: currentIteration(rally.iterations), mine: true });
  if (!r.ok) return { rows: [], problems: [r.error] };
  return { rows: storyDayRows(r, stateKind, stateWord, span), problems: r.more ? ['There are more stories than could be read.'] : [] };
}
// Recorded runs of tasks, and pipelines. A schedule claims its run right before it starts it, which tells its runs from the ones started by hand.
const SOON = 10_000;
async function readRuns(span) {
  const all = places(), tasks = all.flatMap((p) => p.tasks.map((t) => [t.id, { p, name: t.name }])), pipes = all.flatMap((p) => p.pipelines.map((x) => ({ p, x }))), plans = all.flatMap((p) => p.schedules);
  if (!tasks.length && !pipes.length) return { rows: [], problems: [], none: 'runs' };
  const problems = [], tell = (r, what) => { if (!r.ok) problems.push(`${what} weren't read. ${r.error}`); return r.ok ? r.runs : null; };
  const [recorded, scheduled, ...lists] = await Promise.all([api().jobRunList({ taskIds: tasks.map(([id]) => id) }), plans.length ? api().scheduleRuns({ ids: plans.map((s) => s.id), all: true }) : { ok: true, runs: {} },
    ...pipes.map(({ x }) => api().pipelineRunList({ pipelineId: x.id }))]);
  const byPlan = tell(scheduled, 'Scheduled runs') || {}, auto = (kind, id, at) => plans.some((s) => s.kind === kind && s.targetId === id && (byPlan[s.id] || []).some((r) => at >= r.startedAt && at - r.startedAt < SOON));
  const of = (kind, id, name, p, at, state) => ({ kind, id, name, placeId: p.id, where: nameOf(p), at, state, scheduled: auto(kind, id, at) }), known = new Map(tasks);
  const runs = (tell(recorded, 'Runs of tasks') || []).map((r) => { const t = known.get(r.taskId); return of('task', r.taskId, t.name, t.p, Date.parse(r.startedAt), r.state); });
  pipes.forEach(({ p, x }, i) => { for (const r of tell(lists[i], `Runs of ${x.name}`) || []) runs.push(of('pipeline', x.id, x.name, p, r.startedAt, r.state)); });
  return { rows: runRows(runs, span), problems };
}
const READ = { commits: readCommits, mrs: readMrs, stories: readStories, runs: readRuns };

let round = 0;
export async function readDay(only = null) {
  startDay(day.which); const { key } = day, span = { from: day.from, until: day.until }, mine = ++round, parts = Object.keys(READ).filter((k) => !only || only.includes(k));
  if (!only) day.at = Date.now();
  for (const k of parts) day.busy.add(k);
  day.got.todos = { rows: todoRows(DB.todos, span), problems: [] }; rerenderDay();
  await Promise.all(parts.map(async (k) => {
    latest[k] = mine; let got;
    try { got = await READ[k](span); } catch (err) { got = { rows: [], problems: [err.message] }; }
    if (day.key !== key || latest[k] !== mine) return; // another day, or asked again meanwhile
    day.got[k] = got; day.busy.delete(k); rerenderDay();
  }));
}
const latest = {};
const stale = () => startDay(day.which) || Date.now() - day.at > OLD;
export const readDayIfOld = () => { if (!day.busy.size && stale()) readDay(); };
export function showDay(on) { day.shown = on; if (!on) return; const old = stale(); day.got.todos = { rows: todoRows(DB.todos, day), problems: [] }; if (old) readDay(); }

// ---- Claude
async function send() {
  if (day.state === 'asking' || !hasAny()) return null;
  const id = `day:${uid()}`, mine = () => day.id === id; Object.assign(day, { id, state: 'asking', problem: null, sent: null }); rerenderDay();
  try {
    const r = await call('job', { id, settings: DB.settings.chat, job: 'day', text: questionText(), secrets: cachedTokenValues() }); if (!mine()) return null;
    if (!r.ok) throw failed(r);
    Object.assign(day, { text: readAnswer(r.answer), by: 'claude' });
  } catch (err) { if (!mine()) return null; day.problem = { text: err.message, kind: err.kind || '', unsent: !!err.unsent }; } // the text that was there stays
  Object.assign(day, { id: '', state: 'idle' }); rerenderDay(); return null;
}
// What was typed into the summary is only replaced after a yes.
const sure = (ok, run) => (day.by !== 'you' ? run() : openModal({ title: 'Replace your changes?', ok, cancel: true, fields: [], hint: 'The summary shown here is replaced, with what you changed in it.', onOk: run }));
const write = () => (chatOn() ? sure('Write it again', send) : openSetup());
async function showSent() {
  if (day.sent !== null) { day.sent = null; rerenderDay(); return; }
  const r = await call('clean', { texts: [questionText()], secrets: cachedTokenValues() });
  if (r.ok) day.sent = r.texts[0]; else day.problem = { text: r.error, kind: '', unsent: true };
  rerenderDay();
}

export const dayActions = {
  'day-all'(d) { day.all.add(d.part); rerenderDay(); },
  'day-write': write,
  'day-stop'() { const { id } = day; Object.assign(day, { id: '', state: 'idle' }); call('stop', { id }); rerenderDay(); },
  'day-sent': showSent,
  'day-reset'() { sure('Back to the list', () => { Object.assign(day, { text: null, by: '' }); rerenderDay(); }); },
  async 'day-copy'() { await copyText(summaryText()); notify('Copied'); },
};
// While typing, only what depends on it changes: a button drawn anew between press and release would lose the click.
function retouch() {
  const el = pageEl('morning'), off = (action, no) => { const b = el?.querySelector(`[data-action="${action}"]`); if (b) b.disabled = no; };
  off('day-copy', !summaryText().trim()); off('day-write', !hasAny());
}
export function onDayInput(el) {
  if (el.id === 'de-text') { const first = day.by !== 'you'; Object.assign(day, { text: el.value, by: 'you' }); if (first) rerenderDay(); else retouch(); return true; }
  if (el.id !== 'de-own') return false;
  day.own = el.value; if (day.sent !== null) { day.sent = null; rerenderDay(); return true; }
  const text = day.text === null && pageEl('morning')?.querySelector('#de-text'); if (text) text.value = plainText();
  retouch(); return true;
}
export function onDayChange(el) {
  if (el.id === 'de-which') { startDay(el.value); readDay(); return true; }
  if (el.dataset?.dayRow === undefined) return el.id === 'de-text' || el.id === 'de-own';
  day.ticks.set(el.dataset.dayRow, el.checked); day.sent = null; rerenderDay(); return true;
}
