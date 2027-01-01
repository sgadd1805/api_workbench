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
  const say = [['cron(0 2 * * ? *)', '', 'every day at 02:00 UTC'], ['cron(30 6 ? * MON-FRI *)', 'America/New_York', 'weekdays at 06:30 New York time'], ['cron(0 0 L * ? *)', 'UTC', 'the last day of the month at 00:00 UTC'], ['rate(1 day)', '', 'every day'], ['rate(90 minutes)', '', 'every 90 minutes'],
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
  cloud.state.runsOf = (d) => { asked.push(d); return [{ jobId: 'g', jobName: 'by-hand', status: 'RUNNING', createdAt: T - 2000, startedAt: T - 1000 }, done(1, 65)]; };
  const r = await ask('jobRuns', { ...at, queue: 'nightly', definition: 'orders:7' });
  assert.deepEqual(asked, ['orders']); assert.deepEqual([r.going.map((j) => [j.id, j.since]), r.usual, r.of, r.last], [[['g', T - 1000]], 65 * 60e3, 1, T - 2000]);
});

test('schedules are only read', () => {
  const mine = Object.keys(CALLS).filter((op) => ['scheduler', 'events'].includes(CALLS[op].service)); assert.deepEqual(mine, ['ListSchedules', 'GetSchedule', 'ListRules', 'ListTargetsByRule']);
  assert.ok(cloud.calls.filter((c) => c.path.startsWith('/schedules')).every((c) => c.method === 'GET' && !c.body));
});
