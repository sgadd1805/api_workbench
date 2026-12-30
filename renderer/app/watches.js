// Alerts: the AWS Batch jobs and GitLab pipelines someone wants to hear of when they fail. main/alerts.js looks, every minute, and keeps
// what it found; actions/watches.js edits them; the Dashboard's Alerts panel shows them. Imports nothing: store.js uses it.
//
// Project.watches: [{ id, kind: 'batch' | 'gitlab', on, since: when it was made, changed or turned on (what had failed by then isn't told),
//   batch:  queue, name: what job names begin with ('' = every job); signed in as on the AWS Batch page
//   gitlab: server (id), path: the project there, ref: branch or tag ('' = any), mine: only pipelines the token's owner started }]
// A schedule of the Dashboard says itself when to tell (schedules.js, notify).
export const WATCH_DEFAULTS = { kind: 'batch', on: true, since: 0, queue: '', name: '', server: '', path: '', ref: '', mine: false };
const LATE = 5 * 60000; // it is looked at every minute, by whichever program is open

export const watchName = (w) => (w.kind === 'batch' ? (w.name ? `${w.name.replace(/\*$/, '')}*` : 'Every job') : w.path || 'GitLab');
export const watchWhat = (w) => (w.kind === 'batch' ? `AWS Batch, ${w.queue}` : `GitLab, ${w.ref || 'any branch'}${w.mine ? ', started by me' : ''}`);
export function watchProblem(w) {
  if (w.kind === 'batch') return w.queue ? '' : 'Enter the job queue';
  return !w.server ? 'Connect to GitLab first' : /^[^/\s]+(\/[^/\s]+)+$/.test(w.path) ? '' : 'Enter the project as group/project';
}
// state: what main/alerts.js knows of it → { level: 'off' | 'wait' | 'ok' | 'bad', text }. at(ms) → a time in words
export function watchState(w, state, now, at) {
  if (!w.on) return { level: 'off', text: 'off' };
  if (state?.problem) return { level: 'bad', text: `Not watching: ${state.problem.message}${state.checkedAt ? ` (last checked ${at(state.checkedAt)})` : ''}` };
  if (!state?.checkedAt || state.checkedAt < w.since) return { level: 'wait', text: 'first check…' };
  return { level: now - state.checkedAt > LATE ? 'wait' : 'ok', text: `checked ${at(state.checkedAt)}` };
}
// What the status bar has to say of all of them: watches that can't be looked at, and failures nobody has seen yet.
// A network that is away for a moment isn't worth a warning.
export function watchSummary(places, states, now) {
  const on = places.flatMap((p) => (p.watches || []).filter((w) => w.on).map((w) => ({ p, w, s: states[w.id] })));
  return { trouble: on.filter(({ s }) => s?.problem && (s.problem.act || now - s.problem.at > LATE)), failed: on.filter(({ s }) => s?.unseen), count: on.reduce((n, { s }) => n + (s?.unseen || 0), 0) };
}
