'use strict';
// Story changes (renderer/app/actions/stories.js): what each branch changes, counted from where it left the main branch, with what
// isn't committed yet when it's checked out, and which of those files have been read. The repository is only read.
//
// Read marks are the app's own: userData/story-reads, a folder per repository: reads.json { repo, branches: { name: { at, files:
// { path: { id, sig, at, text } } } } }, and the text of each file as it was read in <text>.gz. id is git's hash of the content, sig a hash of
// the lines the branch changes in it: a file counts as read while either is the same, so bringing in main doesn't clear it.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { run, topOf, askedOnce, refArg, parseRefs, parseChanges, parseLog, REF_FORMAT, LOG_FORMAT, DIFF, MAX_DIFF } = require('./gitrepo');
const { parseWorktrees } = require('./gitcopies');
const { createClaudeEdits, isIn } = require('./claudeedits');
const { SECRET } = require('./localhistory');
const { replaceFile } = require('./fsutil');

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip), DAY = 864e5;
const MAINS = ['main', 'master', 'develop', 'trunk'], MAX_BRANCHES = 100, MAX_NEW = 2000, MAX_TEXT = 2 * 1024 * 1024, MAX_LINES = 100_000, KEEP_DAYS = 180, AT_ONCE = 4;
const GONE = 'deleted';
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex').slice(0, 32);
const unix = (s) => s.replace(/\r\n/g, '\n'); // a file has Windows line ends on disk and none in a commit
const storyFiles = () => import('../renderer/shared/storyfiles.js');

async function each(list, work, n = AT_ONCE) {
  const out = new Array(list.length); let at = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (at < list.length) { const i = at++; out[i] = await work(list[i]); } }));
  return out;
}

// ---- the repository
const oneLine = async (top, args, opts) => (await run(top, args, opts)).trim().split('\n')[0];
const commonDir = (folder) => askedOnce('common', folder, async () => fs.realpathSync(path.resolve(folder, (await run(folder, ['rev-parse', '--git-common-dir'])).trim())));

// → { top, repo: what tells it from other repositories, mains: [ref], branches: [{ kind, name, ref, hash, date, current, main, top: the folder it's checked out in, '' }] }
async function look(folder) {
  const top = await topOf(folder);
  const [repo, refs, trees, head] = await Promise.all([commonDir(top), run(top, ['for-each-ref', `--format=${REF_FORMAT}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes']).then(parseRefs),
    run(top, ['worktree', 'list', '--porcelain']).then(parseWorktrees), run(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], { okCodes: [0, 1, 128] })]);
  const standard = /^refs\/remotes\/[^/]+\/(.+)$/.exec(head.trim())?.[1], names = new Set([...MAINS, standard]);
  const out = new Map(trees.filter((t) => t.branch && !t.missing && !t.bare).map((t) => [t.branch, t.path]));
  const local = refs.local.map((b) => ({ kind: 'local', name: b.name, ref: `refs/heads/${b.name}`, hash: b.hash, date: b.date, current: b.current, main: names.has(b.name), top: out.get(b.name) || '', upstream: b.gone ? '' : b.upstream }));
  const remote = refs.remote.map((b) => ({ kind: 'remote', name: b.name, ref: `refs/remotes/${b.name}`, hash: b.hash, date: b.date, current: false, main: names.has(b.name.slice(b.name.indexOf('/') + 1)), top: '', upstream: '' }));
  if (![...local, ...remote].some((b) => b.main)) { const only = local.find((b) => b.current) || local[0]; if (only) only.main = true; } // whatever it's called
  return { top, repo, local, remote, mains: [...local, ...remote].filter((b) => b.main), branches: [...local, ...remote] };
}

const kept = new Map(), MAX_KEPT = 500; // answers about commits, which never change
async function once(key, ask) {
  if (kept.has(key)) return kept.get(key);
  const answer = ask(); kept.set(key, answer); answer.catch(() => kept.delete(key));
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
  return answer;
}

// Where a branch's own changes start → { base, merged }. The nearest of the main branches counts, so an old local main or one made from develop is no trouble.
async function startOf(at, b) {
  if (b.main) {
    const up = b.upstream && at.remote.find((r) => r.name === b.upstream);
    return { base: (up && await oneLine(at.top, ['merge-base', b.hash, up.hash], { okCodes: [0, 1] })) || b.hash, merged: false };
  }
  const mains = [...new Set(at.mains.map((m) => m.hash))];
  return once(['start', at.repo, b.hash, ...mains].join('\n'), async () => {
    const base = mains.length && await oneLine(at.top, ['merge-base', b.hash, ...mains], { okCodes: [0, 1] });
    if (!base) return { base: await oneLine(at.top, ['hash-object', '-t', 'tree', '--stdin']), merged: false }; // no commit in common: all of it is the branch's
    if (base !== b.hash) return { base, merged: false };
    // All of it is in a main branch: what it brought is found at the merge.
    for (const m of mains) {
      const merge = await oneLine(at.top, ['rev-list', '--merges', '--first-parent', '--ancestry-path', '--reverse', `${b.hash}..${m}`, '--']); if (!merge) continue;
      const from = await oneLine(at.top, ['merge-base', `${merge}^1`, b.hash], { okCodes: [0, 1] }); if (from && from !== b.hash) return { base: from, merged: true };
    }
    return { base, merged: false };
  });
}

// ---- what a branch changes
// `git diff --raw -z` → { names: as --name-status -z has them, ids: path → { id ('' = not known to git yet), mode } }
function parseRaw(out) {
  const parts = out.split('\0'), names = [], ids = new Map();
  for (let i = 0; i < parts.length;) {
    const m = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*$/.exec(parts[i++]); if (!m) continue;
    const [, mode, id, status] = m, was = status === 'R' || status === 'C' ? [parts[i++]] : [], file = parts[i++];
    if (status === 'U') continue; // a conflict is listed once more as a change
    names.push(status, ...was, file); ids.set(file, { id: status === 'D' ? GONE : /^0+$/.test(id) ? '' : id, mode });
  }
  return { names: names.concat('').join('\0'), ids };
}
// git's own hash of files on disk, the same one they get when committed. '' for what isn't a file.
async function hashFiles(top, files) {
  const plain = files.filter((f) => { try { return !/[\r\n]/.test(f) && fs.lstatSync(path.join(top, f)).isFile(); } catch { return false; } }), ids = new Map();
  const ask = async (list) => { const out = (await run(top, ['hash-object', '--stdin-paths'], { input: `${list.join('\n')}\n` })).trim().split('\n'); list.forEach((f, i) => ids.set(f, out[i])); };
  if (plain.length) try { await ask(plain); } catch { await each(plain, (f) => ask([f]).catch(() => {})); } // one of them went away meanwhile
  return ids;
}
function idOnDisk(top, file) {
  try { const at = path.join(top, file), st = fs.lstatSync(at); return st.isSymbolicLink() ? `link ${sha(fs.readlinkSync(at))}` : `other ${st.size} ${st.mtimeMs}`; } catch { return GONE; }
}
async function textOnDisk(top, file, most = MAX_TEXT) {
  const at = path.join(top, file), st = await fs.promises.lstat(at).catch(() => null); if (!st?.isFile() || st.size > most) return null;
  const bytes = await fs.promises.readFile(at).catch(() => null); return !bytes || bytes.subarray(0, 8000).includes(0) ? null : bytes.toString('utf8');
}

async function filesBetween(top, base, to) {
  const how = ['--no-optional-locks', 'diff', '--no-ext-diff', '--no-textconv', '-M', '-z', '--no-abbrev'], sides = [base, ...(to ? [to] : []), '--'];
  const [raw, stats, words, news] = await Promise.all([run(top, [...how, '--raw', ...sides]), run(top, [...how, '--numstat', ...sides]), run(top, [...how, '-w', '--numstat', ...sides]),
    to ? '' : run(top, ['ls-files', '--others', '--exclude-standard', '-z'])]);
  const { names, ids } = parseRaw(raw), { foldOf } = await storyFiles(), real = new Map(parseChanges(names, words).map((f) => [f.path, f]));
  const files = parseChanges(names, stats).map((f) => { const r = real.get(f.path); return { ...f, id: ids.get(f.path).id, onlySpaces: f.status === 'M' && f.added + f.removed > 0 && !(r.added + r.removed) && r.added !== null }; });
  const known = new Map(files.map((f) => [f.path, f])), untracked = news.split('\0').filter((f) => f && !f.endsWith('/'));
  for (const f of untracked.slice(0, MAX_NEW)) {
    const text = await textOnDisk(top, f), old = known.get(f); // old: git was told it's deleted, and it's there again
    const x = { status: old ? 'M' : 'A', path: f, added: text === null ? null : text ? text.replace(/\n$/, '').split('\n').length : 0, removed: old?.removed || 0, id: '', untracked: true, onlySpaces: false };
    if (old) Object.assign(old, x); else files.push(x);
  }
  if (!to) { const hashed = await hashFiles(top, files.filter((f) => !f.id).map((f) => f.path)); for (const f of files) f.id ||= hashed.get(f.path) || idOnDisk(top, f.path); }
  for (const f of files) { f.fold = foldOf(f.path, f); delete f.onlySpaces; }
  return { files, more: Math.max(0, untracked.length - MAX_NEW) };
}
// → { base, merged, since: when the base was made, files, more, commits, dirty: files not committed yet, at: the last change }
async function changesOf(at, b) {
  const { base, merged } = await startOf(at, b), key = [at.repo, base, b.hash].join('\n');
  const fixed = await once(`log\n${key}`, async () => { const [commits, since] = await Promise.all([run(at.top, ['rev-list', '--count', `${base}..${b.hash}`, '--']).catch(() => '0'), oneLine(at.top, ['show', '-s', '--no-show-signature', '--format=%cI', base]).catch(() => '')]); return { commits: Number(commits.trim()), since: Date.parse(since) || 0 }; });
  let last = Date.parse(b.date) || 0, dirty = 0, got;
  if (b.top) {
    const [all, open] = await Promise.all([filesBetween(b.top, base, ''), run(b.top, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'])]);
    got = all; const names = open.split('\0').filter(Boolean).map((s) => s.slice(3)); dirty = names.length;
    for (const f of names.slice(0, MAX_NEW)) try { last = Math.max(last, fs.statSync(path.join(b.top, f)).mtimeMs); } catch { /* deleted */ }
  } else got = await once(`files\n${key}`, () => filesBetween(at.top, base, b.hash));
  return { base, merged, ...fixed, ...got, dirty, at: last };
}

// The changed lines of every file → Map path → [line]. Files whose names git quotes, and what is too long, are left out.
async function changedLines(at, b, c) {
  const read = async () => {
    const all = new Map(); if (c.files.reduce((n, f) => n + (f.added || 0) + (f.removed || 0), 0) > MAX_LINES) return all;
    const text = await run(b.top || at.top, ['--no-optional-locks', ...DIFF, '-U0', c.base, ...(b.top ? [] : [b.hash]), '--']).catch(() => '');
    for (const part of unix(text).split(/^diff --git /m).slice(1)) {
      const lines = part.split('\n'), first = lines.findIndex((l) => l.startsWith('@@ ')); if (first < 0) continue;
      const name = (sign, side) => lines.slice(0, first).find((l) => l.startsWith(`${sign} ${side}/`))?.slice(6).replace(/\t$/, ''), file = name('+++', 'b') || name('---', 'a'); if (!file) continue;
      all.set(file, lines.slice(first).filter((l) => l[0] === '+' || l[0] === '-'));
    }
    return all;
  };
  const all = new Map(await (b.top ? read() : once(`lines\n${at.repo}\n${c.base}\n${b.hash}`, read)));
  for (const f of c.files) if (f.untracked) { const t = await textOnDisk(b.top, f.path); if (t !== null) all.set(f.path, unix(t).replace(/\n$/, '').split('\n').map((l) => `+${l}`)); }
  return all;
}
const sigOf = (lines) => (lines?.length ? sha(lines.join('\n')) : '');

function createStories({ dir, edits = createClaudeEdits(), now = Date.now }) {
  // ---- the marks
  let last = Promise.resolve(); // one after another
  const inOrder = (work) => { const it = last.then(work); last = it.catch(() => {}); return it; };
  const home = (repo) => path.join(dir, sha(repo)), blob = (repo, id) => path.join(home(repo), `${id}.gz`);
  const load = (repo) => { try { const x = JSON.parse(fs.readFileSync(path.join(home(repo), 'reads.json'), 'utf8')); if (x && typeof x.branches === 'object' && x.branches) return x; } catch { /* none yet */ } return { repo, branches: {} }; };
  async function save(repo, x, hashes) {
    for (const [name, b] of Object.entries(x.branches)) if (!Object.keys(b.files).length || (!hashes.has(name) && now() - b.at > KEEP_DAYS * DAY)) delete x.branches[name];
    await fs.promises.mkdir(home(repo), { recursive: true, mode: 0o700 });
    replaceFile(path.join(home(repo), 'reads.json'), JSON.stringify(x), { mode: 0o600 });
    const used = new Set(Object.values(x.branches).flatMap((b) => Object.values(b.files).map((f) => f.text)));
    for (const f of await fs.promises.readdir(home(repo))) if (f.endsWith('.gz') && !used.has(f.slice(0, -3))) await fs.promises.rm(path.join(home(repo), f), { force: true });
  }
  const marksOf = (x, b) => (Object.hasOwn(x.branches, b.name) ? x.branches[b.name].files : {});
  const markOf = (marks, f) => (Object.hasOwn(marks, f.path) ? marks[f.path] : null);
  // Sets f.read, and f.again: read once, and changed since. lines: only asked for when a mark's content is no longer the file's
  async function withReads(c, marks, lines) {
    let all = null;
    for (const f of c.files) {
      const m = markOf(marks, f); f.read = !!m && m.id === f.id;
      if (m && !f.read && m.sig) { all ||= await lines(); f.read = sigOf(all.get(f.path)) === m.sig; }
      f.again = !!m && !f.read; f.sinceKept = f.again && !!m.text;
    }
    return c;
  }
  const copyOf = (c) => ({ ...c, files: c.files.map((f) => ({ ...f })) });

  function find(at, branch, kind = 'local') {
    const b = at.branches.find((x) => x.name === branch && x.kind === kind); if (!b) throw new Error(`${branch} is gone`);
    refArg({ kind, name: branch }); return b;
  }
  const brief = (b) => ({ branch: b.name, kind: b.kind, hash: b.hash, current: b.current, main: b.main, top: b.top });

  async function one(at, b, reads) {
    try {
      const { merged } = await startOf(at, b); if (merged && !b.top && !b.asked) return { ...brief(b), merged, files: 0, left: true };
      const c = copyOf(await changesOf(at, b)); await withReads(c, marksOf(reads, b), () => changedLines(at, b, c));
      const counted = c.files.filter((f) => !f.fold), n = (list, k) => list.reduce((s, f) => s + (f[k] || 0), 0);
      return { ...brief(b), merged: c.merged, commits: c.commits, dirty: c.dirty, at: c.at, since: c.since, all: c.files.length, files: counted.length, read: counted.filter((f) => f.read).length, again: counted.filter((f) => f.again).map((f) => f.path),
        added: n(c.files, 'added'), removed: n(c.files, 'removed'), paths: counted.map((f) => f.path) };
    } catch (err) { return { ...brief(b), error: err.message, files: 0 }; }
  }

  return {
    // Every local branch with its own changes, and remote ones that are in an epic. tagged: names of branches and tickets that are
    // → { repo, main: name, stories, older: branches left out }
    async list({ folder, tagged = [] }) {
      const at = await look(folder), reads = load(at.repo), want = new Set(tagged.map((t) => t.toLowerCase()));
      const named = (b) => want.has(b.name.toLowerCase()) || b.name.split(/[^A-Za-z0-9]+/).some((w) => want.has(w.toLowerCase()));
      const mine = at.local.filter((b) => !b.main || b.top), away = at.remote.filter((b) => !b.main && named(b) && !at.local.some((l) => l.upstream === b.name || l.name === b.name.slice(b.name.indexOf('/') + 1)));
      const all = [...mine, ...away].map((b) => ({ ...b, asked: named(b) })), shown = all.filter((b, i) => i < MAX_BRANCHES || b.asked || b.top);
      const stories = (await each(shown, (b) => one(at, b, reads))).filter((s) => !s.main || s.all || s.error);
      return { repo: at.repo, main: at.mains[0]?.name || '', stories, older: all.length - shown.length };
    },
    // One branch → its files in reading order: [{ path, from?, status, added, removed, untracked?, id, fold, kind, first, read, again, sinceKept }]
    async open({ folder, branch, kind }) {
      const at = await look(folder), b = find(at, branch, kind), c = copyOf(await changesOf(at, b)), { kindOf, inReadingOrder } = await storyFiles();
      const [lines, log] = await Promise.all([changedLines(at, b, c), run(at.top, ['log', '--no-show-signature', '-n50', LOG_FORMAT, `${c.base}..${b.hash}`, '--']).then(parseLog, () => [])]);
      await withReads(c, marksOf(load(at.repo), b), async () => lines);
      for (const f of c.files) Object.assign(f, kindOf(f.path, lines.get(f.path)?.map((l) => l.slice(1)) || (f.added === 0 && !f.removed ? [] : null)));
      // Which main branch it's compared with, for its name
      let main = b.main ? b.upstream || 'the last commit' : at.mains[0]?.name || '';
      if (!b.main) for (const m of at.mains) if (await oneLine(at.top, ['merge-base', b.hash, m.hash], { okCodes: [0, 1] }) === c.base) { main = m.name; break; }
      return { ...brief(b), ...c, files: inReadingOrder(c.files), main, log };
    },
    // One file's patch, whole or only what changed since it was read → { text, truncated, id: the content it was made from, since }
    async diff({ folder, branch, kind, base, file, was = '', since = false }) {
      const at = await look(folder), b = find(at, branch, kind), top = b.top || at.top, from = refArg({ kind: 'commit', name: base }), id = await contentId(at, b, from, file);
      const cut = (text) => ({ text: text.slice(0, MAX_DIFF), truncated: text.length > MAX_DIFF, id });
      const m = since && markOf(marksOf(load(at.repo), b), { path: file });
      if (m?.text) {
        const then = await gunzip(await fs.promises.readFile(blob(at.repo, m.text))).then((x) => x.toString('utf8'), () => null), text = id === GONE ? '' : await textOf(at, b, file, id);
        if (then !== null && text !== null) return { ...cut(await between(then, unix(text))), since: true };
      }
      if (b.top && fs.existsSync(path.join(top, file)) && !(await run(top, ['ls-files', '-z', '--', file]))) { // git doesn't follow it
        const old = await run(top, ['cat-file', 'blob', `${from}:${file}`]).catch(() => null), text = old !== null && await textOnDisk(top, file);
        return { ...cut(typeof text === 'string' ? await between(unix(old), unix(text)) : await run(top, [...DIFF, '--no-index', '--', '/dev/null', file], { okCodes: [0, 1] })), since: false };
      }
      return { ...cut(await run(top, ['--no-optional-locks', ...DIFF, from, ...(b.top ? [] : [b.hash]), '--', file, ...(was ? [was] : [])])), since: false };
    },
    // Ticks a file off, or takes the tick back. id: the content that was on screen; when the file has moved on since, nothing is ticked → { moved: true }
    mark: ({ folder, branch, kind, file, id, read }) => inOrder(async () => {
      const at = await look(folder), b = find(at, branch, kind), x = load(at.repo), hashes = new Set(at.branches.map((y) => y.name));
      const own = Object.hasOwn(x.branches, b.name) ? x.branches[b.name] : { at: 0, files: {} }; Object.defineProperty(x.branches, b.name, { value: own, enumerable: true, configurable: true, writable: true });
      own.at = now();
      if (!read) { delete own.files[file]; await save(at.repo, x, hashes); return {}; }
      const text = SECRET.test(path.basename(file)) || id === GONE ? null : await textOf(at, b, file, id);
      const c = await changesOf(at, b); if (c.files.find((y) => y.path === file)?.id !== id) return { moved: true }; // after its text was read
      const m = { id, sig: sigOf((await changedLines(at, b, c)).get(file)), at: now(), text: '' };
      if (text !== null || id === GONE) {
        const plain = unix(text || ''); m.text = sha(plain); await fs.promises.mkdir(home(at.repo), { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(blob(at.repo, m.text), await gzip(plain), { mode: 0o600 });
      }
      Object.defineProperty(own.files, file, { value: m, enumerable: true, configurable: true, writable: true });
      await save(at.repo, x, hashes); return {};
    }),
    // What Claude Code edited in this repository's folders → { edits: [{ path, branch, at, title }] }, the oldest first
    async claude({ folder }) {
      const at = await look(folder), tops = [...new Set([at.top, ...at.local.map((b) => b.top).filter(Boolean)])].flatMap((t) => { let real = t; try { real = fs.realpathSync(t); } catch { /* gone */ } return [...new Set([path.normalize(t), real])]; });
      const out = [];
      for (const { session, edits: list } of await edits.editsOf(tops)) for (const e of list) {
        const top = tops.filter((t) => isIn(t, e.file)).sort((a, b) => b.length - a.length)[0]; if (!top) continue;
        out.push({ path: path.relative(top, e.file).split(path.sep).join('/'), branch: e.branch, at: e.at, title: session.title });
      }
      return { edits: out.sort((a, b) => a.at - b.at) };
    },
    clear: () => inOrder(() => fs.promises.rm(dir, { recursive: true, force: true })),
  };

  // As changesOf() gives it, for one file
  async function contentId(at, b, base, file) {
    const { ids } = parseRaw(await run(b.top || at.top, ['--no-optional-locks', 'diff', '--no-ext-diff', '--no-textconv', '--raw', '--no-abbrev', '--no-renames', '-z', base, ...(b.top ? [] : [b.hash]), '--', file])), id = ids.get(file)?.id;
    if (id && !(id === GONE && b.top)) return id; // on disk it can be there again
    return b.top ? (await hashFiles(b.top, [file])).get(file) || idOnDisk(b.top, file) : GONE;
  }
  async function textOf(at, b, file, id) {
    if (b.top) return textOnDisk(b.top, file);
    if (!/^[0-9a-f]+$/.test(id)) return null;
    const text = await run(at.top, ['cat-file', 'blob', id]).catch(() => null); return text === null || text.length > MAX_TEXT || text.slice(0, 8000).includes('\0') ? null : text;
  }
  async function between(a, b) {
    const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'story-'));
    try {
      await Promise.all([fs.promises.writeFile(path.join(tmp, 'a'), a, { mode: 0o600 }), fs.promises.writeFile(path.join(tmp, 'b'), b, { mode: 0o600 })]);
      return await run(tmp, [...DIFF, '--no-index', '--', 'a', 'b'], { okCodes: [0, 1] });
    } finally { await fs.promises.rm(tmp, { recursive: true, force: true }); }
  }
}

let shared = null;
const stories = () => (shared ||= createStories({ dir: path.join(require('electron').app.getPath('userData'), 'story-reads') }));
const OPS = new Set(['list', 'open', 'diff', 'mark', 'claude']);
function register(ipcMain) {
  ipcMain.handle('stories', async (_e, { op, ...args } = {}) => {
    try { if (!OPS.has(op)) throw new Error(`Unknown operation ${op}`); if (!args.folder) throw new Error('Choose a code folder first'); return { ok: true, ...await stories()[op](args) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { createStories, stories, register, look, startOf };
