// Where things are in a JSON text, also one that isn't finished: the line of a problem that the schema check found, and what can be
// written at the caret (names, values and the names of other things in the same text). No DOM: the Setup as JSON page uses it.

// Reads the text up to `end` → { at: path → where its value starts, stack: the objects and lists that are still open there, string: where the string that is open there starts, or -1 }
// An open one: { list, path, key: the name whose value is being written ('' while a name is), index, keys: names so far }
export function scan(text, end = text.length) {
  const at = new Map(), stack = []; let i = 0, string = -1;
  const top = () => stack.at(-1), pathHere = () => { const o = top(); return !o ? '' : o.list ? `${o.path}[${o.index}]` : o.path ? `${o.path}.${o.key}` : o.key; };
  const value = (pos) => { const path = pathHere(); if (!at.has(path)) at.set(path, pos); return path; };
  while (i < end) {
    const c = text[i];
    if (c === '"') {
      const from = i++; while (i < end && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      if (i >= end || text[i] !== '"') { if (i >= end) { string = from; break; } continue; }
      i++; const o = top();
      if (o && !o.list && !o.key) { let s; try { s = JSON.parse(text.slice(from, i)); } catch { s = ''; } o.named = s; o.keys.push(s); } else value(from);
    } else if (c === '{' || c === '[') { const path = value(i++); stack.push({ list: c === '[', path, key: '', named: '', index: 0, keys: [] }); }
    else if (c === '}' || c === ']') { stack.pop(); i++; }
    else if (c === ':') { const o = top(); if (o && !o.list) o.key = o.named; i++; }
    else if (c === ',') { const o = top(); if (o) { o.index++; o.key = ''; o.named = ''; } i++; }
    else if (/\s/.test(c)) i++;
    else { value(i); while (i < end && !/[\s,:[\]{}"]/.test(text[i])) i++; }
  }
  return { at, stack, string, path: pathHere() };
}
const lineAt = (text, pos) => { let n = 1; for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) n++; return n; };

// The line of a path, or of the nearest thing around it
export function lineOf(text, path) {
  const { at } = scan(text); let p = path;
  while (p && !at.has(p)) p = p.replace(/(\.[^.[]*|\[\d+\]|^[^.[]+)$/, '');
  return lineAt(text, at.get(p) ?? 0);
}
// → { value } | { line, error }
export function readJson(text) {
  try { return { value: JSON.parse(text) }; } catch (err) { return { ...notJson(text), cause: err.message }; }
}
// The first place where the text stops being JSON
function notJson(text) {
  let i = 0; const fail = (error) => { throw Object.assign(new Error(error), { at: i }); };
  const space = () => { while (/\s/.test(text[i] ?? '')) i++; if (text.startsWith('//', i) || text.startsWith('/*', i)) fail('JSON can\'t have comments'); };
  const str = () => { const m = /^"(?:[^"\\\n]|\\(?:["\\/bfnrt]|u[\da-f]{4}))*"/i.exec(text.slice(i)); if (!m) fail('this text isn\'t closed with a "'); i += m[0].length; };
  const read = () => {
    space(); const c = text[i];
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']', from = i++; space(); if (text[i] === close) { i++; return; }
      for (;;) {
        space(); if (c === '{') { if (text[i] !== '"') fail(text[i] === close ? 'there is a comma too many before this' : 'a name in quotes should come here'); str(); space(); if (text[i] !== ':') fail('a : is missing after the name'); i++; }
        else if (text[i] === close) fail('there is a comma too many before this');
        read(); space();
        if (text[i] === ',') { i++; continue; } if (text[i] === close) { i++; return; }
        if (i >= text.length) { i = from; fail(`this ${c} isn't closed`); } fail('a comma is missing before this');
      }
    }
    if (c === '"') return str();
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)(?![\w.])/i.exec(text.slice(i)); if (!m) fail(i >= text.length ? 'it ends here, but something is missing' : 'this isn\'t a value: a text needs quotes'); i += m[0].length;
  };
  try { read(); space(); if (i < text.length) fail('the JSON has ended before this'); return { line: 1, error: 'this isn\'t valid JSON' }; } catch (err) { return { line: lineAt(text, err.at ?? 0), error: err.message }; }
}

// ---- what can be written at the caret
function branches(root, s, depth = 0) {
  if (!s || typeof s !== 'object' || depth > 8) return [];
  if (s.$ref) return branches(root, s.$ref.split('/').slice(1).reduce((o, k) => o?.[k], root), depth + 1).map((x) => (s.description ? { ...x, description: s.description } : x));
  return [s, ...[...(s.oneOf || []), ...(s.anyOf || []), ...(s.allOf || [])].flatMap((x) => branches(root, x, depth + 1))];
}
const typed = (path) => path.match(/\[\d+\]|[^.[\]]+/g) || [];
// stack → the schemas that fit its innermost object or list
function schemasAt(root, stack) {
  let now = branches(root, root);
  for (const o of stack.slice(0, -1)) now = now.flatMap((s) => branches(root, o.list ? s.items : s.properties?.[o.key] ?? (typeof s.additionalProperties === 'object' ? s.additionalProperties : null)));
  return now;
}
// What a name stands for elsewhere in the same text
const REFERS = { query: 'queries', database: 'databases', pipeline: 'pipelines', task: 'tasks', preflight: 'preflights', snapshots: 'dbSnapshots', environment: 'environments', source: 'tokenSources', service: 'fakeServices' };
// → { from, to, options: [{ label, insert, detail }] } | null. to: after the closing quote, if there is one
export function suggestions(schema, text, pos) {
  const { stack, string } = scan(text, pos), o = stack.at(-1); if (!o) return null;
  const word = /[\w.$-]*$/.exec(text.slice(0, pos))[0], from = string >= 0 ? string : pos - word.length, rest = /^[^"\n,:{}[\]]*"/.exec(text.slice(pos)), to = string >= 0 && rest ? pos + rest[0].length : pos;
  const schemas = schemasAt(schema, stack), out = new Map(), add = (label, insert, detail = '') => { if (!out.has(label)) out.set(label, { label, insert, detail }); };
  if (!o.list && !o.key) {
    if (string < 0 && !/[{,]\s*[\w.$-]*$/.test(text.slice(0, pos))) return null;
    const colon = /^\s*:/.test(text.slice(to));
    for (const s of schemas) for (const [k, v] of Object.entries(s.properties || {})) if (!o.keys.includes(k)) { const [d] = branches(schema, v); add(k, JSON.stringify(k) + (colon ? '' : ': '), d?.description || ''); }
  } else {
    const inner = schemas.flatMap((s) => branches(schema, o.list ? s.items : s.properties?.[o.key]));
    for (const s of inner) { for (const v of s.enum || []) add(String(v), JSON.stringify(v), ''); if ([].concat(s.type || []).includes('boolean')) for (const v of ['true', 'false']) add(v, v, ''); }
    const section = REFERS[o.key], key = o.list ? null : section; if (key && !out.size) { const found = readJson(text).value || {}; for (const x of found[key] || namesOf(text, key)) { const n = x?.name ?? x; if (typeof n === 'string' && n) add(n, JSON.stringify(n), ''); } }
  }
  return out.size ? { from, to, options: [...out.values()] } : null;
}
// The names in a section of a text that isn't finished
function namesOf(text, section) {
  const { at } = scan(text), names = [];
  for (const [path, pos] of at) { const t = typed(path); if (t.length === 3 && t[0] === section && t[2] === 'name') { const m = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(pos)); if (m) names.push(JSON.parse(m[0])); } }
  return names;
}
