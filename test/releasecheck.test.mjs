// Release check: which of a story's commits a release has, whatever way they got there, and what the missing ones need (main/releasecheck.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const { releaseCheck } = createRequire(import.meta.url)('../main/releasecheck.js');
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })(), skip = !hasGit && 'git not installed';
const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

function setUp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'releasecheck-'))); t.after(() => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10 }));
  let clock = 1_750_000_000; // every commit a minute after the one before
  const g = (...args) => execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_DATE: args[0] === 'commit' ? `${clock += 60} +0000` : '', GIT_COMMITTER_DATE: `${clock += 60} +0000`, GIT_EDITOR: 'true' } }).trim();
  const put = (files) => { for (const [f, text] of Object.entries(files)) if (text === null) fs.rmSync(path.join(dir, f)); else { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
  const commit = (msg, files) => { put(files); g('add', '-A'); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
  const on = (branch, ...more) => g('switch', '-q', ...more, branch);
  g('init', '-q', '-b', 'main'); commit('first', { 'A.java': lines(30), 'B.java': lines(30), 'C.java': lines(30) });
  const check = async (story = 'US10', o = {}) => { const r = await releaseCheck({ op: 'check', folder: dir, story, release: { kind: 'local', name: 'release/2.4' }, ...o }); assert.equal(r.error, undefined); return r; };
  const states = async (story, o) => Object.fromEntries((await check(story, o)).commits.map((c) => [c.subject.replace(/^US10 /, ''), c.state]));
  return { dir, g, put, commit, on, check, states };
}

test('before the release, picked with and without -x, picked with changes, and missing', { skip }, async (t) => {
  const { dir, g, put, commit, on, check } = setUp(t);
  commit('US10 early', { 'A.java': lines(30, { 2: 'early' }) }); g('branch', 'release/2.4');
  const plain = commit('US10 plain', { 'A.java': lines(30, { 2: 'early', 10: 'plain' }) }), moved = commit('US10 context', { 'B.java': lines(30, { 10: 'context' }) }), other = commit('US10 conflict', { 'C.java': lines(30, { 10: 'ours' }) });
  const miss = commit('US10 missing', { 'A.java': lines(30, { 2: 'early', 10: 'plain', 20: 'more' }) }); commit('US100 another story', { 'D.java': 'x\n' });
  on('release/2.4'); commit('unrelated', { 'B.java': lines(30, { 8: 'near it' }) });
  g('cherry-pick', plain); g('cherry-pick', moved);
  g('cherry-pick', '-x', other); put({ 'C.java': lines(30, { 10: 'theirs' }) }); g('add', '-A'); g('commit', '-q', '--amend', '--no-edit', '--date=2020-01-01T00:00:00Z');
  const r = await check();
  assert.deepEqual(r.commits.map((c) => [c.subject, c.state, c.onMain]), [['US10 early', 'in', true], ['US10 plain', 'picked', true], ['US10 context', 'picked', true], ['US10 conflict', 'changed', true], ['US10 missing', 'missing', true]]);
  assert.equal(r.commits[4].hash, miss); assert.ok(r.commits.every((c) => !Number.isNaN(Date.parse(c.landed)))); assert.equal(r.main, 'main'); assert.equal(r.release, 'release/2.4');
  const c = r.commits[3]; assert.equal(c.differs, 2);
  assert.deepEqual((await releaseCheck({ op: 'lines', folder: dir, a: c.hash, b: c.by.hash })).files, [{ file: 'C.java', main: ['+ours'], release: ['+theirs'] }]);
  assert.equal(g('status', '--porcelain'), ''); assert.deepEqual((await check('US11')).commits, []);
});

test('undone in the release, put back, undone on main', { skip }, async (t) => {
  const { g, commit, on, states } = setUp(t); g('branch', 'release/2.4');
  const a = commit('US10 a', { 'A.java': lines(30, { 2: 'a' }) }), b = commit('US10 b', { 'B.java': lines(30, { 2: 'b' }) }), c = commit('US10 c', { 'C.java': lines(30, { 2: 'c' }) });
  commit('US10 d', { 'D.java': 'd\n' }); g('revert', '--no-edit', 'HEAD');
  on('release/2.4'); for (const x of [a, b, c]) g('cherry-pick', x);
  const undo = (n) => { g('revert', '--no-edit', n); return g('rev-parse', 'HEAD'); };
  undo('HEAD~2'); const second = undo('HEAD~2'); undo(second); // a, then b, then b's revert
  on('main'); g('revert', '--no-edit', c);
  assert.deepEqual(await states(), { a: 'reverted', b: 'picked', c: 'undone', d: 'off' });
});

test('a merged branch whose commits name no story, undone as a whole, and picked as one commit', { skip }, async (t) => {
  const { g, commit, on, states, check } = setUp(t); g('branch', 'release/2.4'); g('branch', 'release/2.5');
  on('feature/US10-refunds', '-c'); commit('type', { 'A.java': lines(30, { 2: 'a' }) }); commit('endpoint', { 'B.java': lines(30, { 2: 'b' }) });
  on('main'); commit('other work', { 'C.java': lines(30, { 2: 'c' }) });
  on('feature/US10-refunds'); g('merge', '-q', '--no-edit', 'main'); commit('fix', { 'A.java': lines(30, { 2: 'a', 4: 'fix' }) });
  on('main'); g('merge', '-q', '--no-ff', '--no-edit', 'feature/US10-refunds'); const merge = g('rev-parse', 'HEAD');
  const missing = { type: 'missing', endpoint: 'missing', fix: 'missing' }, picked = { type: 'picked', endpoint: 'picked', fix: 'picked' };
  assert.deepEqual(await states(), missing); g('branch', '-D', 'feature/US10-refunds'); assert.deepEqual(await states(), missing, 'its branch is gone');
  on('release/2.4'); g('cherry-pick', '-x', '-m', '1', merge); assert.deepEqual(await states(), picked); assert.equal((await check()).commits[0].together, true);
  g('revert', '--no-edit', 'HEAD'); assert.deepEqual(await states(), { type: 'reverted', endpoint: 'reverted', fix: 'reverted' });
  on('release/2.5'); g('merge', '-q', '--no-edit', 'main'); const o = { release: { kind: 'local', name: 'release/2.5' } };
  assert.deepEqual(await states('US10', o), { type: 'in', endpoint: 'in', fix: 'in' });
  g('revert', '--no-edit', '-m', '1', merge); assert.deepEqual(await states('US10', o), { type: 'reverted', endpoint: 'reverted', fix: 'reverted' });
});

test('a squashed branch is one commit; one that isn\'t merged, and a backport', { skip }, async (t) => {
  const { g, commit, on, states, check } = setUp(t); g('branch', 'release/2.4');
  on('feature/US10-a', '-c'); commit('one', { 'A.java': lines(30, { 2: 'a' }) }); commit('two', { 'B.java': lines(30, { 2: 'b' }) });
  on('main'); g('merge', '-q', '--squash', 'feature/US10-a'); const squash = commit('US10 Refunds', {});
  assert.deepEqual(await states(), { Refunds: 'missing' });
  on('release/2.4'); commit('only for the release', { 'Z.java': 'z\n' });
  on('backport/US10', '-c'); g('cherry-pick', squash); assert.deepEqual(await states(), { Refunds: 'missing' }, 'the backport isn\'t merged, and the release\'s own work isn\'t the story\'s');
  on('release/2.4'); g('merge', '-q', '--no-ff', '--no-edit', 'backport/US10'); assert.deepEqual(await states(), { Refunds: 'picked' });
  on('main'); on('fix/US10-later', '-c'); commit('later', { 'C.java': lines(30, { 2: 'c' }) });
  const c = (await check()).commits.find((x) => x.subject === 'later'); assert.deepEqual([c.state, c.onMain, c.branch], ['missing', false, 'fix/US10-later']);
  assert.deepEqual(await states('fix/US10-later'), { later: 'missing' }, 'a branch by its name');
});

test('typed in again under another name, only in the release, and a rebased branch', { skip }, async (t) => {
  const { g, commit, on, states } = setUp(t); g('branch', 'release/2.4');
  on('feature/US10', '-c'); commit('US10 rebased', { 'B.java': lines(30, { 2: 'b' }) });
  on('main'); commit('US10 again', { 'A.java': lines(30, { 2: 'a' }) }); commit('unrelated', { 'D.java': 'd\n' }); g('cherry-pick', 'feature/US10');
  on('release/2.4'); commit('hotfixes', { 'A.java': lines(30, { 2: 'a', 20: 'and more' }) }); commit('US10 stopgap', { 'E.java': 'e\n' });
  const version = execFileSync('git', ['--version'], { encoding: 'utf8' }).match(/(\d+)\.(\d+)/), can = version[1] > 2 || version[2] >= 40;
  assert.deepEqual(await states(), { rebased: 'missing', again: can ? 'there' : 'missing', stopgap: 'only' });
});

test('the database changes and settings that the missing commits need', { skip }, async (t) => {
  const { g, commit, on, check } = setUp(t), res = 'src/main/resources', log = (...sets) => `databaseChangeLog:\n${sets.map(([id, col]) => `- changeSet:\n    id: ${id}\n    author: ann\n    changes:\n    - addColumn:\n        tableName: refund\n        columns:\n        - column: {name: ${col}, type: text}\n`).join('')}`;
  commit('base', { [`${res}/application.yml`]: 'refunds:\n  limit: 5\n  url: x\n', [`${res}/application-test.yml`]: 'a: 1\n', [`${res}/application-prod.yml`]: 'a: 1\n', [`${res}/db/changelog/1.yaml`]: log(['1', 'a']) }); g('branch', 'release/2.4');
  const one = commit('US10 one', { [`${res}/application.yml`]: 'refunds:\n  limit: 9\n  url: x\n  api-key: abc-not-shown\n  host: ${REFUND_HOST}\n', [`${res}/application-test.yml`]: 'a: 1\nrefunds:\n  tested: 1\n', [`${res}/db/changelog/1.yaml`]: log(['1', 'changed'], ['2', 'reason']), [`${res}/db/changelog/2.sql`]: '--liquibase formatted sql\n--changeset ann:3\nselect 1;\n',
    'src/main/java/R.java': 'class R {\n @Value("${refunds.max}") int a;\n @Value("${refunds.limit}") int b;\n @Value("${refunds.tested}") int c;\n @Value("${refunds.size:5}") int d;\n}\n', 'src/test/resources/application.yml': 'ignored: 1\n' });
  const two = commit('US10 two', { [`${res}/application.yml`]: 'refunds:\n  limit: 10\n  url: x\n  api-key: abc-not-shown\n  host: ${REFUND_HOST}\n' });
  on('release/2.4'); commit('other', { [`${res}/db/changelog/2.sql`]: '--liquibase formatted sql\n--changeset ann:3\nselect 1;\n' });
  const r = await check(); assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.database.map((x) => [x.id, x.does, x.file.split('/').pop(), x.state, x.commit]), [['1', 'Add column refund', '1.yaml', 'differs', one], ['2', 'Add column refund', '1.yaml', 'missing', one], ['3', 'SQL', '2.sql', 'there', one]]);
  const by = Object.fromEntries(r.settings.map((x) => [x.name, x]));
  assert.deepEqual(r.settings.map((x) => [x.name, x.state, x.lacking?.join() || '']), [['refunds.max', 'none', ''], ['refunds.tested', 'some', 'prod'], ['REFUND_HOST', 'outside', ''], ['refunds.tested', 'missing', ''], ['refunds.api-key', 'missing', ''], ['refunds.host', 'missing', ''], ['refunds.limit', 'differs', '']]);
  assert.deepEqual([by['refunds.limit'].value, by['refunds.limit'].release, by['refunds.limit'].commit], ['10', '5', two]); assert.equal(by['refunds.api-key'].hidden, true); assert.doesNotMatch(JSON.stringify(r), /abc-not-shown/);
  assert.deepEqual(by['refunds.max'].read, { file: 'src/main/java/R.java', line: 2 });
});

test('which branches are releases, newest version first, and what can\'t be asked', { skip }, async (t) => {
  const { dir, g } = setUp(t); for (const b of ['release/2.9', 'release/2.10', 'ship-1', 'feature/x']) g('branch', b); g('tag', 'v1');
  const r = await releaseCheck({ op: 'refs', folder: dir }); assert.deepEqual(r.releases.map((b) => b.name), ['release/2.10', 'release/2.9']); assert.deepEqual(r.tags, [{ kind: 'tag', name: 'v1' }]); assert.equal(r.canFetch, false);
  assert.deepEqual((await releaseCheck({ op: 'refs', folder: dir, releases: ['ship-*'] })).releases.map((b) => b.name), ['ship-1']);
  const ask = (o) => releaseCheck({ op: 'check', folder: dir, story: 'US10', release: { kind: 'local', name: 'release/2.9' }, ...o }).then((x) => x.error);
  assert.match(await ask({ story: 'nothing-here' }), /no branch nothing-here/); assert.match(await ask({ release: { kind: 'local', name: 'gone' } }), /gone is gone/); assert.match(await ask({ release: { kind: 'local', name: '--all' } }), /not a valid/); assert.match(await ask({ story: ' ' }), /Type the number/);
});

// ---- the page
const noop = () => {}; let copied = '', fetched = 0;
const api = { storageSet: noop, releaseCheck: (op, a) => releaseCheck({ op, ...a }), openFolders: async () => [], gitRepo: async () => { fetched++; return { ok: true }; } };
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), addEventListener: noop, dispatchEvent: noop };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: (t, k, v) => { t[k] = v; return true; }, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel', clipboard: { writeText: async (x) => { copied = x; } } } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { releaseCheckOf } = await import('../renderer/app/releasecheck.js');
const { releaseCheckActions: A, onReleaseCheckChange, onReleaseCheckInput } = await import('../renderer/app/actions/releasecheck.js');
const { releaseCheckPageHtml: page } = await import('../renderer/app/views/releasecheck.js');

test('the page: the newest release is chosen, the answer in words, what differs, and what can be copied', { skip }, async (t) => {
  const { dir, g, commit, on } = setUp(t); g('branch', 'release/2.3'); g('branch', 'release/2.4'); Object.assign(DB, { projects: [], settings: {} }); delete DB.general; normalizeDB(DB); S.projectId = null; S.groups = [];
  assert.match((await A['open-releasecheck'](), page()), /Choose the folder that holds the code/, 'without a project');
  const a = commit('US10 <b>a</b>', { 'A.java': lines(30, { 2: 'a' }) }), b = commit('US10 b', { 'B.java': lines(30, { 2: '<i>ours</i>' }) }); on('release/2.4'); g('cherry-pick', '-x', b); commit('wip', { 'B.java': lines(30, { 2: '<i>theirs</i>' }) }); g('reset', '-q', '--soft', 'HEAD~2'); g('commit', '-q', '-m', `US10 b\n\n(cherry picked from commit ${b})`);
  const p = addProject('Shop <b>'); p.codeFolder = dir; S.projectId = p.id; const ck = releaseCheckOf(p.id);
  await A['open-releasecheck'](); assert.equal(ck.release.name, 'release/2.4'); assert.match(page(), /Release check: Shop &lt;b&gt;/);
  onReleaseCheckInput({ id: 'rk-story', value: 'us10' }); await A['rk-check']();
  assert.match(page(), /Not all of it<\/b> <b>US10<\/b>: 1 of 2 commits is missing from release\/2\.4, and 1 was cherry-picked with changes\./); assert.match(page(), /US10 &lt;b&gt;a[\s\S]*Missing[\s\S]*US10 b[\s\S]*2 lines differ/);
  await A['rk-open']({ hash: b }); assert.match(page(), /\+&lt;i&gt;ours[\s\S]*\+&lt;i&gt;theirs/); assert.match(page(), new RegExp(`Open ${b.slice(0, 7)}`));
  await A['rk-command'](); assert.equal(copied, `git cherry-pick -x ${a}`); await A['rk-copy'](); assert.match(copied, /^US10 in release\/2\.4: Not all of it, 1 of 2[\s\S]*- [0-9a-f]{7} US10 <b>a<\/b>: Missing\./);
  onReleaseCheckChange({ id: 'rk-release', value: 'local\nmain' }); while (ck.run) await new Promise((r) => { setTimeout(r, 20); }); assert.match(page(), /Yes<\/b> <b>US10<\/b>: all 2 commits are in main/);
  await A['rk-fetch'](); assert.equal(fetched, 1); assert.ok(!JSON.stringify(DB).includes('US10'));
});
