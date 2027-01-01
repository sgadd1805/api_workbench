'use strict';
// The functions of Dataview's query language. A function gets (tools, ...values); tools: { s: settings, where(path), index(value, key) }
const { DateTime, Link, WebLink, object, typeOf, compare, truthy, toText, normal } = require('./values');
const { Reader } = require('./parse');

const LONGEST = 1e6; // of a text a function makes
const isNull = (v) => v === null || v === undefined;
// fn, done for each element where one of these arguments (by place) is a list
const each = (places, fn) => function run(t, ...a) {
  const lists = places.filter((i) => Array.isArray(a[i])); if (!lists.length) return fn(t, ...a);
  return Array.from({ length: Math.min(...lists.map((i) => a[i].length)) }, (_, k) => run(t, ...a.map((v, i) => (lists.includes(i) ? v[k] : v))));
};
// null when its first argument is null
const some = (fn) => (t, ...a) => (isNull(a[0]) ? null : fn(t, ...a));
const want = (name, v, ...types) => { if (!types.includes(typeOf(v))) throw new Error(`${name}() can't use ${/^[aeiou]/.test(typeOf(v)) ? 'an' : 'a'} ${typeOf(v)} here`); return v; };
const regex = (p, flags) => { try { return new RegExp(p, flags); } catch { throw new Error(`"${p}" is not a regular expression`); } };
const pad = (name, left) => each([0, 1, 2], some((_t, s, n, by = ' ') => { want(name, s, 'string'); if (want(name, n, 'number') > LONGEST) throw new Error('That text would be too long'); return left ? s.padStart(n, by ?? ' ') : s.padEnd(n, by ?? ' '); }));
const list = (v) => (Array.isArray(v) ? v : isNull(v) ? [] : [v]);
const numeric = (name, fn) => each([0], some((_t, v, ...a) => fn(want(name, v, 'number'), ...a)));
const best = (sign) => (t, ...a) => list(a.length === 1 ? a[0] : a).filter((x) => !isNull(x)).reduce((x, y) => (isNull(x) || sign * compare(y, x, t.where) > 0 ? y : x), null);
const bestBy = (sign) => some((t, a, fn) => { let hit = null, value = null; for (const x of list(a)) { const v = fn(x); if (isNull(v)) continue; if (isNull(value) || sign * compare(v, value, t.where) > 0) { hit = x; value = v; } } return hit; });
const PLUS = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '&': (a, b) => truthy(a) && truthy(b), '|': (a, b) => truthy(a) || truthy(b) };
const total = (t, a, op) => { const l = list(a).filter((x) => !isNull(x)); return l.length ? l.slice(1).reduce((x, y) => t.op(op, x, y), l[0]) : null; };

function dateFrom(t, v, format) {
  if (typeOf(v) === 'date') return v;
  if (typeOf(v) === 'link') { const page = t.index(v, 'file'), day = page && page.day; if (day) return day; for (const s of [v.path, v.display]) { const m = s && /\d{4}-\d{2}-\d{2}/.exec(s); if (m) return dateFrom(t, m[0]); } return null; }
  if (typeof v !== 'string') return null;
  if (format) { const d = /^[xX]$/.test(format) && /^-?\d+$/.test(v.trim()) ? DateTime.fromMillis(+v * (format === 'X' ? 1000 : 1)) : DateTime.fromFormat(v, format); return d.isValid ? d : null; }
  const r = new Reader(v.trim()), d = r.date(); return d && r.at === r.text.length ? d : null;
}
// ignoring: capitals. inText: a list's texts are looked into as well
function holds(t, v, x, { ignoring = false, inText = true } = {}) {
  const low = (s) => (ignoring && typeof s === 'string' ? s.toLowerCase() : s);
  switch (typeOf(v)) {
    case 'null': return false;
    case 'object': return typeof x === 'string' && (ignoring ? Object.keys(v).some((k) => low(k) === low(x)) : Object.hasOwn(v, x));
    case 'array': return v.some((y) => (Array.isArray(y) || (inText && typeof y === 'string' && typeof x === 'string') ? holds(t, y, x, { ignoring, inText }) : compare(low(y), low(x), t.where) === 0));
    case 'string': return typeof x === 'string' && low(v).includes(low(x));
    default: return compare(v, x, t.where) === 0;
  }
}
const contains = (opts) => each([1], (t, v, x) => holds(t, v, x, opts));
const every = (test) => (_t, ...a) => { const fn = a.length === 2 && typeof a[1] === 'function' ? a[1] : null; return test(list(a.length === 1 || fn ? a[0] : a), (x) => truthy(fn ? fn(x) : x)); };

const FUNCTIONS = {
  // ---- making values
  object(_t, ...a) { if (a.length % 2) throw new Error('object() needs a value for each name'); const o = object(); for (let i = 0; i < a.length; i += 2) o[want('object', a[i], 'string')] = a[i + 1]; return o; },
  list: (_t, ...a) => a, array: (_t, ...a) => a,
  date: each([0], dateFrom),
  dur: each([0], (_t, v) => { if (typeOf(v) === 'duration' || isNull(v)) return v; const r = new Reader(String(v).trim()), d = r.duration(); return d && r.at === r.text.length ? d : null; }),
  number: each([0], (_t, v) => { if (typeof v === 'number') return v; const m = /-?\d+(?:\.\d+)?/.exec(isNull(v) ? '' : String(v)); return m ? +m[0] : null; }),
  string: each([0], (t, v) => toText(v, t.s)),
  link: each([0, 1], some((t, v, display) => { const l = typeOf(v) === 'link' ? v : Link.read(want('link', v, 'string')); return isNull(display) ? l : l.with({ display: toText(display, t.s) }); })),
  embed: each([0], some((_t, v, on = true) => want('embed', v, 'link').with({ embed: truthy(on) }))),
  elink: each([0, 1], some((_t, v, display) => new WebLink(want('elink', v, 'string'), isNull(display) ? undefined : String(display)))),
  typeof: (_t, v) => typeOf(v),
  // ---- numbers
  round: numeric('round', (v, digits) => { if (!digits || digits <= 0) return Math.round(v); return Number(v.toFixed(Math.min(100, digits))); }),
  trunc: numeric('trunc', Math.trunc), floor: numeric('floor', Math.floor), ceil: numeric('ceil', Math.ceil),
  min: best(-1), max: best(1), minby: bestBy(-1), maxby: bestBy(1),
  sum: (t, ...a) => total(t, a.length > 1 ? a : a[0], '+'), product: (t, ...a) => total(t, a.length > 1 ? a : a[0], '*'),
  average: (t, ...a) => { const l = list(a.length > 1 ? a : a[0]).filter((x) => !isNull(x)); return l.length ? t.op('/', total(t, l, '+'), l.length) : null; },
  reduce(t, a, how) { const l = list(a); if (!l.length) return null; if (typeof how === 'string' && !Object.hasOwn(PLUS, how)) throw new Error('reduce() knows "+", "-", "*", "/", "&", "|" and a function'); return l.slice(1).reduce((x, y) => (typeof how === 'function' ? how(x, y) : t.op(how, x, y)), l[0]); },
  // ---- lists, objects
  contains: contains(), icontains: contains({ ignoring: true }), econtains: contains({ inText: false }),
  containsword: each([0, 1], some((_t, s, w) => new RegExp(`(?<![\\p{L}\\p{N}_])${want('containsword', w, 'string').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu').test(want('containsword', s, 'string')))),
  extract: each([0], some((t, v, ...keys) => object(Object.fromEntries(keys.map((k) => [k, t.index(v, k)]))))),
  sort: some((t, a, fn = (x) => x) => list(a).map((x) => [x, fn(x)]).sort((x, y) => compare(x[1], y[1], t.where)).map((x) => x[0])),
  reverse: some((_t, a) => (typeof a === 'string' ? [...a].reverse().join('') : [...list(a)].reverse())),
  length: (_t, v) => (typeOf(v) === 'object' ? Object.keys(v).length : isNull(v) ? 0 : want('length', v, 'array', 'string').length),
  nonnull: (_t, ...a) => list(a.length === 1 ? a[0] : a).filter((x) => !isNull(x)),
  firstvalue: (_t, ...a) => list(a.length === 1 ? a[0] : a).find((x) => !isNull(x)) ?? null,
  all: every((l, is) => l.every(is)), any: every((l, is) => l.some(is)), none: every((l, is) => !l.some(is)),
  join: some((t, a, by = ', ') => list(a).map((x) => toText(x, t.s)).join(by)),
  filter: some((_t, a, fn) => list(a).filter((x) => truthy(want('filter', fn, 'function')(x)))),
  map: some((_t, a, fn) => list(a).map((x) => want('map', fn, 'function')(x))),
  unique: some((t, a) => { const out = []; for (const x of [...list(a)].sort((p, q) => compare(p, q, t.where))) if (!out.length || compare(out.at(-1), x, t.where)) out.push(x); return out; }),
  flat: some((_t, a, deep = 1) => list(a).flat(deep)),
  slice: some((_t, a, from, to) => (typeof a === 'string' ? a : list(a)).slice(from ?? undefined, to ?? undefined)),
  // ---- text
  regextest: each([0, 1], (_t, p, s) => (isNull(p) || isNull(s) ? false : regex(p).test(s))),
  regexmatch: each([0, 1], (_t, p, s) => (isNull(p) || isNull(s) ? false : regex(p.startsWith('^') || p.endsWith('$') ? p : `^(?:${p})$`).test(s))),
  regexreplace: each([0, 1, 2], some((_t, s, p, by) => String(s).replace(regex(p, 'g'), by))),
  replace: each([0, 1, 2], some((_t, s, p, by) => want('replace', s, 'string').split(p).join(by))),
  lower: each([0], some((_t, s) => want('lower', s, 'string').toLowerCase())), upper: each([0], some((_t, s) => want('upper', s, 'string').toUpperCase())),
  split: each([0], some((_t, s, p, most) => want('split', s, 'string').split(regex(p), most ?? undefined).map((x) => x ?? ''))),
  startswith: each([0, 1], some((_t, s, x) => want('startswith', s, 'string').startsWith(x))), endswith: each([0, 1], some((_t, s, x) => want('endswith', s, 'string').endsWith(x))),
  padleft: pad('padleft', true), padright: pad('padright', false),
  substring: each([0], some((_t, s, from, to) => want('substring', s, 'string').substring(from, to ?? undefined))),
  truncate: each([0], some((_t, s, n, end = '...') => (want('truncate', s, 'string').length > n ? s.slice(0, Math.max(0, n - end.length)) + end : s))),
  // ---- others
  default: (_t, v, or) => (function fill(x, y) { return Array.isArray(x) ? x.map((z, i) => fill(z, Array.isArray(y) ? y[i] : y)) : isNull(x) ? y : x; }(v, or)), ldefault: (_t, v, or) => (isNull(v) ? or : v),
  choice: each([0], (_t, is, a, b) => (truthy(is) ? a : b)),
  display: each([0], (t, v) => (isNull(v) ? '' : typeOf(v) === 'link' ? v.text : typeOf(v) === 'widget' ? v.display ?? v.url : toText(v, t.s).replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|~~|==|`)(.+?)\1/g, '$2').replace(/(^|\W)[*_](.+?)[*_](?=\W|$)/g, '$1$2'))),
  hash(_t, seed, text = '', variant = 0) { let a = 0xdeadbeef ^ Number(variant || 0), b = 0x41c6ce57 ^ Number(variant || 0); for (const c of `${seed}${text ?? ''}`) { const n = c.codePointAt(0); a = Math.imul(a ^ n, 2654435761); b = Math.imul(b ^ n, 1597334677); } a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909); return 4294967296 * (2097151 & b) + (a >>> 0); },
  striptime: each([0], some((_t, d) => want('striptime', d, 'date').startOf('day'))),
  localtime: each([0], some((_t, d) => want('localtime', d, 'date').toLocal())),
  dateformat: each([0], some((_t, d, f) => want('dateformat', d, 'date').toFormat(f))),
  durationformat: each([0], some((_t, d, f) => want('durationformat', d, 'duration').toFormat(f))),
  currencyformat: each([0], some((_t, n, currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(want('currencyformat', n, 'number')))),
  meta: each([0], some((_t, l) => { want('meta', l, 'link'); return object({ display: l.display ?? null, embed: l.embed, path: l.path, subpath: l.subpath ?? null, type: l.type }); })),
};

// ---- the operators but for the comparisons
function op(t, sign, a, b) {
  const x = typeOf(a), y = typeOf(b);
  if (sign === '&') return truthy(a) && truthy(b); if (sign === '|') return truthy(a) || truthy(b);
  if (sign === '+' && (x === 'string' || y === 'string')) return toText(a, t.s) + toText(b, t.s);
  if (x === 'null' || y === 'null') return null;
  if (x === 'number' && y === 'number') return sign === '%' ? a % b : PLUS[sign](a, b);
  if (sign === '*' && ((x === 'string' && y === 'number') || (x === 'number' && y === 'string'))) { const [s, n] = x === 'string' ? [a, b] : [b, a]; if (s.length * n > LONGEST) throw new Error('That text would be too long'); return s.repeat(Math.max(0, n)); }
  if (sign === '-' && x === 'date' && y === 'date') return normal(a.diff(b, ['years', 'months', 'days', 'hours', 'minutes', 'seconds', 'milliseconds']));
  if ((sign === '+' || sign === '-') && y === 'duration' && (x === 'date' || x === 'duration')) return sign === '+' ? a.plus(b) : a.minus(b);
  if (sign === '+' && x === 'duration' && y === 'date') return b.plus(a);
  if (sign === '*' && x === 'duration' && y === 'number') return a.mapUnits((n) => n * b);
  if (sign === '*' && x === 'number' && y === 'duration') return b.mapUnits((n) => n * a);
  if (sign === '/' && x === 'duration' && y === 'number') return a.mapUnits((n) => n / b);
  if (sign === '/' && x === 'duration' && y === 'duration') return +a / +b;
  if (sign === '+' && x === 'array') return y === 'array' ? [...a, ...b] : [...a, b];
  if (sign === '+' && x === 'object' && y === 'object') return object({ ...a, ...b });
  throw new Error(`${x} ${sign} ${y} can't be worked out`);
}

module.exports = { FUNCTIONS, op };
