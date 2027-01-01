// Story changes: what a branch changes and what has been read of it (main/stories.js), and which files come first (shared/storyfiles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { foldOf, kindOf } from '../renderer/shared/storyfiles.js';

const require = createRequire(import.meta.url), { createStories } = require('../main/stories.js'), { createClaudeEdits } = require('../main/claudeedits.js');
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })(), skip = !hasGit && 'git not installed';
const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) if (text == null) fs.rmSync(path.join(dir, f)); else { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const commit = (dir, files, msg) => { put(dir, files); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', msg); };
const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

function setUp(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stories-'))); t.after(() => fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10 }));
  const one = path.join(base, 'one'), projects = path.join(base, 'claude'); fs.mkdirSync(one); g(one, 'init', '-q', '-b', 'main');
  commit(one, { 'src/A.java': lines(20), 'src/B.java': lines(5), 'README.md': 'hi\n', 'src/gone.js': 'x\n' }, 'first');
  g(one, 'switch', '-q', '-c', 'feature/US1042-refunds');
  commit(one, { 'src/A.java': lines(20, { 3: 'return three();' }), 'src/ATest.java': 'class ATest\n', 'src/B.java': lines(5, { 2: '  line 2' }), 'src/gone.js': null, 'db/changelog/003.yaml': 'a: 1\n', 'yarn.lock': 'lock\n' }, 'work');
  const dir = path.join(base, 'reads'), make = () => createStories({ dir, edits: createClaudeEdits({ folder: () => projects }) });
  const s = make(), at = { folder: one, branch: 'feature/US1042-refunds' };
  const open = async () => s.open(at), file = async (p) => (await open()).files.find((f) => f.path === p), row = async (o) => (await s.list({ folder: one, ...o })).stories.find((x) => x.branch === at.branch);
  const mark = async (p, read = true) => s.mark({ ...at, file: p, id: (await file(p)).id, read });
  const diff = async (p, o) => s.diff({ ...at, base: (await open()).base, file: p, ...o });
  return { base, one, projects, dir, make, s, at, open, file, row, mark, diff };
}

test('files in reading order, with what isn\'t committed; tests, spaces and generated files are apart', { skip }, async (t) => {
  const { one, open, row, diff } = setUp(t);
  put(one, { 'src/New.java': 'enum New { A }\n', 'README.md': 'hello\n' });
  const o = await open();
  assert.deepEqual(o.files.map((f) => [f.path, f.kind, f.fold, f.status]), [['db/changelog/003.yaml', 'Database', '', 'A'], ['src/A.java', 'Logic', '', 'M'], ['README.md', 'Docs', '', 'M'], ['src/ATest.java', 'Code', 'tests', 'A'], ['src/B.java', 'Code', 'spaces', 'M'], ['src/New.java', 'Code', '', 'A'], ['src/gone.js', 'Code', '', 'D'], ['yarn.lock', 'Other', 'generated', 'A']]);
  assert.equal(o.main, 'main'); assert.equal(o.commits, 1); assert.equal(o.dirty, 2); assert.deepEqual(o.log.map((c) => c.subject), ['work']);
  const r = await row(); assert.deepEqual([r.files, r.read, r.all], [5, 0, 8]);
  assert.match((await diff('src/New.java')).text, /\+enum New/); assert.match((await diff('src/A.java')).text, /\+return three/);
  assert.equal(g(one, 'status', '--porcelain', '-uall').split('\n').length, 2, 'nothing is changed in the repository');
});

test('a tick holds through a commit and a merge of main, and clears when the file changes: then only what is new shows', { skip }, async (t) => {
  const { one, s, at, file, row, mark, diff, make } = setUp(t), A = 'src/A.java';
  put(one, { [A]: lines(20, { 3: 'return four();' }) });
  assert.deepEqual(await mark(A), {}); assert.equal((await file(A)).read, true);
  g(one, 'commit', '-qam', 'more'); assert.equal((await file(A)).read, true, 'committing it is no change');
  g(one, 'switch', '-q', 'main'); commit(one, { [A]: lines(20, { 18: 'from main' }) }, 'on main');
  assert.equal((await row()).read, 1, 'nor is being on another branch');
  g(one, 'switch', '-q', at.branch); g(one, 'merge', '-q', '--no-edit', 'main');
  assert.match(fs.readFileSync(path.join(one, A), 'utf8'), /from main/); assert.equal((await file(A)).read, true, 'what main brings isn\'t the story\'s');
  put(one, { [A]: lines(20, { 3: 'return four();', 10: 'return ten();', 18: 'from main' }) });
  const f = await file(A); assert.deepEqual([f.read, f.again, f.sinceKept], [false, true, true]); assert.deepEqual((await row()).again, [A]);
  const d = await diff(A, { since: true }); assert.equal(d.since, true); assert.match(d.text, /\+return ten/); assert.doesNotMatch(d.text, /^[+-]return four/m);
  assert.match((await diff(A)).text, /^\+return four/m, 'all of it on request');
  assert.equal((await make().open(at)).files.find((x) => x.path === A).again, true, 'kept for the next start');
  assert.deepEqual(await s.mark({ ...at, file: A, id: 'abc', read: true }), { moved: true }); assert.equal((await file(A)).read, false, 'what was never shown isn\'t ticked');
  await mark(A); await mark(A, false); assert.deepEqual([(await file(A)).read, (await file(A)).again], [false, false]);
});

test('deleted files and secrets can be ticked; a secret\'s text isn\'t kept', { skip }, async (t) => {
  const { one, dir, file, mark, diff } = setUp(t);
  await mark('src/gone.js'); assert.equal((await file('src/gone.js')).read, true);
  put(one, { 'src/gone.js': 'back\n' }); assert.equal((await file('src/gone.js')).again, true); assert.match((await diff('src/gone.js', { since: true })).text, /\+back/);
  put(one, { '.env': 'PASSWORD=hunter2\n', ['__proto__']: 'x\n' }); const before = fs.readdirSync(dir, { recursive: true }).length;
  await mark('.env'); assert.equal((await file('.env')).read, true); assert.equal(fs.readdirSync(dir, { recursive: true }).length, before);
  put(one, { '.env': 'PASSWORD=hunter3\n' }); assert.deepEqual([(await file('.env')).again, (await file('.env')).sinceKept], [true, false]);
  await mark('__proto__'); assert.equal((await file('__proto__')).read, true);
});

test('what a branch has of its own: made from develop, with an old local main, merged, another worktree, on main itself', { skip }, async (t) => {
  const { base, one, s, at, open } = setUp(t), paths = async (branch) => (await s.open({ folder: one, branch })).files.map((f) => f.path);
  g(one, 'switch', '-q', '-c', 'develop', 'main'); commit(one, { 'dev.txt': 'x\n' }, 'dev');
  g(one, 'switch', '-q', '-c', 'fix/DE7'); commit(one, { 'fix.txt': 'x\n' }, 'fix');
  assert.deepEqual(await paths('fix/DE7'), ['fix.txt']); assert.equal((await s.open({ folder: one, branch: 'fix/DE7' })).main, 'develop');
  g(one, 'switch', '-q', 'main'); g(one, 'merge', '-q', '--no-ff', '-m', 'merge', at.branch);
  const l = (await s.list({ folder: one })).stories; assert.deepEqual(l.map((x) => [x.branch, !!x.merged]).sort(), [['feature/US1042-refunds', true], ['fix/DE7', false]]);
  assert.equal(l.find((x) => x.merged).left, true); assert.equal((await s.list({ folder: one, tagged: ['us1042'] })).stories.find((x) => x.merged).all, 6, 'one in an epic is still counted'); assert.equal((await open()).files.length, 6);
  const other = path.join(base, 'two'); g(one, 'worktree', 'add', '-q', other, 'fix/DE7'); put(other, { 'more.txt': 'x\n' });
  assert.deepEqual(await paths('fix/DE7'), ['fix.txt', 'more.txt'], 'what isn\'t committed in another worktree');
  put(one, { 'README.md': 'on main\n' }); assert.deepEqual((await s.list({ folder: one })).stories.filter((x) => x.main).map((x) => [x.branch, x.files]), [['main', 1]]);
  await assert.rejects(s.open({ folder: one, branch: 'nope' }), /nope is gone/);
});

test('what Claude Code edited here, with the branch it was on', { skip }, async (t) => {
  const { one, projects, s } = setUp(t), file = path.join(projects, 'p', 's1.jsonl'); fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = (x) => fs.appendFileSync(file, `${JSON.stringify({ cwd: one, gitBranch: 'feature/US1042-refunds', timestamp: '2026-01-01T10:00:00Z', ...x })}\n`);
  line({ type: 'user', message: { role: 'user', content: 'Add refunds' } });
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: path.join(one, 'src', 'A.java') } }] } });
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
  assert.deepEqual((await s.claude({ folder: one })).edits, [{ path: 'src/A.java', branch: 'feature/US1042-refunds', at: Date.parse('2026-01-01T10:00:00Z'), title: 'Add refunds' }]);
});

test('names and lines that decide the order', () => {
  const kind = (p, l) => kindOf(p, l).kind;
  assert.equal(kind('src/SecurityConfig.java', ['x']), 'Security'); assert.equal(kind('src/Author.java', ['int x;']), 'Code'); assert.equal(kind('a/Web.java', ['.permitAll()']), 'Security');
  assert.equal(kind('db/migrate/001_add.rb'), 'Database'); assert.equal(kind('CHANGELOG.md'), 'Docs'); assert.equal(kind('Repo.java', ['  @Query("x")']), 'Database');
  assert.equal(kind('a.js', ['// if this']), 'Code'); assert.equal(kind('a.js', ['if (x) y();']), 'Logic'); assert.equal(kind('a.js'), 'Logic'); assert.equal(kind('pom.xml'), 'Build'); assert.equal(kind('app.yml'), 'Settings');
  assert.equal(foldOf('src/test/java/X.java'), 'tests'); assert.equal(foldOf('a/b.test.mjs'), 'tests'); assert.equal(foldOf('src/Contest.java'), ''); assert.equal(foldOf('specs/openapi.yaml'), '');
  assert.equal(foldOf('a.java', { onlySpaces: true }), 'spaces'); assert.equal(foldOf('a.py', { onlySpaces: true }), '', 'indentation is code there'); assert.equal(foldOf('dist/a.js'), 'generated');
});
