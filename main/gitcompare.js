'use strict';
// Comparing two branches (renderer/app/actions/branches.js), also ones of another clone: git is given both clones'
// objects to read, so nothing is fetched or changed in either.
const path = require('path');
const { run, topOf, askedOnce, refArg, parseChanges, parseRefs, parseLog, REF_FORMAT, LOG_FORMAT, DIFF, MAX_DIFF } = require('./gitrepo');

const MAX_COMMITS = 200;

const objectsOf = (folder) => askedOnce('objects', folder, async () => { const dir = (await run(folder, ['rev-parse', '--git-common-dir'])).trim(); return path.join(path.resolve(folder, dir), 'objects'); });
// The environment for reading what both sides have.
async function reading(top, sides) {
  const others = [...new Set(await Promise.all([...new Set(sides.map((s) => s.folder))].map(objectsOf)))].filter(Boolean);
  const mine = await objectsOf(top), extra = others.filter((o) => o !== mine);
  // git splits the list at the path separator; a quoted entry is taken whole.
  return extra.length ? { env: { GIT_ALTERNATE_OBJECT_DIRECTORIES: extra.map((o) => JSON.stringify(o)).join(path.delimiter) } } : {};
}
async function commitOf({ folder, ref }) {
  const hash = (await run(folder, ['rev-parse', '-q', '--verify', `${refArg(ref)}^{commit}`], { okCodes: [0, 1] })).trim();
  if (!hash) throw new Error(`${ref.name} is gone`);
  return hash;
}

// The branches and tags of several clones → { refs: [{ folder, local, remote, tags }] }
async function branchesIn({ folders }) {
  return { refs: await Promise.all(folders.map(async (folder) => ({ folder, ...parseRefs(await run(folder, ['for-each-ref', `--format=${REF_FORMAT}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes', 'refs/tags']).catch(() => '')) }))) };
}

// a, b: { folder, ref }. since: only what b changed since the two split, as in a pull request; else everything that differs.
// → { from, to (commit ids the files were compared between), split (their last common commit, '' if none), files, commits (in b, not in a), more, behind (commits in a, not in b) }
async function compareBranches({ folder, a, b, since = true, spaces = true }) {
  const top = await topOf(folder), opts = await reading(top, [a, b]);
  const [ha, hb] = await Promise.all([commitOf(a), commitOf(b)]);
  const split = (await run(top, ['merge-base', ha, hb], { ...opts, okCodes: [0, 1] })).trim().split('\n')[0];
  const from = since && split ? split : ha, how = ['--no-ext-diff', '-M', '-z', ...(spaces ? [] : ['-w'])];
  const [names, stats, commits, behind] = await Promise.all([
    run(top, ['diff', ...how, '--name-status', from, hb], opts), run(top, ['diff', ...how, '--numstat', from, hb], opts),
    run(top, ['log', '--no-show-signature', `-n${MAX_COMMITS + 1}`, LOG_FORMAT, `${ha}..${hb}`, '--'], opts), run(top, ['rev-list', '--count', `${hb}..${ha}`, '--'], opts),
  ]);
  let files = parseChanges(names, stats);
  if (!spaces) { // --name-status still lists files that differ only in spaces; --numstat leaves them out
    const real = new Set(stats.split('\0').map((s) => s.split('\t')[2] ?? s));
    files = files.filter((f) => f.status !== 'M' || real.has(f.path));
  }
  const list = parseLog(commits);
  return { from, to: hb, split, files, commits: list.slice(0, MAX_COMMITS), more: list.length > MAX_COMMITS, behind: Number(behind.trim()) };
}

// One file's patch between the commits compareBranches answered with.
async function compareFile({ folder, a, b, from, to, file, was = '', spaces = true }) {
  const top = await topOf(folder);
  const [x, y] = [from, to].map((name) => refArg({ kind: 'commit', name }));
  const out = await run(top, [...DIFF, ...(spaces ? [] : ['-w']), x, y, '--', file, ...(was ? [was] : [])], await reading(top, [a, b]));
  return { text: out.slice(0, MAX_DIFF), truncated: out.length > MAX_DIFF };
}

// The patches of many files at once, for writing them out. files: [{ path, from }]. A file's patch stops at `each`
// characters, and once `all` characters are reached the files after it are left out. around: unchanged lines beside each change.
// → { patches: [{ text, truncated } | { left: true }] }, in the order of files
async function comparePatches({ folder, a, b, from, to, files, spaces = true, each = 200 * 1024, all = 4 * 1024 * 1024, around = 3 }) {
  const top = await topOf(folder), opts = await reading(top, [a, b]);
  const [x, y] = [from, to].map((name) => refArg({ kind: 'commit', name })), patches = [];
  let size = 0;
  for (let i = 0; i < files.length; i += 8) {
    if (size >= all) { patches.push(...files.slice(i).map(() => ({ left: true }))); break; }
    const texts = await Promise.all(files.slice(i, i + 8).map((f) => run(top, [...DIFF, `-U${Math.max(0, Math.trunc(around)) || 0}`, ...(spaces ? [] : ['-w']), x, y, '--', f.path, ...(f.from ? [f.from] : [])], opts)));
    for (const text of texts) {
      if (size >= all) { patches.push({ left: true }); continue; }
      const cut = text.length > each ? text.lastIndexOf('\n', each) + 1 || each : text.length;
      patches.push({ text: text.slice(0, cut), truncated: cut < text.length }); size += cut;
    }
  }
  return { patches };
}

module.exports = { reading, branchesIn, compareBranches, compareFile, comparePatches };
