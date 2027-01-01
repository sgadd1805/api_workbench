// The end of the day on the Morning page: which day, what counts as done, the text, and what Claude is asked and does with the answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startGitlab, TOKEN } from './fixtures/gitlab.mjs';

const require = createRequire(import.meta.url), G = require('../main/gitrepo.js'), { createConnections } = require('../main/connections.js'), { createGitlab } = require('../main/gitlab.js'), { JOBS } = require('../main/aijobs.js');
const noop = () => {}, api = {}, calls = [];
globalThis.window = { addEventListener: noop, dispatchEvent: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: false, error: 'no' })) }) };
globalThis.document ||= { hidden: false, addEventListener: noop, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
globalThis.navigator ||= { platform: 'MacIntel' };
globalThis.localStorage ||= { getItem: () => null, setItem: noop };
const { DB, addProject, general, normalizeDB } = await import('../renderer/app/store.js');
const D = await import('../renderer/app/dayend.js'), { day } = D;
const { stateKind, stateWord } = await import('../renderer/app/rally.js');
const { SCHEDULE_DEFAULTS } = await import('../renderer/app/schedules.js');
const { dayActions, onDayChange, readDay } = await import('../renderer/app/actions/dayend.js');
const { morningPageHtml } = await import('../renderer/app/views/morning.js');
const at = (...a) => new Date(...a).getTime(), iso = (t) => new Date(t).toISOString();
const fresh = () => { Object.assign(DB, { projects: [], general: undefined, features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); day.key = ''; D.startDay('today'); day.shown = true; calls.length = 0; for (const k of Object.keys(api)) delete api[k]; };
const span = { from: 1000, until: 2000 };

test('which day: on a Monday the last working day holds the weekend, and another day starts empty', () => {
  const thu = at(2026, 11, 31, 18), mon = at(2026, 11, 28, 9);
  assert.deepEqual(D.daySpan('today', thu), { from: at(2026, 11, 31), until: at(2027, 0, 1) });
  assert.deepEqual([D.daySpan('before', thu), D.daySpan('before', mon)], [{ from: at(2026, 11, 30), until: at(2026, 11, 31) }, { from: at(2026, 11, 25), until: at(2026, 11, 28) }]);
  assert.equal(D.dayName('before', thu), 'Yesterday'); assert.match(D.dayName('before', mon), /^\S+ to \S+$/);
  const d = { ...day, key: '' }; assert.equal(D.startDay('today', thu, d), true); d.own = 'x'; assert.equal(D.startDay('today', thu + 3600000, d), false); assert.equal(d.own, 'x');
  assert.equal(D.startDay('today', thu + 86400000 / 2, d), true, 'midnight has passed'); assert.equal(d.own, '');
});

test('git: your own commits of the day on every local branch, by when they were written', async (t) => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dayend-'))); t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const g = (args, env = {}) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  const commit = (msg, when, email = 'ann@example.com', done = when) => g(['commit', '-q', '--allow-empty', '-m', msg], { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: done, GIT_AUTHOR_EMAIL: email });
  g(['init', '-q', '-b', 'main']); for (const [k, v] of [['user.name', 'Ann'], ['user.email', 'Ann@example.com'], ['commit.gpgsign', 'false']]) g(['config', k, v]);
  const ask = () => G.mine({ folder, since: Date.parse('2026-03-02T00:00:00Z'), until: Date.parse('2026-03-03T00:00:00Z') });
  assert.deepEqual((await ask()).commits, [], 'no commits yet');
  commit('day before', '2026-03-01T10:00:00Z'); commit('rebased today', '2026-03-01T11:00:00Z', undefined, '2026-03-02T08:00:00Z'); commit('mine', '2026-03-02T09:00:00Z'); commit('of Ben', '2026-03-02T09:10:00Z', 'ben@example.com');
  g(['switch', '-q', '-c', 'feature/US7-x', 'HEAD~1']); commit('elsewhere', '2026-03-02T10:00:00Z'); g(['switch', '-q', 'main']);
  g(['merge', '-q', '--no-ff', '-m', 'merge it', 'feature/US7-x'], { GIT_AUTHOR_DATE: '2026-03-02T11:00:00Z', GIT_COMMITTER_DATE: '2026-03-02T11:00:00Z' }); commit('day after', '2026-03-03T00:00:00Z');
  g(['switch', '-q', '-c', 'feature/US8-y']); commit('only here', '2026-03-02T12:00:00Z');
  const r = await ask(); assert.deepEqual(r.commits.map((c) => [c.subject, c.merge]).sort(), [['elsewhere', false], ['merge it', true], ['mine', false], ['only here', false]]); assert.equal(path.normalize(r.repo), folder); // Git writes / on Windows too
  assert.deepEqual(['only here', 'mine', 'elsewhere'].map((x) => r.commits.find((c) => c.subject === x).branch), ['feature/US8-y', '', ''], 'one that is on several branches says none');
});

test('commits: a copy on another branch counts once, merges don\'t, and the ticket comes from the branch', () => {
  const c = (hash, subject, more) => ({ hash, subject, date: '2026-03-02T09:00:00Z', branch: 'main', merge: false, ...more });
  const rows = D.commitRows([{ name: 'orders', commits: [c('a', 'Retry', { branch: 'feature/us7-retry' }), c('b', 'Retry'), c('c', 'Merge x', { merge: true }), c('d', 'US9: limit', { branch: 'feature/us7-retry' })] }, { name: 'copy', commits: [c('a', 'Retry')] }]);
  assert.deepEqual(rows.map((r) => r.text), ['US7: Retry (orders)', 'US9: limit (orders)']);
});

test('merge requests: opened, merged and closed that day; one that only changed isn\'t ticked', () => {
  const m = (iid, o) => ({ server: 's', iid, title: `Draft: T${iid}`, path: 'a/b', state: 'opened', created: iso(500), updated: iso(1500), merged: '', closed: '', ...o });
  const rows = D.mrRows([m(1, { created: iso(1100) }), m(2, { state: 'merged', merged: iso(1200) }), m(3, { state: 'merged', created: iso(1100), merged: iso(1900) }), m(4, { state: 'closed', closed: iso(1300) }), m(5), m(6, { state: 'merged', merged: iso(900) }), m(7, { updated: iso(2500) })], span);
  assert.deepEqual(rows.map((r) => [r.text, r.group, r.on]), [['Opened and merged !3 T3 (a/b)', 'done', true], ['Closed !4 T4 (a/b)', 'done', true], ['Merged !2 T2 (a/b)', 'done', true], ['Opened !1 T1 (a/b)', 'done', true], ['Merge request !5 T5 (a/b)', 'going', false]]);
});

test('GitLab is asked for the token owner\'s merge requests of every project since then', async (t) => {
  const lab = await startGitlab(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayend-')); t.after(async () => { await lab.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const gitlab = createGitlab({ store: createConnections({ file: path.join(dir, 'c.json'), vault: { ready: async () => {}, active: () => false, encrypt: async (s) => s, decrypt: async (s) => s } }) }), { server } = await gitlab('connect', { url: lab.url, token: TOKEN });
  const r = await gitlab('mine', { server: server.id, since: Date.parse('2026-03-02T00:00:00Z') }), call = lab.calls.at(-1), q = new URLSearchParams(call.query);
  assert.deepEqual([call.method, q.get('author_username'), q.get('scope'), q.get('updated_after'), q.get('state')], ['GET', 'ana', 'all', '2026-03-02T00:00:00.000Z', null]); assert.deepEqual([r.list[0].path, r.list[0].merged], ['shop/orders', '']);
});

test('stories: finished ones only when they changed since, new ones never, a task only without its story', () => {
  const x = (id, state, more) => ({ id, name: `N${id}`, state, updated: iso(1500), ...more });
  const rows = D.storyDayRows({ stories: [x('US1', 'Defined'), x('US2', 'In-Progress', { updated: iso(10) }), x('US3', 'Accepted'), x('US4', 'Accepted', { updated: iso(10) }), x('US5', 'Defined', { blocked: true })], defects: [], tasks: [x('TA1', 'In-Progress', { parent: { id: 'US2' } }), x('TA2', 'In-Progress', { parent: { id: 'US9' } })] }, stateKind, stateWord, span);
  assert.deepEqual(rows.map((r) => [r.group, r.text]), [['done', 'US3 NUS3 (accepted)'], ['going', 'US2 NUS2'], ['going', 'TA2 NTA2'], ['blocked', 'US5 NUS5']]);
});

test('runs: one row for each task or pipeline; what only its schedule started isn\'t ticked', async () => {
  fresh(); const p = addProject('Shop'), t = day.from + 3600000; p.tasks.push({ id: 't1', name: 'Refund job' }); p.pipelines.push({ id: 'p1', name: 'Import', steps: [] }); general().tasks.push({ id: 't2', name: 'Loose' });
  p.schedules.push({ ...SCHEDULE_DEFAULTS, id: 's1', kind: 'pipeline', targetId: 'p1' });
  Object.assign(api, { openFolders: async () => [], jobRunList: async ({ taskIds }) => { assert.deepEqual(taskIds, ['t1', 't2']); return { ok: true, runs: [['t1', 0, 'failed'], ['t1', 60000, 'finished'], ['t1', -86400000, 'failed'], ['t2', 0, 'running']].map(([taskId, d, state]) => ({ taskId, startedAt: iso(t + d), state })) }; },
    pipelineRunList: async () => ({ ok: true, runs: [{ startedAt: t + 200, state: 'passed' }] }), scheduleRuns: async () => ({ ok: true, runs: { s1: [{ due: t, startedAt: t, state: 'passed' }] } }), gitlab: async () => ({ ok: true, servers: [] }) });
  await readDay(['runs', 'commits', 'mrs']);
  assert.deepEqual(D.rowsOf('runs').map((r) => [r.text, r.on]), [['Ran Refund job: 2 runs, the last passed (Shop)', true], ['Ran Loose: is still running', true], ['Ran Import: passed (Shop)', false]]);
  assert.deepEqual([day.got.commits.none, day.got.mrs.none], ['commits', 'mrs']); const html = morningPageHtml(); assert.match(html, /data-action="gitlab-connect"/); assert.match(html, /1 failed/);
});

test('commits are read from each project\'s folder and the open ones; one that fails is said, one without git isn\'t', async () => {
  fresh(); addProject('A').codeFolder = '/a'; addProject('B').codeFolder = '/b';
  Object.assign(api, { openFolders: async () => ['/a', '/open'], gitRepo: async (op, { folder }) => { calls.push([op, folder]); return folder === '/a' ? { ok: false, error: 'fatal: not a git repository' } : folder === '/b' ? { ok: false, error: 'Boom' } : { ok: true, repo: '/x/open', commits: [{ hash: 'h', subject: '<b>S', branch: '', date: iso(Date.now()), merge: false }] }; } });
  await readDay(['commits']); assert.deepEqual(calls.map(([, f]) => f).sort(), ['/a', '/b', '/open']); assert.deepEqual([D.rowsOf('commits').map((r) => r.text), day.got.commits.problems], [['<b>S (open)'], ['B: its commits weren\'t read. Boom']]);
  assert.doesNotMatch(morningPageHtml(), /<b>S/);
});

const row = (key, group, text, on = true) => ({ key, part: 'commits', group, text, title: text, at: Date.now(), on });
test('the text follows the ticks and what was typed, until it is edited', () => {
  fresh(); assert.equal(D.summaryText(), ''); assert.equal(D.hasAny(), false);
  day.got = { commits: { problems: [], rows: [row('a', 'done', 'A'), row('b', 'done', 'B', false), row('c', 'blocked', 'C')] } }; day.own = '- Planning\n\n • Review ';
  assert.equal(D.summaryText(), 'Done\n- A\n- Planning\n- Review\n\nBlocked\n- C');
  onDayChange({ dataset: { dayRow: 'a' }, checked: false }); onDayChange({ dataset: { dayRow: 'b' }, checked: true }); assert.match(D.summaryText(), /^Done\n- B\n/);
  day.text = 'mine'; onDayChange({ dataset: { dayRow: 'a' }, checked: true }); assert.equal(D.summaryText(), 'mine');
});

test('Claude: only ticked rows go out, its lines become the text, and a failure leaves the text as it was', async () => {
  fresh(); DB.settings.chat.on = true; day.got = { commits: { problems: [], rows: [row('a', 'done', 'A'), row('b', 'done', 'Secret B', false)] } }; day.own = 'Planning';
  let answer = { ok: true, answer: { done: ['- A joined\n up'], going: [], blocked: ['C'] } };
  api.claudeChat = async (op, args) => { calls.push([op, args]); return op === 'clean' ? { ok: true, texts: args.texts.map((x) => x.toUpperCase()) } : answer; };
  await dayActions['day-sent'](); assert.match(day.sent, /\[DONE\] A/);
  await dayActions['day-write'](); const [, sent] = calls.at(-1); assert.equal(sent.job, 'day'); assert.doesNotMatch(sent.text, /Secret B/); assert.match(sent.text, /<typed_by_the_developer>\n- Planning/);
  assert.deepEqual([day.text, day.by, day.state, day.sent], ['Done\n- A joined up\n\nBlocked\n- C', 'claude', 'idle', null]);
  answer = { ok: false, error: 'No way', kind: 'unreachable', unsent: true }; await dayActions['day-write'](); assert.match(day.text, /joined up/); assert.match(morningPageHtml(), /No way\. Check .*Nothing was sent/);
  answer = { ok: true, answer: { done: [], going: [], blocked: [] } }; await dayActions['day-write'](); assert.match(day.problem.text, /empty/); assert.match(day.text, /joined up/);
  let done; answer = new Promise((ok) => { done = ok; }); const running = dayActions['day-write'](); assert.match(morningPageHtml(), /Claude is writing/); dayActions['day-stop'](); done({ ok: true, answer: { done: ['late'], going: [], blocked: [] } }); await running; assert.doesNotMatch(day.text, /late/);
  assert.deepEqual(Object.keys(JOBS.day.schema.properties), ['done', 'going', 'blocked']);
});
