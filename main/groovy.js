'use strict';
// Reads a Liquibase changelog written in Groovy (the Groovy DSL's `databaseChangeLog { … }`, Grails' `databaseChangeLog = { … }`) for
// main/changelog.js. The file is never run, only read: elements written out (changeSet, include, includeAll, property) become the same
// nodes that XML gives, with values that are text, numbers, simple variables, properties or those joined with +. Code that makes
// changes as it runs (loops, conditions, own methods) can't be read, and its lines are given back, so the page can say so.
//
// Must not require Electron at load time (tests run it in plain Node).

const lineAt = (text, at) => { let n = 1; for (let i = text.indexOf('\n'); i !== -1 && i < at; i = text.indexOf('\n', i + 1)) n++; return n; };

// ---- text → tokens: { t: 'id' | 'num' | 'str' | 'op', v, start, end, nl (first on its line), close (index of a bracket's other half) }
// A str's v is a list of its parts: text, or the tokens of a ${…}.

const SPACE = /(?:[ \t\r\f\uFEFF]|\\\r?\n)+/y, ID = /[\p{L}_$][\p{L}\p{N}_$]*/uy, PATH = /[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*/uy;
const NUM = /0[xX][\da-fA-F_]+[lLiIgG]?|0[bB][01_]+[lLiIgG]?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[lLiIgGfFdD]?/y;
const OP = /\*\*=|<=>|===|!==|\.\.<|\?\.|\*\.|\.\.|->|\+\+|--|&&|\|\||==~|==|!=|<=|>=|=~|\?:|\?=|[-+*/%&|^]=|::|[^\s]/y;
const QUOTES = [['"""', '"""'], ["'''", "'''"], ['"', '"'], ["'", "'"], ['$/', '/$'], ['/', '/']];
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', s: ' ' };
const PAIRS = { '(': ')', '[': ']', '{': '}' };

function tokenize(text) {
  const fail = (what, at) => { throw new Error(`${what} on line ${lineAt(text, at)}`); };
  const match = (re, at) => { re.lastIndex = at; return re.exec(text)?.[0]; };

  // → { parts, end } | null when a /…/ isn't closed, so it was a division
  function string(at, [open, close], depth) {
    const parts = [], live = open[0] !== "'", slashy = open === '/', dollar = open === '$/', oneLine = open.length === 1 && !slashy;
    let i = at + open.length, chunk = '', from = i;
    const flush = () => { chunk += text.slice(from, i); };
    for (;;) {
      const c = text[i];
      if (c === undefined || (oneLine && c === '\n')) { if (slashy) return null; fail('A text isn\'t closed', at); }
      if (dollar && c === '$' && (text[i + 1] === '$' || text[i + 1] === '/')) { flush(); chunk += text[i + 1]; from = i += 2; continue; }
      if (text.startsWith(close, i)) { flush(); if (chunk || !parts.length) parts.push(chunk); return { parts, end: i + close.length }; }
      if (c === '\\' && !dollar) {
        if (slashy) { if (text[i + 1] === '/') { flush(); chunk += '/'; from = i += 2; } else i++; continue; }
        flush();
        const code = /\\(?:u+([\da-fA-F]{4})|([0-3]?[0-7]{1,2})|(\r?\n)|([\s\S]))/y; code.lastIndex = i;
        const m = code.exec(text); if (!m) fail('A text isn\'t closed', at);
        chunk += m[1] ? String.fromCharCode(parseInt(m[1], 16)) : m[2] ? String.fromCharCode(parseInt(m[2], 8)) : m[3] ? '' : ESCAPES[m[4]] ?? m[4];
        from = i += m[0].length; continue;
      }
      if (c === '$' && live) {
        const braces = text[i + 1] === '{', path = braces ? null : match(PATH, i + 1);
        if (braces || path) {
          flush(); if (chunk) parts.push(chunk); chunk = '';
          if (braces) { const inner = lex(i + 2, depth + 1); parts.push(inner.tokens); i = inner.end; } else { parts.push([{ t: 'id', v: path }]); i += 1 + path.length; }
          from = i; continue;
        }
      }
      i++;
    }
  }

  // Up to the end, or inside a text up to the } that closes its ${
  function lex(at, depth) {
    if (depth > 50) fail('Texts are nested too deeply', at);
    const tokens = [], open = [];
    let i = at, nl = true;
    const push = (t, v, end) => { tokens.push({ t, v, start: i, end, nl }); nl = false; i = end; };
    while (i < text.length) {
      const c = text[i], space = match(SPACE, i);
      if (space) { i += space.length; continue; }
      if (c === '\n') { nl = true; i++; continue; }
      if (text.startsWith('//', i)) { i = text.indexOf('\n', i); if (i === -1) i = text.length; continue; }
      if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); if (end === -1) fail('A comment isn\'t closed', i); if (text.slice(i, end).includes('\n')) nl = true; i = end + 2; continue; }
      const quote = QUOTES.find(([q]) => text.startsWith(q, i)), last = tokens.at(-1);
      // After a value, a / divides
      const divides = quote?.[0] === '/' && last && !nl && (last.t !== 'op' || ')]}'.includes(last.v));
      const s = quote && !divides && string(i, quote, depth);
      if (s) { push('str', s.parts, s.end); continue; }
      const num = match(NUM, i); if (num) { push('num', num, i + num.length); continue; }
      const id = match(ID, i); if (id) { push('id', id, i + id.length); continue; }
      const op = match(OP, i);
      if (op === '}' && !open.length && depth) return { tokens, end: i + 1 };
      if (PAIRS[op]) open.push(tokens.length);
      else if (op === ')' || op === ']' || op === '}') {
        const from = open.pop(); if (from === undefined || PAIRS[tokens[from].v] !== op) fail(`${op} closes nothing`, i);
        tokens[from].close = tokens.length;
      }
      push('op', op, i + op.length);
    }
    if (open.length) fail(`${tokens[open.at(-1)].v} isn't closed`, tokens[open.at(-1)].start);
    if (depth) fail('A ${ isn\'t closed', at);
    return { tokens, end: i };
  }
  return lex(text.startsWith('#!') ? Math.max(text.indexOf('\n'), 0) : 0, 0).tokens;
}

// ---- tokens → statements and calls. A range is [from, to) in the list of tokens.

const is = (tok, v) => tok?.t === 'op' && tok.v === v;
const CARRIES_ON = /^(?:[,=+*%<>&|^?:~!.([{]|-|\/|->|&&|\|\||[=!<>]=|[-+*/%&|^]=|\?[.:=]|\*\.|\.\.<?|=~|==~|<=>)$/; // at the end of a line
const CARRIED_ON = /^(?:\.|\?\.|\*\.|\?|:|\?:|&&|\|\|)$/; // at the start of the next
const after = (tokens, i) => (tokens[i].close ?? i) + 1;

function* statements(tokens, from, to) {
  let start = from;
  for (let i = from; i < to; i = after(tokens, i)) {
    const tok = tokens[i], last = tokens[i - 1];
    if (is(tok, ';')) { if (i > start) yield [start, i]; start = i + 1; } else if (tok.nl && i > start && !(last.t === 'op' && CARRIES_ON.test(last.v)) && !(tok.t === 'op' && CARRIED_ON.test(tok.v))) { yield [start, i]; start = i; }
  }
  if (to > start) yield [start, to];
}

function split(tokens, from, to) { // at the commas
  const out = []; let start = from;
  for (let i = from; i < to; i = after(tokens, i)) if (is(tokens[i], ',')) { out.push([start, i]); start = i + 1; }
  if (to > start) out.push([start, to]);
  return out;
}

// name(a: 1) { … }, name a: 1, name 'x', name { … } → { name, named: Map(key → range), plain: [range], body: range | null } | null for anything else
function call(tokens, from, to) {
  if (tokens[from]?.t !== 'id') return null;
  const out = { name: tokens[from].v, named: new Map(), plain: [], body: null };
  const closure = (i) => is(tokens[i], '{') && tokens[i].close === to - 1;
  let i = from + 1, args = [];
  if (is(tokens[i], '(')) {
    args = split(tokens, i + 1, tokens[i].close); i = tokens[i].close + 1;
    if (i < to) { if (!closure(i)) return null; args.push([i, to]); }
  } else if (i < to) {
    if (tokens[i].t === 'op' && !(is(tokens[i], '{') ? closure(i) : is(tokens[i], '['))) return null;
    args = split(tokens, i, to);
  }
  for (const [a, b] of args) {
    if (is(tokens[a], '{') && tokens[a].close === b - 1) { if (out.body) return null; out.body = [a + 1, b - 1]; } else if (b - a > 2 && is(tokens[a + 1], ':') && (tokens[a].t === 'id' || (tokens[a].t === 'str' && tokens[a].v.length === 1 && typeof tokens[a].v[0] === 'string'))) out.named.set(tokens[a].t === 'id' ? tokens[a].v : tokens[a].v[0], [a + 2, b]);
    else if (is(tokens[a], '*') || is(tokens[a + 1], ':') || is(tokens[after(tokens, a)], ':')) return null; // *:map, (key): value
    else out.plain.push([a, b]);
  }
  return out;
}

// ---- values

const UNKNOWN = Symbol('made by code');
const number = (s) => { // as Java prints it
  const plain = s.replace(/_/g, ''), whole = /^(0[xXbB][\da-fA-F]+?|\d+)[lLiIgG]?$/.exec(plain)?.[1];
  if (whole) return String(/^0[0-7]+$/.test(whole) ? BigInt(`0o${whole.slice(1)}`) : BigInt(whole));
  return /^\d+\.\d+[gG]?$/.test(plain) ? plain.replace(/[gG]$/, '') : UNKNOWN;
};

// vars: Map(name → text | null | UNKNOWN); property: (name) → text | undefined. → { v: text | null | UNKNOWN, num }
function evaluate(tokens, from, to, vars, property) {
  const known = (name) => (vars.has(name) ? vars.get(name) : property(name) ?? UNKNOWN);
  let out = null;
  for (let i = from; i < to; i += 2) {
    const tok = tokens[i]; let v = UNKNOWN;
    if (i > from && !is(tokens[i - 1], '+')) return UNKNOWN;
    if (tok.t === 'num') v = number(tok.v);
    else if (tok.t === 'id') v = tok.v === 'null' ? null : tok.v === 'true' || tok.v === 'false' ? tok.v : known(tok.v);
    else if (tok.t === 'str') { v = ''; for (const p of tok.v) { const x = typeof p === 'string' ? p : evaluate(p, 0, p.length, vars, property); if (x === UNKNOWN) return UNKNOWN; v += x; } }
    if (v === UNKNOWN) return UNKNOWN;
    if (out && !(out.text || tok.t === 'str')) return UNKNOWN; // 1 + 2 adds up
    out = { v: out ? `${out.v}${v}` : v, text: out?.text || tok.t === 'str' };
  }
  return out && !is(tokens[to - 1], '+') ? out.v : UNKNOWN;
}

// ---- the changelog

const ELEMENTS = new Set(['changeSet', 'include', 'includeAll', 'property']);
const QUIET = new Set(['println', 'print', 'printf', 'log', 'preConditions', 'removeChangeSetProperty', 'import', 'package']); // adds no changes
const DECLARES = new Set(['def', 'final', 'var', 'String', 'GString', 'int', 'Integer', 'long', 'Long', 'boolean', 'Boolean', 'BigDecimal', 'List', 'Map', 'Closure', 'static', 'private']);
const NAMED = ['id', 'author', 'logicalFilePath', 'filePath', 'file', 'path']; // without these an element can't be placed

// property: (name) → the value of a changelog property set so far
// → { attrs, children, unread }. children has to be gone through in order, each one used before the next is asked for, since a
//   property can be used in a later value. Then unread holds the places of code that may make changes, and of elements with a
//   value that code works out: { changes: [position], values: [position] }
function parseGroovy(text, property = () => undefined) {
  const tokens = tokenize(text), vars = new Map(), unread = { changes: [], values: [] };

  // A variable that is changed by code that isn't followed has no known value from there on.
  const forget = (from, to) => {
    for (let i = from; i < to; i++) {
      const next = tokens[i + 1], last = tokens[i - 1];
      if (tokens[i].t === 'id' && vars.has(tokens[i].v) && ((next?.t === 'op' && /^(?:=|\+\+|--|\?=|\*\*=|[-+*/%&|^]=)$/.test(next.v)) || is(last, '++') || is(last, '--'))) vars.set(tokens[i].v, UNKNOWN);
    }
  };
  // def x = 'a', x = 'a' → true
  const assigns = (from, to, into = vars) => {
    let at = from; while (at < to && !is(tokens[at], '=') && !'({'.includes(tokens[at].t === 'op' ? tokens[at].v : ' ')) at++;
    const declared = tokens[from].t === 'id' && DECLARES.has(tokens[from].v), name = tokens[at - 1];
    if (at < to && is(tokens[at], '=') && name?.t === 'id' && !is(tokens[at - 2], '.')) { const v = evaluate(tokens, at + 1, to, into, property); forget(at + 1, to); into.set(name.v, v); return true; }
    if (declared) { forget(from, to); if (at === to && name?.t === 'id') into.set(name.v, null); }
    return declared;
  };
  const read = ([from, to], { name, named, plain, body }, known) => {
    const attrs = Object.create(null), unknown = [];
    for (const [k, [a, b]] of named) { const v = evaluate(tokens, a, b, known, property); if (v === UNKNOWN) unknown.push(k); else if (v !== null) attrs[k] = v; }
    return { node: { name, attrs, children: [], start: tokens[from].start, end: tokens[to - 1].end }, unknown, plain, body };
  };
  // What a changeset does, for its few words
  const inside = ([from, to]) => {
    const own = new Map(vars), out = [];
    for (const s of statements(tokens, from, to)) {
      const c = call(tokens, ...s);
      if (assigns(...s, own) || QUIET.has(c?.name) && c.name !== 'preConditions') continue;
      out.push(!c || /^(?:if|for|while|switch|try|return)$/.test(c.name) ? { name: 'groovyCode', attrs: {}, children: [] } : read(s, c, own).node);
    }
    return out;
  };

  function* body([from, to]) {
    for (const s of statements(tokens, from, to)) {
      const c = call(tokens, ...s), at = tokens[s[0]].start;
      if (c && ELEMENTS.has(c.name)) {
        const { node, unknown, plain, body: block } = read(s, c, vars), set = node.name === 'changeSet';
        if (plain.length || (set && !block) || unknown.some((k) => NAMED.includes(k))) { (node.name === 'property' ? unread.values : unread.changes).push(at); forget(...s); continue; }
        if (unknown.length) { unread.values.push(at); if (node.name === 'property') continue; }
        if (set) node.children = inside(block);
        yield node;
        forget(...s);
      } else if (QUIET.has(tokens[s[0]].v)) forget(...s);
      else if (!assigns(...s)) { unread.changes.push(at); forget(...s); }
      else if (tokens.slice(...s).some((x) => x.t === 'id' && x.v !== 'property' && ELEMENTS.has(x.v))) unread.changes.push(at); // def made = names.collect { changeSet(…) }
    }
  }

  // The file's own statements around databaseChangeLog: only variables matter, as nothing else there can add changes
  const root = (s) => {
    if (tokens[s[0]].v !== 'databaseChangeLog' || tokens[s[0]].t !== 'id') return null;
    if (is(tokens[s[0] + 1], '=')) { const open = s[0] + 2; return is(tokens[open], '{') && tokens[open].close === s[1] - 1 ? { attrs: Object.create(null), body: [open + 1, s[1] - 1] } : null; }
    const c = call(tokens, ...s); if (!c?.body || c.plain.length) return null;
    const { node, unknown } = read(s, c, vars); if (unknown.length) unread.values.push(node.start);
    return { attrs: node.attrs, body: c.body };
  };
  const top = statements(tokens, 0, tokens.length);
  let first = null;
  for (let s = top.next(); !s.done; s = top.next()) { first = root(s.value); if (first) break; if (!assigns(...s.value)) forget(...s.value); }
  if (!first) throw new Error('It has no databaseChangeLog');
  function* children() {
    yield* body(first.body);
    for (const s of top) { const more = root(s); if (more) yield* body(more.body); else if (!assigns(...s)) forget(...s); }
  }
  return { attrs: first.attrs, children: children(), unread };
}

module.exports = { parseGroovy };
