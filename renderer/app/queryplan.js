// Why a query is slow, read from Postgres's own plan (main/db.js explainQuery): its steps with the time or cost that each one takes by
// itself, what stands out, and which index might help. An index is only ever text to copy: every connection here is read-only.
// No DOM and nothing sent anywhere. Drawing is views/queryplan.js.
//
// The conditions in a plan are text that Postgres writes in one fixed way: each part in brackets, columns with their table's alias in
// front, constants with their type: ((o.status)::text = 'OPEN'::text) AND (o.total > '5'::numeric).

const BIG = 10000; // rows; reading fewer is quick with or without an index
// Big numbers to three digits: with parallel workers Postgres gives averages, which don't add up to the last row.
export const count = (n) => { const step = n >= 100000 ? 10 ** (Math.floor(Math.log10(n)) - 2) : 1; return (Math.round(n / step) * step).toLocaleString('en-US'); };
const rowsText = (n) => `${count(n)} row${Math.round(n) === 1 ? '' : 's'}`;
export const msText = (ms) => (ms >= 10000 ? `${(ms / 1000).toFixed(1)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : ms >= 10 ? `${Math.round(ms)} ms` : `${ms.toFixed(1)} ms`);
export const bytesText = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);

// ---- conditions

// Calls at(index, depth) for each character outside quotes; at returning true ends it.
function scan(s, at) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"') {
      const escapes = c === "'" && /(^|[^\w])E$/.test(s.slice(Math.max(0, i - 2), i));
      for (i++; i < s.length; i++) { if (escapes && s[i] === '\\') i++; else if (s[i] === c) { if (s[i + 1] === c) i++; else break; } }
      continue;
    }
    if (c === ')' || c === ']') depth--;
    if (at(i, depth)) return;
    if (c === '(' || c === '[') depth++;
  }
}
function bare(text) { // without brackets around the whole of it
  let s = text.trim();
  while (s.startsWith('(')) {
    let end = -1; scan(s, (i, depth) => { if (s[i] === ')' && depth === 0) { end = i; return true; } return false; });
    if (end !== s.length - 1) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}
function split(text, word) {
  const s = bare(text), parts = []; let from = 0;
  scan(s, (i, depth) => { if (depth === 0 && i >= from && s.startsWith(` ${word} `, i)) { parts.push(s.slice(from, i)); from = i + word.length + 2; } return false; });
  return [...parts, s.slice(from)];
}
const OPERATOR = /^ (=|<>|<=|>=|<|>|!?~~\*?|!?~\*?|@>|&&|\?|IS NOT NULL$|IS NULL$|IS NOT|IS)(?= |$)/;
const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const COLUMN = /("(?:""|[^"])+"|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)\.("(?:""|[^"])+"|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)(?!\s*\(|[\w$"])/g;
const unquote = (s) => (s.startsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s);
const quote = (s) => (/^[a-z_][a-z0-9_$]*$/.test(s) && !RESERVED.has(s) ? s : `"${s.replace(/"/g, '""')}"`);
const RESERVED = new Set('all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_date current_role current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime localtimestamp not null offset on only or order placing primary references returning select session_user some symmetric table then to trailing true union unique user using variadic when where window with authorization binary collation concurrently cross current_schema freeze full ilike inner is isnull join left like natural notnull outer overlaps right similar tablesample verbose'.split(' '));
const noText = (s) => s.replace(/'(?:''|[^'])*'/g, "''");
const aliasesIn = (s) => new Set([...noText(s).matchAll(COLUMN)].map((m) => unquote(m[1])));

// One side of a comparison, as far as it is about the table with this alias. → { column, expression, cast } | null
function operand(text, alias) {
  if (!aliasesIn(text).has(alias)) return null;
  let s = bare(text), cast = '';
  let at = -1; scan(s, (i, depth) => { if (depth === 0 && s.startsWith('::', i)) at = i; return false; });
  if (at > 0) { cast = s.slice(at + 2); s = bare(s.slice(0, at)); }
  const whole = [...s.matchAll(COLUMN)];
  const column = whole.length === 1 && whole[0][0].length === s.length ? unquote(whole[0][2]) : null;
  const columns = [...new Set([...noText(s).matchAll(COLUMN)].map((m) => unquote(m[2])))];
  return { column, columns, cast, expression: s.replace(COLUMN, (m, a, c) => (unquote(a) === alias ? c : m)) };
}
// Functions whose result only depends on what they are given, which an index needs.
const INDEXABLE = /^(lower|upper|btrim|ltrim|rtrim|md5|abs|length)\((?:"(?:""|[^"])+"|[\w$]+)\)$/;

// One condition on a table. → { kind: 'equal' | 'range' | 'prefix' | 'contains' | 'gin' | 'wrapped' | 'either' | 'other', column, key (what an index would hold), why }
export function readCondition(text, alias, types = new Map()) {
  const either = split(text, 'OR');
  if (either.length > 1) { const parts = either.map((x) => split(x, 'AND').map((y) => readCondition(y, alias, types))); return { kind: 'either', parts }; }
  let s = bare(text), op = '', left = s, right = '';
  scan(s, (i, depth) => { const m = depth === 0 && s[i] === ' ' && OPERATOR.exec(s.slice(i)); if (!m) return false; op = m[1]; left = s.slice(0, i); right = s.slice(i + m[0].length).trim(); return true; });
  if (!op) { // a yes/no column by itself
    const x = operand(s.replace(/^NOT /, ''), alias);
    return x?.column && !x.cast ? { kind: 'equal', column: x.column, key: quote(x.column) } : { kind: 'other' };
  }
  let l = operand(left, alias), r = operand(right, alias);
  if (l && r) return { kind: 'other' }; // two columns of one row
  if (!l && r) { l = r; op = FLIP[op] || op; right = left; }
  if (!l) return { kind: 'other' };
  const type = types.get(l.column) || '';
  const same = !l.cast || (/^(text|character varying)$/.test(l.cast) && /^(text|character varying)$/.test(type)); // these two compare as they are
  const equality = op === '=' || op === 'IS NULL', compares = equality || /^[<>]=?$/.test(op) || /^~~\*?$/.test(op);
  if (!compares && !['@>', '&&', '?'].includes(op)) return { kind: 'other' };
  const outside = (kind, why) => ({ kind, column: l.column || l.columns[0], expression: l.expression, why });
  if (l.column && !same) return outside('wrapped', /^date$/.test(l.cast) ? 'day' : 'cast');
  if (!l.column) {
    if (equality && INDEXABLE.test(l.expression) && !(l.cast && l.cast !== 'text')) return { kind: 'equal', column: l.columns[0], key: l.expression, computed: true };
    return outside('wrapped', /^(date_trunc|date_part|EXTRACT|to_char)\b/i.test(l.expression) ? 'day' : 'function');
  }
  const at = { column: l.column, key: quote(l.column) };
  if (['@>', '&&', '?'].includes(op)) return { kind: 'gin', ...at };
  if (/^~~/.test(op)) {
    const pattern = /^'((?:''|[^'])*)'/.exec(right)?.[1];
    return op === '~~' && pattern !== undefined && !/^[%_]/.test(pattern) ? (/[%_]/.test(pattern) ? { kind: 'prefix', column: l.column, key: `${quote(l.column)} text_pattern_ops` } : { kind: 'equal', ...at }) : { kind: 'contains', ...at };
  }
  return { kind: equality ? 'equal' : 'range', ...at };
}
const conditions = (text, alias, types) => (text ? split(text, 'AND').map((x) => readCondition(x, alias, types)) : []);

// ---- the steps

const KIDS = (n) => n.Plans || [];
const isCte = (n) => /^CTE /.test(n['Subplan Name'] || '');
// Postgres's name for a step → what it does, in plain words
const WORDS = { 'Seq Scan': (t) => `Read all of ${t}`, 'Index Scan': (t, n) => `Find rows of ${t} with ${n['Index Name']}`, 'Index Only Scan': (t, n) => `Read ${n['Index Name']} of ${t}`, 'Bitmap Heap Scan': (t) => `Fetch the rows found from ${t}`,
  'Bitmap Index Scan': (t, n) => `Look up in ${n['Index Name']}`, BitmapAnd: () => 'Rows that are in all of these', BitmapOr: () => 'Rows that are in any of these', 'Nested Loop': () => 'Join: for each row, look up the other side', 'Hash Join': () => 'Join through a table in memory',
  'Merge Join': () => 'Join two sorted lists', Hash: () => 'Put the rows in memory for the join', Sort: () => 'Sort', 'Incremental Sort': () => 'Sort in parts', Limit: () => 'Stop after the first rows', Aggregate: (t, n) => (n['Group Key'] ? 'Group' : 'Count or sum'), WindowAgg: () => 'Window functions',
  Gather: () => 'Collect from the parallel workers', 'Gather Merge': () => 'Collect from the parallel workers, in order', Append: () => 'One after the other', 'Merge Append': () => 'Combine sorted lists', Materialize: () => 'Keep the rows to read them again', Memoize: () => 'Remember earlier look-ups',
  Unique: () => 'Drop duplicates', SetOp: () => 'Compare two results', Result: () => 'Work out a result', 'CTE Scan': (t, n) => `Read the WITH query ${n['CTE Name']}`, 'Subquery Scan': (t, n) => `Read the subquery ${n.Alias || ''}`.trim(), 'Function Scan': (t, n) => `Read from ${n['Function Name'] || 'a function'}()`,
  'Values Scan': () => 'Read the listed values', LockRows: () => 'Lock the rows', ProjectSet: () => 'Work out sets of rows', 'Foreign Scan': (t) => `Read ${t || 'tables'} on another server` };

// → [Step] in the order of the plan. Step: { n (the raw step), id, depth, parent, kids, words, name, table: facts | null, loops, rows, expected, removed: all loops together,
//    whole, own: ms or cost (with its steps below, by itself), share: of the query, 0 to 1 }
function steps(plan, measured, facts) {
  const list = [], cte = new Map();
  const shares = (n) => !!n['Parallel Aware'] || KIDS(n).some(shares);
  // Below a Gather several processes share the work. procs: how many did; planned: how many Postgres reckoned with. Times and rows are averages over them
  const walk = (n, parent, depth, { procs, planned, loops }) => {
    const table = facts.get(JSON.stringify([n.Schema, n['Relation Name']])) || null;
    const s = { n, id: list.length, depth, parent, kids: [], table, loops: measured ? n['Actual Loops'] || 0 : loops };
    const copies = !shares(n) && (measured ? s.loops === procs : loops === 1); // each process does all of it, such as reading a small table
    s.expected = n['Plan Rows'] * (copies ? 1 : (measured ? s.loops / procs : loops) * planned);
    s.rows = measured ? n['Actual Rows'] * (copies ? 1 : s.loops) : s.expected;
    s.removed = measured ? ((n['Rows Removed by Filter'] || 0) + (n['Rows Removed by Index Recheck'] || 0)) * (copies ? 1 : s.loops) : 0;
    s.copies = copies; s.times = measured && !n['Parallel Aware'] ? Math.round(s.loops / procs) : 1;
    s.words = (WORDS[n['Node Type']] || (() => n['Node Type']))(n['Relation Name'] || '', n); s.name = `${n['Parallel Aware'] ? 'Parallel ' : ''}${n['Node Type']}`;
    if (measured) s.whole = (n['Actual Total Time'] || 0) * s.loops / procs;
    list.push(s);
    const gather = /^Gather/.test(n['Node Type']), workers = n['Workers Planned'] || 0;
    KIDS(n).forEach((k, i) => {
      const below = measured ? (gather && n['Actual Loops'] ? Math.max(1, (k['Actual Loops'] || 0) / n['Actual Loops']) : procs) : 1;
      const inner = n['Node Type'] === 'Nested Loop' && k['Parent Relationship'] === 'Inner', each = /^SubPlan/.test(k['Subplan Name'] || '') && !JSON.stringify([n.Filter, n.Output]).includes(`hashed ${k['Subplan Name']}`);
      const again = n['Node Type'] === 'Materialize' ? 1 : loops * (inner ? Math.max(1, KIDS(n)[0]['Plan Rows']) : each ? Math.max(1, n['Plan Rows']) : 1);
      const kid = walk(k, s, depth + 1, { procs: below, planned: gather ? Math.max(1, workers + Math.max(0, 1 - 0.3 * workers)) : planned, loops: again }); s.kids.push(kid);
      if (measured && gather && Math.abs(kid.rows - s.rows) < below) kid.rows = s.rows; // the average, rounded, against the exact number
      if (isCte(k)) cte.set(k['Subplan Name'].slice(4), kid);
    });
    return s;
  };
  const root = walk(plan, null, 0, { procs: 1, planned: 1, loops: 1 });
  if (measured) {
    // A WITH query runs when something reads it, so its time is inside that step's, not in the step it is listed under.
    for (const s of list) {
      let own = s.whole; for (const k of s.kids) if (!isCte(k.n)) own -= k.whole;
      if (s.n['Node Type'] === 'CTE Scan') { const from = cte.get(s.n['CTE Name']); if (from && !from.counted) { from.counted = true; own -= from.whole; } }
      s.own = Math.max(0, own);
    }
  } else {
    // Cost is what Postgres expects for one go to the end; a step is given no more than the step above it has left (LIMIT stops early).
    const spread = (s, whole) => {
      s.whole = whole; let left = whole; const scale = s.n['Total Cost'] ? whole / s.n['Total Cost'] : 0;
      for (const k of s.kids) { const mine = Math.min(left, k.n['Total Cost'] * scale * Math.max(1, k.loops / s.loops)); left -= mine; spread(k, mine); }
      s.own = left;
    };
    spread(root, plan['Total Cost']);
  }
  const all = list.reduce((sum, s) => sum + s.own, 0) || 1;
  for (const s of list) s.share = s.own / all;
  return list;
}

// ---- what stands out

const nameOf = (t) => `${quote(t.schema)}.${quote(t.name)}`;
const under = (s, test) => { for (let x = s.parent; x; x = x.parent) if (test(x.n)) return true; return false; };
const through = (s, types) => { let x = s; while (x && types.includes(x.n['Node Type']) && x.kids.length) x = x.kids[0]; return x; };
const distinct = (t, column) => { const d = t.columns?.find(([c]) => c === column)?.[2]; return d == null ? 0 : d < 0 ? -d * Math.max(0, t.rows) : d; };
const plainKey = (k) => k.replace(/ text_pattern_ops$/, '');

// The index for these conditions on a table: columns compared with one value first, then the order asked for or one range. → { keys, method } | null
function keysFor(t, conds, sort) {
  const equal = [...new Map(conds.filter((c) => c.kind === 'equal').map((c) => [c.key, c])).values()].sort((a, b) => distinct(t, b.column) - distinct(t, a.column));
  const keys = [];
  for (const c of equal) { keys.push(c.key); if (keys.length === 3 || (!sort && distinct(t, c.column) >= Math.max(1000, t.rows / 10))) return { keys }; }
  if (sort) return { keys: [...keys, ...sort.filter((k) => !keys.includes(k.replace(/ DESC$/, '')))] };
  const rest = conds.find((c) => c.kind === 'range') || conds.find((c) => c.kind === 'prefix'); if (rest && !keys.includes(rest.key)) keys.push(rest.key);
  if (keys.length) return { keys };
  const gin = conds.find((c) => c.kind === 'gin'); return gin ? { keys: [gin.key], method: 'gin' } : null;
}
function existing(t, { keys, method = 'btree' }) {
  const want = keys.map(plainKey);
  return (t.indexes || []).find((i) => i.valid && !i.partial && i.method === method && want.every((k) => i.keys.slice(0, want.length).map(plainKey).includes(k)) && plainKey(i.keys[0]) === want[0]);
}
const indexSql = (t, { keys, method }) => `CREATE INDEX ${t.partitioned ? '' : 'CONCURRENTLY '}ON ${nameOf(t)}${method ? ` USING ${method}` : ''} (${keys.map((k) => (INDEXABLE.test(k) || /^("(?:""|[^"])+"|[\w$]+)( DESC| ASC)?( NULLS (FIRST|LAST))?( text_pattern_ops)?$/.test(k) ? k : `(${k})`)).join(', ')});`;

// Sort keys that an index on this table can hold, or null. All one way needs no direction: an index is read from either end.
function sortKeys(s, alias) {
  const keys = (s.n['Sort Key'] || []).map((k) => { const m = /^(.*?)( DESC)?( NULLS (?:FIRST|LAST))?$/.exec(k), o = operand(m[1], alias); return o?.column && !o.cast ? { key: quote(o.column), down: !!m[2], nulls: m[3] || '' } : null; });
  if (!keys.length || keys.includes(null) || keys.length > 3) return null;
  return keys.every((k) => k.down === keys[0].down && !k.nulls) ? keys.map((k) => k.key) : keys.map((k) => `${k.key}${k.down ? ' DESC' : ''}${k.nulls}`);
}
const WRAPPED = { day: (c) => `The condition works on the day or part of ${c.column}, so an index on ${c.column} can't be used. Compare the column itself with a start and an end, such as ${c.column} >= '2026-01-01' AND ${c.column} < '2026-01-02'.`,
  cast: (c) => `The condition turns ${c.column} into another type first, so an index on it can't be used. Compare it with a value of its own type.`, function: (c) => `The condition works on ${c.expression}, so an index on ${c.column} can't be used. Compare the column itself if you can.` };

// result: what main/db.js explainQuery gives. → { steps, findings: [{ title, text, share, step (its id), sql: [text], level: 'high' | 'medium' | 'low' }], ms, planningMs, cost, read, headline }
export function readPlan({ plan, tables = [], measured }) {
  const facts = new Map(tables.map((t) => [JSON.stringify([t.schema, t.name]), t]));
  const list = steps(plan.Plan, measured, facts), findings = [], done = new Set();
  const add = (s, title, text, { sql = [], share = s?.share || 0, level = share >= 0.3 ? 'high' : 'medium' } = {}) => {
    const twin = sql.length && findings.find((f) => f.sql.join() === sql.join()); if (twin) { twin.share = Math.min(1, twin.share + share); if (twin.share >= 0.3) twin.level = 'high'; return; }
    findings.push({ title, text, share, step: s ? s.id : null, sql, level });
  };
  const whole = (t) => (t?.root && facts.get(JSON.stringify(t.root))) || t; // the table that a partition is part of
  const typesOf = (t) => new Map((t?.columns || []).map(([c, type]) => [c, type]));
  const aliasOf = (s) => s.n.Alias || s.n['Relation Name'];
  // Suggests an index, or says why there is none to suggest.
  const suggest = (s, table, conds, title, why, { sort = null, share } = {}) => {
    const t = whole(table), either = conds.find((c) => c.kind === 'either');
    let wanted = keysFor(t, conds, sort), all = wanted && [wanted];
    if (!wanted && either) { const each = either.parts.map((p) => keysFor(t, p)); if (each.every(Boolean)) all = [...new Map(each.map((x) => [x.keys.join(), x])).values()].slice(0, 3); }
    if (!all) {
      const c = conds.find((x) => x.kind === 'wrapped');
      if (c) { const after = { keys: [quote(c.column)] }, has = existing(t, after); return add(s, title, `${why} ${WRAPPED[c.why](c)}${has ? '' : ' Then this index might help too.'}`, { share, sql: has ? [] : [indexSql(t, after)] }); }
      const like = conds.find((x) => x.kind === 'contains'); if (like) return add(s, title, `${why} The condition looks for text anywhere in ${like.column}, which an ordinary index can't do. A trigram index can, if the extension pg_trgm may be added to the database.`, { share, sql: [`CREATE EXTENSION IF NOT EXISTS pg_trgm;`, `CREATE INDEX ${t.partitioned ? '' : 'CONCURRENTLY '}ON ${nameOf(t)} USING gin (${like.key} gin_trgm_ops);`] });
      return add(s, title, `${why} Its condition isn't one that an ordinary index can answer.`, { share });
    }
    const missing = all.filter((x) => !existing(t, x));
    if (!missing.length) return add(s, title, `${why} There is an index for this already (${existing(t, all[0]).name}), but Postgres didn't choose it. That is right when many rows match, and wrong when its statistics are out of date.`, { share });
    add(s, title, `${why} ${missing.length > 1 ? 'These indexes might' : 'This index might'} help${sort ? ', because the rows then come in the right order and it can stop early' : ''}.`, { share, sql: missing.map((x) => indexSql(t, x)) });
  };
  const readBy = (s) => (measured ? s.rows + s.removed : Math.max(0, s.table?.rows || 0, s.table?.live || 0) * s.loops);

  // Joins that read a table over and over, or all of it for a few rows
  for (const s of list) {
    const type = s.n['Node Type']; if (!/^(Nested Loop|Hash Join|Merge Join)$/.test(type) || s.kids.length < 2) continue;
    const [outer, inner] = s.kids;
    if (type === 'Nested Loop') {
      const at = through(inner, ['Materialize']);
      // Only rows that don't depend on the other side are kept to be read again
      if (!s.n['Join Filter'] && (inner.n['Node Type'] === 'Materialize' || (inner.n['Node Type'] === 'Seq Scan' && !aliasesIn(inner.n.Filter || '').size)) && s.rows >= BIG * 10) { done.add(at); add(s, 'Joins every row of one side with every row of the other', `That makes ${rowsText(s.rows)}, and no condition ties the two sides together. Check that the query isn't missing one.`, { share: Math.min(1, s.share + inner.share + (at === inner ? 0 : at.share)) }); continue; }
      if (at.n['Node Type'] !== 'Seq Scan' || !at.table) continue;
      const pairs = measured ? Math.max(readBy(at), ((s.n['Rows Removed by Join Filter'] || 0) + s.n['Actual Rows']) * s.loops) : Math.max(1, outer.rows / s.loops) * s.loops * Math.max(1, readBy(at) / at.loops);
      if (pairs < BIG * 10) continue;
      const table = whole(at.table), types = typesOf(at.table), conds = [...conditions(s.n['Join Filter'], aliasOf(at), types), ...conditions(at.n.Filter, aliasOf(at), types)], share = Math.min(1, s.share + at.share + (at === inner ? 0 : inner.share));
      if (done.has(at)) continue; done.add(at);
      suggest(at, at.table, conds, `Goes through ${table.name} again for each of ${rowsText(outer.rows)}`, `That is ${rowsText(pairs)} to compare.`, { share });
    } else {
      const join = s.n['Join Type'], sides = [[outer, inner, !/^(Left|Full|Anti)$/.test(join)], [inner, outer, !/^(Right|Full)$/.test(join)]];
      for (const [side, other, may] of sides) {
        const at = through(side, ['Hash', 'Sort', 'Materialize', 'Gather', 'Gather Merge']), few = through(other, ['Hash', 'Sort', 'Materialize']);
        if (!may || at.n['Node Type'] !== 'Seq Scan' || !at.table || at.rows < BIG * 5 || few.rows > at.rows / 100 || s.rows > at.rows / 20 || done.has(at)) continue;
        const types = typesOf(at.table), conds = conditions(s.n['Hash Cond'] || s.n['Merge Cond'], aliasOf(at), types); if (!conds.some((c) => c.kind === 'equal')) continue;
        done.add(at); suggest(at, at.table, conds, `Reads all of ${whole(at.table).name} to match ${rowsText(few.rows)}`, `${rowsText(readBy(at))} read, ${count(s.rows)} of them wanted.`, { share: Math.min(1, at.share + s.share + (side === at ? 0 : side.share)) });
      }
    }
  }

  // Tables read from start to end; the partitions of one table count together
  const groups = new Map();
  for (const s of list) {
    if (s.n['Node Type'] !== 'Seq Scan' || !s.table || done.has(s)) continue;
    const t = whole(s.table), key = `${nameOf(t)} ${conditions(s.n.Filter, aliasOf(s), typesOf(s.table)).map((c) => `${c.kind} ${c.key}`).join()} ${s.table.root ? s.parent?.id : s.id}`;
    const g = groups.get(key) || { s, t, read: 0, kept: 0, share: 0 }; g.read += readBy(s); g.kept += s.rows; g.share += s.share; groups.set(key, g);
  }
  for (const { s, t, read, kept, share } of groups.values()) {
    if (read < BIG) continue;
    // Sorted only to give the first few: an index in that order lets Postgres stop there
    const sorter = s.parent?.n['Node Type'] === 'Sort' ? s.parent : null; let limit = sorter?.parent; if (limit?.n['Node Type'] === 'Gather Merge') limit = limit.parent;
    const sort = limit?.n['Node Type'] === 'Limit' && !s.table.root ? sortKeys(sorter, aliasOf(s)) : null;
    const conds = conditions(s.n.Filter, aliasOf(s), typesOf(s.table)), again = !s.copies && s.loops > 1 && !s.n['Parallel Aware'];
    if (sort) { const range = conds.some((c) => c.kind === 'range') && !conds.some((c) => c.kind === 'equal') && kept < read / 10; suggest(s, s.table, conds, `Sorts ${rowsText(kept)} of ${t.name} to return ${count(limit.rows)}`, `It has to read ${rowsText(read)} first.`, { sort: range ? null : sort, share: Math.min(1, share + sorter.share) }); continue; }
    // The lowest or highest value is at one end of an index
    const peak = !s.n.Filter && s.parent?.n['Node Type'] === 'Aggregate' && !s.parent.n['Group Key'] && s.parent.n.Output?.length === 1 && /^(?:PARTIAL )?(min|max)\((?:[^()]*\.)?("(?:""|[^"])+"|[\w$]+)\)$/.exec(s.parent.n.Output[0]);
    if (peak && typesOf(s.table).has(unquote(peak[2]))) { const column = unquote(peak[2]); suggest(s, s.table, [{ kind: 'equal', column, key: quote(column) }], `Reads all of ${t.name} for the ${peak[1] === 'max' ? 'highest' : 'lowest'} ${column}`, 'An index has it at one end.', { share }); continue; }
    if (s.n.Filter && kept <= read / 10) suggest(s, s.table, conds, again ? `Reads all of ${t.name} ${count(s.loops)} times` : `Reads all of ${t.name} to find ${rowsText(kept)}`, `${rowsText(read)} read${again ? ' in total' : ''}, ${count(kept)} kept.`, { share });
    else if (share >= 0.3) add(s, `Reads ${kept >= read * 0.99 ? 'all' : 'most'} of ${t.name}, and uses ${rowsText(kept)}`, 'An index seldom helps when most of a table is needed. What does: a condition that leaves more rows out, or a total that is kept ready, such as in a materialized view.', { share, level: 'low' });
  }

  for (const s of list) {
    const { n } = s, type = n['Node Type'], t = whole(s.table);
    // An index that finds far more than is wanted
    if (s.table && /^(Index Scan|Index Only Scan|Bitmap Heap Scan)$/.test(type) && s.removed >= BIG && s.removed >= s.rows * 10) {
      const by = n['Index Name'] || s.kids[0]?.n['Index Name'] || 'The index', types = typesOf(s.table);
      suggest(s, s.table, [...conditions(n['Index Cond'] || n['Recheck Cond'], aliasOf(s), types), ...conditions(n.Filter, aliasOf(s), types)], `${by} finds too many rows of ${t.name}`, `It led to ${rowsText(s.rows + s.removed)}, and only ${count(s.rows)} passed the other conditions.`, { share: Math.min(1, s.share + s.kids.reduce((sum, k) => sum + k.share, 0)) });
    }
    if (type === 'Index Only Scan' && (n['Heap Fetches'] || 0) * s.loops >= BIG) add(s, `${n['Index Name']} alone wasn't enough`, `Postgres had to look at the table for ${rowsText(n['Heap Fetches'] * s.loops)} as well, because ${t?.name || 'it'} hasn't been vacuumed since they changed.`, { sql: t ? [`VACUUM ${nameOf(t)};`] : [] });
    // Too little memory
    const parts = [n, ...(n.Workers || [])], disk = parts.reduce((sum, w) => sum + (w['Sort Space Type'] === 'Disk' ? w['Sort Space Used'] : 0) + (type === 'Aggregate' ? w['Disk Usage'] || 0 : 0), 0) * 1024;
    const spilled = disk || (n['Hash Batches'] > 1 ? Math.max(1, (n['Temp Written Blocks'] || 0) * 8192) : 0);
    if (spilled) add(s, `${/Sort/.test(type) ? 'Sorting' : type === 'Hash' ? 'Joining' : 'Grouping'} didn't fit in memory`, `${rowsText((/Sort/.test(type) ? s.rows : s.kids[0]?.rows) || s.rows)} went through files on disk${disk ? ` (${bytesText(disk)})` : ''}. Selecting fewer columns or rows makes it smaller. Or allow more memory where the query really runs, with work_mem.`);
    // A subquery for each row
    if (/^SubPlan/.test(n['Subplan Name'] || '') && s.loops >= 1000) { const inside = list.filter((x) => { for (let y = x; y; y = y.parent) if (y === s) return true; return false; }).reduce((sum, x) => sum + x.share, 0); if (inside >= 0.1) add(s, `Runs a subquery ${count(s.loops)} times`, 'Once for each row. A join, or one grouped subquery that is joined, usually does the same work once.', { share: inside }); }
    // Wrong expectations lead to wrong plans
    if (measured && s.table && s.loops && !/^Bitmap Index/.test(type) && !/SubPlan/.test(n.Filter || '')) {
      const got = s.rows, thought = s.expected, more = got > thought, off = more ? got / Math.max(1, thought) : thought / Math.max(1, got);
      if (off >= 10 && Math.max(got, thought) >= 1000 && (more || (s.copies && !under(s, (x) => /^(Limit|Merge Join)$/.test(x['Node Type']))))) {
        const made = s.table.analyzed || s.table.columns?.some((c) => c[2] != null);
        const old = !t.partitioned && (!made || s.table.changed > Math.max(1000, s.table.rows / 10));
        if (old) done.add(s.table);
        add(s, `Postgres expected ${rowsText(thought)} of ${t.name} and got ${count(got)}`, old ? `Its statistics are out of date${made ? `: ${rowsText(s.table.changed)} changed since they were made` : ': they were never made'}. It chooses the plan by them.` : 'It chooses the plan by such guesses. Conditions on columns that depend on each other are often behind it; CREATE STATISTICS can tell Postgres about them.', { sql: old ? [`ANALYZE ${nameOf(s.table)};`] : [], share: Math.max(s.share, 0.05) });
      }
    }
  }

  // The tables themselves
  for (const t of tables) {
    if (!t.partitioned && !done.has(t) && t.changed > Math.max(BIG, Math.max(0, t.rows) / 5)) add(null, `The statistics of ${t.name} are out of date`, `${rowsText(t.changed)} changed since they were made, and Postgres chooses the plan by them.`, { sql: [`ANALYZE ${nameOf(t)};`], level: 'medium' });
    for (const i of t.indexes || []) if (!i.valid) add(null, `The index ${i.name} is broken`, `Building it failed or was stopped, so Postgres doesn't use it for queries on ${t.name}. It has to be dropped and built again.`, { level: 'medium' });
  }
  const ms = measured ? plan['Execution Time'] : null, planningMs = plan['Planning Time'] ?? null, jit = plan.JIT?.Timing?.Total;
  if (measured && jit >= 100 && jit >= ms / 4) add(null, `Compiling the query took ${msText(jit)}`, 'Postgres turns big queries into machine code first (JIT), which costs more than it saves here. SET jit = off, where the query really runs, avoids it.', { share: Math.min(1, jit / ms) });
  if (measured && planningMs >= 100 && planningMs > ms) add(null, `Planning took ${msText(planningMs)}, longer than running`, 'Many joins, partitions or indexes make planning slow. A prepared statement plans less often.', { level: 'medium' });
  if (measured && list[0].rows >= 100000) add(null, `It returns ${rowsText(list[0].rows)}`, 'Sending them to a program can take longer than the query itself, and isn\'t in the time above.', { level: 'low' });

  if (measured && ms < 50) for (const f of findings) if (f.level === 'high') f.level = 'medium'; // little to gain
  const RANK = { high: 0, medium: 1, low: 2 }; findings.sort((a, b) => RANK[a.level] - RANK[b.level] || b.share - a.share);
  const top = list.reduce((a, b) => (b.own > a.own ? b : a));
  return { steps: list, findings, ms, planningMs, cost: plan.Plan['Total Cost'], top, read: measured ? { disk: (plan.Plan['Shared Read Blocks'] || 0) * 8192, memory: (plan.Plan['Shared Hit Blocks'] || 0) * 8192 } : null };
}

// The conditions of a step, as Postgres wrote them.
export const detailOf = (n) => [['Index Cond', 'finds'], ['Recheck Cond', 'finds'], ['Hash Cond', 'on'], ['Merge Cond', 'on'], ['Join Filter', 'where'], ['Filter', 'keeps'], ['Sort Key', 'by'], ['Group Key', 'by']]
  .filter(([k]) => n[k]?.length).map(([k, word]) => `${word} ${Array.isArray(n[k]) ? n[k].join(', ') : bare(n[k])}`).join('; ');
