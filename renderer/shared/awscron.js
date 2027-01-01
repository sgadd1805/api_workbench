// When a schedule kept in AWS starts next: cron(…), rate(…) and at(…), as EventBridge Scheduler and EventBridge rules write them. AWS's cron isn't
// the one of crontab: it has a year, 1 is Sunday, and L, W and # mean something. (The Dashboard's own schedules: ../app/schedules.js.)
// Imports nothing: main/awscheck.js uses it too. Every time is in ms; zone is a name such as Europe/Paris ('' = UTC).
const MINUTE = 60e3, DAY = 86400e3, UNIT = { minute: MINUTE, hour: 60 * MINUTE, day: DAY };
const FIELDS = [['minute', 0, 59], ['hour', 0, 23], ['day of the month', 1, 31], ['month', 1, 12], ['day of the week', 1, 7], ['year', 1970, 2199]];
const NAMES = { 3: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'], 4: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] };
const YEARS_AHEAD = 9; // 29 February can be eight years away

// ---- clocks of other places
const clocks = new Map();
function clockOf(zone) {
  const z = zone || 'UTC'; if (!clocks.has(z)) clocks.set(z, new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  return clocks.get(z);
}
// What a clock there shows, as if it were UTC
function shown(t, zone) { const p = {}; for (const { type, value } of clockOf(zone).formatToParts(t)) p[type] = +value; return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); }
// The moment a clock there shows wall. null when it never does, as clocks go forward; the second one when it does twice. AWS does the same.
function moment(wall, zone) {
  const found = [wall - DAY, wall + DAY].map((t) => wall - (shown(t, zone) - t)).filter((t) => shown(t, zone) === wall);
  return found.length ? Math.max(...found) : null;
}

// ---- reading an expression
function valuesOf(part, i) {
  const [label, min, max] = FIELDS[i], out = new Set(), bad = () => new Error(`"${part}" isn't a ${label} that is understood here`);
  const num = (s) => { const named = NAMES[i]?.indexOf(s) ?? -1; if (named >= 0) return named + 1; if (!/^\d+$/.test(s) || +s < min || +s > max) throw bad(); return +s; };
  for (const piece of part.split(',')) {
    const m = /^([^/]*)(?:\/(\d+))?$/.exec(piece); if (!m || m[2] === '0' || (!m[1] && !m[2])) throw bad();
    const ends = m[1].split('-'); if (ends.length > 2) throw bad();
    const [a, b] = m[1] === '*' || !m[1] ? [min, max] : ends.length === 2 ? ends.map(num) : [num(m[1]), m[2] ? max : num(m[1])], size = max - min + 1;
    // 20-2 goes on past midnight
    for (let k = 0, n = a <= b ? b - a : b + size - a; k <= n; k += +(m[2] || 1)) out.add(min + ((a - min + k) % size));
  }
  return out;
}
const weekday = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 1;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
// The weekday nearest to a day, in the same month
function nearest(y, m, day) { const d = Math.min(day, lastDay(y, m)), w = weekday(y, m, d); return w === 7 ? (d > 1 ? d - 1 : d + 2) : w === 1 ? (d < lastDay(y, m) ? d + 1 : d - 2) : d; }
// → (year, month, day) => whether it starts then
function daysOf(dom, dow) {
  if ((dom === '?') === (dow === '?')) throw new Error('One of its two days has to be a ?');
  if (dow === '?') {
    if (dom === 'L') return (y, m, d) => d === lastDay(y, m);
    if (dom === 'LW') return (y, m, d) => d === nearest(y, m, 31);
    const w = /^(\d+)W$/.exec(dom); if (w && +w[1] >= 1 && +w[1] <= 31) return (y, m, d) => +w[1] <= lastDay(y, m) && d === nearest(y, m, +w[1]);
    const set = valuesOf(dom, 2); return (_y, _m, d) => set.has(d);
  }
  const nth = /^(\w+)#([1-5])$/.exec(dow), last = /^(\w+)L$/.exec(dow), one = (s) => { const v = valuesOf(s, 4); if (v.size !== 1) throw new Error(`"${dow}" isn't a day of the week that is understood here`); return [...v][0]; };
  if (nth) { const v = one(nth[1]); return (y, m, d) => weekday(y, m, d) === v && Math.ceil(d / 7) === +nth[2]; }
  if (last) { const v = one(last[1]); return (y, m, d) => weekday(y, m, d) === v && d + 7 > lastDay(y, m); }
  const set = dow === 'L' ? new Set([7]) : valuesOf(dow, 4); return (y, m, d) => set.has(weekday(y, m, d));
}
const sorted = (set) => [...set].sort((a, b) => a - b);

// → { kind: 'cron', parts, mins, hours, months, years, fits } | { kind: 'rate', every: ms } | { kind: 'at', wall }. Throws when it isn't understood.
export function parseAws(expression) {
  const s = String(expression ?? '').trim(), m = /^(cron|rate|at)\((.*)\)$/i.exec(s); if (!m) throw new Error(`"${s.slice(0, 80)}" isn't a schedule that is understood here`);
  const kind = m[1].toLowerCase(), body = m[2].trim();
  if (kind === 'rate') { const r = /^(\d+)\s+(minute|hour|day)s?$/i.exec(body); if (!r || !+r[1]) throw new Error(`"${s}" isn't a rate`); return { kind, every: r[1] * UNIT[r[2].toLowerCase()] }; }
  if (kind === 'at') { const a = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(:\d\d)?$/.exec(body), wall = a ? Date.parse(`${a[1]}${a[2] || ':00'}Z`) : NaN; if (Number.isNaN(wall)) throw new Error(`"${s}" isn't a time`); return { kind, wall }; }
  const parts = body.toUpperCase().split(/\s+/); if (parts.length !== 6) throw new Error('A schedule of AWS has six parts: minutes, hours, day of the month, month, day of the week, year');
  const [mins, hours, , months, , years] = parts.map((p, i) => (i === 2 || i === 4 ? null : valuesOf(p, i)));
  return { kind, parts, mins: sorted(mins), hours: sorted(hours), months, years, fits: daysOf(parts[2], parts[4]) };
}

// The next n starts after a time. from, until: the schedule's own limits (0 = none). base: when a rate began to count; without it nobody can say.
export function nextStarts(expression, { zone = '', after, n = 1, from = 0, until = 0, base = 0 }) {
  const x = typeof expression === 'string' ? parseAws(expression) : expression, out = [];
  if (x.kind === 'at') { const t = moment(x.wall, zone); return t !== null && t > after ? [t] : []; } // AWS ignores the limits of one that starts once
  const start = Math.max(after, from - 1), over = (t) => !!until && t > until;
  if (x.kind === 'rate') {
    if (!base) return out;
    for (let t = base + Math.max(0, Math.floor((start - base) / x.every) + 1) * x.every; out.length < n && !over(t); t += x.every) out.push(t);
    return out;
  }
  const today = Math.floor(shown(start, zone) / DAY) * DAY;
  for (let day = today; day < today + YEARS_AHEAD * 366 * DAY; day += DAY) {
    const d = new Date(day), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    if (!x.years.has(y) || !x.months.has(m) || !x.fits(y, m, d.getUTCDate())) continue;
    for (const h of x.hours) for (const min of x.mins) {
      const t = moment(day + (h * 60 + min) * MINUTE, zone); if (t === null || t <= start) continue;
      if (over(t)) return out;
      out.push(t); if (out.length === n) return out;
    }
  }
  return out;
}

// ---- in words
const pad = (v) => String(v).padStart(2, '0');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const ordinal = (v) => `${v}${v % 100 > 10 && v % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][v % 10] || 'th'}`;
export const zoneName = (zone) => (!zone || /^(Etc\/)?(UTC|GMT)$/.test(zone) ? 'UTC' : `${zone.split('/').at(-1).replace(/_/g, ' ')} time`);
function dayWords(dom, dow) {
  if (dow === '?') {
    if (/^(\*|\*\/1|1\/1)$/.test(dom)) return 'every day'; if (dom === 'L') return 'the last day of the month'; if (dom === 'LW') return 'the last weekday of the month';
    return /^\d+(,\d+)*$/.test(dom) ? `the ${list(dom.split(',').map((d) => ordinal(+d)))} of the month` : '';
  }
  const nth = /^(\w+)#(\d)$/.exec(dow), last = /^(\w+)L$/.exec(dow), name = (s) => DAYS[[...valuesOf(s, 4)][0] - 1];
  if (nth) return `the ${ordinal(+nth[2])} ${name(nth[1])} of the month`; if (last) return `the last ${name(last[1])} of the month`;
  const key = sorted(dow === 'L' ? new Set([7]) : valuesOf(dow, 4));
  return key.length === 7 ? 'every day' : key.join('') === '23456' ? 'weekdays' : key.join('') === '17' ? 'weekends' : key.length > 2 && key.at(-1) - key[0] === key.length - 1 ? `${DAYS[key[0] - 1]} to ${DAYS[key.at(-1) - 1]}` : `every ${list(key.map((d) => DAYS[d - 1]))}`;
}
// 'every day at 02:00 UTC'. One that has no short words is given as it is written.
export function inWords(expression, zone = '') {
  let x; try { x = parseAws(expression); } catch { return String(expression ?? ''); }
  if (x.kind === 'rate') { const [unit, ms] = Object.entries(UNIT).reverse().find(([, v]) => x.every % v === 0), n = x.every / ms; return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`; }
  if (x.kind === 'at') { const d = new Date(x.wall); return `once, on ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()} at ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} ${zoneName(zone)}`; }
  const [min, hour, dom, month, dow, year] = x.parts, days = dayWords(dom, dow); if (!days || year !== '*') return expression;
  const step = /^(?:\*|0)?\/(\d+)$/.exec(min), hours = /^(?:\*|0)?\/(\d+)$/.exec(hour); let when = '';
  if (hour === '*') when = min === '*' ? 'every minute' : step ? `every ${step[1]} minutes` : x.mins.length === 1 ? `every hour at :${pad(x.mins[0])}` : '';
  else if (hours && x.mins.length === 1) when = `every ${hours[1]} hours from 00:${pad(x.mins[0])}`;
  else if (x.hours.length * x.mins.length <= 4) when = `at ${list(x.hours.flatMap((h) => x.mins.map((m) => `${pad(h)}:${pad(m)}`)))}`;
  if (!when) return expression;
  const months = month === '*' ? '' : ` in ${list(sorted(x.months).map((m) => MONTHS[m - 1]))}`;
  return when.startsWith('at') ? `${days}${months} ${when} ${zoneName(zone)}` : `${when}${days === 'every day' ? '' : `, ${days}`}${months}${/from|:/.test(when) || days !== 'every day' ? ` ${zoneName(zone)}` : ''}`;
}
