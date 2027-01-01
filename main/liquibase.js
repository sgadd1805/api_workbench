'use strict';
// Which changesets of a Liquibase changelog have run on a database, and which haven't: the files (main/changelog.js) compared
// with the table Liquibase keeps there. It only reads, through main/db.js's read-only transaction: it can't run or mark a change.
//
// A changeset's status:
//   pending   not in the table, and Liquibase would run it
//   again     it ran, and is set to run on every update (runAlways)
//   skipped   not in the table, and Liquibase would pass over it: its context, labels or dbms don't fit, or it's ignored
//   ran       in the table
//   missing   in the table, but not in the files
// Liquibase's checksums aren't recalculated, so a changeset edited after it ran still counts as ran.
// Must not require Electron at load time (tests run it in plain Node).
const os = require('os');
const { withDatabase } = require('./db');
const { readChangelog, normalizePath, nameUnder, foldersAbove, splitList, contextsAllow, labelsAllow, dbmsAllows } = require('./changelog');

const MAX_ROWS = 100000;
const TABLE = 'databasechangelog';
const ORDER = ['pending', 'again', 'skipped', 'ran', 'missing'];
let last = { id: null, sources: [] }; // the changesets' text of the last check, read one at a time by the page

const keyOf = (file, id, author) => JSON.stringify([file, id, author]);
// YAML's id: 2026-12-01 without quotes is a date, which Liquibase stores as Java prints it: "Tue Dec 01 00:00:00 UTC 2026", midnight
// in UTC as seen where it ran (so "Mon Nov 30 19:00:00 EST 2026" is the same id). → '2026-12-01' | null
const JAVA_DATE = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d\d) (\d\d):\d\d:00 \S+ (\d{4})$/;
function dateId(id) {
  const m = JAVA_DATE.exec(id), day = m && Date.parse(`${m[1]} ${m[2]} ${m[4]} UTC`);
  return day ? new Date(day + (+m[3] >= 12 ? 86400000 : 0)).toISOString().slice(0, 10) : null;
}

// ran: [{ id, author, file (as stored), at, type, tag }], in the order they ran
// → { changes: [{ index, status, id, author, file, line, does, at?, why?, note? }], counts, warnings }
function compare({ file, changes }, ran, { contexts = '', labels = '' } = {}) {
  ran = ran.map((r) => ({ ...r, id: dateId(r.id) ?? r.id }));
  const rows = new Map(ran.map((r) => [keyOf(normalizePath(r.file), r.id, r.author), r])); // the last one, if it's there twice
  // The folder the stored paths start from: the one under which most changesets are found.
  const folders = foldersAbove(file), found = (root) => changes.reduce((n, c) => n + (c.names.some((x) => rows.has(keyOf(nameUnder(x, root), c.id, c.author))) ? 1 : 0), 0);
  let root = folders.find((f) => /[\\/]resources$/.test(f)) || folders[0], most = found(root);
  for (const f of folders) { const n = f === root ? most : found(f); if (n > most) { most = n; root = f; } }

  const given = splitList(contexts), filter = splitList(labels), used = new Set(), seen = new Set(), warnings = [];
  const out = changes.map((c, index) => {
    const names = c.names.map((n) => nameUnder(n, root)), stored = names.find((n) => rows.has(keyOf(n, c.id, c.author)));
    const name = stored ?? names[0], key = keyOf(name, c.id, c.author), row = rows.get(key);
    if (seen.has(key)) warnings.push(`${c.id} by ${c.author} is in ${name} more than once: Liquibase refuses that`);
    seen.add(key); if (row) used.add(key);
    const why = c.ignore || c.inherited.ignore ? 'Set to be ignored'
      : !dbmsAllows(c.dbms) ? `Only for ${c.dbms}`
        : !contextsAllow(c, given) ? `Only for context: ${[...c.inherited.contexts, c.contexts].filter(Boolean).join(' and ')}`
          : !labelsAllow(c, filter) ? `Labels: ${[...c.inherited.labels, c.labels].filter(Boolean).join(', ') || 'none'}` : '';
    const status = row ? (c.runAlways && !why ? 'again' : 'ran') : why ? 'skipped' : 'pending';
    return { index, status, id: c.id, author: c.author, file: name, disk: c.disk, line: c.line, does: c.does, ...(row && { at: row.at, type: row.type, tag: row.tag, sum: row.sum }), ...(status === 'skipped' && { why }), ...(c.runOnChange && { onChange: true }) };
  });
  const missing = [...rows].filter(([key]) => !used.has(key)).map(([, r]) => ({ index: -1, status: 'missing', id: r.id, author: r.author, file: r.file, at: r.at, type: r.type, tag: r.tag }));
  // Under another path it's another changeset to Liquibase, which would run it a second time.
  const elsewhere = new Map(missing.map((m) => [keyOf('', m.id, m.author), m.file]));
  for (const c of out) if (c.status === 'pending' && elsewhere.has(keyOf('', c.id, c.author))) c.elsewhere = elsewhere.get(keyOf('', c.id, c.author));
  const newest = (a, b) => (a.status === 'ran' || a.status === 'missing' ? (b.order ?? 0) - (a.order ?? 0) : 0);
  const order = new Map(ran.map((r, i) => [keyOf(normalizePath(r.file), r.id, r.author), i]));
  const all = [...out, ...missing].map((c) => ({ ...c, order: order.get(keyOf(normalizePath(c.file), c.id, c.author)) }));
  all.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || newest(a, b));
  return { changes: all.map(({ order: _, ...c }) => c), counts: Object.fromEntries(ORDER.map((s) => [s, all.filter((c) => c.status === s).length])), warnings };
}

const quote = (s) => `"${s.replace(/"/g, '""')}"`;
const TABLES = `SELECT n.nspname, c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v') AND lower(c.relname) IN (lower({{table}}), 'databasechangeloglock')`;

// What Liquibase recorded: → { ran, lock: { by, at } | null, table: 'schema.name' | null, others: [schema that has one] }
async function readTable(query, schema, table) {
  const [name, inSchema = schema] = String(table || TABLE).trim().split('.').reverse();
  const tables = (await query(TABLES, { table: name }, 1000)).rows, same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const at = tables.find(([s, t]) => same(s, inSchema) && same(t, name));
  if (!at) return { ran: [], lock: null, table: null, others: tables.filter(([, t]) => same(t, name)).map(([s]) => s) };
  const read = async ([s, t]) => {
    const r = await query(`SELECT * FROM ${quote(s)}.${quote(t)}`, {}, MAX_ROWS);
    if (r.truncated) throw new Error(`${s}.${t} has more than ${MAX_ROWS} rows`);
    const columns = r.columns.map((c) => c.toLowerCase());
    return { columns, rows: r.rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))) };
  };
  const { columns, rows } = await read(at);
  if (['id', 'author', 'filename'].some((c) => !columns.includes(c))) throw new Error(`${at.join('.')} isn't a table of Liquibase's: it has no id, author and filename`);
  const ran = rows.map((r) => ({ id: r.id ?? '', author: r.author ?? '', file: r.filename ?? '', at: r.dateexecuted ?? '', type: r.exectype ?? '', tag: r.tag ?? '', sum: r.md5sum ?? '', n: Number(r.orderexecuted) || 0 }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.n - b.n));
  // Whether an update is under way, or stopped halfway. Not every login may read it.
  const lockTable = tables.find(([s, t]) => s === at[0] && same(t, 'databasechangeloglock'));
  const held = lockTable && (await read(lockTable).catch(() => null))?.rows.find((r) => /^(t|true|1)$/i.test(r.locked || ''));
  return { ran, lock: held ? { by: held.lockedby || '', at: held.lockgranted || '' } : null, table: at.join('.'), others: [] };
}

// → { ok, identity, table, others, lock, changes, counts, warnings, at } | { ok: false, error }
async function check({ id, connection, changelog }) {
  try {
    const file = changelog?.file?.trim().replace(/^~(?=$|[\\/])/, () => os.homedir());
    if (!file) throw new Error('Choose the changelog file');
    const read = readChangelog(file, changelog); // before connecting, so a mistake shows at once
    const { identity, ...recorded } = await withDatabase(connection, async ({ query, identity: i }) => ({ identity: i, ...await readTable(query, i.schema, changelog.table) }), { id });
    const compared = compare(read, recorded.ran, changelog);
    last = { id: changelog.id, sources: read.changes.map((c) => c.source) };
    return { ok: true, identity, table: recorded.table, others: recorded.others, lock: recorded.lock, ...compared, warnings: [...read.warnings, ...compared.warnings].slice(0, 100), at: Date.now() };
  } catch (err) { return { ok: false, error: err.message }; }
}

// The text of one changeset of the last check, or null once another changelog was checked.
const source = ({ id, index }) => (last.id === id ? last.sources[index] ?? null : null);

function register(ipcMain) {
  ipcMain.handle('liquibase-check', (_e, opts) => check(opts || {}));
  ipcMain.handle('liquibase-source', (_e, opts) => source(opts || {}));
}

module.exports = { compare, readTable, check, source, register };
