// What AWS starts by itself: main/awsschedules.js against the stand-in of fixtures/aws.mjs, and renderer/shared/awscron.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startAws, PASTED } from './fixtures/aws.mjs';
import { inWords, nextStarts, parseAws } from '../renderer/shared/awscron.js';

const require = createRequire(import.meta.url), { createAws, CALLS } = require('../main/aws.js');
const at = { project: 'p1', source: 'pasted', region: 'eu-west-1' };
let cloud, ask;
before(async () => { cloud = await startAws(); ask = createAws({ env: { AWS_CONFIG_FILE: '/none', AWS_SHARED_CREDENTIALS_FILE: '/none', AWS_ENDPOINT_URL: cloud.url }, wait: async () => {} }); await ask('signIn', { ...at, text: PASTED }); });
after(() => cloud.stop());

const AFTER = Date.parse('2027-01-02T01:28:00Z');
const starts = (expression, o = {}) => nextStarts(expression, { after: AFTER, n: 2, ...o }).map((t) => new Date(t).toISOString().slice(0, 16));

test('the next starts of AWS\'s own kind of cron', () => {
  assert.deepEqual(starts('cron(0 2 * * ? *)'), ['2027-01-02T02:00', '2027-01-03T02:00']);
  assert.deepEqual(starts('cron(30 6 ? * 2-6 *)', { zone: 'America/New_York' }), ['2027-01-04T11:30', '2027-01-05T11:30']); // 1 is Sunday
  assert.deepEqual(starts('cron(0 9 ? * 3#2 *)'), ['2027-01-12T09:00', '2027-02-09T09:00']); assert.deepEqual(starts('cron(0 9 ? * FRIL *)'), ['2027-01-29T09:00', '2027-02-26T09:00']);
  assert.deepEqual(starts('cron(0 0 L * ? *)'), ['2027-01-31T00:00', '2027-02-28T00:00']); assert.deepEqual(starts('cron(0 9 3W * ? *)'), ['2027-01-04T09:00', '2027-02-03T09:00']);
  assert.deepEqual(starts('cron(0/30 20-2 ? * MON *)', { n: 3 }), ['2027-01-04T00:00', '2027-01-04T00:30', '2027-01-04T01:00']); // hours past midnight
  assert.deepEqual(starts('cron(0 1 29 2 ? *)'), ['2028-02-29T01:00', '2032-02-29T01:00']); assert.deepEqual(starts('cron(0 1 30 2 ? *)'), []); assert.deepEqual(starts('cron(0 1 1 1 ? 2026)'), []);
});

test('when clocks change, a time that doesn\'t exist is skipped and one that comes twice counts once, the second time', () => {
  const zone = 'America/Los_Angeles';
  assert.deepEqual(starts('cron(30 2 * * ? *)', { zone, after: Date.parse('2027-03-13T12:00Z') }), ['2027-03-15T09:30', '2027-03-16T09:30']);
  assert.deepEqual(starts('cron(30 1 * * ? *)', { zone, after: Date.parse('2027-11-06T12:00Z') }), ['2027-11-07T09:30', '2027-11-08T09:30']);
});

test('rates, single starts and a schedule\'s own limits', () => {
  assert.deepEqual(starts('rate(6 hours)', { base: AFTER - 3600e3 }), ['2027-01-02T06:28', '2027-01-02T12:28']); assert.deepEqual(starts('rate(6 hours)'), []); // nobody knows since when
  assert.deepEqual(starts('at(2027-01-05T08:00:00)', { zone: 'Europe/Paris' }), ['2027-01-05T07:00']); assert.deepEqual(starts('at(2026-01-05T08:00:00)'), []);
  assert.deepEqual(starts('cron(0 2 * * ? *)', { until: AFTER + 3600e3 }), ['2027-01-02T02:00']); assert.deepEqual(starts('cron(0 2 * * ? *)', { from: AFTER + 86400e3 * 3, n: 1 }), ['2027-01-05T02:00']);
});

test('what isn\'t understood is an error, never a wrong time', () => {
  for (const bad of ['', 'cron(0 2 * * *)', 'cron(0 2 * * * *)', 'cron(0 25 * * ? *)', 'cron(0 2 L-3 * ? *)', 'cron(0 2 ? * 2#1,3#2 *)', 'rate(0 days)', 'rate(2 weeks)', 'at(tomorrow)', 'cron(0/0 2 * * ? *)']) assert.throws(() => parseAws(bad), undefined, bad);
  assert.equal(inWords('cron(0 2 L-3 * ? *)'), 'cron(0 2 L-3 * ? *)');
});

test('schedules in words', () => {
  const say = [['cron(0 2 * * ? *)', '', 'every day at 02:00 UTC'], ['cron(30 6 ? * MON-FRI *)', 'America/New_York', 'weekdays at 06:30 New York time'], ['cron(0 0 L * ? *)', 'UTC', 'the last day of the month at 00:00 UTC'], ['rate(1 day)', '', 'every day'], ['cron(0 6 ? * MON-SAT *)', '', 'Monday to Saturday at 06:00 UTC'], ['rate(90 minutes)', '', 'every 90 minutes'],
    ['cron(0/15 * * * ? *)', '', 'every 15 minutes'], ['cron(5 * * * ? *)', '', 'every hour at :05 UTC'], ['at(2027-01-05T08:00:00)', 'Europe/Paris', 'once, on 5 Jan 2027 at 08:00 Paris time'], ['cron(0/7 3-9 ? * MON *)', '', 'cron(0/7 3-9 ? * MON *)']];
  for (const [e, zone, words] of say) assert.equal(inWords(e, zone), words);
});

test('Batch jobs of both places, without what they are given', async () => {
  const { schedules, sources } = await ask('schedules', at), by = Object.fromEntries(schedules.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(by).sort(), ['late', 'off', 'orders-export-nightly', 'stock-sync']); assert.ok(sources.scheduler.ok && sources.rule.ok);
  const { job, queue, definition, zone, on, flexible, base } = by['orders-export-nightly']; assert.deepEqual([job, queue, definition, zone, on, flexible, base], ['orders-export', 'nightly', 'orders', 'UTC', true, 0, 1767225600500]);
  assert.deepEqual([by.late.zone, by.late.group, by.late.flexible, by.off.on], ['America/New_York', 'shop', 15, false]); assert.deepEqual([by['stock-sync'].queue, by['stock-sync'].definition, by['stock-sync'].base], ['nightly', 'stock:3', 0]);
  const all = (await ask('schedules', { ...at, all: true })).schedules; assert.deepEqual(all.filter((s) => !s.batch).map((s) => [s.kind, s.target]), [['Lambda', 'ping'], ['Step Functions', 'month-end']]);
  assert.ok(!JSON.stringify(all).includes('hunter2'));
});

test('one place that may not be read doesn\'t hide the other', async () => {
  cloud.state.denied.add('ListSchedules'); let r = await ask('schedules', at);
  assert.deepEqual([r.schedules.map((s) => s.name), r.sources.scheduler.denied, r.sources.rule.ok], [['stock-sync'], true, true]); assert.match(r.sources.scheduler.error, /needs scheduler:ListSchedules/);
  cloud.state.denied.clear(); cloud.state.denied.add('GetSchedule').add('ListTargetsByRule'); r = await ask('schedules', at); assert.match(r.sources.scheduler.error, /needs scheduler:GetSchedule/); assert.match(r.sources.rule.error, /needs events:ListTargetsByRule/); cloud.state.denied.clear();
  cloud.state.expired = true; await assert.rejects(ask('schedules', at), /expired/); cloud.state.expired = false; await ask('signIn', { ...at, text: PASTED });
});

test('how long a job usually takes, and which runs are still going', async () => {
  const T = AFTER, asked = [], done = (i, minutes) => ({ jobId: `d${i}`, jobName: `by-hand-${i}`, status: 'SUCCEEDED', createdAt: T - i * 86400e3, startedAt: T - i * 86400e3, stoppedAt: T - i * 86400e3 + minutes * 60e3 });
  cloud.state.runsOf = (d) => { asked.push(d); return [{ jobId: 'g', jobName: 'by-hand', status: 'RUNNING', createdAt: T - 2000, startedAt: T - 1000 }, ...[65, 60, 300, 70, 66, 1].map((m, i) => done(i + 1, m))]; }; // in pages of two
  const r = await ask('jobRuns', { ...at, queue: 'nightly', definition: 'orders:7' });
  assert.deepEqual([...new Set(asked)], ['orders']); assert.deepEqual([r.going.map((j) => [j.id, j.since]), r.usual, r.of, r.last], [[['g', T - 1000]], 66 * 60e3, 5, T - 2000]);
});

test('schedules are only read', () => {
  const mine = Object.keys(CALLS).filter((op) => ['scheduler', 'events'].includes(CALLS[op].service)); assert.deepEqual(mine, ['ListSchedules', 'GetSchedule', 'ListRules', 'ListTargetsByRule']);
  assert.ok(cloud.calls.filter((c) => c.path.startsWith('/schedules')).every((c) => c.method === 'GET' && !c.body));
});

// ---- what is close to a run, the page, and the question before a script

globalThis.window = { electronAPI: { storageSet: () => {} } };
const { addProject, currentPlace } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { awsState } = await import('../renderer/app/aws.js');
const { closeTo, overlapOf, runKey, startsOf } = await import('../renderer/shared/jobschedules.js');
const { groupsOf, wantRuns } = await import('../renderer/app/jobschedules.js');
const { closeHtml, jobSchedulesPageHtml } = await import('../renderer/app/views/jobschedules.js');
const { scanScript } = require('../main/pipelines.js'), { evaluate } = require('../main/preflight.js');

const MIN = 60e3, one = (f = {}) => ({ key: 'scheduler default/a', from: 'scheduler', name: 'a', group: 'default', on: true, expression: 'cron(0 2 * * ? *)', zone: 'UTC', start: 0, end: 0, base: 1, flexible: 0, batch: true, kind: 'AWS Batch', job: 'orders-export', queue: 'nightly', definition: 'orders', target: 'submitJob', ...f });
const fine = { scheduler: { ok: true, error: '', more: false }, rule: { ok: true, error: '', more: false } }, quiet = { going: [], usual: 0, of: 0, last: 0 };
const close = (schedules, runs = quiet, o = {}) => closeTo({ ask: async (op) => (op === 'schedules' ? { schedules, sources: o.sources || fine } : runs), queue: 'nightly', definition: 'orders', now: AFTER, ...o });

test('a start is close by the clock, or because the run would still be going', async () => {
  assert.deepEqual((await close([one()])).close.map((x) => x.at - AFTER), [32 * MIN]); assert.equal((await close([one()], quiet, { minutes: 30 })).close.length, 0);
  assert.equal((await close([one()], { ...quiet, usual: 65 * MIN }, { minutes: 30 })).close.length, 1); // still going at 02:00
  for (const other of [{ on: false }, { definition: 'stock' }, { batch: false }]) assert.equal((await close([one(other)])).close.length, 0);
  assert.equal((await close([one({ queue: 'other', definition: 'orders:7' })])).close.length, 1, 'the same job in another queue'); assert.equal((await close([one({ definition: 'stock' })], quiet, { definition: '' })).close.length, 1);
});

test('what can\'t be told is said', async () => {
  const half = { ...fine, scheduler: { ok: false, error: 'It needs scheduler:ListSchedules.', more: false } }; assert.deepEqual((await close([], quiet, { sources: half })).unsure, ['It needs scheduler:ListSchedules.']);
  const rate = one({ expression: 'rate(6 hours)', base: 0, from: 'rule' }); assert.match((await close([rate])).unsure[0], /doesn't say when/);
  const r = await close([rate], { ...quiet, last: AFTER - 5.5 * 60 * MIN }); assert.deepEqual([r.unsure, r.close[0].about, r.close[0].at - AFTER], [[], true, 30 * MIN]);
  assert.match((await close([one({ expression: 'cron(0 2 L-3 * ? *)' })])).unsure[0], /isn't understood/); assert.equal(startsOf(one({ zone: 'Nowhere/None' }), { now: AFTER }).why, 'unread');
});

test('a flexible start can still come after its time', () => {
  const now = Date.parse('2027-01-02T02:05:00Z'); assert.equal(startsOf(one({ flexible: 15 }), { now }).times[0], now - 5 * MIN); assert.ok(startsOf(one(), { now }).times[0] > now);
});

test('a run that is going now and the next start', () => {
  const runs = (since, usual) => ({ going: [{ id: 'g', name: 'x', status: 'RUNNING', since }], usual, of: 1, last: since });
  assert.deepEqual(overlapOf(one(), runs(AFTER - 18 * MIN, 65 * MIN), { now: AFTER, minutes: 10 }).ends, AFTER + 47 * MIN); assert.equal(overlapOf(one(), runs(AFTER - 50 * MIN, 65 * MIN), { now: AFTER, minutes: 10 }), null);
  assert.equal(overlapOf(one(), quiet, { now: AFTER }), null);
});

test('the preflight rule warns, blocks only when set to, and says when it can\'t tell', async () => {
  const real = Date.now, check = async (rule = {}, more = {}) => { const r = await evaluate({ preflight: { name: 'c', aws: { at, queue: 'nightly', definition: 'orders', ...more }, rules: [{ name: 'n', aws: 'schedule', value: '60', level: 'warn', ...rule }] } }, { askAws: ask }); return [r.outcome, r.rules[0].status, r.rules[0].found, r.rules[0].note]; };
  cloud.state.runsOf = () => []; const wide = String(25 * 60); // whatever the time is, 02:00 UTC is within 25 hours
  let r = await check({ value: wide }); assert.deepEqual(r.slice(0, 2), ['confirm', 'warn']); assert.match(r[2], /^next start /); assert.equal((await check({ value: wide, level: 'block' }))[0], 'refused');
  r = await check({}, { definition: 'nothing' }); assert.deepEqual(r.slice(0, 3), ['pass', 'pass', 'AWS has no schedule for it']);
  cloud.state.denied.add('ListRules'); r = await check({}, { definition: 'nothing' }); assert.deepEqual(r.slice(0, 3), ['confirm', 'warn', 'can\'t tell']); assert.match(r[3], /events:ListRules/); cloud.state.denied.clear();
  assert.deepEqual((await check({ value: 'soon' })).slice(0, 3), ['confirm', 'warn', 'can\'t tell']); assert.deepEqual((await check({ value: 'soon', level: 'block' })).slice(0, 2), ['refused', 'error']);
  cloud.state.runsOf = () => [{ jobId: 'g', jobName: 'by-hand', status: 'RUNNING', createdAt: real() - 1e6, startedAt: real() - 1e6 }]; assert.match((await check())[2], /^by-hand is going since/); cloud.state.runsOf = null;
});

test('the rule and the minutes go with the project\'s config', () => {
  const p = addProject('Shop'); applyConfig({ project: { name: 'Shop', aws: { closeMinutes: 30 } }, preflights: [{ name: 'c', jobDefinition: 'orders', rules: [{ aws: 'schedule' }, { aws: 'schedule', value: 90, level: 'block' }] }] }, p);
  assert.deepEqual(p.preflights[0].rules.map((r) => [r.value, r.level]), [['60', 'warn'], ['90', 'block']]); const out = exportConfig(p).config;
  assert.deepEqual(out.preflights[0].rules, [{ aws: 'schedule', value: '60' }, { aws: 'schedule', value: '90', level: 'block' }]); assert.equal(out.project.aws.closeMinutes, '30');
});

test('the jobs a script names', () => {
  const jobs = (s) => scanScript(s).jobs;
  assert.deepEqual(jobs('aws batch submit-job --job-name x \\\n  --job-queue "nightly" \\\n  --job-definition=orders:7\n'), [{ queue: 'nightly', definition: 'orders:7' }]);
  assert.deepEqual(jobs('aws batch submit-job --job-queue $Q --job-definition "orders-$ENV"\n# aws batch submit-job --job-definition old'), [{ queue: '', definition: '' }]); assert.deepEqual(jobs('aws batch list-jobs'), []);
});

test('the page and the question draw what was read, with nothing of it as markup', () => {
  const st = awsState(currentPlace().id), l = st.sched, evil = '<img src=x>'; st.me = { ready: true, region: 'eu-west-1', profiles: [] };
  Object.assign(l, { items: [one(), one({ key: 'b', name: evil, job: evil, queue: evil, definition: evil, group: evil, expression: 'rate(1 day)', base: 0, from: 'rule' }), one({ key: 'c', on: false, job: 'old' })], sources: fine, at: AFTER, open: 'scheduler default/a' });
  assert.deepEqual(wantRuns(l, AFTER).map((s) => s.job), ['orders-export', evil]);
  l.runs.set(runKey(one()), { going: [{ id: 'g', name: evil, status: 'RUNNING', since: AFTER - 18 * MIN }], usual: 65 * MIN, of: 5, last: 1 });
  assert.deepEqual(groupsOf(l, AFTER, '').map((g) => g.title).slice(-2), ['No known time', 'Won\'t start']);
  let html = jobSchedulesPageHtml(AFTER); assert.match(html, /probably overlap/); assert.match(html, /in 32 min/); assert.ok(!html.includes(evil)); l.open = 'b'; assert.ok(!jobSchedulesPageHtml(AFTER).includes(evil));
  Object.assign(l, { open: '', help: true, sources: { ...fine, rule: { ok: false, denied: true, error: 'no', more: false } } }); html = jobSchedulesPageHtml(AFTER); assert.match(html, /needs events:ListRules and events:ListTargetsByRule/); assert.match(html, /scheduler:GetSchedule/);
  const c = { close: [{ name: evil, at: Date.now() + 32 * MIN, usual: 65 * MIN, schedule: one({ key: evil }) }], going: [{ id: evil, name: evil, since: Date.now() }], unsure: [evil], named: false, as: evil }; assert.ok(!closeHtml(c).includes(evil)); assert.match(closeHtml(c), /still be going/);
  assert.match(closeHtml({ close: [], going: [], unsure: ['x'] }), /Can't tell/); assert.match(closeHtml({ error: evil }), /Can't tell/); assert.match(closeHtml(null), /Asking/);
});
