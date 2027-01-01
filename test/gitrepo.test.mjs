// The Git page: main/gitrepo.js against real repositories, the patches it stages, and the graph's layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parsePatch, buildPatch } from '../renderer/app/gitpatch.js';
import { layoutGraph } from '../renderer/app/gitgraph.js';

const G = createRequire(import.meta.url)('../main/gitrepo.js');
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const skip = !hasGit && 'git not installed';

function makeRepo(t, { empty = false } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gitrepo-')));
  t.after(() => fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const g = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Ann'], ['user.email', 'ann@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) g('config', k, v);
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(folder, f)), { recursive: true }); fs.writeFileSync(path.join(folder, f), text); };
  const read = (f) => fs.readFileSync(path.join(folder, f), 'utf8');
  const save = (f, text, msg = `edit ${f}`) => { write(f, text); g('add', '-A'); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD').trim(); };
  if (!empty) save('a.txt', 'one\ntwo\nthree\n', 'first');
  return { folder, g, write, read, save };
}
const numbered = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

test('a repository with no commits: overview, log, staging, unstaging, first commit', { skip }, async (t) => {
  const { folder, write } = makeRepo(t, { empty: true });
  write('sub dir/né w.txt', 'x\n');
  let o = await G.overview({ folder });
  assert.equal(o.branch, 'main'); assert.equal(o.head, '');
  assert.deepEqual(o.files.map((f) => [f.path, f.untracked]), [['sub dir/né w.txt', true]]);
  assert.deepEqual((await G.log({ folder })).commits, []);
  o = await G.stage({ folder, paths: ['sub dir/né w.txt'] });
  assert.equal(o.files[0].staged, true);
  o = await G.unstage({ folder, paths: ['sub dir/né w.txt'] });
  assert.equal(o.files[0].untracked, true);
  await G.stage({ folder, paths: ['sub dir/né w.txt'] });
  await assert.rejects(G.commit({ folder, message: '  ' }), /commit message/);
  o = await G.commit({ folder, message: 'First\n\n# not a comment' });
  assert.equal(o.files.length, 0);
  const { commit } = await G.commitDetail({ folder, hash: o.head });
  assert.equal(commit.message, 'First\n\n# not a comment');
  assert.deepEqual(commit.files, [{ status: 'A', path: 'sub dir/né w.txt', added: 1, removed: 0 }]);
});

test('names that look like options or patterns are only names', { skip }, async (t) => {
  const { folder, write } = makeRepo(t);
  const pattern = process.platform === 'win32' ? '[b].txt' : '*.txt'; // a * can't be in a name there
  write(pattern, 'star\n'); write('b.txt', 'b\n'); write('-x', 'dash\n');
  let o = await G.stage({ folder, paths: [pattern] });
  assert.deepEqual(o.files.filter((f) => f.staged).map((f) => f.path), [pattern]);
  o = await G.stage({ folder, paths: ['-x'] });
  assert.equal(o.files.filter((f) => f.staged).length, 2);
  for (const name of ['-D', '--force', 'a b', 'a..b', 'x~1', '@{u}', '']) await assert.rejects(G.createBranch({ folder, name }), /not a valid branch name/, name);
  await assert.rejects(G.reset({ folder, hash: '--hard', mode: 'soft' }), /Bad commit id/);
  await assert.rejects(G.merge({ folder, ref: { kind: 'local', name: '--abort' } }), /not a valid/);
  assert.equal((await G.createBranch({ folder, name: 'fix/issue#12+a' })).branch, 'fix/issue#12+a');
});

test('stage, unstage and discard single hunks and lines', { skip }, async (t) => {
  const { folder, g, write, read, save } = makeRepo(t);
  save('n.txt', numbered(30));
  const edited = numbered(30, { 3: 'THREE\nextra', 25: 'TWENTY-FIVE' });
  write('n.txt', edited);
  const diff = async (area) => parsePatch((await G.fileDiff({ folder, file: 'n.txt', area })).text);
  let p = await diff('unstaged');
  assert.equal(p.hunks.length, 2);
  await G.applyPatch({ folder, action: 'stage', patch: buildPatch(p, 1) });
  assert.equal(g('show', ':n.txt'), numbered(30, { 25: 'TWENTY-FIVE' }));
  // Only the added "extra" line of the first hunk.
  p = await diff('unstaged');
  await G.applyPatch({ folder, action: 'stage', patch: buildPatch(p, 0, { picked: new Set([p.hunks[0].lines.findIndex((l) => l.text === 'extra')]) }) });
  assert.match(g('show', ':n.txt'), /line 3\nextra\nline 4/);
  // Take back part of what's staged.
  p = await diff('staged');
  const i = p.hunks.findIndex((h) => h.lines.some((l) => l.text === 'TWENTY-FIVE'));
  await G.applyPatch({ folder, action: 'unstage', patch: buildPatch(p, i, { reverse: true, picked: new Set([p.hunks[i].lines.findIndex((l) => l.text === 'TWENTY-FIVE')]) }) });
  assert.match(g('show', ':n.txt'), /line 24\nline 26/);
  assert.equal(read('n.txt'), edited, 'the file itself is untouched');
  // Discard one hunk of the file, then put it back.
  g('reset', '-q');
  p = await diff('unstaged');
  const patch = buildPatch(p, 0, { reverse: true });
  await G.applyPatch({ folder, action: 'discard', patch });
  assert.equal(read('n.txt'), numbered(30, { 25: 'TWENTY-FIVE' }));
  await G.applyPatch({ folder, action: 'undiscard', patch });
  assert.equal(read('n.txt'), edited);
});

test('partial patches of new, deleted and unterminated files', { skip }, async (t) => {
  const { folder, g, write, read, save } = makeRepo(t);
  write('new file.txt', 'a\nb\nc\n');
  let p = parsePatch((await G.fileDiff({ folder, file: 'new file.txt', area: 'untracked' })).text);
  assert.equal(p.kind, 'new');
  await G.applyPatch({ folder, action: 'stage', patch: buildPatch(p, 0, { picked: new Set([0, 2]) }) });
  assert.equal(g('show', ':new file.txt'), 'a\nc\n');
  p = parsePatch((await G.fileDiff({ folder, file: 'new file.txt', area: 'staged' })).text);
  await G.applyPatch({ folder, action: 'unstage', patch: buildPatch(p, 0, { reverse: true, picked: new Set([1]) }) });
  assert.equal(g('show', ':new file.txt'), 'a\n');
  p = parsePatch((await G.fileDiff({ folder, file: 'new file.txt', area: 'staged' })).text);
  const o = await G.applyPatch({ folder, action: 'unstage', patch: buildPatch(p, 0, { reverse: true }) });
  assert.equal(o.files.find((f) => f.path === 'new file.txt').untracked, true);

  fs.rmSync(path.join(folder, 'a.txt'));
  p = parsePatch((await G.fileDiff({ folder, file: 'a.txt', area: 'unstaged' })).text);
  assert.equal(p.kind, 'deleted');
  await G.applyPatch({ folder, action: 'stage', patch: buildPatch(p, 0, { picked: new Set([1]) }) });
  assert.equal(g('show', ':a.txt'), 'one\nthree\n');

  g('reset', '-q', '--hard'); save('e.txt', 'x\ny');
  write('e.txt', 'x\nY');
  p = parsePatch((await G.fileDiff({ folder, file: 'e.txt', area: 'unstaged' })).text);
  assert.equal(p.hunks[0].lines.filter((l) => l.noEol).length, 2);
  await G.applyPatch({ folder, action: 'stage', patch: buildPatch(p, 0) });
  assert.equal(g('show', ':e.txt'), 'x\nY');
  assert.equal(read('e.txt'), 'x\nY');
  await assert.rejects(G.applyPatch({ folder, action: 'stage', patch: '+caf\ufffd\n' }), /UTF-8/);
});

test('discarding keeps a copy: tracked edits can be put back, untracked files go to the trash', { skip }, async (t) => {
  const { folder, write, read, g } = makeRepo(t);
  write('a.txt', 'staged\n'); g('add', 'a.txt'); write('a.txt', 'edited\n'); write('junk.txt', 'j\n'); write('keep.txt', 'k\n');
  const trashed = [];
  const o = await G.discard({ folder, paths: ['a.txt', 'junk.txt'] }, async (f) => { trashed.push(f); fs.rmSync(f); });
  assert.equal(read('a.txt'), 'staged\n', 'back to what was staged');
  assert.deepEqual(trashed, [path.join(folder, 'junk.txt')]);
  assert.deepEqual(o.files.map((f) => f.path), ['a.txt', 'keep.txt']);
  await G.undoDiscard({ folder, backup: o.backup, paths: o.restored });
  assert.equal(read('a.txt'), 'edited\n');
});

test('log: decorations, parents, search, one file through a rename, paging', { skip }, async (t) => {
  const { folder, g, save } = makeRepo(t);
  g('switch', '-q', '-c', 'feat/x'); save('b.txt', numbered(9), 'Add the Widget');
  g('switch', '-q', 'main'); save('c.txt', 'c\n', 'other');
  g('merge', '-q', '--no-edit', 'feat/x'); g('tag', 'v1');
  g('mv', 'b.txt', 'moved.txt'); g('commit', '-q', '-m', 'move it');
  const { commits, connected } = await G.log({ folder });
  assert.equal(commits.length, 5); assert.equal(connected, true);
  assert.deepEqual(commits[0].refs, [{ kind: 'local', name: 'main', head: true }]);
  assert.deepEqual(commits[1].refs, [{ kind: 'tag', name: 'v1' }]);
  assert.equal(commits[1].parents.length, 2);
  assert.deepEqual((await G.log({ folder, query: 'widget' })).commits.map((c) => c.subject), ['Add the Widget']);
  assert.equal((await G.log({ folder, query: 'ann' })).commits.length, 5);
  assert.equal((await G.log({ folder, query: commits[2].hash.slice(0, 8) })).commits[0].hash, commits[2].hash);
  assert.deepEqual((await G.log({ folder, file: 'moved.txt' })).commits.map((c) => c.subject), ['move it', 'Add the Widget']);
  const page = await G.log({ folder, limit: 2 });
  assert.equal(page.commits.length, 2); assert.equal(page.more, true);
  const { commit } = await G.commitDetail({ folder, hash: commits[0].hash });
  assert.deepEqual(commit.files, [{ status: 'R', from: 'b.txt', path: 'moved.txt', added: 0, removed: 0 }]);
  assert.match((await G.fileDiff({ folder, file: 'moved.txt', from: 'b.txt', area: 'commit', hash: commits[0].hash })).text, /rename from b\.txt/);
});

test('conflicts: a merge stops for them, a side is taken, then continue or abort', { skip }, async (t) => {
  const { folder, g, save, read } = makeRepo(t);
  save('d.txt', 'd\n');
  g('switch', '-q', '-c', 'side'); save('a.txt', 'side\n'); save('d.txt', 'changed\n');
  g('switch', '-q', 'main'); save('a.txt', 'main\n'); g('rm', '-q', 'd.txt'); g('commit', '-q', '-m', 'drop d');
  const ref = { kind: 'local', name: 'side' };
  let o = await G.merge({ folder, ref });
  assert.equal(o.conflicts, true); assert.equal(o.operation, 'merge');
  assert.deepEqual(o.files.filter((f) => f.conflict).map((f) => f.path), ['a.txt', 'd.txt']);
  o = await G.operation({ folder, step: 'abort' });
  assert.equal(o.operation, ''); assert.equal(read('a.txt'), 'main\n');
  await G.merge({ folder, ref });
  await G.takeSide({ folder, file: 'a.txt', side: 'theirs' });
  o = await G.takeSide({ folder, file: 'd.txt', side: 'ours' }); // ours deleted it
  assert.equal(o.files.some((f) => f.conflict), false);
  o = await G.operation({ folder, step: 'continue' });
  assert.equal(o.operation, ''); assert.equal(read('a.txt'), 'side\n'); assert.equal(fs.existsSync(path.join(folder, 'd.txt')), false);
  await assert.rejects(G.operation({ folder, step: 'abort' }), /Nothing is under way/);
});

test('rebase, cherry-pick, revert and reset', { skip }, async (t) => {
  const { folder, g, save, read } = makeRepo(t);
  g('switch', '-q', '-c', 'topic'); const topic = save('t.txt', 't\n', 'topic work');
  g('switch', '-q', 'main'); const main = save('m.txt', 'm\n', 'main work');
  let o = await G.pick({ folder, hash: topic, kind: 'cherry-pick' });
  assert.equal(read('t.txt'), 't\n');
  o = await G.pick({ folder, hash: o.head, kind: 'revert' });
  assert.equal(fs.existsSync(path.join(folder, 't.txt')), false);
  o = await G.reset({ folder, hash: main, mode: 'hard' });
  assert.equal(o.head, main);
  await G.switchTo({ folder, ref: { kind: 'local', name: 'topic' } });
  await G.rebase({ folder, ref: { kind: 'local', name: 'main' } });
  assert.deepEqual((await G.log({ folder, scope: 'current' })).commits.map((c) => c.subject), ['topic work', 'main work', 'first']);
  o = await G.switchTo({ folder, ref: { kind: 'commit', name: main } });
  assert.equal(o.detached, true);
});

test('stashes: saved with untracked files, popped, dropped and put back', { skip }, async (t) => {
  const { folder, write, read } = makeRepo(t);
  write('a.txt', 'wip\n'); write('u.txt', 'u\n');
  let o = await G.stashSave({ folder, message: 'half done' });
  assert.equal(o.files.length, 0); assert.match(o.stashes[0].message, /half done/);
  const { hash, message } = o.stashes[0];
  const files = (await G.commitDetail({ folder, hash, stash: true })).commit.files;
  assert.deepEqual(files.map((f) => f.path), ['a.txt', 'u.txt']);
  assert.match((await G.fileDiff({ folder, file: 'u.txt', area: 'commit', hash: files[1].hash })).text, /\+u/);
  o = await G.stashUse({ folder, hash, step: 'drop' });
  assert.equal(o.stashes.length, 0);
  o = await G.stashRestore({ folder, hash, message });
  assert.equal(o.stashes[0].message, message);
  o = await G.stashUse({ folder, hash, step: 'pop' });
  assert.equal(o.stashes.length, 0); assert.equal(read('a.txt'), 'wip\n'); assert.equal(read('u.txt'), 'u\n');
  await assert.rejects(G.stashUse({ folder, hash, step: 'pop' }), /gone/);
});

test('remotes: push sets the upstream, never another branch; force needs a fresh lease; pull; delete', { skip }, async (t) => {
  const { folder, g, save, write } = makeRepo(t);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'gitbare-')), other = fs.mkdtempSync(path.join(os.tmpdir(), 'gitother-'));
  t.after(() => { for (const d of [bare, other]) fs.rmSync(d, { recursive: true, force: true }); });
  await assert.rejects(G.push({ folder, branch: 'main' }), /no remote/);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  g('remote', 'add', 'origin', bare);
  let o = await G.push({ folder, branch: 'main' });
  assert.equal(o.pushedTo, 'origin/main'); assert.equal(o.local[0].upstream, 'origin/main');
  // A branch that tracks origin/main must not be pushed onto it.
  g('switch', '-q', '-c', 'work', '--track', 'origin/main'); save('w.txt', 'w\n');
  o = await G.push({ folder, branch: 'work' });
  assert.equal(o.pushedTo, 'origin/work');
  assert.notEqual(o.remote.find((r) => r.name === 'origin/main').hash, o.head);
  // Someone else pushes to main; pulling brings it in.
  const g2 = (...a) => execFileSync('git', ['-c', 'user.name=Bo', '-c', 'user.email=bo@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: other, stdio: 'pipe' });
  g2('clone', '-q', bare, '.'); fs.writeFileSync(path.join(other, 'theirs.txt'), 'hi\n'); g2('add', '-A'); g2('commit', '-q', '-m', 'theirs'); g2('push', '-q');
  await G.switchTo({ folder, ref: { kind: 'local', name: 'main' } });
  save('mine.txt', 'm\n');
  await assert.rejects(G.push({ folder, branch: 'main' }), /reject|fetch first/i);
  await assert.rejects(G.push({ folder, branch: 'main', force: true }), /stale|reject/i);
  o = await G.fetch({ folder });
  assert.deepEqual([o.local.find((b) => b.current).ahead, o.local.find((b) => b.current).behind], [1, 1]);
  await assert.rejects(G.pull({ folder, mode: 'ff' }));
  o = await G.pull({ folder, mode: 'rebase' });
  assert.equal(o.local.find((b) => b.current).behind, 0);
  o = await G.deleteRef({ folder, ref: { kind: 'remote', name: 'origin/work' } });
  assert.equal(o.remote.some((r) => r.name === 'origin/work'), false);
  await assert.rejects(G.deleteRef({ folder, ref: { kind: 'local', name: 'work' } }), /not fully merged/);
  o = await G.deleteRef({ folder, ref: { kind: 'local', name: 'work' }, force: true });
  assert.equal(o.local.some((b) => b.name === 'work'), false);
  // Switching to a remote branch makes a local one that tracks it.
  g('push', '-q', 'origin', 'main:team/topic'); await G.fetch({ folder });
  o = await G.switchTo({ folder, ref: { kind: 'remote', name: 'origin/team/topic' } });
  assert.equal(o.branch, 'team/topic'); assert.equal(o.local.find((b) => b.current).upstream, 'origin/team/topic');
  o = await G.createTag({ folder, name: 'v2', hash: o.head, message: 'two' });
  assert.equal(o.tags[0].hash, o.head, 'an annotated tag shows its commit');
  await G.pushTag({ folder, name: 'v2' });
  write('a.txt', 'hook\n'); fs.writeFileSync(path.join(folder, '.git/hooks/pre-commit'), '#!/bin/sh\necho "lint failed: a.txt"; exit 1\n', { mode: 0o755 });
  await G.stage({ folder, paths: ['a.txt'] });
  await assert.rejects(G.commit({ folder, message: 'x' }), /lint failed/);
});

test('graph layout: a branch and its merge take a second lane, then give it back', () => {
  const c = (hash, ...parents) => ({ hash, parents });
  const { rows, width } = layoutGraph([c('m', 'b', 'x'), c('b', 'a'), c('x', 'a'), c('a')]);
  assert.equal(width, 2);
  assert.deepEqual(rows.map((r) => r.lane), [0, 0, 1, 0]);
  assert.deepEqual(rows[0].lines.map((l) => [l.from, l.to, l.half]), [[0, 0, 'bottom'], [0, 1, 'bottom']]);
  assert.deepEqual(rows[2].lines.map((l) => [l.from, l.to, l.half]), [[0, 0, 'full'], [1, 1, 'top'], [1, 1, 'bottom']]);
  assert.deepEqual(rows[3].lines.map((l) => [l.from, l.to, l.half]), [[0, 0, 'top'], [1, 0, 'top']], 'both lanes join at the shared parent');
  // Every line leaving a row's bottom edge arrives at the next row's top edge.
  for (let i = 0; i + 1 < rows.length; i++) {
    const out = new Set(rows[i].lines.filter((l) => l.half !== 'top').map((l) => l.to)), into = new Set(rows[i + 1].lines.filter((l) => l.half !== 'bottom').map((l) => l.from));
    assert.deepEqual([...out].sort(), [...into].sort());
  }
  // Two unrelated histories; one ends, and its lane is used again.
  assert.deepEqual(layoutGraph([c('p', 'q'), c('r'), c('s'), c('q')]).rows.map((r) => r.lane), [0, 1, 1, 0]);
});

test('the page: graph, staged and unstaged files, a diff with chosen lines, conflicts; everything escaped', async () => {
  const noop = () => {};
  globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (o, k) => o[k] || (() => Promise.resolve({ ok: true })) }) };
  const { DB, S, addProject, normalizeDB } = await import('../renderer/app/store.js');
  const { gitPageHtml } = await import('../renderer/app/views/gitpage.js');
  const { gitPage } = await import('../renderer/app/gitpage.js');
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { openTabs: [], activeTab: null } }); normalizeDB(DB);
  const p = addProject('Shop'); S.projectId = p.id;
  assert.match(gitPageHtml(), /gp-folder/);
  p.codeFolder = '/work';
  const pg = gitPage('/work');
  pg.error = 'fatal: not a git repository'; assert.match(gitPageHtml(), /gp-init/); pg.error = '';
  const head = 'a'.repeat(40), file = (path, over) => ({ path, x: ' ', y: 'M', staged: false, unstaged: true, untracked: false, conflict: false, ...over });
  pg.overview = { repo: '/work', branch: 'main', detached: false, head, operation: '', remotes: ['origin'], stashes: [], tags: [], remote: [],
    local: [{ name: '<b>x', current: false, hash: head, date: '2026-01-01T00:00:00Z', upstream: '', ahead: 0, behind: 0 }, { name: 'main', current: true, hash: head, date: '2026-01-01T00:00:00Z', upstream: 'origin/main', ahead: 2, behind: 1 }],
    files: [file('src/<i>.js'), file('done.js', { x: 'M', y: ' ', staged: true, unstaged: false })] };
  pg.log = { connected: true, more: true, commits: [{ hash: head, parents: [], author: 'A<nn>', email: 'a@x', date: '2026-01-01T00:00:00Z', subject: '<script>', refs: [{ kind: 'local', name: 'main', head: true }] }] };
  let html = gitPageHtml();
  for (const raw of ['<b>x', '<i>.js', 'A<nn>', '<script>']) assert.equal(html.includes(raw), false, raw);
  assert.match(html, /Uncommitted changes/); assert.match(html, /Push ↑2/); assert.match(html, /Pull ↓1/); assert.match(html, /Load more commits/);
  assert.match(html, /data-action="gp-commit"\s+disabled/, 'no message yet');
  pg.message = 'x'; assert.doesNotMatch(gitPageHtml(), /data-action="gp-commit"\s+disabled/);
  const text = '--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n same\n-<old>\n+<new>\n';
  pg.diff = { file: 'f', area: 'unstaged', patch: parsePatch(text), text };
  pg.picked.add('0:2');
  html = gitPageHtml();
  assert.match(html, /Stage 1 line/); assert.match(html, /aria-checked="true"/); assert.equal(html.includes('<old>'), false);
  pg.split = true; assert.match(gitPageHtml(), /diff-side/);
  Object.assign(pg.diff, { conflict: true, text: 'diff --cc f\n@@@ -1,1 -1,1 +1,5 @@@\n++<<<<<<< HEAD\n +mine\n++=======\n+ <theirs>\n++>>>>>>> side\n' });
  pg.overview.operation = 'merge'; pg.overview.files = [file('f', { x: 'U', y: 'U', unstaged: false, conflict: true })];
  html = gitPageHtml();
  assert.match(html, /gp-ours">mine/); assert.match(html, /gp-theirs">&lt;theirs&gt;/); assert.match(html, /disabled[^>]*>Continue/);
});

test('where a repository is, is asked once, and again when the folder gets another .git', { skip }, async (t) => {
  const { folder, g, write, save } = makeRepo(t);
  const hash = save('sub/x.txt', 'x\n'), sub = path.join(folder, 'sub');
  assert.equal(path.resolve(await G.topOf(sub)), folder);
  // Later answers come without git: with none on the PATH the place is still known.
  const PATH = process.env.PATH;
  process.env.PATH = '';
  try { assert.equal(path.resolve(await G.topOf(sub)), folder); } finally { process.env.PATH = PATH; }
  for (let i = 0; i < 2; i++) assert.match((await G.fileDiff({ folder: sub, file: 'sub/x.txt', area: 'commit', hash })).text, /^\+x$/m);
  // The first commit has no parent: everything in it is new.
  const first = g('rev-parse', 'HEAD~1').trim();
  assert.match((await G.fileDiff({ folder, file: 'a.txt', area: 'commit', hash: first })).text, /new file mode/);
  await G.init({ folder: sub });
  assert.equal(path.resolve(await G.topOf(sub)), sub, 'a repository of its own now');
  fs.rmSync(path.join(sub, '.git'), { recursive: true });
  assert.equal(path.resolve(await G.topOf(sub)), folder, 'and the outer one again');
  write('sub/y.txt', 'y\n');
  assert.equal((await G.overview({ folder: sub })).files[0].path, 'sub/y.txt');
});
