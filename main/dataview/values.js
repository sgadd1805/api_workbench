'use strict';
// The values of Dataview's query language: text, numbers, yes/no, dates and durations (luxon's), links, lists, objects, null.
const { DateTime, Duration } = require('luxon');

const SETTINGS = { renderNullAs: '\\-', defaultDateFormat: 'MMMM dd, yyyy', defaultDateTimeFormat: 'h:mm a - MMMM dd, yyyy', tableIdColumnName: 'File', tableGroupColumnName: 'Group', showResultCount: true };
const titleOf = (path) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');
const headingOf = (s) => s.replace(/[^0-9\p{L}\p{Extended_Pictographic}\u200d\ufe0f_-]+/gu, ' ').trim();

// path: the file from the vault, or what was written when no file fits. type: 'file' | 'header' | 'block', which says what subpath is.
class Link {
  constructor(o) { this.path = o.path; this.display = o.display; this.subpath = o.subpath; this.type = o.type || 'file'; this.embed = !!o.embed; }
  static read(inner, embed = false) { // what stands between [[ and ]]
    const bar = /(?<!\\)\|/.exec(inner), to = (bar ? inner.slice(0, bar.index) : inner).replace(/\\\|/g, '|'), display = bar ? inner.slice(bar.index + 1) : undefined;
    const [path, sub] = to.split('#^'); if (sub !== undefined) return new Link({ path, subpath: sub, type: 'block', embed, display });
    const hash = to.split('#'); return hash.length > 1 ? new Link({ path: hash[0], subpath: headingOf(hash[1]), type: 'header', embed, display }) : new Link({ path: to, embed, display });
  }
  with(o) { return new Link({ ...this, ...o }); }
  get inner() { const esc = (s) => String(s).replace(/\|/g, '\\|'); return esc(this.path) + (this.type === 'header' ? `#${esc(this.subpath)}` : this.type === 'block' ? `#^${esc(this.subpath)}` : ''); }
  get text() { return this.display || titleOf(this.path) + (this.type === 'file' ? '' : ` > ${this.subpath}`); }
  toString() { return `${this.embed ? '!' : ''}[[${this.inner}|${this.text}]]`; }
}
class WebLink { constructor(url, display) { this.url = url; this.display = display; } toString() { return `[${this.display ?? this.url}](${this.url})`; } }

// Objects have no prototype, so a field can have any name.
const object = (from) => Object.assign(Object.create(null), from);
const get = (o, key) => (Object.hasOwn(o, key) ? o[key] ?? null : null);

function typeOf(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object') return typeof v;
  return Array.isArray(v) ? 'array' : v instanceof Link ? 'link' : v instanceof WebLink ? 'widget' : DateTime.isDateTime(v) ? 'date' : Duration.isDuration(v) ? 'duration' : 'object';
}
const { compare: words } = new Intl.Collator();
const num = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// An order over all values. where(path): the file a link's path means
function compare(a, b, where = (p) => p) {
  const t = typeOf(a), u = typeOf(b);
  if (t === 'null' || u === 'null') return t === u ? 0 : t === 'null' ? -1 : 1;
  if (t !== u) return words(t, u);
  if (a === b) return 0;
  switch (t) {
    case 'string': return words(a, b);
    case 'number': case 'boolean': case 'date': case 'duration': return num(+a, +b);
    case 'link': return words(where(a.path), where(b.path)) || words(a.type, b.type) || words(a.subpath || '', b.subpath || '');
    case 'array': for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = compare(a[i], b[i], where); if (c) return c; } return a.length - b.length;
    case 'object': {
      const k = Object.keys(a).sort(), l = Object.keys(b).sort(), c = compare(k, l); if (c) return c;
      for (const x of k) { const d = compare(a[x], b[x], where); if (d) return d; }
      return 0;
    }
    default: return 0;
  }
}

function truthy(v) {
  switch (typeOf(v)) {
    case 'null': return false;
    case 'link': return !!v.path;
    case 'date': case 'duration': return +v !== 0;
    case 'array': return v.length > 0;
    case 'object': return Object.keys(v).length > 0;
    case 'widget': case 'function': return true;
    default: return !!v;
  }
}

const dateText = (d, s = SETTINGS) => { const l = d.toLocal(); return l.toFormat(l.hour || l.minute || l.second ? s.defaultDateTimeFormat : s.defaultDateFormat); };
const normal = (d) => d.shiftToAll().normalize();
const durationText = (d) => { const parts = Object.entries(normal(d).toObject()).filter(([, n]) => n); return parts.length ? Duration.fromObject(Object.fromEntries(parts)).toHuman() : '0 seconds'; };

function toText(v, s = SETTINGS, inside = false) {
  switch (typeOf(v)) {
    case 'null': return s.renderNullAs;
    case 'date': return dateText(v, s);
    case 'duration': return durationText(v);
    case 'array': { const t = v.map((x) => toText(x, s, true)).join(', '); return inside ? `[${t}]` : t; }
    case 'object': return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${toText(x, s, true)}`).join(', ')} }`;
    case 'function': return '<function>';
    default: return String(v);
  }
}

module.exports = { DateTime, Duration, Link, WebLink, SETTINGS, object, get, typeOf, compare, truthy, toText, dateText, durationText, normal, titleOf };
