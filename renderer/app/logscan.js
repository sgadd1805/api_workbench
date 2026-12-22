// Log scan: what main/logscan.js needs to group a log's errors by cause, and the saved query that looks a record up.
// Project.logScan: { packages: 'com.example.orders, …' (the project's own code; '' = anything that isn't a known library),
//   idPattern: regular expression finding a record's id in a log line, queryId: saved query run for an id, as {{recordId}} }
import { watchTests } from './logwatch.js';

export const LOG_SCAN_DEFAULTS = { packages: '', idPattern: '', queryId: '' };
export const RECORD_VAR = 'recordId';
export const usesRecordId = (sql) => new RegExp(`\\{\\{\\s*${RECORD_VAR}\\s*\\}\\}`).test(sql || '');
export const splitList = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export function scanOptions(p) {
  const s = { ...LOG_SCAN_DEFAULTS, ...p.logScan };
  return { packages: splitList(s.packages), idPattern: s.idPattern.trim(), patterns: watchTests(p.logWatch).map(({ label, re }) => ({ label, source: re.source, flags: re.flags })) };
}
