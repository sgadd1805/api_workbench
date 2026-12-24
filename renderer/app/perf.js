// The performance monitor's numbers (readings: main/perf.js; drawing: views/perf.js; doing: actions/perf.js).
import { DB } from './store.js';

export const perf = { samples: [], rows: [], processes: [], drives: null, cores: 0, total: 0, room: null, range: 2, paused: false, sort: 'cpu', processSort: 'cpu', everyone: false, pop: '', frozen: null };
export const RANGES = [[2, '2 min'], [15, '15 min'], [60, '1 hour']];
export const perfInBar = () => DB.settings.perf?.bar !== false;

export function take({ sample, rows, processes, drives, room }) {
  perf.samples.push(sample);
  while (perf.samples[0].at < sample.at - 3_600_000) perf.samples.shift();
  if (rows.length) perf.rows = rows;
  if (processes?.length) perf.processes = processes;
  if (drives) perf.drives = drives;
  if (room != null) perf.room = room;
}

const sum = (a, b) => (a == null && b == null ? null : (a || 0) + (b || 0));
// What each chart shows of a sample; null = the system didn't say.
export const VALUE = { cpu: (s) => s.cpu, mem: (s) => s.mem, disk: (s) => sum(s.read, s.write), net: (s) => sum(s.down, s.up) };

const GAP = 20_000; // longer without a reading, and the line stops
// The samples of the last minutes as runs of { at, v } without gaps, at most about `most` points. Of several in one place the highest counts, so no peak is lost.
export function runsOf(samples, value, minutes, now, most = 240) {
  const from = now - minutes * 60_000, width = (minutes * 60_000) / most, runs = [];
  let last = null;
  for (const s of samples) {
    const v = value(s); if (s.at < from || v == null) continue;
    const slot = Math.floor(s.at / width);
    if (!last || s.at - last.seen > GAP) runs.push([last = { at: s.at, v, slot, seen: s.at }]);
    else if (last.slot === slot) { last.seen = s.at; last.v = Math.max(last.v, v); } else runs.at(-1).push(last = { at: s.at, v, slot, seen: s.at });
  }
  return runs;
}
// The top of a chart without a natural one: the next 1, 2 or 5 of its size, and never less than 10 KB/s, or silence would look busy.
export function topOf(max) { let t = 10_000; for (let i = 0; t < max; i++) t *= i % 3 === 1 ? 2.5 : 2; return t; }

export const percent = (v) => (v == null ? '…' : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);
// Memory is counted in 1024s, as it is sold; disks and speeds in 1000s.
const sized = (v, k) => (v == null ? '…' : v >= k ** 4 ? `${(v / k ** 4).toFixed(1)} TB` : v >= k ** 3 ? `${(v / k ** 3).toFixed(1)} GB` : v >= 100 * k ** 2 ? `${Math.round(v / k ** 2)} MB` : v >= k ** 2 ? `${(v / k ** 2).toFixed(1)} MB` : `${Math.round(v / k)} KB`);
export const bytes = (v) => sized(v, 1000);
export const ram = (v) => sized(v, 1024);
export const speed = (v) => (v == null ? '…' : `${bytes(v)}/s`);
export function lasting(ms) {
  const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60);
  return s < 60 ? `${s} s` : m < 60 ? `${m} min` : h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}
// Tasks and terminals by what was chosen, then this app and the rest of the computer.
export function inRowOrder(rows, sort, nameOf) {
  const own = rows.filter((r) => /:/.test(r.key)), by = { cpu: (a, b) => (b.cpu || 0) - (a.cpu || 0), mem: (a, b) => b.mem - a.mem, name: (a, b) => nameOf(a).localeCompare(nameOf(b)) }[sort];
  return [...own.sort((a, b) => by(a, b) || nameOf(a).localeCompare(nameOf(b))), ...['app', 'else'].flatMap((k) => rows.filter((r) => r.key === k))];
}

export const LISTED = 15; // as many as main/perf.js finds for each order
const LONGEST = { cpu: (a, b) => (b.cpu || 0) - (a.cpu || 0) || b.used - a.used, used: (a, b) => b.used - a.used, mem: (a, b) => b.mem - a.mem, since: (a, b) => (a.since || Infinity) - (b.since || Infinity) || 0 };
// The processes to list: the user's own or everyone's, most first (the oldest, by when they started).
export const processesBy = (list, sort, everyone) => list.filter((p) => everyone || p.mine).sort((a, b) => LONGEST[sort](a, b) || a.pid - b.pid).slice(0, LISTED);
// How full a drive is, in %, counting what only the system may still use as used.
export const fullness = (d) => (d.total > 0 ? Math.min(100, Math.max(0, 100 * (1 - d.free / d.total))) : 0);
