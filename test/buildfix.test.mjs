// "Why did this fail?" on a task: finding the files a build names and the command for one test (main/buildfix.js), what Claude is given and what
// may be done with its answer (renderer/app/buildfix.js), and the card (views/buildfix.js, actions/buildfix.js).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildFix, find, named, testCommand } = require('../main/buildfix.js');
const { JOBS } = require('../main/aijobs.js');

const calls = [], disk = new Map(); let answer, start = 0;
const api = {
  buildFix: async (op, args) => { calls.push([op, args]); return buildFix({ op, ...args }); },
  projectFile: async (op, args) => {
    calls.push([op, args]); const f = args.path;
    if (op === 'read') return { ok: true, text: fs.readFileSync(f, 'utf8'), bom: false, eol: '\n', readOnly: '', mtimeMs: disk.get(f) || 1, size: 1 };
    if (op === 'write') { if ((disk.get(f) || 1) !== args.seen.mtimeMs) return { ok: true, changed: 'edited' }; fs.writeFileSync(f, args.text); disk.set(f, (disk.get(f) || 1) + 1); return { ok: true, mtimeMs: disk.get(f), size: 1 }; }
    return { ok: true, now: [] };
  },
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'clean' ? { ok: true, texts: args.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) } : op === 'job' ? answer(args) : { ok: true, chats: [], models: [], profiles: [] }; },
  taskStart: async (def) => { calls.push(['taskStart', def]); start += 1; tell({ id: def.id, state: 'starting', startedAt: start }); return { ok: true }; },
  onTaskState: (fn) => { tell = fn; }, onLogLines: (fn) => { log = fn; }, taskStates: async () => [],
};
let tell, log;
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject, general } = await import('../renderer/app/store.js');
const { newTask, initTasks, taskInfo } = await import('../renderer/app/tasks.js');
const { applyEdits, excerpt, lastRun, partsOf, readEdits, showFile, startOver, fixOf } = await import('../renderer/app/buildfix.js');
const { buildFixActions, onBuildFixChange } = await import('../renderer/app/actions/buildfix.js');
const { buildFixHtml } = await import('../renderer/app/views/buildfix.js');
const { allSpots } = await import('../renderer/app/chats.js');

const PKG = 'src/main/java/com/example/orders', TPKG = 'src/test/java/com/example/orders';
const TEST = 'class RefundServiceTest {\n  @Test void refundsFullAmount() {\n    assertEquals(new BigDecimal("25.00"), refund.amount());\n  }\n}\n';
const OUTPUT = ['▶ ./mvnw clean verify   (in /x)', '[INFO] Running com.example.orders.RefundServiceTest', '[ERROR] RefundServiceTest.refundsFullAmount:3 expected: <25.00> but was: <25.0>', 'password=hunter2', '[ERROR] BUILD FAILURE'];
let dir;
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
before(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bf-'))); initTasks(); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir); disk.clear(); calls.length = 0;
  put('pom.xml', '<project/>'); put(`${PKG}/RefundService.java`, 'class RefundService {}\n'); put(`${TPKG}/RefundServiceTest.java`, TEST); put('target/classes/RefundService.java', 'old');
});

test('finds what Maven, javac, Gradle, stack traces and TypeScript name', async () => {
  put('web/src/app.ts', 'x'); put('src/main/kotlin/Pay.kt', 'x');
  const lines = [`[ERROR] ${dir}/${PKG}/RefundService.java:[12,5] cannot find symbol`, `${dir}/${PKG}/RefundService.java:14: error: ';' expected`, 'web/src/app.ts(3,7): error TS2304', `e: file://${dir}/src/main/kotlin/Pay.kt:9:1 Unresolved`,
    '\tat com.example.orders.RefundServiceTest.refunds(RefundServiceTest.java:37)', '\tat java.base/java.util.List.of(List.java:3)', 'at app//com.example.orders.RefundService.pay(RefundService.java:20)'];
  const { files } = await find({ root: dir, cwd: dir, lines });
  assert.deepEqual(files.map((f) => [f.path, f.lines]), [[`${PKG}/RefundService.java`, [12, 14, 20]], ['web/src/app.ts', [3]], ['src/main/kotlin/Pay.kt', [9]], [`${TPKG}/RefundServiceTest.java`, [37]]]);
});
test('a failed test brings the class it is for along; a name that fits several files brings none', async () => {
  for (const l of ['[ERROR]   RefundServiceTest.refundsFullAmount:37 expected', 'RefundServiceTest > refundsFullAmount() FAILED', '[ERROR] com.example.orders.RefundServiceTest.refundsFullAmount -- Time elapsed: 0.1 s <<< FAILURE!'])
    assert.deepEqual((await find({ root: dir, cwd: dir, lines: [l] })).files.map((f) => path.basename(f.path)), ['RefundServiceTest.java', 'RefundService.java'], l);
  put('a/Same.java', ''); put('b/Same.java', '');
  assert.deepEqual((await find({ root: dir, cwd: dir, lines: ['Same.java:3: error'] })).files.map((f) => f.path), ['pom.xml']);
});
test('nothing outside the folder is found, not even through a link, and the home folder isn\'t searched', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-out-')); fs.writeFileSync(path.join(out, 'Secret.java'), 'x');
  fs.symlinkSync(path.join(out, 'Secret.java'), path.join(dir, 'Secret.java')); fs.symlinkSync(out, path.join(dir, 'linked'));
  const { files } = await find({ root: dir, cwd: dir, lines: [`${out}/Secret.java:1: error`, 'Secret.java:1: error', 'linked/Secret.java:1: error', '../../etc/x.properties:1'] });
  assert.deepEqual(files.map((f) => f.path), ['pom.xml']); fs.rmSync(out, { recursive: true });
  assert.match((await buildFix({ op: 'find', root: os.homedir(), cwd: os.homedir(), lines: [] })).error, /home folder/);
});
test('long lines are read quickly', () => { const t = Date.now(); named(['a/'.repeat(5000), 'a.'.repeat(5000), 'A'.repeat(9000), `[ERROR] ${'a.'.repeat(4000)}`, ' '.repeat(9000)]); assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`); });

test('the command for one test', () => {
  const f = `${TPKG}/RefundServiceTest.java`, t = { type: 'RefundServiceTest', method: 'refunds' }, cmd = (o) => testCommand({ command: './mvnw clean verify', root: dir, cwd: dir, file: f, test: t, ...o }).command;
  assert.equal(cmd(), './mvnw -Dtest=RefundServiceTest#refunds -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false test');
  assert.match(cmd({ command: 'mvn -Pdev -q verify', test: { ...t, method: '' } }), /^mvn -Pdev -Dtest=RefundServiceTest -D/);
  assert.match(cmd({ command: 'mvn -s "my settings.xml" -o -B -Dx=1 -DskipTests -T 4 clean verify' }), /^mvn -s "my settings\.xml" -o -B -Dx=1 -Dtest=/); assert.equal(cmd({ command: 'mvn -f other/pom.xml test' }), ''); assert.equal(cmd({ command: './gradlew -x lint build' }), '');
  put('orders/pom.xml', ''); put(`orders/${f}`, ''); assert.match(cmd({ file: `orders/${f}` }), /^\.\/mvnw -pl orders -am -Dtest/);
  put('shop/api/build.gradle.kts', ''); put(`shop/api/${f}`, ''); assert.equal(cmd({ command: './gradlew build', file: `shop/api/${f}` }), './gradlew :shop:api:test --tests RefundServiceTest.refunds');
});
test('words from Claude never become more than a test\'s name', () => {
  const f = `${TPKG}/RefundServiceTest.java`, none = (o) => assert.equal(testCommand({ command: './mvnw verify', root: dir, cwd: dir, file: f, test: { type: 'RefundServiceTest', method: 'a' }, ...o }).command, '');
  none({ test: { type: 'RefundServiceTest', method: 'a; rm -rf ~' } }); none({ test: { type: 'RefundServiceTest$(id)', method: '' } }); none({ test: { type: 'Other', method: '' } }); none({ test: null });
  none({ command: './mvnw verify && ./deploy.sh' }); none({ command: 'npm test' }); none({ file: `${PKG}/RefundService.java`, test: { type: 'RefundService', method: '' } });
});

const L = (texts) => texts.map((text) => ({ text }));
test('the last run only, and of long output what tells about errors', () => {
  assert.deepEqual(lastRun(L(['▶ a', 'x', '▶ b', 'y'])).map((l) => l.text), ['▶ b', 'y']); assert.equal(lastRun(L(['x'])).length, 1);
  const many = Array.from({ length: 20000 }, (_, i) => `line ${i}`); many[9000] = '[ERROR] the cause';
  const s = excerpt(L(many)); assert.ok(s.length < 62000); assert.match(s, /line 8997\n.*\n.*\n\[ERROR\] the cause\nline 9001/); assert.match(s, /^line 0\n[\s\S]*⋯[\s\S]*line 19999$/);
});
test('a long file is shown around the lines that count', () => {
  assert.deepEqual(partsOf(300, [5]), [[1, 300]]); assert.deepEqual(partsOf(1000, [100, 150, 900]), [[40, 210], [840, 960]]); assert.deepEqual(partsOf(1000, []), [[1, 61]]); assert.deepEqual(partsOf(0, []), []);
});
const shown = (raw, clean = raw, lines = []) => showFile({ path: 'A.java', full: '/r/A.java', lines }, { text: raw, bom: false, mtimeMs: 1, size: 1 }, clean);
test('edits keep line ends, and only ones that fit are taken', () => {
  const f = shown('a\r\nb\r\nc'), e = (x) => readEdits([{ file: 'A.java', from: 2, to: 2, code: 'x\ny', ...x }], [f]);
  assert.equal(f.text, '1| a\n2| b\n3| c'); assert.equal(applyEdits(f.raw, e()), 'a\r\nx\r\ny\r\nc'); assert.equal(applyEdits(f.raw, e({ from: 3, to: 3 })), 'a\r\nb\r\nx\r\ny'); assert.equal(applyEdits(f.raw, e({ code: '' })), 'a\r\nc');
  assert.deepEqual(e({ code: 'b' }), []); assert.equal(e({ to: 4 }), null); assert.equal(e({ file: 'B.java' }), null); assert.equal(e({ from: 3, to: 2 }), null); assert.equal(e({ code: '[REDACTED]' }), null);
  assert.equal(readEdits([{ file: 'A.java', from: 1, to: 2, code: 'x' }, { file: 'A.java', from: 2, to: 3, code: 'y' }], [f]), null);
  assert.equal(applyEdits('a\nb\nc\n', readEdits([{ file: 'A.java', from: 1, to: 1, code: 'x\ny\n' }, { file: 'A.java', from: 3, to: 3, code: 'z' }], [shown('a\nb\nc\n')])), 'x\ny\nb\nz\n');
});
test('a line that holds a secret can\'t be replaced, and a file whose lines no longer match isn\'t shown', () => {
  const f = shown('a\npw=hunter2\n', 'a\npw=[REDACTED]\n'); assert.deepEqual([...f.hidden], [2]); assert.equal(readEdits([{ file: 'A.java', from: 1, to: 2, code: 'x' }], [f]), null);
  assert.equal(shown('a\nKEY\nb\nc\n', 'a\n[REDACTED]\n'), null);
  const cut = shown(Array.from({ length: 1000 }, (_, i) => `l${i + 1}`).join('\n'), undefined, [500]); assert.deepEqual(cut.shown, [[440, 560]]); assert.equal(readEdits([{ file: 'A.java', from: 1, to: 1, code: 'x' }], [cut]), null);
});
test('the form of the answer is strict', () => { const s = JOBS.fix.schema; assert.deepEqual(s.required, ['title', 'text', 'edits', 'test']); assert.equal(s.additionalProperties, false); assert.equal(s.properties.edits.items.additionalProperties, false); });

// ---- the card
const act = (n, d = {}) => buildFixActions[n](d), jobs = () => calls.filter(([op]) => op === 'job'), html = (t) => buildFixHtml(t.id, taskInfo(t.id));
const GOOD = { title: 'One test failed, and the code is right', text: 'It compares <b> with equals.', edits: [{ file: `${TPKG}/RefundServiceTest.java`, from: 3, to: 3, code: '    assertEquals(0, new BigDecimal("25.00").compareTo(refund.amount()));' }], test: { type: 'RefundServiceTest', method: 'refundsFullAmount' } };
function failedTask({ project = true, on = true, more = {} } = {}) {
  Object.assign(DB, normalizeDB({ projects: [] })); Object.assign(DB.settings.chat, { on, address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }); S.projectId = null;
  const p = project ? addProject('P') : null; if (p) { p.codeFolder = dir; S.projectId = p.id; }
  const t = newTask({ name: 'verify', command: './mvnw clean verify', ...(project ? {} : { cwd: dir }), ...more }); (p || general()).tasks.push(t);
  S.page = 'tasks'; S.tasks.id = t.id; S.tasks.view = 'live'; fail(t); answer = () => ({ ok: true, answer: GOOD }); return t;
}
function fail(t, exitCode = 1) { start += 1; log({ id: t.id, lines: OUTPUT.map((text, n) => ({ n, text, level: '' })) }); tell({ id: t.id, state: exitCode ? 'failed' : 'stopped', startedAt: start, exitCode }); }
const end = (t, exitCode) => tell({ ...taskInfo(t.id), state: exitCode ? 'failed' : 'stopped', exitCode });

test('off, or not failed: nothing', () => { let t = failedTask({ on: false }); assert.equal(html(t), ''); t = failedTask(); end(t, 0); assert.equal(html(t), ''); });
test('asks with the output and the files, without secrets, and changes nothing by itself', async () => {
  const t = failedTask(); assert.match(html(t), /Why did this fail\?/); await act('bf-start');
  const { job, text } = jobs()[0][1]; assert.equal(job, 'fix'); assert.match(text, /This failed: \.\/mvnw clean verify/); assert.match(text, /3\| {5}assertEquals\(new/); assert.match(text, /RefundService\.java">/); assert.doesNotMatch(text, /hunter2/);
  const h = html(t); assert.match(h, /One test failed, and the code is right/); assert.match(h, /&lt;b&gt;/); assert.match(h, /Apply and run this test/); assert.equal(read(`${TPKG}/RefundServiceTest.java`), TEST); assert.ok(!calls.some(([op]) => op === 'write' || op === 'taskStart'));
});
test('apply and run the test, then everything', async () => {
  const t = failedTask({ more: { record: true, snapshots: 'x' } }); await act('bf-start'); await act('bf-apply-run');
  assert.match(read(`${TPKG}/RefundServiceTest.java`), /compareTo/); const def = calls.findLast(([op]) => op === 'taskStart')[1];
  assert.match(def.command, /-Dtest=RefundServiceTest#refundsFullAmount/); assert.equal(def.id, t.id); assert.equal(def.record, false); assert.match(html(t), /Running RefundServiceTest\.refundsFullAmount…/);
  end(t, 0); assert.match(html(t), /passes now[\s\S]*Run everything/);
  await act('bf-run'); assert.equal(calls.findLast(([op]) => op === 'taskStart')[1].command, './mvnw clean verify'); assert.match(html(t), /Running it again…/); end(t, 0); assert.match(html(t), /It works now/);
  await act('bf-undo'); await act('bf-close'); fail(t); await act('bf-start'); await act('bf-apply'); await act('bf-test');
  end(t, 1); assert.match(html(t), /still fails[\s\S]*Look again[\s\S]*Undo the change/); await act('bf-start'); assert.equal(jobs().length, 3); assert.match(jobs()[2][1].text, /compareTo/);
});
test('undo puts the file back, but not over a later change', async () => {
  const t = failedTask(); await act('bf-start'); await act('bf-apply'); assert.match(html(t), /The change is in your files/); await act('bf-undo'); assert.equal(read(`${TPKG}/RefundServiceTest.java`), TEST); assert.match(html(t), /Why did this fail/);
  await act('bf-start'); await act('bf-apply'); put(`${TPKG}/RefundServiceTest.java`, 'mine'); disk.set(path.join(dir, TPKG, 'RefundServiceTest.java'), 99); await act('bf-undo'); assert.equal(read(`${TPKG}/RefundServiceTest.java`), 'mine');
});
test('all files or none', async () => {
  const t = failedTask(); answer = () => ({ ok: true, answer: { ...GOOD, edits: [...GOOD.edits, { file: `${PKG}/RefundService.java`, from: 1, to: 1, code: 'class RefundService { int x; }' }] } });
  await act('bf-start'); disk.set(path.join(dir, PKG, 'RefundService.java'), 7); await act('bf-apply');
  assert.equal(read(`${TPKG}/RefundServiceTest.java`), TEST); assert.equal(read(`${PKG}/RefundService.java`), 'class RefundService {}\n'); assert.doesNotMatch(html(t), /The change is in your files/);
});
test('a change that doesn\'t fit can\'t be applied; an answer without one says so', async () => {
  const t = failedTask(); answer = () => ({ ok: true, answer: { ...GOOD, edits: [{ ...GOOD.edits[0], from: 90, to: 91 }] } }); await act('bf-start'); assert.match(html(t), /can't be applied here/); assert.doesNotMatch(html(t), /bf-apply/);
  answer = () => ({ ok: true, answer: { ...GOOD, edits: [], test: null } }); await act('bf-start'); assert.doesNotMatch(html(t), /bf-apply|can't be applied/);
});
test('without a project, with a check before it starts, and a file left out', async () => {
  let t = failedTask({ project: false }); await act('bf-start'); assert.match(html(t), /Apply and run this test/);
  t = failedTask({ more: { preflight: 'c1' } }); await act('bf-start'); assert.match(html(t), /Apply and run again/);
  t = failedTask(); await act('bf-sent'); assert.match(html(t), /What Claude is sent[\s\S]*hidden/); assert.doesNotMatch(html(t), /hunter2/); onBuildFixChange({ dataset: { fixFile: `${PKG}/RefundService.java` }, checked: false });
  await act('bf-start'); assert.doesNotMatch(jobs().at(-1)[1].text, /class RefundService \{/);
});
test('failing to ask, stopping, a new run, and the follow-up', async () => {
  const t = failedTask(); answer = () => ({ ok: false, error: 'No route', kind: 'unreachable', unsent: true }); await act('bf-start'); assert.match(html(t), /No route\. Check that your VPN is connected, then try again\. Nothing was sent\./);
  let done; answer = () => new Promise((r) => { done = r; }); const asked = act('bf-start'); while (!done) await new Promise((r) => { setTimeout(r, 5); }); assert.match(html(t), /Claude is reading/); act('bf-stop'); done({ ok: true, answer: GOOD }); await asked; assert.match(html(t), /Why did this fail/); assert.ok(calls.some(([op]) => op === 'stop'));
  answer = () => ({ ok: true, answer: GOOD }); await act('bf-start'); await act('bf-ask'); const s = allSpots().at(-1); assert.deepEqual(s.given.map((g) => g.key), ['output', 'files', 'fix']); assert.equal(s.talk.chat.title, GOOD.title);
  fail(t); assert.match(html(t), /Why did this fail/); assert.equal(fixOf(t.id, taskInfo(t.id)).state, 'idle'); startOver(t.id, taskInfo(t.id));
});
