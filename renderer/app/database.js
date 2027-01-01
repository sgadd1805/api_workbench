// Databases, saved queries and preflight checks of a project: their shape, and what main/db.js and main/preflight.js
// are given. No DOM: the command-line runner uses it too.
//
// Project.databases:  [{ id, name, host, port, database, schema, user, password (secret), passwordCommand, tls: 'verify' | 'no-verify' | 'off', caFile }]
// Project.queries:    [{ id, name, databaseId, sql, file, schemas, sec, mark, show }]; file: a .sql file (full path, or relative to the code folder)
//   that sql is a copy of, read again before each run (actions/queryfiles.js), '' = sql is written here; schemas: { name in the text: 'swap' (read the
//   connection's schema instead) | 'keep' }; sec: how long it may take; mark: { rows, value } and show: '' | 'table' | 'report' (dbreport.js)
// Project.preflights: [{ id, name, databaseId, queue, definition (an AWS Batch job queue and job definition, for the rules about AWS),
//   rules: [{ id, name, queryId, column, op, value, level: 'block' | 'warn', allowOverride } or, about AWS,
//     { id, name, aws: 'queue' | 'compute' | 'version' | 'schedule', op: 'number' | 'image' and value (version), value: minutes (schedule), some: 'warn' | 'block' | 'pass' (compute), level, allowOverride }] }]
//   AWS is asked as the project signs in on the AWS Batch page (aws.js).
// Project.dbSnapshots: [{ id, name, databaseId, queries: [{ id, queryId, otherId, keys, ignore }] }] (column names, comma
//   separated; otherId: a second query whose rows are compared with the first's, '' = none);
//   the snapshots themselves are files (main/dbsnapshots.js), never in db.json, exports or backups.
// Project.changelogs: [{ id, name, databaseId, file, contexts, labels, table }] (Liquibase: the main changelog file, full path or
//   relative to the code folder; contexts and labels as given to Liquibase; table: '' = databasechangelog in the connection's schema)
// Project.schemaComparisons: [{ id, name, databaseId, otherId, changelogId, ignore }] (two connections, the changelog that explains what differs, '' = none,
//   and the tables to leave out, comma separated, with *; main/schemadiff.js)
// Project.permissionChecks: [{ id, name, sides: [{ id, databaseId, role }], ignore }] (what a role may do in each database; role: '' = the connection's own
//   login; main/permissions.js)
// Task.preflight: the id of the check that must pass before the task starts ('' = none).
import { uid } from './store.js';
import { signInOf } from './aws.js';
import { isAbsPath, joinPath } from '../shared/paths.js';
import { schemasIn, swapSchema, inQuotes } from './sqltext.js';

export const DATABASE_FIELDS = ['host', 'port', 'database', 'schema', 'user', 'passwordCommand', 'tls', 'caFile'];
export const TLS_MODES = [['verify', 'Encrypted, certificate checked'], ['no-verify', 'Encrypted, certificate not checked'], ['off', 'Not encrypted']];
export const OPS = [['equals', 'is'], ['oneOf', 'is one of'], ['atMost', 'is at most'], ['atLeast', 'is at least'], ['noRows', 'finds no rows'], ['show', 'show only']];
// What a rule about AWS can look at: [value, in the list, its name at first]
export const AWS_RULES = [['queue', 'Job queue is on', 'The queue is on'], ['compute', 'Compute environments can take jobs', 'Its compute is healthy'], ['version', 'Newest job version', 'The job version is in place'], ['schedule', 'No scheduled start of this job within', 'No scheduled run is close']];
// A start that is close is a reason to think, so that rule warns unless it is set to block.
export const awsLevel = (aws) => (aws === 'schedule' ? 'warn' : 'block');
export const VERSION_OPS = [['number', 'has the number'], ['image', 'uses the image tag']];
export const needsValue = (op) => op !== 'noRows' && op !== 'show';

export const newDatabase = (f = {}) => ({ id: uid(), name: 'New connection', host: '', port: '5432', database: '', schema: '', user: '', password: '', passwordCommand: '', tls: 'verify', caFile: '', ...f });
export const QUERY_DEFAULTS = () => ({ file: '', schemas: {}, sec: 30, mark: { rows: '', value: '0' }, show: '' });
export const newQuery = (f = {}) => ({ id: uid(), name: 'New query', databaseId: '', sql: '', ...QUERY_DEFAULTS(), ...f });
export const newRule = (f = {}) => ({ id: uid(), name: '', aws: '', queryId: '', column: '', op: 'atMost', value: '', level: 'block', allowOverride: false, ...f });
export const newPreflight = (f = {}) => ({ id: uid(), name: 'New preflight check', databaseId: '', queue: '', definition: '', rules: [], ...f });
export const newAwsRule = (aws, f = {}) => ({ id: uid(), name: AWS_RULES.find(([v]) => v === aws)?.[2] || '', aws, op: aws === 'version' ? 'number' : '', value: aws === 'schedule' ? '60' : '', some: aws === 'compute' ? 'warn' : '', level: awsLevel(aws), allowOverride: false, ...f });
export const newSnapshotQuery = (f = {}) => ({ id: uid(), queryId: '', otherId: '', keys: '', ignore: '', ...f });
export const newSnapshotSet = (f = {}) => ({ id: uid(), name: 'New snapshot set', databaseId: '', queries: [], ...f });
export const CHANGELOG_FIELDS = ['file', 'contexts', 'labels', 'table'];
export const newChangelog = (f = {}) => ({ id: uid(), name: 'New changelog', databaseId: '', file: '', contexts: '', labels: '', table: '', ...f });

export const newSchemaComparison = (f = {}) => ({ id: uid(), name: 'New comparison', databaseId: '', otherId: '', changelogId: '', ignore: '', ...f });
export const newPermissionSide = (f = {}) => ({ id: uid(), databaseId: '', role: '', ...f });
export const newPermissionCheck = (f = {}) => ({ id: uid(), name: 'New permissions check', sides: [], ignore: '', ...f });

const byId = (list, id) => (id && list.find((x) => x.id === id)) || null;

// What main/db.js connects with. → the definition, or null when the connection no longer exists
export function connectionDef(p, id) {
  const d = byId(p.databases, id);
  return d && { ...d, cwd: p.codeFolder || undefined };
}

// The schemas that a query names and its connection doesn't use, and what is read for each. A file that names one other schema was written for another
// environment, so the connection's is read; with several it isn't known which stands for it, and a query written here says what it means.
// → [{ name, to: the connection's schema, swap, quoted: quoted text names it too, where it stays }]
export function otherSchemas(q, database) {
  const to = database?.schema?.trim(); if (!to || !q.sql.includes('.')) return [];
  const names = schemasIn(q.sql).filter((n) => n !== to), usual = q.file && names.length === 1 ? 'swap' : 'keep';
  return names.map((name) => ({ name, to, swap: (q.schemas?.[name] || usual) === 'swap', quoted: inQuotes(q.sql, name) }));
}
// The text of a query as it is run on a connection
export function sqlOf(p, q, databaseId = q.databaseId) {
  return otherSchemas(q, byId(p.databases, databaseId)).filter((x) => x.swap).reduce((sql, x) => swapSchema(sql, x.name, x.to), q.sql);
}

// What main/liquibase.js reads. → null when the changelog no longer exists
export function changelogDef(p, id) {
  const c = byId(p.changelogs, id), file = c?.file.trim();
  return c && { id: c.id, file: file && p.codeFolder && !isAbsPath(file) && !file.startsWith('~') ? joinPath(p.codeFolder, file) : file, contexts: c.contexts, labels: c.labels, table: c.table.trim() };
}

// What main/schemadiff.js compares. → null when the comparison no longer exists
export function schemaComparisonDef(p, id) {
  const c = byId(p.schemaComparisons, id);
  return c && { first: connectionDef(p, c.databaseId), second: connectionDef(p, c.otherId), changelog: changelogDef(p, c.changelogId), ignore: c.ignore };
}

// What main/permissions.js checks. → null when the check no longer exists
export function permissionCheckDef(p, id) {
  const c = byId(p.permissionChecks, id);
  return c && { sides: c.sides.map((s) => ({ connection: connectionDef(p, s.databaseId), role: s.role.trim() })), ignore: c.ignore };
}

// What main/preflight.js judges, each rule with its query's SQL. → null when the check no longer exists.
// A rule whose query is gone carries an error, which refuses the check.
const nameOfAws = (r) => r.name || AWS_RULES.find(([v]) => v === r.aws)?.[2] || 'Unnamed rule';
export function preflightDef(p, id) {
  const pf = byId(p.preflights, id);
  return pf && { id: pf.id, name: pf.name, ...(pf.rules.some((r) => r.aws) && { aws: { at: signInOf(p), queue: pf.queue, definition: pf.definition } }), rules: pf.rules.map((r) => {
    if (r.aws) return { name: nameOfAws(r), aws: r.aws, op: r.op, value: r.value, level: r.level, some: r.some, allowOverride: r.aws !== 'compute' && !!r.allowOverride };
    const q = byId(p.queries, r.queryId);
    return { name: r.name || q?.name || 'Unnamed rule', sql: q ? sqlOf(p, q, pf.databaseId) : '', column: r.column, op: r.op, value: r.value, level: r.level, allowOverride: !!r.allowOverride, ...(!q && { error: 'This rule has no query' }) };
  }) };
}

// What stands in the way of running a check, or ''
export function preflightProblem(f) {
  if (!f.rules.length) return 'Add a rule first';
  return f.rules.some((r) => !r.aws) && !f.databaseId ? 'Choose the connection for its database rules' : '';
}
// A result as text, a line per rule
export const WORDS = { pass: 'PASS', show: 'SHOW', warn: 'WARN', block: 'BLOCK', error: 'ERROR' };
export const awsPlace = (a) => [a.profile, a.account && `account ${a.account}`, a.region].filter(Boolean).join(' · ');
export const ruleLines = (rules) => rules.map((x) => ({ text: `${WORDS[x.status].padEnd(5)}  ${x.name}: ${x.found}${x.note ? `. ${x.note}` : ''}`, level: { block: 'ERROR', error: 'ERROR', warn: 'WARN' }[x.status] || '' }));

const names = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
export const hasPairs = (set) => set.queries.some((x) => x.otherId);
// What main/dbsnapshots.js takes and compares. → null when the set no longer exists
export function snapshotDef(p, id) {
  const s = byId(p.dbSnapshots, id);
  return s && { id: s.id, name: s.name, queries: s.queries.map((x) => {
    const q = byId(p.queries, x.queryId), o = byId(p.queries, x.otherId);
    const error = !q ? 'Choose a query' : x.otherId && !o ? 'The query to compare it with was deleted' : o === q ? 'Choose another query to compare it with' : '';
    return { id: x.queryId, name: q?.name || 'Missing query', sql: q ? sqlOf(p, q, s.databaseId) : '', keys: names(x.keys), ignore: names(x.ignore), ...(o && { other: { id: o.id, name: o.name, sql: sqlOf(p, o, s.databaseId) } }), ...(error && { error }) };
  }) };
}
