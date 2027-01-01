'use strict';
// Answers Dataview queries about the notes of a vault: runs what parse.js read over what notes.js knows, and makes of the result
// something a page can draw (renderer/app/views/dataview.js). It only reads. Nothing in a note is run as code.
const { DateTime, Link, SETTINGS, object, get, typeOf, compare, truthy, toText, dateText, durationText, titleOf } = require('./values');
const { parseQuery, parseExpression } = require('./parse');
const { FUNCTIONS, op } = require('./functions');

const MOST_ROWS = 200000, SHOWN = 1000, MOST_PARTS = 60000, DEEPEST = 4;
const ITEM = Symbol('item'); // on a list item's value: { path, item }
const folderOf = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const isImage = (p) => /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(p);
const DATE_PARTS = { year: 'year', month: 'month', weekyear: 'weekNumber', week: 'weekNumber', weekday: 'weekday', day: 'day', hour: 'hour', minute: 'minute', second: 'second', millisecond: 'millisecond' };

// notes: Map(path → { note: readNote's, size, ctime, mtime }); files: every path of the vault; starred: paths bookmarked in Obsidian
class Vault {
  constructor(notes, files, starred = new Set()) {
    this.notes = notes; this.starred = starred; this.pages = new Map(); this.byName = new Map(); this.found = new Map();
    for (const f of files) { const n = f.slice(f.lastIndexOf('/') + 1).toLowerCase(); if (!this.byName.has(n)) this.byName.set(n, []); this.byName.get(n).push(f); }
  }
  // The file a link in the note `from` means, or ''. The same choice as findWiki in renderer/app/mdlinks.js.
  resolve(target, from) {
    if (!target) return from;
    const here = folderOf(from), key = `${here}\0${target}`; if (this.found.has(key)) return this.found.get(key);
    const want = target.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase(), base = want.slice(want.lastIndexOf('/') + 1); let best = '', rank = Infinity;
    for (const end of ['', '.md', '.markdown']) for (const f of this.byName.get(base + end) || []) {
      const l = f.toLowerCase(); if (l !== want + end && !l.endsWith(`/${want}${end}`)) continue;
      const r = (folderOf(f) === here ? 0 : 1e6) + f.split('/').length * 1000 + f.length;
      if (r < rank || (r === rank && f < best)) { best = f; rank = r; }
    }
    this.found.set(key, best); return best;
  }
  at(link, from) {
    if (link.relative) { const parts = link.path[0] === '/' ? [] : folderOf(from).split('/').filter(Boolean); for (const p of link.path.split('/')) if (p === '..') parts.pop(); else if (p && p !== '.') parts.push(p); const f = parts.join('/'); if (this.byName.get(f.slice(f.lastIndexOf('/') + 1).toLowerCase())?.includes(f)) return link.with({ path: f }); }
    return link.with({ path: this.resolve(link.path, from) || link.path });
  }
  settle(v, from) { return typeOf(v) === 'link' ? this.at(v, from) : Array.isArray(v) ? v.map((x) => this.settle(x, from)) : typeOf(v) === 'object' ? object(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.settle(x, from)]))) : v; }
  outlinks(path, links) { const out = new Map(); for (const l of links) { const x = this.at(l, path).with({ subpath: undefined, type: 'file' }); if (!out.has(x.path)) out.set(x.path, x); } return [...out.values()]; }
  linkedFrom(path) {
    if (!this.back) { this.back = new Map(); for (const [p, { note }] of this.notes) for (const l of this.outlinks(p, note.links)) { if (!this.back.has(l.path)) this.back.set(l.path, []); this.back.get(l.path).push(p); } }
    return this.back.get(path) || [];
  }
  item(path, i) {
    const file = new Link({ path }), section = i.section ? Link.read(`x#${i.section}`).with({ path }) : file, children = i.children.map((c) => this.item(path, c)), task = i.status !== undefined;
    const link = i.blockId ? new Link({ path, subpath: i.blockId, type: 'block' }) : section;
    const full = (x) => (x.status === undefined || /x/i.test(x.status)) && x.children.every(full);
    return Object.assign(object(this.settle(i.fields, path)), { symbol: i.symbol, link, section, header: section, text: i.text, tags: i.tags, line: i.line, lineCount: i.lineCount, list: i.list, path, blockId: i.blockId, outlinks: this.outlinks(path, i.links), parent: i.parent?.line ?? null, children, subtasks: children, annotated: i.annotated, task,
      ...(task && { status: i.status, checked: i.status !== ' ', completed: /x/i.test(i.status), fullyCompleted: full(i) }), [ITEM]: { path, item: i } });
  }
  page(path) {
    if (this.pages.has(path)) return this.pages.get(path);
    const n = this.notes.get(path); if (!n) return null;
    const { note } = n, page = this.settle(note.fields, path), vault = this, name = titleOf(path), at = (ms) => DateTime.fromMillis(ms), file = object();
    const written = /(\d{4})-(\d{2})-(\d{2})/.exec(name) || /(\d{4})(\d{2})(\d{2})/.exec(name), named = written && DateTime.fromObject({ year: +written[1], month: +written[2], day: +written[3] }), own = [page.date].flat().find((x) => typeOf(x) === 'date');
    const day = named?.isValid ? named : own?.startOf('day');
    Object.assign(file, { name, path, folder: folderOf(path), ext: path.slice(path.lastIndexOf('.') + 1), link: new Link({ path }), size: n.size, ctime: at(n.ctime), cday: at(n.ctime).startOf('day'), mtime: at(n.mtime), mday: at(n.mtime).startOf('day'), aliases: note.aliases, etags: note.etags,
      tags: [...new Set(note.etags.flatMap((t) => t.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))))], starred: this.starred.has(path), ...(day && { day }) });
    const later = { // worked out when asked for
      frontmatter: () => vault.settle(object(note.props), path), outlinks: () => vault.outlinks(path, note.links), inlinks: () => vault.linkedFrom(path).map((p) => new Link({ path: p })),
      lists: () => { const all = new Map(), walk = (v) => { all.set(v[ITEM].item, v); v.children.forEach(walk); }; for (const i of note.items) if (!i.parent) walk(vault.item(path, i)); return note.items.map((i) => all.get(i)); }, tasks: () => file.lists.filter((i) => i.task),
    };
    for (const [k, make] of Object.entries(later)) Object.defineProperty(file, k, { configurable: true, enumerable: true, get() { const value = make(); Object.defineProperty(file, k, { value, enumerable: true }); return value; } });
    page.file = file;
    this.pages.set(path, page); return page;
  }
}

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
function sourceOf(vault, src, from) {
  const all = () => new Set(vault.notes.keys());
  if (!src) return all();
  switch (src.type) {
    case 'folder': { const f = src.folder.replace(/^\/+|\/+$/g, ''); return f ? new Set([...all()].filter((p) => p.startsWith(`${f}/`) || p === f || p === `${f}.md`)) : all(); }
    case 'tag': return new Set([...vault.notes].filter(([, { note }]) => note.etags.some((t) => same(t, src.tag) || t.toLowerCase().startsWith(`${src.tag.toLowerCase()}/`))).map(([p]) => p));
    case 'to': { const p = vault.resolve(src.link.path, from); return new Set(vault.linkedFrom(p || src.link.path)); }
    case 'from': { const p = vault.resolve(src.link.path, from); return new Set(vault.notes.has(p) ? vault.outlinks(p, vault.notes.get(p).note.links).map((l) => l.path).filter((x) => vault.notes.has(x)) : []); }
    case 'not': { const no = sourceOf(vault, src.of, from); return new Set([...all()].filter((p) => !no.has(p))); }
    default: { const a = sourceOf(vault, src.a, from), b = sourceOf(vault, src.b, from); return src.op === '&' ? new Set([...a].filter((p) => b.has(p))) : new Set([...a, ...b]); }
  }
}

// vault, from: the note with the query, settings: Dataview's own (values.js SETTINGS)
class Run {
  constructor(vault, from, settings) {
    this.vault = vault; this.from = from; this.self = vault.page(from) || object();
    const where = (p) => vault.resolve(p, from) || p;
    this.t = { s: settings, where, index: (v, k) => this.index(v, k), op: (sign, a, b) => op(this.t, sign, a, b) };
    this.links = new Map(); // a query's own links → with their files
  }
  index(v, k) {
    const t = typeOf(v), key = typeOf(k); if (t === 'null' || key === 'null') return null;
    if (t === 'object') { if (key !== 'string') throw new Error(`An object's field needs a name, not a ${key}`); return get(v, k); }
    if (t === 'link') { const page = this.vault.page(this.t.where(v.path)); return page && key === 'string' ? get(page, k) : null; }
    if (t === 'array') return key === 'number' ? v.at(k) ?? null : k === 'length' ? v.length : v.map((x) => this.index(x, k));
    if (t === 'string') return key === 'number' ? v.at(k) ?? null : k === 'length' ? v.length : null;
    if (t === 'date' && key === 'string') { if (!Object.hasOwn(DATE_PARTS, k)) return null; return k === 'weekyear' ? v.weekNumber : v[DATE_PARTS[k]]; }
    if (t === 'duration' && key === 'string') { const unit = k.replace(/s?$/, 's'); return /^(year|month|week|day|hour|minute|second|millisecond)s$/.test(unit) ? v.shiftTo(unit)[unit] : null; }
    throw new Error(`A ${t} has no fields (looking for ${toText(k, this.t.s)})`);
  }
  // data: the row's fields; own: a lambda's arguments
  value(e, data, own = null) {
    switch (e.type) {
      case 'literal': if (!(e.value instanceof Link)) return e.value; if (!this.links.has(e)) this.links.set(e, this.vault.at(e.value, this.from)); return this.links.get(e);
      case 'name': if (own && Object.hasOwn(own, e.name)) return own[e.name]; if (Object.hasOwn(data, e.name)) return data[e.name] ?? null; return e.name === 'row' ? data : e.name === 'this' ? this.self : null;
      case 'list': return e.of.map((x) => this.value(x, data, own));
      case 'object': return object(Object.fromEntries(e.of.map(([k, x]) => [k, this.value(x, data, own)])));
      case 'not': return !truthy(this.value(e.of, data, own));
      case 'index': return this.index(this.value(e.of, data, own), this.value(e.by, data, own));
      case 'lambda': return (...a) => { const mine = object(own || {}); e.names.forEach((n, i) => { mine[n] = a[i] ?? null; }); return this.value(e.of, data, mine); };
      case 'call': {
        const args = () => e.args.map((x) => this.value(x, data, own)), name = e.of.type === 'name' ? e.of.name : '';
        if (Object.hasOwn(FUNCTIONS, name)) return FUNCTIONS[name](this.t, ...args()) ?? null;
        const fn = this.value(e.of, data, own); if (typeof fn !== 'function') throw new Error(name ? `There is no function called ${name}()` : 'Only a function can be called');
        return fn(...args());
      }
      default: {
        const a = this.value(e.a, data, own), b = this.value(e.b, data, own);
        if (!/[<>=]/.test(e.op)) return op(this.t, e.op, a, b);
        const c = compare(a, b, this.t.where);
        return e.op === '=' ? c === 0 : e.op === '!=' ? c !== 0 : e.op === '<' ? c < 0 : e.op === '<=' ? c <= 0 : e.op === '>' ? c > 0 : c >= 0;
      }
    }
  }

  // rows: [{ id, data }]. One that fails is left out; when all do, so does the query.
  each(rows, what, work) {
    const out = []; let failed = 0, why = null;
    for (const r of rows) { try { work(r, out); } catch (err) { failed++; why ||= err; } if (out.length > MOST_ROWS) throw new Error(`The query makes more than ${MOST_ROWS.toLocaleString('en-US')} rows`); }
    if (failed && failed === rows.length) throw new Error(`${what}: ${why.message}`);
    return out;
  }
  steps(rows, steps) {
    let group = null;
    for (const s of steps) {
      if (s.type === 'where') rows = this.each(rows, 'WHERE', (r, out) => { if (truthy(this.value(s.of, r.data))) out.push(r); });
      else if (s.type === 'limit') { const n = this.value(s.of, object()); if (typeof n !== 'number') throw new Error('LIMIT needs a number'); rows = rows.slice(0, Math.max(0, n)); }
      else if (s.type === 'sort') rows = this.each(rows, 'SORT', (r, out) => out.push([r, s.by.map((b) => this.value(b.of, r.data))]))
        .sort((x, y) => { for (let i = 0; i < s.by.length; i++) { const c = compare(x[1][i], y[1][i], this.t.where); if (c) return s.by[i].down ? -c : c; } return 0; }).map((x) => x[0]);
      else if (s.type === 'flatten') rows = this.each(rows, 'FLATTEN', (r, out) => { const v = this.value(s.of, r.data); for (const one of Array.isArray(v) ? v : [v]) { const data = object(r.data); data[s.name] = one; out.push({ id: r.id, data }); } });
      else {
        const keyed = this.each(rows, 'GROUP BY', (r, out) => out.push([this.value(s.of, r.data), r])).sort((x, y) => compare(x[0], y[0], this.t.where));
        const groups = []; for (const [key, r] of keyed) { if (!groups.length || compare(groups.at(-1).key, key, this.t.where)) groups.push({ key, rows: [] }); groups.at(-1).rows.push(r.data); }
        group = s.name; rows = groups.map((g) => ({ id: g.key, data: object({ key: g.key, [s.name]: g.key, rows: g.rows }) }));
      }
    }
    return { rows, group };
  }

  // ---- what a page draws: { k: 'text', md } | { k: 'plain', text } | { k: 'link', path, text, … } | { k: 'web', url, text } | { k: 'list' | 'object' | 'items', of }
  cell(v, deep = 0) {
    if (++this.parts > MOST_PARTS || deep > DEEPEST) return { k: 'plain', text: '…' };
    switch (typeOf(v)) {
      case 'null': return { k: 'text', md: this.t.s.renderNullAs };
      case 'string': return { k: 'text', md: v };
      case 'date': return { k: 'plain', text: dateText(v, this.t.s) };
      case 'duration': return { k: 'plain', text: durationText(v) };
      case 'link': { const file = this.t.where(v.path), there = this.vault.resolve(v.path, this.from); return { k: 'link', path: file, text: v.text, ...(v.type !== 'file' && { [v.type]: v.subpath }), ...(!there && { missing: true }), ...(v.embed && isImage(file) && { image: true }) }; }
      case 'widget': return { k: 'web', url: v.url, text: v.display ?? v.url };
      case 'array': return v.length && v.every((x) => x?.[ITEM]) ? { k: 'items', of: this.items(v) } : { k: 'list', of: v.map((x) => this.cell(x, deep + 1)) };
      case 'object': return v[ITEM] ? { k: 'items', of: this.items([v]) } : { k: 'object', of: Object.keys(v).map((name) => [name, this.cell(v[name], deep + 1)]) };
      case 'function': return { k: 'plain', text: '<function>' };
      default: return { k: 'plain', text: String(v) };
    }
  }
  // List items as a tree; one whose parent is there too is only shown below it.
  items(values) {
    const there = new Set(values.map((v) => v[ITEM].item)), under = (i) => { for (let p = i.parent; p; p = p.parent) if (there.has(p)) return true; return false; };
    const draw = (path, i) => (++this.parts > MOST_PARTS ? { text: '…', path, line: i.line, children: [] } : { text: i.text, ...(i.status !== undefined && { status: i.status }), path, line: i.line, children: i.children.map((c) => draw(path, c)) });
    return values.filter((v) => !under(v[ITEM].item)).map((v) => draw(v[ITEM].path, v[ITEM].item));
  }
  groups(rows, key) {
    if (rows.length && rows.every((r) => r?.[ITEM])) return [{ key, count: rows.length, items: this.items(rows) }];
    return rows.flatMap((r) => (r && Array.isArray(r.rows) ? this.groups(r.rows, r.key === undefined ? key : this.cell(r.key)) : []));
  }

  query(text) {
    const q = parseQuery(text), s = this.t.s; this.parts = 0;
    const paths = [...sourceOf(this.vault, q.from, this.from)].sort((a, b) => compare(a, b));
    let start = paths.map((p) => ({ id: new Link({ path: p }), data: this.vault.page(p) }));
    if (q.type === 'task') start = start.flatMap(({ id, data }) => data.file.tasks.map((t) => ({ id, data: Object.assign(object(data), t) })));
    const { rows, group } = this.steps(start, q.steps), shown = rows.slice(0, SHOWN), base = { type: q.type, total: rows.length, ...(rows.length > SHOWN && { shown: SHOWN }), count: s.showResultCount !== false };
    if (q.type === 'task') {
      if (group !== null) return { ...base, groups: this.groups(shown.map((r) => r.data), null) };
      const files = new Map(); for (const r of shown) { const p = r.data[ITEM].path; if (!files.has(p)) files.set(p, []); files.get(p).push(r.data); }
      return { ...base, groups: [...files].flatMap(([p, tasks]) => this.groups(tasks, this.cell(new Link({ path: p })))) };
    }
    const head = q.type === 'table' ? 'TABLE' : q.type === 'list' ? 'LIST' : 'CALENDAR', worked = this.each(shown, head, (r, out) => out.push([r, q.fields.map((f) => this.value(f.of, r.data))]));
    if (q.type === 'calendar') return { ...base, days: worked.flatMap(([r, [v]]) => [v].flat().filter((d) => typeOf(d) === 'date').map((d) => ({ day: d.toFormat('yyyy-MM-dd'), note: this.cell(r.id) }))) };
    if (q.type === 'list') return { ...base, rows: worked.map(([r, v]) => ({ ...((q.id || !v.length) && { id: this.cell(r.id) }), ...(v.length && { value: this.cell(v[0]) }) })) };
    return { ...base, heads: [...(q.id ? [group !== null ? group || s.tableGroupColumnName : s.tableIdColumnName] : []), ...q.fields.map((f) => f.name)], rows: worked.map(([r, v]) => [...(q.id ? [this.cell(r.id)] : []), ...v.map((x) => this.cell(x))]) };
  }
  inline(text) { this.parts = 0; return { type: 'value', value: this.cell(this.value(parseExpression(text), this.self)) }; }
}

// asked: [{ text, inline }] → [{ ok, … } or { ok: false, error }]
function answer(vault, from, asked, settings = {}) {
  const run = new Run(vault, from, { ...SETTINGS, ...settings });
  return asked.map(({ text, inline }) => { try { return { ok: true, ...(inline ? run.inline(text) : run.query(text)) }; } catch (err) { return { ok: false, error: err instanceof RangeError ? 'The query is too large to be worked out' : err.message }; } });
}

module.exports = { Vault, answer };
