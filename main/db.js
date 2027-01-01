'use strict';
// Read-only queries against a Postgres database (the Database page, preflight checks, `api-workbench preflight`).
//
// Nothing here can change data, whatever SQL it is given. A session default (default_transaction_read_only) is not
// enough: "BEGIN READ WRITE; UPDATE …; COMMIT" gets past it. So every run
//   1. takes one statement per query, starting with SELECT, WITH, VALUES or TABLE;
//   2. opens its own connection and closes it at the end;
//   3. starts BEGIN … READ ONLY and runs a query of its own first: Postgres then refuses SET TRANSACTION READ WRITE;
//   4. sends each query with the extended protocol (pg-cursor), which refuses "COMMIT; UPDATE …" in one text;
//   5. refuses a query that calls a function able to act outside the transaction (checkFunctions: dblink_exec,
//      pg_terminate_backend, lo_export …), which Postgres itself allows in a read-only one, or one that can't be checked
//      for that, because it puts its SQL together as it runs (EXECUTE) or is in another language;
//   6. makes read-only the session's default too, so that even a transaction that got committed is followed by read-only ones;
//   7. ends with ROLLBACK.
// 3 is what Postgres enforces, whatever the SQL. 5 goes by the names in the query, its plan and the functions it calls. It
// doesn't see a function behind an operator, a cast or an aggregate that someone added to the database: a login with
// read-only rights is still the strongest guard.
// identity.canWrite tells the page when the login has more.
//
// Connection: { id, name, host, port, database, schema, user, password, passwordCommand, tls: 'verify' | 'no-verify' | 'off', caFile, cwd }
// Must not require Electron at load time: the command-line runner uses it.
const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('pg');
const Cursor = require('pg-cursor');
const { tlsOptions } = require('./network');

const LIMITS = { connectMs: 15000, statementMs: 30000, lockMs: 5000, rows: 5000, passwordMs: 30000, mostMs: 15 * 60000, fileBytes: 2 * 1024 * 1024 };
const running = new Map(); // run id → { client, canceled }

// Values stay the text Postgres sends: pg's parsers turn timestamps into this computer's time zone and drop microseconds.
const asText = { getTypeParser: () => (v) => v };

// ---- the statement

const LEADING = /^(?:\s|\(|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;
// → the statement without its closing semicolon; throws when it isn't a query.
function checkStatement(sql) {
  const text = String(sql ?? '').replace(/[\s;]+$/, '');
  const word = /^[A-Za-z]+/.exec(text.slice(LEADING.exec(text)[0].length))?.[0]?.toUpperCase();
  if (!word) throw new Error('The query is empty');
  if (!['SELECT', 'WITH', 'VALUES', 'TABLE'].includes(word)) throw new Error(`Only queries can run here (SELECT, WITH, VALUES or TABLE), not ${word}`);
  return text;
}

// Quoted text, comments and {{variables}}, in the order they appear.
const TOKENS = /([eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\2\$)|(--[^\n]*|\/\*[\s\S]*?\*\/)|\{\{\s*([\w.-]+)\s*\}\}/g;
// {{name}} → $1, with its value sent beside the SQL, never inside it. → { text, values }
function bindVariables(sql, vars = {}) {
  const names = [];
  const text = String(sql).replace(TOKENS, (m, quoted, _tag, comment, name) => {
    if (quoted) {
      const inside = /\{\{\s*([\w.-]+)\s*\}\}/.exec(quoted);
      if (inside) throw new Error(`{{${inside[1]}}} is inside quotes, where it wouldn't be replaced: remove the quotes around it`);
      return m;
    }
    if (comment) return m;
    if (!Object.hasOwn(vars, name)) throw new Error(`Variable {{${name}}} has no value in this environment`);
    if (!names.includes(name)) names.push(name);
    return `$${names.indexOf(name) + 1}`;
  });
  return { text, values: names.map((n) => String(vars[n])) };
}

// A .sql file's text as its queries. Commands of psql that only change how it prints are left out; others are refused.
// → [{ title: what a numbered comment before it calls it ("-- #2: Each order"), or '', sql }]
const PARTS = /([eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$(?:[A-Za-z_]\w*)?\$)|(--[^\n]*|\/\*)|(;)|\\(?<=^[ \t]*\\)(\S+)[^\n]*/gm;
// Its parts → { index, text, quoted, comment, end, command }. Where a $tag$ or a comment ends is looked up, not searched for from each
// beginning: in a large file with many that never end, that would take minutes.
function* partsOf(all) {
  const last = new Map(), commentEnd = all.lastIndexOf('*/'), re = new RegExp(PARTS);
  for (const m of all.matchAll(/\$(?=((?:[A-Za-z_]\w*)?\$))/g)) last.set(`$${m[1]}`, m.index);
  for (let m; (m = re.exec(all));) {
    const [, quoted, comment, end, command] = m, close = quoted?.[0] === '$' ? quoted : comment === '/*' ? '*/' : '';
    if (close) {
      const next = m.index + m[0].length;
      if ((close === '*/' ? commentEnd : last.get(close)) < next) { re.lastIndex = m.index + 1; continue; }
      re.lastIndex = all.indexOf(close, next) + close.length;
    }
    yield { index: m.index, text: all.slice(m.index, re.lastIndex), quoted, comment, end, command };
  }
}
const PRINTING = /^(echo|qecho|pset|timing|x|t|a|title|encoding)$/;
const titleOf = (comment) => /^[-/*\s]*(?:#\s*\d+|(?:query|step|part)\s+\d+|\d+(?=[.):]))\s*[-:.)]*\s*(\S.*)$/i.exec(comment)?.[1].split(/\s--\s|\.\s|\*\//)[0].trim().slice(0, 48) || '';
function splitQueries(sql) {
  const out = []; let text = '', title = '', bare = '', from = 0; const all = String(sql ?? '');
  const add = (to) => { const piece = all.slice(from, to); text += piece; bare += piece; from = to; };
  const end = () => { if (bare.trim()) out.push({ title, sql: text.trim() }); text = title = bare = ''; };
  for (const m of partsOf(all)) {
    add(m.index); from = m.index + m.text.length;
    if (m.end) { end(); continue; }
    if (m.command) { if (!PRINTING.test(m.command)) throw new Error(`\\${m.command} is a command of psql, which can't run here`); continue; }
    text += m.text;
    if (!m.comment) bare += m.text; else if (!bare.trim()) for (const line of m.text.split('\n')) title ||= titleOf(line);
  }
  add(all.length); end();
  return out;
}

// The text of a .sql file. file: full, from ~, or relative to cwd
function readSqlFile({ file, cwd }) {
  try {
    const at = String(file || '').trim().replace(/^~(?=$|[\\/])/, () => os.homedir());
    if (path.extname(at).toLowerCase() !== '.sql') return { ok: false, error: 'Choose a .sql file' };
    if (!path.isAbsolute(at) && !cwd) return { ok: false, error: 'Give the whole path of the file: there is no code folder that it could be in' };
    const full = path.resolve(cwd || '/', at);
    if (fs.statSync(full).size > LIMITS.fileBytes) return { ok: false, error: 'The file is larger than 2 MB' };
    const bytes = fs.readFileSync(full);
    return { ok: true, file: full, sql: (bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8')).replace(/^\uFEFF/, '') };
  } catch (err) { return { ok: false, error: err.code === 'ENOENT' ? `There is no file ${file}` : err.message }; }
}

// ---- connecting

const isLocal = (host) => /^(localhost|127\.0\.0\.1|::1)$/i.test(String(host || '').trim()) || String(host || '').startsWith('/');

// The password: saved, or printed by a command (e.g. aws rds generate-db-auth-token …).
function passwordFor(c) {
  if (!c.passwordCommand?.trim()) return Promise.resolve(c.password || undefined);
  return new Promise((resolve, reject) => {
    exec(c.passwordCommand, { cwd: c.cwd || undefined, timeout: LIMITS.passwordMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const out = String(stdout).trim();
      // err.message repeats the command and the output could hold the password, so neither is shown.
      if (err) return reject(new Error(`The password command ${err.killed ? 'took longer than 30 seconds' : `failed (exit ${err.code ?? '?'})`}${stderr ? `: ${String(stderr).trim().split('\n').at(-1).slice(0, 300)}` : ''}`));
      if (!out) return reject(new Error('The password command printed nothing'));
      resolve(out);
    });
  });
}

const quoteIdent = (s) => `"${String(s).replace(/"/g, '""')}"`;
const plain = (err) => {
  if (err?.code === 'ENOTFOUND') return `Host not found: ${err.hostname}`;
  if (err?.code === 'ECONNREFUSED') return 'Connection refused: nothing answers on that host and port';
  if (/client password must be/.test(err?.message)) return 'The database asks for a password, and this connection has none';
  const parts = [err?.message || err?.errors?.[0]?.message || String(err?.code || err)];
  if (err?.detail) parts.push(err.detail);
  if (err?.hint) parts.push(`Hint: ${err.hint}`);
  return parts.join('. ');
};

function read(client, text, values, max) {
  return new Promise((resolve, reject) => {
    const cursor = client.query(new Cursor(text, values, { rowMode: 'array', types: asText }));
    // One row more than asked for tells a cut-off result from a complete one.
    cursor.read(Math.min(max + 1, 2 ** 31 - 1), (err, rows, result) => {
      if (err) return reject(err);
      const columns = (result?.fields || []).map((f) => f.name);
      const done = () => resolve({ columns, rows: rows.slice(0, max), truncated: rows.length > max });
      if (cursor.state === 'done') return done();
      cursor.close((e) => (e ? reject(e) : done()));
    });
  });
}

const IDENTITY = `SELECT current_database(), current_schema(), current_user, inet_server_addr()::text, inet_server_port()::text,
  current_setting('server_version'), current_setting('transaction_read_only'), now()::text,
  (SELECT coalesce(bool_or(has_table_privilege(c.oid, 'INSERT') OR has_table_privilege(c.oid, 'UPDATE') OR has_table_privilege(c.oid, 'DELETE')), false)::text
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r', 'p'))`;

// Functions written in C, or in a language without restrictions, can act outside the transaction; the volatile ones may
// do so, except these, which only read or act on this session. nextval and setval are left for Postgres to refuse.
const HARMLESS = new RegExp(`^(${['random', 'random_normal', 'array_sample', 'array_shuffle', 'setseed', 'gen_random_uuid', 'clock_timestamp', 'timeofday', 'current_query', 'currval', 'lastval', 'nextval', 'setval',
  'set_config', 'lo_get', 'txid_status', 'bernoulli', 'system', 'pg_sleep', 'pg_stat_file', 'pg_stat_have_stats', 'pg_(ls|control|get|stat_get|current|last|is|partition|xact|show|read)_\\w+', 'pg_\\w+_size', 'pg_lock_status',
  'pg_(safe_snapshot_)?blocking_pids', 'pg_prepared_xact', 'pg_hba_file_rules', 'pg_ident_file_mappings', 'pg_sequence_last_value', 'pg_notification_queue_usage', 'pg_jit_available', 'pg_(database_)?collation_actual_version'].join('|')})$`);
const HARMLESS_ADDED = /^(gen_random_bytes|gen_random_uuid|gen_salt|uuid_generate_\w+|pg_stat_statements(_info)?)$/; // from extensions
const FUNCTIONS = `SELECT p.proname, (l.lanname IN ('c', 'internal') OR NOT l.lanpltrusted) AND p.provolatile = 'v',
    CASE WHEN l.lanname IN ('sql', 'plpgsql') AND coalesce(to_jsonb(p)->>'prokind', 'f') IN ('f', 'w') THEN pg_get_functiondef(p.oid) END,
    p.pronamespace = 'pg_catalog'::regnamespace,
    l.lanname NOT IN ('c', 'internal', 'sql', 'plpgsql') OR (l.lanname = 'plpgsql' AND p.prosrc ~* '\\mexecute\\M')
  FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.proname = ANY($1)`;
// Anything written like a call, also inside text and comments: SQL can be passed on as text.
const calledIn = (text) => [...String(text).matchAll(/"((?:""|[^"])+)"\s*\(|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)\s*\(/g)].map((m) => (m[1] ? m[1].replace(/""/g, '"') : m[2].toLowerCase()));

// Refuses a query that could act outside the transaction. seen: names already found harmless on this connection.
async function checkFunctions(client, text, values, seen) {
  if (/\bU&"/i.test(text)) throw new Error('Names written as U&"…" can\'t be checked, so they are refused');
  const check = async (source) => {
    let names = [...calledIn(source), ...calledIn(source.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' '))]; // a comment may stand before the bracket
    while ((names = [...new Set(names)].filter((n) => !seen.has(n))).length) {
      const { rows } = await read(client, FUNCTIONS, [names], Infinity);
      const bad = rows.find(([name, outside, , builtIn]) => outside === 't' && !(builtIn === 't' ? HARMLESS : HARMLESS_ADDED).test(name));
      if (bad) throw new Error(`Not run: ${bad[0]}() can act outside the read-only transaction`);
      const unchecked = rows.find((row) => row[4] === 't');
      if (unchecked) throw new Error(`Not run: ${unchecked[0]}() can't be checked for changes to data, because it puts its SQL together as it runs or isn't written in SQL`);
      for (const n of names) seen.add(n);
      names = rows.flatMap(([, , body]) => (body ? calledIn(body) : [])); // functions it calls in turn
    }
  };
  await check(text);
  // The plan shows what views bring in. Planning runs nothing that is volatile.
  const plan = await read(client, `EXPLAIN (VERBOSE, COSTS OFF) ${text}`, values, Infinity);
  await check(plan.rows.map((r) => r[0]).join('\n'));
}

// Opens a read-only transaction on a checked database and calls work({ query, identity }). The connection is closed
// whatever happens. query(sql, vars, max) → { columns, rows: [[text | null]], truncated, ms }; a failed query rejects
// and the next one still runs. All queries see the same moment in time.
// statementMs: how long one query may take
async function withDatabase(c, work, { id = null, statementMs = LIMITS.statementMs } = {}) {
  if (!c?.host || !c.database || !c.user) throw new Error('The connection needs a host, a database and a user');
  if (!c.schema) throw new Error('The connection needs a schema, so it can be checked before anything runs');
  const state = { client: null, canceled: false };
  if (id) running.set(id, state);
  let client;
  try {
    const password = await passwordFor(c);
    if (state.canceled) throw new Error('Canceled');
    const tls = c.tls || 'verify';
    client = state.client = new Client({
      host: c.host, port: Number(c.port) || 5432, database: c.database, user: c.user, password,
      ssl: tls === 'off' ? false : tlsOptions({ caFile: c.caFile, insecure: tls === 'no-verify' }),
      connectionTimeoutMillis: LIMITS.connectMs, application_name: 'api-workbench (read-only)',
    });
    // A dropped connection also fails the query under way. But connect() itself never ends when a password is asked for and there is none.
    let failed = () => {};
    client.on('error', (err) => failed(err));
    await Promise.race([client.connect(), new Promise((_resolve, reject) => { failed = reject; })]);
    state.open = true;
    // One message, so the SET belongs to the transaction: the rollback undoes it, and a connection pooler can't pass it on
    // to someone else's session.
    await client.query('SET default_transaction_read_only = on; BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const setUp = () => read(client, `SELECT set_config('search_path', $1, true), set_config('statement_timeout', $2, true), set_config('lock_timeout', $3, true)`,
      [quoteIdent(c.schema), String(statementMs), String(LIMITS.lockMs)], 1);
    await setUp();
    // A canceled query stops on the server too, soon after its connection closed: otherwise a long one would go on until its
    // time is up. Postgres 14 has this, on some systems only.
    if (statementMs > LIMITS.statementMs) {
      await client.query('SAVEPOINT aw_check');
      await read(client, `SELECT set_config(name, '5s', true) FROM pg_settings WHERE name = 'client_connection_check_interval'`, [], 1).catch(() => client.query('ROLLBACK TO SAVEPOINT aw_check'));
    }
    const [r] = (await read(client, IDENTITY, [], 1)).rows;
    const identity = { database: r[0], schema: r[1], user: r[2], server: r[3] ? `${r[3]}:${r[4]}` : null, version: r[5], readOnly: r[6] === 'on', at: r[7], canWrite: r[8] === 'true', encrypted: tls !== 'off', local: isLocal(c.host) };
    if (!identity.readOnly) throw new Error('The transaction isn\'t read-only, so nothing was run');
    if (identity.database !== c.database) throw new Error(`Wrong database: expected ${c.database}, connected to ${identity.database}`);
    if (identity.schema !== c.schema) throw new Error(`Schema ${c.schema} doesn't exist in ${identity.database}, or ${identity.user} can't use it`);

    const seen = new Set();
    // plan: only asks Postgres whether it can run. explain: → { plan: how Postgres would run it }, or with 'measure' how it
    // did: that runs the query. EXPLAIN ANALYZE would let SELECT … INTO make its table even in a read-only transaction, and
    // a cursor takes only a query that reads, so one is opened on it first.
    const query = async (sql, vars = {}, max = LIMITS.rows, { plan = false, explain = '' } = {}) => {
      const { text, values } = bindVariables(checkStatement(sql), vars);
      const several = splitQueries(text).length; if (several > 1) throw new Error(`There are ${several} queries in this one, and only the Database page runs several`);
      await client.query('SAVEPOINT aw');
      // The server's own timeout can be changed by a query (set_config), so there's one here too.
      const timer = setTimeout(() => { state.timedOut = true; client.connection.stream.destroy(); }, statementMs + 5000);
      try {
        await checkFunctions(client, text, values, seen);
        if (plan) return {};
        if (explain) {
          const measure = explain === 'measure';
          if (measure) await read(client, `DECLARE aw_reads NO SCROLL CURSOR FOR ${text}`, values, 1);
          if (measure) await read(client, 'CLOSE aw_reads', [], 1);
          const { rows } = await read(client, `EXPLAIN (FORMAT JSON, VERBOSE${measure ? ', ANALYZE, BUFFERS' : ''}) ${text}`, values, Infinity);
          return { plan: JSON.parse(rows.map((x) => x[0]).join('\n'))[0] };
        }
        const t1 = Date.now();
        return { ...await read(client, text, values, max), ms: Date.now() - t1 };
      } catch (err) {
        if (state.canceled) throw new Error('Canceled');
        if (state.timedOut) throw new Error('Timed out');
        throw new Error(plain(err));
      } finally {
        clearTimeout(timer);
        // Also takes back anything the query set (search_path, timeouts).
        if (!state.canceled && !state.timedOut) await client.query('ROLLBACK TO SAVEPOINT aw').catch(() => {});
      }
    };
    return await work({ query, identity });
  } catch (err) {
    throw new Error(state.canceled ? 'Canceled' : plain(err));
  } finally {
    if (id) running.delete(id);
    if (client && !state.open) client.connection.stream.destroy(); // nothing can be asked of it any more
    else if (client) {
      if (!state.canceled && !state.timedOut) await client.query('ROLLBACK').catch(() => {});
      await Promise.race([client.end().catch(() => {}), new Promise((r) => setTimeout(r, 2000).unref())]);
    }
  }
}

// Work on several databases at once has the others under its id with ':2', ':3' … behind it (main/schemadiff.js, main/permissions.js).
function cancel(id) {
  for (const other of [...running.keys()]) if (other.startsWith(`${id}:`)) cancel(other);
  const s = running.get(id); if (!s) return false;
  s.canceled = true;
  s.client?.connection?.stream?.destroy();
  return true;
}

// One query, for the Database page. → { ok, identity, columns, rows, truncated, ms } | { ok: false, error }
async function runQuery({ id, connection, sql, vars, limit }) {
  const max = Math.min(LIMITS.rows, Math.max(1, Number(limit) || 500));
  try {
    bindVariables(checkStatement(sql), vars); // before connecting, so a mistake shows at once
    return await withDatabase(connection, async ({ query, identity }) => ({ ok: true, identity, ...await query(sql, vars, max) }), { id });
  } catch (err) { return { ok: false, error: err.message }; }
}

// Every query of a text that may hold several, on one connection, so all of them see the same moment. One that fails doesn't keep the others
// from running; one that isn't a query keeps all of them from it. sec: how long each may take
// → { ok, identity, results: [{ title, columns, rows, truncated, ms } | { title, error }] } | { ok: false, error }
const limitMs = (sec) => Math.min(LIMITS.mostMs, Math.max(1000, Number(sec) * 1000 || LIMITS.statementMs));
async function runAll({ id, connection, sql, vars, limit, sec }) {
  const max = Math.min(LIMITS.rows, Math.max(1, Number(limit) || 500));
  try {
    const list = splitQueries(sql); if (!list.length) throw new Error('The query is empty');
    list.forEach((x, i) => { try { bindVariables(checkStatement(x.sql), vars); } catch (err) { throw new Error(list.length > 1 ? `Query ${i + 1} of ${list.length}: ${err.message}` : err.message); } });
    return await withDatabase(connection, async ({ query, identity }) => {
      const results = [];
      for (const x of list) {
        try { results.push({ title: x.title, ...await query(x.sql, vars, max) }); } catch (err) {
          if (/^(Canceled|Timed out)$/.test(err.message)) throw err; // the connection is gone
          results.push({ title: x.title, error: err.message });
        }
      }
      return { ok: true, identity, results };
    }, { id, statementMs: limitMs(sec) });
  } catch (err) { return { ok: false, error: err.message }; }
}

// The same query for each value of one variable, on one connection. → { ok, identity, columns, results: [{ value, rows, truncated }], left: values that weren't asked for, ms }
const EACH = { values: 200, ms: 60_000 };
async function runEach({ id, connection, sql, vars, name, values, limit }) {
  const max = Math.min(LIMITS.rows, Math.max(1, Number(limit) || 20)), list = (values || []).slice(0, EACH.values), of = (value) => ({ ...vars, [name]: String(value) });
  try {
    bindVariables(checkStatement(sql), of(''));
    return await withDatabase(connection, async ({ query, identity }) => {
      const from = Date.now(), results = []; let columns = [];
      for (const value of list) {
        if (Date.now() - from > EACH.ms) break;
        const r = await query(sql, of(value), max); columns = r.columns; results.push({ value, rows: r.rows, truncated: r.truncated });
      }
      return { ok: true, identity, columns, results, left: values.length - results.length, ms: Date.now() - from };
    }, { id });
  } catch (err) { return { ok: false, error: err.message }; }
}

// What can be read here, for a question in words: names, types and keys, never rows.
const COLUMNS = `SELECT n.nspname, c.relname, c.relkind::text, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND coalesce(to_jsonb(c)->>'relispartition', 'false') = 'false'
    AND has_schema_privilege(n.oid, 'USAGE') AND has_column_privilege(c.oid, a.attnum, 'SELECT') ORDER BY n.nspname <> current_schema(), n.nspname, c.relname, a.attnum`;
const KEYS = `SELECT n.nspname, c.relname, pg_get_constraintdef(k.oid) FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE k.contype IN ('p', 'f', 'u') AND n.nspname !~ '^pg_' AND coalesce(to_jsonb(k)->>'conparentid', '0') = '0' ORDER BY k.contype = 'f', k.conname`;
const ENUMS = `SELECT format_type(t.oid, NULL), e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid ORDER BY t.oid, e.enumsortorder`;
const MAX_COLUMNS = 40000;
// → { ok, identity, tables: [{ schema, name, kind, columns: [[name, type, required]], keys: [text] }], enums: [[type, [label]]], more }
async function readSchema({ id, connection }) {
  try {
    return await withDatabase(connection, async ({ query, identity }) => {
      const cols = await query(COLUMNS, {}, MAX_COLUMNS), keys = await query(KEYS, {}, MAX_COLUMNS), labels = await query(ENUMS, {}, MAX_COLUMNS), tables = new Map(), enums = new Map();
      for (const [schema, name, kind, column, type, required] of cols.rows) {
        const key = JSON.stringify([schema, name]); if (!tables.has(key)) tables.set(key, { schema, name, kind: kind === 'v' || kind === 'm' ? 'view' : 'table', columns: [], keys: [] });
        tables.get(key).columns.push([column, type, required === 'true']);
      }
      for (const [schema, name, text] of keys.rows) tables.get(JSON.stringify([schema, name]))?.keys.push(text);
      for (const [type, label] of labels.rows) { if (!enums.has(type)) enums.set(type, []); enums.get(type).push(label); }
      return { ok: true, identity, tables: [...tables.values()], enums: [...enums], more: cols.truncated };
    }, { id });
  } catch (err) { return { ok: false, error: err.message }; }
}
// Whether Postgres could run a query, without running it. wrong: the SQL is at fault, not the connection
async function checkQuery({ id, connection, sql }) {
  try { bindVariables(checkStatement(sql), {}); } catch (err) { return { ok: false, wrong: true, error: err.message }; }
  let wrong = false;
  try { return await withDatabase(connection, async ({ query }) => { try { await query(sql, {}, 1, { plan: true }); } catch (err) { wrong = !/^(Canceled|Timed out)$/.test(err.message); throw err; } return { ok: true }; }, { id }); } catch (err) { return { ok: false, wrong, error: err.message }; }
}

// What Postgres knows of the tables in a plan: size, when it last looked at their values, columns (type, how many different
// values) and indexes. No values. root: the partitioned table that a partition belongs to.
const FACTS = `WITH RECURSIVE asked AS (SELECT c.oid FROM json_array_elements({{tables}}::json) t JOIN pg_namespace n ON n.nspname = t->>0 JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t->>1),
    up AS (SELECT oid, oid AS top, 0 AS level FROM asked UNION ALL SELECT up.oid, i.inhparent, up.level + 1 FROM up JOIN pg_inherits i ON i.inhrelid = up.top JOIN pg_class k ON k.oid = i.inhparent AND k.relkind = 'p'),
    root AS (SELECT DISTINCT ON (oid) oid, top FROM up ORDER BY oid, level DESC),
    every AS (SELECT oid FROM asked UNION SELECT top FROM root)
  SELECT json_build_object('schema', n.nspname, 'name', c.relname, 'partitioned', c.relkind = 'p', 'rows', c.reltuples, 'bytes', pg_relation_size(c.oid),
    'root', (SELECT json_build_array(rn.nspname, rc.relname) FROM root r JOIN pg_class rc ON rc.oid = r.top JOIN pg_namespace rn ON rn.oid = rc.relnamespace WHERE r.oid = c.oid AND r.top <> c.oid),
    'analyzed', greatest(s.last_analyze, s.last_autoanalyze), 'changed', s.n_mod_since_analyze, 'live', s.n_live_tup,
    'columns', (SELECT json_agg(json_build_array(a.attname, format_type(a.atttypid, NULL), p.n_distinct) ORDER BY a.attnum) FROM pg_attribute a
       LEFT JOIN pg_stats p ON p.schemaname = n.nspname AND p.tablename = c.relname AND p.attname = a.attname AND p.inherited = (c.relkind = 'p') WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
    'indexes', (SELECT json_agg(json_build_object('name', ic.relname, 'method', am.amname, 'valid', i.indisvalid, 'partial', i.indpred IS NOT NULL,
         'keys', (SELECT json_agg(pg_get_indexdef(i.indexrelid, k, true) ORDER BY k) FROM generate_series(1, i.indnatts::int) k)))
       FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_am am ON am.oid = ic.relam WHERE i.indrelid = c.oid))::text
  FROM every e JOIN pg_class c ON c.oid = e.oid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_stat_all_tables s ON s.relid = c.oid`;
const tablesIn = (node, found = new Map()) => {
  if (node['Relation Name']) found.set(JSON.stringify([node.Schema, node['Relation Name']]), [node.Schema, node['Relation Name']]);
  for (const x of node.Plans || []) tablesIn(x, found);
  return [...found.values()];
};
// Why a query is slow: how Postgres would run it, and with measure how it did, which runs the query like runQuery does; its rows
// are left on the server. → { ok, identity, plan (EXPLAIN's JSON), tables: [FACTS], measured, unmeasured: why measuring failed | '' }
// part: which query of a text that holds several
async function explainQuery({ id, connection, sql: text, vars, measure, part = 0, sec }) {
  try {
    const list = splitQueries(text), sql = list.length > 1 ? (list[part] || list[0]).sql : text;
    if (list.length > 1) for (const x of list) checkStatement(x.sql);
    bindVariables(checkStatement(sql), vars);
    return await withDatabase(connection, async ({ query, identity }) => {
      let { plan } = await query(sql, vars, 1, { explain: 'plan' }), unmeasured = '', measured = false;
      const facts = await query(FACTS, { tables: JSON.stringify(tablesIn(plan.Plan)) }, LIMITS.rows).catch(() => ({ rows: [] })); // the plan alone still says a lot
      if (measure) try { ({ plan } = await query(sql, vars, 1, { explain: 'measure' })); measured = true; } catch (err) { if (err.message === 'Canceled') throw err; unmeasured = err.message; }
      return { ok: true, identity, plan, tables: facts.rows.map((x) => JSON.parse(x[0])), measured, unmeasured };
    }, { id, statementMs: limitMs(sec) });
  } catch (err) { return { ok: false, error: err.message }; }
}

async function testConnection({ connection, id }) {
  try { return await withDatabase(connection, async ({ identity }) => ({ ok: true, identity }), { id }); } catch (err) { return { ok: false, error: err.message }; }
}

function register(ipcMain) {
  ipcMain.handle('db-run', (_e, opts) => runQuery(opts || {}));
  ipcMain.handle('db-run-all', (_e, opts) => runAll(opts || {}));
  ipcMain.handle('db-file', (_e, opts) => readSqlFile(opts || {}));
  ipcMain.handle('db-each', (_e, opts) => runEach(opts || {}));
  ipcMain.handle('db-test', (_e, opts) => testConnection(opts || {}));
  ipcMain.handle('db-schema', (_e, opts) => readSchema(opts || {}));
  ipcMain.handle('db-check', (_e, opts) => checkQuery(opts || {}));
  ipcMain.handle('db-explain', (_e, opts) => explainQuery(opts || {}));
  ipcMain.handle('db-cancel', (_e, id) => cancel(id));
}

module.exports = { withDatabase, runQuery, runAll, splitQueries, partsOf, readSqlFile, runEach, readSchema, checkQuery, explainQuery, testConnection, cancel, checkStatement, bindVariables, passwordFor, LIMITS, register };
