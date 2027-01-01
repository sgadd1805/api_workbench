// Which changed lines no test runs: reading JaCoCo's reports against a branch (main/coverage.js), and how it is shown (renderer/app/coverage.js, views/coverage.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

globalThis.window = { electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: true }) }) };
globalThis.navigator ||= { platform: 'Linux' };
const require = createRequire(import.meta.url), { coverage, commandFor, readReport, addedLines } = require('../main/coverage.js'), { compareBranches } = require('../main/gitcompare.js');
const { coverKey, linesText, stopsIn, untested } = await import('../renderer/app/coverage.js');
const { coverBarHtml, coverFact, coverMark, ticketCoverHtml } = await import('../renderer/app/views/coverage.js');
const { diffBodyHtml } = await import('../renderer/app/views/gitpage.js');
const { parsePatch } = await import('../renderer/app/gitpatch.js');

const line = ([nr, ci, mb = 0, cb = 0]) => `<line nr="${nr}" mi="${ci ? 0 : 3}" ci="${ci}" mb="${mb}" cb="${cb}"/>`;
const report = (pkg, files, start = Date.now() + 60000) => `<?xml version="1.0"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd"><report name="x"><sessioninfo id="a" start="${start}" dump="${start + 9}"/><package name="other"><sourcefile name="A.java">${line([1, 0])}</sourcefile></package><package name="${pkg}"><class name="${pkg}/A" sourcefilename="A.java"/>${Object.entries(files).map(([n, l]) => `<sourcefile name="${n}">${l.map(line).join('')}<counter type="LINE" missed="1" covered="1"/></sourcefile>`).join('')}</package></report>`;
function repo(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cover-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }, commit = (m) => { git('add', '-A'); git('commit', '-qm', m); };
  const side = (name) => ({ folder: dir, ref: { kind: 'local', name } });
  const read = async (name = 'work') => { const x = { a: side('main'), b: side(name) }, r = await compareBranches({ folder: dir, ...x }); return coverage({ ...x, from: r.from, to: r.to }); };
  git('init', '-q', '-b', 'main'); put('.gitignore', 'target/\nbuild/\n'); return { dir, git, put, commit, read };
}
const A = 'src/main/java/com/shop/A.java', XML = 'target/site/jacoco/jacoco.xml';

test('added lines of a patch, whatever the lines say', () => {
  const p = ['diff --git a/x b/x', '--- a/x y', '+++ b/x y\t', '@@ -1 +1,3 @@', '-old', '+++ b/not a file', '+@@ -1 +9 @@', '+c', '@@ -9,0 +12 @@ f', '+d', '--- a/gone', '+++ /dev/null', '@@ -1 +0,0 @@', '-z', ''].join('\n');
  assert.deepEqual([...addedLines(p)], [['x y', [1, 2, 3, 12]]]);
});
test('a report: only the files asked for, by package, and only JaCoCo\'s', () => {
  const r = readReport(report('com/shop', { 'A.java': [[3, 1], [4, 0]] }, 5), [A, 'src/main/java/com/shop/B.java', 'src/main/java/xcom/shop/A.java']);
  assert.equal(r.ran, 5); assert.deepEqual([...r.files].map(([f, l]) => [f, [...l.keys()]]), [[A, [3, 4]]]); assert.equal(readReport('<coverage line-rate="1"/>', [A]), null);
});
test('changed lines against the report, and what can\'t be told', async (t) => {
  const { dir, git, put, commit, read } = repo(t);
  put('pom.xml', '<project/>'); put(A, 'a\nb\nc\n'); commit('one'); git('switch', '-qc', 'work'); put(A, 'a\nB\nC\nd\n}\n'); put('src/test/java/com/shop/ATest.java', 't\n'); put('README.md', 'x\n');
  put('src/main/java/com/shop/New.java', 'n\n'); commit('two');
  assert.equal((await read()).state, 'none');
  put('target/jacoco.exec', 'x'); assert.equal((await read()).state, 'noxml');
  put(XML, report('com/shop', { 'A.java': [[1, 0], [2, 1], [3, 1, 1, 1], [4, 0]] }));
  let d = await read(); assert.deepEqual([d.build, d.state, d.total, d.untested, d.partly, d.later], ['maven', 'ok', 3, 1, 1, false]);
  assert.deepEqual(d.files.map((f) => [f.path, f.state, f.lines]), [[A, 'ok', [[2, 'yes', 0, 0], [3, 'part', 1, 2], [4, 'no', 0, 0]]], ['src/main/java/com/shop/New.java', 'absent', []]]);
  // A second report, of integration tests, adds to it
  put('target/site/jacoco-it/jacoco.xml', report('com/shop', { 'A.java': [[4, 1]] })); assert.equal((await read()).untested, 0); fs.rmSync(path.join(dir, 'target/site/jacoco-it'), { recursive: true });
  put(XML, report('com/shop', { 'A.java': [[4, 0]] }, 1000)); d = await read(); assert.equal(d.files[0].state, 'changed'); assert.equal(d.total, 0); assert.equal(coverFact(d), null);
  put(XML, report('com/shop', { 'A.java': [[4, 0]] })); put(A, 'edited\n'); assert.equal((await read()).files[0].state, 'edited'); git('checkout', '-q', '--', A);
  const soon = Date.now() / 1000 + 60; fs.utimesSync(path.join(dir, 'target/jacoco.exec'), soon, soon); assert.equal((await read()).later, true);
  git('switch', '-q', 'main'); assert.equal((await read()).state, 'elsewhere'); assert.equal((await read('main')).state, 'nothing');
});
test('modules: a class of the same name counts only in its own', async (t) => {
  const { git, put, commit, read } = repo(t), [x, y] = ['x', 'y'].map((m) => `${m}/${A}`);
  for (const f of ['pom.xml', 'x/pom.xml', 'y/pom.xml', 'all/pom.xml']) put(f, '<project/>'); commit('one'); git('switch', '-qc', 'work'); put(x, '1\n'); put(y, '1\n'); commit('two');
  put(`x/${XML}`, report('com/shop', { 'A.java': [[1, 1]] })); put(`y/${XML}`, report('com/shop', { 'A.java': [[1, 0]] }));
  const d = await read(); assert.deepEqual(d.files.map((f) => [f.path, f.lines[0][1]]), [[x, 'yes'], [y, 'no']]);
  for (const m of ['x', 'y']) put(`${m}/${XML}`, ''); put('all/target/site/jacoco-aggregate/jacoco.xml', report('com/shop', { 'A.java': [[1, 1]] })); assert.equal((await read()).total, 2);
});
test('the command that makes a report', async (t) => {
  const { dir, put } = repo(t), own = fs.mkdtempSync(path.join(os.tmpdir(), 'cover-own-')); t.after(() => fs.rmSync(own, { recursive: true, force: true }));
  const of = (win = false) => commandFor({ folder: dir, dir: own }, win);
  assert.equal((await of()).command, ''); put('api/build.gradle', ''); put('gradlew', ''); put('gradlew.bat', '');
  const g = await of(); assert.equal(g.command, `../gradlew -I "${path.join(own, 'coverage.init.gradle')}" test jacocoTestReport`); assert.equal(g.cwd, path.join(dir, 'api')); assert.match(fs.readFileSync(path.join(own, 'coverage.init.gradle'), 'utf8'), /xml\.required/);
  put('pom.xml', '<project/>'); assert.match((await of()).command, /^mvn org\.jacoco:jacoco-maven-plugin:[\d.]+:prepare-agent test org\.jacoco:jacoco-maven-plugin:[\d.]+:report$/);
  put('pom.xml', '<artifactId>jacoco-maven-plugin</artifactId>'); put('mvnw', ''); put('mvnw.cmd', ''); assert.equal((await of()).command, './mvnw test jacoco:report'); assert.equal((await of(true)).command, 'mvnw.cmd test jacoco:report');
});
test('what is shown: the strip, the marks in both kinds of diff, and the ticket\'s list', () => {
  assert.equal(linesText([4]), 'line 4'); assert.equal(linesText([1, 2, 3, 9]), 'lines 1-3 and 9'); assert.equal(linesText([1, 3, 5], 2), 'lines 1, 3 and more');
  const data = { build: 'maven', state: 'ok', ran: Date.now() - 120000, later: false, total: 4, untested: 2, partly: 1, files: [{ path: 'a/A.java', state: 'ok', lines: [[1, 'yes', 0, 0], [2, 'part', 1, 2], [3, 'no', 0, 0], [4, 'no', 0, 0]] }, { path: 'a/<b>.java', state: 'changed', lines: [] }] };
  assert.deepEqual(stopsIn(data, ['a/A.java']), [{ file: 'a/A.java', line: 3 }]); assert.deepEqual(untested(data, 'a/A.java'), [3, 4]); assert.deepEqual(untested(null, 'x'), []);
  const side = { folder: '/r', kind: 'local', name: 'work' }, st = { a: side, b: side, spaces: true, picked: new Set(), result: { from: '1', to: '2', files: [{ path: 'a/A.java' }] }, diff: { file: 'a/A.java', area: 'commit', patch: parsePatch('--- a/a\n+++ b/a\n@@ -0,0 +1,4 @@\n+one\n+two\n+three\n+four\n') } };
  assert.equal(coverBarHtml(st), ''); st.cover = { key: coverKey(st), data, error: '' };
  const bar = coverBarHtml(st); assert.match(bar, /2 of 4 changed lines have no test/); assert.match(bar, /1 more is only partly tested/); assert.match(bar, /2 minutes ago/); assert.match(bar, /&lt;b&gt;\.java/); assert.match(bar, /cv-next/);
  const extra = { top: '', below: () => '', under: () => '', mark: coverMark(st) };
  for (const split of [false, true]) { const html = diffBodyHtml({ ...st, split }, extra); assert.match(html, /cv-yes" data-cover-line="1"/); assert.match(html, /cv-part" data-cover-line="2"><span class="cv-tag">1 of 2 ways tested/); assert.equal(html.match(/No test runs this/g).length, 2); }
  assert.match(ticketCoverHtml(data, linesText), /A\.java<\/span> <span class="hint">lines 3-4/); assert.equal(ticketCoverHtml({ ...data, state: 'none' }, linesText, 'offer'), 'offer');
  st.coverRun = { state: 'failed', message: '<x>', log: true, run: { steps: [{ lines: [{ text: 'a<b' }] }] } }; assert.match(coverBarHtml(st), /The tests failed[\s\S]*&lt;x&gt;[\s\S]*a&lt;b/);
  st.coverRun = null; st.result = { ...st.result, to: '3' }; assert.equal(coverBarHtml(st), '', 'an answer about other commits is not shown'); assert.equal(coverMark(st), null);
});
