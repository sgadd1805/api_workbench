// A Rally ticket's acceptance criteria against a branch (renderer/app/storycheck.js, actions/storycheck.js, views/storycheck.js), in a real repository.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), git = { ...require('../main/gitrepo.js'), ...require('../main/gitcompare.js') }, { redactText } = require('../main/secrets.js');
const calls = []; let answers = [];
const api = {
  gitRepo: async (op, args) => { if (op === 'log') return { ok: true, commits: [] }; try { return { ok: true, ...await git[op](args) }; } catch (err) { return { ok: false, error: err.message }; } },
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'job' ? answers.shift()(args) : op === 'clean' ? { ok: true, texts: args.texts.map((x) => redactText(x, [])) } : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { rally } = await import('../renderer/app/rally.js');
const { plainText } = await import('../renderer/app/richtext.js');
const { checkOf, sidesFor, ticketText, readPoints } = await import('../renderer/app/storycheck.js');
const { readCode } = await import('../renderer/app/actions/rally.js');
const { storyCheckActions, onStoryCheckChange } = await import('../renderer/app/actions/storycheck.js');
const { onStoryPathChange } = await import('../renderer/app/actions/storypath.js');
const { pathOf } = await import('../renderer/app/storypath.js');
const { storyPathHtml } = await import('../renderer/app/views/storypath.js');
const { fileDoc } = await import('../renderer/app/files.js');
const { fileTabs } = await import('../renderer/app/groups.js');

const REFUND = 'class Refund {\n  void refund(long id) {\n    save(id);\n  }\n}\n', NEW = REFUND.replace('    save(id);', '    if (paid(id)) save(id);\n    String password = "hunter2hunter2";');
let dir;
const run = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8' }), put = (f, t) => fs.writeFileSync(path.join(dir, f), t);
const commit = (m) => { run('add', '-A'); run('commit', '-qm', m); };
before(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-story-'))); run('init', '-q', '-b', 'main'); put('Refund.java', REFUND); commit('start');
  run('checkout', '-qb', 'other'); put('b.txt', 'b\n'); commit('b'); run('checkout', '-q', 'main'); run('checkout', '-qb', 'feature/US1042-refunds'); put('Refund.java', NEW); put('RefundTest.java', 'class RefundTest {}\n'); commit('refunds');
});
after(() => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10 })); // Windows: git may still be running in it

const ITEM = { id: 'US1042', kind: 'story', name: 'Refund an order', text: '<p>As an <b>agent</b> I refund orders</p>', criteria: '<ul><li>Only paid orders</li><li>Only an ADMIN</li></ul>', notes: '' };
const point = (title, state, x = {}) => ({ title, state, text: `${title}.`, places: [], todo: '', ...x });
const POINTS = [point('Only paid orders', 'done', { places: [{ file: 'Refund.java', line: 3 }, { file: 'Refund.java', line: 900 }, { file: '/etc/passwd', line: 1 }] }), point('Not twice', 'risk'), point('Only an ADMIN', 'missing', { todo: 'Let only an ADMIN refund' }), point('An email', 'unclear', { todo: 'Ask whether US1043 covers the email' })];
const say = (points) => () => ({ ok: true, answer: { points } }), act = (n, d = {}) => storyCheckActions[n](d), jobs = () => calls.filter(([op]) => op === 'job').map(([, a]) => a), html = (step = 'check') => { pathOf(dir, 'US1042').step = step; return storyPathHtml(rally.open); }, use = (key) => { p.storyPath.branches.US1042 = key; html(); };
let p;
beforeEach(async () => {
  Object.assign(DB, normalizeDB({ projects: [] })); Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); DB.todos = []; p = addProject('Orders'); p.codeFolder = dir; S.projectId = p.id; S.page = 'rally'; calls.length = 0; answers = [];
  rally.folder = ''; rally.server = null; rally.open = { id: 'US1042', item: { ...ITEM }, error: '', code: null }; const ch = checkOf(dir, 'US1042'); Object.assign(ch, { id: '', state: 'idle', view: 'points', branch: '', key: '', files: null, skipped: [], points: [], read: null, added: null, merge: null, problem: null }); ch.off.clear();
  await readCode(rally.open);
});

test('Rally\'s text as plain text; what counts as a branch for it', () => {
  assert.equal(plainText('<div>One&nbsp;&lt;b&gt; &amp;lt;</div><ul><li><p>a</p></li><li>b<br/>c</li></ul><script>x()</script><!-- y -->'), 'One <b> &lt;\n- a\n- b\nc');
  assert.equal(ticketText(ITEM), 'US1042 Refund an order\n\nDescription:\nAs an agent I refund orders\n\nAcceptance criteria:\n- Only paid orders\n- Only an ADMIN');
  const refs = { local: [{ name: 'main', hash: '1' }, { name: 'x', hash: '2', current: true }], remote: [{ name: 'origin/fix/US7-y', hash: '3' }, { name: 'origin/z', hash: '4' }] };
  assert.equal(sidesFor(refs, 'US7').likely.name, 'origin/fix/US7-y'); assert.equal(sidesFor(refs, 'US8').likely.name, 'x'); assert.deepEqual(sidesFor(refs, 'US8').branches.map((b) => b.name), ['x']);
  assert.equal(sidesFor({ local: [{ name: 'main', hash: '1', current: true }], remote: [] }, 'US7').likely, null); assert.deepEqual(readPoints({}, []), []);
});
test('checks the branch that names the ticket, shows where, and puts the open points on the to-do list', async () => {
  assert.match(html(), /what feature\/US1042-refunds changes/); answers = [say(POINTS)]; await act('story-check');
  const [{ job, text }] = jobs(), h = html(); assert.equal(job, 'story'); assert.match(text, /- Only an ADMIN/); assert.match(text, /3\+ {5}if \(paid\(id\)\)/); assert.match(text, /RefundTest/); assert.doesNotMatch(text, /hunter2|b\.txt/);
  assert.match(h, /2 of 4 acceptance criteria are done/); assert.match(h, /feature\/US1042-refunds, 2 files/); assert.match(h, /Refund\.java:3</); assert.doesNotMatch(h, /900|passwd|has changed since/);
  await act('story-open', { i: '0', n: '0' }); assert.ok(fileTabs().includes(path.join(dir, 'Refund.java'))); assert.equal(fileDoc(path.join(dir, 'Refund.java')).goto.line, 3);
  act('story-todos'); act('story-todos'); assert.deepEqual(DB.todos.map((t) => [t.text, t.tickets]), [['Let only an ADMIN refund', ['US1042']], ['Ask whether US1043 covers the email', ['US1043', 'US1042']]]); assert.match(html(), /On your to-do list/);
  answers = [() => ({ ok: true, answer: { title: 'US1042 Refund paid orders', text: 'Agents can refund.\n\n## Changes\n- a <b>' } })]; await act('story-merge');
  assert.equal(jobs()[1].job, 'merge'); assert.match(jobs()[1].text, /<found>\n- Only paid orders \(done\)/); assert.match(html('merge'), /US1042 Refund paid orders/); assert.match(html('merge'), /- a &lt;b&gt;/);
});
test('says when the branch or the ticket changed; files can be left out', async () => {
  await act('story-sent'); assert.match(html(), /What Claude is sent/); assert.match(html(), /ai-hidden/); assert.equal(jobs().length, 0); onStoryCheckChange({ dataset: { storyFile: 'RefundTest.java' }, checked: false });
  answers = [say(POINTS)]; await act('story-check'); assert.doesNotMatch(jobs()[0].text, /class RefundTest/); assert.match(html(), /, 1 file\./);
  rally.open.item = { ...ITEM, criteria: '<p>New</p>' }; assert.match(html(), /ticket has changed since/); rally.open.item = { ...ITEM };
  put('c.txt', 'c\n'); commit('c'); await readCode(rally.open); assert.match(html(), /branch has changed since/); run('reset', '-q', '--hard', 'HEAD~1');
  use('local\nother'); answers = [say([])]; await act('story-check'); assert.match(jobs()[1].text, /b\.txt/); assert.match(html(), /found no acceptance criteria/);
});
test('stopping, a failure, a branch without commits, no project, no chat', async () => {
  let go; answers = [() => new Promise((ok) => { go = ok; })]; const wait = act('story-check'); for (let i = 0; i < 300 && !go; i++) await new Promise((ok) => setTimeout(ok, 5)); assert.match(html(), /is comparing/); act('story-stop'); go(say(POINTS)()); await wait; assert.match(html(), /Is this ticket done/);
  answers = [() => ({ ok: false, kind: 'unreachable', error: 'No answer', unsent: true })]; await act('story-check'); assert.match(html(), /VPN is connected, then try again\. Nothing was sent/);
  run('branch', 'empty', 'main'); await readCode(rally.open); use('local\nempty'); await act('story-check'); assert.match(html(), /empty has no changes to read/); assert.equal(jobs().length, 2); run('branch', '-D', 'empty');
  S.projectId = null; assert.match(html(), /wasn't checked/); const q = addProject('Other'); q.codeFolder = '/nowhere'; assert.match(html(), /Choose a project/); onStoryPathChange({ id: 'story-project', value: dir, dataset: {} }); await readCode(rally.open); assert.match(html(), /class="sp-steps"/);
  DB.settings.chat.on = false; assert.match(html(), /Set up Claude chat/); Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); rally.open.item = { ...ITEM, text: '', criteria: '' }; assert.match(html(), /nothing to check/);
});
