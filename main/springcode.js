'use strict';
// The @Query texts in Java code: where they are, which values they need, and how a query is written out for Postgres. Goes by the
// text, nothing is run. main/springquery.js uses it, and the VS Code extension for the marks in its editor.
// Must not require Electron at load time.
const { scan, closing, pieces } = require('./codesettings');

const MODIFIERS = /^(?:public|protected|private|abstract|default|static|final|synchronized)\b/;
const PAGING = /^(Pageable|PageRequest|Sort|Limit|ScrollPosition|OffsetScrollPosition|KeysetScrollPosition|TypedSort)$/;
const MANY = /^(Collection|List|Set|Iterable|Stream|SortedSet|ArrayList|HashSet|LinkedHashSet|EnumSet|Streamable)$/;

// "a\"b" or """…""" as Java reads it
const ESCAPES = { n: '\n', t: '\t', r: '', b: '', f: ' ', s: ' ', '\n': '' };
function javaText(raw) {
  const block = raw.startsWith('"""'), inner = block ? raw.slice(3, -3).replace(/^[^\n]*\n/, '').replace(/\r/g, '') : raw.slice(1, -1);
  const text = inner.replace(/\\(u+[\da-fA-F]{4}|[0-7]{1,3}|[\s\S])/g, (_m, c) => (/^u+[\da-fA-F]{4}$/.test(c) ? String.fromCharCode(parseInt(c.slice(-4), 16)) : /^[0-7]+$/.test(c) ? String.fromCharCode(parseInt(c, 8)) : ESCAPES[c] ?? c));
  if (!block) return text;
  const lines = text.split('\n'), indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length));
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0).trimEnd()).join('\n').trimEnd();
}

// Past blanks and annotations (not the ones that `stop` names)
function skip(plain, at) {
  for (let i = at; ;) {
    i += /^\s*/.exec(plain.slice(i, i + 4000))[0].length;
    const a = /^@[\w.]+\s*/.exec(plain.slice(i, i + 300)), m = MODIFIERS.exec(plain.slice(i, i + 20));
    if (a && a[0].trim() !== '@interface') { i += a[0].length; if (plain[i] === '(') i = closing(plain, i); } else if (m) i += m[0].length; else return i;
  }
}
const bare = (type) => type.replace(/@[\w.]+(\s*\([^)]*\))?/g, '').replace(/\bfinal\b/g, '').replace(/\s+/g, '').replace(/\b(?:[a-z_]\w*\.)+(?=[A-Z])/g, ''); // java.util.List<a.B> → List<B>
// 'List<Status>' → { type: 'Status', many: true }
function kindOf(written) {
  const type = bare(written).replace(/\.\.\.$/, '[]'), arr = /^(.*)\[\]$/.exec(type), g = /^(\w+)<(?:\?(?:extends|super))?(.+)>$/.exec(type);
  if (arr && arr[1] !== 'byte') return { type: arr[1], many: true };
  if (g && MANY.test(g[1])) return { type: g[2], many: true };
  if (g && g[1] === 'Optional') return { type: g[2], many: false };
  return { type, many: false };
}

// The places in a query's text that stand for a value, not those in quotes or comments. → [{ at, end, name, index, expr, before: '%' | '', after }]
const VALUE = /('(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|::|\\:|\?\?)|(%?)(?::([A-Za-z_$][\w$]*)|[:?]#\{((?:[^{}]|\{[^{}]*\})*)\}|\?(\d*))(%?)/g;
function placesIn(text) {
  const out = []; let n = 0;
  for (const m of text.matchAll(VALUE)) {
    if (m[1] !== undefined) continue;
    const [all, , before, name, expr, index, after] = m;
    out.push({ at: m.index, end: m.index + all.length, name: name || '', expr: expr?.trim() || '', index: index === undefined ? 0 : index ? +index : ++n, before, after });
  }
  return out;
}
const wordsOf = (text) => text.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, '');
// 'read' | 'update' | 'delete' | 'insert' | 'other' (it can't be shown without running it)
function doesWhat(text) {
  const plain = text.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g, ' '), word = /^[\s(]*([a-z]+)/i.exec(plain)?.[1].toLowerCase() || '';
  if (word === 'with') { const w = /\)\s*(select|insert|update|delete|merge)\b/gi; let last = ''; for (let m; (m = w.exec(plain));) { const before = plain.slice(0, m.index + 1); if (before.split('(').length === before.split(')').length) { last = m[1].toLowerCase(); break; } } return /\(\s*(insert|update|delete|merge)\b/i.test(plain) ? 'other' : last === 'select' ? 'read' : last === 'merge' ? 'other' : last || 'read'; }
  return ['select', 'from', 'values', 'table'].includes(word) ? 'read' : ['update', 'delete', 'insert'].includes(word) ? word : 'other';
}

// Java code → [{ line, top: where a mark above it goes, repo, entity, method, text, native, does, params: [{ key, name, type, many, primitive, expr }], paged, problem }]
// constant(name as written: LIMITS.ONE) → the text of a constant of another file, or null
function readQueries(source, { constant = () => null } = {}) {
  const text = String(source).replace(/\r\n/g, '\n'); if (!/@(?:[\w.]+\.)?(?:Query|NativeQuery)\b/.test(text)) return [];
  const { plain, texts } = scan(text), plainLines = plain.split('\n'), out = [], lineOf = (at) => text.slice(0, at).split('\n').length;
  const own = (name) => {
    const m = new RegExp(`\\bString\\s+${name}\\s*=`).exec(plain); if (!m) return null;
    const from = m.index + m[0].length, end = plain.indexOf(';', from); return end < 0 ? null : valueOf(from, end, 1);
  };
  // "a" + B + "c" → its text, or null
  function valueOf(from, to, depth = 0) {
    let joined = ''; if (depth > 5) return null;
    for (const p of pieces(plain, from, to, '+')) {
      const t = texts.find((x) => x.at >= p.at && x.end <= p.end), written = text.slice(p.at, p.end).trim();
      if (t && text.slice(t.at, t.end) === written) { joined += javaText(written); continue; }
      const found = /^[\w.]+$/.test(written) ? (written.includes('.') ? null : own(written)) ?? constant(written) ?? own(written.split('.').pop()) : null; if (found === null) return null;
      joined += found;
    }
    return joined;
  }
  for (const m of plain.matchAll(/@(?:[\w.]+\.)?(Query|NativeQuery)\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = closing(plain, open), args = pieces(plain, open + 1, end - 1, ',').map((p) => { const k = /^\s*(\w+)\s*=(?!=)/.exec(plain.slice(p.at, p.end)); return { key: k?.[1] || 'value', at: p.at + (k ? k[0].length : 0), end: p.end }; });
    const arg = (key) => args.find((a) => a.key === key), value = arg('value'), written = (a) => (a ? text.slice(a.at, a.end).trim() : '');
    const at = skip(plain, end), before = plain.slice(0, m.index), types = [...before.matchAll(/\b(?:interface|class)\s+(\w+)/g)], holder = types.at(-1);
    let head = plain.slice(at, at + 4000), generic = 0; if (head[0] === '<') { let depth = 0; for (; generic < head.length; generic++) { if (head[generic] === '<') depth++; else if (head[generic] === '>' && !--depth) { generic++; break; } } head = head.slice(generic); }
    const method = /^\s*[\w.]+(?:\s*<[^;{}()]*>)?(?:\s*\[\s*\])*\s+(\w+)\s*\(/.exec(head); if (!method || !holder) continue;
    const from = at + generic + method[0].length - 1, to = closing(plain, from);
    const given = pieces(plain, from + 1, to - 1, ',').flatMap((p, i) => {
      const code = plain.slice(p.at, p.end), named = /@(?:[\w.]+\.)?Param\s*\(/.exec(code), label = named && texts.find((t) => t.at >= p.at + named.index && t.end <= p.end)?.text;
      const d = /^([\s\S]*?[\w>\].])\s+(\w+)\s*$/.exec(code.replace(/@[\w.]+(\s*\((?:[^()]|\([^()]*\))*\))?/g, ' ').trim()); return d ? [{ i: i + 1, name: label || d[2], own: d[2], written: bare(d[1]), ...kindOf(d[1]) }] : [];
    });
    const values = given.filter((g) => !PAGING.test(g.type)), query = value ? valueOf(value.at, value.end) : null, native = m[1] === 'NativeQuery' || /^true$/.test(written(arg('nativeQuery')));
    const params = [], seen = new Set(); let problem = '';
    if (query === null) problem = value ? `Its text is put together with ${written(value).match(/[A-Za-z_][\w.]*(?=\s*(?:\+|$))/)?.[0] || 'something'}, which wasn't found` : arg('name') ? 'It is a named query, whose text is elsewhere' : 'It has no text';
    for (const x of query === null ? [] : placesIn(query)) {
      if (x.expr === '#entityName') continue;
      const key = x.expr ? `#{${x.expr}}` : x.name ? `:${x.name}` : `?${x.index}`; if (seen.has(key)) continue; seen.add(key);
      const g = x.expr ? null : x.name ? values.find((v) => v.name === x.name) || values.find((v) => v.own === x.name) : values[x.index - 1];
      params.push({ key, name: g?.name || x.expr.replace(/^#/, '') || x.name || key, type: g?.type || '', many: !!g?.many, primitive: /^(int|long|short|byte|double|float|boolean|char)$/.test(g?.written || ''), expr: !!x.expr });
    }
    const repo = holder[1], parent = /^[^{]*\bextends\s+[^{]*?\w+\s*<\s*([\w.]+)\s*[,>]/.exec(plain.slice(holder.index));
    // Above the annotations that come before it, such as @Modifying
    const line = lineOf(m.index); let top = line; while (top > 1 && /^\s*@(?!interface\b)[^;{}]*$/.test(plainLines[top - 2])) top--;
    out.push({ line, top, repo, entity: parent ? bare(parent[1]) : '', method: method[1], text: query ?? '', native, does: query === null ? 'read' : doesWhat(wordsOf(query)), params, paged: given.some((g) => PAGING.test(g.type)), problem });
  }
  // Overloads: findAll, findAll 2
  const times = new Map(); for (const q of out) { const k = `${q.repo}.${q.method}`, n = (times.get(k) || 0) + 1; times.set(k, n); q.key = n > 1 ? `${k}#${n}` : k; }
  return out;
}

// The enums of a file: [{ name, outer: the type it is in | '', values }]
function readEnums(source) {
  if (!/\benum\s+\w/.test(source)) return [];
  const { plain } = scan(source);
  const types = [...plain.matchAll(/\b(?:class|interface|record|enum)\s+(\w+)[^{;]*\{/g)].map((x) => ({ name: x[1], at: x.index, end: closing(plain, x.index + x[0].length - 1) })); // once, as generated code has hundreds
  return [...plain.matchAll(/\benum\s+(\w+)[^{;]*\{/g)].map((m) => {
    const open = m.index + m[0].length - 1, end = closing(plain, open) - 1; let stop = end, depth = 0;
    for (let i = open + 1; i < end; i++) { if ('({'.includes(plain[i])) depth++; else if (')}'.includes(plain[i])) depth--; else if (plain[i] === ';' && !depth) { stop = i; break; } }
    const values = pieces(plain, open + 1, stop, ',').map((p) => /^\s*(?:@\w+(?:\s*\((?:[^()]|\([^()]*\))*\))?\s*)*([A-Za-z_$][\w$]*)/.exec(plain.slice(p.at, p.end))?.[1]).filter(Boolean);
    const around = types.findLast((x) => x.at < m.index && x.end > m.index);
    return { name: m[1], outer: around?.name || '', values };
  });
}

// ---- a text with its values beside it, as main/db.js takes it
// kind: what Postgres is told it is. Text, dates and enums are left for Postgres to find out, as its JDBC driver does for dates.
const CASTS = { Long: 'bigint', long: 'bigint', BigInteger: 'numeric', Integer: 'integer', int: 'integer', Short: 'smallint', short: 'smallint', Byte: 'smallint', byte: 'smallint', BigDecimal: 'numeric', Double: 'double precision', double: 'double precision', Float: 'real', float: 'real', Boolean: 'boolean', boolean: 'boolean', UUID: 'uuid' };
const ALONE = { LocalDate: 'date', LocalDateTime: 'timestamp', OffsetDateTime: 'timestamptz', ZonedDateTime: 'timestamptz', Instant: 'timestamptz', Timestamp: 'timestamptz', Date: 'timestamptz', LocalTime: 'time' };
// One more value in `vars` → what stands for it in the text. after: the text behind it
function bound(vars, value, type, after = '') {
  if (value === null || value === undefined) return 'NULL';
  const name = `p${Object.keys(vars).length + 1}`; vars[name] = String(value);
  const cast = CASTS[type] || (/^\s*\)*\s*is\s+(not\s+)?null\b/i.test(after) ? ALONE[type] || 'varchar' : ''); // Postgres can't tell by "? is null"
  return cast ? `CAST({{${name}}} AS ${cast})` : `{{${name}}}`;
}

// A native query as it is run. values: { key: text | [text] | null } → { sql, vars }
function nativeSql(q, values, table = '') {
  const vars = {}; let out = '', last = 0;
  for (const x of placesIn(q.text)) {
    out += q.text.slice(last, x.at); last = x.end;
    if (x.expr === '#entityName') { out += table || q.entity; continue; }
    const key = x.expr ? `#{${x.expr}}` : x.name ? `:${x.name}` : `?${x.index}`, p = q.params.find((y) => y.key === key), v = values[key], after = q.text.slice(x.end);
    if (Array.isArray(v)) { out += v.length ? v.map((one) => bound(vars, one, p?.type)).join(', ') : 'NULL'; continue; }
    out += bound(vars, v === null || v === undefined ? null : `${x.before}${v}${x.after}`, p?.type, after);
  }
  return { sql: (out + q.text.slice(last)).replace(/\\:/g, ':').replace(/\?\?/g, '?'), vars };
}

// ---- cutting SQL at its words
// The words and signs outside brackets, quotes and comments → [{ at, end, word }]
function words(sql, from = 0, to = sql.length) {
  const re = /'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\{\{\w+\}\}|[A-Za-z_][\w$]*|[(),=;]/g, out = []; let depth = 0; re.lastIndex = from;
  for (let m; (m = re.exec(sql)) && m.index < to;) {
    if (m[0] === '(') { depth++; continue; } if (m[0] === ')') { depth--; continue; }
    if (!depth && /^[A-Za-z_,=;]/.test(m[0])) out.push({ at: m.index, end: re.lastIndex, word: m[0].toLowerCase() });
  }
  return out;
}
const commas = (sql, from, to) => { const cut = words(sql, from, to).filter((w) => w.word === ',').map((w) => w.at); return [from, ...cut.map((c) => c + 1)].map((a, i) => sql.slice(a, cut[i] ?? to).trim()); };
// 'select a, b from …' → { list: ['a', 'b'], from: the place of its FROM, start: where the list begins } | null
function selectOf(sql) {
  const all = words(sql), s = all.findIndex((w) => w.word === 'select'), f = all.findIndex((w, i) => i > s && w.word === 'from'); if (s < 0) return null;
  let start = all[s].end; if (all[s + 1]?.word === 'distinct') start = all[s + 1].end;
  const end = f < 0 ? sql.length : all[f].at; return { list: commas(sql, start, end), from: end, start };
}
const nameOf = (x) => { const m = /(?:^|\.)("(?:""|[^"])+"|[\w$]+)$/.exec(x.trim()); return m ? m[1].replace(/^"|"$/g, '') : ''; };
const quote = (name) => `"${String(name).replace(/"/g, '""').slice(0, 60)}"`;

// A native UPDATE, DELETE or INSERT as a query for the rows that it is about. The columns that change come first, as "x now" and "x after".
// → { sql, changes: [column] } | { problem }
function rowsOf(sql, does) {
  const text = sql.replace(/[\s;]+$/, ''), all = words(text), verb = all.find((w) => w.word === does), no = (problem) => ({ problem }); if (!verb) return no('This query can\'t be read');
  const lead = text.slice(0, verb.at), rest = all.filter((w) => w.at > verb.at), find = (...ws) => rest.find((w) => ws.includes(w.word)), stop = find('returning')?.at ?? text.length;
  if (does === 'insert') {
    const conflict = rest.find((w, i) => w.word === 'on' && rest[i + 1]?.word === 'conflict'), select = find('select', 'values'), to = conflict?.at ?? stop; if (!select || /\bdefault\s+$/i.test(text.slice(0, select.at))) return no('This query adds one row, so there are no rows to look up');
    return { sql: `${lead}${text.slice(select.at, to).trim()}`, changes: [], upsert: !!conflict };
  }
  const where = find('where'), end = where && where.at < stop ? where.at : stop, filter = text.slice(end, stop).trim(); if (/^where\s+current\s+of\b/i.test(filter)) return no('This query works on the row of a cursor');
  if (does === 'delete') {
    const from = find('from'), using = find('using'); if (!from) return no('This query can\'t be read');
    const table = text.slice(from.end, using ? using.at : end).trim().replace(/^only\s+/i, ''), alias = aliasOf(table); return { sql: `${lead}SELECT ${alias}.* FROM ${table}${using ? `, ${text.slice(using.end, end).trim()}` : ''} ${filter}`.trim(), changes: [] };
  }
  const set = find('set'), from = find('from'); if (!set) return no('This query can\'t be read');
  const table = text.slice(verb.end, set.at).trim().replace(/^only\s+/i, ''), alias = aliasOf(table), parts = commas(text, set.end, from && from.at < end ? from.at : end), changes = [];
  const list = parts.map((p) => { const eq = words(p).find((w) => w.word === '='), name = eq && nameOf(p.slice(0, eq.at)); if (!name) return null; changes.push(name); const e = p.slice(eq.end).trim(); return `${alias}.${p.slice(0, eq.at).trim().split('.').pop()} AS ${quote(`${name} now`)}, ${/^default$/i.test(e) ? '\'(default)\'' : e} AS ${quote(`${name} after`)}`; });
  if (list.includes(null)) return { sql: `${lead}SELECT ${alias}.* FROM ${table}${from && from.at < end ? `, ${text.slice(from.end, end).trim()}` : ''} ${filter}`.trim(), changes: [] };
  return { sql: `${lead}SELECT ${list.join(', ')}, ${alias}.* FROM ${table}${from && from.at < end ? `, ${text.slice(from.end, end).trim()}` : ''} ${filter}`.trim(), changes };
}
const aliasOf = (table) => { const m = /^((?:"(?:""|[^"])+"|[\w$]+)(?:\.(?:"(?:""|[^"])+"|[\w$]+))?)(?:\s*\*)?(?:\s+(?:as\s+)?("(?:""|[^"])+"|[\w$]+))?$/i.exec(table.trim()); return m ? m[2] || m[1] : table; };

// ---- JPQL
// What Spring does to a query before JPA sees it: #{…} and LIKE %:x% become values of their own.
// → { text, binds: [{ name, key, before, after }] }
function jpql(q) {
  const binds = []; let out = '', last = 0; const same = new Map();
  for (const x of placesIn(q.text)) {
    out += q.text.slice(last, x.at); last = x.end;
    if (x.expr === '#entityName') { out += '#{#entityName}'; continue; }
    const key = x.expr ? `#{${x.expr}}` : x.name ? `:${x.name}` : `?${x.index}`, id = `${x.before}${key}${x.after}`;
    if (!same.has(id)) { const name = x.name && !x.before && !x.after ? x.name : `aw_${binds.length + 1}`; same.set(id, name); binds.push({ name, key, before: x.before, after: x.after }); }
    out += `:${same.get(id)}`;
  }
  return { text: (out + q.text.slice(last)).replace(/\\:/g, ':').replace(/[\s;]+$/, ''), binds };
}
// UPDATE and DELETE in JPQL → { rows: a query for the entities it is about, entity, alias, where, sets: [{ name, value }] } | { problem }
function jpqlRows(text, does) {
  const all = words(text), verb = all.find((w) => w.word === does), set = all.find((w) => w.word === 'set'), where = all.find((w) => w.word === 'where'), end = where?.at ?? text.length;
  if (!verb) return { problem: 'This query can\'t be read' };
  if (does === 'insert') { const s = all.find((w) => w.word === 'select'); return s ? { rows: text.slice(s.at), sets: [] } : { problem: 'This query adds rows with fixed values, so there are no rows to look up' }; }
  const head = text.slice(verb.end, does === 'update' ? set?.at ?? end : end).trim().replace(/^versioned\s+/i, '').replace(/^from\s+/i, ''), m = /^([\w.$]+|#\{#entityName\})(?:\s+(?:as\s+)?(\w+))?$/i.exec(head);
  if (!m || (does === 'update' && !set)) return { problem: 'This query can\'t be read' };
  const alias = m[2] || 'awRow', filter = where ? text.slice(where.at) : '', from = `from ${m[1]} ${alias}`;
  const sets = does !== 'update' ? [] : commas(text, set.end, end).map((p) => { const eq = words(p).find((w) => w.word === '='); return eq && { name: p.slice(0, eq.at).trim().replace(new RegExp(`^${alias}\\.`), ''), value: p.slice(eq.end).trim() }; });
  if (sets.includes(undefined)) return { problem: 'This query can\'t be read' };
  // What Hibernate makes of "x = value" is taken from an ORDER BY, where no filter of the entity can get in between.
  return { rows: `select ${alias} ${from} ${filter}`.trim(), sets: sets.map((s) => ({ ...s, probe: `select ${alias} ${from} order by case when ${alias}.${s.name} = ${/^null$/i.test(s.value) ? `${alias}.${s.name}` : s.value} then 0 else 1 end` })) };
}
// '… case when o1_0.status=? then 0 …' → { column: 'o1_0.status', value: '?' }
function probed(sql) {
  const all = words(sql), by = all.findLast((w) => w.word === 'case'), when = all.find((w) => by && w.at > by.at && w.word === 'when'), eq = all.find((w) => when && w.at > when.at && w.word === '='), then = all.find((w) => eq && w.at > eq.at && w.word === 'then');
  return then ? { column: sql.slice(when.end, eq.at).trim().replace(/^\(/, ''), value: sql.slice(eq.end, then.at).trim().replace(/\)$/, (c, i, s) => (s.split('(').length < s.split(')').length ? '' : c)) } : null;
}

// What to call the columns of Hibernate's SQL, which often has the same name twice: what the query itself calls them, else the column, with its table for a joined one.
function labels(sql, text) {
  const s = selectOf(sql); if (!s) return [];
  const own = /^\s*select\b/i.test(text) ? selectOf(text)?.list : null, made = own?.length === 1 && /^new\s+[\w.$]+\s*\(([\s\S]*)\)$/i.exec(own[0]), asked = made ? commas(made[1], 0, made[1].length) : own;
  const exact = asked?.length === s.list.length ? asked.map((a) => / as (\w+)$/i.exec(a.replace(/\s+/g, ' '))?.[1] || a.replace(/\s+/g, ' ')) : null, tables = new Map();
  for (const m of sql.slice(s.from).matchAll(/\b(?:from|join)\s+([\w."]+)\s+(\w+)/gi)) if (!tables.has(m[2])) tables.set(m[2], nameOf(m[1]));
  const first = tables.keys().next().value, used = new Map();
  return s.list.map((x, i) => {
    const e = x.replace(/\s+as\s+\w+$/i, ''), c = /^(\w+)\.("?[\w$]+"?)$/.exec(e);
    let name = exact && !/^\w+$/.test(exact[i]) && c ? exact[i] : exact && !(c && asked.length === 1 && /^\w+$/.test(exact[i]) && !/ as /i.test(asked[i])) ? exact[i] : c ? (c[1] === first ? nameOf(c[2]) : `${tables.get(c[1]) || c[1]}.${nameOf(c[2])}`) : e;
    name = name.replace(/\{\{\w+\}\}/g, '?').slice(0, 80); const n = (used.get(name) || 0) + 1; used.set(name, n); return n > 1 ? `${name} (${n})` : name;
  });
}

module.exports = { readQueries, readEnums, placesIn, doesWhat, nativeSql, rowsOf, jpql, jpqlRows, probed, labels, selectOf, bound, quote, nameOf, words, CASTS };
