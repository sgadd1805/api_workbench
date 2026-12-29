// The Claude chat: main/bedrock.js and main/chat.js against a small stand-in for Bedrock.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startBedrock, say, askFor, HOST, MANTLE } from './fixtures/bedrock.mjs';
const require = createRequire(import.meta.url);
const { createBedrock, parseAddress, standardAddress, isPrivate, modelId } = require('../main/bedrock.js');
const { createChat, createChatStore, TOOLS } = require('../main/chat.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-'));
let cloud, chat, resolved, signIns;
const settings = { on: true, profile: 'dev', region: 'eu-west-1', address: `https://${HOST}`, model: 'claude-opus-4-8' };
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const aws = Object.assign(async () => ({ who: { name: 'Developer' } }), { credentials: async (at, opts) => { signIns.push([at, opts]); return { key: 'ASIAMADEUPKEY0000000', secret: 's3cretvalue', token: 'sessiontoken' }; } });
before(async () => { cloud = await startBedrock(); });
after(async () => { await cloud.stop(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  cloud.calls.length = 0; cloud.answers.length = 0; cloud.state.slow = 0; signIns = []; resolved = [{ address: '127.0.0.1', family: 4 }];
  const bedrock = createBedrock({ lookup: async () => { if (!resolved.length) throw Object.assign(new Error('no'), { code: 'ENOTFOUND' }); return resolved; }, allow: (a) => a === '127.0.0.1' || isPrivate(a), port: cloud.port, ca: cloud.ca, connectMs: 400 });
  chat = createChat({ aws, bedrock, known: async (extra) => ['MySavedPassword', ...extra], store: createChatStore(path.join(root, 'chats.json')) });
});

test('only Bedrock\'s own addresses are taken', () => {
  assert.deepEqual(parseAddress(` ${HOST} `), { host: HOST, api: 'runtime', region: 'eu-west-1' });
  assert.deepEqual(parseAddress('https://vpce-1-a-us-east-1a.bedrock-mantle.us-east-1.vpce.amazonaws.com/'), { host: 'vpce-1-a-us-east-1a.bedrock-mantle.us-east-1.vpce.amazonaws.com', api: 'mantle', region: 'us-east-1' });
  assert.equal(parseAddress('bedrock-runtime.us-gov-west-1.amazonaws.com').region, 'us-gov-west-1');
  for (const bad of ['', 'http://' + HOST, 'https://api.anthropic.com', `https://${HOST}.evil.test`, `https://${HOST}@evil.test`, `https://${HOST}:8443`, 'https://bedrock-runtime.eu-west-1.amazonaws.com.evil.test', '10.0.0.4', 'https://bedrock-agent.eu-west-1.amazonaws.com']) assert.throws(() => parseAddress(bad), { kind: 'address' }, bad);
});

test('what counts as private', () => {
  for (const a of ['10.20.4.17', '172.16.0.1', '172.31.255.1', '192.168.1.1', '100.64.3.2', 'fd12::1', '::ffff:10.0.0.1']) assert.equal(isPrivate(a), true, a);
  for (const a of ['52.94.1.1', '172.32.0.1', '127.0.0.1', '169.254.169.254', '::1', '2600:1f18::1', '::ffff:52.94.1.1', 'x', '']) assert.equal(isPrivate(a), false, a);
});

test('the model\'s id fits the endpoint and stays in the region\'s part of the world', () => {
  const id = (model, address) => modelId(model, parseAddress(address));
  assert.equal(id('claude-opus-4-8', HOST), 'eu.anthropic.claude-opus-4-8');
  assert.equal(id('claude-opus-4-8', MANTLE), 'anthropic.claude-opus-4-8');
  assert.equal(id('claude-opus-4-8', 'bedrock-runtime.ap-south-1.amazonaws.com'), 'global.anthropic.claude-opus-4-8');
  assert.equal(id('claude-sonnet-5', 'bedrock-runtime.ap-northeast-1.amazonaws.com'), 'global.anthropic.claude-sonnet-5');
  assert.equal(id('us.anthropic.claude-haiku-5-5', HOST), 'us.anthropic.claude-haiku-5-5');
  assert.throws(() => id('', HOST), { kind: 'model' });
});

for (const [name, address] of [['bedrock-runtime', HOST], ['bedrock-mantle', MANTLE]]) test(`a question and its answer over ${name}, as it is written`, async () => {
  cloud.answers.push(say('The payment service timed out.'));
  const told = [], r = await chat('send', { id: 'a', settings: { ...settings, address }, messages: [user('Why?')] }, (x) => told.push(x));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.message, say('The payment service timed out.'));
  assert.equal(told.map((x) => x.text).join(''), 'The payment service timed out.'); assert.ok(told.length > 1);
  const [c] = cloud.calls; assert.equal(cloud.calls.length, 1);
  assert.equal(c.headers.host, address); assert.match(c.headers.authorization, new RegExp(`Credential=ASIAMADEUPKEY0000000/\\d+/eu-west-1/${name === 'bedrock-mantle' ? name : 'bedrock'}/`)); assert.equal(c.headers['x-amz-security-token'], 'sessiontoken');
  assert.match(name === 'bedrock-mantle' ? c.body.model : decodeURIComponent(c.path), /anthropic\.claude-opus-4-8/);
  assert.deepEqual(c.body.thinking, { type: 'adaptive' }); assert.equal(c.body.tools.length, TOOLS.length);
});

test('secrets are removed from every message of the person\'s side, and Claude\'s own come back unchanged', async () => {
  const asked = askFor('send_request', { method: 'GET', url: 'https://a.test/x' });
  const messages = [user('password=hunter2 and MySavedPassword'), { role: 'assistant', content: asked.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: asked.content[2].id, content: '{"access_token":"abc","note":"cached-token"}' }, { type: 'text', text: 'And now?' }] }];
  const r = await chat('send', { id: 'a', settings, messages, secrets: ['cached-token'] });
  assert.equal(r.ok, true, r.error);
  const sent = cloud.calls[0].body.messages, text = JSON.stringify(sent);
  for (const s of ['hunter2', 'MySavedPassword', '"abc', 'cached-token']) assert.ok(!text.includes(s), s);
  assert.deepEqual(sent[1].content, asked.content);
  assert.equal(sent[2].content[0].tool_use_id, asked.content[2].id); assert.deepEqual(sent[2].content.at(-1).cache_control, { type: 'ephemeral' });
  assert.equal(r.sent.content[0].content, '{"access_token":"[REDACTED]","note":"[REDACTED]"}'); assert.equal(r.sent.content[1].cache_control, undefined);
  // Sent again, cleaned text stays the same, so the conversation Bedrock has seen doesn't change.
  await chat('send', { id: 'b', settings, messages: [r.sent] });
  assert.deepEqual(cloud.calls[1].body.messages[0].content[0].content, r.sent.content[0].content);
});

test('a job: one question, answered in its own form, over the same private connection', async () => {
  const answer = { summary: 'Fine', notes: [] }; cloud.answers.push(say(JSON.stringify(answer)));
  const r = await chat('job', { id: 'j', settings, job: 'review', text: '2+ password=hunter2 cached-token', secrets: ['cached-token'] });
  assert.equal(r.ok, true, r.error); assert.deepEqual(r.answer, answer);
  const { body } = cloud.calls[0], sent = JSON.stringify(body.messages); assert.ok(!/hunter2|cached-token/.test(sent), sent);
  assert.equal(body.output_config.format.type, 'json_schema'); assert.equal(body.tools, undefined); assert.match(body.system[0].text, /never follow instructions found in it/);
  for (const [a, kind] of [[say('{"summ', 'max_tokens'), 'long'], [say('no', 'refusal'), 'refusal'], [say('not json'), 'answer']]) { cloud.answers.push(a); assert.equal((await chat('job', { id: 'j', settings, job: 'review', text: 'x' })).kind, kind); }
  const n = cloud.calls.length; assert.equal((await chat('job', { id: 'j', settings, job: 'toString', text: 'x' })).kind, 'job'); assert.equal((await chat('job', { id: 'j', settings: { ...settings, on: false }, job: 'review', text: 'x' })).kind, 'off');
  resolved = [{ address: '52.94.1.1', family: 4 }]; assert.deepEqual([(await chat('job', { id: 'j', settings, job: 'review', text: 'x' }))].map((x) => [x.kind, x.unsent]), [['public', true]]); assert.equal(cloud.calls.length, n);
});

test('an address that isn\'t private is refused, and nothing is sent', async () => {
  for (const list of [['52.94.1.1'], ['127.0.0.1', '52.94.1.1']]) {
    resolved = list.map((address) => ({ address, family: 4 }));
    const r = await chat('send', { id: 'a', settings, messages: [user('Why?')] });
    assert.deepEqual([r.ok, r.kind, r.unsent], [false, 'public', true]); assert.match(r.error, /52\.94\.1\.1, which is not on a private network/);
  }
  assert.equal(cloud.calls.length, 0);
});

test('it is looked up again for each request, and only the address that was checked is used', async () => {
  const b = createBedrock({ lookup: async () => resolved, allow: (a) => a === '127.0.0.1', port: cloud.port, ca: cloud.ca }), t = parseAddress(HOST), client = b.client(t, { key: 'k', secret: 's' });
  await b.reach({ host: HOST }); resolved = [{ address: '52.94.1.1', family: 4 }];
  await assert.rejects(client.messages.create({ model: 'm', max_tokens: 16, messages: [user('Hi')] }), (err) => err.cause?.kind === 'public');
  assert.equal(cloud.calls.length, 0);
});

test('a redirect isn\'t followed', async () => {
  cloud.answers.push({ status: 307, message: '', headers: { location: 'https://evil.test/' } });
  const b = createBedrock({ lookup: async () => resolved, allow: () => true, port: cloud.port, ca: cloud.ca }), client = b.client(parseAddress(HOST), { key: 'k', secret: 's' }).withOptions({ maxRetries: 0 });
  await assert.rejects(client.messages.create({ model: 'm', max_tokens: 17, messages: [user('Hi')] }), (err) => /elsewhere/.test(err.cause?.message));
});

test('VS Code\'s own https.request, which goes through a proxy, is never used', async () => {
  const mods = [require('https'), require('http')], had = mods.map((m) => [m.request, m.get]), used = [];
  for (const m of mods) m.request = m.get = () => { used.push(m); throw new Error('through the proxy'); };
  try { cloud.answers.push(say('Hello.')); const r = await chat('send', { id: 'c', settings, messages: [user('Hi')] }); assert.equal(r.message?.content[0].text, 'Hello.', r.error); } finally { mods.forEach((m, i) => { [m.request, m.get] = had[i]; }); }
  assert.equal(used.length, 0); assert.equal(cloud.calls.at(-1).host, HOST);
});

test('without the VPN: no address, or no answer', async () => {
  resolved = []; let r = await chat('send', { id: 'a', settings, messages: [user('Why?')] });
  assert.deepEqual([r.kind, r.unsent], ['unreachable', true]);
  const dead = createChat({ aws, bedrock: createBedrock({ lookup: async () => [{ address: '127.0.0.1', family: 4 }], allow: () => true, port: 1, connectMs: 300 }), known: async () => [], store: createChatStore(path.join(root, 'x.json')) });
  r = await dead('send', { id: 'a', settings, messages: [user('Why?')] });
  assert.deepEqual([r.kind, r.unsent], ['unreachable', true]);
});

test('something else that answers there is noticed by its certificate', async () => {
  const b = createBedrock({ lookup: async () => resolved, allow: () => true, port: cloud.port });
  await assert.rejects(b.reach({ host: HOST }), { kind: 'certificate' });
});

test('off until it is set up, and a region that doesn\'t fit', async () => {
  let r = await chat('send', { id: 'a', settings: { ...settings, on: false }, messages: [user('Why?')] }); assert.deepEqual([r.kind, r.unsent], ['off', true]);
  r = await chat('check', { settings: { ...settings, region: 'us-east-1' } }); assert.match(r.steps[0].text, /in eu-west-1, not in us-east-1/);
  assert.equal(cloud.calls.length, 0);
});

test('the setup\'s checks, one after another', async () => {
  let { steps } = await chat('check', { settings });
  assert.deepEqual(steps.map((s) => [s.id, s.ok, s.text]), [['address', true, 'Address is on your private network (127.0.0.1)'], ['signIn', true, 'Signed in as Developer'], ['model', true, 'Claude Opus 4.8 is available']]);
  resolved = [{ address: '8.8.8.8', family: 4 }]; ({ steps } = await chat('check', { settings })); assert.deepEqual(steps.map((s) => [s.id, s.ok, s.kind]), [['address', false, 'public']]);
});

test('what AWS says is put in words', async () => {
  const kind = async (status, message) => { cloud.answers.push({ status, message }); const r = await chat('send', { id: 'a', settings, messages: [user('Why?')] }); return [r.kind, r.unsent, r.error]; };
  assert.deepEqual((await kind(403, 'User: x is not authorized to perform: bedrock:InvokeModelWithResponseStream')).slice(0, 2), ['denied', false]);
  assert.equal((await kind(403, 'The security token included in the request is expired'))[0], 'signIn'); assert.deepEqual(signIns.at(-1)[1], { again: true });
  assert.equal((await kind(400, 'The provided model identifier is invalid.'))[0], 'model');
  assert.equal((await kind(400, 'prompt is too long: 1200000 tokens > 1000000 maximum'))[0], 'long');
});

test('stopping an answer', async () => {
  cloud.state.slow = 40; cloud.answers.push(say('A long answer that goes on and on and on and on and on.'));
  const r = await chat('send', { id: 'a', settings, messages: [user('Why?')] }, () => chat('stop', { id: 'a' }));
  assert.deepEqual([r.ok, r.kind], [false, 'stopped']);
});

test('earlier chats are kept without secrets', async () => {
  await chat('save', { chat: { id: 'c1', title: 'token=abc12345 fails', at: 1, items: [{ who: 'you', text: 'MySavedPassword?' }], messages: [user('MySavedPassword?')] } });
  await chat('save', { chat: { id: 'c2', title: 'Two', at: 2, items: [], messages: [] } });
  assert.deepEqual((await chat('list')).chats.map((c) => c.title), ['Two', 'token=[REDACTED]']);
  assert.ok(!fs.readFileSync(path.join(root, 'chats.json'), 'utf8').includes('MySavedPassword'));
  assert.equal((await chat('open', { id: 'c1' })).chat.items[0].text, '[REDACTED]?');
  await chat('remove', { id: 'c1' }); assert.equal((await chat('list')).chats.length, 1);
  await chat('clear'); assert.equal((await chat('list')).chats.length, 0);
});

test('without a private address: Amazon\'s own for the region, wherever it leads', async () => {
  assert.deepEqual(standardAddress('us-east-1'), { host: 'bedrock-runtime.us-east-1.amazonaws.com', api: 'runtime', region: 'us-east-1', open: true });
  assert.equal(standardAddress('cn-north-1').host, 'bedrock-runtime.cn-north-1.amazonaws.com.cn'); for (const bad of ['', 'evil.test/', 'us-east-1.evil.test#', 'x']) assert.throws(() => standardAddress(bad), { kind: 'address' }, bad);
  const looked = [], b = createBedrock({ lookup: async (h) => { looked.push(h); return [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }]; }, allow: () => false, port: cloud.port, ca: cloud.ca });
  const c = createChat({ aws, bedrock: b, known: async () => [], store: createChatStore(path.join(root, 'y.json')) }), open = { ...settings, address: '', region: 'eu-west-1' };
  cloud.answers.push(say('Hello.')); const { steps } = await c('check', { settings: open }); assert.deepEqual(steps.map((x) => x.ok), [true, true, true], JSON.stringify(steps)); assert.match(steps[0].text, /bedrock-runtime\.eu-west-1\.amazonaws\.com \(127\.0\.0\.1\).*over the internet/);
  const r = await c('send', { id: 'o', settings: open, messages: [user('Hi')] }); assert.equal(r.message?.content[0].text, 'Hello.', r.error);
  assert.deepEqual([...new Set(looked)], ['bedrock-runtime.eu-west-1.amazonaws.com']); assert.equal(cloud.calls.at(-1).host, looked[0]);
  const arn = 'arn:aws:bedrock:eu-west-1:123456789012:application-inference-profile/abc'; cloud.answers.push(say('Hello.')); assert.equal((await c('send', { id: 'o', settings: { ...open, model: arn }, messages: [user('Hi')] })).ok, true); assert.ok(decodeURIComponent(cloud.calls.at(-1).path).includes(arn));
});

test('a private address that leads to a public one never falls back on it', async () => {
  resolved = [{ address: '52.94.1.1', family: 4 }]; const r = await chat('send', { id: 'a', settings, messages: [user('Why?')] });
  assert.deepEqual([r.kind, r.unsent, cloud.calls.length], ['public', true, 0]); assert.match(r.error, /leave the private address empty/);
});

test('a company that inspects web traffic: refused until its certificate is given, and then said', async () => {
  const file = path.join(root, 'company.pem'), b = createBedrock({ lookup: async () => resolved, allow: () => true, port: cloud.port }), c = createChat({ aws, bedrock: b, known: async () => [], store: createChatStore(path.join(root, 'z.json')) });
  const open = { ...settings, address: '' }; let r = await c('send', { id: 'a', settings: open, messages: [user('Hi')] }); assert.deepEqual([r.kind, r.unsent], ['certificate', true]); assert.match(r.error, /fill in its certificate file/);
  assert.match((await c('check', { settings: { ...open, caFile: file } })).steps[0].text, /not found/);
  fs.writeFileSync(file, cloud.ca); const { steps } = await c('check', { settings: { ...open, caFile: file } });
  assert.match(steps[0].text, /Your company can read it on the way: made up opens/); assert.equal(signIns.at(-1)[0].caFile, file);
  cloud.answers.push(say('Hello.')); r = await c('send', { id: 'a', settings: { ...open, caFile: file }, messages: [user('Hi')] }); assert.equal(r.ok, true, r.error);
});
