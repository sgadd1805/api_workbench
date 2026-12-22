'use strict';
// Record timeline: the log entries that name one record, from the live logs (main/logs.js) and a recorded run
// (main/runs.js). renderer/app/timeline.js puts them in time order with the record's database rows.
const logs = require('./logs');
const runs = require('./runs');
const { idPatternFrom, idsIn, stampOf, entriesOf } = require('./logscan');

const LIMITS = { entries: 1000, lines: 80, line: 4000 }; // entries: the latest kept per log

// → fn(entry): does it name the record? With the project's id pattern only what that finds counts. Without one, the id
// as a word of its own, outside the line's date and time.
function names(recordId, idPattern) {
  const id = String(recordId ?? '').trim();
  if (!id) throw new Error('Enter a record id');
  const re = idPatternFrom(idPattern);
  if (re) return (entry) => entry.some((l) => idsIn(l.text.slice(0, LIMITS.line), re).includes(id));
  const word = new RegExp(`(?<![\\p{L}\\p{N}_])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u');
  return (entry) => entry.some((l, i) => { const text = l.text.slice(0, LIMITS.line); return word.test(i ? text : text.replace(stampOf(text) || '\n', ' ')); });
}

function collector(source, matches) {
  let found = 0, kept = [];
  return {
    add(entry) {
      if (!matches(entry)) return;
      found++;
      kept.push({ source, at: entry[0].at, stamp: stampOf(entry[0].text), level: entry[0].level, lines: entry.slice(0, LIMITS.lines).map((l) => l.text.slice(0, LIMITS.line)), more: Math.max(0, entry.length - LIMITS.lines) });
      if (kept.length >= LIMITS.entries * 2) kept = kept.slice(-LIMITS.entries);
    },
    result: () => ({ source, found, entries: kept.slice(-LIMITS.entries) }),
  };
}

// live: [{ id, name }] of tasks and log sources; run: { taskId, id, name } | null. → { logs: [{ source, found, entries, damaged? }] }
async function collect({ recordId, idPattern = '', live = [], run = null }) {
  const matches = names(recordId, idPattern);
  const out = live.map(({ id, name }) => { const c = collector(name, matches); entriesOf(logs.linesSince(id, 0, Infinity), c.add); return c.result(); });
  if (run) { const c = collector(run.name, matches), damaged = await runs.eachEntry(run.taskId, run.id, c.add); out.push({ ...c.result(), damaged }); }
  return { logs: out };
}

function register(ipcMain) {
  ipcMain.handle('timeline-logs', async (_e, opts) => { try { return { ok: true, ...await collect(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } });
}

module.exports = { collect, LIMITS, register };
