// Filling in the Claude chat's setup from Claude Code's settings.json (main/claudesettings.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { setupFrom, readSetup, fileOf } = createRequire(import.meta.url)('../main/claudesettings.js');
const HOST = 'vpce-0a1b-c2.bedrock-runtime.eu-west-1.vpce.amazonaws.com', from = (env, more = {}) => setupFrom({ env: { CLAUDE_CODE_USE_BEDROCK: '1', ...env }, ...more });
const model = (env, more) => from({ ANTHROPIC_BEDROCK_BASE_URL: `https://${HOST}`, ...env }, more).values.model;

test('takes the profile, region, address and model, and nothing else', () => {
  const r = from({ AWS_PROFILE: 'dev', AWS_REGION: 'us-east-1', ANTHROPIC_BEDROCK_BASE_URL: `https://${HOST}/`, ANTHROPIC_MODEL: 'eu.anthropic.claude-opus-4-8', AWS_BEARER_TOKEN_BEDROCK: 'SECRETBEARER', ANTHROPIC_API_KEY: 'SECRETKEY', ANTHROPIC_CUSTOM_HEADERS: 'x: SECRETHEAD' }, { hooks: { x: 'SECRETHOOK' } });
  assert.deepEqual(r, { values: { profile: 'dev', region: 'eu-west-1', address: `https://${HOST}`, model: 'claude-opus-4-8' }, left: [] }); assert.doesNotMatch(JSON.stringify(r), /SECRET/);
});
test('a gateway, a key, no address: left out, and said', () => {
  const r = from({ AWS_ACCESS_KEY_ID: 'AKIASECRET', AWS_SECRET_ACCESS_KEY: 'SECRET', AWS_REGION: 'us-east-1', ANTHROPIC_BEDROCK_BASE_URL: 'https://me:SECRET@gateway.example.com/bedrock' });
  assert.deepEqual(r.values, { region: 'us-east-1' }); assert.match(r.left.join(' '), /signs in with a key.*company gateway/); assert.doesNotMatch(JSON.stringify(r), /SECRET|gateway\.example/);
  assert.match(from({ AWS_PROFILE: 'dev' }).left.join(), /no private Bedrock address. Leave that empty/);
  assert.equal(from({ AWS_PROFILE: 'dev', AWS_REGION: 'us-east-1', ANTHROPIC_MODEL: 'us.anthropic.claude-opus-4-8' }).values.model, 'claude-opus-4-8', 'known without an address too');
  assert.deepEqual(setupFrom({ model: 'opus', env: {} }), { values: {}, left: [] }); for (const odd of [null, [], 'x', { env: 'x' }, { env: { AWS_PROFILE: { a: 1 }, AWS_REGION: 'a\nb' } }]) assert.deepEqual(setupFrom(odd).values, {});
});
test('the model as Claude Code finds it', () => {
  assert.equal(model({ ANTHROPIC_DEFAULT_OPUS_MODEL: 'eu.anthropic.claude-opus-4-8[1m]' }, { model: 'opus' }), 'claude-opus-4-8');
  assert.equal(model({ ANTHROPIC_DEFAULT_SONNET_MODEL: 'global.anthropic.claude-sonnet-5' }, { model: 'sonnet' }), 'global.anthropic.claude-sonnet-5', 'another area than the app would take stays as it is');
  assert.equal(model({ ANTHROPIC_MODEL: 'claude-sonnet-5' }, { model: 'opus' }), 'claude-sonnet-5');
  const arn = 'arn:aws:bedrock:eu-west-1:123456789012:application-inference-profile/abc'; assert.equal(model({}, { model: 'claude-opus-4-7', modelOverrides: { 'claude-opus-4-7': arn } }), arn);
  assert.equal(model({}, { model: 'opus' }), undefined); assert.match(from({}, { model: 'claude-made-up' }).left.join(), /claude-made-up, isn't a Bedrock model id/); assert.equal(model({}), undefined);
});
test('Mantle has an address of its own', () => {
  const url = 'https://bedrock-mantle.us-east-1.api.aws/anthropic', r = setupFrom({ env: { CLAUDE_CODE_USE_MANTLE: '1', ANTHROPIC_BEDROCK_MANTLE_BASE_URL: url, ANTHROPIC_MODEL: 'anthropic.claude-opus-4-8' } });
  assert.deepEqual(r.values, { address: 'https://bedrock-mantle.us-east-1.api.aws', region: 'us-east-1', model: 'claude-opus-4-8' });
});
test('the file: where it is, missing, broken without quoting it, and never written', () => {
  assert.equal(fileOf({}, '/home/me'), path.join('/home/me', '.claude', 'settings.json')); assert.equal(fileOf({ CLAUDE_CONFIG_DIR: '/c' }, '/x'), path.join('/c', 'settings.json'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-cs-')), file = path.join(dir, 'settings.json');
  assert.throws(() => readSetup(file), /There is no/); fs.writeFileSync(file, '{"env": SECRET}'); assert.throws(() => readSetup(file), (e) => /isn't valid JSON/.test(e.message) && !/SECRET/.test(e.message));
  const text = '\uFEFF{"env":{"AWS_PROFILE":"dev"}}'; fs.writeFileSync(file, text); assert.equal(readSetup(file).values.profile, 'dev'); assert.equal(fs.readFileSync(file, 'utf8'), text); fs.rmSync(dir, { recursive: true });
});
test('the company\'s certificate file: from the settings, else from the app\'s own environment, and only a full path', () => {
  const at = path.resolve('/certs/ca.pem'), env = { CLAUDE_CODE_USE_BEDROCK: '1' };
  assert.equal(from({ NODE_EXTRA_CA_CERTS: at }).values.caFile, at); assert.equal(setupFrom({ env }, { NODE_EXTRA_CA_CERTS: at }).values.caFile, at);
  assert.equal(from({ NODE_EXTRA_CA_CERTS: 'ca.pem' }).values.caFile, undefined); assert.equal(setupFrom({ env: {} }, { NODE_EXTRA_CA_CERTS: at }).values.caFile, undefined);
});
