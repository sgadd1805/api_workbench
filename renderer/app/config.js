// api-client.json: a hand-written (or AI-written) description of a project's API setup, kept in the
// code repo and applied by the app, so nobody edits the app's own data files. The format is documented
// in docs/CONFIGURING.md and docs/api-client.schema.json.
// Applying merges: things are matched by name (environments, folders, requests within a folder,
// features, tasks, log sources, pipelines, databases, queries, preflight checks, fake services and scenarios, token sources, notes by title, test accounts by label) and what the file
// says wins; nothing missing from the file is deleted. exportConfig goes the other way: a project's
// current setup as an api-client.json, without secret values.
import { DB, GENERAL, uid, newReq, addProject, addEnv, addFolder, addRequest, addFeature, addToFeature, allRequests, NETWORK_DEFAULTS, DEFAULT_OPTIONS, OAUTH_DEFAULTS, oauthFields } from './store.js';
import { TOTAL_DEFAULTS, TOTAL_OPS, filled } from '../shared/jobtotals.js';
import { newTask, newLogSource, sourceParts } from './tasks.js';
import { addressProblem, limitNew, readAddress, reachOf } from './reach.js';
import { KINDS as STEP_KINDS, newPipeline, newStep } from './pipelines.js';
import { newDatabase, newQuery, newPreflight, newRule, newAwsRule, awsLevel, AWS_RULES, VERSION_OPS, newSnapshotSet, newSnapshotQuery, newChangelog, newSchemaComparison, newPermissionCheck, newPermissionSide, DATABASE_FIELDS, CHANGELOG_FIELDS, needsValue, OPS } from './database.js';
import { alertOut, applyAlerts, applyProjectParts, applyEpics, applyRepeats, applySchedules, applySettings, applyTodos, epicsOut, projectPartsOut, repeatOut, riskyParts, scheduleOut, settingsOut, targetName, todosOut, withoutLogin } from './configparts.js';
import { adoptCookies, assignCookies } from './cookies.js';
import { LOG_SCAN_DEFAULTS, splitList } from './logscan.js';
import { newTimelineQuery } from './timeline.js';
import { BUILD_KINDS, FIND_BY, JOB_FIELDS, saveFor, savedFor } from './jobcause.js';
import { KINDS as AWS_KINDS, isKind, itemProblem, localAwsSetup, newItem, fieldsOf } from './localaws.js';
import { newService, newRoute, newScenario, newRule as newFakeRule, isAnswer, ruleNumber, portOf, METHODS, FROMS, OPS as FAKE_OPS, needsValue as comparesValue, conditionProblem } from './fakes.js';
import { AUTH_FIELDS, withoutSecrets } from './auth.js';
import { newTokenSource } from './tokens.js';
import { withQuery } from './query.js';
import { setKind } from './protocols.js';
import { parseTags } from '../shared/notesview.js';
import { joinPath as join, relPath as rel, isInsideRel } from '../shared/paths.js';
import { safeRepoSubdir } from './repo.js';

export const CONFIG_FILE = 'api-client.json';
const LOG_WATCH_DEFAULTS = { levels: true, patterns: '', notify: true };
const AWS_SIGN_INS = ['profile', 'pasted', 'env'];
const AWS_KEYS = ['region', 'profile', 'queue', 'jobName', 'closeMinutes'], AWS_LOCAL = ['caFile', 'proxy', 'filesDir'], AWS_LISTS = ['logGroups', 's3Places', 'sqsQueues', 'dynamoTables'];
const SIGN_IN_KEYS = ['authUrl', 'clientId', 'clientSecret', 'scope', 'redirectUri', 'clientAuth'];
const LOG_TYPES = { kubernetes: 'k8s', ssh: 'ssh', docker: 'docker' }; // file key → LogSource field

// { name: value | { value, enabled: false } } → [Row]
const rows = (obj) => Object.entries(obj || {}).map(([k, v]) => (v && typeof v === 'object'
  ? { k, v: String(v.value ?? ''), on: v.enabled !== false }
  : { k, v: String(v), on: true }));
const pick = (src, keys) => Object.fromEntries(keys.filter((k) => src?.[k] !== undefined).map((k) => [k, src[k]]));
const jsonText = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

function authFrom(a) {
  if (!a) return undefined;
  if (typeof a === 'string') return { type: a };
  if (a.type === 'token' && a.source) {
    const src = DB.tokenSources.find((t) => t.name === a.source || t.id === a.source);
    return { type: 'token', sourceId: src?.id || '' };
  }
  return { ...a };
}

// A file path in the file → the stored path. Paths must stay inside the code folder (relative, no ".."), so a
// shared file can't make the app upload something else from this computer; an absolute path is kept only when
// the request already has it (an export of the user's own setup). Rejected paths become '' with a warning.
function filePathFrom(file, { codeFolder = '', known = new Set(), warnings = [], where = 'Request' } = {}) {
  const f = String(file ?? '').trim();
  if (!f) return '';
  if (isInsideRel(f)) return join(codeFolder, f);
  if (known.has(f)) return f;
  warnings.push(`${where}: the file "${f}" was left out; files in ${CONFIG_FILE} must be inside the code folder (a relative path without "..")`);
  return '';
}

// Every file path a request's body uses now (to keep an absolute one the file repeats).
export const bodyFiles = (body) => new Set([body?.file, ...(body?.form || []).filter((x) => x.file).map((x) => x.v)].filter(Boolean));

// Multipart fields: { name: value | { value, enabled } | { file, type?, enabled? } }, or a list of
// { name, value | file, type?, enabled? } when names repeat (several files under one name).
function multipartRows(fields, fileOpts) {
  const list = Array.isArray(fields) ? fields.map((f) => [f?.name, f]) : Object.entries(fields || {});
  return list.filter(([k]) => k).map(([k, v]) => {
    if (v && typeof v === 'object' && v.file !== undefined) return { k, v: filePathFrom(v.file, fileOpts), on: v.enabled !== false, file: true, ...(v.type && { type: String(v.type) }) };
    if (v && typeof v === 'object') return { k, v: String(v.value ?? ''), on: v.enabled !== false };
    return { k, v: String(v ?? ''), on: true };
  });
}

// fileOpts (requests only): { codeFolder, known, warnings, where } for file bodies.
function bodyFrom(c, fileOpts) {
  if (c.json !== undefined) return { type: 'json', text: jsonText(c.json), form: [] };
  if (typeof c.body === 'string') return { type: 'raw', text: c.body, form: [] };
  if (c.body?.type === 'form') return { type: 'form', text: '', form: rows(c.body.fields) };
  if (fileOpts && c.body?.type === 'multipart') return { type: 'multipart', text: '', form: multipartRows(c.body.fields, fileOpts) };
  if (fileOpts && c.body?.type === 'binary') return { type: 'binary', text: '', form: [], file: filePathFrom(c.body.file, fileOpts) };
  if (['multipart', 'binary'].includes(c.body?.type)) return undefined;
  if (c.body?.type) return { type: c.body.type, text: c.body.text || '', form: rows(c.body.fields) };
  return undefined;
}

// Applies one request entry onto r (new or existing). A spec `operation` is linked later (linkOperations),
// once the project's specs are loaded.
function applyRequest(r, c, codeFolder, warnings) {
  if (c.kind) setKind(r, c.kind);
  if (c.method) r.method = String(c.method).toUpperCase();
  if (c.url !== undefined) r.url = c.query ? withQuery(c.url, Object.entries(c.query).map(([k, v]) => ({ k, v: String(v) }))) : c.url;
  if (c.headers) r.headers = rows(c.headers);
  const body = bodyFrom(c, { codeFolder, known: bodyFiles(r.body), warnings, where: `Request "${c.name}"` }); if (body) r.body = body;
  const auth = authFrom(c.auth); if (auth) r.auth = auth;
  if (auth?.type === 'token' && !auth.sourceId) warnings.push(`Request "${c.name}": no token source "${c.auth.source}"`);
  if (c.assertions) r.assertions = [...c.assertions];
  if (c.extract) r.chain = rows(c.extract);
  if (c.scripts) r.scripts = { pre: c.scripts.pre || '', post: c.scripts.post || '' };
  if (c.timeoutSec !== undefined || c.followRedirects !== undefined) r.options = { ...r.options, ...(c.timeoutSec !== undefined && { timeoutSec: c.timeoutSec }), ...(c.followRedirects !== undefined && { followRedirects: c.followRedirects }) };
  if (c.graphql) r.graphql = { query: c.graphql.query || '', variables: typeof c.graphql.variables === 'string' ? c.graphql.variables : c.graphql.variables ? JSON.stringify(c.graphql.variables, null, 2) : '', ...(r.graphql?.subscription && { subscription: r.graphql.subscription }) };
  if (c.graphql?.subscription) {
    const s = c.graphql.subscription, params = s.connectionParams;
    r.graphql.subscription = { over: s.over || 'ws', url: s.url || '', params: params === undefined ? '' : typeof params === 'string' ? params : JSON.stringify(params, null, 2) };
  }
  if (c.ws) r.ws = { message: typeof c.ws.message === 'string' ? c.ws.message : JSON.stringify(c.ws.message ?? '', null, 2) };
  if (c.grpc) {
    r.grpc = { protoFile: c.grpc.proto ? join(codeFolder, c.grpc.proto) : c.grpc.proto === '' ? '' : r.grpc?.protoFile || '', includeDirs: (c.grpc.includeDirs || []).map((d) => join(codeFolder, d)).join(', '), service: c.grpc.service || '', method: c.grpc.method || '' };
    if (c.grpc.message !== undefined) r.body = { type: 'json', text: jsonText(c.grpc.message), form: [] };
  }
  if (c.snapshot) {
    const s = c.snapshot, ignore = s.ignore ? [...s.ignore] : r.snapshot?.ignore || [];
    const expected = s.json !== undefined ? jsonText(s.json) : s.body;
    if (expected !== undefined) r.snapshot = { status: s.status ?? r.snapshot?.status ?? 200, body: expected, savedAt: Date.now(), ignore };
    else if (r.snapshot) r.snapshot.ignore = ignore;
    else warnings.push(`Request "${c.name}": snapshot.ignore needs an expected body (snapshot.json or snapshot.body), or a snapshot saved in the app`);
  }
}

function applyTokenSource(c, count) {
  let t = DB.tokenSources.find((x) => x.name === c.name);
  if (!t) { t = newTokenSource({ name: c.name }); DB.tokenSources.push(t); count('token sources'); }
  if (c.method) t.method = String(c.method).toUpperCase();
  if (c.url !== undefined) t.url = c.url;
  if (c.headers) t.headers = rows(c.headers);
  const body = bodyFrom(c); if (body) t.body = body;
  if (c.tokenPath) t.tokenPath = c.tokenPath;
  if (c.signIn) { t.kind = 'browser'; t.oauth = oauthFields({ ...t.oauth, ...pick(c.signIn, SIGN_IN_KEYS), ...(c.signIn.params && { params: rows(c.signIn.params) }) }); }
}

// { sql: string or a list of lines }
const sqlText = (v) => (Array.isArray(v) ? v.join('\n') : String(v ?? ''));
// A rule about AWS: { name, aws: queue | compute | version | schedule, op and value (version), value: minutes (schedule), some (compute), level, allowOverride }
const awsRuleOut = (r) => ({ ...(r.name && { name: r.name }), aws: r.aws, ...(r.aws === 'version' && { op: r.op || 'number', value: String(r.value ?? '') }), ...(r.aws === 'schedule' && { value: String(r.value ?? '') || '60' }), ...(r.aws === 'compute' && r.some && r.some !== 'warn' && { some: r.some }),
  ...((r.level || awsLevel(r.aws)) !== awsLevel(r.aws) && { level: r.level }), ...(r.allowOverride && r.aws !== 'compute' && { allowOverride: true }) });
const ruleFrom = (p, c) => (c.aws ? newAwsRule(c.aws, { name: '', ...awsRuleOut(c) }) : newRule({ name: c.name || '', queryId: p.queries.find((q) => q.name === c.query)?.id || '', column: c.column || '',
  op: c.op || 'atMost', value: c.value === undefined ? '' : String(c.value), level: c.level === 'warn' ? 'warn' : 'block', allowOverride: !!c.allowOverride }));
const ruleOut = (p, r) => (r.aws ? awsRuleOut(r) : { ...(r.name && { name: r.name }), query: p.queries.find((q) => q.id === r.queryId)?.name || '', ...(r.column && { column: r.column }), op: r.op,
  ...(needsValue(r.op) && { value: r.value }), ...(r.level === 'warn' && { level: 'warn' }), ...(r.allowOverride && { allowOverride: true }) });

// A rule as written in a file, in ruleOut's form, so an unchanged one compares equal.
const normalRule = (c) => (c.aws ? awsRuleOut(c) : { ...(c.name && { name: c.name }), query: c.query || '', ...(c.column && { column: c.column }), op: c.op || 'atMost',
  ...(needsValue(c.op || 'atMost') && { value: c.value === undefined ? '' : String(c.value) }), ...(c.level === 'warn' && { level: 'warn' }), ...(c.allowOverride && { allowOverride: true }) });

// { query, keys: [column], ignore: [column] } ↔ a set's query
const columnList = (v) => [].concat(v ?? []).join(', ');
const splitColumns = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const snapshotQueryOut = (p, x) => ({ query: p.queries.find((q) => q.id === x.queryId)?.name || '', ...(x.otherId && { against: p.queries.find((q) => q.id === x.otherId)?.name || '' }), keys: splitColumns(x.keys), ...(splitColumns(x.ignore).length && { ignore: splitColumns(x.ignore) }) });
// A connection that isn't there any more has no name to go by.
const permissionSidesOut = (p, c) => c.sides.flatMap((s) => { const d = p.databases.find((x) => x.id === s.databaseId); return d ? [{ database: d.name, ...(s.role.trim() && { role: s.role.trim() }) }] : []; });
const normalSnapshotQuery = (c) => ({ query: c.query || '', ...(c.against && { against: c.against }), keys: splitColumns(columnList(c.keys)), ...(splitColumns(columnList(c.ignore)).length && { ignore: splitColumns(columnList(c.ignore)) }) });

function applyDatabases(p, cfg, base, count, warnings) {
  const upsert = (list, name, make, what) => { let x = list.find((y) => y.name === name); if (!x) { x = make({ name }); list.push(x); count(what); } return x; };
  const linkDatabase = (x, c, what) => {
    if (c.database === undefined) return;
    x.databaseId = p.databases.find((d) => d.name === c.database)?.id || '';
    if (c.database && !x.databaseId) warnings.push(`${what} "${c.name}": no database "${c.database}"`);
  };
  for (const c of cfg.databases || []) {
    if (!c.name) { warnings.push('A database without a name was skipped'); continue; }
    const d = upsert(p.databases, c.name, newDatabase, 'databases');
    // A saved password must not follow a file that points the connection somewhere else.
    if (d.password && ['host', 'port'].some((k) => c[k] !== undefined && String(c[k]) !== String(d[k]))) { d.password = ''; warnings.push(`Database "${c.name}": its host or port changed, so the saved password was cleared`); }
    for (const k of DATABASE_FIELDS) if (c[k] !== undefined) d[k] = k === 'caFile' ? join(base, c[k]) : String(c[k]);
    if (c.password !== undefined) warnings.push(`Database "${c.name}": the password was ignored; enter it in the app, or use passwordCommand`);
  }
  for (const c of cfg.queries || []) {
    if (!c.name) { warnings.push('A query without a name was skipped'); continue; }
    const q = upsert(p.queries, c.name, newQuery, 'queries');
    linkDatabase(q, c, 'Query');
    if (c.sql !== undefined) Object.assign(q, { sql: sqlText(c.sql), file: '' });
    if (c.file !== undefined && (q.file !== join(base, c.file) || c.sql !== undefined)) Object.assign(q, { file: c.file && join(base, c.file), sql: '' }); // read before each run
    if (c.schemas) q.schemas = Object.fromEntries(Object.entries(c.schemas).map(([k, v]) => [k, v === 'keep' ? 'keep' : 'swap']));
    if (c.timeoutSec !== undefined) q.sec = Number(c.timeoutSec) || 30;
    if (c.check) q.mark = { rows: String(c.check.rows ?? ''), value: String(c.check.value ?? '0') };
  }
  for (const c of cfg.preflights || []) {
    if (!c.name) { warnings.push('A preflight check without a name was skipped'); continue; }
    const f = upsert(p.preflights, c.name, newPreflight, 'preflight checks');
    linkDatabase(f, c, 'Preflight check');
    if (c.queue !== undefined) f.queue = String(c.queue);
    if (c.jobDefinition !== undefined) f.definition = String(c.jobDefinition);
    if (c.rules) f.rules = c.rules.map((r) => {
      const rule = ruleFrom(p, r);
      if (rule.aws) { // one that isn't known stays, and blocks
        if (!AWS_RULES.some(([v]) => v === rule.aws)) warnings.push(`Preflight check "${c.name}": unknown AWS rule "${rule.aws}"`);
        if (rule.aws === 'version' && !VERSION_OPS.some(([v]) => v === rule.op)) warnings.push(`Preflight check "${c.name}": unknown op "${rule.op}"`);
        return rule;
      }
      if (!rule.queryId) warnings.push(`Preflight check "${c.name}": no query "${r.query}"`);
      if (!OPS.some(([op]) => op === rule.op)) warnings.push(`Preflight check "${c.name}": unknown op "${rule.op}"`);
      return rule;
    });
  }
  for (const c of cfg.dbSnapshots || []) {
    if (!c.name) { warnings.push('A snapshot set without a name was skipped'); continue; }
    const s = upsert(p.dbSnapshots, c.name, newSnapshotSet, 'snapshot sets');
    linkDatabase(s, c, 'Snapshot set');
    if (c.queries) s.queries = c.queries.map((x) => {
      const queryId = p.queries.find((q) => q.name === x.query)?.id || '';
      if (!queryId) warnings.push(`Snapshot set "${c.name}": no query "${x.query}"`);
      const otherId = x.against ? p.queries.find((q) => q.name === x.against)?.id || 'missing' : '';
      if (otherId === 'missing') warnings.push(`Snapshot set "${c.name}": no query "${x.against}", so no snapshot can be taken until one is chosen`);
      return newSnapshotQuery({ queryId, otherId, keys: columnList(x.keys), ignore: columnList(x.ignore) });
    });
  }
  for (const c of cfg.changelogs || []) {
    if (!c.name) { warnings.push('A Liquibase changelog without a name was skipped'); continue; }
    const x = upsert(p.changelogs, c.name, newChangelog, 'Liquibase changelogs');
    linkDatabase(x, c, 'Liquibase changelog');
    for (const k of CHANGELOG_FIELDS) if (c[k] !== undefined) x[k] = k === 'file' ? c[k] && join(base, c[k]) : columnList(c[k]);
  }
  for (const c of cfg.schemaComparisons || []) {
    if (!c.name) { warnings.push('A schema comparison without a name was skipped'); continue; }
    const x = upsert(p.schemaComparisons, c.name, newSchemaComparison, 'schema comparisons');
    linkDatabase(x, c, 'Schema comparison');
    for (const [k, key, list, what] of [['against', 'otherId', p.databases, 'database'], ['changelog', 'changelogId', p.changelogs, 'Liquibase changelog']]) if (c[k] !== undefined) {
      x[key] = list.find((y) => y.name === c[k])?.id || '';
      if (c[k] && !x[key]) warnings.push(`Schema comparison "${c.name}": no ${what} "${c[k]}"`);
    }
    if (c.ignore !== undefined) x.ignore = columnList(c.ignore);
  }
  for (const c of cfg.permissionChecks || []) {
    if (!c.name) { warnings.push('A permissions check without a name was skipped'); continue; }
    const x = upsert(p.permissionChecks, c.name, newPermissionCheck, 'permissions checks');
    if (c.environments) x.sides = c.environments.map((e) => {
      const databaseId = p.databases.find((d) => d.name === e.database)?.id || '';
      if (!databaseId) warnings.push(`Permissions check "${c.name}": no database "${e.database}"`);
      return newPermissionSide({ databaseId, role: String(e.role ?? '') });
    });
    if (c.ignore !== undefined) x.ignore = columnList(c.ignore);
  }
}

// A pipeline's steps in the file ↔ in the app. Per kind: [the file's key, the step's, what it names by name: a list of the project]
const inLogs = (p) => [...p.tasks, ...p.logSources];
const STEP_FIELDS = {
  script: [['file'], ['args'], ['cwd'], ['shell'], ['env'], ['database', 'databaseId', (p) => p.databases], ['ask'], ['warnCodes'], ['failOn'], ['mustSay'], ['confirm'], ['realArg'], ['dryArg'], ['totals'], ['onlyListed']], tests: [['command'], ['cwd'], ['onlyListed']], requests: [['folder', 'folder', (p) => p.folders]],
  db: [['query', 'queryId', (p) => p.queries], ['database', 'databaseId', (p) => p.databases], ['column'], ['op'], ['value']],
  compare: [['of'], ['left'], ['right'], ['query', 'queryId', (p) => p.queries], ['against', 'otherId', (p) => p.queries], ['database', 'databaseId', (p) => p.databases], ['keys'], ['where'], ['ignore'], ['rows']],
  logs: [['log', 'sourceId', inLogs], ['mode'], ['levels'], ['patterns'], ['until'], ['text'], ['since']], task: [['task', 'taskId', (p) => p.tasks], ['wait'], ['stopAfter']], batch: [['queue'], ['jobName']], preflight: [['preflight', 'preflightId', (p) => p.preflights]],
};
const COMMON_STEP = [['name'], ['onFail'], ['timeoutSec'], ['off']];
const stepFields = (type) => [...STEP_FIELDS[type], ...COMMON_STEP].map(([key, own = key, list]) => ({ key, own, list }));
const plainStep = (type) => newStep(type, { id: '' });
// A script's variables: a list of 'NAME=value', or { NAME: value }
const envText = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(String).join('\n') : Object.entries(v || {}).map(([k, x]) => `${k}=${x}`).join('\n')).trim();
// The totals a job is judged by, as written in a file: what is as usual is left out.
const totalOut = (t) => { const { find, op, limit, take, need } = { ...TOTAL_DEFAULTS, ...t }; return { find, ...(op !== TOTAL_DEFAULTS.op && { op }), limit: Number(limit), ...(take !== 'last' && { take }), ...(!need && { need }) }; };
const totalIn = (c) => ({ id: uid(), ...TOTAL_DEFAULTS, find: String(c.find ?? ''), limit: String(c.limit ?? 0), ...(TOTAL_OPS.some(([v]) => v === c.op) && { op: c.op }), ...(c.take === 'sum' && { take: 'sum' }), ...(c.need === false && { need: false }) });
const totalsOut = (list) => filled(list).map(totalOut), normalTotals = (list) => totalsOut([].concat(list || []).map(totalIn));
// As written in a file, in stepOut's form, so an unchanged one compares equal.
function normalStep(c) {
  const type = Object.hasOwn(STEP_KINDS, c.type) ? c.type : 'script', plain = plainStep(type);
  return { type, ...Object.fromEntries(stepFields(type).flatMap(({ key, own }) => {
    if (c[key] === undefined) return [];
    if (key === 'totals') { const l = normalTotals(c.totals); return l.length ? [[key, l]] : []; }
    const v = key === 'env' ? envText(c[key]) : ['patterns', 'ask', 'warnCodes', 'failOn', 'mustSay', 'keys', 'ignore'].includes(key) ? columnList(c[key]) : key === 'until' ? c[key] : typeof plain[own] === 'number' ? Math.max(0, Number(c[key]) || 0) : typeof plain[own] === 'boolean' ? !!c[key] : String(c[key]);
    return v === plain[own] ? [] : [[key, key === 'env' ? v.split('\n') : v]];
  })) };
}
function stepOut(p, s, steps) {
  const at = steps.findIndex((x) => x.id === s.until);
  return normalStep({ type: s.kind, ...Object.fromEntries(stepFields(s.kind).map(({ key, own, list }) => [key, list ? list(p).find((x) => x.id === s[own])?.name || '' : key === 'until' ? (at < 0 ? '' : at + 1) : s[own]])) });
}
// until: a later step, by its place in the list (from 1) or its name
const untilStep = (steps, v) => (v === undefined || v === '' ? undefined : steps[Number(v) - 1] || steps.find((x) => x.name === v));
// What runs may reach (reach.js). In the file: { addresses: [{ host, port, note }], gotPast: 'stop' | 'report', newRuns }
function reachIn(list, warnings = []) {
  return [].concat(list).map((a) => ({ ...readAddress(a?.host ?? a, a?.port), note: String(a?.note ?? '') })).filter((a) => { const why = addressProblem(a); if (why) warnings.push(`project.reach: ${why}`); return !why; });
}
const reachOut = ({ hosts, stop, newOn }) => ({ addresses: hosts.map(({ host, port, note }) => ({ host, ...(port && { port: Number(port) }), ...(note && { note }) })), gotPast: stop ? 'stop' : 'report', newRuns: newOn });
// What a task or pipeline is for, and its tags
function applyTags(x, c) { if (c.label !== undefined) x.label = String(c.label); if (c.tags !== undefined) x.tags = parseTags([].concat(c.tags).join(',')); }
const tagsOut = (x) => ({ ...(x.label && { label: x.label }), ...(x.tags?.length && { tags: [...x.tags] }) });
function applyPipelines(p, cfg, base, count, warnings) {
  for (const c of cfg.pipelines || []) {
    if (!c.name) { warnings.push('A pipeline without a name was skipped'); continue; }
    let pl = p.pipelines.find((x) => x.name === c.name);
    if (!pl) { pl = newPipeline({ name: c.name }); p.pipelines.push(pl); count('pipelines'); }
    applyTags(pl, c);
    if (!c.steps) continue;
    const known = c.steps.filter((x) => { const ok = Object.hasOwn(STEP_KINDS, x.type); if (!ok) warnings.push(`Pipeline "${c.name}": unknown step type "${x.type}"`); return ok; });
    // A limit that the file doesn't mention stays on a step that runs the same thing.
    const had = pl.steps, same = (s, x) => s.kind === x.type && (s.file ?? s.command) === (x.file ?? x.command);
    pl.steps = known.map((x) => {
      const from = normalStep(x), s = limitNew(p, newStep(x.type));
      if ('onlyListed' in s) s.onlyListed = !!(x.onlyListed ?? had.find((y) => same(y, x))?.onlyListed ?? s.onlyListed);
      for (const { key, own, list } of stepFields(x.type)) {
        if (from[key] === undefined || key === 'until' || key === 'onlyListed') continue;
        if (list) { s[own] = list(p).find((y) => y.name === from[key])?.id || 'missing'; if (s[own] === 'missing') warnings.push(`Pipeline "${c.name}": no ${key} "${from[key]}"`); } else s[own] = key === 'env' ? from[key].join('\n') : key === 'totals' ? from[key].map(totalIn) : from[key];
      }
      return s;
    });
    known.forEach((x, i) => { const s = pl.steps[i], u = untilStep(pl.steps, x.until); if (s.kind !== 'logs' || !x.until) return; if (u) s.until = u.id; else warnings.push(`Pipeline "${c.name}": no step "${x.until}" to watch until`); });
  }
}

// A file's conditions. One that can't be used stays, and is named, so its line or response doesn't start applying to every request.
function fakeWhen(list, path, where, warnings) {
  const when = (Array.isArray(list) ? list : []).map((c) => ({ from: String(c.from ?? ''), name: String(c.name ?? ''), op: String(c.op ?? 'is'), value: String(c.value ?? '') }));
  const odd = when.find((c) => !FROMS.some(([v]) => v === c.from) || !FAKE_OPS.some(([v]) => v === c.op));
  const why = odd ? `unknown condition "${odd.from} ${odd.op}".` : conditionProblem(when, path);
  if (why) warnings.push(`${where}: ${why} It fits no request until that's changed`);
  return when;
}
const whenOut = (when) => (when?.length ? { when: when.map((c) => ({ from: c.from, ...(c.from !== 'text' && { name: c.name }), op: c.op, ...(comparesValue(c) && { value: c.value }) })) } : {});

function applyFakes(p, cfg, base, count, warnings) {
  const f = p.fakes, specs = new Set([...p.specs.map((s) => s.source.location), ...(cfg.specs || []).map((s) => join(base, typeof s === 'string' ? s : s.location))]);
  for (const c of cfg.fakeServices || []) {
    if (!c.name) { warnings.push('A fake service without a name was skipped'); continue; }
    const where = `Fake service "${c.name}"`;
    let s = f.services.find((x) => x.name === c.name);
    if (!s) { s = newService({ name: c.name }); f.services.push(s); count('fake services'); }
    if (c.port !== undefined) { s.port = portOf(c.port) || ''; if (!s.port) warnings.push(`${where}: "${c.port}" isn't a port, so a free one is chosen`); }
    if (c.spec !== undefined) { s.spec = c.spec ? join(base, c.spec) : ''; if (s.spec && !specs.has(s.spec)) warnings.push(`${where}: the spec "${c.spec}" isn't attached; list it under specs`); }
    if (c.responses) s.routes = c.responses.flatMap((r) => {
      const method = String(r.method || 'GET').toUpperCase(), status = Number(r.status ?? 200);
      if (!METHODS.includes(method) || !r.path || !/^[2-5]\d\d$/.test(status)) { warnings.push(`${where}: a response needs a method, a path and a status from 200 to 599; "${method} ${r.path || ''} ${r.status ?? ''}" was left out`); return []; }
      return [newRoute({ method, path: r.path, status, contentType: r.contentType ?? (r.json !== undefined ? 'application/json' : 'text/plain'), body: r.json !== undefined ? jsonText(r.json) : String(r.body ?? ''), when: fakeWhen(r.when, r.path, `${where}, ${method} ${r.path}`, warnings) })];
    });
  }
  for (const c of cfg.fakeScenarios || []) {
    if (!c.name) { warnings.push('A fake scenario without a name was skipped'); continue; }
    let s = f.scenarios.find((x) => x.name === c.name);
    if (!s) { s = newScenario({ name: c.name }); f.scenarios.push(s); count('fake scenarios'); }
    if (c.rules) s.rules = c.rules.map((r) => {
      const serviceId = f.services.find((x) => x.name === r.service)?.id || '', answer = String(r.answer ?? '');
      if (!serviceId) warnings.push(`Fake scenario "${c.name}": no fake service "${r.service}"`);
      if (!isAnswer(answer)) warnings.push(`Fake scenario "${c.name}": unknown answer "${answer}"; it answers as usual`);
      return newFakeRule({ serviceId, route: r.route || '', answer: isAnswer(answer) ? answer : '', delayMs: ruleNumber('delayMs', r.delayMs ?? 0), percent: ruleNumber('percent', r.percent ?? 100), first: ruleNumber('first', r.first ?? 0), when: fakeWhen(r.when, String(r.route || '').replace(/^\S+ /, ''), `Fake scenario "${c.name}"`, warnings) });
    });
  }
}
const fakesOut = (p, base) => {
  const { services, scenarios } = p.fakes, name = (id) => services.find((s) => s.id === id)?.name;
  return {
    ...(services.length && { fakeServices: services.map((s) => ({ name: s.name, ...(portOf(s.port) && { port: portOf(s.port) }), ...(s.spec && { spec: rel(base, s.spec) }),
      ...(s.routes.length && { responses: s.routes.map((r) => {
        const json = r.contentType === 'application/json' ? parsed(r.body) : undefined;
        return { method: r.method, path: r.path, status: r.status, ...whenOut(r.when), ...(json && typeof json === 'object' ? { json } : { contentType: r.contentType, ...(r.body && { body: r.body }) }) };
      }) }) })) }),
    ...(scenarios.length && { fakeScenarios: scenarios.map((x) => ({ name: x.name, rules: x.rules.filter((r) => name(r.serviceId)).map((r) => ({ service: name(r.serviceId), ...(r.route && { route: r.route }), ...(r.answer && { answer: r.answer }), ...(r.delayMs && { delayMs: r.delayMs }), ...(r.percent !== 100 && { percent: r.percent }), ...(r.first && { first: r.first }), ...whenOut(r.when) })) })) }),
  };
};

// What Local AWS creates, and how it runs. Where the program is stays this computer's own, and a secret's value is never taken from a file.
function applyLocalAws(p, c, count, warnings) {
  const s = localAwsSetup(p.localAws);
  if (['floci', 'moto', 'running'].includes(c.program)) s.kind = c.program; else if (c.program !== undefined) warnings.push(`Local AWS: unknown program "${c.program}"`);
  if (c.port !== undefined) { if (portOf(c.port) >= 1024) s.port = portOf(c.port); else warnings.push(`Local AWS: "${c.port}" isn't a port from 1024 to 65535`); }
  for (const k of ['region', 'address']) if (c[k] !== undefined) s[k] = String(c[k]);
  if (c.keep !== undefined) s.keep = !!c.keep;
  for (const x of c.create || []) {
    const where = `Local AWS, ${x?.kind} "${x?.name ?? ''}"`; if (!isKind(x?.kind)) { warnings.push(`${where}: the kind must be one of ${Object.keys(AWS_KINDS).join(', ')}`); continue; }
    const had = s.items.find((i) => i.kind === x.kind && i.name === x.name), it = newItem(x.kind, { ...had, name: String(x.name ?? '') });
    for (const k of fieldsOf(x.kind)) {
      if (x[k] === undefined) continue;
      if (k === 'file' || k === 'folder') { const f = String(x[k]).trim(); if (f && !isInsideRel(f)) warnings.push(`${where}: "${f}" was left out; files must be inside the code folder (a relative path without "..")`); else it[k] = f; }
      else it[k] = k === 'secure' ? !!x[k] : k === 'tries' ? Math.min(1000, Math.max(1, Math.round(Number(x[k])) || 3)) : k === 'queues' ? columnList(x[k]) : String(x[k]);
    }
    if (x.value !== undefined && (it.kind === 'secret' || it.secure)) { it.value = had?.value || ''; warnings.push(`${where}: its value was ignored; enter a made-up one in the app`); }
    const problem = itemProblem(it, s.items); if (problem) { warnings.push(`${where} was left out. ${problem}`); continue; }
    if (had) Object.assign(had, it); else { s.items.push(it); count('things in Local AWS'); }
  }
  p.localAws = s;
}
function localAwsOut(p, warnings) {
  const s = p.localAws, base = p.codeFolder || '';
  return { program: s.kind, ...(s.kind === 'running' ? { address: s.address } : { port: s.port }), region: s.region, ...(s.keep && { keep: true }), ...(s.items.length && { create: s.items.map((it) => {
    const plain = newItem(it.kind), out = { kind: it.kind, name: it.name }, hidden = it.kind === 'secret' || it.secure;
    for (const k of fieldsOf(it.kind)) if (it[k] !== plain[k] && !(k === 'value' && hidden)) out[k] = k === 'queues' ? splitColumns(it[k]) : k === 'file' || k === 'folder' ? rel(base, it[k]) : it[k];
    if (hidden && it.value) warnings.push(`Local AWS, ${it.kind} "${it.name}": its value was left out`);
    return out;
  }) }) };
}

// What a file says of the app itself
const applyTokenSources = (cfg, count, warnings) => { for (const tc of cfg.tokenSources || []) if (tc.name) applyTokenSource(tc, count); else warnings.push('A token source without a name was skipped'); };
// → the API documents for the Swagger viewer that have to be read
function applyAppParts(cfg, count, warnings) {
  const docs = [];
  if (cfg.todos) applyTodos(cfg.todos, { count, warnings });
  if (cfg.epics) applyEpics(cfg.epics, { count, warnings });
  if (cfg.settings) { applySettings(cfg.settings, { warnings, docs }); count('app settings'); }
  return docs;
}
function applyNotes(cfg, p, count, warnings) {
  for (const nc of cfg.notes || []) {
    if (!nc.title) { warnings.push('A note without a title was skipped'); continue; }
    const projectId = nc.global || !p || p.id === GENERAL ? null : p.id;
    let n = DB.notes.find((x) => x.title === nc.title && x.projectId === projectId);
    if (!n) { n = { id: uid(), title: nc.title, body: '', tags: [], projectId, createdAt: Date.now(), updatedAt: Date.now() }; DB.notes.unshift(n); count('notes'); }
    if (nc.body !== undefined) n.body = nc.body;
    if (nc.tags) n.tags = nc.tags.map((t) => String(t).replace(/^#/, '').toLowerCase());
    n.updatedAt = Date.now();
  }
}
const accountsIn = (cfg) => (cfg.accounts || []).filter((a) => a.label || a.user).map((a) => ({ label: a.label || '', user: a.user || '', env: a.env || '' }));
export const newServers = (cfg, known) => (cfg.settings?.servers || []).filter((x) => x?.url && ['gitlab', 'rally'].includes(x.type) && !known.some((s) => s.kind === x.type && (x.type === 'rally' || s.url.replace(/\/+$/, '').toLowerCase() === String(x.url).trim().replace(/\/+$/, '').toLowerCase())));

// → { project, created: bool, summary: { [what]: n }, specs: [locations to attach], docs: [locations the Swagger viewer has to read],
//     links: [{ id: requestId, operation }] (linkOperations), accounts: [{ label, user, env }] (saved by the
//     caller: they live in the main process), servers: [{ type, url, caFile, proxy }] (the same), settings: bool (app settings changed), warnings: [] }
// project is null for a file that is only about the app itself (APP_PARTS).
// servers: the GitLab and Rally servers there are: [{ id, kind, url }]. codeFolder: the file's folder, for relative paths; adoptCodeFolder: make it the project's code folder if it has none.
const APP_PARTS = new Set(['$schema', 'version', 'settings', 'todos', 'epics', 'tokenSources', 'accounts']);
export const isAppOnly = (cfg) => Object.keys(cfg || {}).some((k) => k === 'settings' || k === 'todos' || k === 'epics') && Object.keys(cfg).every((k) => APP_PARTS.has(k) || (k === 'notes' && cfg.notes.every((n) => n.global)));
export function applyConfig(cfg, { project: target = null, codeFolder = '', adoptCodeFolder = true, servers = [] } = {}) {
  const warnings = [], summary = {}, links = [];
  const count = (k) => { summary[k] = (summary[k] || 0) + 1; };
  if (!cfg || typeof cfg !== 'object') throw new Error('api-client.json must contain a JSON object');
  if (cfg.version !== undefined && cfg.version !== 1) warnings.push(`Unknown version ${cfg.version}; applied as version 1`);
  const pc = cfg.project || {};
  let p = target || (pc.name && DB.projects.find((x) => x.name === pc.name)) || null;
  if (!p && isAppOnly(cfg)) { applyTokenSources(cfg, count, warnings); applyNotes(cfg, null, count, warnings); const docs = applyAppParts(cfg, count, warnings); return { docs, project: null, created: false, summary, specs: [], links, accounts: accountsIn(cfg), servers: newServers(cfg, servers), settings: !!cfg.settings, warnings }; }
  const created = !p;
  if (!p) { p = addProject(pc.name || 'New project'); count('project'); }
  if (adoptCodeFolder && codeFolder && !p.codeFolder) p.codeFolder = codeFolder;
  const base = adoptCodeFolder ? p.codeFolder || codeFolder : codeFolder || p.codeFolder;

  applyTokenSources(cfg, count, warnings); // token sources first: requests, folders and the project refer to them by name

  const auth = authFrom(pc.auth); if (auth) p.auth = auth;
  if (pc.correlation !== undefined) p.correlation = !!pc.correlation;
  if (pc.traceUrl !== undefined) p.traceUrl = pc.traceUrl;
  if (pc.scripts) p.scripts = { pre: pc.scripts.pre || '', post: pc.scripts.post || '' };
  const repoDirOk = pc.repoDir === undefined || pc.repoDir === '' || safeRepoSubdir(pc.repoDir);
  if (!repoDirOk) warnings.push(`project.repoDir "${pc.repoDir}" was ignored: it must be a folder inside the code folder (no absolute path, no "..")`);
  if ((pc.repoDir !== undefined && repoDirOk) || pc.repoSync !== undefined) p.repo = { ...(p.repo || {}), ...(pc.repoDir !== undefined && repoDirOk && { dir: pc.repoDir }), ...(pc.repoSync !== undefined && { auto: !!pc.repoSync }) };
  if (pc.actuatorBase !== undefined) p.actuatorBase = pc.actuatorBase;
  if (pc.aws) { for (const k of [...AWS_KEYS, ...AWS_LOCAL]) if (pc.aws[k] !== undefined) p.aws[k] = String(pc.aws[k]); for (const k of AWS_LISTS) if (Array.isArray(pc.aws[k])) p.aws[k] = [...new Set(pc.aws[k].map(String).filter(Boolean).map((x) => (k !== 's3Places' ? x : x.replace(/^s3:\/\//, '').replace(/\/?$/, '/'))))]; if (pc.aws.profile) p.aws.source = 'profile'; if (AWS_SIGN_INS.includes(pc.aws.signIn)) p.aws.source = pc.aws.signIn; }
  if (pc.reach) {
    const { addresses, gotPast, newRuns } = pc.reach, now = reachOf(p);
    p.reach = { ...now, ...(addresses && { hosts: reachIn(addresses, warnings) }), ...(gotPast !== undefined && { stop: gotPast !== 'report' }), ...(newRuns !== undefined && { newOn: !!newRuns }) };
  }
  if (pc.logWatch) {
    const w = pc.logWatch;
    p.logWatch = { ...LOG_WATCH_DEFAULTS, ...p.logWatch, ...pick(w, ['levels', 'notify']), ...(w.patterns !== undefined && { patterns: Array.isArray(w.patterns) ? w.patterns.join(', ') : w.patterns }) };
  }

  for (const e of cfg.environments || []) {
    if (!e.name) { warnings.push('An environment without a name was skipped'); continue; }
    let env = p.envs.find((x) => x.name === e.name);
    if (!env) { env = addEnv(p, e.name); count('environments'); }
    for (const [k, v] of Object.entries(e.variables || {})) {
      const secret = v && typeof v === 'object' && v.secret;
      const value = secret ? null : v && typeof v === 'object' ? String(v.value ?? '') : String(v);
      const on = !(v && typeof v === 'object' && v.enabled === false);
      const row = env.vars.find((x) => x.k === k);
      if (row) { if (value !== null) row.v = value; row.on = on; if (secret) row.secret = true; }
      else { env.vars.push({ k, v: value ?? '', on, ...(secret && { secret: true }) }); count('variables'); }
    }
    for (const [label, url] of Object.entries(e.loginUrls || {})) {
      env.loginUrls ||= [];
      const row = env.loginUrls.find((x) => x.k === label);
      if (row) row.v = url; else env.loginUrls.push({ k: label, v: url, on: true });
    }
    if (e.network) {
      const { passphrase: _never, ...net } = e.network; // a certificate passphrase is entered in the app
      env.network = { ...NETWORK_DEFAULTS, ...env.network, ...net, ...['caFile', 'certFile', 'keyFile', 'pfxFile'].reduce((o, k) => (net[k] ? { ...o, [k]: join(base, net[k]) } : o), {}) };
    }
    if (e.active) p.activeEnv = env.id;
  }
  if (!p.activeEnv && p.envs.length) p.activeEnv = p.envs[0].id;

  const byPath = new Map(); // "Folder/Name" and "Name" → request id (for features)
  const putRequests = (list, f) => {
    for (const c of list || []) {
      if (!c.name) { warnings.push('A request without a name was skipped'); continue; }
      const container = f || p;
      let r = container.requests.find((x) => x.name === c.name);
      if (!r) { r = addRequest(p, f, newReq({ name: c.name })); count('requests'); } else count('requests updated');
      applyRequest(r, c, base, warnings);
      if (c.operation) links.push({ id: r.id, operation: c.operation });
      byPath.set(f ? `${f.name}/${c.name}` : c.name, r.id);
      if (!byPath.has(c.name)) byPath.set(c.name, r.id);
    }
  };
  for (const fc of cfg.folders || []) {
    if (!fc.name) { warnings.push('A folder without a name was skipped'); continue; }
    let f = p.folders.find((x) => x.name === fc.name);
    if (!f) { f = addFolder(p, fc.name); count('folders'); }
    const fa = authFrom(fc.auth); if (fa) f.auth = fa;
    putRequests(fc.requests, f);
  }
  putRequests(cfg.requests, null);
  // Requests already in the project can be referenced by features too.
  for (const r of p.requests) if (!byPath.has(r.name)) byPath.set(r.name, r.id);
  for (const f of p.folders) for (const r of f.requests) { if (!byPath.has(`${f.name}/${r.name}`)) byPath.set(`${f.name}/${r.name}`, r.id); if (!byPath.has(r.name)) byPath.set(r.name, r.id); }

  for (const fc of cfg.features || []) {
    if (!fc.name) continue;
    let feat = DB.features.find((x) => x.name === fc.name);
    if (!feat) { feat = addFeature(fc.name); count('features'); }
    if (fc.notes !== undefined) feat.notes = fc.notes;
    if (fc.branch !== undefined) feat.branch = fc.branch;
    if (fc.done !== undefined) feat.done = !!fc.done;
    for (const ref of fc.requests || []) {
      const id = byPath.get(ref);
      if (id) addToFeature(feat.id, id); else warnings.push(`Feature "${fc.name}": no request "${ref}"`);
    }
  }

  applyDatabases(p, cfg, base, count, warnings);
  applyFakes(p, cfg, base, count, warnings);
  if (pc.timeline) {
    const { databaseZone, logZone, queries } = pc.timeline, zone = (z) => (z === 'utc' ? 'utc' : 'local');
    if (databaseZone !== undefined) p.timeline.databaseZone = zone(databaseZone);
    if (logZone !== undefined) p.timeline.logZone = zone(logZone);
    if (queries) p.timeline.queries = queries.map((c) => {
      const queryId = p.queries.find((q) => q.name === c.query)?.id || '';
      if (!queryId) warnings.push(`project.timeline: no query "${c.query}"`);
      return newTimelineQuery({ queryId, time: c.time || '', title: c.title || '' });
    });
  }
  if (pc.logScan) { // after the queries it names
    const { packages, idPattern, query } = pc.logScan, q = p.queries.find((x) => x.name === query);
    p.logScan = { ...LOG_SCAN_DEFAULTS, ...p.logScan, ...(packages !== undefined && { packages: [].concat(packages).join(', ') }), ...(idPattern !== undefined && { idPattern: String(idPattern) }), ...(query !== undefined && { queryId: q?.id || '' }) };
    if (query && !q) warnings.push(`project.logScan: no query "${query}"`);
  }
  for (const c of [].concat(pc.jobCauses || [])) { // the code folder is each computer's own
    const { job, idPattern, query, changed, findBy, buildNumber, buildPattern, codeFolder: folder } = c, q = p.queries.find((x) => x.name === query); if (!job) continue;
    saveFor(p, String(job), { ...JOB_FIELDS, ...savedFor(p, String(job)), ...(idPattern !== undefined && { idPattern }), ...(query !== undefined && { queryId: q?.id || '' }), ...(changed !== undefined && { changed }), ...(FIND_BY.some(([v]) => v === findBy) && { findBy }), ...(BUILD_KINDS.some(([v]) => v === buildNumber) && { buildKind: buildNumber }), ...(buildPattern !== undefined && { buildPattern: String(buildPattern) }), ...(folder !== undefined && { folder: String(folder) }) });
    if (query && !q) warnings.push(`project.jobCauses: no query "${query}"`);
  }

  if (cfg.localAws && typeof cfg.localAws === 'object') applyLocalAws(p, cfg.localAws, count, warnings);
  for (const tc of cfg.tasks || []) {
    if (!tc.name) continue;
    let t = p.tasks.find((x) => x.name === tc.name);
    if (!t) { t = limitNew(p, newTask({ name: tc.name })); p.tasks.push(t); count('tasks'); }
    applyTags(t, tc);
    for (const k of ['command', 'cwd', 'javaHome', 'profile', 'jvmOpts', 'mavenSettings', 'readyLog', 'readyUrl']) if (tc[k] !== undefined) t[k] = tc[k];
    if (tc.waitForReady !== undefined) t.waitForReady = !!tc.waitForReady;
    if (tc.localAws !== undefined) t.localAws = !!tc.localAws;
    if (tc.preflight !== undefined) {
      const check = p.preflights.find((x) => x.name === tc.preflight);
      if (tc.preflight && !check) warnings.push(`Task "${tc.name}": no preflight check "${tc.preflight}", so it can't start until one is chosen`);
      t.preflight = tc.preflight ? check?.id || 'missing' : '';
    }
    if (tc.totals !== undefined) t.totals = [].concat(tc.totals || []).map(totalIn);
    if (tc.onlyListed !== undefined) t.onlyListed = !!tc.onlyListed;
    if (tc.record !== undefined) t.record = !!tc.record;
    if (tc.snapshots !== undefined) {
      const set = p.dbSnapshots.find((x) => x.name === tc.snapshots);
      if (tc.snapshots && !set) warnings.push(`Task "${tc.name}": no snapshot set "${tc.snapshots}", so its recorded runs can't start until one is chosen`);
      t.snapshots = tc.snapshots ? set?.id || 'missing' : '';
    }
    if (tc.env) t.env = rows(tc.env);
  }
  for (const lc of cfg.logSources || []) {
    if (!lc.name) continue;
    let s = p.logSources.find((x) => x.name === lc.name);
    if (!s) { s = newLogSource({ name: lc.name, type: lc.type || 'file' }); p.logSources.push(s); count('log sources'); }
    Object.assign(s, sourceParts(s));
    for (const k of ['type', 'command']) if (lc[k] !== undefined) s[k] = lc[k];
    if (lc.path !== undefined) s.path = join(base, lc.path);
    for (const [key, field] of Object.entries(LOG_TYPES)) if (lc[key]) s[field] = { ...s[field], ...Object.fromEntries(Object.entries(lc[key]).map(([k, v]) => [k, String(v)])) };
    if (lc.ssh?.identityFile) s.ssh.identityFile = lc.ssh.identityFile; // ~ and absolute paths stay as written
  }

  applyPipelines(p, cfg, base, count, warnings); // after all that its steps name

  applyRepeats(p, cfg.tasks || [], warnings);
  applySchedules(p, cfg.schedules || [], warnings);
  applyAlerts(p, cfg.alerts || [], { servers, count, warnings });
  applyProjectParts(p, pc, { base, servers, warnings });
  applyNotes(cfg, p, count, warnings);
  const docs = applyAppParts(cfg, count, warnings);

  // Last, as cookies without a site need the project's requests to tell which it is.
  if (typeof pc.cookies === 'string') { p.cookies = pc.cookies; adoptCookies(p); if (p.cookies) warnings.push('project.cookies doesn\'t say which site it is for, so it isn\'t sent yet: write { "api.example.com": "a=1" }, or choose the site in Project → Cookies…'); }
  else for (const [site, text] of Object.entries(pc.cookies || {})) if (!assignCookies(p, site, text)) warnings.push(`project.cookies: "${site}" isn't a site, such as api.example.com`);

  const specs = (cfg.specs || []).map((s) => join(base, typeof s === 'string' ? s : s.location)).filter((loc) => !p.specs.some((x) => x.source.location === loc));
  return { project: p, created, summary, specs, docs, links, accounts: accountsIn(cfg), servers: newServers(cfg, servers), settings: !!cfg.settings, warnings };
}

// What applying cfg would change that runs code on this computer or weakens TLS: task and log-source
// commands, scripts, certificate checks, CAs and proxies. Applying replaces these on entries matched by
// name, so the caller shows them before a file from the code folder (a git pull, a teammate's PR) is applied.
// Same options as applyConfig; nothing is changed. → [{ what, name, field, before, after }] ('' = not set)
export function riskyChanges(cfg, { project: target = null, codeFolder = '', adoptCodeFolder = true, servers = [] } = {}) {
  if (!cfg || typeof cfg !== 'object') return [];
  const out = [];
  const pc = cfg.project || {};
  const p = target || (pc.name && DB.projects.find((x) => x.name === pc.name)) || null;
  const pName = p?.name || pc.name || 'New project';
  const base = adoptCodeFolder ? p?.codeFolder || codeFolder : codeFolder || p?.codeFolder;
  const text = (v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  const diff = (what, name, field, before, after) => { if (after !== undefined && text(after) !== text(before)) out.push({ what, name, field, before: text(before), after: text(after) }); };
  const flag = (what, name, field, before, after) => { if (after !== undefined && !!after !== !!before) out.push({ what, name, field, before: String(!!before), after: String(!!after) }); };
  const scripts = (what, name, old, c) => { if (c) for (const k of ['pre', 'post']) diff(what, name, `${k}-script`, old?.[k] || '', c[k] || ''); };
  const envText = (list) => (list || []).filter((x) => x.k).map((x) => `${x.k}=${x.v}${x.on === false ? ' (off)' : ''}`).join('\n');

  scripts('Project', pName, p?.scripts, pc.scripts);
  const requests = (list, f, label) => {
    for (const c of list || []) if (c.name) scripts('Request', label ? `${label}/${c.name}` : c.name, (f || (label ? null : p))?.requests.find((x) => x.name === c.name)?.scripts, c.scripts);
  };
  for (const fc of cfg.folders || []) if (fc.name) requests(fc.requests, p?.folders.find((x) => x.name === fc.name), fc.name);
  requests(cfg.requests, null, '');

  for (const e of cfg.environments || []) {
    if (!e.name || !e.network) continue;
    const old = { ...NETWORK_DEFAULTS, ...p?.envs.find((x) => x.name === e.name)?.network };
    flag('Environment', e.name, 'ignore certificate errors', old.insecure, e.network.insecure);
    diff('Environment', e.name, 'proxy', old.proxy, e.network.proxy);
    diff('Environment', e.name, 'CA file', old.caFile, e.network.caFile && join(base, e.network.caFile));
  }
  // What limited runs can connect to
  const reach = cfg.project?.reach, hostsText = (list) => list.map((a) => `${a.host}${a.port ? `:${a.port}` : ''}`).join('\n');
  if (reach) {
    const was = reachOf(p || {}), name = cfg.project.name || p?.name || '';
    if (reach.addresses) diff('Project', name, 'what runs may reach', hostsText(was.hosts), hostsText(reachIn(reach.addresses)));
    if (reach.gotPast !== undefined) flag('Project', name, 'go on when a connection gets past the list', !was.stop, reach.gotPast === 'report');
    if (reach.newRuns !== undefined) flag('Project', name, 'new runs can reach any address', !!p?.reach && !was.newOn, !reach.newRuns);
  }
  // Whose AWS sign-in on this computer is used
  if (cfg.project?.aws?.profile) diff('Project', cfg.project.name || p?.name || '', 'AWS profile', p?.aws.profile, String(cfg.project.aws.profile));
  for (const tc of cfg.tasks || []) {
    if (!tc.name) continue;
    const t = p?.tasks.find((x) => x.name === tc.name);
    for (const k of ['command', 'cwd', 'javaHome', 'jvmOpts', 'mavenSettings']) diff('Task', tc.name, k, t?.[k], tc[k]);
    if (tc.env) diff('Task', tc.name, 'env', envText(t?.env), envText(rows(tc.env)));
  }
  // Where a connection goes and what prints its password; and anything that decides whether a guarded task may start.
  for (const c of cfg.databases || []) {
    if (!c.name) continue;
    const d = p?.databases.find((x) => x.name === c.name);
    for (const k of DATABASE_FIELDS) diff('Database', c.name, k, d?.[k], c[k] === undefined ? undefined : k === 'caFile' ? join(base, c[k]) : String(c[k]));
  }
  for (const c of cfg.queries || []) {
    if (!c.name) continue;
    const q = p?.queries.find((x) => x.name === c.name);
    if (c.sql !== undefined) diff('Query', c.name, 'sql', q?.sql, sqlText(c.sql));
    if (c.file !== undefined) diff('Query', c.name, 'file', q?.file, c.file && join(base, c.file));
    if (c.schemas) diff('Query', c.name, 'schemas', JSON.stringify(q?.schemas || {}), JSON.stringify(c.schemas));
  }
  for (const c of cfg.preflights || []) {
    if (!c.name) continue;
    const f = p?.preflights.find((x) => x.name === c.name);
    if (c.database !== undefined) diff('Preflight check', c.name, 'database', p?.databases.find((x) => x.id === f?.databaseId)?.name, c.database);
    if (c.queue !== undefined) diff('Preflight check', c.name, 'job queue', f?.queue, String(c.queue));
    if (c.jobDefinition !== undefined) diff('Preflight check', c.name, 'job definition', f?.definition, String(c.jobDefinition));
    if (c.rules) diff('Preflight check', c.name, 'rules', f ? JSON.stringify(f.rules.map((r) => ruleOut(p, r)), null, 1) : '', JSON.stringify(c.rules.map((r) => normalRule(r)), null, 1));
  }
  // An added ignored column would hide a change.
  for (const c of cfg.dbSnapshots || []) {
    if (!c.name) continue;
    const s = p?.dbSnapshots.find((x) => x.name === c.name);
    if (c.database !== undefined) diff('Snapshot set', c.name, 'database', p?.databases.find((x) => x.id === s?.databaseId)?.name, c.database);
    if (c.queries) diff('Snapshot set', c.name, 'queries', s ? JSON.stringify(s.queries.map((x) => snapshotQueryOut(p, x)), null, 1) : '', JSON.stringify(c.queries.map(normalSnapshotQuery), null, 1));
  }
  // Which files are read, and which database they are compared with.
  for (const c of cfg.changelogs || []) {
    if (!c.name) continue;
    const x = p?.changelogs.find((y) => y.name === c.name);
    if (c.database !== undefined) diff('Liquibase changelog', c.name, 'database', p?.databases.find((y) => y.id === x?.databaseId)?.name, c.database);
    if (c.file !== undefined) diff('Liquibase changelog', c.name, 'file', x?.file, c.file && join(base, c.file));
  }
  // Which databases are read, and what is left out of the answer.
  for (const c of cfg.schemaComparisons || []) {
    if (!c.name) continue;
    const x = p?.schemaComparisons.find((y) => y.name === c.name), nameIn = (list, id) => list?.find((y) => y.id === id)?.name;
    if (c.database !== undefined) diff('Schema comparison', c.name, 'database', nameIn(p?.databases, x?.databaseId), c.database);
    if (c.against !== undefined) diff('Schema comparison', c.name, 'against', nameIn(p?.databases, x?.otherId), c.against);
    if (c.ignore !== undefined) diff('Schema comparison', c.name, 'ignore', x?.ignore, columnList(c.ignore));
  }
  for (const c of cfg.permissionChecks || []) {
    if (!c.name) continue;
    const x = p?.permissionChecks.find((y) => y.name === c.name);
    if (c.environments) diff('Permissions check', c.name, 'environments', x ? JSON.stringify(permissionSidesOut(p, x), null, 1) : '', JSON.stringify(c.environments.map((e) => ({ database: e.database || '', ...(e.role && { role: String(e.role) }) })), null, 1));
    if (c.ignore !== undefined) diff('Permissions check', c.name, 'ignore', x?.ignore, columnList(c.ignore));
  }
  for (const tc of cfg.tasks || []) {
    if (tc.name && tc.preflight !== undefined) diff('Task', tc.name, 'preflight', p?.preflights.find((x) => x.id === p.tasks.find((t) => t.name === tc.name)?.preflight)?.name, tc.preflight);
    if (!tc.name) continue;
    const t = p?.tasks.find((x) => x.name === tc.name);
    if (tc.totals !== undefined) diff('Task', tc.name, 'totals', t?.totals?.length ? JSON.stringify(totalsOut(t.totals), null, 1) : '', normalTotals(tc.totals).length ? JSON.stringify(normalTotals(tc.totals), null, 1) : '');
    if (tc.onlyListed !== undefined) flag('Task', tc.name, 'can reach any address', t ? !t.onlyListed : !p?.reach?.newOn, !tc.onlyListed);
    if (tc.record !== undefined) flag('Task', tc.name, 'record runs', t?.record, tc.record);
    if (tc.localAws !== undefined) flag('Task', tc.name, 'use Local AWS', t?.localAws, tc.localAws); // without it, its calls go to the real AWS
    if (tc.snapshots !== undefined) diff('Task', tc.name, 'snapshots', p?.dbSnapshots.find((x) => x.id === t?.snapshots)?.name, tc.snapshots);
  }
  for (const lc of cfg.logSources || []) {
    if (!lc.name) continue;
    const s = p?.logSources.find((x) => x.name === lc.name);
    for (const k of ['type', 'command']) diff('Log source', lc.name, k, s?.[k], lc[k]);
    for (const [key, field] of Object.entries(LOG_TYPES)) {
      if (lc[key]) diff('Log source', lc.name, key, s?.[field], { ...s?.[field], ...Object.fromEntries(Object.entries(lc[key]).map(([k, v]) => [k, String(v)])) });
    }
  }
  // Its steps run scripts and commands.
  for (const c of cfg.pipelines || []) {
    if (!c.name || !c.steps) continue;
    const pl = p?.pipelines.find((x) => x.name === c.name);
    diff('Pipeline', c.name, 'steps', pl ? JSON.stringify(pl.steps.map((s) => stepOut(p, s, pl.steps)), null, 1) : '', JSON.stringify(c.steps.map(normalStep), null, 1));
  }
  riskyParts(cfg, p, diff);
  for (const x of cfg.settings?.servers || []) if (x?.url && !servers.some((y) => y.url === x.url)) diff('App settings', x.type === 'rally' ? 'Rally' : 'GitLab', 'server', '', x.url);
  const proxy = cfg.settings?.proxy;
  if (proxy) for (const k of ['insecureUpstream', 'decryptHttps']) flag('App settings', 'proxy', k, DB.settings.proxy?.[k], proxy[k]);
  return out;
}

// Links requests to spec operations by "METHOD /path" key or operationId. analysisOf(specId) → the
// analyzed spec (openapi/registry.js specAnalysis). → warnings for operations no attached spec has.
export function linkOperations(p, links, analysisOf) {
  const warnings = [];
  for (const { id, operation } of links) {
    const r = allRequests(p).find((x) => x.id === id); if (!r) continue;
    const key = String(operation).trim().replace(/^(\w+)\s+/, (_m, verb) => verb.toUpperCase() + ' ');
    let hit = null;
    for (const meta of p.specs) {
      const a = analysisOf(meta.id); if (!a) continue;
      const op = a.byKey.get(key) || a.operations.find((o) => o.operationId === operation);
      if (op) { hit = { specId: meta.id, opKey: op.key }; break; }
    }
    if (hit) r.spec = hit; else warnings.push(`Request "${r.name}": no operation "${operation}" in the attached specs`);
  }
  return warnings;
}

// ---- Export: a project's setup as api-client.json

const objOf = (list, { keepDisabled = true } = {}) => {
  const out = {};
  for (const r of list || []) if (r.k && (r.on !== false || keepDisabled)) out[r.k] = r.on === false ? { value: r.v, enabled: false } : r.v;
  return out;
};
const parsed = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
const isVarRef = (s) => !s || /^\s*\{\{[^}]+\}\}\s*$/.test(s);

// Auth without literal secrets: a token, password or key that isn't a {{variable}} becomes "".
function authOut(a, warnings, where) {
  if (!a || a.type === 'inherit') return undefined;
  if (a.type === 'none') return 'none';
  if (a.type === 'token') return { type: 'token', source: DB.tokenSources.find((t) => t.id === a.sourceId)?.name || '' };
  const { auth, dropped } = withoutSecrets(a, isVarRef), always = { bearer: ['token'], basic: ['user', 'pass'] }[a.type] || [];
  for (const what of dropped) warnings.push(`${where}: a literal ${a.type === 'bearer' ? 'bearer token' : what} was left out; use {{variable}}`);
  return { type: a.type, ...Object.fromEntries((AUTH_FIELDS[a.type] || []).filter((f) => auth[f.key] || always.includes(f.key)).map((f) => [f.key, auth[f.key] || ''])) };
}

// A subscription's connection parameters: values that look like credentials are left out unless they use a {{variable}}.
function paramsOut(text, warnings, where) {
  if (parsed(text) === undefined) return text;
  return JSON.parse(text, (k, v) => {
    if (typeof v !== 'string' || !v || v.includes('{{') || !/auth|token|secret|passw|key|cookie/i.test(k)) return v;
    warnings.push(`${where}: a literal ${k} in the connection parameters was left out; use {{variable}}`);
    return '';
  });
}

// A body file for the export: relative to the code folder; one outside it is written as is, with a warning
// (teammates won't have it, and applying the file elsewhere leaves it out).
function fileOut(file, base, warnings, name) {
  const out = rel(base, file || '');
  if (out && !isInsideRel(out)) warnings.push(`Request "${name}": the file ${out} is outside the code folder, so it won't apply on other computers`);
  return out || '';
}
function multipartOut(form, base, warnings, name) {
  const list = form.filter((x) => x.k);
  const one = (x) => (x.file
    ? { file: fileOut(x.v, base, warnings, name), ...(x.type && { type: x.type }), ...(x.on === false && { enabled: false }) }
    : x.on === false ? { value: x.v, enabled: false } : x.v);
  // A list when names repeat (several files under one name); else the shorter { name: … } form.
  if (new Set(list.map((x) => x.k)).size < list.length) return list.map((x) => { const v = one(x); return { name: x.k, ...(typeof v === 'object' ? v : { value: v }) }; });
  return Object.fromEntries(list.map((x) => [x.k, one(x)]));
}

function requestOut(r, base, warnings) {
  const c = { name: r.name };
  if (r.kind) c.kind = r.kind;
  if (r.method && r.method !== 'GET' && !['graphql', 'grpc', 'ws'].includes(r.kind)) c.method = r.method;
  c.url = r.url || '';
  if (r.headers?.some((h) => h.k)) c.headers = objOf(r.headers);
  if (r.kind === 'grpc') {
    c.grpc = { proto: rel(base, r.grpc?.protoFile || ''), service: r.grpc?.service || '', method: r.grpc?.method || '' };
    const dirs = String(r.grpc?.includeDirs || '').split(',').map((d) => d.trim()).filter(Boolean);
    if (dirs.length) c.grpc.includeDirs = dirs.map((d) => rel(base, d));
    if (r.body?.text) c.grpc.message = parsed(r.body.text) ?? r.body.text;
  } else if (r.body?.type === 'json' && r.body.text) c.json = parsed(r.body.text) ?? r.body.text;
  else if (r.body?.type === 'raw' && r.body.text) c.body = r.body.text;
  else if (r.body?.type === 'form' && r.body.form?.some((x) => x.k)) c.body = { type: 'form', fields: Object.fromEntries(r.body.form.filter((x) => x.k && x.on !== false && !x.file).map((x) => [x.k, x.v])) };
  else if (r.body?.type === 'multipart' && r.body.form?.some((x) => x.k)) c.body = { type: 'multipart', fields: multipartOut(r.body.form, base, warnings, r.name) };
  else if (r.body?.type === 'binary') c.body = { type: 'binary', file: fileOut(r.body.file, base, warnings, r.name) };
  const auth = authOut(r.auth, warnings, `Request "${r.name}"`); if (auth) c.auth = auth;
  if (r.assertions?.length) c.assertions = [...r.assertions];
  if (r.chain?.some((x) => x.k)) c.extract = Object.fromEntries(r.chain.filter((x) => x.k && x.on !== false).map((x) => [x.k, x.v]));
  if (r.scripts?.pre || r.scripts?.post) c.scripts = { ...(r.scripts.pre && { pre: r.scripts.pre }), ...(r.scripts.post && { post: r.scripts.post }) };
  if (r.options?.timeoutSec !== undefined && r.options.timeoutSec !== DEFAULT_OPTIONS.timeoutSec) c.timeoutSec = r.options.timeoutSec;
  if (r.options?.followRedirects !== undefined && r.options.followRedirects !== DEFAULT_OPTIONS.followRedirects) c.followRedirects = r.options.followRedirects;
  if (r.kind === 'graphql' && r.graphql) c.graphql = { query: r.graphql.query || '', ...(r.graphql.variables && { variables: parsed(r.graphql.variables) ?? r.graphql.variables }) };
  const sub = c.graphql && r.graphql.subscription;
  if (sub && (sub.over === 'sse' || sub.url || sub.params)) c.graphql.subscription = { over: sub.over, ...(sub.url && { url: sub.url }), ...(sub.params && { connectionParams: paramsOut(sub.params, warnings, `Request "${r.name}"`) }) };
  if (r.kind === 'ws' && r.ws?.message) c.ws = { message: parsed(r.ws.message) ?? r.ws.message };
  if (r.spec?.opKey) c.operation = r.spec.opKey;
  if (r.snapshot) {
    const body = parsed(r.snapshot.body);
    c.snapshot = { status: r.snapshot.status, ...(body !== undefined ? { json: body } : { body: r.snapshot.body }), ...(r.snapshot.ignore?.length && { ignore: [...r.snapshot.ignore] }) };
  }
  return c;
}

function tokenSourceOut(t, warnings) {
  if (t.kind === 'browser') {
    const signIn = Object.fromEntries(SIGN_IN_KEYS.filter((k) => t.oauth[k] !== OAUTH_DEFAULTS[k]).map((k) => [k, t.oauth[k]]));
    if (!isVarRef(signIn.clientSecret)) { delete signIn.clientSecret; warnings.push(`Token source "${t.name}": a literal client secret was left out; use {{variable}}`); }
    if (t.oauth.params.some((x) => x.k)) signIn.params = objOf(t.oauth.params);
    return { name: t.name, url: t.url, tokenPath: t.tokenPath, signIn };
  }
  const s = { name: t.name, method: t.method, url: t.url, tokenPath: t.tokenPath };
  if (t.headers?.some((h) => h.k)) s.headers = objOf(t.headers);
  if (t.body?.type === 'form') s.body = { type: 'form', fields: Object.fromEntries(t.body.form.filter((x) => x.k).map((x) => [x.k, x.v])) };
  else if (t.body?.type === 'json' && t.body.text) s.json = parsed(t.body.text) ?? t.body.text;
  else if (t.body?.text) s.body = t.body.text;
  return s;
}
// p → { config: api-client.json object, warnings }. Secret values never leave: secret variables become
// { "secret": true }, literal tokens and passwords are blanked, and the cookie jar and certificate
// passphrases are left out. accounts: the Session toolbar's test accounts (main/accounts.js public list).
// settings: include the app settings a project file may set.
// local: also what is this computer's own, for the page that shows it here (setupjson.js).
export function exportConfig(p, { accounts = [], settings = false, servers = [], local = false } = {}) {
  const warnings = [], base = p.codeFolder || '';
  const cfg = { version: 1 };
  const proj = { name: p.name };
  const pa = authOut(p.auth, warnings, 'Project'); if (pa && pa !== 'none') proj.auth = pa;
  if (p.correlation === false) proj.correlation = false;
  if (p.traceUrl) proj.traceUrl = p.traceUrl;
  if (p.scripts?.pre || p.scripts?.post) proj.scripts = { ...(p.scripts.pre && { pre: p.scripts.pre }), ...(p.scripts.post && { post: p.scripts.post }) };
  if (p.repo?.dir) proj.repoDir = p.repo.dir;
  if (p.repo?.auto !== undefined) proj.repoSync = !!p.repo.auto;
  if (p.actuatorBase) proj.actuatorBase = p.actuatorBase;
  const aws = Object.fromEntries(AWS_KEYS.filter((k) => p.aws[k] && (k !== 'profile' || p.aws.source === 'profile')).map((k) => [k, p.aws[k]]));
  if (local) { for (const k of AWS_LOCAL) if (p.aws[k]) aws[k] = k === 'proxy' ? withoutLogin(p.aws[k]) : p.aws[k]; if (p.aws.source && !(p.aws.source === 'profile' && p.aws.profile)) aws.signIn = p.aws.source; if (p.codeFolder) proj.codeFolder = p.codeFolder; }
  for (const k of AWS_LISTS) if (p.aws[k].length) aws[k] = [...p.aws[k]];
  if (Object.keys(aws).length) proj.aws = aws;
  if (p.reach) proj.reach = reachOut(p.reach);
  if (p.logWatch) proj.logWatch = { levels: p.logWatch.levels !== false, notify: p.logWatch.notify !== false, patterns: String(p.logWatch.patterns || '').split(',').map((x) => x.trim()).filter(Boolean) };
  const scan = { ...LOG_SCAN_DEFAULTS, ...p.logScan }, lookUp = p.queries.find((q) => q.id === scan.queryId);
  if (scan.packages || scan.idPattern || lookUp) proj.logScan = { ...(scan.packages && { packages: splitList(scan.packages) }), ...(scan.idPattern && { idPattern: scan.idPattern }), ...(lookUp && { query: lookUp.name }) };
  const jobs = p.jobCauses.map((x) => { const q = p.queries.find((y) => y.id === x.queryId); return { job: x.job, ...(x.idPattern && { idPattern: x.idPattern }), ...(q && { query: q.name }), ...(x.changed && { changed: x.changed }), ...(x.findBy !== 'tag' && { findBy: x.findBy }), ...(x.findBy === 'build' && x.buildKind && x.buildKind !== 'iid' && { buildNumber: x.buildKind }), ...(x.findBy === 'build' && x.buildPattern && { buildPattern: x.buildPattern }), ...(local && x.folder && { codeFolder: x.folder }) }; }).filter((x) => Object.keys(x).length > 1);
  if (jobs.length) proj.jobCauses = jobs;
  const tl = p.timeline, tq = tl.queries.flatMap((x) => { const q = p.queries.find((y) => y.id === x.queryId); return q ? [{ query: q.name, time: x.time, ...(x.title && { title: x.title }) }] : []; });
  if (tq.length || tl.databaseZone !== 'local' || tl.logZone !== 'local') proj.timeline = { ...(tq.length && { queries: tq }), ...(tl.databaseZone !== 'local' && { databaseZone: tl.databaseZone }), ...(tl.logZone !== 'local' && { logZone: tl.logZone }) };
  Object.assign(proj, projectPartsOut(p, servers, local));
  cfg.project = proj;

  const sourceIds = new Set();
  const noteAuth = (a) => { if (a?.type === 'token' && a.sourceId) sourceIds.add(a.sourceId); };
  noteAuth(p.auth); p.folders.forEach((f) => { noteAuth(f.auth); f.requests.forEach((r) => noteAuth(r.auth)); }); p.requests.forEach((r) => noteAuth(r.auth));
  const sources = DB.tokenSources.filter((t) => sourceIds.has(t.id));
  if (sources.length) cfg.tokenSources = sources.map((t) => tokenSourceOut(t, warnings));

  if (p.envs.length) cfg.environments = p.envs.map((e) => {
    const env = { name: e.name };
    if (e.id === p.activeEnv) env.active = true;
    const vars = {};
    for (const v of e.vars) if (v.k) vars[v.k] = v.secret ? { secret: true } : v.on === false ? { value: v.v, enabled: false } : v.v;
    env.variables = vars;
    const logins = Object.fromEntries((e.loginUrls || []).filter((x) => x.k).map((x) => [x.k, x.v]));
    if (Object.keys(logins).length) env.loginUrls = logins;
    const net = {};
    for (const [k, v] of Object.entries(e.network || {})) if (k !== 'passphrase' && v !== NETWORK_DEFAULTS[k]) net[k] = ['caFile', 'certFile', 'keyFile', 'pfxFile'].includes(k) ? rel(base, v) : v;
    if (e.network?.passphrase) warnings.push(`Environment "${e.name}": the certificate passphrase was left out`);
    if (Object.keys(net).length) env.network = net;
    return env;
  });
  if (p.folders.length) cfg.folders = p.folders.map((f) => {
    const auth = authOut(f.auth, warnings, `Folder "${f.name}"`);
    return { name: f.name, ...(auth && { auth }), requests: f.requests.map((r) => requestOut(r, base, warnings)) };
  });
  if (p.requests.length) cfg.requests = p.requests.map((r) => requestOut(r, base, warnings));

  const pathOf = new Map([...p.requests.map((r) => [r.id, r.name]), ...p.folders.flatMap((f) => f.requests.map((r) => [r.id, `${f.name}/${r.name}`]))]);
  const features = DB.features.filter((f) => f.requestIds.some((id) => pathOf.has(id)));
  if (features.length) cfg.features = features.map((f) => ({ name: f.name, ...(f.branch && { branch: f.branch }), ...(f.notes && { notes: f.notes }), ...(f.done && { done: true }), requests: f.requestIds.filter((id) => pathOf.has(id)).map((id) => pathOf.get(id)) }));
  if (p.specs.length) cfg.specs = p.specs.map((s) => rel(base, s.source.location));
  if (p.localAws) cfg.localAws = localAwsOut(p, warnings);
  if (p.tasks.length) cfg.tasks = p.tasks.map((t) => ({ name: t.name, ...tagsOut(t), ...Object.fromEntries(['command', 'cwd', 'javaHome', 'profile', 'jvmOpts', 'mavenSettings', 'readyLog', 'readyUrl'].filter((k) => t[k]).map((k) => [k, k === 'mavenSettings' ? rel(base, t[k]) : t[k]])), ...(t.waitForReady === false && { waitForReady: false }), ...(t.localAws && { localAws: true }), ...(p.preflights.some((x) => x.id === t.preflight) && { preflight: p.preflights.find((x) => x.id === t.preflight).name }), ...(filled(t.totals).length && { totals: totalsOut(t.totals) }), ...(t.onlyListed && { onlyListed: true }), ...(t.record && { record: true }), ...(p.dbSnapshots.some((x) => x.id === t.snapshots) && { snapshots: p.dbSnapshots.find((x) => x.id === t.snapshots).name }), ...(t.env?.some((x) => x.k) && { env: objOf(t.env, { keepDisabled: false }) }), ...(t.repeat && { repeat: repeatOut(p, t.repeat) }) }));
  const dbName = (id) => { const d = p.databases.find((x) => x.id === id); return d ? { database: d.name } : {}; };
  if (p.databases.length) cfg.databases = p.databases.map((d) => {
    if (d.password) warnings.push(`Database "${d.name}": the password was left out`);
    return { name: d.name, ...Object.fromEntries(DATABASE_FIELDS.filter((k) => d[k]).map((k) => [k, k === 'caFile' ? rel(base, d[k]) : d[k]])) };
  });
  if (p.queries.length) cfg.queries = p.queries.map((q) => ({ name: q.name, ...dbName(q.databaseId), ...(q.file ? { file: rel(base, q.file) } : { sql: q.sql.includes('\n') ? q.sql.split('\n') : q.sql }),
    ...(Object.keys(q.schemas || {}).length && { schemas: { ...q.schemas } }), ...((q.sec ?? 30) !== 30 && { timeoutSec: q.sec }), ...(q.mark?.rows && { check: { ...q.mark } }) }));
  if (p.preflights.length) cfg.preflights = p.preflights.map((f) => ({ name: f.name, ...dbName(f.databaseId), ...(f.queue && { queue: f.queue }), ...(f.definition && { jobDefinition: f.definition }), rules: f.rules.map((r) => ruleOut(p, r)) }));
  if (p.dbSnapshots.length) cfg.dbSnapshots = p.dbSnapshots.map((s) => ({ name: s.name, ...dbName(s.databaseId), queries: s.queries.map((x) => snapshotQueryOut(p, x)) }));
  if (p.changelogs.length) cfg.changelogs = p.changelogs.map((c) => ({ name: c.name, ...dbName(c.databaseId), ...Object.fromEntries(CHANGELOG_FIELDS.filter((k) => c[k]).map((k) => [k, k === 'file' ? rel(base, c[k]) : c[k]])) }));
  if (p.schemaComparisons.length) cfg.schemaComparisons = p.schemaComparisons.map((c) => {
    const against = p.databases.find((d) => d.id === c.otherId), log = p.changelogs.find((x) => x.id === c.changelogId);
    return { name: c.name, ...dbName(c.databaseId), ...(against && { against: against.name }), ...(log && { changelog: log.name }), ...(splitColumns(c.ignore).length && { ignore: splitColumns(c.ignore) }) };
  });
  if (p.permissionChecks.length) cfg.permissionChecks = p.permissionChecks.map((c) => ({ name: c.name, environments: permissionSidesOut(p, c), ...(splitColumns(c.ignore).length && { ignore: splitColumns(c.ignore) }) }));
  Object.assign(cfg, fakesOut(p, base));
  if (p.fakes.services.some((s) => s.routes.length)) warnings.push('The fake services\' responses are in the file; check that they hold no real data before sharing it');
  if (p.logSources.length) cfg.logSources = p.logSources.map((s) => {
    const out = { name: s.name, type: s.type };
    if (s.type === 'file' && s.path) out.path = rel(base, s.path);
    if (s.type === 'command' && s.command) out.command = s.command;
    const field = { ssh: 'ssh', kubernetes: 'k8s', docker: 'docker' }[s.type];
    if (field) { const parts = Object.fromEntries(Object.entries(s[field] || {}).filter(([, v]) => v !== '' && v != null)); if (Object.keys(parts).length) out[s.type] = parts; }
    return out;
  });
  if (p.pipelines.length) cfg.pipelines = p.pipelines.map((pl) => ({ name: pl.name, ...tagsOut(pl), steps: pl.steps.map((s) => { const c = stepOut(p, s, pl.steps); return { ...c, ...(c.file && { file: rel(base, c.file) }) }; }) }));
  if (p.schedules.length) cfg.schedules = p.schedules.filter((x) => targetName(p, x)).map((x) => scheduleOut(p, x));
  if (p.watches.length) cfg.alerts = p.watches.map((w) => alertOut(w, servers));
  const notes = DB.notes.filter((n) => n.projectId === p.id && n.title);
  if (notes.length) cfg.notes = notes.map((n) => ({ title: n.title, body: n.body, ...(n.tags?.length && { tags: [...n.tags] }) }));
  if (accounts.length) cfg.accounts = accounts.map((a) => ({ label: a.label, user: a.user, ...(a.env && { env: a.env }) }));
  if (settings) { cfg.settings = settingsOut(DB.settings, servers); if (DB.todos.length) cfg.todos = todosOut(); if (DB.epics.length) cfg.epics = epicsOut(); }
  return { config: cfg, warnings };
}

// What belongs to the app and to no project: its settings, every token source, notes of no project, and to-dos
export function exportApp({ servers = [] } = {}) {
  const warnings = [], notes = DB.notes.filter((n) => !n.projectId && n.title);
  return { warnings, config: { version: 1, settings: settingsOut(DB.settings, servers), ...(DB.tokenSources.length && { tokenSources: DB.tokenSources.map((t) => tokenSourceOut(t, warnings)) }),
    ...(notes.length && { notes: notes.map((n) => ({ title: n.title, body: n.body, ...(n.tags?.length && { tags: [...n.tags] }), global: true })) }), ...(DB.todos.length && { todos: todosOut() }), ...(DB.epics.length && { epics: epicsOut() }) } };
}

// ---- Importing just the requests of an api-client.json

// cfg → ["Folder/Request" | "Request"] in file order
export function configRequestPaths(cfg) {
  return [...(cfg.folders || []).flatMap((f) => (f.requests || []).filter((r) => r.name).map((r) => `${f.name}/${r.name}`)), ...(cfg.requests || []).filter((r) => r.name).map((r) => r.name)];
}
// The part of cfg holding the chosen requests (and the token sources they use), to apply into a project.
export function requestsOnly(cfg, chosen) {
  const want = new Set(chosen);
  const folders = (cfg.folders || []).map((f) => ({ name: f.name, ...(f.auth && { auth: f.auth }), requests: (f.requests || []).filter((r) => want.has(`${f.name}/${r.name}`)) })).filter((f) => f.requests.length);
  const requests = (cfg.requests || []).filter((r) => want.has(r.name));
  const used = new Set([...folders.flatMap((f) => [f.auth, ...f.requests.map((r) => r.auth)]), ...requests.map((r) => r.auth)].filter((a) => a?.type === 'token').map((a) => a.source));
  return { version: 1, ...(cfg.tokenSources && { tokenSources: cfg.tokenSources.filter((t) => used.has(t.name)) }), folders, requests };
}

export const summaryText = (s) => Object.entries(s).map(([k, n]) => `${n} ${k}`).join(', ') || 'no changes';
