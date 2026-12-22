'use strict';
// The file index's own logic, without any files: which files can hold a text (a small filter of three-letter pieces per
// file), finding it in their lines, and ranking file names. main/fileindex-worker.js runs it.

// ---- the filter: a Bloom filter of the lower-case text's three-letter pieces. "No" is certain, "yes" means look.
const BITS_PER_PIECE = 7;
const seen = new Uint32Array(1 << 20);
let stamp = 0;

const hash = (a, b, c) => { let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 13; return h >>> 0; };
const second = (h) => (Math.imul(h, 0x297a2d39) ^ (h >>> 11)) >>> 0;

function filterOf(text) {
  const s = text.toLowerCase(), n = s.length - 2;
  if (++stamp > 0xfffffff0) { seen.fill(0); stamp = 1; }
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const h = hash(s.charCodeAt(i), s.charCodeAt(i + 1), s.charCodeAt(i + 2)), slot = h & (seen.length - 1);
    if (seen[slot] === stamp) continue; // seen, or shares its slot with one that was: added below either way
    seen[slot] = stamp; pieces.push(h);
  }
  let bytes = 16; while (bytes * 8 < pieces.length * BITS_PER_PIECE) bytes *= 2;
  const bits = new Uint8Array(bytes), mask = bytes * 8 - 1;
  for (const h of pieces) for (const k of [h & (seen.length - 1), second(h & (seen.length - 1))]) bits[(k & mask) >>> 3] |= 1 << (k & 7);
  return bits;
}
// The pieces of texts that must all be in a file.
function piecesOf(texts) {
  const out = new Set();
  for (const t of texts) { const s = t.toLowerCase(); for (let i = 0; i + 2 < s.length; i++) out.add(hash(s.charCodeAt(i), s.charCodeAt(i + 1), s.charCodeAt(i + 2)) & (seen.length - 1)); }
  return [...out];
}
function mayHold(bits, pieces) {
  const mask = bits.length * 8 - 1;
  for (const h of pieces) for (const k of [h, second(h)]) if (!(bits[(k & mask) >>> 3] & (1 << (k & 7)))) return false;
  return true;
}

// ---- what to look for
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Texts any match of a regular expression must hold, as far as that's easy to tell; [] when it isn't.
function literalsIn(source) {
  if (source.includes('|')) return [];
  const out = []; let run = '', depth = 0;
  const end = () => { if (run.length > 2) out.push(run); run = ''; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') { const n = source[++i] || ''; if (/[a-zA-Z0-9]/.test(n)) { end(); if (/[xucpPk]/.test(n)) return []; } else if (!depth) run += n; } // \. is a dot, \d is not a d
    else if (c === '[') { end(); i++; if (source[i] === '^') i++; if (source[i] === ']') i++; while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1; }
    else if (c === '(') { end(); depth++; }
    else if (c === ')') { end(); depth--; }
    else if (/[?*{]/.test(c)) { run = run.slice(0, -1); end(); if (c === '{') while (i < source.length && source[i] !== '}') i++; }
    else if (/[+.^$]/.test(c)) end();
    else if (!depth) run += c;
  }
  end();
  return out;
}

// { query, regex, word, caseSensitive } → { re, pieces }. Throws on a bad expression.
function compile({ query, regex = false, word = false, caseSensitive = false }) {
  let source = regex ? query : escapeRe(query);
  if (word) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  const flags = caseSensitive ? 'gu' : 'giu';
  let re;
  try { re = new RegExp(source, flags); } catch (err) {
    if (word || !regex) throw err;
    re = new RegExp(source, flags.replace('u', '')); // e.g. \- , which the strict mode refuses
  }
  return { re, pieces: piecesOf(regex ? literalsIn(query) : [query]) };
}

const MAX_LINE = 20000, SHOWN = 240;
// → [{ line, col, length, text, at }]: text is the line around the match, at where the match starts in it
function matchesIn(text, re, max) {
  const out = [];
  let line = 1, start = 0;
  while (start <= text.length && out.length < max) {
    let end = text.indexOf('\n', start); if (end < 0) end = text.length;
    const s = text.slice(start, Math.min(end, start + MAX_LINE)).replace(/\r$/, '');
    re.lastIndex = 0;
    for (let m; out.length < max && (m = re.exec(s));) {
      if (!m[0]) { if (++re.lastIndex > s.length) break; continue; }
      const from = Math.max(0, m.index - 60), lead = from ? 0 : /^\s*/.exec(s)[0].length, cut = Math.min(m.index, from || lead);
      out.push({ line, col: m.index, length: m[0].length, text: s.slice(cut, cut + SHOWN), at: m.index - cut });
    }
    start = end + 1; line++;
  }
  return out;
}
// Files that hold no match at all are done with before looking at their lines (^ and $ mean a line's ends).
function search(text, re, max) { re.lastIndex = 0; return /[\^$]/.test(re.source) || re.test(text) ? matchesIn(text, re, max) : []; }

// What a regular expression's replacement stands for: $1, $<name>, $& and $$, \\n and \\t.
function expand(to, m) {
  return to.replace(/\$(?:(\$)|(&)|(\d{1,2})|<([^>]*)>)|\\([nt\\])/g, (all, dollar, whole, n, name, esc) => {
    if (dollar) return '$';
    if (whole) return m[0];
    if (esc) return { n: '\n', t: '\t', '\\': '\\' }[esc];
    if (name !== undefined) return m.groups?.[name] ?? '';
    return +n && +n < m.length ? m[+n] ?? '' : all;
  });
}
// Replaces what search() finds, line by line as it does → { text, count }
function replaceText(text, what, to) {
  const { re } = compile(what); let count = 0;
  const out = text.split('\n').map((line) => {
    if (line.length > MAX_LINE) return line;
    const cr = line.endsWith('\r') ? '\r' : '', s = cr ? line.slice(0, -1) : line;
    let made = '', last = 0; re.lastIndex = 0;
    for (let m; (m = re.exec(s));) {
      if (!m[0]) { if (++re.lastIndex > s.length) break; continue; }
      made += s.slice(last, m.index) + (what.regex ? expand(to, m) : to); last = m.index + m[0].length; count++;
    }
    return last ? made + s.slice(last) + cr : line;
  });
  return { text: count ? out.join('\n') : text, count };
}

// "src/**, *.java" → a test for paths. A name without "/" matches at any depth, and a folder everything in it.
function globs(list) {
  const res = String(list || '').split(',').map((g) => g.trim().replace(/^\.?\//, '')).filter(Boolean).map((g) => {
    const any = !g.replace(/\/$/, '').includes('/') ? '(?:.*/)?' : '';
    const body = g.replace(/\/$/, '').replace(/\*\*\/|\*\*|\*|\?|\{[^}]*\}|[^*?{]+|\{/g, (t) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' }[t] || (/^\{.*\}$/.test(t) ? `(?:${t.slice(1, -1).split(';').map(escapeRe).join('|')})` : escapeRe(t))));
    return new RegExp(`^${any}${body}(?:/.*)?$`, 'i');
  });
  return res.length ? (p) => res.some((re) => re.test(p)) : null;
}

// ---- file names
const wordStart = (path, i) => !i || /[/._\-\s]/.test(path[i - 1]) || (/[A-Z]/.test(path[i]) && !/[A-Z]/.test(path[i - 1]));
// Whether q's letters from n on follow in order after position i.
function follows(lower, i, q, n) { for (; n < q.length; n++) { i = lower.indexOf(q[n], i); if (i < 0) return false; i++; } return true; }

function rankFrom(path, lower, q, from) {
  const at = lower.indexOf(q, from);
  if (at >= 0) {
    // In one piece: best as the whole name, then at its start, then at the start of a word.
    const whole = at === from && /^(\.[^/]*)?$/.test(lower.slice(at + q.length));
    return 1000 + (whole ? 900 : at === from ? 500 : wordStart(path, at) ? 250 : 0);
  }
  if (!follows(lower, from, q, 0)) return -1;
  let score = 0, last = -2;
  for (let n = 0, i = from; n < q.length; n++) {
    let k = lower.indexOf(q[n], i);
    // Rather the next word that starts with this letter, if the rest still fits after it.
    if (k !== last + 1) for (let j = k; j >= 0; j = lower.indexOf(q[n], j + 1)) if (wordStart(path, j)) { if (follows(lower, j + 1, q, n + 1)) k = j; break; }
    score += k === last + 1 ? 12 : wordStart(path, k) ? 10 : 1;
    last = k; i = k + 1;
  }
  return score;
}
// How well `q` (lower case, no spaces) fits a path: its letters in order, in the name rather than the folders (unless it
// holds a "/"), at the start of words and in one piece. Shorter paths first. → score, or -1
function rank(path, lower, q) {
  const name = lower.lastIndexOf('/') + 1;
  let score = q.includes('/') ? -1 : rankFrom(path, lower, q, name);
  if (score >= 0) score += 300;
  else if (name || q.includes('/')) score = rankFrom(path, lower, q, 0);
  return score < 0 ? -1 : score - path.length / 50;
}

module.exports = { filterOf, piecesOf, mayHold, literalsIn, compile, search, replaceText, globs, rank };
