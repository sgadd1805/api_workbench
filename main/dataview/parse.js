'use strict';
// Reads Dataview queries (TABLE, LIST, TASK, CALENDAR and their FROM, WHERE, SORT, GROUP BY, FLATTEN, LIMIT), its expressions, and
// the values written in notes (`due:: 2026-12-30`). An expression becomes { type, … }; engine.js works it out.
const { DateTime, Duration, Link, normal } = require('./values');

const NAME = /[\p{L}\p{Extended_Pictographic}](?:[0-9\p{L}\p{M}_-]|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f)*/uy;
const TAG = /#[^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]*/y;
const STRING = /"((?:[^"\\]|\\[\s\S])*)"/y;
const NUMBER = /-?\d+(?:\.\d+)?/y;
const LINK = /(!?)\[\[([^[\]]*?)\]\]/y;
const DATE = /(\d{4})-(\d{2})(?:-(\d{2})(?:T(\d{2})(?::(\d{2})(?::(\d{2})(?:\.(\d{3}))?(Z|[+-]\d{1,2}(?::\d{2})?|\[[0-9A-Za-z+\-/_]+\])?)?)?)?)?/y;
const UNITS = { year: 'years|year|yrs|yr', month: 'months|month|mos|mo', week: 'weeks|week|wks|wk|w', day: 'days|day|d', hour: 'hours|hour|hrs|hr|h', minute: 'minutes|minute|mins|min|m', second: 'seconds|second|secs|sec|s' };
const UNIT = new Map(Object.entries(UNITS).flatMap(([u, all]) => all.split('|').map((x) => [x, u])));
const AMOUNT = new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s*(${[...UNIT.keys()].sort((a, b) => b.length - a.length).join('|')})`, 'y');
const NOT_NAMES = new Set(['FROM', 'WHERE', 'LIMIT', 'GROUP', 'FLATTEN']);
const day = () => DateTime.local().startOf('day');
const DAYS = { now: () => DateTime.local(), today: day, yesterday: () => day().minus({ days: 1 }), tomorrow: () => day().plus({ days: 1 }) };
for (const [k, unit] of [['w', 'week'], ['m', 'month'], ['y', 'year']]) {
  DAYS[`so${k}`] = DAYS[`start-of-${unit}`] = () => DateTime.local().startOf(unit);
  DAYS[`eo${k}`] = DAYS[`end-of-${unit}`] = () => DateTime.local().endOf(unit);
}

const unescape = (s) => s.replace(/\\([\s\S])/g, (m, c) => (c === '"' || c === '\\' ? c : m));
function dateOf(m) {
  const [, year, month, d, hour, minute, second, millisecond, zone] = m;
  const at = DateTime.fromObject(Object.fromEntries(Object.entries({ year, month, day: d, hour, minute, second, millisecond }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, +v])));
  return zone ? at.setZone(zone === 'Z' ? 'utc' : zone[0] === '[' ? zone.slice(1, -1) : `UTC${zone}`, { keepLocalTime: true }) : at;
}

class Reader {
  constructor(text) { this.text = text; this.at = 0; this.far = 0; this.wanted = ''; }
  take(re) { re.lastIndex = this.at; const m = re.exec(this.text); if (m) this.at = re.lastIndex; return m; }
  space() { this.take(/\s*/y); }
  has(s) { if (!this.text.startsWith(s, this.at)) return false; this.at += s.length; return true; }
  // Goes back to where it was when `read` finds nothing.
  maybe(read) { const at = this.at, r = read(); if (r === null || r === undefined || r === false) { this.at = at; return null; } return r; }
  fail(wanted) {
    const before = this.text.slice(0, this.at), line = before.split('\n').length, next = /^\s*(\S{0,24})/.exec(this.text.slice(this.at))[1];
    throw new Error(`Line ${line}: expected ${wanted}${next ? `, but found "${next}"` : ', but the query ends here'}`);
  }

  // ---- single values
  string() { const m = this.take(STRING); return m ? unescape(m[1]) : null; }
  date() { return this.maybe(() => { const m = this.take(DATE), d = m && dateOf(m); return d?.isValid ? d : null; }); }
  duration() {
    let sum = null;
    for (;;) {
      const m = this.maybe(() => { if (sum) this.take(/\s*,?\s*/y); return this.take(AMOUNT); }); if (!m) return sum;
      const one = Duration.fromObject({ [UNIT.get(m[2])]: +m[1] }); sum = sum ? sum.plus(one) : one;
    }
  }
  link() { const m = this.take(LINK); return m ? Link.read(m[2], !!m[1]) : null; }

  // ---- expressions
  list(end, one) {
    const out = []; this.space();
    if (this.has(end)) return out;
    for (;;) { out.push(one()); this.space(); if (this.has(end)) return out; if (!this.has(',')) this.fail(`"," or "${end}"`); this.space(); }
  }
  atom() {
    const lit = (value) => ({ type: 'literal', value }), c = this.text[this.at];
    const link = this.link(); if (link) return lit(link);
    if (c === '!') { this.at++; return { type: 'not', of: this.postfix() }; }
    if (c === '[') { this.at++; return { type: 'list', of: this.list(']', () => this.expression()) }; }
    if (c === '{') { this.at++; return { type: 'object', of: this.list('}', () => { const k = this.take(NAME)?.[0] ?? this.string(); if (k === null) this.fail('a name'); this.space(); if (!this.has(':')) this.fail('":"'); this.space(); return [k, this.expression()]; }) }; }
    if (c === '(') {
      const names = this.maybe(() => { this.at++; this.space(); const out = []; for (let m; (m = this.take(NAME));) { out.push(m[0]); this.space(); if (!this.has(',')) break; this.space(); } if (!this.has(')')) return null; this.space(); return this.has('=>') ? out : null; });
      if (names) { this.space(); return { type: 'lambda', names, of: this.expression() }; }
      this.at++; this.space(); const e = this.expression(); this.space(); if (!this.has(')')) this.fail('")"'); return e;
    }
    if (c === '"') { const s = this.string(); if (s === null) this.fail('a closing quote'); return lit(s); }
    const n = this.take(NUMBER); if (n) return lit(+n[0]);
    const whole = this.maybe(() => {
      const f = this.take(/(date|dur)\(\s*/y); if (!f) return null;
      const word = f[1] === 'date' && this.take(/[a-z-]+/y)?.[0], v = f[1] === 'dur' ? this.duration() : word ? Object.hasOwn(DAYS, word) && DAYS[word]() : this.date();
      this.space(); return v && this.has(')') ? lit(v) : null;
    });
    if (whole) return whole;
    const name = this.maybe(() => { const m = this.take(NAME); return m && !NOT_NAMES.has(m[0].toUpperCase()) ? m[0] : null; }); if (!name) this.fail('a field or a value');
    return /^([Tt]rue|[Ff]alse)$/.test(name) ? lit(/^t/i.test(name)) : name === 'null' ? lit(null) : { type: 'name', name };
  }
  postfix() {
    let e = this.atom();
    for (;;) {
      if (this.has('.')) { const m = this.take(NAME); if (!m) this.fail('a field\'s name after "."'); e = { type: 'index', of: e, by: { type: 'literal', value: m[0] } }; }
      else if (this.has('[')) { this.space(); const by = this.expression(); this.space(); if (!this.has(']')) this.fail('"]"'); e = { type: 'index', of: e, by }; }
      else if (this.has('(')) e = { type: 'call', of: e, args: this.list(')', () => this.expression()) };
      else return e;
    }
  }
  chain(one, op) {
    let e = one();
    for (;;) { const m = this.maybe(() => { this.space(); return this.take(op); }); if (!m) return e; this.space(); e = { type: 'op', op: { and: '&', or: '|' }[m[0].toLowerCase()] || m[0], a: e, b: one() }; }
  }
  expression() {
    const times = () => this.chain(() => this.postfix(), /[*%]|\/(?!\/)/y), plus = () => this.chain(times, /[+-]/y), than = () => this.chain(plus, />=|<=|!=|[><=]/y);
    return this.chain(than, /(?:and|or)(?![\p{L}\d_-])|[&|]/iuy);
  }

  // ---- queries
  source() {
    const one = () => {
      if (this.has('(')) { this.space(); const s = this.source(); this.space(); if (!this.has(')')) this.fail('")"'); return s; }
      if (this.has('-') || this.has('!')) return { type: 'not', of: one() };
      const out = this.has('outgoing('); if (out) this.space();
      const l = this.link(); if (l) { if (out && !(this.space(), this.has(')'))) this.fail('")"'); return { type: out ? 'from' : 'to', link: l }; }
      const s = this.string(); if (s !== null) return { type: 'folder', folder: s };
      const t = this.take(TAG); if (t) return { type: 'tag', tag: t[0] };
      if (this.take(/csv\(/y)) throw new Error('CSV files can\'t be queried here yet, only notes');
      return this.fail('a "folder", a #tag or a [[link]]');
    };
    return this.chain(one, /(?:and|or)(?![\p{L}\d_-])|[&|]/iuy);
  }
  gap() { while (this.take(/\s+|\/\/[^\n]*/y)); } // and comments
  named() {
    const from = this.at, of = this.expression(), written = this.text.slice(from, this.at).split(/[\r\n]+/).map((x) => x.trim()).join('');
    const as = this.maybe(() => (this.take(/\s+as\s+/iy) ? this.take(NAME)?.[0] ?? this.string() : null));
    return { name: as ?? written, of };
  }
  several(one) { const out = [one()]; while (this.maybe(() => { this.space(); return this.has(','); })) { this.space(); out.push(one()); } return out; }
  clauseNext() { this.gap(); return this.at >= this.text.length || /^(?:from|where|sort|limit|flatten|group\s+by)\s/i.test(this.text.slice(this.at, this.at + 40)); }
  query() {
    this.gap();
    const type = this.take(/(?:table|list|task|calendar)(?![\p{L}\d_-])/iuy)?.[0].toLowerCase(); if (!type) this.fail('TABLE, LIST, TASK or CALENDAR');
    const q = { type, id: true, fields: [], from: null, steps: [] }; this.gap();
    if ((type === 'table' || type === 'list') && this.take(/without\s+id(?![\p{L}\d_-])/iuy)) q.id = false;
    if (type !== 'task' && (type === 'calendar' || !this.clauseNext())) q.fields = type === 'table' ? this.several(() => this.named()) : [this.named()];
    this.gap();
    if (this.take(/from\s+/iy)) { q.from = this.source(); this.gap(); }
    while (this.at < this.text.length) {
      const word = this.take(/(where|sort|limit|flatten|group\s+by)\s+/iy)?.[1].toLowerCase();
      if (!word) this.fail(this.take(/from\s/iy) ? 'only one FROM, right after the first line' : 'WHERE, SORT, GROUP BY, FLATTEN or LIMIT');
      if (word === 'where' || word === 'limit') q.steps.push({ type: word, of: this.expression() });
      else if (word === 'sort') q.steps.push({ type: 'sort', by: this.several(() => { const of = this.expression(), d = this.maybe(() => { this.space(); return this.take(/(?:ascending|descending|asc|desc)(?![\p{L}\d_-])/iuy); }); return { of, down: /^desc/i.test(d?.[0] || '') }; }) });
      else q.steps.push({ type: word === 'flatten' ? 'flatten' : 'group', ...this.named() });
      this.gap();
    }
    return q;
  }
}

const parseQuery = (text) => new Reader(text).query();
function parseExpression(text) { const r = new Reader(text.trim()), e = r.expression(); if (r.at < r.text.length) r.fail('the end of the expression'); return e; }

// A value as it's written in a note → what it is, or its own text when it's nothing special
function parseValue(text) {
  const s = text.trim(); if (!s) return null;
  const r = new Reader(s), none = {}, end = () => r.at >= s.length;
  const one = () => {
    const d = r.date(); if (d) return d;
    const u = r.duration(); if (u) return normal(u);
    const str = r.string(); if (str !== null) return str;
    const t = r.take(TAG); if (t) return t[0];
    const l = r.link(); if (l) return l;
    const b = r.take(/true|false|True|False/y); if (b) return /^t/i.test(b[0]);
    const n = r.take(NUMBER); if (n) return +n[0];
    return none;
  };
  const first = one(); if (first === none) return s; if (end()) return first;
  const all = [first];
  while (r.take(/\s*,\s*/y)) { if (end()) return all; const v = one(); if (v === none) return s; all.push(v); if (end()) return all; }
  return s;
}
// A property's text: a date, a duration or a link on its own is one
function parseProperty(text) {
  for (const kind of ['date', 'duration', 'link']) { const r = new Reader(text), v = r[kind](); if (v && r.at === text.length) return kind === 'duration' ? normal(v) : v; }
  return text;
}

module.exports = { parseQuery, parseExpression, parseValue, parseProperty, Reader };
