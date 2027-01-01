// Local AWS: what main/localaws.js creates and with what, starting, stopping and a port in use, what a task gets, the names found in code
// (main/awsnames.js), the AWS pages' sign-in to it, and the page with its project file and export. A small server here stands in for the stand-in.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), local = require('../main/localaws.js'), { look, namesIn, plainName } = require('../main/awsnames.js'), { createAws } = require('../main/aws.js');
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'localaws-')));
process.env.HOME = process.env.USERPROFILE = dir; // the stand-in's own folder goes there
const put = (files) => { for (const [f, text] of Object.entries(files)) { const at = path.join(dir, f); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); } };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

// Answers as AWS does, for what was created, and keeps what it was asked.
const SERVER = `
const http = require('http'), made = new Set();
module.exports = (asked) => http.createServer((req, res) => { let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
  const op = (req.headers['x-amz-target'] || '').split('.').at(-1), j = op ? JSON.parse(body) : {}; asked.push({ op: op || req.method + ' ' + req.url, j, body, auth: req.headers.authorization || '' });
  const say = (status, x) => { res.writeHead(status); res.end(typeof x === 'string' ? x : JSON.stringify(x)); }, gone = () => say(400, { __type: 'com.amazonaws#ResourceNotFoundException' }), has = (k) => made.has(k);
  if (op === 'GetQueueUrl') return has('q' + j.QueueName) ? say(200, { QueueUrl: 'http://127.0.0.1/000000000000/' + j.QueueName }) : say(400, { __type: 'com.amazonaws.sqs#QueueDoesNotExist' });
  if (op === 'GetQueueAttributes') return say(200, { Attributes: { QueueArn: 'arn:aws:sqs:us-east-1:000000000000:' + j.QueueUrl.split('/').at(-1) } });
  if (op === 'CreateQueue') { made.add('q' + j.QueueName); return say(200, { QueueUrl: 'http://127.0.0.1/000000000000/' + j.QueueName }); }
  if (op === 'DescribeTable') return has('t' + j.TableName) ? say(200, {}) : gone();
  if (op === 'CreateTable') { made.add('t' + j.TableName); return say(200, {}); }
  if (op === 'DescribeSecret' || op === 'GetParameter') return gone();
  if (op) return say(200, {});
  if (body.includes('CreateTopic')) return say(200, '<TopicArn>arn:aws:sns:us-east-1:000000000000:t</TopicArn>');
  if (req.method === 'GET') return has(req.url.split('?')[0]) || req.url.split('?')[0] === '/' ? say(200, '<ListAllMyBucketsResult><Buckets><Bucket><Name>invoices</Name></Bucket></Buckets></ListAllMyBucketsResult>') : say(404, '<Code>NoSuchBucket</Code>');
  if (req.method === 'PUT') made.add(req.url); say(200, '');
}); });`;
put({ 'server.cjs': SERVER });
const asked = [], server = require(path.join(dir, 'server.cjs'))(asked), port = await freePort(); await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
after(async () => { await local.stopAll(); server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { asked.length = 0; });
const item = (kind, name, more = {}) => ({ id: `${kind}-${name}`, kind, name, ...more });

test('everything is created in order, with test data and made-up keys; what fails is named, and the rest goes on', async () => {
  put({ 'data/orders.json': '[{"id":1},"plain"]', 'data/customers.json': '{"Items":[{"id":{"N":"7"},"vip":{"BOOL":true}},{"id":8,"tags":["a"],"none":null}]}', 'data/files/a b/c.txt': 'hello', 'data/bad.json': '{secret' });
  const s = await local.start({ id: 'a', kind: 'running', address: `127.0.0.1:${port}`, root: dir, items: [
    item('topic', 'events', { queues: 'orders' }), item('queue', 'orders', { deadLetter: 'orders-dead', tries: 2, file: 'data/orders.json' }), item('queue', 'orders-dead'), item('table', 'customers', { key: 'id', keyType: 'S', file: 'data/customers.json' }),
    item('bucket', 'invoices', { folder: 'data/files' }), item('secret', 'orders/db', { value: '' }), item('parameter', '/orders/size', { value: '200' }), item('queue', 'broken', { file: 'data/bad.json' }), item('bucket', 'nowhere', { folder: 'nope' })] });
  assert.equal(s.state, 'running');
  const r = Object.fromEntries(s.results.map((x) => [x.name, [x.state, x.note]]));
  assert.deepEqual(r, { 'orders-dead': ['created', ''], orders: ['created', '2 messages'], broken: ['failed', 'data/bad.json is not valid JSON'], customers: ['created', '2 items'], invoices: ['created', '1 file'], nowhere: ['failed', 'the folder nope is missing'], 'orders/db': ['created', ''], '/orders/size': ['created', ''], events: ['created', 'to orders'] });
  const of = (op) => asked.filter((x) => x.op === op).map((x) => x.j);
  assert.deepEqual(JSON.parse(of('CreateQueue')[1].Attributes.RedrivePolicy), { deadLetterTargetArn: 'arn:aws:sqs:us-east-1:000000000000:orders-dead', maxReceiveCount: '2' });
  assert.deepEqual(of('SendMessage').map((x) => x.MessageBody), ['{"id":1}', 'plain']);
  assert.deepEqual(of('PutItem').map((x) => x.Item), [{ id: { S: '7' }, vip: { BOOL: true } }, { id: { S: '8' }, tags: { L: [{ S: 'a' }] }, none: { NULL: true } }]);
  assert.ok(asked.some((x) => x.op === 'PUT /invoices/a%20b/c.txt' && x.body === 'hello'));
  assert.ok(asked.length && asked.every((x) => x.auth.includes('Credential=test/')));
  const again = await local.add({ id: 'a', root: dir, items: [item('queue', 'broken'), item('queue', 'orders')] });
  assert.equal(again.results.find((x) => x.name === 'broken').state, 'created'); assert.equal(again.results.find((x) => x.name === 'orders').state, 'kept'); assert.equal(again.results.length, 9);
});

test('the AWS pages read it under its own sign-in, and get no other address when it has stopped', async () => {
  const aws = createAws({ env: { AWS_ACCESS_KEY_ID: 'AKIDREAL', AWS_SECRET_ACCESS_KEY: 'real', AWS_ENDPOINT_URL: 'http://127.0.0.1:1' } }), at = { project: 'a', source: 'local' };
  assert.equal((await aws('state', at)).ready, true); assert.equal((await aws('state', at)).region, 'us-east-1');
  assert.deepEqual((await aws('s3Buckets', at)).buckets.map((b) => b.name), ['invoices']);
  assert.ok(asked.at(-1).auth.includes('Credential=test/'));
  await local.stop('a'); asked.length = 0;
  assert.equal((await aws('state', at)).ready, false);
  for (const [op, args] of [['s3Buckets', {}], ['queues', {}], ['sqsQueues', {}]]) await assert.rejects(aws(op, { ...at, region: 'eu-west-1', ...args }), /Local AWS isn't running|Choose the region/);
  assert.equal(asked.length, 0);
});

test('only an address on this computer', () => {
  assert.equal(local.portAt('http://localhost:4566/'), 4566); assert.equal(local.portAt('127.0.0.1:5000'), 5000);
  for (const a of ['http://example.com:4566', 'https://127.0.0.1:4566', 'http://127.0.0.1.example.com:1', 'http://127.0.0.1@example.com', '']) assert.throws(() => local.portAt(a), /address/);
});

test('a program is started without a real sign-in, used by a task, and stopped; a port in use names a free one', { skip: process.platform === 'win32' && 'the program here is a script' }, async () => {
  const program = path.join(dir, 'fake-python');
  put({ 'fake-python': `#!${process.execPath}\nconst a = process.argv; console.log('env ' + Object.keys(process.env).filter((k) => /^AWS_/.test(k)).join()); require('${dir}/server.cjs')([]).listen(+a[a.indexOf('-p') + 1], a[a.indexOf('-H') + 1]);` }); fs.chmodSync(program, 0o755);
  process.env.AWS_PROFILE = 'real';
  try {
    const p = await freePort(), def = { id: 'b', kind: 'moto', program, port: p, region: 'eu-west-1', items: [item('queue', 'q'), item('bucket', 'x', { folder: 'nope' })], root: dir };
    await assert.rejects(local.start({ ...def, port }), (e) => e.portInUse === port && e.free > port);
    const r = await local.ready(def); assert.equal(r.url, `http://127.0.0.1:${p}`); assert.equal(r.region, 'eu-west-1'); assert.deepEqual(r.problems, ['Local AWS: the bucket x was not created: the folder nope is missing']);
    const env = local.envFor({ PATH: '/bin', AWS_PROFILE: 'real', AWS_SESSION_TOKEN: 't', AWS_ENDPOINT_URL_S3: 'http://elsewhere' }, r);
    assert.equal(env.PATH, '/bin'); assert.equal(env.AWS_ENDPOINT_URL, r.url); assert.equal(env.AWS_ACCESS_KEY_ID, 'test'); assert.equal(env.AWS_REGION, 'eu-west-1');
    for (const k of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'AWS_ENDPOINT_URL_S3']) assert.ok(!(k in env)); assert.ok(!fs.existsSync(env.AWS_SHARED_CREDENTIALS_FILE));
    await assert.rejects(local.start({ ...def, id: 'c' }), /another project/);
    const noted = path.join(dir, '.api-workbench', 'local-aws', 'b', 'left.json'); assert.ok(fs.existsSync(noted));
    await local.stop('b'); assert.equal(local.stateOf('b').state, 'stopped'); assert.ok(!fs.existsSync(noted)); // gone by then, or it could take the next start's with it
    await new Promise((resolve, reject) => { http.get(r.url, () => reject(new Error('still there'))).on('error', resolve); });
    // The app was ended by force: what it left is ended by the next start, but not while that app is there.
    const code = `const l = require(${JSON.stringify(require.resolve('../main/localaws.js'))}); l.start(${JSON.stringify(def)}).then(() => process.kill(process.pid, 'SIGKILL'))`;
    spawnSync(process.execPath, ['-e', code]); const left = JSON.parse(fs.readFileSync(noted, 'utf8')); process.kill(left.pid, 0);
    fs.writeFileSync(noted, JSON.stringify({ ...left, app: process.ppid })); await assert.rejects(local.start(def), (e) => e.portInUse === p);
    fs.writeFileSync(noted, JSON.stringify(left)); const next = await local.start(def); assert.equal(next.state, 'running'); assert.notEqual(next.pid, left.pid); await local.stop('b');
    put({ broken: `#!${process.execPath}\nconsole.error('no good'); process.exit(3);` }); fs.chmodSync(path.join(dir, 'broken'), 0o755);
    await assert.rejects(local.start({ ...def, program: path.join(dir, 'broken') }), /didn't start: it ended with code 3/); assert.equal(local.stateOf('b').state, 'stopped');
  } finally { delete process.env.AWS_PROFILE; }
  await assert.rejects(local.start({ id: 'd', kind: 'floci', program: '', items: [] }), /Choose the Floci program/);
});

test('a task that uses it does not start without it', async () => {
  const windows = require.resolve('../main/windows.js'); require.cache[windows] ||= { id: windows, filename: windows, loaded: true, children: [], paths: [], exports: { broadcast() {} } };
  const tasks = require('../main/tasks.js'), r = await tasks.launch({ id: 't', name: 'Export', command: 'echo started', cwd: dir, localAws: { id: 'd', kind: 'floci', program: '', items: [] } });
  assert.equal(r.ok, false); assert.match(r.error, /Export was not started, because Local AWS isn't running/);
});

test('a run limited to an address list reaches its own stand-in, and no other port here', { skip: process.platform === 'win32' && 'the commands here are for a Unix shell' }, async () => {
  require('../main/netguard.js').setBase(path.join(dir, 'guard')); const tasks = require('../main/tasks.js'), other = await freePort(), stand = { id: 'limited', kind: 'running', address: `127.0.0.1:${port}`, items: [], root: dir };
  const r = await tasks.launch({ id: 'lim', name: 'Limited', command: `curl -s "$AWS_ENDPOINT_URL/"; curl -s http://127.0.0.1:${other}/; true`, cwd: dir, localAws: stand, network: { allow: [], stop: true } });
  assert.equal(r.ok, true, r.error);
  for (let i = 0; i < 100 && !['stopped', 'failed'].includes(tasks.stateOf('lim').state); i++) await new Promise((done) => { setTimeout(done, 100); });
  const s = tasks.stateOf('lim'); assert.equal(s.exitCode, 0); assert.ok(asked.some((x) => x.op === 'GET /')); assert.deepEqual(s.net.refused.map((x) => x.port), [other]); assert.deepEqual(s.net.passed, []);
  await local.stop('limited');
});

test('names in code and settings files: whole names only, no Kafka topics, no values', async () => {
  assert.equal(plainName('orders-${env:dev}'), 'orders-dev'); assert.equal(plainName('orders-${env}'), '');
  const code = namesIn('@SqsListener("orders-new")\nb.tableName("customers").bucket("UPPER")\nx = "arn:aws:sns:eu-west-1:123456789012:events";\n@KafkaListener(topics = "k")', 'A.java').map((x) => [x.kind, x.name, x.line]);
  assert.deepEqual(code.sort(), [['queue', 'orders-new', 1], ['table', 'customers', 2], ['topic', 'events', 3]].sort());
  put({ 'code/src/main/resources/application.yml': 'kafka:\n  topic: k\norders:\n  queue-name: orders-new\n  password: hunter2\nspring:\n  config:\n    import: "aws-secretsmanager:orders/db"\n', 'code/old/pom.xml': '<groupId>com.amazonaws</groupId>\n<artifactId>aws-java-sdk-s3</artifactId>', 'code/new/pom.xml': '<groupId>software.amazon.awssdk</groupId>' });
  const r = await look({ root: path.join(dir, 'code'), tasks: [{ id: 'o', cwd: 'old' }, { id: 'n', cwd: 'new' }] });
  assert.deepEqual(r.found.map((x) => [x.kind, x.name, x.file, x.line]), [['queue', 'orders-new', 'src/main/resources/application.yml', 4], ['secret', 'orders/db', 'src/main/resources/application.yml', 8]]);
  assert.deepEqual(r.old, ['o']); assert.ok(!JSON.stringify(r).includes('hunter2'));
});

test('the setup: a project file brings it and takes it along without secret values, and so do an export and encryption', async () => {
  const { DB, addProject, normalizeProject } = await import('../renderer/app/store.js'), { applyConfig, exportConfig, riskyChanges } = await import('../renderer/app/config.js'), { taskDef } = await import('../renderer/app/tasks.js'), { stripSecrets } = await import('../renderer/app/collection.js'), { sealSecrets } = require('../main/secrets.js');
  DB.settings.localAws = { floci: '/opt/floci', python: '' };
  const p = addProject('Orders'); p.codeFolder = dir; assert.equal(p.localAws, null);
  const cfg = { version: 1, localAws: { program: 'floci', port: 4600, create: [{ kind: 'queue', name: 'q', tries: 5, file: 'data/orders.json' }, { kind: 'secret', name: 's', value: 'from-a-file' }, { kind: 'bucket', name: 'ok-bucket', folder: '../outside' }, { kind: 'table', name: 'no-key' }, { kind: 'lambda', name: 'x' }] }, tasks: [{ name: 'Export', command: 'x', localAws: true }] };
  const r = applyConfig(cfg, { project: p }), said = r.warnings.join('\n');
  assert.deepEqual(p.localAws.items.map((x) => x.name), ['q', 's', 'ok-bucket']); assert.equal(p.localAws.items[1].value, ''); assert.equal(p.localAws.items[2].folder, '');
  for (const w of [/value was ignored/, /"\.\.\/outside" was left out/, /no-key.*name of the table's key/, /kind must be one of/]) assert.match(said, w);
  const def = taskDef(p, p.tasks[0]); assert.equal(def.localAws.id, p.id); assert.equal(def.localAws.program, '/opt/floci'); assert.equal(def.localAws.port, 4600); assert.equal(taskDef(p, { ...p.tasks[0], localAws: false }).localAws, null);
  assert.ok(riskyChanges({ tasks: [{ name: 'Export', localAws: false }] }, { project: p }).some((x) => x.field === 'use Local AWS'));
  p.localAws.items[1].value = 'typed'; const out = exportConfig(p); assert.ok(!JSON.stringify(out.config).includes('typed')); assert.match(out.warnings.join('\n'), /its value was left out/);
  assert.deepEqual(out.config.localAws.create[0], { kind: 'queue', name: 'q', tries: 5, file: 'data/orders.json' }); assert.equal(out.config.tasks[0].localAws, true); assert.ok(!JSON.stringify(out.config).includes('/opt/floci'));
  const sealed = sealSecrets({ projects: [structuredClone(p)] }, (v) => `x${v.length}`); assert.ok(!JSON.stringify(sealed).includes('typed'));
  assert.equal(stripSecrets(normalizeProject(structuredClone(p))).localAws.items[1].value, '');
});

test('the page says what was created, and offers what the code uses', async () => {
  const { DB, choosePlace, GENERAL, general } = await import('../renderer/app/store.js'), { localAwsPageHtml } = await import('../renderer/app/views/localaws.js'), { localAwsView, itemProblem, newItem, setupProblem } = await import('../renderer/app/localaws.js');
  const p = DB.projects[0], v = localAwsView(p.id), [q, s] = p.localAws.items; choosePlace(p);
  v.state = { id: p.id, state: 'running', url: 'http://127.0.0.1:4600', version: '2.8.0', kind: 'floci', results: [{ id: q.id, state: 'created', note: '2 messages' }, { id: s.id, state: 'failed', note: '<b>no' }] };
  v.looked = { ok: true, found: [{ kind: 'queue', name: 'q', path: '/a', file: 'a', line: 1 }, { kind: 'topic', name: 'events', path: '/a/B.java', file: 'a/B.java', line: 3 }], old: [] };
  const html = localAwsPageHtml(); assert.match(html, /Floci 2\.8\.0 · 1 thing there/); assert.match(html, /✓ created<\/span>, 2 messages/); assert.match(html, /&lt;b&gt;no/); assert.match(html, /data-name="events"/); assert.ok(!html.includes('data-name="q"')); assert.ok(!html.includes('typed'));
  choosePlace(general()); assert.equal(general().id, GENERAL); assert.match(localAwsPageHtml(), /<h3>Set up Local AWS<\/h3>/);
  assert.match(itemProblem(newItem('bucket', { name: 'Not_ok' }), []), /lower-case/); assert.match(itemProblem(newItem('queue', { name: 'q' }), [q]), /already/); assert.equal(itemProblem(newItem('table', { name: 'customers', key: 'id' }), []), '');
  assert.match(setupProblem({ kind: 'floci', port: 1, region: 'x' }, { floci: 'f' }), /port/); assert.match(setupProblem({ kind: 'running', address: 'http://example.com' }, {}), /on this computer/);
});
