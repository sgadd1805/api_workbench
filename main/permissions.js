'use strict';
// What a role may do with each table, view and sequence of a schema, side by side for several databases (Database page → Permissions).
// It asks Postgres's own has_…_privilege functions through main/db.js's read-only transaction, so grants to PUBLIC and through other roles
// count as Postgres counts them. It never reads rows and never changes anything: a GRANT is only text to copy.
//
// Something is missing where the role lacks what it has in another database, and where it may insert into a table but not use the sequence
// that numbers its rows, also when that is so everywhere. Left out: partitions (their parent's permissions count), what belongs to an
// extension, and the sequences of identity columns, which an insert uses without a permission.
//
// Two things would make everything else look short of permissions, so they set no example for the others: a superuser, and what only
// owning a table or sequence gives beyond its everyday use (EXTRA).
// Must not require Electron at load time (tests run it in plain Node).
const { withDatabase } = require('./db');
const { patterns, RELATION } = require('./schemadiff');

const MAX = 200000, SIDES = 8;
const TABLE = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'], SEQUENCE = ['USAGE', 'SELECT', 'UPDATE'];
const KINDS = { ...RELATION, S: 'sequence' };
const PRIVILEGES = { schema: ['USAGE'], sequence: SEQUENCE, table: TABLE, 'foreign table': TABLE.slice(0, 4), view: TABLE.slice(0, 4), 'materialized view': ['SELECT'] };
const EXTRA = { table: ['TRUNCATE'], sequence: ['SELECT', 'UPDATE'] };

const ROLE = `SELECT r.rolsuper::text, quote_ident(r.rolname), has_schema_privilege(r.oid, n.oid, 'USAGE')::text, quote_ident(n.nspname), pg_get_userbyid(n.nspowner),
    (SELECT json_agg(m.rolname ORDER BY m.rolname) FROM pg_roles m WHERE NOT r.rolsuper AND pg_has_role(r.oid, m.oid, 'MEMBER') AND NOT pg_has_role(r.oid, m.oid, 'USAGE'))::text
  FROM pg_roles r, pg_namespace n WHERE r.rolname = {{role}} AND n.nspname = current_schema()`;
const WHERE = `n.nspname = current_schema() AND coalesce(to_jsonb(c)->>'relispartition', 'false') = 'false'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`;
const FROM = 'FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles r ON r.rolname = {{role}}';
const ABOUT = `c.relname, c.relkind::text, format('%I.%I', n.nspname, c.relname), pg_get_userbyid(c.relowner), pg_has_role(r.oid, c.relowner, 'USAGE')::text`;
const TABLES = `SELECT ${ABOUT}, ${TABLE.map((p) => `has_table_privilege(r.oid, c.oid, '${p}')::text`).join(', ')} ${FROM}
  WHERE ${WHERE} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY c.relname`;
// Every column, since a grant can be for some of them only
const COLUMNS = `SELECT c.relname, a.attname, quote_ident(a.attname), ${TABLE.slice(0, 3).map((p) => `has_column_privilege(r.oid, c.oid, a.attnum, '${p}')::text`).join(', ')} ${FROM}
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped WHERE ${WHERE} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY c.relname, a.attnum`;
const SEQUENCES = `SELECT ${ABOUT}, (has_sequence_privilege(r.oid, c.oid, 'USAGE') OR has_sequence_privilege(r.oid, c.oid, 'UPDATE'))::text, has_sequence_privilege(r.oid, c.oid, 'SELECT')::text, has_sequence_privilege(r.oid, c.oid, 'UPDATE')::text,
    (SELECT json_agg(json_build_array(t.relname, a.attname) ORDER BY t.relname, a.attname) FROM pg_depend d JOIN pg_attrdef k ON k.oid = d.objid JOIN pg_class t ON t.oid = k.adrelid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.adnum
       WHERE d.classid = 'pg_attrdef'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = c.oid AND t.relnamespace = c.relnamespace AND coalesce(to_jsonb(t)->>'relispartition', 'false') = 'false')::text
  ${FROM} WHERE ${WHERE} AND c.relkind = 'S'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i') ORDER BY c.relname`;

const yes = (v) => v === 'true';
// → { role, superuser, without: roles whose permissions it only has after SET ROLE, things: Map of name → thing }
//   thing: { name, kind, sql: its name in a statement, owner, owned: the role owns it, has: { privilege: true | false | [columns] }, columns: Map | null, numbers: [[table, column]] }
async function readPermissions(query, role, skip) {
  const read = async (sql) => { const r = await query(sql, { role }, MAX); if (r.truncated) throw new Error('The schema is too large to check'); return r.rows; };
  const [about] = await read(ROLE); if (!about) throw new Error(`There is no role ${role}`);
  const things = new Map(), has = (names, values) => Object.fromEntries(names.map((p, i) => [p, yes(values[i])]));
  const add = ([name, kind, sql, owner, owned], more) => { if (!skip(name)) things.set(name, { name, kind: KINDS[kind], sql, owner, owned: yes(owned), columns: null, numbers: [], ...more }); };
  for (const row of await read(TABLES)) add(row, { has: has(PRIVILEGES[KINDS[row[1]]], row.slice(5)) });
  for (const [table, name, quoted, ...may] of await read(COLUMNS)) {
    const t = things.get(table); if (!t) continue;
    (t.columns ||= new Map()).set(name, quoted);
    TABLE.slice(0, 3).forEach((p, i) => { if (p in t.has && t.has[p] !== true && yes(may[i])) t.has[p] = [...(t.has[p] || []), name]; });
  }
  for (const row of await read(SEQUENCES)) add(row, { has: has(SEQUENCE, row.slice(5)), numbers: JSON.parse(row[8] || '[]') });
  const schema = { name: '', kind: 'schema', sql: about[3], owner: about[4], owned: false, has: { USAGE: yes(about[2]) }, columns: null, numbers: [] };
  return { role, quoted: about[1], superuser: yes(about[0]), without: JSON.parse(about[5] || '[]'), schema, things };
}

// The statement that gives what is missing of one thing. lacks: [{ privilege, columns: [name] | null }]
function grantOf(thing, role, lacks) {
  const what = lacks.map((l) => (l.columns ? `${l.privilege} (${l.columns.map((c) => thing.columns.get(c)).join(', ')})` : l.privilege)).join(', ');
  return `GRANT ${what} ON ${{ schema: 'SCHEMA ', sequence: 'SEQUENCE ' }[thing.kind] || ''}${thing.sql} TO ${role};`;
}

// sides: readPermissions()'s answers
// → { items: [{ name, kind, numbers, status: 'missing' | 'absent' (not in every database) | 'same', cells: [null | { kind, owner, has, lacks: [{ privilege, columns, breaks: [[table, column]] }], grant }] }], lacking: how many per side }
function compare(sides) {
  const names = [...new Set(sides.flatMap((s) => [...s.things.keys()]))].sort((a, b) => (a < b ? -1 : 1));
  const rows = [sides.map((s) => s.schema), ...names.map((n) => sides.map((s) => s.things.get(n) || null))], lacking = sides.map(() => 0);
  const items = rows.map((things) => {
    // What the role has somewhere: true, or the columns
    const wanted = (privilege) => things.reduce((all, t, i) => {
      const has = t?.has[privilege];
      if (!has || all === true || sides[i].superuser || (t.owned && EXTRA[t.kind]?.includes(privilege))) return all;
      return has === true ? true : [...new Set([...all, ...has])];
    }, []);
    const cells = things.map((t, i) => {
      if (!t) return null;
      const lacks = [];
      for (const privilege of PRIVILEGES[t.kind]) {
        const has = t.has[privilege]; if (has === true) continue;
        const want = wanted(privilege), breaks = t.kind === 'sequence' && privilege === 'USAGE' ? t.numbers.filter(([table]) => { const may = sides[i].things.get(table)?.has.INSERT; return may === true || may?.length; }) : [];
        const columns = want === true ? null : want.filter((c) => t.columns?.has(c) && !(has || []).includes(c));
        if (want === true || breaks.length || columns.length) lacks.push({ privilege, columns: breaks.length ? null : columns, breaks });
      }
      lacking[i] += lacks.length;
      return { kind: t.kind, owner: t.owner, has: t.has, lacks, grant: lacks.length ? grantOf(t, sides[i].quoted, lacks) : '' };
    });
    const one = things.find(Boolean);
    return { name: one.name, kind: one.kind, numbers: things.find((t) => t?.numbers.length)?.numbers || [], status: cells.some((c) => c?.lacks.length) ? 'missing' : cells.includes(null) ? 'absent' : 'same', cells };
  });
  return { items, lacking };
}

// sides: [{ connection, role: '' = the connection's own login }]; ignore: names to leave out, with *
// → { ok, sides: [{ name, identity, role, superuser, without, lacking }], failed: [{ name, error }], items, at } | { ok: false, error }
async function checkPermissions({ id, sides, ignore }) {
  try {
    const list = (sides || []).filter((s) => s.connection);
    if (list.length < 2) throw new Error('Choose at least two connections');
    if (list.length > SIDES) throw new Error(`Choose at most ${SIDES} connections`);
    const place = ({ connection: c, role }) => JSON.stringify([String(c.host || '').toLowerCase(), Number(c.port) || 5432, c.database, c.schema, role?.trim() || c.user]);
    if (new Set(list.map(place)).size < list.length) throw new Error('Two of the connections check the same role in the same schema');
    const skip = patterns(ignore);
    const read = ({ connection, role }, i) => withDatabase(connection, async ({ query, identity }) => ({ name: connection.name, identity, ...await readPermissions(query, role?.trim() || identity.user, skip) }), { id: id && (i ? `${id}:${i + 1}` : id) });
    const answers = await Promise.allSettled(list.map(read)), done = answers.filter((a) => a.status === 'fulfilled').map((a) => a.value);
    const failed = answers.flatMap((a, i) => (a.status === 'rejected' ? [{ name: list[i].connection.name, error: a.reason.message }] : []));
    if (failed.some((f) => f.error === 'Canceled')) throw new Error('Canceled');
    if (done.length < 2) throw new Error(failed.map((f) => `${f.name}: ${f.error}`).join('\n'));
    const { items, lacking } = compare(done);
    return { ok: true, sides: done.map(({ name, identity, role, superuser, without }, i) => ({ name, identity, role, superuser, without, lacking: lacking[i] })), failed, items, at: Date.now() };
  } catch (err) { return { ok: false, error: err.message }; }
}

function register(ipcMain) { ipcMain.handle('permissions-check', (_e, opts) => checkPermissions(opts || {})); }

module.exports = { checkPermissions, compare, register };
