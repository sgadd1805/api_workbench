// SQL code blocks in a vault's notes that can be run (actions/notequeries.js runs them, views/notequeries.js draws them). No DOM.
// A result is kept for the session under its note and its SQL, so an edited query shows none, and nothing is written to the note.
import { places, GENERAL } from './store.js';
import { propertiesEnd } from './mdlinks.js';

const SQL = /^(sql|pgsql|postgres|postgresql)\b/i;
export const isSql = (info) => SQL.test(info.trim());

// The code blocks of a note whose first line says so (is(info)), at the left margin → [{ info, code, from, to }]: from its first
// fence's line to the end of its last
export function codeBlocks(text, is) {
  const out = []; let at = propertiesEnd(text), open = null;
  for (const line of text.slice(at).split('\n')) {
    const end = at + line.length, m = /^ {0,3}(`{3,}|~{3,})([^\n]*?)\s*$/.exec(line);
    if (open) {
      if (m && !m[2].trim() && m[1][0] === open.fence[0] && m[1].length >= open.fence.length) { if (is(open.info)) out.push({ info: open.info, code: open.lines.join('\n').trim(), from: open.from, to: end - (line.endsWith('\r') ? 1 : 0) }); open = null; } else open.lines.push(line.replace(/\r$/, ''));
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) open = { fence: m[1], info: m[2].trim(), from: at, lines: [] };
    at = end + 1;
  }
  return out;
}
export const sqlBlocks = (text) => codeBlocks(text, isSql).filter((b) => b.code).map(({ code, from, to }) => ({ sql: code, from, to }));

// ---- the connection a note's queries run on: Project.noteDatabases { note's path: connection id }; a note has one place
export const connections = () => places().flatMap((p) => p.databases.map((d) => ({ place: p, database: d, where: p.id === GENERAL ? '' : p.name })));
export function connectionOf(path) {
  const all = connections(), at = places().find((p) => p.noteDatabases?.[path]);
  if (at) return all.find((c) => c.place === at && c.database.id === at.noteDatabases[path]) || null;
  return all.length === 1 ? all[0] : null; // with several, none is guessed
}

export function connectNote(path, c) { for (const p of places()) delete p.noteDatabases?.[path]; (c.place.noteDatabases ||= {})[path] = c.database.id; }

// ---- results: note's path → Map(sql → { runId, ok, error, columns, rows, truncated, ms, on })
const results = new Map();
let changes = 0;
export const resultOf = (path, sql) => results.get(path)?.get(sql) || null;
export function setResult(path, sql, r) { if (!results.has(path)) results.set(path, new Map()); if (r) results.get(path).set(sql, { ...r, change: ++changes }); else results.get(path).delete(sql); }
export const forgetResults = (path) => results.delete(path);

const cell = (v) => (v === null ? 'NULL' : String(v)).replace(/\\(?=\|)/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
export const asMarkdown = ({ columns, rows }) => [columns, columns.map(() => '---'), ...rows].map((r, i) => `| ${(i === 1 ? r : r.map(cell)).join(' | ')} |`).join('\n');
export const asTabs = ({ columns, rows }) => [columns, ...rows].map((r) => r.map((v) => (v === null ? '' : /[\t\n"]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v)).join('\t')).join('\n');
