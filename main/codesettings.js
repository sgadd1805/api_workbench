'use strict';
// Which settings a program's code reads, and the defaults it gives them: Spring's @Value, @ConfigurationProperties and the like in Java and
// Kotlin, and in any language the texts in quotes, which may name a setting that is looked up by name. Goes by the text: nothing is run.
// Must not require Electron at load time.

// The same setting, however it's written: orders.maxAttempts, orders.max-attempts and orders.max_attempts
const keyOf = (name) => String(name).toLowerCase().replace(/[-_]/g, '');
const IGNORED = /^(random|user|java|os|file|line|path|systemProperties|systemEnvironment)\./;
const NAME = /^[A-Za-z_][\w.[\]-]{0,199}$/;
// Annotations whose ${…} isn't a setting: the messages of validation
const NOT_SETTINGS = /^(Pattern|Size|Min|Max|Not\w+|Null|Email|Digits|Decimal\w+|Positive\w*|Negative\w*|Past\w*|Future\w*|Assert\w+|Range|Length|URL|Constraint)$/;

// The code with its comments blanked, and with its texts blanked too (plain). Both keep every place and line.
// → { code, plain, texts: [{ at, end, text }] }
function scan(source, { hash = false } = {}) {
  const code = source.split(''), plain = source.split(''), texts = [], n = source.length;
  const blank = (list, from, to) => { for (let i = from; i < to && i < n; i++) if (source[i] !== '\n') list[i] = ' '; };
  for (let i = 0; i < n;) {
    const c = source[i], two = source.substr(i, 2);
    if (two === '//' || (hash && c === '#')) { let e = source.indexOf('\n', i); if (e < 0) e = n; blank(code, i, e); blank(plain, i, e); i = e; continue; }
    if (two === '/*') { let e = source.indexOf('*/', i + 2); e = e < 0 ? n : e + 2; blank(code, i, e); blank(plain, i, e); i = e; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const mark = source.startsWith('"""', i) ? '"""' : c; let e = i + mark.length, text = '';
      while (e < n && !source.startsWith(mark, e)) {
        if (source[e] === '\n' && mark.length === 1 && c !== '`') break; // never closed
        if (source[e] === '\\' && e + 1 < n) { text += source[e + 1]; e += 2; } else text += source[e++];
      }
      e = Math.min(n, e + mark.length); texts.push({ at: i, end: e, text }); blank(plain, i, e); i = e; continue;
    }
    i++;
  }
  return { code: code.join(''), plain: plain.join(''), texts };
}
// The place after the bracket that closes the one at `at`
function closing(plain, at) {
  const open = plain[at], shut = { '(': ')', '{': '}', '[': ']' }[open]; let depth = 0;
  for (let i = at; i < plain.length; i++) { if (plain[i] === open) depth++; else if (plain[i] === shut && !--depth) return i + 1; }
  return plain.length;
}
// Cut at the commas (or another mark) that aren't inside brackets → [{ at, end }]
function pieces(plain, from, to, mark) {
  const out = []; let depth = 0, start = from;
  for (let i = from; i < to; i++) {
    const c = plain[i];
    if ('([{<'.includes(c)) depth++; else if (')]}'.includes(c) || (c === '>' && plain[i - 1] !== '-')) depth = Math.max(0, depth - 1);
    else if (c === mark && !depth) { out.push({ at: start, end: i }); start = i + 1; }
  }
  if (to > start) out.push({ at: start, end: to });
  return out;
}

// '${a:${b:c}}' → [{ name: 'a', fallback: '${b:c}' | null }]; the ones inside a fallback come after it
function placeholders(text, at = 0) {
  const out = [];
  for (let i = text.indexOf('${', at); i >= 0; i = text.indexOf('${', i)) {
    let depth = 1, e = i + 2; for (; e < text.length && depth; e++) { if (text.startsWith('${', e)) { depth++; e++; } else if (text[e] === '}') depth--; }
    if (depth) return out;
    const inner = text.slice(i + 2, e - 1), colon = inner.indexOf(':'), name = (colon < 0 ? inner : inner.slice(0, colon)).trim(), fallback = colon < 0 ? null : inner.slice(colon + 1);
    out.push({ name, fallback, at: i, end: e }); if (fallback) out.push(...placeholders(fallback).map((x) => ({ ...x, inner: true })));
    i = e;
  }
  return out;
}

const UNBOXED = { boolean: 'false', byte: '0', short: '0', int: '0', long: '0', float: '0', double: '0' }; // what Java gives a field that nothing sets
const SIMPLE = /^(boolean|byte|short|int|long|float|double|char|String|Boolean|Byte|Short|Integer|Int|Long|Float|Double|Character|Char|BigDecimal|BigInteger|Duration|Period|DataSize|URI|URL|Path|File|Locale|ZoneId|Charset|LocalDate|LocalTime|LocalDateTime|Instant|UUID|Resource|Class)\??$/;
// A default as it's written in the code: "x" → x, 5_000L → 5000
function literal(text) {
  const s = text.trim(), q = /^"([^"\\]*)"$/.exec(s); if (q) return q[1];
  if (/^-?\d[\d_]*(\.\d+)?[lLfFdD]?$/.test(s)) return s.replace(/_|[lLfFdD]$/g, '');
  return s.replace(/\s+/g, ' ').slice(0, 120);
}
const dashed = (s) => s.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase();

// → { reads: [{ name, line, fallback: the default | null, need: 'start' (it can't start without) | 'empty' (it stays empty) | '' }],
//     prefixes: [{ name, line }]: everything below them is read, texts: [{ text, line }] }
function readCode(source, { jvm = true, hash = false } = {}) {
  const { code, plain, texts } = scan(source, { hash }), starts = [0]; for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (at) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= at) lo = m; else hi = m - 1; } return lo + 1; };
  const reads = [], prefixes = [], named = texts.filter((t) => NAME.test(t.text)).map((t) => ({ text: t.text, line: lineOf(t.at) }));
  if (!jvm) return { reads, prefixes, texts: named };
  const add = (name, at, fallback, need) => { if (NAME.test(name) && !IGNORED.test(name)) reads.push({ name, line: lineOf(at), fallback, need: fallback === null ? need : '' }); };
  const textsIn = (from, to) => texts.filter((t) => t.at >= from && t.end <= to);

  for (const m of plain.matchAll(/@(?:field:|param:|get:)?([A-Z]\w*)\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = closing(plain, open), inside = textsIn(open, end), [, what] = m; if (NOT_SETTINGS.test(what)) continue;
    if (what === 'ConditionalOnProperty') {
      const parts = pieces(plain, open + 1, end - 1, ',').map((p) => ({ key: /^\s*(\w+)\s*=/.exec(plain.slice(p.at, p.end))?.[1] || 'value', texts: textsIn(p.at, p.end) }));
      const prefix = parts.find((p) => p.key === 'prefix')?.texts[0]?.text.replace(/\.$/, '') || '';
      for (const t of parts.filter((p) => p.key === 'name' || p.key === 'value').flatMap((p) => p.texts)) add(prefix ? `${prefix}.${t.text}` : t.text, t.at, null, '');
      continue;
    }
    if (what === 'ConfigurationProperties') { properties(open, end, inside); continue; }
    for (const t of inside) for (const x of placeholders(t.text)) add(x.name, t.at, x.fallback, 'start');
  }
  for (const m of plain.matchAll(/([\w.]*)\b(getProperty|getRequiredProperty)\s*\(/g)) {
    if (/^System\./.test(m[1])) continue;
    const open = m.index + m[0].length - 1, args = pieces(plain, open + 1, closing(plain, open) - 1, ','), name = args[0] && textsIn(args[0].at, args[0].end)[0]; if (!name || code.slice(args[0].at, args[0].end).trim() !== source.slice(name.at, name.end)) continue;
    const last = args.at(-1), given = args.length > 1 ? code.slice(last.at, last.end).trim() : '';
    add(name.text, name.at, given && !/(\.class|::class(\.java)?)$/.test(given) ? literal(given) : null, m[2] === 'getProperty' ? 'empty' : 'start');
  }
  return { reads, prefixes, texts: named };

  // @ConfigurationProperties("orders"): the fields of its class, and of the classes in this file that they are of
  function properties(open, end, inside) {
    const given = plain.slice(open + 1, end - 1), part = /\b(prefix|value)\s*=/.exec(given), t = part ? inside.find((x) => x.at > open + 1 + part.index) : inside[0]; if (!t) return;
    const prefix = t.text.replace(/\.$/, '');
    const next = /^(?:\s|@[\w.]+(?:\s*\((?:[^()]|\([^()]*\))*\))?|\b(?:public|protected|private|internal|static|final|abstract|open|data|sealed)\b)*\b(class|record|interface)\s+(\w+)/.exec(plain.slice(end));
    if (!next) { prefixes.push({ name: prefix, line: lineOf(t.at) }); return; } // on a method: a class of a library
    fields(next[2], prefix, 0);
    function fields(cls, under, depth) {
      const at = new RegExp(`\\b(class|record|interface)\\s+${cls}\\b`).exec(plain), from = at ? at.index + at[0].length : -1, body = at ? plain.indexOf('{', from) : -1, list = [];
      const params = at && /^\s*(?:<[^>]*>\s*)?(?:(?:internal|private)?\s*(?:@\w+\s*)?constructor\s*)?\(/.exec(plain.slice(from));
      if (params) {
        const o = from + params[0].length - 1, e = closing(plain, o);
        for (const p of pieces(plain, o + 1, e - 1, ',')) {
          const text = plain.slice(p.at, p.end), k = /\b(?:val|var)\s+(\w+)\s*:\s*([^=]+?)\s*(?:=|$)/.exec(text);
          if (k) { const eq = text.indexOf('=', k.index + k[0].length - 1); list.push({ name: k[1], type: k[2].trim(), at: p.at + k.index, given: eq >= 0 ? code.slice(p.at + eq + 1, p.end) : null }); continue; }
          const j = /([\w.]+(?:<.*>)?(?:\[\])?)\s+(\w+)\s*$/s.exec(text), d = /@DefaultValue\s*\(/.exec(text), value = d && textsIn(p.at + d.index, p.end)[0];
          if (j) list.push({ name: j[2], type: j[1], at: p.at + j.index, given: value ? `"${value.text}"` : null });
        }
      }
      if (body >= 0 && at[1] !== 'interface') {
        const e = closing(plain, body); let start = body + 1;
        for (let i = body + 1; i < e - 1; i++) {
          const c = plain[i];
          if (c === '(') { i = closing(plain, i) - 1; continue; }
          if (c === '{') { i = closing(plain, i) - 1; if (!/=/.test(plain.slice(start, i).replace(/\{[\s\S]*$/, ''))) start = i + 1; continue; }
          const kotlin = c === '\n' && /^\s*(?:@\S+\s+)*(?:(?:private|internal|public|lateinit|override)\s+)*(?:val|var)\s+\w+\s*:\s*[^\n]+$/.test(plain.slice(start, i));
          if (c !== ';' && !kotlin) continue;
          const text = plain.slice(start, i), shift = start; start = i + 1;
          const k = /\b(?:val|var)\s+(\w+)\s*:\s*([^=\n]+?)\s*(?:=|$)/.exec(text);
          const eq = text.search(/=(?!=)/), head = (eq < 0 ? text : text.slice(0, eq)).replace(/@[\w.]+(\s*\([^)]*\))?/g, (x) => ' '.repeat(x.length));
          if (k) { list.push({ name: k[1], type: k[2].trim(), at: shift + k.index, given: eq >= 0 ? code.slice(shift + eq + 1, i) : null }); continue; }
          if (/\bstatic\b/.test(head) || head.includes('(')) continue;
          const j = /([\w.]+(?:\s*<[\s\S]*>)?(?:\s*\[\s*\])?)\s+(\w+)\s*$/.exec(head); if (!j || /^(return|package|import|enum)$/.test(j[1])) continue;
          list.push({ name: j[2], type: j[1], at: shift + j.index, given: eq >= 0 ? code.slice(shift + eq + 1, i) : null });
        }
      }
      if (!list.length) { prefixes.push({ name: under, line: lineOf(at ? at.index : t.at) }); return; }
      for (const f of list) {
        const name = `${under}.${dashed(f.name)}`, type = f.type.replace(/\s+/g, '').replace(/^java\.[\w.]*\./, ''), own = type.replace(/\?$/, '').split('.').pop();
        if (SIMPLE.test(type)) add(name, f.at, f.given !== null && !/^\s*null\s*$/.test(f.given) ? literal(f.given) : UNBOXED[type] ?? null, type.endsWith('?') ? '' : 'empty');
        else if (depth < 5 && new RegExp(`\\b(class|record)\\s+${own}\\b`).test(plain) && /^\w+$/.test(own)) fields(own, name, depth + 1);
        else prefixes.push({ name, line: lineOf(f.at) }); // a list, a map, or a class of another file
      }
    }
  }
}

module.exports = { readCode, placeholders, keyOf, IGNORED, scan, closing, pieces };
