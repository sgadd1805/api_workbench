'use strict';
// "Find the cause" of a failed job (renderer/app/jobcause.js): what is in the logs of its attempts. The errors grouped by cause
// (main/logscan.js), and the record ids they name beside those that are only named elsewhere.
const { scanner, entriesOf, idPatternFrom, idsIn, lineOf } = require('./logscan');

const MOST_IDS = 5000, TAIL = 40;

// logs: [{ lines: [[ms, text]] }], one per attempt, in order; options: renderer/app/logscan.js scanOptions
// → { groups, total, first: { log, line } of the first error | null, failing, others: [id], failingCount, otherCount, found: [what the pattern matched], tail: the last lines }
function scanJobLogs({ logs = [], options = {} }) {
  const scan = scanner(options || {}), re = idPatternFrom(options?.idPattern), failing = new Set(), rest = new Set(), found = new Set(); let first = null;
  logs.forEach(({ lines }, log) => {
    let prev = null; const all = [];
    // One event can hold a whole stack trace.
    lines.forEach(([at, text], line) => { for (const t of String(text).split(/\r?\n/)) all.push(prev = { ...lineOf(prev, t), at, log, line }); });
    entriesOf(all, (entry) => {
      const failed = scan.add(entry); if (failed) first ||= { log, line: entry[0].line };
      if (re) for (const { text } of entry) {
        for (const id of idsIn(text, re)) { const to = failed ? failing : rest; if (to.size < MOST_IDS) to.add(id); }
        if (found.size < 2) for (const m of text.matchAll(re)) if (found.size < 2) found.add(m[0]);
      }
    });
  });
  const r = scan.result(), others = [...rest].filter((id) => !failing.has(id)), last = logs.at(-1)?.lines || [];
  return { groups: r.groups, total: r.total, first, failing: [...failing], others, failingCount: failing.size, otherCount: others.length, found: [...found], tail: last.slice(-TAIL).map(([, t]) => t) };
}

module.exports = { scanJobLogs };
