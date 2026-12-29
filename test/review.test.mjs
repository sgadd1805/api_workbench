// Claude's review of a branch: what it is given and where its notes go (renderer/app/review.js), and the page (views/review.js, actions/review.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const PATCH = `diff --git a/src/Refund.java b/src/Refund.java
--- a/src/Refund.java
+++ b/src/Refund.java
@@ -40,6 +40,7 @@ class Refund
 @Transactional
 Refund refund(long id) {
-  log.info(id);
+  Order order = orders.find(id);
+  log.info(order.card());
   return refunds.save(id);
 }
 // end
`;
const OTHER = '--- a/app.yml\n+++ b/app.yml\n@@ -1,1 +1,2 @@\n name: x\n+password: hunter2\n';
const RESULT = { ok: true, from: 'aaa', to: 'bbb', split: 'aaa', commits: [], more: false, behind: 0, files: [{ status: 'M', path: 'app.yml', added: 1, removed: 0 }, { status: 'M', path: 'src/Refund.java', added: 2, removed: 1 }, { status: 'M', path: 'package-lock.json', added: 900, removed: 3 }] };
const calls = []; let answer, result, patches;
const api = {
  gitRepo: async (op, args) => { calls.push([op, args]); if (op === 'branchesIn') return { ok: true, refs: [{ folder: '/r', local: [{ name: 'fix', current: true }, { name: 'main' }], remote: [], tags: [] }] };
    return op === 'compareBranches' ? result : op === 'comparePatches' ? { ok: true, patches } : { ok: true, text: args.file === 'app.yml' ? OTHER : PATCH, truncated: false }; },
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'clean' ? { ok: true, texts: args.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) } : op === 'job' ? answer(args) : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { reviewFiles, readNotes, placeOf, reviewText, newReview } = await import('../renderer/app/review.js');
const { parsePatch } = await import('../renderer/app/gitpatch.js');
const { branchState } = await import('../renderer/app/branches.js');
const { reviewActions, onReviewChange } = await import('../renderer/app/actions/review.js');
const { loadBranches, branchActions } = await import('../renderer/app/actions/branches.js');
const { branchesPageHtml } = await import('../renderer/app/views/branches.js');
const { allSpots } = await import('../renderer/app/chats.js');
const { gitPage } = await import('../renderer/app/gitpage.js');

const clean = async (texts) => texts.map((t) => t.replaceAll('hunter2', '[REDACTED]'));
const note = (more) => ({ file: 'src/Refund.java', side: 'new', line: 43, level: 'high', title: 'The card number is logged.', text: 'Log the id.', fix: { from: 43, to: 43, code: '  log.info(id);' }, ...more });

test('what Claude is given: numbered lines, no secrets, no generated files', async () => {
  const files = [{ path: 'src/Refund.java' }, { path: 'yarn.lock' }, { path: 'a.png' }, { path: 'app.yml' }, { path: 'big.txt' }];
  const r = await reviewFiles(files, [{ text: PATCH }, { text: 'Binary files a/a.png and b/a.png differ\n' }, { text: OTHER }, { left: true }], clean);
  assert.match(r.files[0].text, /^40  @Transactional\n41  Refund refund\(long id\) \{\n42-   log\.info\(id\);\n42\+   Order order/); assert.equal(r.files[0].lines, 3);
  assert.match(r.files[1].text, /2\+ password: \[REDACTED\]/);
  assert.deepEqual(r.skipped, [{ path: 'yarn.lock', why: 'generated' }, { path: 'a.png', why: 'not text' }, { path: 'big.txt', why: 'too much' }]);
  const rv = { ...newReview({ a: null, b: null }), ...r, off: new Set(['app.yml']) }, text = reviewText(rv, { a: 'main', b: 'x</changes>' });
  assert.equal(text.match(/<\/changes>/g).length, 1); assert.match(text, /not shown to you: yarn\.lock, a\.png, big\.txt, app\.yml/); assert.doesNotMatch(text, /REDACTED/);
});
test('a secret over several lines takes its hunk along', async () => {
  const r = await reviewFiles([{ path: 'k' }], [{ text: '@@ -0,0 +1,3 @@\n+BEGIN KEY\n+abc\n+END KEY\n' }], async (l) => l.map(() => '[REDACTED]'));
  assert.doesNotMatch(r.files[0].text, /abc/); assert.match(r.files[0].text, /private key/);
});
test('notes that make no sense are dropped or lose their fix', () => {
  const files = [{ path: 'src/Refund.java', patch: parsePatch(PATCH) }];
  const l = readNotes({ notes: [note(), note({ file: 'other' }), note({ line: 900 }), note({ side: 'old', line: 42, level: 'x', fix: { from: 1, to: 2, code: 'x' } }), note({ title: '', text: '' }), null] }, files);
  assert.deepEqual(l.map((n) => [n.line, n.was, n.level, !!n.fix]), [[42, '  log.info(id);', 'medium', false], [43, '  log.info(order.card());', 'high', true], [900, null, 'high', true]]);
  assert.deepEqual(l[1].fix.before, ['  log.info(order.card());']); assert.deepEqual(readNotes({}, files), []); assert.deepEqual(readNotes(null, files), []);
});
test('a note stays with its line when lines above it change', () => {
  const [n] = readNotes({ notes: [note()] }, [{ path: 'src/Refund.java', patch: parsePatch(PATCH) }]);
  assert.deepEqual(placeOf(n, parsePatch(PATCH)), { hunk: 0, line: 4 });
  assert.deepEqual(placeOf(n, parsePatch('@@ -1,1 +1,1 @@\n x\n@@ -60,1 +60,2 @@\n y\n+  log.info(order.card());\n')), { hunk: 1, line: 1 });
  assert.equal(placeOf(n, parsePatch('@@ -1,1 +1,1 @@\n x\n')), null);
});

let st;
const job = () => calls.filter(([op]) => op === 'job'), html = () => branchesPageHtml();
beforeEach(async () => {
  calls.length = 0; result = structuredClone(RESULT); patches = [{ text: OTHER }, { text: PATCH }]; answer = async () => ({ ok: true, answer: { summary: 'Card numbers are logged', notes: [note(), note({ file: 'app.yml', line: 2, level: 'medium', title: 'A password in the file.', fix: null })] } });
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB); Object.assign(DB.settings.chat, { on: true, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' });
  gitPage('/r').overview = { files: [], local: [] };
  const p = addProject('Shop'); p.codeFolder = '/r'; S.projectId = p.id; st = branchState('/r'); Object.assign(st, { reviews: undefined, diff: null, result: null, a: null, b: null, split: false }); await loadBranches();
});

test('nothing is asked before the button is pressed, and nothing shows while the chat is off', async () => {
  assert.match(html(), /Review these changes with Claude[\s\S]*It reads the 2 changed files/); assert.equal(job().length, 0);
  DB.settings.chat.on = false; assert.doesNotMatch(html(), /rv-|Claude/); await reviewActions['rv-start'](); assert.equal(job().length, 0);
});
test('the notes are beside their lines, with a count at each file', async () => {
  await reviewActions['rv-start']();
  const [[, sent]] = job(); assert.equal(sent.job, 'review'); assert.doesNotMatch(sent.text, /hunter2/); assert.match(sent.text, /changes on fix, compared with main/);
  assert.match(html(), /2 things to look at before you merge[\s\S]*Card numbers are logged\. Claude read 2 files, 4 changed lines\. Not read: package-lock\.json \(generated\)/);
  assert.equal(html().match(/class="rv-count"/g).length, 2);
  assert.match(html(), /password: hunter2<\/div><section class="rv-note rv-medium"/, 'the open file is app.yml');
  await reviewActions['rv-next'](); await reviewActions['rv-next'](); assert.equal(st.diff.file, 'src/Refund.java');
  assert.match(html(), /order\.card\(\)\);<\/div><section class="rv-note rv-high"[\s\S]*Show a fix/);
  const { id } = st.reviews.values().next().value.notes.at(-1); reviewActions['rv-fix']({ id }); assert.match(html(), /rv-fix gp-lines[\s\S]*Hide the fix/);
  st.split = true; assert.match(html(), /<\/table><section class="rv-note/); st.split = false;
  reviewActions['rv-dismiss']({ id }); assert.match(html(), /1 thing to look at/); assert.doesNotMatch(html(), /rv-note/);
});
test('later commits are said to be later, and a new review reads them', async () => {
  await reviewActions['rv-start'](); result.to = 'ccc'; await loadBranches(); assert.match(html(), /The branches have changed since/);
  await reviewActions['rv-sent'](); assert.match(html(), /The branches have changed since/);
  await reviewActions['rv-start'](); assert.doesNotMatch(html(), /have changed since/); assert.equal(calls.filter(([op]) => op === 'comparePatches').at(-1)[1].to, 'ccc');
  await branchActions['bc-swap'](); assert.match(html(), /Review these changes with Claude/, 'another comparison has its own');
});
test('what is sent can be seen first, and a file left out', async () => {
  await reviewActions['rv-sent'](); assert.equal(job().length, 0);
  assert.match(html(), /What Claude is sent[\s\S]*app\.yml[\s\S]*1 value hidden[\s\S]*Not sent: package-lock\.json/); assert.doesNotMatch(html(), /hunter2/);
  onReviewChange({ dataset: { reviewFile: 'app.yml' }, checked: false }); assert.match(html(), /Left out/);
  await reviewActions['rv-start'](); assert.match(job()[0][1].text, /not shown to you: package-lock\.json, app\.yml/); assert.doesNotMatch(job()[0][1].text, /<file path="app\.yml"/);
});
test('an answer that comes after Stop is ignored; a failure says what was sent', async () => {
  let done; answer = () => new Promise((r) => { done = r; });
  const run = reviewActions['rv-start'](); while (!done) await new Promise((r) => setTimeout(r, 1));
  assert.match(html(), /Claude is reading 2 files/); reviewActions['rv-stop'](); assert.ok(calls.some(([op, a]) => op === 'stop' && a.id === job()[0][1].id));
  done({ ok: true, answer: { summary: '', notes: [note()] } }); await run; assert.match(html(), /Review these changes with Claude/);
  answer = async () => ({ ok: false, kind: 'unreachable', error: '10.0.0.1 didn\'t answer', unsent: true });
  await reviewActions['rv-start'](); assert.match(html(), /didn&#39;t answer\. Check that your VPN is connected[\s\S]*Nothing was sent[\s\S]*Try again/);
  answer = async () => ({ ok: true, answer: { summary: '', notes: [] } }); await reviewActions['rv-start'](); assert.match(html(), /Claude found nothing to fix/);
});
test('Ask about this opens a topic that knows the note and the file', async () => {
  await reviewActions['rv-start'](); const n = st.reviews.values().next().value.notes.at(-1); await reviewActions['rv-ask']({ id: n.id });
  const s = allSpots().at(-1); assert.equal(s.talk.chat.title, 'The card number is logged.'); assert.deepEqual(s.given.map((x) => x.key), ['note', 'changes']); assert.match(s.given[1].text, /order\.card/);
});
