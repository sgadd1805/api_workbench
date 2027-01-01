// The four steps from a Rally ticket to its merge request (renderer/app/storypath.js, actions/storypath.js, views/storypath.js), in a real repository with a server.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), git = { ...require('../main/gitrepo.js'), ...require('../main/gitcompare.js') };
const NONE = { ok: true, servers: [], place: null }, FOUND = { ok: true, servers: [{ id: 's', url: 'https://git.example/' }], place: { server: 's', path: 'shop/orders api' } };
let found = NONE, mrs = [], mr = null, clicked = [], copied = '';
const api = {
  gitRepo: async (op, args) => { if (op === 'log') return { ok: true, commits: [] }; try { return { ok: true, ...await git[op](args) }; } catch (err) { return { ok: false, error: err.message }; } },
  gitlab: async (op, args) => (op === 'find' ? found : op === 'mrs' ? { ok: true, list: mrs.filter((m) => m.from === args.source) } : { ok: true, item: mr }),
  taskDetect: async () => [{ command: './mvnw spring-boot:run' }],
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: (tag) => (tag === 'a' ? { style: {}, click() { clicked.push(this.href); }, remove() {} } : fakeEl()), body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'Linux', userAgent: 'Linux', clipboard: { writeText: async (t) => { copied = t; } } }, configurable: true });
const { DB, S, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { rally } = await import('../renderer/app/rally.js');
const { checkOf, sidesFor } = await import('../renderer/app/storycheck.js');
const { branchFor, countsOf, failedTests, newMrUrl, pathNow, pathOf, pushedState, startsFor, targetsFor, testsFact, testsLine } = await import('../renderer/app/storypath.js');
const { readCode } = await import('../renderer/app/actions/rally.js');
const { storyPathActions, onStoryPathChange, onStoryPathInput } = await import('../renderer/app/actions/storypath.js');
const { storyPathHtml } = await import('../renderer/app/views/storypath.js');
const { newStep } = await import('../renderer/app/pipelines.js');

let base, dir, p;
const run = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim(), put = (f, t) => fs.writeFileSync(path.join(dir, f), t);
const commit = (m) => { run('add', '-A'); run('commit', '-qm', m); };
const ITEM = { id: 'US7', kind: 'story', name: 'Refund an order', url: 'https://r.example/7', text: '<p>Refund</p>', criteria: '<p>Only paid</p>', notes: '' };
const html = () => storyPathHtml(rally.open), act = (n, d = {}) => storyPathActions[n](d), at = () => pathOf(dir, 'US7'), settled = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok(), String(ok)); };
beforeEach(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-path-'))); dir = path.join(base, 'work'); fs.mkdirSync(dir);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(base, 'server.git')]); run('init', '-q', '-b', 'main'); put('a.txt', 'a\n'); commit('start'); run('remote', 'add', 'origin', path.join(base, 'server.git')); run('push', '-q', '-u', 'origin', 'main'); run('push', '-q', 'origin', 'main:release');
  Object.assign(DB, normalizeDB({ projects: [] })); p = addProject('Orders'); p.codeFolder = dir; S.projectId = p.id; S.page = 'rally'; Object.assign(rally, { folder: '', server: null, open: { id: 'US7', item: { ...ITEM }, error: '', code: null } });
  found = NONE; mrs = []; mr = null; clicked = []; copied = ''; await readCode(rally.open);
});
afterEach(() => fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10 })); // Windows: git may still be running in it

test('branches: which is the ticket\'s, where one starts, how far it is pushed', () => {
  const refs = { remotes: ['origin'], local: [{ name: 'main', hash: '1' }, { name: 'x', hash: '2', current: true, upstream: 'origin/x', ahead: 2, behind: 1 }, { name: 'US7-a', hash: '3', upstream: 'origin/main', ahead: 0 }], remote: [{ name: 'origin/main', hash: '1' }, { name: 'origin/x', hash: '4' }] }, sides = sidesFor(refs, 'US7');
  assert.equal(branchFor(sides, 'US7').name, 'US7-a'); assert.equal(branchFor(sidesFor(refs, 'US8'), 'US8'), null); assert.equal(branchFor(sides, 'US7', 'local\nx').name, 'x');
  assert.deepEqual(startsFor(refs, { kind: 'remote', name: 'origin/main' }).map((s) => [s.key, s.fetch]), [['server', true], ['local', false], ['here', false]]);
  assert.deepEqual(pushedState({ kind: 'local', name: 'x' }, refs), { name: 'x', pushed: false, ahead: 2, behind: 1 }); assert.equal(pushedState({ kind: 'local', name: 'US7-a' }, refs).pushed, false); assert.deepEqual(targetsFor(refs, 'x'), ['main']);
});
test('failed tests, as each tool prints them', () => {
  const of = (...t) => failedTests(t.map((text) => ({ text }))).map((x) => [x.name, x.why]);
  assert.deepEqual(of('[ERROR] Failures: ', '\x1b[31m[ERROR]   RefundTest.onlyPaid:41 expected: <409> but was: <200>\x1b[m', '[ERROR]   RefundTest.twice:12 » NullPointer', '[ERROR] /x/Refund.java:[3,4] cannot find symbol'), [['RefundTest.onlyPaid', 'expected: <409> but was: <200>'], ['RefundTest.twice', 'NullPointer']]);
  assert.deepEqual(of('com.shop.RefundTest > onlyPaid() FAILED', '    org.opentest4j.AssertionFailedError: no'), [['RefundTest.onlyPaid', 'org.opentest4j.AssertionFailedError: no']]);
  assert.deepEqual(of('FAILED tests/test_a.py::TestA::test_b - assert 1 == 2'), [['TestA.test_b', 'assert 1 == 2']]); assert.deepEqual(of('  ● Refund › only paid', '', '    expected 1'), [['Refund › only paid', 'expected 1']]); assert.deepEqual(of('all fine'), []);
});
test('GitLab\'s page for a new merge request, filled in', () => {
  const x = { from: 'feature/a&b', to: 'main', title: 'US7 Refund + more', text: '## Why\n- 100% "ok" #1\n' }, { url, cut } = newMrUrl({ url: 'https://git.example/', path: 'shop/orders api' }, x), u = new URL(url);
  assert.equal(u.pathname, '/shop/orders%20api/-/merge_requests/new'); assert.equal(cut, false); assert.doesNotMatch(url, /\+/);
  assert.deepEqual(['source_branch', 'target_branch', 'title', 'description'].map((k) => u.searchParams.get(`merge_request[${k}]`)), [x.from, x.to, x.title, x.text]);
  const long = newMrUrl({ url: 'https://git.example', path: 'a/b' }, { ...x, text: 'x'.repeat(9000) }); assert.ok(long.cut && !long.url.includes('description'));
});
test('from no branch to GitLab\'s page, and the merge request that is made there', async () => {
  assert.match(html(), /Make a branch for this ticket/); assert.match(html(), /value="server" ?>|value="server" selected/);
  onStoryPathInput({ id: 'sp-name', value: 'feature/US7-refund' }); await act('sp-create');
  assert.equal(run('branch', '--show-current'), 'feature/US7-refund'); assert.equal(p.storyPath.branches.US7, 'local\nfeature/US7-refund'); await settled(() => at().info); assert.match(html(), /Write your code and commit it/);
  put('b.txt', 'b\n'); commit('Refund paid orders'); await readCode(rally.open); await settled(() => at().info?.commits.length === 1); assert.match(html(), /What to run for this project/); act('sp-step', { step: 'branch' }); assert.match(html(), /1 commit that origin\/main doesn&#39;t have, not pushed|1 commit that (origin\/)?main doesn't have, not pushed/);
  act('sp-step', { step: 'merge' }); act('sp-plain'); assert.match(html(), /value="US7 Refund an order"/); assert.match(html(), /- Refund paid orders/); assert.match(html(), /Connect GitLab/); assert.match(html(), /not pushed yet/);
  found = FOUND; at().mrAt = 0; act('sp-again'); await settled(() => at().place?.url); assert.match(html(), /Push and open in GitLab/); assert.match(html(), /<option value="release"/);
  onStoryPathInput({ id: 'sp-title', value: 'US7 Refunds' }); onStoryPathChange({ id: 'sp-target', value: 'release', dataset: {} }); await act('sp-open');
  assert.equal(run('rev-parse', 'origin/feature/US7-refund'), run('rev-parse', 'HEAD')); assert.equal(clicked.length, 1); const q = new URL(clicked[0]).searchParams;
  assert.deepEqual([q.get('merge_request[title]'), q.get('merge_request[target_branch]'), q.get('merge_request[source_branch]')], ['US7 Refunds', 'release', 'feature/US7-refund']); assert.equal(copied, ''); assert.match(html(), /Everything is pushed/);
  mrs = [{ iid: 4, state: 'closed', from: 'feature/US7-refund' }, { iid: 5, state: 'opened', from: 'feature/US7-refund' }]; mr = { iid: 5, title: 'US7 <Refunds>', state: 'opened', draft: false, from: 'feature/US7-refund', to: 'release', url: 'https://git.example/5', can: '', pipeline: { status: 'running' } };
  act('sp-again'); await settled(() => at().mr); assert.match(html(), /!5 US7 &lt;Refunds&gt;/); assert.match(html(), /Pipeline: /);
});
test('a server that can\'t be read stops the branch; one made from here doesn\'t need it', async () => {
  fs.rmSync(path.join(base, 'server.git'), { recursive: true }); act('sp-step', { step: 'branch' }); at().name = 'US7-b'; at().from = 'server'; await act('sp-create'); assert.match(html(), /so nothing was made/); assert.equal(run('branch', '--list', 'US7-b'), '');
  at().from = 'local'; await act('sp-create'); assert.equal(run('branch', '--show-current'), 'US7-b');
});
test('what the tests said, and when it no longer counts', async () => {
  run('checkout', '-qb', 'US7-t'); await readCode(rally.open); Object.assign(at(), { step: 'tests', from: '', error: '' }); await act('sp-detect'); assert.equal(p.storyPath.tests.command, './mvnw test'); assert.match(html(), /value="\.\/mvnw test"/);
  const lines = ['[ERROR] Tests run: 214, Failures: 2, Errors: 0, Skipped: 0', '[ERROR]   RefundTest.onlyPaid:41 expected: <409> but was: <200>'].map((text) => ({ text })), step = { ...newStep('tests', { name: 'Tests', command: 'x' }), state: 'failed', message: 'exit code 1', lines };
  const { branch } = pathNow(), tests = at().tests = { pipelineId: 'x', run: { name: 'mvn test', steps: [step], startedAt: 0, endedAt: 72000 }, state: 'failed', message: '', hash: branch.hash, dirty: 0 };
  assert.deepEqual(countsOf(tests.run), { total: 214, failed: 2 }); assert.equal(testsLine(tests), '2 of 214 failed'); assert.match(html(), /RefundTest\.onlyPaid/); assert.match(html(), /Go on anyway/); assert.match(testsFact(tests, branch), /^2 of 214 tests failed/); assert.equal(testsFact({ ...tests, dirty: 1 }, branch), '');
  put('c.txt', 'c\n'); commit('c'); await readCode(rally.open); assert.match(html(), /The branch has changed since/); assert.equal(testsFact(tests, pathNow().branch), '');
  run('checkout', '-q', 'main'); await readCode(rally.open); assert.match(html(), /Tests run on what is checked out, and that isn't US7-t/);
});
test('no project open: one is chosen; without a folder there is nothing', async () => {
  S.projectId = null; rally.open.refs = null; assert.match(storyPathHtml(rally.open), /Reading your branches|Choose/); const q = addProject('Other'); q.codeFolder = '/nowhere'; S.projectId = null; assert.match(html(), /story-project/);
  onStoryPathChange({ id: 'story-project', value: dir, dataset: {} }); await settled(() => rally.open.refs); assert.match(html(), /class="sp-steps"/); for (const x of DB.projects) x.codeFolder = ''; assert.equal(html(), '');
});
