// Comparing two branches, in one repository and between clones (main/gitcompare.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { firstSides } from '../renderer/app/branches.js';

const { compareBranches, compareFile, comparePatches, branchesIn } = createRequire(import.meta.url)('../main/gitcompare.js');
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const skip = !hasGit && 'git not installed';
const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const save = (dir, files, msg) => {
  for (const [f, text] of Object.entries(files)) if (text == null) fs.rmSync(path.join(dir, f)); else { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  g(dir, 'add', '-A'); g(dir, '-c', 'user.name=Ann', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg);
};
const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

function makeRepo(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), process.platform === 'win32' ? 'compare-' : 'compare:')));
  t.after(() => fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10 }));
  const one = path.join(base, 'one'); fs.mkdirSync(one);
  g(one, 'init', '-q', '-b', 'main');
  save(one, { 'a.txt': lines(20), 'old name.txt': lines(30), 'b.txt': 'b\n' }, 'first');
  g(one, 'switch', '-q', '-c', 'fix');
  save(one, { 'a.txt': lines(20, { 3: 'three' }), 'old name.txt': null, 'dir/new name.txt': lines(30) }, 'on fix');
  save(one, { 'b.txt': 'b  \n' }, 'spaces');
  g(one, 'switch', '-q', 'main');
  save(one, { 'main.txt': 'x\n' }, 'on main');
  return { base, one };
}
const local = (folder, name) => ({ folder, ref: { kind: 'local', name } });

test('since they split, everything, and without spaces', { skip }, async (t) => {
  const { one } = makeRepo(t), sides = { folder: one, a: local(one, 'main'), b: local(one, 'fix') };
  const r = await compareBranches(sides);
  assert.deepEqual(r.files.map((f) => [f.status, f.from, f.path, f.added, f.removed]), [['M', undefined, 'a.txt', 1, 1], ['M', undefined, 'b.txt', 1, 1], ['R', 'old name.txt', 'dir/new name.txt', 0, 0]]);
  assert.deepEqual(r.commits.map((c) => c.subject), ['spaces', 'on fix']);
  assert.equal(r.behind, 1); assert.equal(r.from, r.split);
  assert.deepEqual((await compareBranches({ ...sides, since: false })).files.map((f) => f.status + f.path), ['Ma.txt', 'Mb.txt', 'Rdir/new name.txt', 'Dmain.txt']);
  assert.deepEqual((await compareBranches({ ...sides, spaces: false })).files.map((f) => f.path), ['a.txt', 'dir/new name.txt']);
  const d = await compareFile({ ...sides, from: r.from, to: r.to, file: 'a.txt' });
  assert.match(d.text, /-line 3\n\+three/);
  assert.match((await compareFile({ ...sides, from: r.from, to: r.to, file: 'dir/new name.txt', was: 'old name.txt' })).text, /rename from/);
  await assert.rejects(compareBranches({ ...sides, b: local(one, 'nope') }), /nope is gone/);
  await assert.rejects(compareBranches({ ...sides, b: local(one, '--output=x') }), /not a valid/);
});

test('many patches at once, with limits', { skip }, async (t) => {
  const { one } = makeRepo(t), sides = { folder: one, a: local(one, 'main'), b: local(one, 'fix') };
  const { files, from, to } = await compareBranches(sides), all = { ...sides, from, to, files };
  const { patches } = await comparePatches(all);
  assert.equal(patches.length, 3); assert.match(patches[0].text, /\+three/); assert.match(patches[2].text, /rename from old name/);
  assert.ok(patches.every((p) => !p.truncated));
  const cut = (await comparePatches({ ...all, each: 60, all: 100 })).patches;
  assert.deepEqual(cut.map((p) => [!!p.truncated, !!p.left]), [[true, false], [true, false], [false, true]]);
  assert.ok(cut[0].text.endsWith('\n'), 'cut at the end of a line');
  assert.match((await comparePatches({ ...all, around: 12 })).patches[0].text, /@@ -1,15 /); assert.match(patches[0].text, /@@ -1,6 /);
  await assert.rejects(comparePatches({ ...all, from: '--output=x' }), /./);
});

test('a branch that only another clone has, without fetching it', { skip }, async (t) => {
  const { base, one } = makeRepo(t), two = path.join(base, 'two');
  g(base, 'clone', '-q', one, two);
  g(two, 'switch', '-q', '-c', 'theirs'); save(two, { 'only.txt': 'here\n' }, 'only in two');
  const before = g(one, 'count-objects', '-v'), sides = { folder: one, a: local(one, 'main'), b: local(two, 'theirs') };
  const r = await compareBranches(sides);
  assert.deepEqual(r.files.map((f) => f.path), ['only.txt']); assert.deepEqual(r.commits.map((c) => c.subject), ['only in two']);
  assert.match((await compareFile({ ...sides, from: r.from, to: r.to, file: 'only.txt' })).text, /\+here/);
  assert.equal(g(one, 'count-objects', '-v'), before);
  const { refs } = await branchesIn({ folders: [one, two, path.join(base, 'gone')] });
  assert.deepEqual(refs.map((x) => x.local.map((b) => b.name).sort()), [['fix', 'main'], ['main', 'theirs'], []]);
});

test('branches without a common commit are compared whole', { skip }, async (t) => {
  const { one } = makeRepo(t);
  g(one, 'switch', '-q', '--orphan', 'alone'); save(one, { 'z.txt': 'z\n' }, 'alone');
  const r = await compareBranches({ folder: one, a: local(one, 'main'), b: local(one, 'alone') });
  assert.equal(r.split, ''); assert.ok(r.files.some((f) => f.path === 'z.txt' && f.status === 'A')); assert.ok(r.files.some((f) => f.status === 'D'));
});

test('what is compared at first', () => {
  const names = (local, remote = []) => { const s = firstSides([{ folder: '/x', local: local.map((n) => ({ name: n.replace('*', ''), current: n[0] === '*' })), remote: remote.map((name) => ({ name })), tags: [] }]); return [s.a?.name, s.b?.name]; };
  assert.deepEqual(names(['*fix', 'main', 'old']), ['main', 'fix']);
  assert.deepEqual(names(['*main', 'newest', 'old']), ['main', 'newest']);
  assert.deepEqual(names(['*fix'], ['origin/fix', 'origin/main']), ['origin/main', 'fix']);
  assert.deepEqual(names(['*main']), ['main', 'main']);
  assert.deepEqual(names([]), [undefined, undefined]);
});
