// `api-workbench snapshot take <set>` and `snapshot compare <set> <before> <after>`: the rows of a project's snapshot set, before and
// after a job that a script starts itself (main/dbsnapshots.js, as on the app's Database page).
//
// A snapshot is a file the script names, not one of the app's, whose encryption only the app can open. It holds the rows as they are.
// → exit code of compare: 0 nothing differs, 1 something does (or there were no rows at all), 2 it couldn't be compared.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { snapshotDef, connectionDef } from '../renderer/app/database.js';
import { activeVars } from '../renderer/app/vars.js';
import { SetupError, useEnv, applyOverrides } from './load.mjs';
import { findItem, usePasswords, readQueryFiles } from './app.mjs';
import { painter, knownSecrets, redactDeep, writeFile, toJUnit, githubError } from './report.mjs';

const require = createRequire(import.meta.url), snapshots = require('../main/dbsnapshots.js'), { replaceFile } = require('../main/fsutil.js');
const KIND = 'api-workbench-snapshot', SHOWN = 20;
export const DIFFERENCES = ['added', 'removed', 'changed'];

function readSnapshot(file) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new SetupError(err.code === 'ENOENT' ? `There is no snapshot ${file}` : `${file} can't be read as a snapshot: ${err.message}`); }
  if (data?.kind !== KIND || data.version !== 1 || !Array.isArray(data.queries)) throw new SetupError(`${file} isn't a snapshot of \`api-workbench snapshot take\``);
  return data;
}

const rowsText = (n) => `${n} row${n === 1 ? '' : 's'}`;

export async function takeSnapshot(only, args, { stdout, warn, warnings, processEnv, cwd, color }) {
  const { p, item } = findItem('dbSnapshots', 'snapshot set', args.name, only);
  // An earlier one must not be taken for this one if this fails. Another file is never overwritten.
  if (fs.existsSync(args.out)) { try { readSnapshot(args.out); } catch { throw new SetupError(`${args.out} is there already and isn't a snapshot. Choose another file`); } fs.rmSync(args.out); }
  const { env } = applyOverrides(p, useEnv(p, args.env), { vars: args.vars, processEnv, cwd });
  for (const w of [...warnings, ...usePasswords(p, processEnv, item.databaseId), ...await readQueryFiles(p)]) warn(w);
  const set = snapshotDef(p, item.id); let snapshot;
  try { snapshot = await snapshots.take({ connection: connectionDef(p, item.databaseId), set, vars: activeVars(p), label: args.label }); } catch (err) {
    throw new SetupError(redactDeep(`No snapshot of "${item.name}" was taken. ${err.message}`, knownSecrets(processEnv)));
  }
  try { replaceFile(args.out, JSON.stringify({ kind: KIND, version: 1, set: item.name, ...snapshot }), { mode: 0o600 }); } catch (err) { throw new SetupError(`The snapshot can't be saved: ${err.message}`); }
  const c = painter(color), i = snapshot.identity, line = (s) => stdout.write(`${s}\n`);
  line(c.bold(`Snapshot: ${item.name}`) + (env ? c.dim(` · environment ${env.name}`) : ''));
  line(`${snapshot.connection} · ${i.database} · ${i.schema} · user ${i.user}${i.server ? ` · ${i.server}` : ''}`);
  for (const q of snapshot.queries) line(`  ${q.name}  ${rowsText(q.rows.length)}`);
  line(c.green(`Saved as ${args.out}`) + c.dim(' (it holds the rows, unencrypted)'));
  return 0;
}

// Ids are made anew each time an api-client.json is applied, so a query is found by its name too.
function withIds(snapshot, set) {
  const names = set.queries.flatMap((q) => [q, q.other].filter(Boolean)), used = new Set();
  return { ...snapshot, queries: snapshot.queries.map((q) => {
    if (names.some((x) => x.id === q.id)) return q;
    const ids = [...new Set(names.filter((x) => x.name === q.name).map((x) => x.id))];
    if (ids.length > 1 || used.has(q.name)) throw new SetupError(`More than one query is called "${q.name}": give each its own name, and take the snapshots again`);
    used.add(q.name);
    return ids.length ? { ...q, id: ids[0] } : q;
  }) };
}

export async function compareSnapshots(only, args, { stdout, warn, warnings, processEnv, color }) {
  const { p, item } = findItem('dbSnapshots', 'snapshot set', args.name, only), set = snapshotDef(p, item.id);
  const [before, after] = args.files.map((f) => {
    const s = readSnapshot(f); if (s.set.toLowerCase() !== item.name.toLowerCase()) throw new SetupError(`${f} is a snapshot of "${s.set}", not of "${item.name}"`);
    return withIds(s, set);
  });
  if (args.pairs && !set.queries.some((q) => q.other)) throw new SetupError(`No query of "${item.name}" has another one to be compared with (--pairs)`);
  if (after && before.id === after.id && !args.pairs) throw new SetupError('Both files are the same snapshot');
  const safe = redactDeep(snapshots.compare(set, before, after || before, { pairs: args.pairs }), knownSecrets(processEnv));
  for (const w of [...warnings, ...safe.warnings]) warn(w);

  const c = painter(color), line = (s = '') => stdout.write(`${s}\n`), value = (v) => (v === null ? 'NULL' : JSON.stringify(v));
  line(c.bold(`Compare: ${item.name}`));
  for (const s of [before, after].filter(Boolean)) line(c.dim(`  ${s.at}  ${s.identity.database}.${s.identity.schema}${s.label ? `  ${s.label}` : ''}`));
  const results = safe.queries.map((q) => {
    const kinds = DIFFERENCES.filter((k) => q.counts[k]), bad = kinds.filter((k) => !args.allow.includes(k)), text = kinds.map((k) => `${q.counts[k]} ${k}`).join(', ');
    const passed = q.status === 'same' || (q.status === 'different' && !bad.length) || (q.status === 'nothing' && args.allowEmpty);
    const message = q.status === 'error' ? q.error : q.status === 'nothing' ? 'No rows on either side, so nothing was compared' : q.status === 'same' ? `${rowsText(q.counts.same)}, all the same` : `${text}, ${q.counts.same} the same`;
    return { q, passed, message };
  });
  for (const { q, passed, message } of results) {
    line(`${passed ? c.green('PASS ') : c.red(q.status === 'error' ? 'ERROR' : 'FAIL ')}  ${q.name}  ${message}`);
    if (!passed && processEnv.GITHUB_ACTIONS === 'true') stdout.write(githubError(`${item.name}: ${q.name}`, message));
    if (!args.verbose) continue;
    for (const r of q.changed.slice(0, SHOWN)) line(c.dim(`         changed  ${q.keys.map((k, i) => `${k}=${value(r.key[i])}`).join(', ')}: ${r.cells.map((x) => `${x.column} ${value(x.before)} → ${value(x.after)}`).join(', ')}`));
    for (const k of ['added', 'removed']) for (const row of q[k].slice(0, SHOWN)) line(c.dim(`         ${k.padEnd(7)}  ${q.columns.map((name, i) => `${name}=${value(row[i])}`).join(', ')}`));
    const more = DIFFERENCES.reduce((n, k) => n + Math.max(0, q.counts[k] - SHOWN), 0); if (more) line(c.dim(`         … and ${more} more`));
  }
  const code = !results.length || results.some((r) => r.q.status === 'error') ? 2 : results.every((r) => r.passed) ? 0 : 1;
  line(); line(code === 0 ? c.green('Passed.') : c.red(code === 2 ? 'The snapshots couldn\'t be compared.' : 'Failed.') + (!args.verbose && code === 1 ? c.dim(' --verbose shows the rows.') : ''));
  if (args.json) writeFile(args.json, JSON.stringify({ set: item.name, exitCode: code, ...safe }, null, 2) + '\n');
  if (args.junit) writeFile(args.junit, toJUnit(item.name, results.map((r) => ({ method: 'compare', name: r.q.name, time: 0, passed: r.passed, failures: [r.message] }))));
  return code;
}
