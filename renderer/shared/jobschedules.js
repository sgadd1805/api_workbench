// What AWS starts soon, and whether that is close to a run of the same job. The Job schedules page, the question before a script that submits jobs
// (../app/actions/pipelines.js) and a preflight rule (main/awscheck.js) all go by this. No DOM. When a schedule starts: awscron.js.
//
// Schedule: main/awsschedules.js scheduleOf(). Runs: its jobRuns(): { going: [{ id, name, status, since }], usual: ms, of, last }.
import { nextStarts, parseAws } from './awscron.js';

const MINUTE = 60e3;
export const CLOSE = 60; // minutes: a start within so many is close
const MOST_JOBS = 8;     // whose runs are asked for, for one answer
export const closeMinutes = (text) => { const s = String(text ?? '').trim(); return /^\d{1,5}$/.test(s) ? +s : CLOSE; };
const bare = (definition) => String(definition || '').split('/').at(-1).replace(/:\d+$/, '');
const nameOf = (queue) => String(queue || '').split('/').at(-1);
export const runKey = (s) => `${nameOf(s.queue)}\n${bare(s.definition)}`;
// queue, definition: '' = any
export const isFor = (s, { queue = '', definition = '' }) => s.batch && (!queue || nameOf(s.queue) === nameOf(queue)) && (!definition || bare(s.definition) === bare(definition));

// Its next starts → { times, about: nobody says since when its rate counts, so this is a guess, why: 'off' | 'over' | 'unknown' | 'unread' when there are none }
// One with a flexible window can still start for a while after its time. last: when a run of its job was last made.
export function startsOf(s, { now, n = 1, last = 0 }) {
  if (!s.on) return { times: [], about: false, why: 'off' };
  let x; try { x = parseAws(s.expression); } catch { return { times: [], about: false, why: 'unread' }; }
  const rate = x.kind === 'rate', base = rate ? s.base || last : 0; if (rate && !base) return { times: [], about: true, why: 'unknown' };
  let times; try { times = nextStarts(x, { zone: s.zone, after: now - (s.flexible || 0) * MINUTE, n, from: s.start, until: s.end, base }); } catch { return { times: [], about: false, why: 'unread' }; } // a time zone this computer doesn't know
  return { times, about: rate && !s.start, why: times.length ? '' : 'over' };
}

// When a run that is going now would end, by how long it usually takes. 0 = not known, or it has taken longer already.
export const endOf = (run, usual, now) => (usual && run.since + usual > now ? run.since + usual : 0);

// Is this schedule's next start close to a run that is going? → { run, ends } | null
export function overlapOf(s, runs, { now, minutes = CLOSE }) {
  const { times: [next] } = startsOf(s, { now, last: runs?.last }), run = runs?.going[0]; if (!next || !run) return null;
  const ends = endOf(run, runs.usual, now); return next <= Math.max(now + minutes * MINUTE, ends) ? { run, ends } : null;
}

// If a job were started now: what AWS starts close to it, and what is going already.
// ask(op, args): main/aws.js's, which throws when it can't answer. queue, definition: of the job, which counts in whichever queue it is started;
// without a definition, all of the queue's.
// → { close: [{ name, at, about, usual, schedule }], next: { name, at, about } | null, going: [{ id, name, since }], usual: of the job itself, ends: when a run started now would,
//     unsure: [why it can't be said for certain] }
export async function closeTo({ ask, queue = '', definition = '', minutes = CLOSE, now = Date.now() }) {
  const { schedules, sources } = await ask('schedules', {}), mine = schedules.filter((s) => s.on && isFor(s, definition ? { definition } : { queue })), runs = new Map(), unsure = [];
  for (const x of Object.values(sources)) if (!x.ok) unsure.push(x.error); else if (x.more) unsure.push('There are more schedules than were read.');
  const jobs = new Map(mine.filter((s) => s.queue && s.definition).map((s) => [runKey(s), s])); if (queue && definition) jobs.set(runKey({ queue, definition }), { queue, definition });
  await Promise.all([...jobs].slice(0, MOST_JOBS).map(async ([key, j]) => { try { runs.set(key, await ask('jobRuns', { queue: j.queue, definition: j.definition })); } catch (err) { if (err.signIn) throw err; } }));
  const all = [];
  for (const s of mine) {
    const r = runs.get(runKey(s)), { times: [at], about, why } = startsOf(s, { now, last: r?.last }), name = s.job || s.name;
    if (at) all.push({ name, at, about, usual: r?.usual || 0, schedule: s }); else if (why === 'unknown') unsure.push(`AWS doesn't say when ${name} starts next: its rule only says how often.`); else if (why === 'unread') unsure.push(`The schedule of ${name} isn't understood here: ${s.expression}`);
  }
  all.sort((a, b) => a.at - b.at);
  const usual = definition ? [...runs].find(([key]) => key.endsWith(`\n${bare(definition)}`))?.[1].usual || 0 : 0, until = now + minutes * MINUTE;
  return { close: all.filter((x) => x.at <= Math.max(until, now + x.usual)), next: all[0] || null, going: [...new Map([...runs.values()].flatMap((r) => r.going).map((g) => [g.id, g])).values()].sort((a, b) => a.since - b.since), usual, ends: usual ? now + usual : 0, unsure };
}

// ---- in words, in this computer's own time
export const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayOf = (t) => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400e3; };
export const daysAway = (t, now) => dayOf(t) - dayOf(now);
const dateOf = (t, now) => { const d = new Date(t); return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }) }); };
// '9:00 PM', 'tomorrow 6:30 AM', 'Sun, Jan 31, 7:00 PM'
export const atWords = (t, now, { today = '' } = {}) => { const n = daysAway(t, now); return n === 0 ? `${today}${clock(t)}` : n === 1 ? `tomorrow ${clock(t)}` : n === -1 ? `yesterday ${clock(t)}` : `${dateOf(t, now)}, ${clock(t)}`; };
// 'in 32 min', 'in 3 h 12 min', 'in 30 days'
export function awayWords(t, now) {
  const m = Math.ceil((t - now) / MINUTE); if (m <= 0) return 'any minute now'; if (m < 60) return `in ${m} min`;
  if (m < 10 * 60) return `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; if (m < 48 * 60) return `in ${Math.round(m / 60)} h`; return `in ${Math.round(m / 1440)} days`;
}
export const lengthWords = (ms) => { const m = Math.max(1, Math.round(ms / MINUTE)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
