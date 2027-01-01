// `api-workbench pipeline`, `task` and `snapshot`: the same steps as in the app, exit codes a script can rely on, and no secrets in
// what they print or write.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPostgres } from './fixtures/postgres.mjs';

const win = process.platform === 'win32', BIN = fileURLToPath(new URL('../bin/api-workbench.js', import.meta.url));
const SECRET = 'typed-secret-8812';
let pg, file, main;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobscli-')), at = (f) => path.join(dir, f);
const write = (f, text) => fs.writeFileSync(at(f), text);
const json = (f) => JSON.parse(fs.readFileSync(at(f), 'utf8'));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn) => { for (let k = 0; k < 150; k++) { if (fn()) return true; await new Promise((r) => { setTimeout(r, 100); }); } return false; };

before(async () => {
  pg = await startPostgres();
  ({ main } = await import('../cli/main.mjs')); // after PGlite: the CLI defines a window, which PGlite takes for a browser
  const { host, port, database, schema, user } = pg.connection, db = { host, port, database, schema, user, tls: 'off' };
  write('ok.sh', 'echo "PASS: ready"\necho "mode is $MODE"\n');
  write('bad.sh', 'echo "about to fail"\nexit 3\n');
  write('ask.sh', 'echo "got $API_TOKEN"\n[ -n "$API_TOKEN" ]\n');
  write('service.sh', 'echo $$ > service.pid\necho "service is up"\nexec sleep 300\n');
  write('submit.sh', 'touch submitted\naws batch submit-job --job-name orders --job-queue nightly --job-definition orders\n');
  write('late.sql', "select id, note from job where status = 'N'");
  file = at('api-client.json');
  write('api-client.json', JSON.stringify({ version: 1, project: { name: 'Jobs' },
    environments: [{ name: 'test', variables: { limit: '2', mode: 'dry' } }],
    databases: [{ name: 'testdb', ...db }],
    queries: [{ name: 'waiting', database: 'testdb', sql: "select count(*) from job where status = 'N'" }, { name: 'jobs', database: 'testdb', sql: 'select id, status, note from job' },
      { name: 'again', database: 'testdb', sql: 'select id, status, note from job order by id' }, { name: 'copies', database: 'testdb', sql: 'select id, status, note from job_copy' }, { name: 'none', database: 'testdb', sql: 'select id from job where id < 0' }, { name: 'late', database: 'testdb', file: 'late.sql' }],
    dbSnapshots: [{ name: 'Job rows', database: 'testdb', queries: [{ query: 'jobs', keys: ['id'] }, { query: 'late', keys: ['id'] }] }, { name: 'Empty', database: 'testdb', queries: [{ query: 'none', keys: ['id'] }] },
      { name: 'Versions', database: 'testdb', queries: [{ query: 'jobs', against: 'copies', keys: ['id'] }] }, { name: 'No key', database: 'testdb', queries: [{ query: 'jobs', keys: ['status'] }] }],
    tasks: [{ name: 'service', command: 'sh service.sh', readyLog: 'service is up' }, { name: 'load', command: 'echo loading; exit 0', record: true }, { name: 'broken', command: 'echo no luck; exit 4' }],
    pipelines: [
      { name: 'good', steps: [{ type: 'script', file: 'ok.sh', env: { MODE: '{{mode}}' } }, { type: 'db', query: 'waiting', op: 'atMost', value: '{{limit}}' }] },
      { name: 'bad', steps: [{ type: 'script', file: 'bad.sh' }, { type: 'script', file: 'ok.sh' }] },
      { name: 'asks', steps: [{ type: 'script', file: 'ask.sh', ask: ['API_TOKEN'] }] },
      { name: 'serves', steps: [{ type: 'task', task: 'service', until: 'ready' }] },
      { name: 'same', steps: [{ type: 'compare', of: 'queries', query: 'jobs', against: 'copies', keys: ['id'] }] },
      { name: 'alike', steps: [{ type: 'compare', of: 'queries', query: 'jobs', against: 'again', keys: ['id'] }] },
      { name: 'waits', steps: [{ type: 'batch', queue: 'nightly', jobName: 'orders' }] },
      { name: 'submits', steps: [{ type: 'script', file: 'ok.sh' }, { type: 'script', file: 'submit.sh' }] },
      { name: 'empty', steps: [] }] }, null, 1));
});
after(() => pg?.stop());

async function run(args, env = {}) {
  let out = '', err = '';
  const code = await main([...args, ...(args.includes('--data') ? [] : ['--config', file])], { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, env: { AW_DB_PASSWORD: pg.connection.password, ...env }, cwd: dir });
  return { code, out, err };
}

// ---- pipelines

test('a pipeline that passes is 0, with its steps, and JUnit and JSON for a build server', { skip: win }, async () => {
  const r = await run(['pipeline', 'good', '--junit', 'r.xml', '--json', 'r.json']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /PASS {2}1\/2 ok\.sh {2}1 passed/); assert.match(r.out, /PASS {2}2\/2 waiting/); assert.doesNotMatch(r.out, /mode is/);
  const j = json('r.json'); assert.deepEqual([j.exitCode, j.state, j.environment, j.steps.map((s) => s.state)], [0, 'passed', 'test', ['passed', 'passed']]);
  assert.ok(j.steps[0].lines.includes('mode is dry'));
  assert.match(fs.readFileSync(at('r.xml'), 'utf8'), /tests="2" failures="0"/);
  assert.match((await run(['pipeline', 'good', '--verbose', '--var', 'mode=real'])).out, /\| mode is real/);
});
test('one that fails is 1, and shows what the step said', { skip: win }, async () => {
  const r = await run(['pipeline', 'bad', '--junit', 'bad.xml'], { GITHUB_ACTIONS: 'true' });
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL {2}1\/2 bad\.sh {2}Exit code 3/); assert.match(r.out, /\| about to fail/); assert.match(r.out, /SKIP {2}2\/2/); assert.match(r.out, /^::error title=bad%3A bad\.sh::Exit code 3/m);
  assert.match(fs.readFileSync(at('bad.xml'), 'utf8'), /failures="1" skipped="1"[\s\S]*skipped message="not run"/);
  assert.equal((await run(['pipeline', 'good', '--var', 'limit=1'])).code, 1, 'a database step over its limit');
});
test('2 when it can\'t begin', { skip: win }, async () => {
  for (const name of ['empty', 'asks', 'nope']) assert.equal((await run(['pipeline', name])).code, 2, name);
  assert.match((await run(['pipeline', 'asks'])).err, /asks for API_TOKEN/);
});
test('what a script asks for comes from the environment, and is never printed', { skip: win }, async () => {
  const r = await run(['pipeline', 'asks', '--verbose', '--json', 'ask.json'], { AW_VAR_API_TOKEN: SECRET });
  assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /got \[REDACTED\]/);
  assert.ok(!(r.out + r.err + fs.readFileSync(at('ask.json'), 'utf8')).includes(SECRET));
});
test('a service it started is ended with it', { skip: win }, async () => {
  const r = await run(['pipeline', 'serves']);
  assert.equal(r.code, 0, r.out + r.err); assert.equal(alive(Number(fs.readFileSync(at('service.pid'), 'utf8'))), false);
});

// ---- tasks

test('two tables are compared', async () => {
  const same = await run(['pipeline', 'alike']); assert.equal(same.code, 0, same.out + same.err);
  const other = await run(['pipeline', 'same']); assert.equal(other.code, 1, other.out + other.err); assert.match(other.out, /FAIL/);
});
test('a job in AWS Batch is waited for, and without a sign-in nothing is run', async () => {
  const job = { jobId: '11111111-2222-3333-4444-555555555555', jobName: 'orders-1', createdAt: Date.now() - 1000 };
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(/listjobs/.test(req.url) ? { jobSummaryList: [{ ...job, status: 'RUNNING' }] } : /describejobs/.test(req.url) ? { jobs: [{ ...job, status: 'SUCCEEDED', container: { exitCode: 0 } }] } : {}));
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const NAMES = ['AWS_ENDPOINT_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION', 'AWS_PROFILE'], was = NAMES.map((n) => process.env[n]); for (const n of NAMES) delete process.env[n];
  try {
    process.env.AWS_REGION = 'us-east-1';
    const out = await run(['pipeline', 'waits']); assert.equal(out.code, 1, out.out + out.err); assert.match(out.out + out.err, /Nothing was run, as AWS can't be asked/);
    Object.assign(process.env, { AWS_ENDPOINT_URL: `http://127.0.0.1:${server.address().port}`, AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test' });
    const r = await run(['pipeline', 'waits'], { AWS_ACCESS_KEY_ID: 'test' }); assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /orders-1 succeeded/i);
  } finally { NAMES.forEach((n, i) => { if (was[i] === undefined) delete process.env[n]; else process.env[n] = was[i]; }); server.close(); }
});
test('a script that starts work in AWS isn\'t run, as nobody can say yes, and nor is anything before it', { skip: win }, async () => {
  const r = await run(['pipeline', 'submits']); assert.notEqual(r.code, 0, r.out + r.err); assert.match(r.out + r.err, /Nothing was run/); assert.ok(!fs.existsSync(at('submitted')));
});
test('a task: its exit code decides, and it isn\'t recorded', { skip: win }, async () => {
  const r = await run(['task', 'load', '--verbose']);
  assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /^loading$/m); assert.match(r.err, /isn't recorded/);
  const bad = await run(['task', 'broken']);
  assert.equal(bad.code, 1); assert.match(bad.out, /no luck[\s\S]*broken: failed\. Exit code 4/);
});
test('a build server that cancels the command ends the task too', { skip: win }, async () => {
  fs.rmSync(at('service.pid'), { force: true });
  const proc = spawn(process.execPath, [BIN, 'task', 'service', '--config', file], { cwd: dir, stdio: 'ignore' }), ended = new Promise((r) => { proc.on('close', r); });
  assert.ok(await until(() => fs.existsSync(at('service.pid')) && fs.readFileSync(at('service.pid'), 'utf8').trim()));
  const pid = Number(fs.readFileSync(at('service.pid'), 'utf8')); proc.kill('SIGTERM');
  assert.equal(await ended, 1); assert.equal(alive(pid), false);
});

// ---- snapshots

const take = (set, out, ...more) => run(['snapshot', 'take', set, '--out', out, ...more]);
const compare = (set, ...more) => run(['snapshot', 'compare', set, ...more]);
test('two snapshots with the same rows are 0, and any difference is 1 unless it is allowed', async () => {
  const r = await take('Job rows', 'a.json', '--label', 'before');
  assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /jobs {2}3 rows/); assert.match(r.out, /late {2}2 rows/, 'a query from a .sql file');
  if (!win) assert.equal(fs.statSync(at('a.json')).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(at('a.json'), 'utf8').includes(pg.connection.password));
  await take('Job rows', 'b.json');
  const same = await compare('Job rows', 'a.json', 'b.json'); assert.equal(same.code, 0, same.out + same.err); assert.match(same.out, /3 rows, all the same/);
  await pg.admin("INSERT INTO aw_test.job VALUES (4, 'P', 'private note', NULL, 1)"); await take('Job rows', 'c.json');
  const more = await compare('Job rows', 'a.json', 'c.json', '--json', 'cmp.json', '--junit', 'cmp.xml');
  assert.equal(more.code, 1); assert.match(more.out, /FAIL {3}jobs {2}1 added, 3 the same/); assert.doesNotMatch(more.out, /private note/, 'rows only show with --verbose');
  assert.deepEqual([json('cmp.json').exitCode, json('cmp.json').queries[0].counts.added], [1, 1]); assert.match(fs.readFileSync(at('cmp.xml'), 'utf8'), /failures="1"/);
  assert.equal((await compare('Job rows', 'a.json', 'c.json', '--allow', 'added')).code, 0);
  await pg.admin("UPDATE aw_test.job SET status = 'X' WHERE id = 3"); await take('Job rows', 'c.json');
  const changed = await compare('Job rows', 'a.json', 'c.json', '--allow', 'added', '--verbose');
  assert.equal(changed.code, 1); assert.match(changed.out, /changed {2}id="3": status "P" → "X"/);
});
test('no rows at all is a failure, unless that is fine', async () => {
  await take('Empty', 'e1.json'); await take('Empty', 'e2.json');
  assert.equal((await compare('Empty', 'e1.json', 'e2.json')).code, 1); assert.equal((await compare('Empty', 'e1.json', 'e2.json', '--allow-empty')).code, 0);
});
test('paired queries are compared within one snapshot', async () => {
  await pg.admin('CREATE TABLE aw_test.job_copy AS SELECT id, status, note FROM aw_test.job'); await take('Versions', 'v.json');
  const r = await compare('Versions', '--pairs', 'v.json'); assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /jobs → copies/);
  await pg.admin('DELETE FROM aw_test.job_copy WHERE id = 1'); await take('Versions', 'v.json');
  assert.equal((await compare('Versions', '--pairs', 'v.json')).code, 1);
  await take('Empty', 'e1.json'); assert.equal((await compare('Empty', '--pairs', 'e1.json')).code, 2);
});
test('2 when a snapshot can\'t be taken or compared; an earlier one isn\'t left in its place, and no other file is overwritten', async () => {
  write('old.json', fs.readFileSync(at('a.json')));
  const r = await take('No key', 'old.json'); assert.equal(r.code, 2); assert.match(r.err, /More than one row has the key/); assert.equal(fs.existsSync(at('old.json')), false);
  write('mine.txt', 'keep me'); assert.equal((await take('Job rows', 'mine.txt')).code, 2); assert.equal(fs.readFileSync(at('mine.txt'), 'utf8'), 'keep me');
  for (const files of [['a.json', 'gone.json'], ['a.json', 'mine.txt'], ['a.json', 'e2.json'], ['a.json', 'a.json']]) assert.equal((await compare('Job rows', ...files)).code, 2, files.join());
});

// ---- names, passwords and arguments

test('data of the app: what belongs to no project is found too, and a name in two projects needs --project', { skip: win }, async () => {
  const pipeline = (id) => ({ id, name: 'nightly', label: '', tags: [], steps: [{ id: `${id}s`, kind: 'script', name: '', off: false, onFail: 'stop', file: at('ok.sh'), args: '', cwd: '', shell: '', timeoutSec: 20 }] });
  fs.mkdirSync(at('data'), { recursive: true });
  const save = (projects) => write('data/db.json', JSON.stringify({ db: { projects, general: { id: 'general', name: 'No project', pipelines: [pipeline('g')] } } }));
  save([]); const text = fs.readFileSync(at('data/db.json'), 'utf8');
  assert.equal((await run(['pipeline', 'nightly', '--data', 'data'])).code, 0);
  assert.equal(fs.readFileSync(at('data/db.json'), 'utf8'), text); assert.deepEqual(fs.readdirSync(at('data')), ['db.json'], 'nothing is written to it');
  assert.match((await run(['list', '--data', 'data'])).out, /No project\n {2}pipelines: nightly/);
  save([{ id: 'p', name: 'Shop', pipelines: [pipeline('s')] }]);
  const two = await run(['pipeline', 'nightly', '--data', 'data']); assert.equal(two.code, 2); assert.match(two.err, /--project/);
  assert.equal((await run(['pipeline', 'nightly', '--data', 'data', '-p', 'shop'])).code, 0);
});
test('a password is only given to the connection it is meant for', async () => {
  const { usePasswords, passwordVar } = await import('../cli/app.mjs'), make = (...names) => ({ name: 'P', databases: names.map((name) => ({ id: name, name, password: '', passwordCommand: 'x' })) });
  let p = make('one'); assert.deepEqual(usePasswords(p, { AW_DB_PASSWORD: 'a' }), []); assert.deepEqual([p.databases[0].password, p.databases[0].passwordCommand], ['a', '']);
  p = make('orders db', 'audit'); assert.match(usePasswords(p, { AW_DB_PASSWORD: 'a', AW_DB_PASSWORD_ORDERS_DB: 'b' })[0], /isn't used.*AW_DB_PASSWORD_ORDERS_DB, AW_DB_PASSWORD_AUDIT/);
  assert.deepEqual(p.databases.map((d) => d.password), ['b', '']); assert.equal(passwordVar('orders db'), 'AW_DB_PASSWORD_ORDERS_DB');
  p = make('one', 'two'); usePasswords(p, { AW_DB_PASSWORD: 'a' }, 'two'); assert.deepEqual(p.databases.map((d) => d.password), ['', 'a'], 'a command that uses one connection');
});
test('arguments that would do nothing are refused', async () => {
  const { parseCli } = await import('../cli/args.mjs'), bad = (...argv) => assert.throws(() => parseCli(argv), (err) => err.constructor.name === 'UsageError', argv.join(' '));
  bad('pipeline'); bad('pipeline', 'a', 'b'); bad('pipeline', 'a', '--folder', 'x'); bad('task', 'a', '--junit', 'x'); bad('snapshot'); bad('snapshot', 'drop', 'a'); bad('snapshot', 'take', 'a');
  bad('snapshot', 'compare', 'a', 'b'); bad('snapshot', 'compare', 'a', 'b', 'c', '--allow', 'moved'); bad('run', 'a', '--pairs'); bad('run', 'a', '--project', 'b'); bad('preflight', 'a', '--out', 'x');
  assert.deepEqual(parseCli(['snapshot', 'compare', 'a', 'b', 'c', '--allow', 'added, changed']).allow, ['added', 'changed']);
  assert.equal(parseCli(['preflight', 'a', '-p', 'b']).place, 'b');
});
