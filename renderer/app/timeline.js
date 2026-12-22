// Record timeline: one record's database rows and log entries in time order. No DOM.
// Project.timeline: { queries: [{ id, queryId, time, title }] (a saved query using {{recordId}}, the column that says when,
//   and the one that says what; the same query can be listed again for another time column),
//   databaseZone, logZone: 'local' | 'utc': what a time without a zone means }
import { uid } from './store.js';

export const ZONES = [['local', 'this computer\'s time'], ['utc', 'UTC']];
export const newTimelineQuery = (f = {}) => ({ id: uid(), queryId: '', time: '', title: '', ...f });

// '2026-12-03 16:30:43.123456+01' → { t: milliseconds with a fraction, dateOnly }, or null for anything that isn't a date
export function parseTime(text, zone = 'local') {
  const m = /^\s*(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,](\d+))?)?\s*(Z|[+-]\d\d(?::?\d\d)?(?::\d\d)?)?)?\s*$/i.exec(String(text ?? ''));
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((x) => Number(x || 0)), dateOnly = m[4] === undefined;
  const utc = Date.UTC(y, mo - 1, d, h, mi, s), check = new Date(utc);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return null;
  let t = utc;
  if (m[8] && !/z/i.test(m[8])) { const [oh, om = 0, os = 0] = m[8].slice(1).replace(/^(\d\d)(\d\d)$/, '$1:$2').split(':').map(Number); t = utc - (m[8][0] === '-' ? -1 : 1) * (oh * 3600 + om * 60 + os) * 1000; }
  else if (!m[8] && (dateOnly || zone !== 'utc')) t = new Date(y, mo - 1, d, h, mi, s).getTime(); // a date alone is that day here
  return { t: t + (m[7] ? Number(`0.${m[7]}`) * 1000 : 0), dateOnly };
}

// One query's rows → events. Throws when a chosen column isn't in the result.
export function rowEvents({ source, time, title, columns, rows }, zone) {
  const at = (name) => { const i = columns.indexOf(name), j = i < 0 ? columns.indexOf(name.toLowerCase()) : i; if (j < 0) throw new Error(`There is no column "${name}": it has ${columns.join(', ')}`); return j; };
  if (!time) throw new Error('Choose its time column');
  const ti = at(time), wi = title ? at(title) : -1;
  return rows.map((row) => { const p = parseTime(row[ti], zone); return { kind: 'row', source, t: p ? p.t : null, dateOnly: !!p?.dateOnly, written: row[ti], when: time, title: wi < 0 ? time : row[wi] ?? 'NULL', columns, row }; });
}

// Entries without a date and time of their own are placed by when the app received them.
export function logEvents(log, zone) {
  return log.entries.map((e) => { const p = e.stamp && parseTime(e.stamp, zone); return { kind: 'log', source: log.source, t: p ? p.t : e.at, received: !p, written: e.stamp, title: e.lines[0], level: e.level, lines: e.lines, more: e.more }; });
}

// → { dated: in time order (events of one moment stay as given), undated }
export function merge(events) {
  return { dated: events.filter((e) => e.t !== null).sort((a, b) => a.t - b.t), undated: events.filter((e) => e.t === null) };
}

const two = (n) => String(n).padStart(2, '0');
export const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const clockOf = (t) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`; };
export function gap(ms) {
  if (ms < 1000) return `+${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `+${s} s` : s < 3600 ? `+${Math.floor(s / 60)} min ${s % 60} s` : s < 86400 ? `+${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `+${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}
