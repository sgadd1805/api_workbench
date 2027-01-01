// AWS Batch: main/aws.js against a small stand-in that checks signatures, and what the page makes of the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startAws, KEY, SECRET, TOKEN, PASTED } from './fixtures/aws.mjs';

globalThis.window = { electronAPI: {} };
const { DB, addProject } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { stripSecrets, exportNative, importCollection } = await import('../renderer/app/collection.js');
const { mergeJobs, logText, addLines, eventText } = await import('../renderer/app/aws.js');
const require = createRequire(import.meta.url);
const { createAws, parseCredentials, readProfiles, filterPattern, sign, detailOf, CALLS } = require('../main/aws.js');
const { secretValues } = require('../main/secrets.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aws-')), at = { project: 'p1', source: 'pasted', region: 'eu-west-1' };
const files = { AWS_CONFIG_FILE: path.join(root, 'config'), AWS_SHARED_CREDENTIALS_FILE: path.join(root, 'credentials') };
let cloud, ask, env;
before(async () => { cloud = await startAws(); env = { ...files, AWS_ENDPOINT_URL: cloud.url }; ask = createAws({ env, wait: async () => {} }); });
after(async () => { await cloud.stop(); fs.rmSync(root, { recursive: true, force: true }); });

test('the signature is the one in the AWS documentation\'s example', () => {
  const h = sign({ method: 'GET', url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, service: 'iam', region: 'us-east-1', creds: { key: 'AKIDEXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' }, now: new Date('2015-08-30T12:36:00Z') });
  assert.match(h.authorization, /SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/);
});

test('credentials are found in every form they are copied in', () => {
  const want = { key: KEY, secret: SECRET, token: TOKEN, expires: 0 };
  for (const text of [PASTED, `SET AWS_ACCESS_KEY_ID=${KEY}\r\nSET AWS_SECRET_ACCESS_KEY=${SECRET}\r\nSET AWS_SESSION_TOKEN=${TOKEN}`, `$Env:AWS_ACCESS_KEY_ID="${KEY}"\n$Env:AWS_SECRET_ACCESS_KEY="${SECRET}"\n$Env:AWS_SESSION_TOKEN="${TOKEN}"`,
    `[123456789012_Developer]\naws_access_key_id = ${KEY}\naws_secret_access_key = ${SECRET}\naws_session_token = ${TOKEN}`, `${KEY}\n${SECRET}\n${TOKEN}`]) assert.deepEqual(parseCredentials(text), want);
  assert.deepEqual(parseCredentials(JSON.stringify({ Credentials: { AccessKeyId: KEY, SecretAccessKey: SECRET, SessionToken: TOKEN, Expiration: '2026-03-02T10:00:00+00:00' } }, null, 2)), { ...want, expires: Date.parse('2026-03-02T10:00:00Z') });
  assert.throws(() => parseCredentials(`aws_access_key_id=${KEY}\naws_secret_access_key=${SECRET}`), /what was pasted: the session token$/);
  assert.throws(() => parseCredentials('hello'), /the access key id, the secret access key, the session token/);
  assert.equal(parseCredentials(`aws_access_key_id=AKIAMADEUPKEY0000000\naws_secret_access_key=${SECRET}`).token, ''); // a long-lived key has none
});

test('signing in: checked first, kept in memory, never told to the page', async () => {
  await assert.rejects(ask('jobs', { ...at, queue: 'nightly' }), /Sign in to AWS first/);
  await assert.rejects(ask('signIn', { ...at, text: PASTED.replace(KEY, 'ASIAWRONG00000000000') }), /doesn't accept these credentials/);
  await assert.rejects(ask('signIn', { ...at, text: PASTED.replace(SECRET, SECRET.replace('made', 'fake')) }), /secret access key doesn't belong/);
  for (const region of ['', 'evil.example/', 'eu-west-1.evil.example', 'x']) await assert.rejects(ask('signIn', { ...at, region, text: PASTED }), /region/);
  assert.equal((await ask('state', at)).ready, false); assert.deepEqual(ask.held(), []);
  const r = await ask('signIn', { ...at, text: PASTED }); assert.deepEqual(r, { who: { account: '123456789012', name: 'Developer' }, region: 'eu-west-1' });
  const s = await ask('state', at); assert.deepEqual([s.ready, s.who.name, s.expired], [true, 'Developer', false]);
  assert.ok(![SECRET, TOKEN, KEY].some((x) => JSON.stringify([r, s]).includes(x)));
  assert.deepEqual(ask.held(), [SECRET, TOKEN]); // for redaction
  assert.equal((await ask('state', { ...at, project: 'p2' })).ready, false); // each project has its own
  // The address that says whose they are can be blocked: Batch is asked then.
  cloud.state.denied.add('sts'); assert.equal((await ask('signIn', { ...at, text: PASTED })).who, null); cloud.state.denied.clear();
  await ask('signIn', { ...at, text: PASTED });
});

test('queues, and jobs by age, status and name', async () => {
  assert.deepEqual((await ask('queues', at)).queues, [{ name: 'adhoc', enabled: false, status: 'VALID' }, { name: 'nightly', enabled: true, status: 'VALID' }]);
  const q = { ...at, queue: 'nightly' }, ids = (r) => r.jobs.map((j) => j.id), one = await ask('jobs', q), two = await ask('jobs', { ...q, next: one.next });
  assert.deepEqual([ids(one), ids(two), two.next], [['job-1', 'job-2'], ['job-3'], '']);
  assert.deepEqual(ids(await ask('jobs', { ...q, show: 'FAILED' })), ['job-2']);
  const asked = () => JSON.parse(cloud.calls.at(-1).body);
  assert.deepEqual(ids(await ask('jobs', { ...q, name: 'invoices' })), ['job-3']); assert.deepEqual(asked().filters, [{ name: 'JOB_NAME', values: ['invoices*'] }]); // the old one is over a day old
  assert.deepEqual(ids(await ask('jobs', { ...q, name: 'invoices', show: 'week' })), ['job-3', 'job-400']);
  assert.deepEqual(ids(await ask('jobs', { ...q, name: 'inv*', show: 'SUCCEEDED' })), ['job-400']); assert.equal('jobStatus' in asked(), false); // AWS ignores it next to a name
  const kids = await ask('children', { ...at, job: 'job-3', kind: 'array' }); assert.deepEqual(kids.jobs.map((j) => [j.index, j.status]), [[0, 'SUCCEEDED'], [1, 'SUCCEEDED'], [2, 'RUNNING']]);
  await assert.rejects(ask('jobs', at), /Choose a job queue/); await assert.rejects(ask('job', { ...at, job: '../x' }), /Bad job id/); await assert.rejects(ask('job', { ...at, job: 'job-99' }), /no longer knows/); await assert.rejects(ask('constructor'), /Unknown operation/);
});

test('one job: its attempts\' logs, and no secrets from its settings', async () => {
  const { item } = await ask('job', { ...at, job: 'job-2' });
  assert.deepEqual([item.status, item.exitCode, item.why, item.reason, item.queue, item.definition, item.attempts, item.tries], ['FAILED', 3, 'Essential container in task exited', 'Out of stock', 'nightly', 'orders:7', 2, 2]);
  assert.deepEqual(item.logs.map((l) => [l.label, l.stream, l.group]), [['Attempt 1', 'orders/default/two-a', '/jobs/nightly'], ['Attempt 2', 'orders/default/two-b', '/jobs/nightly']]);
  assert.ok(!JSON.stringify(item).includes('hunter2')); assert.deepEqual(item.environment, [['DB_PASSWORD', '[REDACTED]'], ['MODE', 'full']]);
  assert.equal((await ask('job', { ...at, job: 'job-3' })).item.kind, 'array');
});
test('logs of several containers, of a retry that is going, and of other places', () => {
  const c = (name, stream, x = {}) => ({ name, logStreamName: stream, ...x }), aws = { logConfiguration: { logDriver: 'awslogs', options: { 'awslogs-group': '/a', 'awslogs-region': 'eu-west-2' } } };
  const many = detailOf({ jobId: 'x', jobName: 'x', status: 'SUCCEEDED', stoppedAt: 5, ecsProperties: { taskProperties: [{ containers: [c('app', 's1', aws), c('side', 's2')] }] }, attempts: [{ taskProperties: [{ containers: [c('app', 's1', { exitCode: 0 }), c('side', 's2')] }] }] });
  assert.deepEqual(many.logs.map((l) => [l.label, l.stream, l.group, l.region]), [['app', 's1', '/a', 'eu-west-2'], ['side', 's2', '/aws/batch/job', '']]);
  assert.deepEqual(detailOf({ jobId: 'x', status: 'RUNNING', container: { logStreamName: 'b' }, attempts: [{ container: { logStreamName: 'a', exitCode: 1 } }] }).logs.map((l) => [l.label, l.stream]), [['Attempt 1', 'a'], ['Attempt 2', 'b']]);
  assert.equal(detailOf({ jobId: 'x', status: 'FAILED', container: { logConfiguration: { logDriver: 'splunk' } } }).driver, 'splunk');
});

test('a log: from the end, further back, and what was added', async () => {
  const l = { ...at, group: '/jobs/nightly', stream: 'orders/default/one' }, all = await ask('log', l);
  assert.deepEqual([all.lines.length, all.lines[0][1], all.lines.at(-1)[1], all.older], [60, 'line 0', 'line 59', '']); // colours are gone
  assert.deepEqual((await ask('log', { ...l, newer: all.newer })).lines, []);
  cloud.state.fresh = Array.from({ length: 30 }, (_x, i) => `new ${i}`);
  const more = await ask('log', { ...l, newer: all.newer }); assert.deepEqual([more.lines.length, more.lines[0][1], more.lines.at(-1)[1]], [30, 'new 0', 'new 29']);
  assert.deepEqual((await ask('log', { ...l, newer: more.newer })).lines, []); cloud.state.fresh = [];
  cloud.state.lines = 200; const end = await ask('log', l), older = await ask('log', { ...l, older: end.older }); // more than is read at once
  assert.deepEqual([end.lines.length, end.lines[0][1], older.lines.length, older.lines[0][1], older.lines.at(-1)[1], older.older], [120, 'line 80', 80, 'line 0', 'line 79', '']); cloud.state.lines = 60;
  await assert.rejects(ask('log', { ...l, stream: 'deleted' }), /no such log/);
});

test('what can go wrong is said, and expired credentials are thrown away', async () => {
  cloud.state.throttle = 2; assert.equal((await ask('queues', at)).queues.length, 2); // asked again after a moment
  cloud.state.throttle = 99; await assert.rejects(ask('queues', at), /wait a moment/); cloud.state.throttle = 0;
  cloud.state.denied.add('describejobqueues'); await assert.rejects(ask('queues', at), /needs batch:DescribeJobQueues/); cloud.state.denied.clear();
  assert.equal((await ask('state', at)).ready, true);
  cloud.state.expired = true; await assert.rejects(ask('queues', at), (e) => e.expired && e.signIn && /have expired/.test(e.message)); cloud.state.expired = false;
  const s = await ask('state', at); assert.deepEqual([s.ready, s.expired, ask.held()], [false, true, []]); await assert.rejects(ask('queues', at), /have expired/);
  await assert.rejects(ask('signIn', { ...at, text: `${PASTED}aws_session_expiration=2020-01-01T00:00:00Z` }), /already expired/);
  let time = Date.now(); const timed = createAws({ env, now: () => time }); await timed('signIn', { ...at, text: `${PASTED}Expiration=${new Date(time + 3600e3).toISOString()}` });
  assert.equal((await timed('state', at)).ready, true); time += 3600e3; assert.deepEqual([(await timed('state', at)).expired, timed.held()], [true, []]);
  await ask('signIn', { ...at, text: PASTED }); await ask('signOut', at); assert.deepEqual([(await ask('state', at)).expired, ask.held()], [false, []]);
});

test('profiles and environment variables', async () => {
  fs.writeFileSync(files.AWS_CONFIG_FILE, `# made up\n[default]\nregion = eu-west-3\n[profile work]\nregion=eu-west-1\ns3 =\n  region = nested\naws_access_key_id = old\n[profile sso]\nsso_session = corp\nregion = eu-west-1\n[sso-session corp]\nregion = us-east-1\n`);
  fs.writeFileSync(files.AWS_SHARED_CREDENTIALS_FILE, `[work]\r\naws_access_key_id = ${KEY}\r\naws_secret_access_key = ${SECRET}\r\naws_session_token = ${TOKEN}\r\n`);
  const found = readProfiles(files); assert.deepEqual([[...found.keys()], found.get('work').aws_access_key_id, found.get('work').region], [['default', 'work', 'sso'], KEY, 'eu-west-1']);
  const work = { project: 'p1', source: 'profile', profile: 'work', region: '' }; assert.equal((await ask('signIn', work)).region, 'eu-west-1'); assert.equal((await ask('queues', work)).queues.length, 2);
  await assert.rejects(ask('signIn', { ...work, profile: 'none' }), /no profile none/);
  // Single sign-on is left to the AWS command line; its answer is kept until it expires.
  const ran = []; let answer = async () => JSON.stringify({ Version: 1, AccessKeyId: KEY, SecretAccessKey: SECRET, SessionToken: TOKEN, Expiration: new Date(Date.now() + 3600e3).toISOString() });
  const cli = createAws({ env, exec: async (exe, args) => { ran.push([exe, ...args].join(' ')); return answer(); } }), sso = { ...work, profile: 'sso' };
  await cli('queues', sso); await cli('queues', sso); assert.deepEqual(ran, ['aws configure export-credentials --profile sso --format process']);
  await cli('signOut', sso); answer = async () => { throw Object.assign(new Error('x'), { said: 'Error when retrieving token from sso: Token has expired and refresh failed' }); }; await assert.rejects(cli('queues', sso), (e) => e.sso && /has expired\. Sign in with single sign-on again/.test(e.message));
  answer = async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }; await assert.rejects(cli('queues', sso), /needs the AWS command line/);
  const vars = { project: 'p1', source: 'env', region: 'eu-west-1' }; await assert.rejects(ask('queues', vars), /started without/);
  assert.equal((await createAws({ env: { ...env, AWS_ACCESS_KEY_ID: KEY, AWS_SECRET_ACCESS_KEY: SECRET, AWS_SESSION_TOKEN: TOKEN, AWS_REGION: 'eu-west-1' } })('queues', { ...vars, region: '' })).queues.length, 2);
});

test('AWS files in another folder, and single sign-on', async () => {
  const dir = path.join(root, 'elsewhere'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config'), `[profile corp]\nsso_session = corp\nregion = eu-west-1\n[profile local]\nregion = eu-west-1\naws_access_key_id = ${KEY}\naws_secret_access_key = ${SECRET}\naws_session_token = ${TOKEN}\nendpoint_url = ${cloud.url}\n`);
  const here = { project: 'p9', source: 'profile', profile: 'corp', filesDir: dir }, s = await ask('state', here);
  assert.deepEqual([s.profiles, s.files, s.ready], [[{ name: 'corp', region: 'eu-west-1', sso: true }, { name: 'local', region: 'eu-west-1', sso: false }], path.join(dir, 'config'), true]);
  assert.equal((await ask('state', { ...here, filesDir: '' })).ready, false);
  // endpoint_url of a profile, such as LocalStack's, is used; one without encryption only on this computer
  assert.equal((await createAws({ env: files })('queues', { ...here, profile: 'local' })).queues.length, 2);
  fs.appendFileSync(path.join(dir, 'config'), '[profile bad]\nregion = eu-west-1\naws_access_key_id = a\naws_secret_access_key = b\nendpoint_url = http://evil.example\n');
  await assert.rejects(createAws({ env: files })('queues', { ...here, profile: 'bad' }), /https/);
  const ran = [], cli = createAws({ env, exec: async (exe, args, e, timeout) => { ran.push([args.join(' '), e.AWS_CONFIG_FILE, timeout > 60e3]); return JSON.stringify({ AccessKeyId: KEY, SecretAccessKey: SECRET, SessionToken: TOKEN }); } });
  await cli('ssoSignIn', here); await cli('queues', here);
  assert.deepEqual(ran, [['sso login --profile corp', path.join(dir, 'config'), true], ['configure export-credentials --profile corp --format process', path.join(dir, 'config'), false]]);
  await assert.rejects(cli('ssoSignIn', { ...here, profile: 'local' }), /doesn't use single sign-on/); await assert.rejects(cli('ssoSignIn', { ...here, profile: '--x' }), /single sign-on/); assert.equal(ran.length, 2);
});

test('CloudWatch: finding log groups, and searching one', async () => {
  await ask('signIn', { ...at, text: PASTED });
  const one = await ask('logGroups', at), two = await ask('logGroups', { ...at, next: one.next }); assert.deepEqual([[...one.groups, ...two.groups].map((g) => g.name), two.next], [['/aws/batch/job', '/ecs/orders', '/ecs/payments', '/jobs/nightly'], '']);
  assert.deepEqual((await ask('logGroups', { ...at, find: 'orders' })).groups, [{ name: '/ecs/orders', days: 30, bytes: 4_200_000 }]);
  const g = { ...at, group: '/ecs/orders', from: 0 }, all = await ask('events', g); assert.deepEqual([all.lines.length, all.lines[4].slice(1), all.next], [45, ['ERROR payment-service timed out 4', 'web/a', 'e4'], '']);
  assert.deepEqual((await ask('events', { ...g, filter: 'ERROR payment-service', stream: 'web/b' })).lines.map((l) => l[3]), ['e13', 'e31']);
  assert.equal(JSON.parse(cloud.calls.at(-1).body).filterPattern, 'ERROR "payment-service"');
  cloud.state.found = 6000; const much = await ask('events', g); assert.ok(much.next && much.lines.length < 6000); assert.equal((await ask('events', { ...g, next: much.next })).lines[0][3], `e${much.lines.length}`); cloud.state.found = 45;
  await assert.rejects(ask('events', { ...g, group: '/none' }), /no log group \/none in eu-west-1/); await assert.rejects(ask('events', at), /Choose a log group/);
  cloud.state.denied.add('log'); await assert.rejects(ask('logGroups', at), /needs logs:DescribeLogGroups/); cloud.state.denied.clear();
});
test('what is typed to filter by, and lines that arrive late', () => {
  assert.deepEqual(['', 'ERROR order_id', 'a/b c', '"as is"', '{ $.level = "x" }', '?a ?b', 'ERROR -skip', '%re.*%'].map(filterPattern), ['', 'ERROR order_id', '"a/b" c', '"as is"', '{ $.level = "x" }', '?a ?b', 'ERROR -skip', '%re.*%']);
  const have = [[1000, 'a', 's', '1'], [3000, 'c', 's', '3']]; assert.equal(addLines(have, [[3000, 'c', 's', '3']]), have);
  assert.deepEqual(addLines(have, [[2000, 'b', 't', '2'], [3000, 'c', 's', '3'], [4000, 'd', 's', '4']]).map((l) => l[1]), ['a', 'b', 'c', 'd']);
  assert.match(eventText([[Date.now(), 'x', 'web/a', '1']], true), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d  web\/a  x$/);
});
test('a project keeps its log groups; the folder of the AWS files stays on this computer', () => {
  DB.projects = []; const p = addProject('Orders'); applyConfig({ project: { aws: { logGroups: ['/ecs/orders', '/ecs/orders', ''] } } }, { project: p }); p.aws.filesDir = '/home/ana/aws';
  assert.deepEqual(exportConfig(p).config.project.aws, { logGroups: ['/ecs/orders'] }); assert.notEqual(addProject('Other').aws.logGroups, p.aws.logGroups);
  const out = exportNative(p); assert.ok(!out.includes('/home/ana')); assert.deepEqual(importCollection(out).aws.logGroups, ['/ecs/orders']);
  assert.equal(importCollection(out.replace('"filesDir": ""', '"filesDir": "/tmp/x"')).aws.filesDir, '');
});

test('nothing but reading was asked of AWS', () => {
  // The one request with an effect, and only for dead-letter queues: test/awsstore.test.mjs
  assert.deepEqual(Object.keys(CALLS).filter((c) => !/^(Get|List|Describe|Filter)|^(Query|Scan)$/.test(c)), ['ReceiveMessage']);
  const reads = new Set(['/', '/v1/describejobqueues', '/v1/listjobs', '/v1/describejobs']);
  assert.ok(cloud.calls.length > 30 && cloud.calls.every((c) => reads.has(c.path) && ['', 'Logs_20140328.GetLogEvents', 'Logs_20140328.DescribeLogGroups', 'Logs_20140328.FilterLogEvents'].includes(c.target)));
});

test('the project keeps settings only; exports leave the rest out', () => {
  DB.projects = []; const p = addProject('Orders'); assert.equal(p.aws.source, '');
  applyConfig({ project: { aws: { region: 'eu-west-1', queue: 'nightly', jobName: 'orders-', aws_secret_access_key: SECRET } } }, { project: p });
  assert.deepEqual([p.aws.source, p.aws.queue, JSON.stringify(p).includes(SECRET)], ['', 'nightly', false]);
  Object.assign(p.aws, { caFile: '/home/ana/ca.pem', proxy: 'http://ana:hunter2@proxy:8080' });
  assert.deepEqual(exportConfig(p).config.project.aws, { region: 'eu-west-1', queue: 'nightly', jobName: 'orders-' });
  assert.ok(secretValues({ projects: [p] }).includes(p.aws.proxy)); stripSecrets(p); assert.equal(p.aws.proxy, '');
  applyConfig({ project: { aws: { profile: 'work' } } }, { project: p }); assert.deepEqual([p.aws.source, exportConfig(p).config.project.aws.profile], ['profile', 'work']);
});
test('a list read further, and times before lines', () => {
  assert.deepEqual(mergeJobs([{ id: 'a', created: 1, status: 'RUNNING' }, { id: 'b', created: 3 }], [{ id: 'a', created: 1, status: 'FAILED' }]).map((j) => [j.id, j.status]), [['b', undefined], ['a', 'FAILED']]);
  assert.equal(logText([[0, 'x']], false), 'x'); assert.match(logText([[Date.now(), 'x'], [0, 'y']], true), /^\d\d:\d\d:\d\d {2}x\n--:--:-- {2}y$/);
});
