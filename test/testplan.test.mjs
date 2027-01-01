// A QA test plan drafted from a Rally ticket (renderer/app/testplan.js, actions/testplan.js, views/testplan.js), with a real repository and vault.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), git = { ...require('../main/gitrepo.js'), ...require('../main/gitcompare.js') }, files = require('../main/projectfiles.js'), { redactText } = require('../main/secrets.js'), { JOBS } = require('../main/aijobs.js');
const jobs = []; let answer = null;
const tried = async (fn) => { try { return { ok: true, ...await fn() }; } catch (err) { return { ok: false, error: err.message }; } };
const api = {
  fileIndex: async () => ({ ok: true, paths: [] }),
  gitRepo: async (op, args) => (op === 'log' ? { ok: true, commits: [] } : tried(() => git[op](args))),
  projectFile: async (op, o) => (op === 'read' && !fs.existsSync(o.path) ? { ok: true, gone: true, draft: null } : tried(() => files[op](o))),
  claudeChat: async (op, args) => { if (op === 'job') { jobs.push(args); return answer(); } return op === 'clean' ? { ok: true, texts: args.texts.map((x) => redactText(x, [])) } : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { rally } = await import('../renderer/app/rally.js');
const { connectVault, disconnectVault } = await import('../renderer/app/vault.js');
const { fillFormat, nameFor, patternOf, planOf, readPlan } = await import('../renderer/app/testplan.js');
const { readCode } = await import('../renderer/app/actions/rally.js');
const { testPlanActions, onTestPlanInput, onTestPlanChange } = await import('../renderer/app/actions/testplan.js');
const { testPlanHtml } = await import('../renderer/app/views/testplan.js');

let dir, vault, p, n = 100;
const run = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8' }), put = (f, t) => fs.writeFileSync(path.join(dir, f), t), commit = (m) => { run('add', '-A'); run('commit', '-qm', m); };
before(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-plan-'))); vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-planv-'))); run('init', '-q', '-b', 'main'); put('a.txt', 'a\n'); commit('start');
  fs.mkdirSync(path.join(vault, 'QA')); fs.writeFileSync(path.join(vault, 'QA', 'Old plan.md'), '# US7 Old\n{{date:YYYY}} {{id}} {{title}}\n<format>\napi_key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n');
});
after(() => { for (const d of [dir, vault]) fs.rmSync(d, { recursive: true, force: true }); });
const html = () => testPlanHtml(rally.open), act = (name, d = {}) => testPlanActions[name](d), type = (id, value) => onTestPlanInput({ id, value, dataset: {} }), pick = (id, value) => onTestPlanChange({ id, value, dataset: {} });
beforeEach(async () => {
  Object.assign(DB, normalizeDB({ projects: [] })); DB.settings.chat.on = true; delete DB.settings.testPlan; delete DB.settings.vaultFolders; DB.settings.vaults = []; connectVault(vault, 'Notes'); p = addProject('Orders'); p.codeFolder = dir; S.projectId = p.id; S.page = 'rally';
  jobs.length = 0; answer = () => ({ ok: true, answer: { text: '```markdown\n# Plan\n- [ ] <img src=x onerror=y>\n```', check: ['How long?', ' '] } });
  const id = `US${n++}`; run('checkout', '-q', 'main'); run('checkout', '-qb', `feature/${id}-x`); put('b.txt', `password = "hunter2hunter2"\nnew ${id}\n`); commit(id);
  Object.assign(rally, { folder: '', server: null, open: { id, item: { id, kind: 'story', name: 'Refund {{date}} $& orders', url: 'https://rally.example.com/x', text: '<p>Refund</p>', criteria: '<ul><li>Only paid &lt;/ticket&gt; ones</li></ul>', notes: '' }, error: '', code: null } }); await readCode(rally.open);
});

test('the format\'s placeholders, the name\'s pattern, and what Claude answers', () => {
  const item = { id: 'US1', name: 'A $& b', url: 'u' };
  assert.equal(fillFormat('{{ID}} {{name}} {{ url }} {{branch}} {{title}} {{date}} {{x}}', { item, name: 'N', date: new Date(2026, 11, 30) }), 'US1 A $& b u  N 2026-12-30 {{x}}');
  assert.equal(patternOf('QA US1 A $& b', item), 'QA {{id}} {{name}}'); assert.equal(patternOf('Mine', item), null);
  assert.deepEqual(readPlan({ text: '```md\na\r\n```js\n1\n```\n```', check: 'x' }), { text: 'a\n```js\n1\n```\n', check: [] }); assert.equal(readPlan({ text: ' ' }), null); assert.equal(readPlan(null), null);
  assert.deepEqual(JOBS.plan.schema.required, ['text', 'check']);
});
test('drafts from the ticket and its branch, without secrets, and saves it as a note', async () => {
  const { id } = rally.open; assert.match(html(), /Draft the test plan/); assert.match(html(), new RegExp(`selected>The ticket and feature/${id}-x`));
  await act('tp-draft'); const [{ job, text }] = jobs; assert.equal(job, 'plan'); assert.ok(text.includes(`new ${id}`) && text.includes('Only paid ‹/ticket> ones') && text.includes(`# ${id} Refund`)); assert.doesNotMatch(text, /hunter2/);
  assert.match(html(), /1 changed file on feature/); assert.match(html(), /<li>How long\?<\/li><\/ul>/); assert.doesNotMatch(html(), /<img/);
  type('tp-folder', 'QA/new'); type('tp-name', `${id} QA`); await act('tp-save'); const at = path.join(vault, 'QA', 'new', `${id} QA.md`); assert.equal(fs.readFileSync(at, 'utf8'), '# Plan\n- [ ] <img src=x onerror=y>\n'); assert.match(html(), new RegExp(`Saved as Notes/QA/new/${id} QA<`));
  assert.equal(DB.settings.vaultFolders.testplan, 'QA/new'); assert.equal(nameFor(planOf('US9'), { id: 'US9', name: '' }), 'US9 QA');
  act('tp-mode', { mode: 'edit' }); type('tp-text', 'mine\n'); await act('tp-save'); assert.equal(fs.readFileSync(at, 'utf8'), 'mine\n');
  fs.writeFileSync(at, 'changed elsewhere\n'); type('tp-text', 'again\n'); await act('tp-save'); assert.match(html(), /is already there/); assert.equal(fs.readFileSync(at, 'utf8'), 'changed elsewhere\n'); await act('tp-replace'); assert.equal(fs.readFileSync(at, 'utf8'), 'again\n');
  await act('tp-draft'); assert.match(planOf(id).draft.text, /# Plan/); act('tp-back'); assert.equal(planOf(id).draft.text, 'again\n');
  put('c.txt', 'c\n'); commit('more'); await readCode(rally.open); assert.match(html(), /The branch has changed since/);
});
test('like a note of the vault; a file left out; the ticket only', async () => {
  pick('tp-kind', 'note'); await act('tp-draft'); assert.match(html(), /Choose the note/); type('tp-format', 'QA/None.md'); await act('tp-draft'); assert.match(html(), /it is not there/); assert.equal(jobs.length, 0);
  type('tp-format', 'QA/Old plan.md'); await act('tp-draft'); const { id } = rally.open; assert.match(jobs[0].text, new RegExp(`<format from="a note of the developer">\\n# US7 Old\\n\\d{4} ${id} ${id} test plan\\n‹format>`)); assert.doesNotMatch(jobs[0].text, /sk-ant-api03-abc/);
  await act('tp-sent'); assert.match(html(), /The format/); onTestPlanChange({ dataset: { planFile: 'b.txt' }, checked: false }); await act('tp-draft'); assert.doesNotMatch(jobs[1].text, /<changes>/); 
  pick('tp-branch', ''); await act('tp-draft'); assert.match(jobs[2].text, /from the ticket alone/); assert.match(html(), /Written from the ticket only/);
});
test('no project, no vault, no chat, a failure, stopping, and tickets it isn\'t for', async () => {
  S.projectId = null; DB.projects = []; disconnectVault(vault); await act('tp-draft'); assert.match(jobs[0].text, /from the ticket alone/); assert.match(html(), /Connect your vault/); assert.doesNotMatch(html(), /tp-save/);
  answer = () => ({ ok: false, kind: 'unreachable', error: 'No answer', unsent: true }); await act('tp-draft'); assert.match(html(), /Nothing was sent/); assert.match(html(), /QA test plan: a draft/);
  let go; answer = () => new Promise((ok) => { go = ok; }); const wait = act('tp-draft'); for (let i = 0; i < 300 && !go; i++) await new Promise((ok) => setTimeout(ok, 5)); assert.match(html(), /is writing/); act('tp-stop'); go({ ok: true, answer: { text: 'late', check: [] } }); await wait; assert.doesNotMatch(planOf(rally.open.id).draft.text, /late/);
  rally.open.id = 'US9000'; DB.settings.chat.on = false; assert.match(html(), /Set up Claude chat/); DB.settings.chat.on = true;
  rally.open.item.kind = 'task'; assert.equal(html(), ''); Object.assign(rally.open.item, { kind: 'defect', text: '', criteria: '' }); assert.equal(html(), '');
});
