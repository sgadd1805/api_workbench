// When the schedules of the Dashboard are due (actions/schedules.js starts them; main/schedules.js keeps what ran). Imports nothing:
// the VS Code extension's host uses it too, to open the page when something is due.
//
// Project.schedules: [{ id, kind: 'task' | 'pipeline', targetId, on, since: when it was made, changed or turned on (nothing before that is due),
//   every: 'minutes' | 'day' | 'days' | 'cron', minutes, from, to ('HH:MM', '' = the whole day), days: [0 = Sunday … 6], at: 'HH:MM', cron,
//   envId ('' = the active environment), busy: 'skip' | 'wait' (while the last run is still going), missed: 'run' | 'skip', notify: 'fail' | 'always' | 'never' }]
// All times are this computer's.
export const SCHEDULE_DEFAULTS = { kind: 'pipeline', targetId: '', on: true, since: 0, every: 'day', minutes: 30, from: '', to: '', days: [1, 2, 3, 4, 5], at: '09:00', cron: '', envId: '', busy: 'skip', missed: 'run', notify: 'fail' };
export const LATE = 3 * 60000; // a run this much late still counts as on time; later it was missed

const pad = (n) => String(n).padStart(2, '0');
const clock = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const minuteOf = (text) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim()); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };

// ---- cron: minute hour day-of-month month day-of-week
const FIELDS = [['minute', 0, 59], ['hour', 0, 23], ['day of the month', 1, 31], ['month', 1, 12], ['day of the week', 0, 7]];
const NAMES = { 3: ['', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], 4: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] };
export function parseCron(text) {
  const parts = String(text ?? '').trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('A cron line has five parts: minute, hour, day of the month, month, day of the week');
  const sets = parts.map((part, i) => {
    const [label, min, max] = FIELDS[i], out = new Set(), bad = () => new Error(`"${part}" isn't a ${label} (${min} to ${max})`);
    const num = (s) => { const named = NAMES[i]?.indexOf(s.toLowerCase()) ?? -1; if (s && named >= 0) return named; if (!/^\d+$/.test(s) || +s < min || +s > max) throw bad(); return +s; };
    for (const piece of part.split(',')) {
      const m = /^([^/]+)(?:\/(\d+))?$/.exec(piece); if (!m || m[2] === '0') throw bad();
      const [a, b] = m[1] === '*' ? [min, i === 4 ? 6 : max] : m[1].includes('-') ? m[1].split('-').map(num) : [num(m[1]), m[2] ? max : num(m[1])];
      if (a > b) throw bad();
      for (let v = a; v <= b; v += +(m[2] || 1)) out.add(i === 4 ? v % 7 : v);
    }
    return out;
  });
  return { sets, anyDay: parts[2].startsWith('*'), anyWeekday: parts[4].startsWith('*') };
}

// → { days(date) → bool, times: [minute of the day], in order }
function plan(s) {
  if (s.every === 'cron') {
    const { sets: [mins, hours, dom, months, dow], anyDay, anyWeekday } = parseCron(s.cron);
    const times = [...hours].flatMap((h) => [...mins].map((m) => h * 60 + m)).sort((a, b) => a - b);
    // As cron does: with both days given, either will do.
    return { times, days: (d) => months.has(d.getMonth() + 1) && (!anyDay && !anyWeekday ? dom.has(d.getDate()) || dow.has(d.getDay()) : dom.has(d.getDate()) && dow.has(d.getDay())) };
  }
  if (s.every === 'minutes') {
    const n = Math.round(+s.minutes); if (!(n >= 1 && n <= 1440)) throw new Error('Enter how many minutes, from 1 to 1440');
    const from = s.from ? minuteOf(s.from) : 0, to = s.to ? minuteOf(s.to) : 1439;
    if (from === null || to === null) throw new Error('Enter times as 08:00');
    if (from > to) throw new Error('The first time has to be before the last one');
    const times = []; for (let m = from; m <= to; m += n) times.push(m);
    return { times, days: () => true };
  }
  const at = minuteOf(s.at); if (at === null) throw new Error('Enter the time as 07:00');
  if (s.every === 'days' && !s.days?.length) throw new Error('Choose at least one day');
  return { times: [at], days: s.every === 'days' ? (d) => s.days.includes(d.getDay()) : () => true };
}
export function scheduleProblem(s) { try { plan(s); return nextTime(s, Date.now()) === null ? 'It would never run' : ''; } catch (err) { return err.message; } }

const DAYS_AHEAD = 366 * 8; // 29 February
function seek(s, from, step, fits) {
  let p; try { p = plan(s); } catch { return null; }
  const start = new Date(from), times = step > 0 ? p.times : [...p.times].reverse();
  for (let k = 0; k <= DAYS_AHEAD; k++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + k * step);
    if (!p.days(d)) continue;
    for (const m of times) { const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(m / 60), m % 60).getTime(); if (fits(t)) return t; }
  }
  return null;
}
export const nextTime = (s, after) => seek(s, after, 1, (t) => t > after);
export const lastTime = (s, until) => seek(s, until, -1, (t) => t <= until);
export function nextTimes(s, after, n) { const out = []; let t = after; while (out.length < n && (t = nextTime(s, t)) !== null) out.push(t); return out; }

// The time it is due for now, once: → { due, missed } | null. ran: the latest time that was already dealt with (0 = none).
export function dueNow(s, ran, now) {
  if (!s.on) return null;
  const due = lastTime(s, now);
  return due === null || due <= Math.max(ran || 0, s.since || 0) ? null : { due, missed: now - due > LATE };
}

// ---- in words
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function whenText(s) {
  if (s.every === 'cron') return `Cron ${s.cron}`;
  if (s.every === 'minutes') return `Every ${+s.minutes === 1 ? 'minute' : `${s.minutes} minutes`}${s.from || s.to ? `, ${s.from || '00:00'} to ${s.to || '23:59'}` : ''}`;
  const days = [1, 2, 3, 4, 5, 6, 0].filter((d) => s.every === 'day' || s.days.includes(d)), key = days.join('');
  const name = key.length === 7 ? 'Every day' : key === '12345' ? 'Weekdays' : key === '60' ? 'Weekends' : days.length === 1 ? `${DAY_NAMES[days[0]]}s` : days.map((d) => DAY_NAMES[d].slice(0, 3)).join(', ');
  return `${name} at ${minuteOf(s.at) === null ? s.at : clock(minuteOf(s.at))}`;
}
const dayStart = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
// A time near now: 'in 24 min', '07:00' (today), 'tomorrow 07:00', 'Fri 07:00', '18 Dec 07:00'
export function timeText(t, now = Date.now(), { soon = true } = {}) {
  const d = new Date(t), at = `${pad(d.getHours())}:${pad(d.getMinutes())}`, days = Math.round((dayStart(t) - dayStart(now)) / 86400000), mins = Math.ceil((t - now) / 60000);
  if (soon && t > now && mins < 60) return `in ${mins} min`;
  if (!days) return at;
  if (Math.abs(days) === 1) return `${days > 0 ? 'tomorrow' : 'yesterday'} ${at}`;
  return `${days > 0 && days < 7 ? DAY_NAMES[d.getDay()].slice(0, 3) : d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${at}`;
}
