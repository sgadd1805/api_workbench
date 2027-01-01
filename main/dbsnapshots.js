'use strict';
// Database snapshots: the rows a set of saved queries returned at one moment, kept on this computer, and what changed
// between two of them (e.g. before and after a job, or two versions of it).
//
// Set (from renderer/app/database.js snapshotDef): { id, name, queries: [{ id, name, sql, keys: [column], ignore: [column], other?: { id, name, sql }, error? }] }
//   other: a second query whose rows are compared with the first's, by the same keys and column names, e.g. the table a
//   new version of a job writes. Every snapshot has the rows of both.
// Stored as userData/db-snapshots/<set id>/<snapshot id>.json: { version, id, setId, label, at, connection, counts, body }.
// body holds everything read from the database and is encrypted when the app encrypts its secrets (main/vault.js).
//
// A comparison must never look fine when it didn't really compare. So a cut-off result, a NULL or repeated key, or a
// missing column is an error, and no rows on either side is "nothing", not "same".
// Must not require Electron at load time (tests run it in plain Node).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { replaceFile } = require('./fsutil');

const MAX_ROWS = 50000;  // per query
const SHOWN = 200;       // rows of each kind sent to the page, per query
let store = null;        // { dir, vault }, set by register()

const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

// ---- comparing

// Column names → positions. Names match whatever their case, as unquoted SQL names do.
function positions(columns, names, what) {
  return names.map((name) => {
    const hits = columns.flatMap((c, i) => (c.toLowerCase() === name.toLowerCase() ? [i] : []));
    if (!hits.length) throw new Error(`There is no ${what} column "${name}" (the query has ${columns.join(', ') || 'none'})`);
    if (hits.length > 1) throw new Error(`The query has more than one column "${name}"`);
    return hits[0];
  });
}

function sameColumns(before, after, sides) {
  const only = (a, b) => a.columns.filter((c) => !b.columns.includes(c)), gone = only(before, after), extra = only(after, before);
  if (!gone.length && !extra.length) return;
  const [first, second] = sides ? sides.map((s) => `"${s}"`) : ['the first snapshot', 'the second'];
  throw new Error(`The columns differ, ${[gone.length && `only in ${first}: ${gone.join(', ')}`, extra.length && `only in ${second}: ${extra.join(', ')}`].filter(Boolean).join('; ')}${sides ? '. Give matching columns the same name with AS, and leave the others out' : ''}`);
}

// → Map of key → row; throws when the rows can't be told apart.
function index({ columns, rows, truncated }, keys) {
  if (truncated) throw new Error(`The query returned more than ${MAX_ROWS} rows, so the result was cut off`);
  if (!keys.length) throw new Error('Choose at least one key column');
  const twice = columns.find((c, i) => columns.indexOf(c) !== i);
  if (twice !== undefined) throw new Error(`The query has more than one column "${twice}": give each its own name`);
  const at = positions(columns, keys, 'key'), out = new Map();
  for (const row of rows) {
    const values = at.map((i) => row[i]), label = values.map((v) => v ?? 'NULL').join(', ');
    if (values.includes(null)) throw new Error(`A row has no key: ${keys.join(', ')} is ${label}`);
    const key = JSON.stringify(values);
    if (out.has(key)) throw new Error(`More than one row has the key ${keys.join(', ')} = ${label}: add a column that tells them apart`);
    out.set(key, row);
  }
  return out;
}

// The rows of one query in two snapshots, or of two paired queries. before / after: { columns, rows, truncated };
// sides: the paired queries' names
// → { status: 'same' | 'different' | 'nothing' | 'error', error?, counts, columns, added, removed, changed: [{ key, cells: [{ column, before, after }] }] }
function compareQuery({ keys, ignore = [], sides }, before, after) {
  const counts = { before: before?.rows.length ?? 0, after: after?.rows.length ?? 0, added: 0, removed: 0, changed: 0, same: 0 };
  const out = { status: 'same', counts, keys, ignored: ignore, columns: after?.columns || before?.columns || [], added: [], removed: [], changed: [] };
  try {
    if (!before || !after) throw new Error(sides ? `"${sides[before ? 1 : 0]}" isn't in the snapshot it's read from. Take a new one` : `This query isn't in the ${before ? 'second' : 'first'} snapshot`);
    sameColumns(before, after, sides);
    const skip = new Set(positions(before.columns, ignore, 'ignored'));
    for (const i of positions(before.columns, keys, 'key')) if (skip.has(i)) throw new Error(`"${before.columns[i]}" is both a key and ignored`);
    const a = index(before, keys), b = index(after, keys);
    if (!a.size && !b.size) return { ...out, status: 'nothing' };
    const other = before.columns.map((c) => after.columns.indexOf(c)); // the columns may come in another order
    const keep = (list, item) => { if (list.length < SHOWN) list.push(item); };
    for (const [key, row] of a) {
      const now = b.get(key);
      if (!now) { counts.removed++; keep(out.removed, after.columns.map((c) => row[before.columns.indexOf(c)])); continue; }
      const cells = before.columns.flatMap((column, i) => (skip.has(i) || row[i] === now[other[i]] ? [] : [{ column, before: row[i], after: now[other[i]] }]));
      if (cells.length) { counts.changed++; keep(out.changed, { key: JSON.parse(key), cells }); } else counts.same++;
    }
    for (const [key, row] of b) if (!a.has(key)) { counts.added++; keep(out.added, row); }
    if (counts.added || counts.removed || counts.changed) out.status = 'different';
  } catch (err) { return { ...out, status: 'error', error: err.message, added: [], removed: [], changed: [] }; }
  return out;
}

// Two opened snapshots, with the keys and ignored columns as the set has them now.
// pairs: compare a pair's first query in one snapshot with its second in the other; else each query with itself.
//   swap: the pair's first query is read from `after`. One snapshot can be both: then only the pairs are compared.
// → { status, warnings, queries }; status is the worst of its queries: error, different, nothing, same.
function compare(set, before, after, { pairs = false, swap = false } = {}) {
  const warnings = [];
  const where = (s) => `${s.identity.database}.${s.identity.schema}${s.identity.server ? ` on ${s.identity.server}` : ''}`;
  if (where(before) !== where(after)) warnings.push(`Different databases: ${where(before)}, then ${where(after)}`);
  if (!pairs && Date.parse(before.at) > Date.parse(after.at)) warnings.push('The first snapshot was taken after the second');
  const rowsOf = (s, id) => s.queries.find((x) => x.id === id);
  for (const { id, name } of new Map((set.queries || []).flatMap((q) => [q, q.other].filter(Boolean).map((x) => [x.id, x]))).values()) {
    const a = rowsOf(before, id), b = rowsOf(after, id);
    if (a && b && a.sql !== b.sql) warnings.push(`"${name}": its SQL changed between the two snapshots`);
    if (a && b && a.values !== b.values) warnings.push(`"${name}": its {{variables}} had other values`);
  }
  const queries = (set.queries || []).flatMap((q) => {
    const of = (name, a, b, sides) => { const r = compareQuery({ ...q, sides }, a, b); return { name, ...(sides && { sides }), ...(q.error ? { ...r, status: 'error', error: q.error, added: [], removed: [], changed: [] } : r) }; };
    const itself = (x) => of(x.name, rowsOf(before, x.id), rowsOf(after, x.id));
    if (pairs && q.other) return [of(`${q.name} → ${q.other.name}`, rowsOf(swap ? after : before, q.id), rowsOf(swap ? before : after, q.other.id), [q.name, q.other.name])];
    return before === after ? [] : [q, q.other].filter(Boolean).map(itself);
  });
  const status = !queries.length ? 'error' : ['error', 'different', 'nothing'].find((s) => queries.some((q) => q.status === s)) || 'same';
  return { status, warnings, queries };
}

// ---- two tables, or two queries, at one moment (a pipeline's Compare tables step)

const TABLE = /^(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*)(?:\s*\.\s*(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*))?$/u;
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// `x IN ({{ids}})`, with 'a, b' as the value of ids, becomes one for each. → { text, vars }
function spreadLists(text, vars) {
  const more = {};
  const out = String(text).replace(/(\bin\s*\(\s*)\{\{\s*([\w.-]+)\s*\}\}(\s*\))/gi, (all, open, name, close) => {
    if (!Object.hasOwn(vars, name)) return all; // refused by db.bindVariables, which names it
    const list = String(vars[name]).split(',').map((x) => x.trim()).filter(Boolean);
    if (!list.length) throw new Error(`{{${name}}} is empty, so there are no rows to compare`);
    return open + list.map((v, i) => { more[`${name}.item-${i + 1}`] = v; return `{{${name}.item-${i + 1}}}`; }).join(', ') + close;
  });
  return { text: out, vars: { ...vars, ...more } };
}

// left, right: { name, sql } (a saved query) or { name } (a table: schema.table, or in the connection's schema); where: for tables.
// ignore: columns left out, also ones that only one side has. rows: how many each side should have ('' = any number but none).
// → { same, message, table: { sql: what was compared, columns, rows, more } }; throws when they can't be compared.
async function compareTables({ id, connection, left, right, keys, ignore = [], where = '', rows = '', vars = {} }) {
  if (!connection) throw new Error('Choose a connection');
  if (!keys?.length) throw new Error('Choose the columns that rows are matched by');
  const lower = (list) => list.map((x) => x.toLowerCase()), skip = lower(ignore), both = lower(keys).find((k) => skip.includes(k));
  if (both) throw new Error(`"${both}" is both matched by and left out`);
  const cond = String(where || '').trim(), given = spreadLists(cond, vars);
  const sqlOf = (side) => {
    if (side.sql) return side.sql;
    if (!TABLE.test(side.name)) throw new Error(`"${side.name}" isn't the name of a table. Write table or schema.table`);
    return `SELECT * FROM ${side.name}${cond ? ` WHERE (\n${given.text}\n)` : ''}`;
  };
  const sides = [left, right], statements = sides.map(sqlOf);
  const [a, b] = await db.withDatabase(connection, async ({ query }) => {
    const out = [];
    for (const [i, side] of sides.entries()) {
      try { out.push(await query(statements[i], side.sql ? vars : given.vars, MAX_ROWS)); } catch (err) { throw err.message === 'Canceled' ? err : new Error(`${side.name}: ${err.message}`); }
    }
    return out;
  }, { id });
  for (const name of ignore) if (![a, b].some((r) => lower(r.columns).includes(name.toLowerCase()))) throw new Error(`Neither has a column "${name}" to leave out`);
  const [x, y] = [a, b].map((r) => { const at = r.columns.flatMap((c, i) => (skip.includes(c.toLowerCase()) ? [] : [i])); return { ...r, columns: at.map((i) => r.columns[i]), rows: r.rows.map((row) => at.map((i) => row[i])) }; });
  const only = (p, q, side) => { const l = p.columns.filter((c) => !q.columns.includes(c)); return l.length ? [`only in ${side.name}: ${l.join(', ')}`] : []; }, odd = [...only(x, y, left), ...only(y, x, right)];
  if (odd.length) throw new Error(`The columns differ, ${odd.join('; ')}. Leave out the ones that shouldn't count`);
  const r = compareQuery({ keys, sides: [left.name, right.name] }, x, y);
  if (r.status === 'error') throw new Error(r.error);
  const n = r.counts, want = String(rows ?? '').trim(), wrong = want === '' ? [] : [[left, n.before], [right, n.after]].filter(([, k]) => k !== Number(want));
  const said = [
    ...wrong.map(([side, k]) => `${side.name} has ${plural(k, 'row')}, not ${want}`),
    n.changed && `${plural(n.changed, 'row')} differ${n.changed === 1 ? 's' : ''}`,
    n.removed && `${n.removed} missing from ${right.name}`, n.added && `${n.added} missing from ${left.name}`,
    n.same && `${n.same} the same`, r.status === 'nothing' && want === '' && 'Neither has any rows, so nothing was compared', r.status === 'nothing' && want === '0' && 'Neither has any rows, as expected',
  ].filter(Boolean);
  const at = positions(y.columns, keys, 'key'), lines = [
    ...r.changed.flatMap((c) => c.cells.map((v) => [...c.key, v.column, v.before, v.after])),
    ...r.removed.map((row) => [...at.map((i) => row[i]), '(whole row)', 'there', 'missing']), ...r.added.map((row) => [...at.map((i) => row[i]), '(whole row)', 'missing', 'there']),
  ];
  const same = !wrong.length && (r.status === 'same' || (r.status === 'nothing' && want === '0'));
  return { same, message: same && n.same ? `${plural(n.same, 'row')}, ${n.same === 1 ? 'the same in both' : 'all the same'}` : said.join('; '), table: {
    sql: `${left.name} (${plural(n.before, 'row')}) with ${right.name} (${plural(n.after, 'row')}), matched by ${keys.join(', ')}${ignore.length ? `, without ${ignore.join(', ')}` : ''}${cond && !left.sql ? `\nwhere ${cond}` : ''}`,
    columns: lines.length ? [...keys, 'column', left.name, right.name] : null, rows: lines.slice(0, SHOWN), more: lines.length > SHOWN || [n.changed, n.removed, n.added].some((k) => k > SHOWN) } };
}

// ---- taking one

// Runs every query of the set in one transaction, so they all see the same moment. Nothing is kept unless all of
// them can be compared later: a snapshot that turns out useless after the job has run is worse than none.
async function take({ id, connection, set, vars = {}, label = '' }) {
  if (!connection) throw new Error('Choose a connection for this snapshot');
  if (!set?.queries?.length) throw new Error('Add at least one query to this snapshot');
  return db.withDatabase(connection, async ({ query, identity }) => {
    const queries = [], problems = [];
    // A query can be in the set twice, on its own and in a pair: it's read once.
    const read = async (q, { keys, ignore = [] }) => {
      let r = queries.find((x) => x.id === q.id);
      if (!r) {
        const { columns, rows, truncated } = await query(q.sql, vars, MAX_ROWS);
        index({ columns, rows, truncated }, keys);
        queries.push(r = { id: q.id, name: q.name, sql: hash(q.sql), values: hash(db.bindVariables(q.sql, vars).values), columns, rows });
      } else index(r, keys);
      positions(r.columns, ignore, 'ignored');
      return r;
    };
    for (const q of set.queries) {
      let now = q;
      try {
        if (q.error) throw new Error(q.error);
        const first = await read(q, q);
        if (q.other) { now = q.other; sameColumns(first, await read(q.other, q), [q.name, q.other.name]); }
      } catch (err) {
        if (err.message === 'Canceled') throw err;
        problems.push(`${now.name}: ${err.message}`);
      }
    }
    if (problems.length) throw new Error(`Not saved. ${problems.join('. ')}`);
    return { id: crypto.randomUUID(), setId: set.id, label: String(label).trim().slice(0, 100), at: new Date().toISOString(), connection: connection.name, identity, queries };
  }, { id });
}

// ---- files

const safe = (id) => { const s = String(id ?? ''); if (!/^[\w-]+$/.test(s)) throw new Error('Bad snapshot id'); return s; };
const setDir = (setId) => path.join(store.dir, safe(setId));
const fileOf = (setId, id) => path.join(setDir(setId), `${safe(id)}.json`);
const summary = ({ id, label, at, connection, counts }) => ({ id, label, at, connection, counts });

async function save({ identity, queries, ...meta }) {
  await store.vault.ready();
  const text = JSON.stringify({ identity, queries });
  const file = { version: 1, ...meta, counts: queries.map((q) => ({ name: q.name, rows: q.rows.length })), body: store.vault.active() ? { $secret: await store.vault.encrypt(text) } : text };
  fs.mkdirSync(setDir(meta.setId), { recursive: true, mode: 0o700 });
  replaceFile(fileOf(meta.setId, meta.id), JSON.stringify(file), { mode: 0o600 });
  return summary(file);
}

async function open(setId, id) {
  let file;
  try { file = JSON.parse(fs.readFileSync(fileOf(setId, id), 'utf8')); } catch { throw new Error('That snapshot can\'t be read: its file is missing or damaged'); }
  await store.vault.ready();
  let text = file.body;
  if (text?.$secret) { try { text = await store.vault.decrypt(text.$secret); } catch { throw new Error('That snapshot can\'t be decrypted here: it was taken on another computer or user account'); } }
  return { ...summary(file), ...JSON.parse(text) };
}

// → summaries, oldest first
function list(setId) {
  let names = [];
  try { names = fs.readdirSync(setDir(setId)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return names.filter((n) => n.endsWith('.json')).flatMap((n) => {
    try { return [summary(JSON.parse(fs.readFileSync(path.join(setDir(setId), n), 'utf8')))]; } catch { return []; }
  }).sort((a, b) => a.at.localeCompare(b.at));
}

function remove(setId, id) {
  fs.rmSync(fileOf(setId, id), { force: true });
  try { fs.rmdirSync(setDir(setId)); } catch { /* others are left */ }
}

// All but the ones to keep: a recorded run's go with it
function clearAll(keep = new Set()) {
  let sets = []; try { sets = fs.readdirSync(store.dir); } catch { /* none yet */ }
  for (const setId of sets) for (const n of fs.readdirSync(setDir(setId))) { const id = n.replace(/\.json$/, ''); if (!keep.has(id)) remove(setId, id); }
}

const guard = (fn) => async (_e, opts) => { try { return { ok: true, ...await fn(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } };

function register(ipcMain) {
  store = { dir: path.join(require('electron').app.getPath('userData'), 'db-snapshots'), vault: require('./vault') };
  ipcMain.handle('db-snapshot-take', guard(async (opts) => ({ snapshot: await save(await take(opts)) })));
  ipcMain.handle('db-compare-tables', guard((opts) => compareTables(opts)));
  ipcMain.handle('db-snapshot-list', guard(({ setId }) => ({ snapshots: list(setId) })));
  ipcMain.handle('db-snapshot-delete', guard(({ setId, id }) => { remove(setId, id); return {}; }));
  ipcMain.handle('db-snapshot-compare', guard(async ({ set, before, after, pairs }) => {
    if (!before || !after || (before === after && !pairs)) throw new Error('Choose two different snapshots');
    const a = await open(set.id, before);
    return compare(set, a, before === after ? a : await open(set.id, after), { pairs });
  }));
}

module.exports = { compareQuery, compare, compareTables, take, save, open, list, remove, clearAll, MAX_ROWS, SHOWN, setStore: (s) => { store = s; }, register };
