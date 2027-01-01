'use strict';
// The Git page's repository work (renderer/app/actions/gitpage.js): the commit graph's log, the working tree,
// staging by file or patch, commits, branches, merging, stashes, tags and remotes. main/git.js has the read-only
// history lookups. Everything runs the user's own git, so their config, hooks and credentials apply; it never
// prompts (a missing credential fails instead of hanging).
//
// Paths go to git through stdin as literal pathspecs, and refs are checked and passed in full (refs/heads/…), so a
// name that starts with "-" or holds "*" can't be read as an option or a pattern.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const FIELD = '\x1f', RECORD = '\x1e';
const NETWORK_MS = 5 * 60000, HOOKS_MS = 10 * 60000; // hooks may run a test suite

function run(cwd, args, { input = '', timeout = 60000, okCodes = [0], literal = true, env: more = {}, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: literal ? '1' : '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_PAGER: 'cat', ...more };
    const child = execFile('git', ['-c', 'core.quotePath=false', '-c', 'color.ui=false', ...args], { cwd, env, timeout, maxBuffer, windowsHide: true }, (err, stdout, stderr) => {
      if (!err || okCodes.includes(err.code)) return resolve(stdout);
      if (err.code === 'ENOENT') return reject(new Error(fs.existsSync(cwd) ? 'git is not installed or not on PATH' : `${cwd} doesn't exist`));
      if (err.killed) return reject(new Error(`git ${args[0]} took too long and was stopped`));
      // Some refusals (hooks, merges, "nothing to commit") are printed to stdout. Hints are left out.
      const said = `${stderr}\n${stderr.trim() ? '' : stdout}`.split('\n').filter((l) => l.trim() && !/^hint:/.test(l)).join('\n').trim();
      reject(new Error(said.slice(-1500) || err.message));
    });
    child.stdin.on('error', () => { /* git ended without reading it */ });
    child.stdin.end(input);
  });
}

// What git says about where a repository is stays true as long as the folder's nearest .git is the same one, so it's
// asked once: starting git takes long enough on Windows to be felt at every click. ask: () => git's answer
const places = new Map();
function placeOf(folder) {
  try {
    for (let dir = fs.realpathSync(folder); ; dir = path.dirname(dir)) {
      const at = fs.statSync(path.join(dir, '.git'), { throwIfNoEntry: false });
      if (at) return `${dir}\0${at.ino}\0${at.isFile() ? at.mtimeMs : ''}`; // a file in a worktree: it can be pointed elsewhere
      if (path.dirname(dir) === dir) return '';
    }
  } catch { return ''; }
}
async function askedOnce(what, folder, ask) {
  const key = `${what}\0${folder}`, place = placeOf(folder), known = places.get(key);
  if (place && known?.place === place) return known.answer;
  const answer = await ask();
  if (place) places.set(key, { place, answer });
  return answer;
}
const topOf = (folder) => askedOnce('top', folder, async () => (await run(folder, ['rev-parse', '--show-toplevel'])).trim());
const PATHS_FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const nul = (paths) => { if (!paths?.length) throw new Error('No files chosen'); return paths.join('\0') + '\0'; };

// ---- checks on what the page passes in
function hashArg(hash) { if (!/^[0-9a-f]{4,64}$/i.test(hash || '')) throw new Error('Bad commit id'); return hash; }
function nameArg(name, what = 'branch') {
  // git's own rules (git check-ref-format), as far as they matter here; git refuses the rest itself.
  // eslint-disable-next-line no-control-regex
  if (!name || /^[-/.]|[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|\/$|\.$|\.lock$/.test(name)) throw new Error(`"${name || ''}" is not a valid ${what} name`);
  return name;
}
// A branch, remote branch, tag or commit: { kind: 'local' | 'remote' | 'tag' | 'commit', name }
function refArg({ kind, name } = {}) {
  if (kind === 'commit') return hashArg(name);
  const prefix = { local: 'refs/heads/', remote: 'refs/remotes/', tag: 'refs/tags/' }[kind];
  if (!prefix) throw new Error('Bad reference');
  return prefix + nameArg(name, kind === 'tag' ? 'tag' : 'branch');
}

// ---- reading the repository

// `git status --porcelain=v1 -z` → [{ path, from?, x, y, staged, unstaged, untracked, conflict }]
function parseStatus(out) {
  const parts = out.split('\0'), files = [];
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i]; if (!s) continue;
    const x = s[0], y = s[1], f = { path: s.slice(3), x, y };
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') f.from = parts[++i];
    f.untracked = x === '?';
    f.conflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
    f.staged = !f.untracked && !f.conflict && x !== ' ';
    f.unstaged = f.untracked || (!f.conflict && y !== ' ');
    files.push(f);
  }
  return files;
}

const REF_FORMAT = ['%(HEAD)', '%(refname)', '%(objectname)', '%(*objectname)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(committerdate:iso-strict)'].join('%1f');
function parseRefs(out) {
  const refs = { local: [], remote: [], tags: [] };
  for (const l of out.split('\n').filter(Boolean)) {
    const [head, full, object, peeled, upstream, track, date] = l.split(FIELD);
    const m = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(full); if (!m) continue;
    const ref = { name: m[2], hash: peeled || object, date };
    if (m[1] === 'tags') refs.tags.push(ref);
    else if (m[1] === 'remotes') { if (!ref.name.endsWith('/HEAD')) refs.remote.push(ref); }
    else refs.local.push({ ...ref, current: head === '*', upstream, ahead: Number(/ahead (\d+)/.exec(track)?.[1] || 0), behind: Number(/behind (\d+)/.exec(track)?.[1] || 0), gone: /gone/.test(track) });
  }
  return refs;
}

// What git is in the middle of: 'rebase' | 'merge' | 'cherry-pick' | 'revert' | ''
function operationIn(gitDir) {
  const has = (f) => fs.existsSync(path.join(gitDir, f));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  return has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : '';
}

async function overview(folder) {
  const top = await topOf(folder);
  const [gitDir, branch, head, refs, status, stashes, remotes] = await Promise.all([
    run(top, ['rev-parse', '--absolute-git-dir']),
    run(top, ['symbolic-ref', '--short', '-q', 'HEAD'], { okCodes: [0, 1] }),
    run(top, ['rev-parse', '-q', '--verify', 'HEAD'], { okCodes: [0, 1] }),
    run(top, ['for-each-ref', `--format=${REF_FORMAT}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes', 'refs/tags']),
    run(top, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all']),
    run(top, ['stash', 'list', `--format=%H${FIELD}%gs${FIELD}%cI`]),
    run(top, ['remote']),
  ]);
  return {
    repo: top, branch: branch.trim(), detached: !branch.trim(), head: head.trim(), operation: operationIn(gitDir.trim()),
    ...parseRefs(refs), files: parseStatus(status), remotes: remotes.split('\n').filter(Boolean),
    stashes: stashes.split('\n').filter(Boolean).map((l, index) => { const [hash, message, date] = l.split(FIELD); return { index, hash, message, date }; }),
  };
}

const LOG_FORMAT = `--format=${RECORD}${['%H', '%P', '%an', '%ae', '%aI', '%D', '%s'].join(FIELD)}`;
// "HEAD -> refs/heads/main, tag: refs/tags/v1" → [{ kind, name, head? }]
function parseDecoration(text) {
  return text.split(', ').filter(Boolean).map((d) => {
    const head = d.startsWith('HEAD -> '), full = d.replace(/^HEAD -> |^tag: /, '');
    if (full === 'HEAD') return { kind: 'head', name: 'HEAD', head: true };
    const m = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(full);
    if (!m || (m[1] === 'remotes' && m[2].endsWith('/HEAD'))) return null;
    return { kind: { heads: 'local', remotes: 'remote', tags: 'tag' }[m[1]], name: m[2], ...(head && { head }) };
  }).filter(Boolean);
}
const parseLog = (out) => out.split(RECORD).filter((s) => s.trim()).map((rec) => {
  const [hash, parents, author, email, date, refs, subject] = rec.trimEnd().split(FIELD);
  return { hash, parents: parents.split(' ').filter(Boolean), author, email, date, refs: parseDecoration(refs), subject };
});

// Commits for the graph, newest first. scope 'all' = every branch and tag, 'current' = what HEAD holds.
// query: words in the message, an author, or a commit id; file: only commits that changed it (following renames).
// A search or a file's history isn't a connected graph: → { commits, more, connected }
async function log({ folder, scope = 'all', limit = 300, query = '', file = '' }) {
  const top = await topOf(folder);
  if (!(await run(top, ['rev-parse', '-q', '--verify', 'HEAD'], { okCodes: [0, 1] })).trim()) return { commits: [], more: false, connected: true };
  const n = Math.min(Math.max(1, Number(limit) || 300), 20000);
  const from = scope === 'current' ? ['HEAD'] : ['HEAD', '--branches', '--remotes', '--tags'];
  const list = async (extra, tail = ['--']) => parseLog(await run(top, ['log', '--no-show-signature', '--decorate=full', '--date-order', `-n${n + 1}`, LOG_FORMAT, ...extra, ...tail]));
  let commits;
  const q = query.trim();
  if (file) commits = await list(['--follow', 'HEAD'], ['--', file]);
  else if (q) {
    const found = await Promise.all([list(['-i', '--fixed-strings', `--grep=${q}`, ...from]), list(['-i', '--fixed-strings', `--author=${q}`, ...from]),
      /^[0-9a-f]{4,64}$/i.test(q) ? list(['--no-walk', q]).catch(() => []) : []]);
    commits = [...new Map(found.flat().map((c) => [c.hash, c])).values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  } else commits = await list(from);
  return { commits: commits.slice(0, n), more: commits.length > n, connected: !file && !q };
}

// Your own commits on local branches, written from one time to another, by the email address this repository commits with.
// → { repo, commits: [{ hash, date, subject, branch, merge }] }, branch only for one that no other local branch has: else it can't be told whose it is
async function mine({ folder, since, until }) {
  const top = await topOf(folder), email = (await run(top, ['config', 'user.email'], { okCodes: [0, 1] })).trim().toLowerCase();
  if (!email) throw new Error('Git has no user.email here, so it can\'t tell which commits are yours');
  // A commit is never committed before it was written, so --since leaves out none of them.
  const from = Math.floor(since / 1000), after = `--since=${new Date(from * 1000).toISOString().replace('.000', '')}`;
  const born = (await run(top, ['rev-parse', '-q', '--verify', 'HEAD'], { okCodes: [0, 1] })).trim();
  const out = await run(top, ['log', '--no-show-signature', after, `--format=${RECORD}${['%H', '%P', '%ae', '%aI', '%s'].join(FIELD)}`, '--branches', ...(born ? ['HEAD'] : []), '--']);
  const commits = out.split(RECORD).filter((s) => s.trim()).flatMap((rec) => {
    const [hash, parents, by, date, subject] = rec.trimEnd().split(FIELD), at = Date.parse(date);
    return by.toLowerCase() !== email || at < since || at >= until ? [] : [{ hash, date, subject, branch: '', merge: parents.includes(' ') }];
  });
  if (!commits.length) return { repo: top, commits };
  const refs = await run(top, ['for-each-ref', '--sort=-committerdate', '--count=50', `--format=%(committerdate:unix)${FIELD}%(refname)`, 'refs/heads']), on = new Map();
  await Promise.all(refs.split('\n').map((l) => l.split(FIELD)).filter(([t, ref]) => ref && +t >= from).map(async ([, ref]) => {
    for (const hash of (await run(top, ['rev-list', after, ref, '--'])).split('\n')) on.set(hash, on.has(hash) ? '' : ref.slice('refs/heads/'.length));
  }));
  return { repo: top, commits: commits.map((c) => ({ ...c, branch: on.get(c.hash) || '' })) };
}

// `--name-status -z` / `--numstat -z` output → [{ status, path, from?, added, removed }] (added null = binary)
function parseChanges(names, stats) {
  const count = new Map(), s = stats.split('\0');
  for (let i = 0; i < s.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(s[i]); if (!m) continue;
    const file = m[3] || s[i += 2]; // a rename: "1\t2\t", then the old and the new name
    count.set(file, { added: m[1] === '-' ? null : +m[1], removed: m[2] === '-' ? null : +m[2] });
  }
  const files = [], p = names.split('\0');
  for (let i = 0; i + 1 < p.length;) {
    const status = p[i++][0], f = { status };
    if (status === 'R' || status === 'C') f.from = p[i++];
    f.path = p[i++];
    files.push({ ...f, ...(count.get(f.path) || { added: 0, removed: 0 }) });
  }
  return files;
}

const EMPTY_TREE = async (top) => (await run(top, ['hash-object', '-t', 'tree', '--stdin'])).trim(); // differs in SHA-256 repositories
// What a commit is compared with: its first parent, or nothing for a root commit.
// A commit's parent never changes, so the last ones are kept: every file of a commit is compared with the same one.
const parentOf = new Map(), MAX_PARENTS = 500;
async function baseOf(top, hash) {
  const key = `${top}\0${hash}`;
  if (parentOf.has(key)) return parentOf.get(key);
  const parent = (await run(top, ['rev-parse', '-q', '--verify', `${hash}^1`], { okCodes: [0, 1] })).trim();
  if (!parent) return EMPTY_TREE(top); // not kept: a shallow clone's oldest commit gets its parent when more is fetched
  if (parentOf.size >= MAX_PARENTS) parentOf.delete(parentOf.keys().next().value);
  parentOf.set(key, parent);
  return parent;
}

// stash: git keeps a stash's new files in a third parent, so they are listed from there (each with that commit's id).
async function commitDetail({ folder, hash, stash = false }) {
  const top = await topOf(folder); hashArg(hash);
  const base = await baseOf(top, hash);
  const [info, names, stats] = await Promise.all([
    run(top, ['show', '-s', '--no-show-signature', `--format=${['%H', '%P', '%an', '%ae', '%aI', '%cn', '%cI', '%B'].join(FIELD)}`, hash]),
    run(top, ['diff', '--no-ext-diff', '-M', '-z', '--name-status', base, hash]),
    run(top, ['diff', '--no-ext-diff', '-M', '-z', '--numstat', base, hash]),
  ]);
  const [full, parents, author, email, date, committer, committed, message] = info.split(FIELD);
  const files = parseChanges(names, stats), untracked = stash && parents.split(' ')[2];
  if (untracked) for (const p of (await run(top, ['ls-tree', '-r', '-z', '--name-only', untracked])).split('\0').filter(Boolean)) files.push({ status: 'A', path: p, added: null, removed: null, hash: untracked });
  return { commit: { hash: full, parents: parents.split(' ').filter(Boolean), author, email, date, committer, committed, message: message.trim(), files } };
}

const MAX_DIFF = 2 * 1024 * 1024;
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '-M', '--src-prefix=a/', '--dst-prefix=b/'];
// One file's patch. area: 'commit' (with hash) | 'staged' | 'unstaged' | 'untracked'
async function fileDiff({ folder, file, from = '', area, hash }) {
  const top = await topOf(folder);
  let out;
  if (area === 'commit') out = await run(top, [...DIFF, await baseOf(top, hashArg(hash)), hash, '--', file, ...(from ? [from] : [])]);
  else if (area === 'staged') out = await run(top, [...DIFF, '--cached', '--', file, ...(from ? [from] : [])]);
  else if (area === 'untracked') out = await run(top, [...DIFF, '--no-index', '--', '/dev/null', file], { okCodes: [0, 1] });
  else out = await run(top, [...DIFF, '--', file]);
  return { text: out.slice(0, MAX_DIFF), truncated: out.length > MAX_DIFF };
}

// ---- changing the repository. Each returns the new overview.

// Runs a command that can stop on conflicts: those aren't a failure, the page shows them to resolve.
async function orConflicts(top, work) {
  try { await work(); } catch (err) {
    const now = await overview(top);
    if (now.files.some((f) => f.conflict)) return { ...now, conflicts: true };
    throw err;
  }
  return overview(top);
}

async function stage({ folder, paths }) {
  const top = await topOf(folder);
  await run(top, ['add', '-A', ...PATHS_FROM_STDIN], { input: nul(paths) });
  return overview(top);
}
async function unstage({ folder, paths }) {
  const top = await topOf(folder);
  await run(top, ['reset', '-q', ...PATHS_FROM_STDIN], { input: nul(paths) });
  return overview(top);
}

// Puts files back as they are in the index. Untracked files go to the trash. The edits thrown away are first kept as
// a commit nothing points to (git drops it after about two weeks), whose id undoDiscard takes.
async function discard({ folder, paths }, trash) {
  const top = await topOf(folder);
  const now = new Map(parseStatus(await run(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).map((f) => [f.path, f]));
  const chosen = paths.map((p) => now.get(p)).filter((f) => f?.unstaged);
  const tracked = chosen.filter((f) => !f.untracked).map((f) => f.path), untracked = chosen.filter((f) => f.untracked).map((f) => f.path);
  let backup = '';
  if (tracked.length) {
    backup = (await run(top, ['stash', 'create'])).trim();
    if (!backup) throw new Error("Couldn't keep a copy of the edits first, so nothing was discarded");
    await run(top, ['restore', '--worktree', ...PATHS_FROM_STDIN], { input: nul(tracked) });
  }
  for (const p of untracked) await trash(path.join(top, p));
  return { ...(await overview(top)), backup, restored: tracked, trashed: untracked };
}
async function undoDiscard({ folder, backup, paths }) {
  const top = await topOf(folder);
  await run(top, ['restore', '--worktree', `--source=${hashArg(backup)}`, ...PATHS_FROM_STDIN], { input: nul(paths) });
  return overview(top);
}

// Part of a file, as a patch the page built (renderer/app/gitpatch.js). action: 'stage' | 'unstage' | 'discard' | 'undiscard'
async function applyPatch({ folder, patch, action }) {
  const top = await topOf(folder);
  const flags = { stage: ['--cached'], unstage: ['--cached', '-R'], discard: ['-R'], undiscard: [] }[action];
  if (!flags) throw new Error('Unknown action');
  // Reading the diff as UTF-8 replaced bytes that aren't: applying it would write the replacements.
  if (patch.includes('\ufffd')) throw new Error("This file isn't UTF-8 text, so it can only be staged or discarded whole");
  await run(top, ['apply', '--whitespace=nowarn', '--recount', ...flags, '-'], { input: patch });
  return overview(top);
}

async function commit({ folder, message, amend = false }) {
  const top = await topOf(folder);
  if (!message?.trim()) throw new Error('Write a commit message first');
  await run(top, ['commit', '-F', '-', ...(amend ? ['--amend'] : [])], { input: message, timeout: HOOKS_MS });
  return overview(top);
}

async function fetch({ folder }) {
  const top = await topOf(folder);
  await run(top, ['fetch', '--all', '--prune'], { timeout: NETWORK_MS });
  return overview(top);
}
// mode: '' (as the user's git config says) | 'ff' | 'merge' | 'rebase'
async function pull({ folder, mode = '' }) {
  const top = await topOf(folder);
  const flags = { '': [], ff: ['--ff-only'], merge: ['--no-rebase'], rebase: ['--rebase'] }[mode];
  if (!flags) throw new Error('Unknown way to pull');
  return orConflicts(top, () => run(top, ['pull', '--no-edit', ...flags], { timeout: NETWORK_MS }));
}
// Pushes a branch to the same name on its remote, never to a differently named upstream (a branch made from
// origin/main can track it). force: overwrite the remote branch, only if it holds nothing we haven't seen.
async function push({ folder, branch, force = false }) {
  const top = await topOf(folder); nameArg(branch);
  const o = await overview(top), b = o.local.find((x) => x.name === branch);
  if (!b) throw new Error(`There is no local branch ${branch}`);
  const remote = o.remotes.find((r) => b.upstream === `${r}/${branch}`) || (o.remotes.includes('origin') ? 'origin' : o.remotes[0]);
  if (!remote) throw new Error('This repository has no remote to push to');
  await run(top, ['push', ...(b.upstream === `${remote}/${branch}` && !b.gone ? [] : ['-u']), ...(force ? ['--force-with-lease', '--force-if-includes'] : []), remote, `refs/heads/${branch}:refs/heads/${branch}`], { timeout: Math.max(NETWORK_MS, HOOKS_MS) });
  return { ...(await overview(top)), pushedTo: `${remote}/${branch}` };
}

async function createBranch({ folder, name, from, checkout = true }) {
  const top = await topOf(folder); nameArg(name);
  const start = from ? [refArg(from)] : [];
  if (checkout) await run(top, ['switch', '--no-track', '-c', name, ...start]);
  else await run(top, ['branch', '--no-track', name, ...start]);
  return overview(top);
}
// Switches to a local branch, a remote one (making a local branch that tracks it), or a commit or tag (detached).
async function switchTo({ folder, ref }) {
  const top = await topOf(folder), full = refArg(ref);
  if (ref.kind === 'local') await run(top, ['switch', ref.name]);
  else if (ref.kind === 'remote') {
    const o = await overview(top), remote = o.remotes.find((r) => ref.name.startsWith(r + '/'));
    const local = ref.name.slice((remote || ref.name.split('/')[0]).length + 1);
    if (o.local.some((b) => b.name === local)) await run(top, ['switch', local]);
    else await run(top, ['switch', '-c', nameArg(local), '--track', ref.name]);
  } else await run(top, ['switch', '--detach', full]);
  return overview(top);
}
async function renameBranch({ folder, name, to }) {
  const top = await topOf(folder);
  await run(top, ['branch', '-m', nameArg(name), nameArg(to)]);
  return overview(top);
}
// Without force git refuses to delete a branch whose commits are nowhere else.
async function deleteRef({ folder, ref, force = false }) {
  const top = await topOf(folder); refArg(ref);
  if (ref.kind === 'local') await run(top, ['branch', force ? '-D' : '-d', ref.name]);
  else if (ref.kind === 'tag') await run(top, ['tag', '-d', ref.name]);
  else if (ref.kind === 'remote') {
    const remote = (await run(top, ['remote'])).split('\n').filter(Boolean).find((r) => ref.name.startsWith(r + '/'));
    if (!remote) throw new Error(`${ref.name} isn't on a remote of this repository`);
    await run(top, ['push', remote, '--delete', `refs/heads/${ref.name.slice(remote.length + 1)}`], { timeout: NETWORK_MS });
  } else throw new Error('Bad reference');
  return overview(top);
}

async function merge({ folder, ref }) {
  const top = await topOf(folder), from = refArg(ref);
  // The default message names what was merged: git writes "Merge branch 'x'" for the short name only.
  return orConflicts(top, () => run(top, ['merge', '--no-edit', ref.kind === 'commit' ? from : ref.name], { timeout: HOOKS_MS }));
}
async function rebase({ folder, ref }) {
  const top = await topOf(folder), onto = refArg(ref);
  return orConflicts(top, () => run(top, ['rebase', onto], { timeout: HOOKS_MS }));
}
// kind: 'cherry-pick' | 'revert'. A merge commit is taken as its change from the first parent.
async function pick({ folder, hash, kind }) {
  const top = await topOf(folder); hashArg(hash);
  if (!['cherry-pick', 'revert'].includes(kind)) throw new Error('Unknown action');
  const merged = (await run(top, ['rev-parse', '-q', '--verify', `${hash}^2`], { okCodes: [0, 1] })).trim();
  return orConflicts(top, () => run(top, [kind, '--no-edit', ...(merged ? ['-m', '1'] : []), hash], { timeout: HOOKS_MS }));
}
async function reset({ folder, hash, mode }) {
  const top = await topOf(folder); hashArg(hash);
  if (!['soft', 'mixed', 'hard'].includes(mode)) throw new Error('Unknown kind of reset');
  await run(top, ['reset', '-q', `--${mode}`, hash]);
  return overview(top);
}

// step: 'continue' | 'abort' | 'skip' of the merge, rebase, cherry-pick or revert under way.
async function operation({ folder, step }) {
  const top = await topOf(folder), op = (await overview(top)).operation;
  if (!op) throw new Error('Nothing is under way');
  if (!['continue', 'abort', 'skip'].includes(step) || (step === 'skip' && op === 'merge')) throw new Error('Unknown step');
  return orConflicts(top, () => run(top, [op, `--${step}`], { timeout: HOOKS_MS }));
}
// Settles a conflicted file by taking one side whole: 'ours' (what's checked out) | 'theirs' (what's coming in).
async function takeSide({ folder, file, side }) {
  const top = await topOf(folder);
  if (!['ours', 'theirs'].includes(side)) throw new Error('Unknown side');
  const f = (await overview(top)).files.find((x) => x.path === file && x.conflict);
  if (!f) throw new Error(`${file} has no conflict`);
  const gone = f.x + f.y === 'DD' || (side === 'ours' ? ['DU', 'UA'] : ['UD', 'AU']).includes(f.x + f.y); // that side has no such file
  if (gone) await run(top, ['rm', '-q', '-f', '--', file]);
  else { await run(top, ['checkout', `--${side}`, '--', file]); await run(top, ['add', '--', file]); }
  return overview(top);
}

async function stashSave({ folder, message = '', untracked = true }) {
  const top = await topOf(folder);
  // git stash cleans up with a pattern of its own (:/), which literal pathspecs would turn into a file name.
  await run(top, ['stash', 'push', ...(untracked ? ['--include-untracked'] : []), ...(message.trim() ? ['-m', message.trim()] : [])], { literal: false });
  return overview(top);
}
// step: 'apply' | 'pop' | 'drop'. hash: the stash as the page saw it, since positions shift.
async function stashUse({ folder, hash, step }) {
  const top = await topOf(folder); hashArg(hash);
  if (!['apply', 'pop', 'drop'].includes(step)) throw new Error('Unknown action');
  const s = (await overview(top)).stashes.find((x) => x.hash === hash);
  if (!s) throw new Error('That stash is gone');
  return orConflicts(top, () => run(top, ['stash', step, '-q', `stash@{${s.index}}`], { literal: false }));
}
// Puts a dropped stash back on the list.
async function stashRestore({ folder, hash, message }) {
  const top = await topOf(folder);
  await run(top, ['stash', 'store', '-m', message || 'Restored stash', hashArg(hash)]);
  return overview(top);
}

async function createTag({ folder, name, hash, message = '' }) {
  const top = await topOf(folder); nameArg(name, 'tag'); hashArg(hash);
  await run(top, ['tag', ...(message.trim() ? ['-a', '-m', message.trim()] : []), name, hash]);
  return overview(top);
}
async function pushTag({ folder, name }) {
  const top = await topOf(folder), full = refArg({ kind: 'tag', name }), o = await overview(top);
  const remote = o.remotes.includes('origin') ? 'origin' : o.remotes[0];
  if (!remote) throw new Error('This repository has no remote to push to');
  await run(top, ['push', remote, `${full}:${full}`], { timeout: NETWORK_MS });
  return { ...o, pushedTo: remote };
}
async function init({ folder }) { await run(folder, ['init']); return overview(folder); }

const OPS = { log, mine, commitDetail, fileDiff, stage, unstage, discard, undoDiscard, applyPatch, commit, fetch, pull, push, createBranch, switchTo, renameBranch, deleteRef, merge, rebase, pick, reset, operation, takeSide, stashSave, stashUse, stashRestore, createTag, pushTag, init, overview: ({ folder }) => overview(folder) };

// One channel: ('git-repo', { op, folder, … }) → { ok, … } | { ok: false, error }
function register(ipcMain) {
  const { copies, worktreeAdd, worktreeRemove, worktreeLock, worktreePrune, cloneAgain } = require('./gitcopies'); // these two use this file
  const { reading: _reading, ...compare } = require('./gitcompare');
  const all = { ...OPS, copies, worktreeAdd, worktreeRemove, worktreeLock, worktreePrune, cloneAgain, ...compare, suspects: require('./suspects').suspects,
    coverage: require('./coverage').coverage, coverageCommand: ({ folder }) => require('./coverage').commandFor({ folder, dir: require('electron').app.getPath('userData') }) };
  const trash = (file) => require('electron').shell.trashItem(file);
  ipcMain.handle('git-repo', async (_e, { op, ...opts } = {}) => {
    try {
      if (!Object.hasOwn(all, op)) throw new Error(`Unknown git operation ${op}`);
      if (!opts.folder) throw new Error('Choose a code folder first');
      return { ok: true, ...(await all[op](opts, trash)) };
    } catch (err) { return { ok: false, error: err.message, missing: !!err.missing }; }
  });
}

module.exports = { ...OPS, run, topOf, askedOnce, refArg, parseRefs, parseLog, REF_FORMAT, LOG_FORMAT, DIFF, MAX_DIFF, parseStatus, parseDecoration, parseChanges, nameArg, register };
