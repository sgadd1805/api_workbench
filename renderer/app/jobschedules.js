// The Job schedules page's state and what it makes of AWS's answers. No DOM. When something starts, and what is close to what: ../shared/jobschedules.js.
import { closeMinutes, closeTo, daysAway, overlapOf, runKey, startsOf } from '../shared/jobschedules.js';
import { awsState, signInOf } from './aws.js';

// items: [Schedule] (main/awsschedules.js). sources: { scheduler, rule: { ok, denied, error, more } }. at: when they were read. open: a schedule's key.
// runs: runKey → main/awsschedules.js jobRuns(), or { error }. help: what the role needs is shown.
export const freshSchedules = () => ({ all: false, find: '', typed: {}, items: null, sources: null, at: 0, loading: false, error: '', open: '', runs: new Map(), help: false });

export const PLACES = { scheduler: ['EventBridge Scheduler', ['scheduler:ListSchedules', 'scheduler:GetSchedule']], rule: ['EventBridge rules', ['events:ListRules', 'events:ListTargetsByRule']] };
export const unread = (l) => Object.keys(PLACES).filter((k) => l.sources && !l.sources[k].ok);
export const POLICY = JSON.stringify({ Effect: 'Allow', Action: Object.values(PLACES).flatMap(([, needs]) => needs), Resource: '*' }, null, 2);

export const runsOf = (l, s) => { const r = s.batch && l.runs.get(runKey(s)); return r && !r.error ? r : null; };
// One line of the list → { s, at, about, why, overlap }
export const lineOf = (l, s, now, minutes) => { const r = runsOf(l, s), { times: [at = 0], about, why } = startsOf(s, { now, last: r?.last }); return { s, at, about, why, overlap: at ? overlapOf(s, r, { now, minutes }) : null }; };
// → [{ title, lines }], those that start soonest first
export function groupsOf(l, now, close) {
  const want = l.find.toLowerCase(), minutes = closeMinutes(close), by = new Map(['Today', 'Tomorrow', 'Later', 'No known time', 'Won\'t start'].map((t) => [t, []]));
  const lines = (l.items || []).filter((s) => [s.job, s.name, s.queue, s.definition, s.target, s.kind].some((x) => String(x || '').toLowerCase().includes(want))).map((s) => lineOf(l, s, now, minutes));
  for (const x of lines.sort((a, b) => a.at - b.at || a.s.name.localeCompare(b.s.name))) {
    const n = x.at && daysAway(x.at, now); by.get(!x.at ? (x.why === 'off' || x.why === 'over' ? 'Won\'t start' : 'No known time') : n <= 0 ? 'Today' : n === 1 ? 'Tomorrow' : 'Later').push(x);
  }
  return [...by].filter(([, list]) => list.length).map(([title, list]) => ({ title, lines: list }));
}
// The schedules whose jobs' runs are worth asking for now: of the open one, of those that start within a day, and where only a run can say when the next one is.
export function wantRuns(l, now, most = 20) {
  const soon = (s) => s.key === l.open || (() => { const { times: [at], why } = startsOf(s, { now }); return why === 'unknown' || (at && at < now + 86400e3); })();
  const all = new Map((l.items || []).filter((s) => s.batch && s.queue && s.definition && !l.runs.has(runKey(s)) && soon(s)).map((s) => [runKey(s), s])); return [...all.values()].slice(0, most);
}

// What AWS starts close to a job that a script is about to submit, for the question before it runs (actions/pipelines.js).
// jobs: [{ queue, definition }] the script names, '' where it works them out. → { close, going, unsure, … } (closeTo), or { error }
export async function closeToScript(p, jobs) {
  const queueOf = (j) => j.queue || p.aws.queue, asked = new Map();
  const answer = (op, args) => { const key = JSON.stringify([op, args]); if (!asked.has(key)) asked.set(key, window.electronAPI.aws(op, { ...args, ...signInOf(p) }).then((r) => { if (!r.ok) throw Object.assign(new Error(r.error), { signIn: r.signIn }); return r; })); return asked.get(key); };
  try {
    const all = await Promise.all((jobs?.length ? jobs : [{ queue: '', definition: '' }]).map((j) => closeTo({ ask: answer, queue: queueOf(j), definition: j.definition, minutes: closeMinutes(p.aws.closeMinutes) })));
    const one = (list, key) => [...new Map(list.map((x) => [key(x), x])).values()];
    return { close: one(all.flatMap((a) => a.close), (x) => x.schedule.key).sort((a, b) => a.at - b.at), going: one(all.flatMap((a) => a.going), (x) => x.id), unsure: [...new Set(all.flatMap((a) => a.unsure))], named: !!jobs?.length && jobs.every((j) => j.definition), as: [{ profile: `profile ${p.aws.profile}`, pasted: 'the pasted credentials', env: 'the app\'s environment variables' }[p.aws.source], awsState(p.id).me?.region || p.aws.region].filter(Boolean).join(', ') };
  } catch (err) { return { error: err.message, signIn: !!err.signIn }; }
}
