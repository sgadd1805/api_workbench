'use strict';
// How the structure of two schemas differs (Database page → Schema comparisons), and which Liquibase change explains it. It reads
// Postgres's catalogs through main/db.js's read-only transaction, never rows, and never changes anything.
//
// Compared: tables, views, columns, indexes, constraints and enum types. Left out: partitions (their parent is compared), what belongs to an
// extension, Liquibase's own tables, and the columns of views, which follow from the tables they read. The schemas may have different names: Postgres writes what is in the connection's own schema without it.
//
// A difference is explained by a changeset that names it and that took effect in only one of the two databases ('sure'), or that ran in
// both with different texts, by Liquibase's checksums ('edited'). One that only might have made it is a hint ('maybe').
// Must not require Electron at load time (tests run it in plain Node).
const os = require('os');
const { withDatabase, partsOf } = require('./db');
const { readChangelog } = require('./changelog');
const liquibase = require('./liquibase');

const MAX = 200000, SHOWN_CHANGES = 5;
let last = { id: null, sources: [] }; // the changesets' text of the last comparison, read one at a time by the page

// ---- reading a schema

const IN = `n.nspname = current_schema() AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND coalesce(to_jsonb(c)->>'relispartition', 'false') = 'false'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`;
const FROM = 'pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace';
const TABLES = `SELECT c.relname, c.relkind::text, c.relpersistence::text, CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END FROM ${FROM} WHERE ${IN} ORDER BY c.relname`;
const COLUMNS = `SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull::text, pg_get_expr(k.adbin, k.adrelid, true), to_jsonb(a)->>'attidentity', to_jsonb(a)->>'attgenerated',
    (SELECT l.collname FROM pg_collation l JOIN pg_type t ON t.oid = a.atttypid WHERE l.oid = a.attcollation AND a.attcollation <> t.typcollation)
  FROM ${FROM} JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped LEFT JOIN pg_attrdef k ON k.adrelid = c.oid AND k.adnum = a.attnum WHERE ${IN} AND c.relkind NOT IN ('v', 'm') ORDER BY c.relname, a.attnum`;
const INDEXES = `SELECT c.relname, x.relname, i.indisunique::text, pg_get_indexdef(i.indexrelid, 0, true), i.indisvalid::text
  FROM ${FROM} JOIN pg_index i ON i.indrelid = c.oid JOIN pg_class x ON x.oid = i.indexrelid
  WHERE ${IN} AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid AND k.conrelid = c.oid AND k.contype IN ('p', 'u', 'x')) ORDER BY c.relname, x.relname`;
const CONSTRAINTS = `SELECT c.relname, k.conname, k.contype::text, pg_get_constraintdef(k.oid, true) FROM ${FROM} JOIN pg_constraint k ON k.conrelid = c.oid
  WHERE ${IN} AND k.contype IN ('p', 'u', 'f', 'c', 'x') ORDER BY c.relname, k.conname`;
const ENUMS = `SELECT t.typname, e.enumlabel FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid WHERE n.nspname = current_schema()
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e') ORDER BY t.typname, e.enumsortorder`;

const RELATION = { r: 'table', p: 'table', v: 'view', m: 'materialized view', f: 'foreign table' };
const CONSTRAINT = { p: 'primary key', u: 'unique', f: 'foreign key', c: 'check', x: 'exclusion' };
const typeName = (t) => t.replace(/^character varying/, 'varchar').replace(/^character(?=\(|$)/, 'char');
function columnText([, , type, required, value, identity, generated, collation]) {
  return [typeName(type), collation && `collation ${collation}`, required === 'true' && 'required', identity && `identity (${identity === 'a' ? 'always' : 'by default'})`,
    value && (generated ? `generated as ${value}` : `default ${value}`)].filter(Boolean).join(', ');
}
// "tmp_*, *_backup" → (name) → is it one of them
function patterns(list) {
  const all = String(list || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => new RegExp(`^${x.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^]*')}$`, 'i'));
  return (name) => all.some((re) => re.test(name));
}

// → Map of name → { name, kind, text: what it is itself, parts: [{ kind, name, text }] }
async function readStructure(query, skip) {
  const read = async (sql) => { const r = await query(sql, {}, MAX); if (r.truncated) throw new Error('The schema is too large to compare'); return r.rows; };
  const out = new Map();
  for (const [name, kind, persistence, definition] of await read(TABLES)) {
    if (skip(name)) continue;
    out.set(name, { name, kind: RELATION[kind], text: ['v', 'm'].includes(kind) ? definition.trim() : [persistence === 'u' && 'unlogged', definition && `partitioned by ${definition}`].filter(Boolean).join(', '), parts: [] });
  }
  for (const row of await read(COLUMNS)) out.get(row[0])?.parts.push({ kind: 'column', name: row[1], text: columnText(row) });
  for (const [table, name, unique, definition, valid] of await read(INDEXES)) out.get(table)?.parts.push({ kind: 'index', name, text: `${unique === 'true' ? 'unique ' : ''}${definition.slice(definition.indexOf(' USING ') + 7)}${valid === 'true' ? '' : ' (not valid: its creation failed or is under way)'}` });
  for (const [table, name, type, definition] of await read(CONSTRAINTS)) out.get(table)?.parts.push({ kind: CONSTRAINT[type], name, text: definition.replace(/^(PRIMARY KEY|UNIQUE|FOREIGN KEY|CHECK|EXCLUDE) /, '') });
  const enums = new Map();
  for (const [name, label] of await read(ENUMS)) if (!skip(name)) enums.set(name, [...(enums.get(name) || []), label]);
  for (const [name, labels] of enums) out.set(`${name} `, { name, kind: 'enum type', text: labels.join(', '), parts: [] }); // a table can have the same name
  return out;
}

// ---- what differs

const partKey = (x) => JSON.stringify([x.kind, x.name]);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function wholeText(x) {
  if (x.kind === 'enum type' || x.kind.endsWith('view')) return x.text;
  const columns = x.parts.filter((p) => p.kind === 'column').length, indexes = x.parts.filter((p) => p.kind === 'index').length;
  return [count(columns, 'column'), indexes && count(indexes, 'index', 'indexes'), x.text].filter(Boolean).join(', ');
}
// → { differences: [{ table, tableKind, kind, name, first, second: text | null, renamed?: { first, second } }], same: how many are alike, total }
//   kind: 'whole' is the table, view or type itself
function diff(a, b) {
  const differences = []; let same = 0;
  const all = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => (x < y ? -1 : 1));
  for (const key of all) {
    const x = a.get(key), y = b.get(key), one = x || y, before = differences.length, of = { table: one.name, tableKind: one.kind };
    if (!x || !y) { differences.push({ ...of, kind: 'whole', name: one.name, first: x ? wholeText(x) : null, second: y ? wholeText(y) : null }); continue; }
    if (x.kind !== y.kind) { differences.push({ ...of, kind: 'whole', name: one.name, first: `${x.kind}`, second: `${y.kind}` }); continue; }
    if (x.text !== y.text) differences.push({ ...of, kind: 'whole', name: one.name, first: x.text || 'a plain table', second: y.text || 'a plain table' });
    const mine = new Map(x.parts.map((p) => [partKey(p), p])), theirs = new Map(y.parts.map((p) => [partKey(p), p]));
    const only = [], other = [];
    for (const [k, p] of mine) {
      const q = theirs.get(k);
      if (!q) only.push(p); else if (q.text !== p.text) differences.push({ ...of, kind: p.kind, name: p.name, first: p.text, second: q.text });
    }
    for (const [k, q] of theirs) if (!mine.has(k)) other.push(q);
    // An index or constraint that is there under another name does the same thing.
    for (const p of only) {
      const at = p.kind === 'column' ? -1 : other.findIndex((q) => q.kind === p.kind && q.text === p.text);
      if (at < 0) { differences.push({ ...of, kind: p.kind, name: p.name, first: p.text, second: null }); continue; }
      const [q] = other.splice(at, 1);
      differences.push({ ...of, kind: p.kind, name: p.name, first: p.text, second: q.text, renamed: { first: p.name, second: q.name } });
    }
    for (const q of other) differences.push({ ...of, kind: q.kind, name: q.name, first: null, second: q.text });
    if (differences.length === before) same++;
  }
  return { differences, same, total: all.length };
}

// ---- what a changeset does to the structure

const WORD = /"((?:""|[^"])+)"|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/g;
const wordsOf = (text) => [...text.matchAll(WORD)].map((m) => (m[1] ? m[1].replace(/""/g, '"') : m[0]).toLowerCase());
const HEAD = /^\s*(create|drop|alter)\s+(?:or\s+replace\s+)?(?:(?:global|local|temp|temporary|unlogged|unique|materialized|foreign|recursive)\s+)*(\w+)\s+(?:concurrently\s+)?(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?((?:"(?:""|[^"])+"|[\w$\u0080-\uffff]+)(?:\s*\.\s*(?:"(?:""|[^"])+"|[\w$\u0080-\uffff]+))*)/i;
// The statements of an SQL text that can change the structure, without comments and quoted text → [{ verb, object, subject, names }]
function statementsOf(sql) {
  const out = []; let text = '', bodies = '', from = 0;
  const end = () => {
    const m = HEAD.exec(text);
    if (m) out.push({ verb: m[1].toLowerCase(), object: m[2].toLowerCase(), subject: wordsOf(m[3]).at(-1), names: new Set(wordsOf(text)) });
    else if (/^\s*do\b/i.test(text)) out.push({ verb: 'do', object: '', subject: '', names: new Set(wordsOf(bodies)) }); // code: what it did isn't known
    text = bodies = '';
  };
  for (const m of partsOf(sql)) {
    text += sql.slice(from, m.index); from = m.index + m.text.length;
    if (m.end) end(); else if (m.quoted) { if (m.quoted[0] === '"') text += m.text; else { text += ' '; if (m.quoted[0] === '$') bodies += m.text; } } else if (m.comment) text += ' ';
  }
  text += sql.slice(from); end();
  return out;
}
const DATA = /^(insert|update|delete|loadData|loadUpdateData|output|empty|stop|executeCommand|tagDatabase|customChange|mergeColumns)$/;
function structured({ change, names }) {
  const [, verb, rest] = /^(create|drop|add|rename|modify|set|alter)?(.*)$/i.exec(change), object = /index/i.test(rest) ? 'index' : /view/i.test(rest) ? 'view' : /constraint|primarykey/i.test(rest) ? 'constraint' : /sequence/i.test(rest) ? 'sequence' : /^table$/i.test(rest) ? 'table' : 'column';
  const all = names.flatMap((n) => [n, n.split('.').at(-1)]).map((n) => n.replace(/^"|"$/g, '').toLowerCase());
  return { verb: (verb || 'alter').toLowerCase(), object, subject: '', names: new Set(all), change };
}
const effectsOf = (parts) => parts.flatMap((p) => ('sql' in p ? statementsOf(p.sql) : DATA.test(p.change) ? [] : [structured(p)]));

// Whether a statement adds or takes away: 1, -1, or 0 when it isn't clear
function direction(s, kind) {
  if (s.verb === 'create' || s.verb === 'add') return 1;
  if (s.verb === 'drop') return -1;
  if (s.verb !== 'alter' || s.change || kind === 'whole') return 0;
  return (s.names.has('add') ? 1 : 0) - (s.names.has('drop') ? 1 : 0);
}
const KEYS = ['constraint', 'unique', 'foreign', 'check', 'primary', 'references'], OF_COLUMN = ['column', 'type', 'default', 'null'];
const KEY_CHANGE = { 'primary key': /PrimaryKey/i, unique: /Unique/i, 'foreign key': /ForeignKey/i, check: /Check/i, exclusion: /^$/ };
// How well a statement fits a difference: 2 it changes just that, 1 it might, 0 it doesn't. d: diff()'s, with lower-case names
function fits(s, d) {
  const has = (n) => s.names.has(n), table = has(d.table), wholeTable = s.object === 'table' && ['create', 'drop', 'rename'].includes(s.verb);
  if (s.verb === 'do') return table ? 1 : 0;
  if (d.kind === 'whole') {
    if (!table) return 0;
    if (s.change ? s.verb === 'rename' && ['table', 'view'].includes(s.object) : has('rename') && !has('column')) return 2;
    if (!(s.change ? ['table', 'view'].includes(s.object) : ['table', 'view', 'type'].includes(s.object) && s.subject === d.table)) return 0;
    if (s.verb === 'create' || s.verb === 'drop' || d.tableKind === 'enum type') return 2;
    return d.oneSided ? 0 : 1;
  }
  if (d.kind === 'column') {
    if (!table || ['index', 'view', 'sequence'].includes(s.object)) return 0;
    if (!has(d.name)) return wholeTable ? 1 : 0;
    const aboutKeys = s.change ? s.object === 'constraint' && !/NotNull|PrimaryKey/i.test(s.change) : s.verb === 'alter' && KEYS.some(has) && !has('primary') && !OF_COLUMN.some(has);
    return aboutKeys ? 0 : 2;
  }
  // An index or a constraint: by its name, or without one by its table and columns.
  if (d.names.some(has)) return 2;
  if (!table || !d.columns.length) return 0;
  const some = d.columns.some(has), every = d.columns.every(has);
  if (s.verb === 'drop' && (s.object === 'column' || s.object === 'table')) return s.object === 'table' ? 1 : some ? 2 : 0; // it goes with its column
  if (!s.change && s.verb === 'alter' && has('drop') && has('column')) return some ? 2 : 0;
  if (d.kind === 'index') return s.object === 'index' && every ? 1 : 0;
  if (s.change) return s.object === 'constraint' ? (KEY_CHANGE[d.kind].test(s.change) && every ? 2 : 0) : s.object === 'column' || wholeTable ? (some ? 1 : 0) : 0;
  if (s.object !== 'table' || !KEYS.some(has)) return 0;
  return every && has(d.kind.split(' ')[0]) && !has('constraint') ? 2 : some ? 1 : 0;
}
const lower = (d) => {
  const text = d.first ?? d.second ?? '', part = d.kind !== 'whole' && d.kind !== 'column';
  return { ...d, table: d.table.toLowerCase(), name: d.name.toLowerCase(), oneSided: d.first === null || d.second === null, names: [d.name, d.renamed?.second].filter(Boolean).map((n) => n.toLowerCase()), columns: part ? wordsOf(/\(([^)]*)/.exec(text)?.[1] || '') : [] };
};

// changes: a readChangelog's with parts; first, second: liquibase.compare()'s answers for them
// → { uneven: [{ index, id, author, file, disk, line, first, second: { status, at, why }, edited, effects }], both: [the others that ran in both], unknown: [ids of changes that aren't in the files and ran in only one] }
function unevenChanges(changes, first, second) {
  const of = (r) => new Map(r.changes.filter((c) => c.index >= 0).map((c) => [c.index, c])), a = of(first), b = of(second), uneven = [], both = [];
  const side = (c) => ({ status: c.status === 'ran' || c.status === 'again' ? (c.type === 'MARK_RAN' ? 'marked' : 'ran') : c.status, at: c.at || '', why: c.why || '' });
  const sumsDiffer = (x, y) => { const [v, n] = String(x || '').split(':'), [w, m] = String(y || '').split(':'); return !!n && !!m && v === w && n !== m; }; // another version of Liquibase counts another way
  changes.forEach((c, index) => {
    const x = a.get(index), y = b.get(index); if (!x || !y) return;
    const p = side(x), q = side(y), edited = p.status === 'ran' && q.status === 'ran';
    if (!(p.status === 'ran') && !(q.status === 'ran')) return;
    const one = { index, id: c.id, author: c.author, file: x.file, disk: c.disk, line: c.line, first: p, second: q, edited, effects: effectsOf(c.parts) };
    if (edited && !sumsDiffer(x.sum, y.sum)) both.push(one); else uneven.push(one);
  });
  const missing = (r) => new Map(r.changes.filter((c) => c.status === 'missing').map((c) => [JSON.stringify([c.file, c.id, c.author]), c])), m = missing(first), n = missing(second);
  const only = (x, y) => [...x].filter(([k]) => !y.has(k)).map(([, c]) => c.id);
  return { uneven, both, unknown: { first: only(m, n), second: only(n, m) } };
}

// → { how: 'name' | 'sure' | 'edited' | 'maybe' | 'none', changes: [index], more, touched: how many changes that ran in both name it }
function explain(d, { uneven, both }) {
  const sure = [], maybe = [], low = lower(d);
  for (const c of uneven) {
    let best = 0;
    for (const s of c.effects) {
      let fit = fits(s, low);
      if (fit === 2 && !c.edited && !d.renamed) {
        // Something that is in one database only was added there, or taken away in the other. Anything else explains nothing by itself.
        const has = d.first !== null && d.second !== null ? 0 : (d.first !== null) === (c.first.status === 'ran') ? 1 : -1, way = direction(s, d.kind);
        if (has && way && has !== way) fit = 1;
      }
      best = Math.max(best, fit);
    }
    if (best === 2) sure.push(c); else if (best) maybe.push(c);
  }
  const touched = both.filter((c) => c.effects.some((s) => fits(s, low) === 2)).length;
  const certain = sure.filter((c) => !c.edited), list = certain.length ? certain : sure.length ? sure : maybe;
  const how = d.renamed ? 'name' : certain.length ? 'sure' : sure.length ? 'edited' : maybe.length ? 'maybe' : 'none';
  return { how, changes: list.slice(0, SHOWN_CHANGES).map((c) => c.index), more: Math.max(0, list.length - SHOWN_CHANGES), touched };
}

// ---- both databases at once

// first, second: connections; changelog: what liquibase.check takes, or null; ignore: names of tables to leave out, with *
// → { ok, first, second: { name, identity, table: Liquibase's, lock }, differences: [{ …, why }], same, total, changes: { index: {…} }, unknown, explained: a changelog was read, warnings, at } | { ok: false, error }
async function compareSchemas({ id, first, second, changelog, ignore }) {
  try {
    if (!first || !second) throw new Error('Choose two connections');
    const place = (c) => [String(c.host || '').toLowerCase(), Number(c.port) || 5432, c.database, c.schema].join('\n');
    if (place(first) === place(second)) throw new Error('Both connections read the same schema of the same database');
    const file = changelog?.file?.trim().replace(/^~(?=$|[\\/])/, () => os.homedir());
    if (changelog && !file) throw new Error('The chosen changelog has no file yet');
    const read = file ? readChangelog(file, { ...changelog, parts: true }) : null; // before connecting, so a mistake shows at once
    const table = changelog?.table?.split('.').at(-1).trim().toLowerCase() || 'databasechangelog', left = patterns(ignore);
    const skip = (name) => [table, 'databasechangelog', 'databasechangeloglock'].includes(name.toLowerCase()) || left(name);
    const side = (connection, runId) => withDatabase(connection, async ({ query, identity }) => ({ identity, structure: await readStructure(query, skip), recorded: read && await liquibase.readTable(query, identity.schema, changelog.table) }), { id: runId });
    const [a, b] = await Promise.allSettled([side(first, id), side(second, id && `${id}:2`)]);
    const failed = [[first, a], [second, b]].filter(([, r]) => r.status === 'rejected').map(([c, r]) => ({ name: c.name, error: r.reason.message }));
    if (failed.some((f) => f.error === 'Canceled')) throw new Error('Canceled');
    if (failed.length) throw new Error(failed.map((f) => `${f.name}: ${f.error}`).join('\n'));
    const x = a.value, y = b.value, compared = diff(x.structure, y.structure), warnings = [];
    const major = (i) => parseInt(i.version, 10);
    if (major(x.identity) !== major(y.identity)) warnings.push(`${first.name} runs Postgres ${major(x.identity)} and ${second.name} ${major(y.identity)}, which can write the same view or condition differently`);
    let changes = {}, unknown = null, found = null;
    if (read) {
      const [p, q] = [x, y].map((s) => liquibase.compare(read, s.recorded.ran, changelog));
      found = unevenChanges(read.changes, p, q); unknown = found.unknown;
      warnings.push(...new Set([...read.warnings, ...p.warnings, ...q.warnings]));
      last = { id: changelog.id, sources: read.changes.map((c) => c.source) };
    }
    const differences = compared.differences.map((d) => ({ ...d, why: found ? explain(d, found) : { how: d.renamed ? 'name' : 'none', changes: [], more: 0, touched: 0 } }));
    for (const c of found?.uneven || []) if (differences.some((d) => d.why.changes.includes(c.index))) { const { effects: _, ...rest } = c; changes = { ...changes, [c.index]: rest }; }
    const about = (c, s) => ({ name: c.name, identity: s.identity, table: s.recorded?.table ?? null, others: s.recorded?.others ?? [], lock: s.recorded?.lock ?? null });
    return { ok: true, first: about(first, x), second: about(second, y), ...compared, differences, changes, unknown, explained: !!read, changelogId: changelog?.id ?? null, warnings: warnings.slice(0, 100), at: Date.now() };
  } catch (err) { return { ok: false, error: err.message }; }
}

// The text of one changeset of the last comparison, or null once another changelog was read.
const source = ({ id, index }) => (last.id === id ? last.sources[index] ?? null : null);

function register(ipcMain) {
  ipcMain.handle('schema-compare', (_e, opts) => compareSchemas(opts || {}));
  ipcMain.handle('schema-change-source', (_e, opts) => source(opts || {}));
}

module.exports = { patterns, RELATION, compareSchemas, diff, explain, unevenChanges, statementsOf, effectsOf, source, register };
