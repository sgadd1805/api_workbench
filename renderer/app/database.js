// Databases, saved queries and preflight checks of a project: their shape, and what main/db.js and main/preflight.js
// are given. No DOM: the command-line runner uses it too.
//
// Project.databases:  [{ id, name, host, port, database, schema, user, password (secret), passwordCommand, tls: 'verify' | 'no-verify' | 'off', caFile }]
// Project.queries:    [{ id, name, databaseId, sql }]
// Project.preflights: [{ id, name, databaseId, rules: [{ id, name, queryId, column, op, value, level: 'block' | 'warn', allowOverride }] }]
// Project.dbSnapshots: [{ id, name, databaseId, queries: [{ id, queryId, otherId, keys, ignore }] }] (column names, comma
//   separated; otherId: a second query whose rows are compared with the first's, '' = none);
//   the snapshots themselves are files (main/dbsnapshots.js), never in db.json, exports or backups.
// Project.changelogs: [{ id, name, databaseId, file, contexts, labels, table }] (Liquibase: the main changelog file, full path or
//   relative to the code folder; contexts and labels as given to Liquibase; table: '' = databasechangelog in the connection's schema)
// Task.preflight: the id of the check that must pass before the task starts ('' = none).
import { uid } from './store.js';
import { isAbsPath, joinPath } from '../shared/paths.js';

export const DATABASE_FIELDS = ['host', 'port', 'database', 'schema', 'user', 'passwordCommand', 'tls', 'caFile'];
export const TLS_MODES = [['verify', 'Encrypted, certificate checked'], ['no-verify', 'Encrypted, certificate not checked'], ['off', 'Not encrypted']];
export const OPS = [['equals', 'is'], ['oneOf', 'is one of'], ['atMost', 'is at most'], ['atLeast', 'is at least'], ['noRows', 'finds no rows'], ['show', 'show only']];
export const needsValue = (op) => op !== 'noRows' && op !== 'show';

export const newDatabase = (f = {}) => ({ id: uid(), name: 'New connection', host: '', port: '5432', database: '', schema: '', user: '', password: '', passwordCommand: '', tls: 'verify', caFile: '', ...f });
export const newQuery = (f = {}) => ({ id: uid(), name: 'New query', databaseId: '', sql: '', ...f });
export const newRule = (f = {}) => ({ id: uid(), name: '', queryId: '', column: '', op: 'atMost', value: '', level: 'block', allowOverride: false, ...f });
export const newPreflight = (f = {}) => ({ id: uid(), name: 'New preflight check', databaseId: '', rules: [], ...f });
export const newSnapshotQuery = (f = {}) => ({ id: uid(), queryId: '', otherId: '', keys: '', ignore: '', ...f });
export const newSnapshotSet = (f = {}) => ({ id: uid(), name: 'New snapshot set', databaseId: '', queries: [], ...f });
export const CHANGELOG_FIELDS = ['file', 'contexts', 'labels', 'table'];
export const newChangelog = (f = {}) => ({ id: uid(), name: 'New changelog', databaseId: '', file: '', contexts: '', labels: '', table: '', ...f });

const byId = (list, id) => (id && list.find((x) => x.id === id)) || null;

// What main/db.js connects with. → the definition, or null when the connection no longer exists
export function connectionDef(p, id) {
  const d = byId(p.databases, id);
  return d && { ...d, cwd: p.codeFolder || undefined };
}

// What main/liquibase.js reads. → null when the changelog no longer exists
export function changelogDef(p, id) {
  const c = byId(p.changelogs, id), file = c?.file.trim();
  return c && { id: c.id, file: file && p.codeFolder && !isAbsPath(file) && !file.startsWith('~') ? joinPath(p.codeFolder, file) : file, contexts: c.contexts, labels: c.labels, table: c.table.trim() };
}

// What main/preflight.js judges, each rule with its query's SQL. → null when the check no longer exists.
// A rule whose query is gone carries an error, which refuses the check.
export function preflightDef(p, id) {
  const pf = byId(p.preflights, id);
  return pf && { id: pf.id, name: pf.name, rules: pf.rules.map((r) => {
    const q = byId(p.queries, r.queryId);
    return { name: r.name || q?.name || 'Unnamed rule', sql: q?.sql || '', column: r.column, op: r.op, value: r.value, level: r.level, allowOverride: !!r.allowOverride, ...(!q && { error: 'This rule has no query' }) };
  }) };
}

const names = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
export const hasPairs = (set) => set.queries.some((x) => x.otherId);
// What main/dbsnapshots.js takes and compares. → null when the set no longer exists
export function snapshotDef(p, id) {
  const s = byId(p.dbSnapshots, id);
  return s && { id: s.id, name: s.name, queries: s.queries.map((x) => {
    const q = byId(p.queries, x.queryId), o = byId(p.queries, x.otherId);
    const error = !q ? 'Choose a query' : x.otherId && !o ? 'The query to compare it with was deleted' : o === q ? 'Choose another query to compare it with' : '';
    return { id: x.queryId, name: q?.name || 'Missing query', sql: q?.sql || '', keys: names(x.keys), ignore: names(x.ignore), ...(o && { other: { id: o.id, name: o.name, sql: o.sql } }), ...(error && { error }) };
  }) };
}
