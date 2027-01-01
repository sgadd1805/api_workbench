// The end of the day on the Morning page: what you did that day in every project and without one, as a text to paste into a standup.
// It reads your commits, your merge requests, your Rally stories, recorded runs and ticked to-dos (reading: actions/dayend.js; drawing:
// views/dayend.js). The text is there without Claude; Claude rewrites it only when asked (JOBS.day in main/aijobs.js). No DOM here.
//
// Row: { key, part, group: 'done' | 'going' | 'blocked', text: its line in the summary, title, below, at, on: ticked at first, act?: { action, data } }
import { dayOf } from './morning.js';

export const PARTS = [['commits', 'Commits'], ['mrs', 'Merge requests'], ['stories', 'Stories'], ['runs', 'Runs'], ['todos', 'To-dos done']];
export const GROUPS = [['done', 'Done'], ['going', 'In progress'], ['blocked', 'Blocked']];

export const day = {
  shown: false,          // the page shows the end of the day instead of the morning
  which: 'today',        // or 'before': the last working day
  key: '', from: 0, until: 0, at: 0, busy: new Set(),
  got: {},               // part → { rows, problems: [text], none: nothing is connected or set up to read it from }
  ticks: new Map(),      // row key → ticked or not, where it was changed by hand
  own: '',               // what the app can't know, typed by hand
  text: null, by: '',    // the summary once it was edited ('you') or written by Claude ('claude'); null: made from the ticked rows
  id: '', state: 'idle', // 'idle' | 'asking'
  problem: null, sent: null, // sent: the text as Claude is given it, without secrets, while that is shown
  all: new Set(),
};

// → { from, until }. The last working day goes on until today began, so on a Monday it holds the weekend too.
export function daySpan(which, now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0); const today = d.getTime();
  if (which === 'today') { d.setDate(d.getDate() + 1); return { from: today, until: d.getTime() }; }
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6);
  return { from: d.getTime(), until: today };
}
export function dayName(which, now = Date.now()) {
  if (which === 'today') return 'Today';
  const { from } = daySpan(which, now), y = new Date(now); y.setDate(y.getDate() - 1);
  const name = (t) => new Date(t).toLocaleDateString([], { weekday: 'long' });
  return dayOf(from) === dayOf(y) ? 'Yesterday' : `${name(from)} to ${name(y)}`;
}
// Another day, or midnight has passed: nothing of the old one stays.
export function startDay(which, now = Date.now(), d = day) {
  const span = daySpan(which, now), key = `${which} ${dayOf(span.from)}`; if (d.key === key) return false;
  Object.assign(d, { which, key, ...span, at: 0, busy: new Set(), got: {}, ticks: new Map(), own: '', text: null, by: '', id: '', state: 'idle', problem: null, sent: null, all: new Set() }); return true;
}
const within = (t, { from, until }) => t >= from && t < until;

// ---- what was read → rows

const TICKET = /(?<![A-Za-z\d])(?:US|DE|TA)\d+(?![A-Za-z\d])/i;
// repos: [{ name, folder, placeId, commits: [{ hash, subject, branch, date, merge }] }]. A commit that is in two clones, or was copied to another
// branch (a rebase, a cherry-pick), counts once.
export function commitRows(repos) {
  const seen = new Set(), out = [];
  for (const r of repos) for (const c of r.commits) {
    const twin = `${c.date} ${c.subject}`; if (c.merge || seen.has(twin)) continue; seen.add(twin);
    const id = TICKET.exec(c.subject) ? '' : TICKET.exec(c.branch)?.[0].toUpperCase() || '';
    out.push({ key: `commit ${c.hash}`, part: 'commits', group: 'done', text: `${id ? `${id}: ` : ''}${c.subject} (${r.name})`, title: c.subject, below: [r.name, c.branch].filter(Boolean).join(', '), at: Date.parse(c.date), on: true });
  }
  return out.sort((a, b) => b.at - a.at);
}
// The merge requests you opened that changed since the day began. One that is only still open isn't ticked: a comment of someone else changes it too.
export function mrRows(list, span) {
  return list.flatMap((m) => {
    const did = (t) => !!t && within(Date.parse(t), span), opened = did(m.created), merged = did(m.merged), closed = did(m.closed) && !m.merged;
    const word = merged ? (opened ? 'Opened and merged' : 'Merged') : closed ? 'Closed' : opened ? 'Opened' : '';
    if (!word && (m.state !== 'opened' || !did(m.updated))) return [];
    const title = m.title.replace(/^(draft|wip):\s*/i, ''), name = `!${m.iid} ${title} (${m.path})`;
    return [{ key: `mr ${m.server} ${m.path} ${m.iid}`, part: 'mrs', group: word ? 'done' : 'going', text: word ? `${word} ${name}` : `Merge request ${name}`, title, below: `${m.path} !${m.iid}`, tag: word || (m.draft ? 'Draft' : 'Still open'), at: Date.parse(merged ? m.merged : closed ? m.closed : opened ? m.created : m.updated), on: !!word, url: m.url }];
  }).sort((a, b) => b.on - a.on || b.at - a.at);
}
// Finished ones count when they changed since the day began; blocked and started ones always. Rally doesn't say what changed, nor by whom.
export function storyDayRows({ stories, defects, tasks }, kindOf, wordOf, { from }) {
  const own = [...stories, ...defects], ids = new Set(own.map((x) => x.id)), order = { done: 0, going: 1, blocked: 2 };
  return [...own, ...tasks.filter((t) => !ids.has(t.parent?.id))].flatMap((x) => {
    const kind = kindOf(x), at = Date.parse(x.updated) || 0; if (kind === 'new' || (kind === 'done' && at < from)) return [];
    return [{ key: `story ${x.id}`, part: 'stories', group: kind, text: `${x.id} ${x.name}${kind === 'done' ? ` (${wordOf(x.state).toLowerCase()})` : ''}`, title: x.name, id: x.id, tag: kind === 'blocked' ? 'Blocked' : wordOf(x.state), at, on: true }];
  }).sort((a, b) => order[a.group] - order[b.group]);
}
const ENDS = { finished: 'passed', passed: 'passed', failed: 'failed', stopped: 'stopped', interrupted: 'was cut off', running: 'is still running' };
// runs: [{ kind: 'task' | 'pipeline', id, name, placeId, where, at, state, scheduled }] → one row for each task or pipeline. What only its schedule started isn't ticked.
export function runRows(runs, span) {
  const by = new Map();
  for (const r of runs) if (within(r.at, span)) { const k = `${r.kind} ${r.id}`; by.set(k, [...(by.get(k) || []), r]); }
  return [...by].map(([key, all]) => {
    all.sort((a, b) => b.at - a.at); const [last] = all, n = all.length, end = ENDS[last.state] || last.state, bad = all.filter((r) => r.state === 'failed').length, auto = all.every((r) => r.scheduled);
    const told = n === 1 ? end : `${n} runs, the last ${end}`;
    return { key: `run ${key}`, part: 'runs', group: 'done', text: `Ran ${last.name}: ${told}${last.where ? ` (${last.where})` : ''}`, title: last.name, below: [last.where, auto ? 'started by its schedule' : '', n > 1 && bad ? `${bad} failed` : ''].filter(Boolean).join(', '), tag: n === 1 ? end : told, bad: last.state === 'failed', at: last.at, on: !auto, kind: last.kind, id: last.id, placeId: last.placeId };
  }).sort((a, b) => b.on - a.on || b.at - a.at);
}
export const todoRows = (todos, span) => todos.filter((t) => t.done && within(t.doneAt, span)).sort((a, b) => b.doneAt - a.doneAt)
  .map((t) => ({ key: `todo ${t.id}`, part: 'todos', group: 'done', text: [t.tickets.filter((id) => !t.text.includes(id)).join(', '), t.text].filter(Boolean).join(' '), title: t.text, at: t.doneAt, on: true }));

// ---- the summary

export const rowsOf = (part, d = day) => d.got[part]?.rows || [];
export const ticked = (r, d = day) => d.ticks.get(r.key) ?? r.on;
export const chosen = (d = day) => PARTS.flatMap(([p]) => rowsOf(p, d)).filter((r) => ticked(r, d));
const ownLines = (d) => d.own.split('\n').map((x) => x.trim().replace(/^[-*•]\s*/, '')).filter(Boolean);
export const hasAny = (d = day) => chosen(d).length > 0 || ownLines(d).length > 0;
// { done: [line], going, blocked } → the text. Dashes, so that it stays a list wherever it's pasted.
export const writeOut = (groups) => GROUPS.flatMap(([id, title]) => (groups[id]?.length ? [`${title}\n${groups[id].map((x) => `- ${x}`).join('\n')}`] : [])).join('\n\n');
export function plainText(d = day) {
  const rows = chosen(d), of = (g) => rows.filter((r) => r.group === g).map((r) => r.text);
  return writeOut({ done: [...of('done'), ...ownLines(d)], going: of('going'), blocked: of('blocked') });
}
export const summaryText = (d = day) => d.text ?? plainText(d);

// What Claude is given: the ticked rows by where they come from, and what was typed
export function questionText(d = day) {
  const rows = chosen(d), own = ownLines(d);
  const parts = PARTS.flatMap(([id]) => { const mine = rows.filter((r) => r.part === id); return mine.length ? [`<${id}>\n${mine.map((r) => `- [${GROUPS.find(([g]) => g === r.group)[1]}] ${r.text}`).join('\n')}\n</${id}>`] : []; });
  return [...parts, ...(own.length ? [`<typed_by_the_developer>\n${own.map((x) => `- ${x}`).join('\n')}\n</typed_by_the_developer>`] : [])].join('\n\n');
}
export function readAnswer(answer) {
  const lines = (x) => (Array.isArray(x) ? x : []).map((l) => String(l).replace(/\s+/g, ' ').trim().replace(/^[-*•]\s*/, '')).filter(Boolean);
  const text = writeOut(Object.fromEntries(GROUPS.map(([id]) => [id, lines(answer?.[id])])));
  if (!text) throw new Error('Claude\'s answer was empty. Try again.');
  return text;
}
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// The line below the date
export function dayLine(d = day) {
  const n = (p) => rowsOf(p, d).length, out = [n('commits') && count(n('commits'), 'commit'), n('mrs') && count(n('mrs'), 'merge request'), n('stories') && count(n('stories'), 'story', 'stories'), n('runs') && `${count(n('runs'), 'task or pipeline', 'tasks and pipelines')} run`, n('todos') && `${count(n('todos'), 'to-do')} done`].filter(Boolean);
  return out.length ? `${out.join(', ')}.` : d.busy.size || !d.at ? 'Reading…' : 'Nothing was found for this day.';
}
