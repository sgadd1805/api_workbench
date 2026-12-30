// The Morning page: since when it looks, what failed (renderer/app/failures.js), reviews that wait (main/gitlab.js), its rows, and when it opens by itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startGitlab, TOKEN } from './fixtures/gitlab.mjs';
import { startAws, PASTED } from './fixtures/aws.mjs';

const require = createRequire(import.meta.url), main = require('../main/schedules.js');
const { createConnections } = require('../main/connections.js'), { createGitlab } = require('../main/gitlab.js'), { createAws } = require('../main/aws.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'morning-')); main.setDir(path.join(root, 'runs'));
const noop = () => {}, answers = {};
globalThis.window = { addEventListener: noop, dispatchEvent: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), electronAPI: new Proxy({
  storageSet: noop, aws: (op, a) => answers.aws(op, a), gitlab: (op, a) => answers.gitlab(op, a), scheduleRuns: async ({ ids, all }) => ({ ok: true, runs: main.list(ids, null, all ? 40 : 1) }),
}, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: false, error: 'no' })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
globalThis.localStorage ||= { getItem: () => null, setItem: noop };
const { DB, S, addProject, general, normalizeDB } = await import('../renderer/app/store.js');
const { readBatch, readBuilds, readSchedules, brokenBuilds } = await import('../renderer/app/failures.js');
const { morning, sinceTime, sinceText, agoText, daysLeft, storyRows, summary, opensNow, dayOf, MORNING_DEFAULTS } = await import('../renderer/app/morning.js');
const { morningPageHtml } = await import('../renderer/app/views/morning.js');
const { morningFirst } = await import('../renderer/app/actions/morning.js');
const { stateKind } = await import('../renderer/app/rally.js');
const { SCHEDULE_DEFAULTS } = await import('../renderer/app/schedules.js');
const fresh = () => { Object.assign(DB, { projects: [], general: undefined, features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); Object.assign(morning, { at: 0, batch: null, builds: null, schedules: null, reviews: null, stories: null, draft: '' }); morning.busy.clear(); morning.all.clear(); };
const at = (...a) => new Date(...a).getTime(), told = (fn) => async (op, a) => { try { return { ok: true, ...await fn(op, a) }; } catch (err) { return { ok: false, error: err.message, signIn: !!err.signIn }; } };

let lab, cloud, gitlab, aws, server;
before(async () => {
  lab = await startGitlab(); cloud = await startAws();
  const store = createConnections({ file: path.join(root, 'c.json'), vault: { ready: async () => {}, active: () => false, encrypt: async (s) => s, decrypt: async (s) => s } });
  gitlab = createGitlab({ store, remotes: async (folder) => (folder === '/none' ? [] : [{ name: 'origin', url: `${lab.url}/shop/orders.git` }]) });
  server = (await gitlab('connect', { url: lab.url, token: TOKEN })).server.id;
  aws = createAws({ env: { AWS_CONFIG_FILE: path.join(root, 'a'), AWS_SHARED_CREDENTIALS_FILE: path.join(root, 'b'), AWS_ENDPOINT_URL: cloud.url }, wait: async () => {} });
  Object.assign(answers, { gitlab: told(gitlab), aws: told(aws) });
});
after(async () => { await lab.stop(); await cloud.stop(); fs.rmSync(root, { recursive: true, force: true }); });

test('since when: 17:00 on the last working day', () => {
  const wed = at(2026, 11, 30, 8), mon = at(2026, 11, 28, 8), sun = at(2026, 11, 27, 20);
  assert.deepEqual([wed, mon, sun].map((t) => sinceTime('evening', t)), [at(2026, 11, 29, 17), at(2026, 11, 25, 17), at(2026, 11, 25, 17)]);
  assert.equal(sinceText('evening', wed), 'since yesterday 17:00'); assert.match(sinceText('evening', mon), /^since \S+ 17:00$/); assert.doesNotMatch(sinceText('evening', mon), /yesterday/);
  assert.equal(sinceTime('day', wed), at(2026, 11, 29, 8));
  assert.deepEqual([10, 70, 60 * 30, 60 * 49].map((m) => agoText(wed - m * 60000, wed)), ['just now', '1 hour', '1 day', '2 days']);
  assert.deepEqual([daysLeft(new Date(2026, 11, 30, 23).toISOString(), wed), daysLeft(new Date(2027, 0, 4, 23).toISOString(), wed)], [1, 6]);
});

test('failed Batch jobs: every page, by when they stopped; a project that is not signed in is said, not hidden', async () => {
  fresh(); const p = addProject('Shop'); Object.assign(p.aws, { source: 'pasted', region: 'eu-west-1', queue: 'nightly' });
  let r = await readBatch(0); assert.deepEqual([r.items, r.checked, r.problems[0].signIn, r.problems[0].placeId], [[], 0, true, p.id]); assert.match(r.problems[0].text, /^Shop: not signed in to AWS/);
  await aws('signIn', { project: p.id, source: 'pasted', region: 'eu-west-1', text: PASTED });
  r = await readBatch(Date.now() - 16 * 60000); assert.deepEqual([r.items.map((x) => [x.id, x.where, x.why]), r.checked, r.problems], [[['job-2', 'Shop', 'Exit code 3: Essential container in task exited']], 1, []]);
  assert.equal((await readBatch(Date.now() - 14 * 60000)).items.length, 0, 'it stopped 15 minutes ago');
  p.aws.jobName = 'Orders*'; assert.equal((await readBatch(0)).items.length, 1); p.aws.jobName = 'invoices'; assert.equal((await readBatch(0)).items.length, 0);
  const q = addProject('Copy'); Object.assign(q.aws, { source: 'pasted', region: 'eu-west-1', queue: 'nightly' }); p.aws.jobName = '';
  await aws('signIn', { project: q.id, source: 'pasted', region: 'eu-west-1', text: PASTED }); r = await readBatch(0); assert.deepEqual([r.items.length, r.checked], [1, 2], 'one job of two projects is listed once');
});

test('AWS is asked for the next page until there is none', async () => {
  const pages = { '': { jobSummaryList: [{ jobId: 'a', jobName: 'x', createdAt: 5, stoppedAt: 900 }], nextToken: 't' }, t: { jobSummaryList: [{ jobId: 'b', jobName: 'x', createdAt: 1, stoppedAt: 950 }, { jobId: 'c', jobName: 'x', createdAt: 1, stoppedAt: 2 }] } };
  const http = await import('node:http'), asked = [], s = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { const a = JSON.parse(b); asked.push(a); res.end(JSON.stringify(pages[a.nextToken || ''])); }); });
  await new Promise((done) => { s.listen(0, '127.0.0.1', done); });
  try {
    const own = createAws({ env: { AWS_ACCESS_KEY_ID: 'k', AWS_SECRET_ACCESS_KEY: 's', AWS_ENDPOINT_URL: `http://127.0.0.1:${s.address().port}` } });
    const r = await own('failed', { project: 'p', source: 'env', region: 'eu-west-1', queue: 'q', since: 800 });
    assert.deepEqual([r.jobs.map((j) => j.id), r.more, asked.map((a) => a.jobStatus)], [['a', 'b'], false, ['FAILED', 'FAILED']]);
  } finally { s.closeAllConnections(); s.close(); }
});

test('GitLab pipelines: the default branch and your own, each project once', async () => {
  fresh(); const p = addProject('Shop'), q = addProject('Copy'); p.codeFolder = '/a'; q.codeFolder = '/b'; addProject('Loose').codeFolder = '/none'; lab.calls.length = 0;
  const since = Date.parse('2026-03-02T09:00:00Z'); let r = await readBuilds(since);
  assert.deepEqual([r.checked, r.items.map((x) => [x.id, x.name, x.where, x.fixed])], [1, [[900, 'Pipeline #900 on main', 'shop/orders', false]]]);
  const asked = lab.calls.filter((c) => c.path.endsWith('/pipelines')).map((c) => Object.fromEntries(new URLSearchParams(c.query))); assert.deepEqual([asked.map((a) => a.ref || a.username).sort(), asked[0].updated_after], [['ana', 'main'], '2026-03-02T09:00:00.000Z']);
  lab.state.running = false; r = await readBuilds(since); assert.equal(r.items[0].fixed, true, '901 passed after it'); lab.state.running = true;
  lab.calls.length = 0; await readBuilds(since, { every: true }); const all = lab.calls.filter((c) => c.path.endsWith('/pipelines')); assert.ok(all.length === 1 && !/ref=|username=/.test(all[0].query));
  assert.ok(lab.calls.every((c) => c.method === 'GET'));
  const x = (id, status, more) => ({ id, status, ref: 'main', source: 'push', updated: '2026-03-02T10:00:00Z', ...more });
  assert.deepEqual(brokenBuilds([x(5, 'success'), x(4, 'failed', { source: 'schedule' }), x(3, 'failed'), x(2, 'failed'), x(1, 'failed', { ref: 'refs/merge-requests/7/head' }), x(0, 'failed', { ref: 'old', updated: '2026-03-01T10:00:00Z' })], since).map((b) => [b.name, b.times, b.fixed]),
    [['Pipeline #3 on main', 2, true], ['Scheduled pipeline #4 on main', 1, false], ['Pipeline #1 on merge request !7', 1, false]]);
});

test('merge requests that wait for you, in every project; those you have reviewed are only counted', async () => {
  const r = await gitlab('reviews', { server });
  assert.deepEqual([r.list.map((m) => [m.path, m.iid, m.asked]), r.seen, r.more], [[['shop/orders', 7, '2026-03-02T09:15:00.000Z'], ['shop/team/billing', 3, '2026-03-02T08:15:00.000Z']], 1, false], 'one whose review state can\'t be read is listed');
  const q = new URLSearchParams(lab.calls.find((c) => c.path.endsWith('/v4/merge_requests')).query); assert.deepEqual([q.get('reviewer_username'), q.get('scope'), q.get('state')], ['ana', 'all', 'opened']);
});

test('schedules: the last failure of each, and whether it has passed since', async () => {
  fresh(); const p = addProject('Shop'), g = general(), now = Date.now(); p.pipelines.push({ id: 'pl', name: 'Import', steps: [] });
  p.schedules.push(...['one', 'two', 'gone'].map((id) => ({ ...SCHEDULE_DEFAULTS, id, targetId: id === 'gone' ? 'x' : 'pl' }))); g.schedules.push({ ...SCHEDULE_DEFAULTS, id: 'loose', targetId: 'y' });
  const run = (id, ago, state, message) => { main.claim({ id, due: now - ago, page: 'other' }); if (state) main.finish({ id, due: now - ago, state, message }); };
  run('one', 300, 'failed', 'Exit code 3'); run('one', 200, 'failed', 'Exit code 4'); run('two', 300, 'failed', 'x'); run('two', 200, 'passed'); run('loose', 100, 'failed', 'z'); run('gone', 100);
  const r = await readSchedules(now - 60000); assert.deepEqual(r.items.map((x) => [x.id, x.name, x.why, x.times, x.fixed]).sort(), [['loose', 'A deleted pipeline', 'z', 1, false], ['one', 'Import', 'Exit code 4', 2, false], ['two', 'Import', 'x', 1, true]], 'one that is still going is no failure');
  assert.equal(r.checked, 4); assert.equal((await readSchedules(Date.now() + 1000)).items.length, 0);
});

test('failed runs of a schedule that runs often are kept for a week, within limits', () => {
  const now = Date.now(); for (let i = 60; i > 0; i--) { main.claim({ id: 'often', due: now - i * 1000 }); main.finish({ id: 'often', due: now - i * 1000, state: i === 58 ? 'failed' : 'passed' }); }
  const kept = main.list(['often'], null, 40).often; assert.deepEqual([kept.length, kept.at(-1).state], [main.KEEP + 1, 'failed']);
});

test('stories: blocked first, done ones counted, a task only when its story isn\'t yours', () => {
  const x = (id, state, more) => ({ id, state, ...more });
  const r = storyRows({ stories: [x('US1', 'Defined'), x('US2', 'In-Progress'), x('US3', 'Accepted'), x('US4', 'Defined', { blocked: true })], defects: [x('DE1', 'In-Progress')], tasks: [x('TA1', 'Defined', { parent: { id: 'US1' } }), x('TA2', 'In-Progress', { parent: { id: 'US9' } })] }, stateKind);
  assert.deepEqual([r.items.map((i) => i.id), r.done], [['US4', 'US2', 'DE1', 'TA2', 'US1'], 1]);
});

test('the page: nothing is called fine before it was checked, and names are escaped', () => {
  fresh(); assert.match(morningPageHtml(), /Reading…/); assert.doesNotMatch(morningPageHtml(), /Nothing failed/);
  const part = (o) => ({ items: [], checked: 0, problems: [], ...o }), bad = { key: 'batch 1', kind: 'batch', placeId: 'p', id: '1', name: '<b>x', where: 'Shop', why: 'Exit code 1', at: Date.now(), times: 1, fixed: false };
  Object.assign(morning, { batch: part({ problems: [{ kind: 'batch', placeId: 'p', text: 'Shop: expired', signIn: true }] }), builds: part({ checked: 1 }), schedules: part(), reviews: { servers: 0, items: [], problems: [] }, stories: { state: 'none' } });
  let html = morningPageHtml(); assert.match(html, /Nothing that could be checked failed/); assert.match(html, /data-action="morning-sign-in" data-id="p"/); assert.match(html, /data-action="gitlab-connect"/); assert.match(html, /data-action="rally-connect"/); assert.match(html, /Checked: 1 GitLab project</);
  Object.assign(morning, { batch: part({ checked: 1, items: [bad, { ...bad, key: 'batch 2', fixed: true }] }), reviews: { servers: 1, seen: 2, problems: [], items: [{ server: 's', path: 'a/b', iid: 4, title: 'Draft: <i>y', draft: true, comments: 1, author: { name: 'Ben' }, asked: new Date().toISOString() }] } });
  html = morningPageHtml(); assert.match(html, /1 thing failed since .*, and 1 merge request waits for your review\./); assert.match(html, /&lt;b&gt;x/); assert.doesNotMatch(html, /<b>x|<i>y/); assert.match(html, /passed since/); assert.match(html, /2 more you have reviewed already/);
  morning.batch.items = Array.from({ length: 11 }, (_, i) => ({ ...bad, key: `batch ${i}` })); assert.match(morningPageHtml(), /Show 3 more/); morning.all.add('failed'); assert.doesNotMatch(morningPageHtml(), /Show 3 more/);
  DB.settings.morning.hidden = ['failed', 'reviews']; html = morningPageHtml(); assert.doesNotMatch(html, /id="mn-failed"/); assert.match(html, /mn-cols one/); assert.equal(summary(DB.settings.morning), '');
});

test('it opens by itself once a day, and not in an app nobody has used', () => {
  fresh(); const now = at(2026, 11, 30, 8); S.page = 'request';
  assert.equal(morningFirst(now), false); addProject('Shop');
  assert.equal(morningFirst(now), true); assert.deepEqual([S.page, DB.settings.morning.seen], ['morning', '2026-12-30']); S.page = 'request';
  assert.equal(morningFirst(now + 3600000), false); assert.equal(morningFirst(at(2026, 11, 31, 8)), true);
  assert.equal(opensNow({ ...MORNING_DEFAULTS, auto: false }, { used: true }), false); assert.equal(dayOf(now), '2026-12-30');
});
