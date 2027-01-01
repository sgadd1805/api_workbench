'use strict';
// Preflight checks: rules about a database that must hold before a task may start (e.g. "at most 100 rows are
// waiting", "emails are switched off"), or about AWS Batch (main/awscheck.js). The rules are judged here and main/tasks.js asks here before it starts a
// guarded task, so no button or window can skip the check.
//
// Preflight (from renderer/app/database.js preflightDef): { id, name, rules: [Rule], aws: { at: how to sign in, queue, definition } }
// A rule with `aws` is one about AWS. A check can have rules of both kinds, or only one.
// Rule: { name, sql, column, op, value, level: 'block' | 'warn', allowOverride, error? }
//   op: 'equals' | 'oneOf' (comma separated): every row must match, and there must be one
//       'atMost' | 'atLeast': exactly one row, a number
//       'noRows' | 'show' (only lists what it found)
//   value may use {{variables}}.
// A rule that can't be judged (SQL error, no row, NULL, a cut-off result) is an error, and an error always blocks.
//
// outcome: 'pass'    may start
//          'confirm' may start once the name in `confirm` is typed: the connection's, or the job queue's for AWS rules (warnings, or limits marked allowOverride)
//          'refused' may not start
// Must not require Electron at load time: the command-line runner uses it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { aws } = require('./aws');
const { checkAws } = require('./awscheck');
const { replaceFile } = require('./fsutil');

const PASS_MS = 2 * 60 * 1000; // how long a finished check lets its task start
const KEEP_RUNS = 500;
const SHOWN_ROWS = 20;
const passes = new Map(); // run id → { key, outcome, on: what was checked, confirm, what: what confirm is, in words, name, at }
let logFile = null;       // preflight-runs.json, set by register()

// ---- judging

function number(text, what) {
  const s = String(text ?? '').trim();
  if (/^[+-]?\d+$/.test(s)) return BigInt(s);
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return Number(s);
  throw new Error(`${what} is ${text === null ? 'NULL' : `"${s}"`}, not a number`);
}

function resolveValue(value, vars) {
  return String(value ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, name) => {
    if (!Object.hasOwn(vars, name)) throw new Error(`Variable {{${name}}} has no value in this environment`);
    return vars[name];
  }).trim();
}

const show = (v) => (v === null ? 'NULL' : v === '' ? '(empty)' : v);

// result: { columns, rows, truncated } → { ok, found }; throws when the rule can't be judged.
function judge(rule, result, vars = {}) {
  const { columns, rows, truncated } = result;
  const op = rule.op;
  if (op === 'noRows') return { ok: rows.length === 0, found: rows.length ? `${rows.length}${truncated ? '+' : ''} row${rows.length === 1 ? '' : 's'}` : 'no rows' };
  let at = 0;
  if (rule.column) {
    const hits = columns.flatMap((c, i) => (c.toLowerCase() === String(rule.column).trim().toLowerCase() ? [i] : []));
    if (!hits.length) throw new Error(`The query has no column "${rule.column}" (it has ${columns.join(', ') || 'none'})`);
    if (hits.length > 1) throw new Error(`The query has more than one column "${rule.column}"`);
    [at] = hits;
  }
  if (op === 'show') return { ok: true, found: `${rows.length}${truncated ? '+' : ''} row${rows.length === 1 ? '' : 's'}` };
  if (!rows.length) throw new Error('The query returned no rows, so there is nothing to check');
  if (truncated) throw new Error('The query returned too many rows to check');
  const want = resolveValue(rule.value, vars);
  if (want === '') throw new Error('The rule has no value to compare with');
  const values = rows.map((r) => r[at]);
  if (op === 'equals' || op === 'oneOf') {
    const allowed = op === 'equals' ? [want] : want.split(',').map((s) => s.trim());
    return { ok: values.every((v) => v !== null && allowed.includes(v)), found: [...new Set(values.map(show))].slice(0, 10).join(', ') };
  }
  if (op === 'atMost' || op === 'atLeast') {
    if (rows.length !== 1) throw new Error(`The query returned ${rows.length} rows; a limit needs exactly one`);
    const got = number(values[0], 'The result'), limit = number(want, 'The limit');
    return { ok: op === 'atMost' ? got <= limit : got >= limit, found: `${values[0]} (${op === 'atMost' ? 'at most' : 'at least'} ${want})` };
  }
  throw new Error(`Unknown test "${op}"`);
}

function outcomeOf(rules) {
  if (rules.some((r) => r.status === 'error' || (r.status === 'block' && !r.overridable))) return 'refused';
  return rules.some((r) => r.status === 'block' || r.status === 'warn') ? 'confirm' : 'pass';
}

// What has to be typed to start anyway: the name of each place that something is wrong with
function confirmOf(rules, connection, cloud) {
  const asks = (x) => x.status === 'warn' || x.status === 'block';
  return [rules.some((r) => !r.aws && asks(r)) && connection?.name, rules.some((r) => r.aws && asks(r)) && (cloud.queue || cloud.definition || 'start')].filter(Boolean).join(', ');
}

// → { ok: true, outcome, identity, aws: checkAws()'s without its rules, confirm, rules: [{ name, status: 'pass' | 'show' | 'warn' | 'block' | 'error', found, note?, aws?, overridable, columns?, rows? }], ms }
//   | { ok: false, outcome: 'refused', error, rules: [] } (couldn't connect, wrong database …)
async function evaluate({ id, connection, preflight, vars = {} }, { askAws = aws() } = {}) {
  const t0 = Date.now();
  const refuse = (error) => ({ ok: false, outcome: 'refused', error, rules: [], ms: Date.now() - t0 });
  if (!preflight) return refuse('The preflight check no longer exists');
  if (!preflight.rules?.length) return refuse(`"${preflight.name}" has no rules`);
  const forAws = preflight.rules.filter((r) => r.aws), forDb = preflight.rules.filter((r) => !r.aws);
  if (forDb.length && !connection) return refuse(`"${preflight.name}" has no database connection`);
  const cloud = forAws.length ? checkAws({ ask: askAws, at: preflight.aws?.at || {}, queue: preflight.aws?.queue, definition: preflight.aws?.definition, rules: forAws, resolve: (v) => resolveValue(v, vars) }) : null;
  try {
    const [data, found] = await Promise.all([forDb.length ? askDatabase({ id, connection, rules: forDb, vars }) : { rules: [] }, cloud]);
    const { rules: fromAws = [], ...place } = found || {}, rules = [...data.rules, ...fromAws];
    return { ok: true, outcome: outcomeOf(rules), identity: data.identity || null, ...(found && { aws: place }), confirm: confirmOf(rules, connection, place), rules, ms: Date.now() - t0 };
  } catch (err) { return refuse(err.message); }
}

function askDatabase({ id, connection, rules: wanted, vars }) {
  return db.withDatabase(connection, async ({ query, identity }) => {
    const rules = [];
    for (const rule of wanted) {
      const out = { name: rule.name || 'Unnamed rule', overridable: false };
      try {
        if (rule.error) throw new Error(rule.error);
        const result = await query(rule.sql, vars, 1000);
        const { ok, found } = judge(rule, result, vars);
        out.found = found;
        out.status = rule.op === 'show' ? 'show' : ok ? 'pass' : rule.level === 'warn' ? 'warn' : 'block';
        out.overridable = out.status === 'block' && !!rule.allowOverride;
        if (out.status !== 'pass' && result.rows.length) Object.assign(out, { columns: result.columns, rows: result.rows.slice(0, SHOWN_ROWS), more: result.rows.length > SHOWN_ROWS || result.truncated });
      } catch (err) { out.status = 'error'; out.found = err.message; }
      rules.push(out);
    }
    return { identity, rules };
  }, { id });
}

// ---- passes

// Everything that decides what a task would do: a pass is for exactly this.
function taskKey(t) {
  const env = (t.env || []).filter((r) => r.on && r.k).map((r) => [r.k, r.v]);
  return crypto.createHash('sha256').update(JSON.stringify([t.id, t.preflight, t.command, t.cwd, t.javaHome, t.profile, t.jvmOpts, t.mavenSettings, t.shell, !!t.localAws, env].map((x) => x ?? ''))).digest('hex');
}

// Runs a check. With a task, a check that isn't refused lets that task start once, within two minutes.
async function run({ id, connection, preflight, vars, task }, more) {
  const result = await evaluate({ id, connection, preflight, vars: vars || {} }, more);
  const on = [preflight?.rules?.some((r) => !r.aws) !== false && connection?.name, result.aws && (result.aws.queue || result.aws.definition)].filter(Boolean).join(' and ');
  const runId = crypto.randomUUID();
  if (task) {
    if (result.outcome !== 'refused') passes.set(runId, { key: taskKey(task), outcome: result.outcome, on, confirm: result.confirm, what: result.aws ? '' : 'the connection\'s name, ', name: preflight.name, at: Date.now() });
    record({ runId, event: 'checked', task: task.name, preflight: preflight?.name, connection: on, database: result.identity?.database, outcome: result.outcome, ...(result.error && { error: result.error }), rules: result.rules.map(({ name, status }) => ({ name, status })) });
  }
  return { ...result, runId, connection: connection?.name, at: Date.now(), expiresAt: Date.now() + PASS_MS };
}

// Asked by main/tasks.js. def.pass: { runId, confirm }. A pass is used up here, even if the task then fails to start;
// a mistyped name leaves it usable. → { ok: true, note } | { ok: false, error }
function consume(def, now = Date.now()) {
  if (!def.preflight) return { ok: true, note: '' };
  for (const [id, p] of passes) if (now - p.at > PASS_MS) passes.delete(id);
  const pass = passes.get(def.pass?.runId);
  if (!pass) return { ok: false, needsPreflight: true, error: `${def.name} needs its preflight check first (Tasks & logs → Start). A check is good for one start, within two minutes.` };
  if (pass.key !== taskKey(def)) return { ok: false, needsPreflight: true, error: `${def.name}'s settings changed after its preflight check: run the check again` };
  if (pass.outcome === 'confirm' && String(def.pass.confirm || '').trim() !== pass.confirm) return { ok: false, needsPreflight: true, error: `Type ${pass.what}${pass.confirm} to start anyway` };
  passes.delete(def.pass.runId);
  const overridden = pass.outcome === 'confirm';
  record({ runId: def.pass.runId, event: overridden ? 'started with override' : 'started', task: def.name, preflight: pass.name, connection: pass.on });
  return { ok: true, at: pass.at, note: overridden ? `Preflight "${pass.name}" on ${pass.on}: started anyway, by override` : `Preflight "${pass.name}" on ${pass.on}: passed` };
}

// ---- record of checks and starts (statuses only: no values from the database)

function record(entry) {
  if (!logFile) return;
  try {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(logFile, 'utf8')); } catch { /* first run */ }
    replaceFile(logFile, JSON.stringify([...(Array.isArray(list) ? list : []), { at: new Date().toISOString(), ...entry }].slice(-KEEP_RUNS), null, 1), { mode: 0o600 });
  } catch { /* the record is a convenience; a full disk mustn't block work */ }
}

function register(ipcMain) {
  logFile = path.join(require('electron').app.getPath('userData'), 'preflight-runs.json');
  ipcMain.handle('preflight-run', (_e, opts) => run(opts || {}));
}

module.exports = { evaluate, judge, outcomeOf, run, consume, taskKey, PASS_MS, setLogFile: (f) => { logFile = f; }, register };
