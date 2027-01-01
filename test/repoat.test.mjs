// Which repository and branch a folder is in (renderer/app/repoat.js, main/git.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const handlers = {}; createRequire(import.meta.url)('../main/git.js').register({ handle: (name, fn) => { handlers[name] = fn; } });
let hold = null, asks = 0;
globalThis.window = { electronAPI: { gitInfo: async (folder) => { asks++; const r = await handlers['git-info'](null, folder); await hold; return r; } } };
const { branchText, folderLabel, forgetBranch, onRepoChange, repoAt } = await import('../renderer/app/repoat.js');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repoat-'))), repo = path.join(base, 'orders'), fix = path.join(base, 'orders-fix');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();
fs.mkdirSync(path.join(repo, 'service'), { recursive: true }); fs.writeFileSync(path.join(repo, 'service', 'a.txt'), 'a');
git(repo, 'init', '-b', 'main'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'one'); git(repo, 'worktree', 'add', '-b', 'fix/totals', fix);
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
let changes = 0, wake = null; onRepoChange(() => { changes++; wake?.(); });
const answer = async (folder, age) => { const next = new Promise((r) => { wake = r; }); repoAt(folder, age); await next; return repoAt(folder); };

test('each folder has its own branch, also in another worktree, and is named with its repository\'s folder', async () => {
  const a = await answer(path.join(repo, 'service')), b = await answer(path.join(fix, 'service'));
  assert.deepEqual([a.branch, b.branch], ['main', 'fix/totals']);
  assert.equal(folderLabel(path.join(fix, 'service'), path.normalize(b.top)), 'orders-fix/service'); assert.equal(folderLabel(repo, repo), 'orders'); assert.equal(folderLabel('C:\\code\\Orders\\'), 'Orders');
  assert.equal(folderLabel('C:\\code\\orders\\service', 'C:/code/orders'), 'orders/service');
  const before = asks; repoAt(path.join(repo, 'service')); assert.equal(asks, before, 'what is known isn\'t asked again yet');
});
test('no folder, and one outside a repository', async () => {
  assert.equal(repoAt(''), null); const r = await answer(base); assert.equal(r.branch, ''); assert.equal(branchText(r), '');
});
test('a commit that is checked out', async () => {
  await answer(repo); git(repo, 'checkout', '--detach'); const r = await answer(repo, -1);
  assert.equal(branchText(r), `at ${git(repo, 'rev-parse', '--short', 'HEAD')}`); git(repo, 'checkout', 'main');
});
test('an answer from before a switch isn\'t taken', async () => {
  await answer(fix); let go; hold = new Promise((r) => { go = r; });
  repoAt(fix, -1); await new Promise((r) => { setTimeout(r, 150); }); git(fix, 'checkout', '-b', 'later'); forgetBranch(fix); assert.equal(repoAt(fix).branch, 'fix/totals', 'the old one shows meanwhile');
  const was = changes, next = new Promise((r) => { wake = r; }); hold = null; go(); await next;
  assert.equal(repoAt(fix).branch, 'later'); assert.equal(changes, was + 1);
});
