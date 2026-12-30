// Alerts: what main/alerts.js finds and tells, against the small AWS and GitLab stand-ins, and what the Dashboard says of it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAws, PASTED } from './fixtures/aws.mjs';
import { startGitlab, TOKEN } from './fixtures/gitlab.mjs';

const require = createRequire(import.meta.url), { createWatcher, savedPlaces, compare } = require('../main/alerts.js');
const { createAws } = require('../main/aws.js'), { createGitlab } = require('../main/gitlab.js'), { createConnections } = require('../main/connections.js');
const noop = () => {}, el = () => ({ innerHTML: '', dataset: {}, style: {}, classList: { toggle: noop, add: noop, remove: noop }, querySelector: () => null, querySelectorAll: () => [], append: noop, setAttribute: noop, addEventListener: noop });
globalThis.document = { hidden: false, documentElement: el(), body: el(), activeElement: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: el, addEventListener: noop };
globalThis.window = { addEventListener: noop, dispatchEvent: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: false }) }) };
globalThis.navigator ||= { platform: 'MacIntel' }; globalThis.localStorage ||= { getItem: () => null, setItem: noop };
const { DB, S, normalizeDB, addProject, choosePlace, GENERAL } = await import('../renderer/app/store.js');
const { watchState, watchSummary, watchProblem, WATCH_DEFAULTS } = await import('../renderer/app/watches.js');
const { dashboardPageHtml } = await import('../renderer/app/views/dashboard.js');
const { exportNative, importCollection } = await import('../renderer/app/collection.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-')), MIN = 60_000;
let cloud, lab, server, gitlab;
before(async () => {
  cloud = await startAws(); lab = await startGitlab();
  const store = createConnections({ file: path.join(root, 'connections.json'), vault: { ready: async () => {}, active: () => false, encrypt: async (s) => s, decrypt: async (s) => s } });
  gitlab = createGitlab({ store }); server = (await gitlab('connect', { url: lab.url, token: TOKEN })).server.id;
});
after(async () => { await cloud.stop(); await lab.stop(); fs.rmSync(root, { recursive: true, force: true }); });

let n = 0;
// jobs: what has failed, when not from the stand-in
function setup({ watches, jobs = null, runs = null, dir = path.join(root, `d${++n}`), id = 'p1' }) {
  const env = { AWS_CONFIG_FILE: path.join(root, 'none'), AWS_SHARED_CREDENTIALS_FILE: path.join(root, 'none'), AWS_ENDPOINT_URL: cloud.url }, real = createAws({ env, wait: async () => {} });
  const o = { t: Date.now(), told: [], dir, jobs, runs, aws: real, asked: 0, places: [{ id, name: 'Shop', aws: { source: 'pasted', region: 'eu-west-1' }, watches: watches.map((w, i) => ({ ...WATCH_DEFAULTS, id: `w${i}`, since: 1, ...w })) }] };
  o.start = () => createWatcher({ dir, places: () => o.places, now: () => o.t, tell: (m) => o.told.push(m),
    aws: async (op, a) => { o.asked++; if (o.fail) throw o.fail; return o.jobs ? { jobs: o.jobs, next: '' } : real(op, a); }, gitlab: async (op, a) => (o.runs ? { list: o.runs, next: o.more || 0 } : gitlab(op, a)) });
  o.w = o.start(); o.look = async (min = 1, opts) => { o.t += min * MIN; await o.w.look(opts); return o.told.splice(0); };
  return o;
}
const job = (id, name = 'nightly-import', x = {}) => ({ id, name, status: 'FAILED', why: '', exitCode: 3, created: 5, stopped: 9, ...x });

test('what had failed before is not told; what fails next is, once', async () => {
  const o = setup({ watches: [{ queue: 'q', name: 'Nightly' }], jobs: [job('a')] });
  assert.deepEqual(await o.look(), []);
  o.jobs = [job('b'), job('x', 'other'), job('a')];
  const [m, ...more] = await o.look(); assert.equal(more.length, 0);
  assert.deepEqual([m.title, m.body, m.target], ['Batch job failed: nightly-import', 'Exit code 3. Shop', { place: 'p1', watch: 'w0', kind: 'batch', item: 'b', url: '' }]);
  assert.deepEqual(await o.look(), []);
  assert.equal(o.w.states().w0.unseen, 1); o.w.seen(['w0', '../x']); assert.equal(o.w.states().w0.unseen, 0);
  // Several at once, also those from while the app was closed, are one message.
  o.w = o.start(); o.jobs = [...['c', 'd'].map((x) => job(x)), job('e', 'nightly-mail'), ...o.jobs];
  const [all] = await o.look(600); assert.deepEqual([all.title, all.body, all.target.item], ['3 Batch jobs failed', 'nightly-import, nightly-mail. Shop', '']);
});

test('looks once a minute, and only at what is on', async () => {
  const o = setup({ watches: [{ queue: 'q' }, { queue: 'r', on: false }], jobs: [] });
  await o.look(); await o.look(0.5); assert.equal(o.asked, 1); await o.look(0.5); assert.equal(o.asked, 2);
  await o.look(0, { again: true }); assert.equal(o.asked, 3);
  o.jobs = [job('a')]; o.places[0].watches[0].since = 2; assert.deepEqual(await o.look(), [], 'turned on again: from now on');
  assert.deepEqual(setup({ watches: [{ queue: 'q', id: '../evil' }], jobs: [] }).w.states(), {});
});

test('two programs on the same data tell it once', async () => {
  const a = setup({ watches: [{ queue: 'q' }], jobs: [] }), b = setup({ watches: [{ queue: 'q' }], jobs: [], dir: a.dir });
  await a.look(); a.jobs = b.jobs = [job('n')]; b.t = a.t += MIN;
  await Promise.all([a.w.look(), b.w.look()]); assert.equal(a.told.length + b.told.length, 1);
  // One that isn't signed in leaves it to the one that is, as long as that one is there.
  const file = path.join(a.dir, 'w0.json'), s = JSON.parse(fs.readFileSync(file)); fs.writeFileSync(file, JSON.stringify({ ...s, by: process.ppid, checkedAt: b.t }));
  b.told = []; b.asked = 0; b.fail = Object.assign(new Error('Sign in to AWS first'), { signIn: true });
  assert.deepEqual([await b.look(), b.asked], [[], 0]);
  fs.writeFileSync(file, JSON.stringify({ ...s, by: 2 ** 22 + 5, checkedAt: b.t })); assert.equal((await b.look()).length, 1);
  // A check that was cut short doesn't stop it for good.
  fs.writeFileSync(path.join(a.dir, 'w0.lock'), String(2 ** 22 + 5)); b.fail = null; await b.look(6); assert.equal(b.w.states().w0.problem, null);
});

test('a sign-in that is over is said once, for all it stops, and nothing is missed meanwhile', async () => {
  const o = setup({ watches: [{ queue: 'nightly' }, { queue: 'nightly', name: 'orders' }] });
  let [m, ...more] = await o.look(); assert.deepEqual([m.title, m.body, m.target.signIn, more.length], ['Not watching AWS Batch any more', 'Sign in to AWS first', true, 0]);
  await o.aws('signIn', { project: 'p1', source: 'pasted', region: 'eu-west-1', text: PASTED });
  assert.deepEqual(await o.look(0, { again: true }), []); assert.equal(o.w.states().w0.problem, null);
  cloud.state.expired = true; [m, ...more] = await o.look(); assert.match(m.body, /credentials have expired/); assert.equal(more.length, 0);
  assert.deepEqual(await o.look(5), []); assert.match(o.w.states().w1.problem.message, /expired/);
  o.w = o.start(); // `started` is now: said again after a restart
  assert.equal((await o.look(5)).length, 1);
  cloud.state.expired = false;
  const s = JSON.parse(fs.readFileSync(path.join(o.dir, 'w0.json'))); fs.writeFileSync(path.join(o.dir, 'w0.json'), JSON.stringify({ ...s, known: [] })); // as if it had failed since
  await o.aws('signIn', { project: 'p1', source: 'pasted', region: 'eu-west-1', text: PASTED });
  [m, ...more] = await o.look(0, { again: true }); assert.deepEqual([m.title, m.target.item, more.length], ['Batch job failed: orders-export-2', 'job-2', 0]);
});

test('a network that is away is no message, but the status says so after a while', async () => {
  const o = setup({ watches: [{ queue: 'q' }], jobs: [] }); await o.look(); o.fail = new Error('batch does not answer');
  assert.deepEqual(await o.look(), []); const s = o.w.states();
  assert.equal(watchSummary(o.places, s, o.t).trouble.length, 0); assert.equal(watchSummary(o.places, s, o.t + 10 * MIN).trouble.length, 1);
  assert.match(watchState(o.places[0].watches[0], s.w0, o.t, () => '09:00').text, /^Not watching: batch does not answer \(last checked 09:00\)$/);
});

test('GitLab: a pipeline that is run again and fails again is new; one that only moved up the list is not', async () => {
  const run = (id, x = {}) => ({ id, status: 'failed', ref: 'main', name: '', created: '2026-03-02T09:00:00Z', updated: '2026-03-02T10:00:00Z', url: `https://git.example.com/-/pipelines/${id}`, ...x });
  const o = setup({ watches: [{ kind: 'gitlab', server: 's', path: 'shop/orders' }], runs: [run(9), run(8), run(7)] }); o.more = 2;
  assert.deepEqual(await o.look(), []);
  o.runs = [run(8), run(7), run(5)]; assert.deepEqual(await o.look(), [], '9 runs again, 5 is an old one');
  o.runs = [run(9), run(8), run(7)]; const [m] = await o.look(); assert.deepEqual([m.title, m.body, m.target.url], ['Pipeline failed: main', '#9 in shop/orders. Shop', 'https://git.example.com/-/pipelines/9']);
  o.runs = [run(12), run(11), run(9)]; assert.equal((await o.look())[0].title, '2 pipelines failed');
  o.runs = [run(11), run(9), run(8)]; assert.deepEqual(await o.look(), [], '8 was only further back');
  assert.deepEqual(compare({ known: [1, 2], floor: 0 }, { items: [], cut: false }, 'gitlab'), { known: [], floor: 0, fresh: [] });
  // The real questions
  const r = setup({ watches: [{ kind: 'gitlab', server, path: 'shop/orders', ref: 'main', mine: true }, { kind: 'gitlab', server: 'gone', path: 'a/b' }] }), [gone] = await r.look();
  assert.match(gone.body, /no longer set up/); assert.equal(r.w.states().w0.problem, null);
  assert.match(lab.calls.at(-1).query, /ref=main&status=failed&username=ana/); assert.ok(lab.calls.every((c) => c.method === 'GET'));
});

test('the watches are read from what was saved', () => {
  const file = path.join(root, 'db.json'), places = savedPlaces(file); assert.deepEqual(places(), []);
  fs.writeFileSync(file, JSON.stringify({ db: { projects: [{ id: 'a', requests: [{ body: 'long' }], watches: [{ id: 'w' }] }, { id: 'b', watches: [] }], general: { id: 'general', name: 'General', watches: [{ id: 'v' }] } } }));
  assert.deepEqual(places().map((p) => [p.id, p.watches.length, p.requests]), [['a', 1, undefined], ['general', 1, undefined]], 'only what is looked at is kept');
  fs.writeFileSync(file, '{"db":'); fs.utimesSync(file, 1, 1); assert.equal(places().length, 2, 'half written: what was there stays');
  fs.writeFileSync(file, JSON.stringify({ db: { projects: [{ id: 'a', watches: [] }] } })); fs.utimesSync(file, 2, 2); assert.deepEqual(places(), []);
});

test('the Dashboard shows them, escaped, with and without a project; imported ones are off', () => {
  Object.assign(DB, { projects: [], general: undefined, features: [], notes: [], tokenSources: [], settings: { openTabs: [], activeTab: null } }); normalizeDB(DB);
  assert.match(dashboardPageHtml(), /Nothing is watched yet/);
  const p = addProject('Shop'); choosePlace(p); p.watches.push({ ...WATCH_DEFAULTS, id: 'w', since: 1, queue: '<i>q', name: '<b>n' }, { ...WATCH_DEFAULTS, id: 'g', kind: 'gitlab', path: 'a/b', on: false });
  S.dashboard.alerts = { w: { checkedAt: Date.now(), unseen: 1, problem: { message: '<u>expired', signIn: true, act: true, at: 1 }, failures: [{ id: 'j"1', name: '<s>job', why: '<em>x', at: Date.now() }] } };
  const html = dashboardPageHtml(); assert.ok(!/<(i|b|u|s|em)>(q|n|expired|job|x)/.test(html) && !html.includes('undefined'));
  for (const t of ['Not watching: ', 'watch-sign-in', 'data-item="j&quot;1"', 'any branch', 'Failed lately']) assert.ok(html.includes(t), t);
  assert.deepEqual(importCollection(exportNative(p)).watches.map((w) => [w.on, w.id === 'w']), [[false, false], [false, false]]);
  assert.deepEqual([{ kind: 'batch' }, { kind: 'gitlab', server: 's', path: 'orders' }, { kind: 'gitlab', server: 's', path: 'shop/orders' }].map((w) => !!watchProblem({ ...WATCH_DEFAULTS, ...w })), [true, true, false]);
  assert.equal(GENERAL, 'general');
});
