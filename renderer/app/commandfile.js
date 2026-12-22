// The text of a .vscode/commands.json, sql-commands.json or endpoints.json: read with comments and trailing commas allowed, as
// VS Code does, and changed one entry at a time so the rest of the file stays as it was written.
import { indentOf } from './files.js';

// The end of the string that starts at i.
function stringEnd(text, i) { for (i++; i < text.length && text[i] !== '"' && text[i] !== '\n'; i++) if (text[i] === '\\') i++; return Math.min(i + 1, text.length); }

// Plain JSON of the same length: comments and trailing commas become spaces, so every position stays the same.
function plainJson(text) {
  const out = [...Array(text.length)].map((_x, i) => text[i]);
  let last = -1; // the last character that counts
  for (let i = 0; i < text.length;) {
    const two = text.slice(i, i + 2);
    let end = i + 1;
    if (two === '//' || two === '/*') {
      end = two === '//' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 2;
      if (end < i + 2) end = text.length;
      for (let k = i; k < end; k++) if (!/[\r\n]/.test(text[k])) out[k] = ' ';
    } else if (!/\s/.test(text[i])) {
      if (text[i] === '"') end = stringEnd(text, i);
      else if (/[\]}]/.test(text[i]) && text[last] === ',') out[last] = ' ';
      last = end - 1;
    }
    i = end;
  }
  return out.join('');
}

// Where each entry of the outer list is, and the list's brackets.
function entriesIn(plain) {
  const open = plain.indexOf('['), spans = [];
  let depth = 0, from = -1, to = -1;
  for (let i = open; i < plain.length;) {
    const c = plain[i], end = c === '"' ? stringEnd(plain, i) : i + 1;
    if (depth === 1 && (c === ',' || c === ']')) { if (from >= 0) spans.push({ from, to }); from = -1; if (c === ']') return { open, close: i, spans }; }
    else if (depth >= 1 && !/\s/.test(c)) { if (from < 0) from = i; to = end; }
    if (/[[{]/.test(c)) depth++; else if (/[\]}]/.test(c)) depth--;
    i = end;
  }
  return { open, close: plain.length, spans };
}

const REQUIRED = { commands: 'command', sql: 'command', endpoints: 'url' };
// → { entries: [{ index, name, category, … }], odd: [entries left out, and why] }. Throws when it isn't a list in JSON.
export function readEntries(text, kind) {
  if (!text.trim()) return { entries: [], odd: [] };
  let list;
  try { list = JSON.parse(plainJson(text)); } catch (err) {
    // The message says where, or quotes the text around it.
    const quoted = /, (?:\.\.\.)?"([\s\S]*?)"(?:\.\.\.)? is not valid JSON$/.exec(err.message)?.[1], plain = plainJson(text), found = quoted ? plain.indexOf(quoted) : -1;
    const at = /position (\d+)/.exec(err.message)?.[1] ?? (/end of JSON/.test(err.message) ? text.trimEnd().length : found >= 0 ? found + Math.min(10, quoted.length >> 1) : null);
    throw new Error(at == null ? 'not valid JSON' : `not valid JSON, near line ${text.slice(0, +at).split('\n').length}`);
  }
  if (!Array.isArray(list)) throw new Error('the file should hold a list: [ { … }, { … } ]');
  const entries = [], odd = [], must = REQUIRED[kind];
  for (const [index, e] of list.entries()) {
    const missing = e && typeof e === 'object' ? ['name', must].filter((k) => typeof e[k] !== 'string' || !e[k].trim()) : null;
    if (!missing || missing.length) { odd.push(missing ? `entry ${index + 1} has no ${missing.join(' and no ')}` : `entry ${index + 1} is not { … }`); continue; }
    const str = (k) => (e[k] == null ? '' : String(e[k]));
    entries.push({ index, name: e.name.trim(), [must]: e[must], description: str('description'), category: str('category').trim() || 'Other',
      ...(kind === 'endpoints' ? { method: str('method').trim().toUpperCase() || 'GET', scope: str('scope'), headers: e.headers && typeof e.headers === 'object' && !Array.isArray(e.headers) ? Object.fromEntries(Object.entries(e.headers).map(([k, v]) => [k, String(v)])) : {}, payload: e.payload == null ? '' : typeof e.payload === 'string' ? e.payload : JSON.stringify(e.payload, null, 2) } : { shell: str('shell').trim() }), raw: e });
  }
  return { entries, odd };
}

// The file's text with entry `index` replaced by `entry`, removed (entry null), or with a new one at the end (index null).
export function changeEntry(text, index, entry) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n', tab = indentOf(text) || '  ';
  const write = (oneLine) => (oneLine ? `{ ${Object.entries(entry).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ')} }` : JSON.stringify(entry, null, tab).split('\n').join(eol + tab));
  if (!text.trim()) return `[${eol}${tab}${write(false)}${eol}]${eol}`;
  const plain = plainJson(text), { open, close, spans } = entriesIn(plain), single = (s) => !text.slice(s.from, s.to).includes('\n');
  if (index == null) {
    const last = spans.at(-1), body = write(!!last && single(last));
    if (!last) return `${text.slice(0, open + 1)}${eol}${tab}${body}${eol}${text.slice(close)}`;
    const comma = /^\s*,/.test(text.slice(last.to)) ? text.indexOf(',', last.to) + 1 : last.to; // one that was already there
    return `${text.slice(0, last.to)},${eol}${tab}${body}${text.slice(comma)}`;
  }
  const s = spans[index]; if (!s) throw new Error('That entry is no longer there');
  if (entry) return text.slice(0, s.from) + write(single(s)) + text.slice(s.to);
  const next = spans[index + 1], prev = spans[index - 1];
  if (next) return text.slice(0, s.from) + text.slice(next.from);
  return prev ? text.slice(0, prev.to) + text.slice(s.to) : `${text.slice(0, open + 1)}${text.slice(close)}`;
}

const ORDER = ['name', 'command', 'url', 'method', 'description', 'category', 'shell', 'scope', 'headers', 'payload'];
// What a form's values make of an entry: keys the form doesn't know are kept, empty ones left out.
export function entryFrom(old, values) {
  const out = { ...old };
  for (const [k, v] of Object.entries(values)) if (v == null || v === '' || (typeof v === 'object' && !Object.keys(v).length)) delete out[k]; else out[k] = v;
  // A new entry reads in the usual order; an old one keeps its own.
  return Object.keys(old).length ? out : Object.fromEntries(ORDER.filter((k) => k in out).map((k) => [k, out[k]]));
}
