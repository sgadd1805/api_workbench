// The text of a saved query that comes from a .sql file: which schemas it names, and the same text for another schema.
// No DOM: the command-line runner uses it too.

// Quoted text, comments, quoted names, names, and single characters, in the order they appear.
const PIECES = /([eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\2\$)|(--[^\n]*|\/\*[\s\S]*?\*\/)|("(?:""|[^"])*")|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)|(\s+)|([\s\S])/g;
function pieces(sql) {
  const out = [];
  for (const m of String(sql ?? '').matchAll(PIECES)) {
    const kind = m[1] ? 'text' : m[3] ? 'comment' : m[4] || m[5] ? 'name' : m[6] ? 'space' : 'sign';
    out.push({ kind, at: m.index, raw: m[0], name: m[4] ? m[4].slice(1, -1).replace(/""/g, '"') : m[5] ? m[5].toLowerCase() : '', quoted: !!m[4] });
  }
  return out;
}
const solid = (list) => list.filter((x) => x.kind !== 'space' && x.kind !== 'comment');
const ENDS_FROM = new Set(['where', 'group', 'order', 'having', 'limit', 'offset', 'fetch', 'window', 'union', 'intersect', 'except', 'select', 'for', 'on', 'using', 'returning']);
const FROM_IN_CALL = new Set(['extract', 'substring', 'trim', 'overlay', 'position']); // extract(year FROM o.created): no table
const OWN = /^(pg_|information_schema$)/;

// The schemas that a query names before its tables ("FROM shop.orders", "JOIN shop.items", "FROM a, shop.b"), not Postgres's own. → [name]
export function schemasIn(sql) {
  const list = solid(pieces(sql)), found = new Set();
  const levels = [{ from: false, call: false }]; let table = false; // a table may come next
  list.forEach((x, i) => {
    const level = levels.at(-1), word = x.kind === 'name' && !x.quoted ? x.name : '';
    if (x.raw === '(') { levels.push({ from: table, call: FROM_IN_CALL.has(list[i - 1]?.name) }); return; }
    if (x.raw === ')') { if (levels.length > 1) levels.pop(); table = false; return; }
    if (x.raw === ';') { levels.length = 1; levels[0].from = table = false; return; }
    if (x.raw === ',') { table = level.from; return; }
    if (word === 'from' && !level.call && list[i - 1]?.name !== 'distinct') { level.from = table = true; return; }
    if (word === 'join' || word === 'table') { table = true; return; }
    if (word === 'lateral' || word === 'only') return;
    if (ENDS_FROM.has(word)) { level.from = table = false; return; }
    if (table && x.kind === 'name' && list[i + 1]?.raw === '.' && list[i + 2]?.kind === 'name' && !OWN.test(x.name)) found.add(x.name);
    table = false;
  });
  return [...found];
}

// The same query, reading the tables of `from` in `to`: only names change, not quoted text and comments.
export function swapSchema(sql, from, to) {
  const all = pieces(sql), list = solid(all), named = `${/^[a-z_][a-z0-9_$]*$/.test(to) ? to : `"${String(to).replace(/"/g, '""')}"`}`;
  list.forEach((x, i) => { if (x.kind === 'name' && x.name === from && list[i + 1]?.raw === '.' && list[i - 1]?.raw !== '.' && (list[i + 2]?.kind === 'name' || list[i + 2]?.raw === '*')) x.raw = named; });
  return all.map((x) => x.raw).join('');
}
// Whether quoted text has the schema's name ('shop.orders'::regclass), which swapSchema leaves as it is.
export const inQuotes = (sql, schema) => pieces(sql).some((x) => x.kind === 'text' && x.raw.toLowerCase().includes(`${schema.toLowerCase()}.`));
