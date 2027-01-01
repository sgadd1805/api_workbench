// `api-workbench preflight <check>`: judges a project's preflight check with main/preflight.js, for scripts that start
// a job themselves. → exit code: 0 may start, 1 a rule failed (or warned, without --allow-warnings), 2 the check
// couldn't be judged (setup, connection or SQL error). There is no override here: that takes a person in the app.
import { createRequire } from 'node:module';
import { activeEnv } from '../renderer/app/store.js';
import { activeVars } from '../renderer/app/vars.js';
import { connectionDef, preflightDef, awsPlace } from '../renderer/app/database.js';
import { SetupError, useEnv, applyOverrides } from './load.mjs';
import { findItem, usePasswords, useAwsSignIn } from './app.mjs';
import { painter, knownSecrets, redactDeep, writeFile } from './report.mjs';

const require = createRequire(import.meta.url), { evaluate } = require('../main/preflight.js'), { readSqlFile } = require('../main/db.js'), { createAws } = require('../main/aws.js');

const LABEL = { pass: ['PASS ', 'green'], show: ['SHOW ', 'dim'], warn: ['WARN ', 'yellow'], block: ['BLOCK', 'red'], error: ['ERROR', 'red'] };

export async function runPreflight(only, args, { stdout, warn, warnings, processEnv, cwd, color }) {
  const { p, item: f } = findItem('preflights', 'preflight check', args.name, only);
  const { env } = applyOverrides(p, useEnv(p, args.env), { vars: args.vars, processEnv, cwd });
  warnings.forEach(warn);
  for (const q of p.queries.filter((x) => x.file && f.rules.some((r) => r.queryId === x.id))) {
    const read = readSqlFile({ file: q.file, cwd: p.codeFolder || cwd }); if (!read.ok) throw new SetupError(`Query "${q.name}": ${read.error}`);
    q.sql = read.sql;
  }
  usePasswords(p, processEnv, f.databaseId); useAwsSignIn(p, processEnv);
  const connection = connectionDef(p, f.databaseId);
  if (!connection && f.rules.some((r) => !r.aws)) throw new SetupError(`Preflight check "${f.name}" has no database connection`);

  const ask = createAws({ env: processEnv });
  const result = await evaluate({ connection, preflight: preflightDef(p, f.id), vars: activeVars(p) }, { askAws: ask });
  const safe = redactDeep(result, [...ask.held(), ...knownSecrets(processEnv)]);
  const c = painter(color), line = (s = '') => stdout.write(s + '\n'), i = safe.identity;
  line(c.bold(`Preflight: ${f.name}`) + (env ? c.dim(` · environment ${activeEnv(p).name}`) : ''));
  if (connection && f.rules.some((r) => !r.aws)) line(i ? `${connection.name} · ${i.database} · ${i.schema} · user ${i.user}${i.server ? ` · ${i.server}` : ''}` : connection.name);
  const on = safe.aws?.identity; if (on) line(`AWS · ${awsPlace(on)}${safe.aws.queue ? ` · queue ${safe.aws.queue}` : ''}`);
  if (i?.canWrite) line(c.dim('This login can change data; a read-only login is safer.'));
  if (safe.error) line(c.red(`ERROR  ${safe.error}`));
  const width = Math.min(44, Math.max(0, ...safe.rules.map((r) => r.name.length)));
  for (const r of safe.rules) {
    const [label, tint] = LABEL[r.status];
    line(`${c[tint](label)}  ${r.name.padEnd(width)}  ${r.found}`);
    if (r.note) line(c.dim(`         ${r.note}`));
    if (r.rows) {
      for (const row of r.rows) line(c.dim(`         ${r.columns.map((name, k) => `${name}=${row[k] === null ? 'NULL' : row[k]}`).join('  ')}`));
      if (r.more) line(c.dim('         …'));
    }
  }
  const failed = safe.rules.some((r) => r.status === 'block'), error = !safe.ok || safe.rules.some((r) => r.status === 'error');
  const warned = safe.rules.some((r) => r.status === 'warn');
  const code = error ? 2 : failed || (warned && !args.allowWarnings) ? 1 : 0;
  line();
  line(code === 0 ? c.green('OK to start.') : c.red(error ? 'Blocked: the check could not be completed.' : failed ? 'Blocked.' : 'Blocked by a warning (--allow-warnings accepts it).'));
  if (args.json) writeFile(args.json, JSON.stringify({ check: f.name, connection: connection?.name, exitCode: code, ...safe }, null, 2) + '\n');
  return code;
}
