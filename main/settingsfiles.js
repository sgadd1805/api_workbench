'use strict';
// A program's settings files: .properties, YAML and .env, with the line of each setting, and the parts of them that count for some Spring profiles.
// Must not require Electron at load time.
const yaml = require('./yaml');

// Every value stays the text that is in the file: 010, yes and 2026-01-01 aren't turned into something else.
const AS_WRITTEN = yaml.FAILSAFE_SCHEMA.extend({ implicit: [yaml.types.merge] });

function properties(text) {
  const docs = [new Map()], lines = text.split(/\r?\n/), un = (s) => s.replace(/\\(u[\da-fA-F]{4}|[\s\S])/g, (_m, c) => (c.length > 1 ? String.fromCharCode(parseInt(c.slice(1), 16)) : { n: '\n', t: '\t', r: '\r', f: '\f' }[c] ?? c));
  for (let i = 0; i < lines.length; i++) {
    if (/^[#!]---\s*$/.test(lines[i])) { docs.push(new Map()); continue; } // Spring Boot's mark between two documents
    let l = lines[i].trimStart(); const at = i + 1; if (!l || l[0] === '#' || l[0] === '!') continue;
    while (/(^|[^\\])(\\\\)*\\$/.test(l) && i + 1 < lines.length) l = l.slice(0, -1) + lines[++i].trimStart();
    const m = /^((?:\\.|[^\\\s=:])+)\s*[=:]?\s*([\s\S]*)$/.exec(l); if (m) docs.at(-1).set(un(m[1]), { value: un(m[2]), line: at });
  }
  return docs;
}
function env(text) {
  const out = new Map();
  text.split(/\r?\n/).forEach((l, i) => { const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*?)\s*$/.exec(l); if (m) out.set(m[1], { value: m[2].replace(/^(["'])(.*)\1$/, '$2'), line: i + 1 }); });
  return [out];
}
// The line of each name in block YAML, which the parser doesn't tell. One in { a: 1 } gets the line that this begins on.
function yamlLines(text) {
  const docs = [new Map()]; let open = [], block = -1, any = false; // open: [{ indent, path }]
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^---(\s|$)/.test(l)) { if (any) docs.push(new Map()); open = []; block = -1; any = false; return; }
    if (!l.trim() || /^\s*#/.test(l)) return;
    any = true; const indent = /^ */.exec(l)[0].length; if (block >= 0 && indent > block) return; block = -1;
    const m = /^ *(?:"([^"]*)"|'([^']*)'|([^\s#'"[\]{},-][^#]*?|-[^\s#][^#]*?))\s*:(?:\s+(.*))?$/.exec(l); if (!m) return;
    while (open.length && open.at(-1).indent >= indent) open.pop();
    const path = [...open.map((x) => x.name), m[1] ?? m[2] ?? m[3]].join('.'); open.push({ indent, name: m[1] ?? m[2] ?? m[3] });
    if (!docs.at(-1).has(path)) docs.at(-1).set(path, i + 1); if (/^[|>][-+\d]*\s*(#.*)?$/.test(m[4] || '')) block = indent;
  });
  return docs;
}
function flat(node, at, put) {
  if (Array.isArray(node)) { if (node.length) node.forEach((v, i) => flat(v, `${at}[${i}]`, put)); else put(at, ''); return; }
  if (node && typeof node === 'object') { const all = Object.entries(node); for (const [k, v] of all) flat(v, at ? `${at}.${k}` : k, put); if (!all.length && at) put(at, ''); return; }
  if (at) put(at, node === null || node === undefined || node === '~' || node === 'null' ? '' : String(node));
}
function yamlDocs(text) {
  const at = yamlLines(text);
  return yaml.loadAll(text, { schema: AS_WRITTEN, json: true }).filter((d) => d !== null && d !== undefined).map((d, i) => {
    const out = new Map(), lines = at[i] || new Map(), lineOf = (name) => { for (let n = name; n; n = n.replace(/(\[\d+\]|\.[^.[\]]*)$/, '')) { if (lines.has(n)) return lines.get(n); if (!/[.\]]/.test(n)) return 0; } return 0; };
    flat(d, '', (name, value) => out.set(name, { value, line: lineOf(name) })); return out;
  });
}
// → [Map name → { value, line }], one for each document in the file. Throws when it can't be read.
const parseSettings = (text, name) => { const s = text.replace(/^\uFEFF/, ''); return /\.ya?ml$/i.test(name) ? yamlDocs(s) : /(^|[\\/.])env(\.[\w-]+)?$/i.test(name) ? env(s) : properties(s); };

// "test | (qa & !eu)", and the older "test,qa"
function profileFits(expression, active) {
  const tokens = String(expression).match(/[()!&|,]|[^\s()!&|,]+/g) || []; let i = 0;
  const one = () => { const t = tokens[i++]; if (t === '!') return !one(); if (t === '(') { const v = some(); i++; return v; } return active.includes(t); };
  const every = () => { let v = one(); while (tokens[i] === '&') { i++; const w = one(); v = v && w; } return v; };
  const some = () => { let v = every(); while (tokens[i] === '|' || tokens[i] === ',') { i++; const w = every(); v = v || w; } return v; };
  return !tokens.length || some();
}
const ON = ['spring.config.activate.on-profile', 'spring.profiles'];
// spring.profiles: test, as a list too
const listOf = (doc, name) => (doc.has(name) ? [doc.get(name).value] : [...doc].filter(([k]) => k.startsWith(`${name}[`)).map(([, x]) => x.value)).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
const conditionOf = (doc) => { const all = ON.flatMap((k) => listOf(doc, k)); return all.length ? all.map((x) => `(${x})`).join('|') : ''; };
const isFor = (doc, active) => { const c = conditionOf(doc); return !c || profileFits(c, active); };

module.exports = { parseSettings, profileFits, isFor, conditionOf, listOf };
