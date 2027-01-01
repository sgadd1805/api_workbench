// The AWS rules of a preflight check: main/awscheck.js and main/preflight.js against the stand-in for AWS, the shape of the rules in
// the app and in api-client.json, the command line, and the pipeline step.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startAws, KEY, SECRET, TOKEN } from './fixtures/aws.mjs';

globalThis.window = { electronAPI: {} };
const { addProject, normalizeProject } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig, riskyChanges } = await import('../renderer/app/config.js');
const { preflightDef, newAwsRule, newPreflight, newRule, preflightProblem } = await import('../renderer/app/database.js');
const { stepProblem, stepWhat, newStep } = await import('../renderer/app/pipelines.js');
const { checkHtml } = await import('../renderer/app/views/preflight.js');
const { main } = await import('../cli/main.mjs');
const require = createRequire(import.meta.url);
const { createAws } = require('../main/aws.js');
const preflight = require('../main/preflight.js');
const { tagOf, judgeVersion } = require('../main/awscheck.js');

let cloud, env, askAws, fresh;
const copy = (x) => JSON.parse(JSON.stringify(x));
before(async () => {
  cloud = await startAws(); fresh = copy({ queue: cloud.state.queue, compute: cloud.state.compute, versions: cloud.state.versions });
  env = { AWS_ACCESS_KEY_ID: KEY, AWS_SECRET_ACCESS_KEY: SECRET, AWS_SESSION_TOKEN: TOKEN, AWS_ENDPOINT_URL: cloud.url, AWS_REGION: 'eu-west-1' };
  askAws = createAws({ env, wait: async () => {} });
});
beforeEach(() => { Object.assign(cloud.state, copy(fresh), { expired: false }); cloud.state.denied.clear(); cloud.calls.length = 0; });
after(() => cloud.stop());

const RULES = [{ name: 'on', aws: 'queue', level: 'block' }, { name: 'compute', aws: 'compute', level: 'block', some: 'warn' }, { name: 'version', aws: 'version', op: 'number', value: '{{v}}', level: 'block' }];
const check = (rules = RULES, { queue = 'nightly', definition = 'orders', vars = { v: '42' }, ...more } = {}) => preflight.evaluate({ preflight: { id: 'f', name: 'Safe', rules, aws: { at: { project: 'p', source: 'env' }, queue, definition } }, vars, ...more }, { askAws });
const states = (r) => r.rules.map((x) => x.status);

test('all in place: it passes without a database, says where, and only reads', async () => {
  const r = await check();
  assert.deepEqual([r.ok, r.outcome, states(r)], [true, 'pass', ['pass', 'pass', 'pass']]);
  assert.deepEqual(r.aws.identity, { profile: '', account: '123456789012', name: 'Developer', region: 'eu-west-1' });
  assert.deepEqual(r.rules.map((x) => x.found), ['nightly: on', '2 of 2 can take jobs', '42']);
  assert.equal(cloud.calls.filter((c) => c.path === '/v1/describejobqueues').length, 1, 'the queue is asked for once');
  assert.ok(cloud.calls.every((c) => c.path === '/' || /^\/v1\/describe/.test(c.path)), 'nothing but AWS\'s questions');
});

test('the queue: off, invalid, being updated, unknown', async () => {
  const q = cloud.state.queue, one = async () => (await check([RULES[0]])).rules[0];
  q.state = 'DISABLED'; assert.deepEqual([(await one()).status, (await one()).found], ['block', 'nightly: off']);
  Object.assign(q, { state: 'ENABLED', status: 'INVALID', statusReason: 'No access.' }); let r = await one(); assert.deepEqual([r.status, r.note], ['block', 'nightly is invalid: No access.']);
  q.status = 'UPDATING'; assert.equal((await one()).status, 'pass');
  r = (await check([RULES[0]], { queue: 'other' })).rules[0]; assert.deepEqual([r.status, r.found], ['error', 'There is no job queue other in eu-west-1']);
});

test('compute: some can take jobs, none can, one is gone', async () => {
  const [a, b] = cloud.state.compute, one = async (x = {}) => check([{ ...RULES[1], ...x }]);
  b.state = 'DISABLED'; let r = await one();
  assert.deepEqual([r.outcome, r.rules[0].found, r.rules[0].note], ['confirm', '1 of 2 can take jobs', 'spot is turned off. Jobs can still run on on-demand.']);
  assert.equal((await one({ some: 'block' })).outcome, 'refused'); assert.equal((await one({ some: 'pass' })).outcome, 'pass');
  Object.assign(a, { status: 'INVALID', statusReason: 'CLIENT_ERROR - Not authorized' }); r = await one();
  assert.deepEqual([r.outcome, r.rules[0].note], ['refused', 'on-demand is invalid: CLIENT_ERROR - Not authorized. spot is turned off.']);
  assert.equal((await one({ some: 'pass' })).outcome, 'refused', '"go on" is for when some can');
  a.status = 'VALID'; a.computeResources.maxvCpus = 0; assert.match((await one()).rules[0].note, /on-demand may use 0 vCPUs/);
  cloud.state.compute = []; assert.match((await one()).rules[0].note, /on-demand was deleted/);
});

test('the version: the newest active one counts, over all pages', async () => {
  const one = async (v, op = 'number') => (await check([{ ...RULES[2], op }], { vars: { v } })).rules[0];
  assert.match((await one('43')).note, /^orders has no active version 43\. A job started now would use 42, with image registry\.example\.com:5000\/shop\/orders:1\.9\.0\.$/);
  assert.match((await one('41')).note, /has version 41, but it isn't the newest/);
  assert.equal((await one('1.9.0', 'image')).status, 'pass');
  const r = await one('1.8.2', 'image'); assert.deepEqual([r.status, r.found], ['block', '1.9.0 (expected 1.8.2)']); assert.match(r.note, /Version 41 has 1\.8\.2\./);
  for (const [v, re] of [['latest', /not a number/], ['', /no version to compare/]]) { const x = await one(v); assert.equal(x.status, 'error'); assert.match(x.found, re); }
  assert.match((await one('42', 'newer')).found, /Unknown test "newer"/);
  assert.match((await check([RULES[2]], { definition: 'nope' })).rules[0].found, /no active version, or doesn't exist/);
  assert.match((await check([RULES[2]], { definition: 'orders:42' })).rules[0].found, /without its version/);
  assert.match((await check([RULES[2]], { vars: {} })).rules[0].found, /\{\{v\}\} has no value/);
});

test('tags of images', () => {
  assert.deepEqual(['a', 'a:1', 'h:5000/a', 'h:5000/a:1.2@sha256:abc', 'a@sha256:0123456789abcdef'].map(tagOf), ['latest', '1', 'latest', '1.2', 'sha256:0123456789ab']);
  assert.equal(judgeVersion({ op: 'image', want: '2', name: 'x', versions: [{ number: 1, images: ['proxy:1', 'app:2'] }] }).ok, true, 'one of several containers has it');
});

test('what can\'t be asked blocks: no permission, an expired or missing sign-in, an unknown rule', async () => {
  cloud.state.denied.add('describecomputeenvironments'); let r = await check();
  assert.deepEqual(states(r), ['pass', 'error', 'pass']); assert.equal(r.outcome, 'refused'); assert.match(r.rules[1].found, /needs batch:DescribeComputeEnvironments/);
  cloud.state.denied.clear(); cloud.state.expired = true; r = await check([{ ...RULES[0], level: 'warn', allowOverride: true }]);
  assert.deepEqual([r.outcome, r.aws.signIn], ['refused', true]);
  cloud.state.expired = false; r = await preflight.evaluate({ preflight: { name: 'x', rules: RULES, aws: { at: { source: '' }, queue: 'nightly', definition: 'orders' } } }, { askAws }); assert.deepEqual([r.outcome, r.aws.signIn], ['refused', true]);
  assert.match((await check([{ name: 'x', aws: 'constructor' }])).rules[0].found, /Unknown AWS rule/);
});

test('a start that is overridden needs the queue\'s name', async () => {
  const task = { id: 't', name: 'Export', preflight: 'f', command: 'x' }, rule = { ...RULES[0], allowOverride: true }; cloud.state.queue.state = 'DISABLED';
  const go = (opts) => preflight.run({ preflight: { id: 'f', name: 'Safe', rules: [rule], aws: { at: { source: 'env' }, queue: '{{q}}', definition: '' } }, vars: { q: 'nightly' }, task, ...opts }, { askAws });
  const r = await go(); assert.deepEqual([r.outcome, r.confirm], ['confirm', 'nightly']);
  assert.match(preflight.consume({ ...task, pass: { runId: r.runId, confirm: '' } }).error, /Type nightly to start anyway/);
  assert.match(preflight.consume({ ...task, pass: { runId: r.runId, confirm: 'nightly' } }).note, /"Safe" on nightly: started anyway/);
});

test('database rules still need a connection; AWS rules don\'t', () => {
  const f = newPreflight({ rules: [newAwsRule('queue')] }); assert.equal(preflightProblem(f), '');
  f.rules.push(newRule()); assert.match(preflightProblem(f), /connection/); assert.match(preflightProblem(newPreflight()), /rule/);
});

test('api-client.json: there and back, unchanged, and reviewed when it changes', async () => {
  const cfg = { version: 1, project: { name: 'Shop', aws: { region: 'eu-west-1', profile: 'work' } }, preflights: [{ name: 'Safe', queue: 'nightly', jobDefinition: 'orders', rules: [{ name: 'on', aws: 'queue', allowOverride: true }, { aws: 'compute', some: 'block' }, { aws: 'version', op: 'image', value: '{{tag}}', level: 'warn' }] }],
    pipelines: [{ name: 'Export', steps: [{ type: 'preflight', preflight: 'Safe' }] }] };
  const p = addProject('Shop'); assert.deepEqual(applyConfig(copy(cfg), { project: p }).warnings, []); assert.deepEqual(riskyChanges(copy(cfg), { project: p }), []);
  const file = exportConfig(p).config, other = copy(cfg); other.preflights[0].queue = 'adhoc'; other.preflights[0].rules.pop(); assert.equal(riskyChanges(other, { project: p }).length, 2);
  assert.deepEqual(file.preflights, cfg.preflights); assert.deepEqual(file.pipelines[0].steps, cfg.pipelines[0].steps);
  const def = preflightDef(p, p.preflights[0].id); assert.deepEqual([def.aws.queue, def.aws.definition, def.aws.at.profile, def.rules[1].name], ['nightly', 'orders', 'work', 'Its compute is healthy']);
  const s = p.pipelines[0].steps[0]; assert.equal(s.preflightId, p.preflights[0].id); assert.deepEqual([stepProblem(p, s), stepWhat(p, s)], ['', '3 AWS rules']);
  assert.match(stepProblem(p, newStep('preflight')), /Choose a check/);
  assert.match(applyConfig({ version: 1, project: { name: 'Shop' }, preflights: [{ name: 'Safe', rules: [{ aws: 'moon' }] }] }, { project: p }).warnings.join(), /unknown AWS rule "moon"/);
});

test('an older project gets the new fields', () => {
  const p = normalizeProject({ id: 'o', name: 'Old', preflights: [{ id: 'f', name: 'F', databaseId: '', rules: [{ id: 'r', queryId: '', op: 'show' }] }] });
  assert.deepEqual([p.preflights[0].queue, p.preflights[0].definition, preflightDef(p, 'f').aws], ['', '', undefined]);
});

test('the result on screen escapes what AWS says', async () => {
  Object.assign(cloud.state.queue, { status: 'INVALID', statusReason: '<img src=x>' });
  const html = checkHtml(await check()); assert.ok(!html.includes('<img')); assert.match(html, /✕ Blocked/); assert.match(html, /Open AWS Batch/);
});

test('the command line: its own sign-in, notes and exit codes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awscli-')), file = path.join(dir, 'api-client.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, project: { name: 'Jobs', aws: { region: 'eu-west-1' } }, preflights: [{ name: 'Safe', queue: 'nightly', jobDefinition: 'orders', rules: [{ name: 'on', aws: 'queue' }, { name: 'version', aws: 'version', value: '{{v}}' }] }],
    pipelines: [{ name: 'Export', steps: [{ type: 'preflight', preflight: 'Safe' }, { type: 'tests', command: 'echo started' }] }] }));
  const run = async (v, e = env, command = ['preflight', 'Safe']) => { let out = ''; const w = { write: (s) => { out += s; } }; return { code: await main([...command, '--config', file, '--var', `v=${v}`], { stdout: w, stderr: w, env: e, cwd: dir }), out }; };
  let r = await run(42); assert.equal(r.code, 0, r.out); assert.match(r.out, /AWS · account 123456789012 · eu-west-1 · queue nightly/);
  r = await run(43); assert.equal(r.code, 1); assert.match(r.out, /BLOCK +version +42 \(expected 43\)\n +orders has no active version 43/); assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOKEN));
  r = await run(42, { AWS_ENDPOINT_URL: cloud.url }); assert.equal(r.code, 2);
  // In a pipeline, main/aws.js signs in with this process's own environment.
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]])); Object.assign(process.env, env);
  try {
    r = await run(42, env, ['pipeline', 'Export', '--verbose']); assert.equal(r.code, 0, r.out); assert.match(r.out, /PASS +1\/2 Safe/);
    r = await run(43, env, ['pipeline', 'Export', '--verbose']); assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL +1\/2 Safe +Blocked\. version: 42 \(expected 43\)/); assert.match(r.out, /SKIP +2\/2/); assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOKEN));
  } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(dir, { recursive: true, force: true });
});
