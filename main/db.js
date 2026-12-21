'use strict';
// Read-only queries against a Postgres database (the Database page, preflight checks, `api-workbench preflight`).
//
// Nothing here can change data, whatever SQL it is given. A session default (default_transaction_read_only) is not
// enough: "BEGIN READ WRITE; UPDATE …; COMMIT" gets past it. So every run
//   1. takes one statement per query, starting with SELECT, WITH, VALUES or TABLE;
//   2. opens its own connection and closes it at the end;
//   3. starts BEGIN … READ ONLY and runs a query of its own first: Postgres then refuses SET TRANSACTION READ WRITE;
//   4. sends each query with the extended protocol (pg-cursor), which refuses "COMMIT; UPDATE …" in one text;
//   5. ends with ROLLBACK.
// What this can't stop is a SELECT that calls a function acting outside the transaction (pg_terminate_backend, dblink):
// use a login with read-only rights. identity.canWrite tells the page when the login has more.
//
// Connection: { id, name, host, port, database, schema, user, password, passwordCommand, tls: 'verify' | 'no-verify' | 'off', caFile, cwd }
// Must not require Electron at load time: the command-line runner uses it.
const { exec } = require('child_process');
const { Client } = require('pg');
const Cursor = require('pg-cursor');
const { tlsOptions } = require('./network');

const LIMITS = { connectMs: 15000, statementMs: 30000, lockMs: 5000, rows: 5000, passwordMs: 30000 };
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
  const parts = [err?.message || err?.errors?.[0]?.message || String(err?.code || err)];
  if (err?.detail) parts.push(err.detail);
  if (err?.hint) parts.push(`Hint: ${err.hint}`);
  return parts.join('. ');
};

function read(client, text, values, max) {
  return new Promise((resolve, reject) => {
    const cursor = client.query(new Cursor(text, values, { rowMode: 'array', types: asText }));
    // One row more than asked for tells a cut-off result from a complete one.
    cursor.read(max + 1, (err, rows, result) => {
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
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p'))`;

// Opens a read-only transaction on a checked database and calls work({ query, identity }). The connection is closed
// whatever happens. query(sql, vars, max) → { columns, rows: [[text | null]], truncated, ms }; a failed query rejects
// and the next one still runs. All queries see the same moment in time.
async function withDatabase(c, work, { id = null } = {}) {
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
    client.on('error', () => {}); // a dropped connection also fails the query under way
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const setUp = () => read(client, `SELECT set_config('search_path', $1, true), set_config('statement_timeout', $2, true), set_config('lock_timeout', $3, true)`,
      [quoteIdent(c.schema), String(LIMITS.statementMs), String(LIMITS.lockMs)], 1);
    await setUp();
    const [r] = (await read(client, IDENTITY, [], 1)).rows;
    const identity = { database: r[0], schema: r[1], user: r[2], server: r[3] ? `${r[3]}:${r[4]}` : null, version: r[5], readOnly: r[6] === 'on', at: r[7], canWrite: r[8] === 'true', encrypted: tls !== 'off', local: isLocal(c.host) };
    if (!identity.readOnly) throw new Error('The transaction isn\'t read-only, so nothing was run');
    if (identity.database !== c.database) throw new Error(`Wrong database: expected ${c.database}, connected to ${identity.database}`);
    if (identity.schema !== c.schema) throw new Error(`Schema ${c.schema} doesn't exist in ${identity.database}, or ${identity.user} can't use it`);

    const query = async (sql, vars = {}, max = LIMITS.rows) => {
      const { text, values } = bindVariables(checkStatement(sql), vars);
      const t0 = Date.now();
      await client.query('SAVEPOINT aw');
      // The server's own timeout can be changed by a query (set_config), so there's one here too.
      const timer = setTimeout(() => { state.timedOut = true; client.connection.stream.destroy(); }, LIMITS.statementMs + 5000);
      try {
        return { ...await read(client, text, values, max), ms: Date.now() - t0 };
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
    if (client) {
      if (!state.canceled && !state.timedOut) await client.query('ROLLBACK').catch(() => {});
      await Promise.race([client.end().catch(() => {}), new Promise((r) => setTimeout(r, 2000).unref())]);
    }
  }
}

function cancel(id) {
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

async function testConnection({ connection, id }) {
  try { return await withDatabase(connection, async ({ identity }) => ({ ok: true, identity }), { id }); } catch (err) { return { ok: false, error: err.message }; }
}

function register(ipcMain) {
  ipcMain.handle('db-run', (_e, opts) => runQuery(opts || {}));
  ipcMain.handle('db-test', (_e, opts) => testConnection(opts || {}));
  ipcMain.handle('db-cancel', (_e, id) => cancel(id));
}

module.exports = { withDatabase, runQuery, testConnection, cancel, checkStatement, bindVariables, passwordFor, LIMITS, register };
