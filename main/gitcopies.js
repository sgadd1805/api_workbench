'use strict';
// A repository's copies on this computer: its worktrees, and other clones of it with theirs. The Git page lists them
// and moves the project from one to another (renderer/app/actions/copies.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, topOf, refArg, nameArg, overview } = require('./gitrepo');

const HOOKS_MS = 10 * 60000, CLONE_MS = 60 * 60000;
const DEPTH = 2, MAX_FOLDERS = 3000, AT_ONCE = 6;
// Folders below the home folder that hold no code, and that macOS asks the user about before an app may look.
const PERSONAL = new Set(['Applications', 'Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures', 'Public', 'Videos', 'AppData', 'OneDrive']);

// `git worktree list --porcelain` → [{ path, head, branch, detached, bare, locked, lockReason, missing }], the main one first
function parseWorktrees(out) {
  return out.split(/\r?\n\r?\n/).filter((b) => b.trim()).map((block) => {
    const w = { path: '', head: '', branch: '', detached: false, bare: false, locked: false, lockReason: '', missing: false };
    for (const line of block.split(/\r?\n/)) {
      const [, key, value = ''] = /^(\S+) ?(.*)$/.exec(line) || [];
      if (key === 'worktree') w.path = path.normalize(value);
      else if (key === 'HEAD') w.head = value;
      else if (key === 'branch') w.branch = value.replace(/^refs\/heads\//, '');
      else if (key === 'detached' || key === 'bare') w[key] = true;
      else if (key === 'locked') { w.locked = true; w.lockReason = value; }
      else if (key === 'prunable') w.missing = true;
    }
    return w;
  });
}
const worktrees = async (folder) => parseWorktrees(await run(folder, ['worktree', 'list', '--porcelain']));

// A remote's address without what differs between clones of the same repository (https or ssh, user, port, ".git").
// A remote that is a folder becomes its full path.
function repoKey(url, folder) {
  const u = url.trim().replace(/^file:\/\//, '');
  const full = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/+(.+)$/i.exec(u) || (/^[A-Za-z]:[\\/]/.test(u) ? null : /^(?:[^@/\\]+@)?([^/\\:]+):(?!\/\/)\/*(.+)$/.exec(u));
  const tidy = (s) => s.replace(/[\\/]+$/, '').replace(/[\\/]?\.git$/i, '');
  return full ? tidy(`${full[1]}/${full[2]}`).toLowerCase() : tidy(path.resolve(folder, u));
}
const ownKey = (folder) => repoKey(folder, folder);
// Read as text: looking at a folder never runs git in it before it's known to be the same repository.
function remotesIn(config) {
  let inRemote = false; const urls = [];
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) inRemote = /^\s*\[remote\s/i.test(line);
    else if (inRemote) { const m = /^\s*url\s*=\s*"?(.*?)"?\s*$/i.exec(line); if (m) urls.push(m[1]); }
  }
  return urls;
}

const read = (file) => fs.promises.readFile(file, 'utf8').catch(() => null);
const isDir = (p) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);
// The config of the repository a folder holds (a normal or a bare one), or null. A worktree isn't one of its own.
async function configOf(folder) {
  if (await isDir(path.join(folder, '.git'))) return read(path.join(folder, '.git', 'config'));
  return (await isDir(path.join(folder, 'objects'))) && (await isDir(path.join(folder, 'refs'))) ? read(path.join(folder, 'config')) : null;
}

// Repositories in and below the given folders → [{ path, config }]
async function repositoriesIn(folders) {
  const found = new Map(), seen = new Set();
  let queue = folders.map((p) => [p, DEPTH]);
  while (queue.length && seen.size < MAX_FOLDERS) {
    const next = [];
    await inTurns(queue.slice(0, MAX_FOLDERS - seen.size), async ([dir, depth]) => {
      if (seen.has(dir)) return;
      seen.add(dir);
      const config = await configOf(dir);
      if (config != null) { found.set(dir, config); return; }
      if (!depth) return;
      const home = dir === os.homedir() || dir === path.parse(dir).root;
      const inside = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const d of inside) if (d.isDirectory() && !/^\.|^node_modules$/.test(d.name) && !(home && PERSONAL.has(d.name))) next.push([path.join(dir, d.name), home ? 0 : depth - 1]);
    });
    queue = next;
  }
  return [...found].map(([p, config]) => ({ path: p, config }));
}

async function inTurns(list, work) {
  const left = [...list.entries()], out = [];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left.length) { const [i, x] = left.shift(); out[i] = await work(x); } }));
  return out;
}

// What a copy holds: uncommitted files, commits ahead and behind, its last commit.
async function stateOf(w) {
  if (w.missing || w.bare) return w;
  try {
    const [status, last] = await Promise.all([
      run(w.path, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal']),
      run(w.path, ['log', '-1', '--no-show-signature', '--format=%cI%x1f%s'], { okCodes: [0, 128] }),
    ]);
    const lines = status.split('\n').filter(Boolean), ab = /^# branch\.ab \+(\d+) -(\d+)/m.exec(status), [date = '', subject = ''] = last.trimEnd().split('\x1f');
    return { ...w, changes: lines.filter((l) => l[0] !== '#').length, ahead: Number(ab?.[1] || 0), behind: Number(ab?.[2] || 0), date, subject };
  } catch (err) { return { ...w, error: err.message }; }
}

// Every copy of the repository in `folder`. look: folders to search for other clones, besides the one that holds this
// repository. known: the clones found before, which are read again without searching.
// → { current, prefix (folder's place inside its copy), clones: [path], copies: [{ …worktree, …state, main, clone, name }] }
//   clone: '' for this repository's own worktrees, else the path of the clone it belongs to
async function copies({ folder, look = [], known = null }) {
  const top = path.normalize(await topOf(folder));
  const [own, prefix, urls] = await Promise.all([worktrees(top), run(folder, ['rev-parse', '--show-prefix']), run(top, ['config', '--get-regexp', '^remote\\..*\\.url$'], { okCodes: [0, 1] })]);
  const main = own[0].path;
  let clones = known;
  if (!clones) {
    const mine = new Set([ownKey(main), ...urls.split('\n').filter(Boolean).map((l) => repoKey(l.slice(l.indexOf(' ') + 1), main))]);
    const real = (p) => fs.promises.realpath(p).catch(() => null);
    // A folder inside a repository, or one of its worktrees, stands for that repository too.
    const holders = await inTurns(look, (p) => worktrees(p).then((l) => l[0].path, () => null));
    const from = [...new Set((await Promise.all([path.dirname(main), ...look, ...holders].filter(Boolean).map(real))).filter(Boolean))];
    const near = await repositoriesIn(from);
    clones = near.filter((r) => r.path !== main && [ownKey(r.path), ...remotesIn(r.config).map((u) => repoKey(u, r.path))].some((k) => mine.has(k))).map((r) => r.path).sort();
  }
  const others = await inTurns(clones, (c) => worktrees(c).catch(() => []));
  const all = [...own.map((w, i) => ({ ...w, main: !i, clone: '' })), ...others.flatMap((list, n) => list.map((w, i) => ({ ...w, main: !i, clone: clones[n] })))].filter((w) => !w.bare);
  return { current: top, prefix: prefix.trim().replace(/\/$/, ''), clones, copies: await inTurns(all, async (w) => ({ ...(await stateOf(w)), name: path.basename(w.path) })) };
}

const absolute = (p) => { if (!path.isAbsolute(p || '')) throw new Error('Give the full path of the folder'); return path.normalize(p); };
// Beside the main copy, named after it and the branch: …/orders and fix/login → …/orders-fix-login
async function beside(top, name) {
  const [main] = await worktrees(top), dir = name.replace(/[^\p{L}\p{N}_.-]+/gu, '-');
  return main.bare ? path.join(path.dirname(main.path), dir) : `${main.path}-${dir}`;
}

// A new worktree on a new branch (`branch`, starting at `from`), or on what `ref` names: a local branch, a remote one
// (making a local branch that follows it), a tag or a commit. → { path }
async function worktreeAdd({ folder, path: where = '', branch = '', from = null, ref = null }) {
  const top = await topOf(folder);
  let args, name = branch;
  if (branch) args = [['--no-track', '-b', nameArg(branch)], from ? [refArg(from)] : []];
  else {
    const full = refArg(ref || {});
    name = ref.name;
    if (ref.kind === 'local') args = [[], [ref.name]];
    else if (ref.kind === 'remote') {
      const o = await overview(top), remote = o.remotes.find((r) => ref.name.startsWith(r + '/'));
      name = nameArg(ref.name.slice((remote || ref.name.split('/')[0]).length + 1));
      args = o.local.some((b) => b.name === name) ? [[], [name]] : [['--track', '-b', name], [ref.name]];
    } else { args = [['--detach'], [full]]; if (ref.kind === 'commit') name = ref.name.slice(0, 7); }
  }
  const to = where.trim() ? absolute(where.trim()) : await beside(top, name);
  await run(top, ['worktree', 'add', ...args[0], to, ...args[1]], { timeout: HOOKS_MS });
  return { path: to };
}

async function worktreeOf(folder, where) {
  const w = (await worktrees(folder)).find((x) => x.path === path.normalize(where));
  if (!w) throw new Error(`${where} is not a worktree of this repository any more`);
  return w;
}
// Removes a worktree's folder; its branch stays. Uncommitted work goes to a stash first, so git is never forced.
async function worktreeRemove({ folder, path: where }) {
  const list = await worktrees(folder), w = await worktreeOf(folder, where);
  if (w.path === list[0].path) throw new Error("This is the repository's main copy, not a worktree");
  if (w.locked) throw new Error('This worktree is locked');
  let stashed = false;
  if ((await run(w.path, ['status', '--porcelain', '--untracked-files=normal'])).trim()) {
    await run(w.path, ['stash', 'push', '--include-untracked', '-m', `From the worktree ${path.basename(w.path)}`], { literal: false });
    stashed = true;
  }
  await run(list[0].path, ['worktree', 'remove', w.path], { timeout: HOOKS_MS });
  return { stashed };
}
async function worktreeLock({ folder, path: where, lock }) {
  const w = await worktreeOf(folder, where);
  await run(folder, ['worktree', lock ? 'lock' : 'unlock', w.path]);
  return {};
}
// Forgets worktrees whose folders are gone.
async function worktreePrune({ folder }) { await run(folder, ['worktree', 'prune']); return {}; }

// Another clone, from the same remote, or from this copy if it has none (a remote that is a relative folder is
// relative to this copy, where git runs). → { path }
async function cloneAgain({ folder, path: where }) {
  const top = await topOf(folder), remotes = (await run(top, ['remote'])).split('\n').filter(Boolean);
  const url = remotes.length ? (await run(top, ['remote', 'get-url', remotes.includes('origin') ? 'origin' : remotes[0]])).trim() : top;
  const to = absolute(where);
  await run(top, ['clone', '--', url, to], { timeout: CLONE_MS });
  return { path: to };
}

module.exports = { copies, worktreeAdd, worktreeRemove, worktreeLock, worktreePrune, cloneAgain, parseWorktrees, repoKey, remotesIn };
