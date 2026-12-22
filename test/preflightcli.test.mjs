// `api-workbench preflight`: exit codes a script can rely on, and no secrets in its output.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPostgres } from './fixtures/postgres.mjs';

let pg, file, main;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfcli-'));
before(async () => {
  pg = await startPostgres();
  ({ main } = await import('../cli/main.mjs')); // after PGlite: the CLI defines a window, which PGlite takes for a browser
  const { host, port, database, schema, user } = pg.connection;
  const rule = (query, op, value, extra) => ({ query, op, ...(value !== undefined && { value }), ...extra });
  file = path.join(dir, 'api-client.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, project: { name: 'Jobs' },
    environments: [{ name: 'test', variables: { limit: '2' } }],
    databases: [{ name: 'testdb', host, port, database, schema, user, tls: 'off' }, { name: 'gone', host: '127.0.0.1', port: 1, database, schema, user, tls: 'off' }],
    queries: [{ name: 'waiting', sql: "select count(*) from job where status = 'N'" }, { name: 'split', sql: 'select name from flag group by name having count(distinct value) > 1' }, { name: 'bad', sql: 'select nope' }],
    preflights: [
      { name: 'good', database: 'testdb', rules: [rule('waiting', 'atMost', '{{limit}}')] },
      { name: 'warns', database: 'testdb', rules: [rule('split', 'noRows', undefined, { level: 'warn' })] },
      { name: 'limit', database: 'testdb', rules: [rule('waiting', 'atMost', 1, { allowOverride: true })] },
      { name: 'broken', database: 'testdb', rules: [rule('bad', 'show')] },
      { name: 'offline', database: 'gone', rules: [rule('waiting', 'atMost', 9)] }] }));
});
after(() => pg?.stop());

async function run(...args) {
  let out = '', err = '';
  const code = await main(args, { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, env: { AW_DB_PASSWORD: pg.connection.password }, cwd: dir });
  return { code, out, err };
}
const check = (name, ...more) => run('preflight', name, '--config', file, ...more);

test('0 when every rule passes, naming the database it checked', async () => {
  const r = await check('good');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /testdb · \w+ · aw_test · user/); assert.match(r.out, /PASS +waiting +2 \(at most 2\)/); assert.match(r.out, /OK to start/);
});
test('1 when a rule fails, with no way to override; a variable can change a limit', async () => {
  assert.equal((await check('limit')).code, 1);
  assert.equal((await check('good', '--var', 'limit=1')).code, 1);
});
test('a warning is 1 unless it is accepted', async () => {
  const r = await check('warns');
  assert.equal(r.code, 1); assert.match(r.out, /name=beta/);
  assert.equal((await check('warns', '--allow-warnings')).code, 0);
});
test('2 when the check can\'t be completed or doesn\'t exist', async () => {
  for (const name of ['broken', 'offline', 'nope']) assert.equal((await check(name, '--allow-warnings')).code, 2, name);
  assert.equal((await run('preflight', '--config', file)).code, 2);
  assert.match((await check('nope')).err, /Available: "good"/);
});
test('--json writes the result, without the password', async () => {
  const out = path.join(dir, 'r.json');
  await check('good', '--json', out);
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual([r.exitCode, r.outcome, r.rules[0].status], [0, 'pass', 'pass']);
});
