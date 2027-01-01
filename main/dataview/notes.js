'use strict';
// What Dataview knows of one note: its properties, the fields in its text (`due:: 2026-12-30`, `[cost:: 3]`), list items and
// tasks, links and tags. Links stay as written here; engine.js finds the files they mean. Nothing in a code block counts.
const yaml = require('../yaml');
const { tagsIn } = require('../notetags');
const { Link, object } = require('./values');
const { parseValue, parseProperty } = require('./parse');

const FRONT = /^---[ \t]*\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;
const ITEM = /^((?:[ \t]*>)*[ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(?:\[(.)\](?:[ \t]+|$))?(.*)$/u;
const EMOJI = { '➕': 'created', '🛫': 'start', '⏳': 'scheduled', '⌛': 'scheduled', '🗓': 'due', '📅': 'due', '📆': 'due', '✅': 'completion' };

const plainKey = (k) => k.toLowerCase().replace(/\s/g, '-').replace(/[^0-9\p{L}\p{M}\p{Extended_Pictographic}\u200d\ufe0f_-]/gu, '');
const add = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };
// Map(key → [value]) → an object, under each key and under its plain form ("Due Date" is also due-date)
function fieldsOf(map) {
  const out = object(), all = new Map(map);
  for (const [k, v] of map) { const p = plainKey(k); if (p && p !== k) all.set(p, [...(all.get(p) || []), ...v]); }
  for (const [k, v] of all) out[k] = v.length === 1 ? v[0] : v;
  return out;
}

function property(v) {
  if (typeof v === 'string') return parseProperty(v);
  if (Array.isArray(v)) return v.map(property);
  if (v && typeof v === 'object') return object(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, property(x)])));
  return v ?? null;
}

// `text` without its code: as long as before, so places stay the same
const noCode = (s) => s.replace(/(`+)(?!`)[^`]*?\1(?!`)/g, (m) => ' '.repeat(m.length));

// A longer line, or list item, isn't text that somebody wrote. Looking for fields and links in it could take minutes, so it has none.
const LONGEST = 20000;

// The [key:: value] and (key:: value) in a line → [[key, value]]
function bracketed(line) {
  const out = [], bare = noCode(line);
  for (let i = 0; i < line.length; i++) {
    if (bare[i] !== '[' && bare[i] !== '(') continue;
    const m = /^.([^[\]()\n]+?)::/.exec(bare.slice(i, i + 200)); if (!m) continue;
    const open = line[i], close = open === '[' ? ']' : ')'; let deep = 1, j = i + m[0].length;
    for (; j < line.length; j++) if (line[j] === '\\') j++; else if (line[j] === open) deep++; else if (line[j] === close && !--deep) break;
    if (j >= line.length) continue;
    out.push([keyOf(m[1]), line.slice(i + m[0].length, j).trim()]); i = j;
  }
  return out.filter(([k]) => k);
}
const keyOf = (s) => /^[0-9\p{L}\p{M}\p{Extended_Pictographic}\u200d\ufe0f\s_/-]+$/u.exec(s.replace(/^[^0-9\p{L}\p{Extended_Pictographic}]+|[_*~`\s]+$/gu, ''))?.[0].trim() || '';
// `key:: value` that takes a whole line → [key, value], or null
function wholeLine(line) { const at = noCode(line).indexOf('::'), key = at > 0 && keyOf(line.slice(0, at)); return key ? [key, line.slice(at + 2).trim()] : null; }
function inLine(line, map, { task = false } = {}) {
  if (line.length > LONGEST || (!line.includes('::') && !task)) return false;
  const some = line.includes('::') ? bracketed(line) : [];
  if (task) for (const m of noCode(line).matchAll(/([➕🛫⏳⌛🗓📅📆✅])\ufe0f?\s*(\d{4}-\d{2}-\d{2})/gu)) some.push([EMOJI[m[1]], m[2]]);
  if (!some.length && line.includes('::')) { const w = wholeLine(line); if (w) some.push(w); }
  for (const [k, v] of some) add(map, k, parseValue(v));
  return some.length > 0;
}

function linksIn(line) {
  if (line.length > LONGEST) return [];
  const out = [], bare = noCode(line);
  for (const m of bare.matchAll(/(!?)\[\[([^[\]]+)\]\]|(!?)\[([^\]]*)\]\((?:<([^>]+)>|([^\s()]+))[^)]*\)/g)) {
    if (m[2]) { out.push([m.index, Link.read(m[2], !!m[1])]); continue; }
    const to = m[5] || m[6]; if (/^[a-z][a-z0-9+.-]+:|^#/i.test(to)) continue;
    let path = to; try { path = decodeURIComponent(to); } catch { /* as it's written */ }
    out.push([m.index, Object.assign(Link.read(path, !!m[3]).with({ display: m[4] || undefined }), { relative: true })]);
  }
  return out.map((x) => x[1]);
}
const width = (s) => { let n = 0; for (const c of s) n += c === '\t' ? 4 - (n % 4) : 1; return n; };

// → { props, fields, aliases, etags, links, items: [item], front: whether it has properties }. An item: { symbol, text, line, lineCount,
// section, list, blockId, status (tasks only), parent, children: [item], fields, tags, links, annotated }; lines from 0
function readNote(text) {
  const front = FRONT.exec(text), map = new Map(), links = [], items = []; let props = object();
  if (front?.[1]) try { const y = yaml.load(front[1], { schema: yaml.CORE_SCHEMA, json: true }); if (y && typeof y === 'object' && !Array.isArray(y)) props = y; } catch { /* not YAML: a note without properties */ }
  for (const [k, v] of Object.entries(props)) add(map, k, property(v));
  if (front?.[1]) links.push(...linksIn(front[1].replace(/\n/g, ' ')));

  const lines = text.split('\n'), first = front ? front[0].split('\n').length - (front[0].endsWith('\n') ? 1 : 0) : 0;
  let fence = '', section = null, open = [], blank = false, start = -1;
  const done = (item) => {
    const joined = item.lines.join(' '), own = new Map(), id = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/.exec(joined);
    if (id) { item.blockId = id[1]; item.lines[item.lines.length - 1] = item.lines.at(-1).replace(/\s*\^[A-Za-z0-9-]+\s*$/, ''); }
    item.text = item.lines.join('\n').trim(); item.lineCount = item.lines.length; delete item.lines; delete item.indent;
    item.annotated = inLine(id ? joined.slice(0, id.index) : joined, own, { task: item.status !== undefined });
    item.fields = fieldsOf(own); item.tags = tagsIn(item.text).map((t) => `#${t}`); item.links = linksIn(item.text);
    if (item.status === undefined) for (const [k, v] of own) for (const x of v) add(map, k, x); // a task's stay its own
  };
  for (let n = first; n < lines.length; n++) {
    const line = lines[n].replace(/\r$/, ''), f = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (f && (fence ? f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim() : f[1][0] === '~' || !f[2].includes('`'))) { fence = fence ? '' : f[1]; continue; }
    if (fence) continue;
    if (!/[^\s>]/.test(line)) { blank = true; continue; }
    links.push(...linksIn(line));
    const heading = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line), indent = width(/^(?:[ \t]*>)*([ \t]*)/.exec(line)[1]);
    if (heading) { section = heading[1]; open = []; inLine(line, map); blank = false; continue; }
    const m = /^\s*(?:([-*_])\s*)(?:\1\s*){2,}$/.test(line) ? null : ITEM.exec(line);
    if (m && (open.length || indent < 4)) {
      while (open.length && indent < open.at(-1).indent + 2) open.pop();
      if (!open.length && (start < 0 || items.at(-1)?.end !== undefined)) start = n;
      const item = { symbol: m[2], ...(m[3] && { status: m[3] }), lines: [m[4]], line: n, section, list: start, blockId: null, parent: open.at(-1) || null, children: [], indent };
      open.at(-1)?.children.push(item); items.push(item); open.push(item);
    } else if (open.length && (!blank || indent >= 2)) { while (open.length > 1 && blank && indent < open.at(-1).indent + 2) open.pop(); if (!blank) open.at(-1).lines.push(line.replace(/^(?:[ \t]*>)*[ \t]*/, '')); else inLine(line, map); }
    else { open = []; if (items.length) items.at(-1).end = true; inLine(line, map); }
    blank = false;
  }
  for (const i of items) { delete i.end; done(i); }

  const aliases = ['aliases', 'alias'].flatMap((k) => { const v = Object.hasOwn(props, k) ? props[k] : null; return typeof v === 'string' ? v.split(',').map((x) => x.trim()) : Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined).map(String) : []; }).filter(Boolean);
  return { props, fields: fieldsOf(map), aliases, etags: tagsIn(text).map((t) => `#${t}`), links, items };
}

module.exports = { readNote, bracketed };
