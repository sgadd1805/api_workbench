// Worktrees and other clones of a repository: main/gitcopies.js against real ones, and moving a project between them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { movePaths, noteCopies, noteBranch, copyOf, copyCount } from '../renderer/app/copies.js';

const require = createRequire(import.meta.url);
const C = require('../main/gitcopies.js'), G = require('../main/gitrepo.js');
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const skip = !hasGit && 'git not installed';

// base/code/orders with one commit, in a folder of its own
function makeRepo(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'copies-')));
  t.after(() => fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10 }));
  const folder = path.join(base, 'code', 'orders'), g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  fs.mkdirSync(path.join(folder, 'api'), { recursive: true });
  g(folder, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Ann'], ['user.email', 'ann@example.com'], ['commit.gpgsign', 'false']]) g(folder, 'config', k, v);
  fs.writeFileSync(path.join(folder, 'api', 'a.txt'), 'one\n');
  g(folder, 'add', '-A'); g(folder, 'commit', '-q', '-m', 'first');
  return { base, folder, g };
}

test('worktrees: added on a new, a local and a remote branch, listed with their state', { skip }, async (t) => {
  const { base, folder, g } = makeRepo(t);
  const { path: fix } = await C.worktreeAdd({ folder, branch: 'fix/login' });
  assert.equal(fix, path.join(base, 'code', 'orders-fix-login'));
  fs.writeFileSync(path.join(fix, 'new.txt'), 'x');
  await assert.rejects(C.worktreeAdd({ folder, ref: { kind: 'local', name: 'fix/login' }, path: path.join(base, 'b') }), /already/);
  await assert.rejects(C.worktreeAdd({ folder, branch: '--force' }), /not a valid branch/);
  await assert.rejects(C.worktreeAdd({ folder, branch: 'ok', path: 'relative' }), /full path/);
  g(folder, 'branch', 'later');
  await C.worktreeAdd({ folder, ref: { kind: 'local', name: 'later' }, path: path.join(base, 'zz') });
  g(folder, 'remote', 'add', 'origin', folder); g(folder, 'branch', 'theirs'); g(folder, 'fetch', '-q'); g(folder, 'branch', '-D', 'theirs');
  const { path: theirs } = await C.worktreeAdd({ folder, ref: { kind: 'remote', name: 'origin/theirs' } });

  const r = await C.copies({ folder: path.join(folder, 'api') });
  assert.equal(r.current, folder); assert.equal(r.prefix, 'api');
  assert.deepEqual(r.copies.map((c) => [c.name, c.branch, c.main, c.changes, c.clone]).sort(),
    [['orders', 'main', true, 0, ''], ['orders-fix-login', 'fix/login', false, 1, ''], ['orders-theirs', 'theirs', false, 0, ''], ['zz', 'later', false, 0, '']]);
  assert.equal(r.copies[0].name, 'orders');
  assert.equal(r.copies[0].subject, 'first');
  assert.equal(g(theirs, 'rev-parse', '--abbrev-ref', '@{u}').trim(), 'origin/theirs');
});

test('removing a worktree stashes its work first; the main copy and locked ones stay', { skip }, async (t) => {
  const { folder, g } = makeRepo(t);
  const { path: wt } = await C.worktreeAdd({ folder, branch: 'fix' });
  fs.writeFileSync(path.join(wt, 'new.txt'), 'x'); fs.writeFileSync(path.join(wt, 'api', 'a.txt'), 'two\n');
  await assert.rejects(C.worktreeRemove({ folder, path: folder }), /main copy/);
  await C.worktreeLock({ folder, path: wt, lock: true });
  assert.equal((await C.copies({ folder })).copies[1].locked, true);
  await assert.rejects(C.worktreeRemove({ folder, path: wt }), /locked/);
  await C.worktreeLock({ folder, path: wt, lock: false });
  assert.deepEqual(await C.worktreeRemove({ folder, path: wt }), { stashed: true });
  assert.equal(fs.existsSync(wt), false);
  const o = await G.overview({ folder });
  assert.match(o.stashes[0].message, /From the worktree orders-fix/);
  assert.ok(o.local.some((b) => b.name === 'fix'));
  assert.deepEqual((await G.commitDetail({ folder, hash: o.stashes[0].hash, stash: true })).commit.files.map((f) => f.path).sort(), ['api/a.txt', 'new.txt']);

  const { path: gone } = await C.worktreeAdd({ folder, ref: { kind: 'local', name: 'fix' } });
  fs.rmSync(gone, { recursive: true });
  assert.equal((await C.copies({ folder })).copies[1].missing, true);
  await C.worktreePrune({ folder });
  assert.equal((await C.copies({ folder })).copies.length, 1);
  await assert.rejects(C.worktreeRemove({ folder, path: gone }), /not a worktree/);
  assert.ok(g(folder, 'status'));
});

test('other clones are found by their remote, with their worktrees; other repositories are not', { skip }, async (t) => {
  const { base, folder, g } = makeRepo(t);
  g(folder, 'remote', 'add', 'origin', 'git@git.example.com:Shop/orders.git');
  const clone = (where, url) => { g(base, 'clone', '-q', folder, where); g(where, 'remote', 'set-url', 'origin', url); return where; };
  const two = clone(path.join(base, 'code', 'review', 'orders2'), 'https://ann@git.example.com/shop/orders');
  clone(path.join(base, 'code', 'billing'), 'https://git.example.com/shop/billing.git');
  const far = clone(path.join(base, 'far', 'orders3'), 'ssh://git@git.example.com:2222/shop/orders.git');
  const { path: wt } = await C.worktreeAdd({ folder: two, branch: 'review' });
  let r = await C.copies({ folder });
  assert.deepEqual(r.clones, [two]);
  assert.deepEqual(r.copies.map((c) => [c.path, c.clone, c.main]), [[folder, '', true], [two, two, true], [wt, two, false]]);
  // A folder inside another clone, or a worktree of it, stands for that clone.
  fs.mkdirSync(path.join(far, 'sub'));
  r = await C.copies({ folder, look: [path.join(far, 'sub'), path.join(base, 'nowhere')] });
  assert.deepEqual(r.clones, [two, far]);
  assert.equal((await C.copies({ folder: wt, known: [folder] })).copies.length, 3);
  // Cloned from here when there is no remote, and then found as a copy.
  g(folder, 'remote', 'remove', 'origin');
  const { path: again } = await C.cloneAgain({ folder, path: path.join(base, 'code', 'orders-again') });
  assert.deepEqual((await C.copies({ folder })).clones, [again]);
});

test('worktrees of a bare repository', { skip }, async (t) => {
  const { base, folder, g } = makeRepo(t);
  const bare = path.join(base, 'shop', 'orders.git');
  g(base, 'clone', '-q', '--bare', folder, bare);
  const main = path.join(base, 'shop', 'main'); g(bare, 'worktree', 'add', '-q', main, 'main');
  const { path: fix } = await C.worktreeAdd({ folder: main, branch: 'fix/a' });
  assert.equal(fix, path.join(base, 'shop', 'fix-a'));
  assert.deepEqual((await C.copies({ folder: main, known: [] })).copies.map((c) => c.name).sort(), ['fix-a', 'main']);
});

test("a remote's address compares without protocol, user, port and .git", () => {
  const same = ['git@git.example.com:shop/orders.git', 'https://git.example.com/shop/orders', 'https://ann:x@git.example.com/shop/orders.git/', 'ssh://git@git.example.com:2222/Shop/Orders.git'];
  assert.deepEqual([...new Set(same.map((u) => C.repoKey(u, '/x')))], ['git.example.com/shop/orders']);
  assert.equal(C.repoKey('../orders/.git', '/code/billing'), path.resolve('/code/orders'));
  assert.deepEqual(C.remotesIn('[core]\n\turl = no\n[remote "origin"]\n\turl = a:b\n\tfetch = +x\n[branch "main"]\n\tremote = origin\n'), ['a:b']);
});

test("a project's own files follow it to another copy; everything else stays", () => {
  const req = (body, grpc) => ({ body, grpc });
  const p = { codeFolder: '/link/orders/api', envs: [{ network: { caFile: '/code/orders/ca.pem', certFile: '/etc/x.pem' } }], databases: [{ caFile: '' }],
    requests: [req({ file: '/link/orders/api/a.json', form: [{ file: true, v: '/code/orders/b.bin' }, { v: '/code/orders/text' }] }, { protoFile: '/code/orders-old/x.proto', includeDirs: '/code/orders/protos, /usr/include' })],
    folders: [{ requests: [req({ file: 'relative.json' })] }], specs: [{ source: { type: 'file', location: '/code/orders/openapi.yaml' } }, { source: { type: 'url', location: 'https://x/y' } }],
    tasks: [{ cwd: '/code/orders' }, { cwd: 'sub' }, { cwd: '' }], logSources: [{ type: 'file', path: '/code/orders/app.log' }, { type: 'ssh', path: '/code/orders/app.log' }] };
  movePaths(p, ['/link/orders', '/code/orders'], '/code/fix');
  assert.equal(p.codeFolder, '/code/fix/api');
  assert.deepEqual(p.envs[0].network, { caFile: '/code/fix/ca.pem', certFile: '/etc/x.pem' });
  const [r] = p.requests;
  assert.deepEqual([r.body.file, r.body.form[0].v, r.body.form[1].v], ['/code/fix/api/a.json', '/code/fix/b.bin', '/code/orders/text']);
  assert.deepEqual(r.grpc, { protoFile: '/code/orders-old/x.proto', includeDirs: '/code/fix/protos, /usr/include' });
  assert.equal(p.folders[0].requests[0].body.file, 'relative.json');
  assert.deepEqual(p.specs.map((s) => s.source.location), ['/code/fix/openapi.yaml', 'https://x/y']);
  assert.deepEqual(p.tasks.map((t) => t.cwd), ['/code/fix', 'sub', '']);
  assert.deepEqual(p.logSources.map((s) => s.path), ['/code/fix/app.log', '/code/orders/app.log']);
});

test('a folder belongs to the nearest copy around it', () => {
  const copy = (path) => ({ path, name: path.split('/').pop(), branch: 'main', head: 'a' });
  noteCopies([copy('/code/orders'), copy('/code/orders/.worktrees/fix'), copy('/review/orders')]);
  assert.equal(copyOf('/code/orders/api').path, '/code/orders');
  assert.equal(copyOf('/code/orders/.worktrees/fix/api').name, 'fix');
  assert.equal(copyOf('/code/orders-2'), null); assert.equal(copyOf(''), null);
  assert.deepEqual([copyOf('/code/orders').name, copyOf('/review/orders').name], ['code/orders', 'review/orders']);
  assert.equal(copyCount('/review/orders'), 3);
  noteBranch({ repo: '/review/orders', branch: '', detached: true, head: 'b', files: [1, 2] });
  assert.equal(copyOf('/review/orders').changes, 2);
});
