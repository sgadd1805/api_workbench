'use strict';
// "Find the cause" of a failed job (renderer/app/jobcause.js): the commits that were new in the run that failed, and what each has to do with
// the files its errors name. It only reads the repository, as it was in that run and not as it is checked out now.
const os = require('os');
const path = require('path');
const { run, topOf, parseLog, LOG_FORMAT, DIFF } = require('./gitrepo');
const { named } = require('./buildfix');

const MOST = 200, MOST_FILES = 8, MOST_LINES = 40, MOST_PATCHES = 8, AROUND = 40, MAX_PATCH = 20 * 1024;
const WEEK = 7 * 86400e3;
const homely = (folder) => (/^~(?=$|[\\/])/.test(folder) ? path.join(os.homedir(), folder.slice(1)) : folder);

const commitAt = async (top, ref) => (await run(top, ['rev-parse', '-q', '--verify', '--end-of-options', `${ref}^{commit}`], { okCodes: [0, 1, 128] })).trim();
// An image's tag → { kind: 'tag' | 'commit', name, hash } | null
async function byTag(top, tag) {
  for (const name of [tag, `v${tag}`, tag.replace(/^v(?=\d)/, '')]) {
    if (!/^[\w][\w.\-+]*$/.test(name)) continue;
    const hash = await commitAt(top, `refs/tags/${name}`); if (hash) return { kind: 'tag', name, hash };
  }
  return null;
}
// Only what can't be mistaken for a date or a build number: a whole id, or a short one with letters and digits.
async function byId(top, tag) {
  for (const [id] of tag.toLowerCase().matchAll(/(?<![a-z0-9])g?[0-9a-f]{7,64}(?![a-z0-9])/g)) {
    const name = id.replace(/^g/, ''); if (!/[a-f]/.test(name) || !/\d/.test(name)) continue;
    const hash = await commitAt(top, name); if (hash) return { kind: 'commit', name: hash.slice(0, 7), hash };
  }
  return null;
}
// What was checked in by then on the branch that is checked out here. Merges count from when they were merged.
async function byTime(top, ms, from = 'HEAD') {
  const hash = (await run(top, ['rev-list', '--first-parent', '-1', `--before=${new Date(ms).toISOString()}`, from, '--'])).trim();
  return hash ? { kind: 'commit', name: hash.slice(0, 7), hash } : null;
}

// The files of that commit that lines of a stack trace name → [{ path, line }]
function placesIn(files, lines) {
  const byName = new Map(), out = [];
  for (const f of files) { const n = f.slice(f.lastIndexOf('/') + 1); if (!byName.has(n)) byName.set(n, []); byName.get(n).push(f); }
  for (const x of named(lines)) {
    const file = x.file.replace(/^\.?\//, ''), n = file.slice(file.lastIndexOf('/') + 1); if (!n || !x.line) continue;
    let fits = byName.get(n) || [];
    if (x.in) fits = fits.filter((f) => `/${f}`.includes(`/${x.in}/`));
    else if (file.includes('/')) for (let end = file; fits.length > 1 && end.includes('/'); end = end.slice(end.indexOf('/') + 1)) { const l = fits.filter((f) => `/${f}`.endsWith(`/${end}`)); if (l.length) { fits = l; break; } }
    if (fits.length === 1 && !out.some((o) => o.path === fits[0] && o.line === x.line)) out.push({ path: fits[0], line: x.line });
  }
  return out;
}
const parseFiles = (out) => out.split('\x1e').filter((s) => s.trim()).map((rec) => { const [hash, ...files] = rec.split('\0').map((s) => s.trim()).filter(Boolean); return [hash, files]; });

// tags: the image tags of the last run that passed ('' = none known) and of the one that failed; times: when each started (0 = not known).
// by: 'tag' | 'id' (which is tried first) | 'build' | 'time'. builds: for 'build', what GitLab said of the same two runs: { number, sha } | null. throws: the lines the errors come from, trace: every line of their stack traces.
// → { top, by: 'tag' | 'id' | 'build' | 'time', why: why it went by time, week: the earlier build isn't known, so it is the week before the run, branch, was, now: { kind, name, hash }, back: commits only the earlier run had,
//     commits: [{ hash, parent, subject, date, count, line: { path, line } | null, files: [path] }], more, named: whether the errors name files here,
//     code: [{ path, lines, from, text }], patches: [{ hash, text }] }
async function suspects({ folder, tags = [], times = [], by = 'tag', builds = [], throws = [], trace = [] }) {
  const top = await topOf(homely(String(folder || ''))), [wasTag, nowTag] = tags.map((t) => String(t || ''));
  if (!await commitAt(top, 'HEAD')) throw new Error('This repository has no commits yet');
  let was = null, now = null, how = by === 'time' ? 'time' : '', why = '', week = false;
  if (by === 'build') {
    how = 'build';
    const made = async (b) => {
      if (!b || !/^[0-9a-f]{7,64}$/i.test(b.sha || '')) return null;
      const hash = await commitAt(top, b.sha); if (!hash) throw Object.assign(new Error(`The commit ${b.sha.slice(0, 7)} of build ${b.number} isn't in this copy of the repository`), { missing: true });
      return { kind: 'commit', name: hash.slice(0, 7), hash };
    };
    now = await made(builds[1]); if (!now) throw new Error('It isn\'t known which build this run used');
    was = await made(builds[0]); if (!was) { week = true; was = await byTime(top, (Number(times[1]) || Date.now()) - WEEK, now.hash); }
  }
  if (!how) {
    const ways = by === 'id' ? [['id', byId], ['tag', byTag]] : [['tag', byTag], ['id', byId]];
    for (const [name, find] of ways) { if (how || !wasTag || !nowTag) break; [was, now] = [await find(top, wasTag), await find(top, nowTag)]; if (was && now) how = name; }
    if (!how) {
      const lost = []; for (const t of [wasTag, nowTag]) if (t && !await byTag(top, t) && !await byId(top, t)) lost.push(t);
      why = lost.length ? 'unknown tag' : 'no tag'; how = 'time'; was = now = null;
      if (lost.length) why = `No tag or commit here is called ${[...new Set(lost)].join(' or ')}. If it is newer than your last fetch, fetch and read again.`;
    }
  }
  if (how === 'time') {
    const end = Number(times[1]) || Date.now(), start = Number(times[0]) || end - WEEK;
    now = await byTime(top, end); was = await byTime(top, start);
    if (!now) throw new Error('This repository has no commits from before this run');
  }
  const range = was ? [`${was.hash}..${now.hash}`] : [now.hash];
  const [log, names, back, tree, branch] = await Promise.all([
    run(top, ['log', '--no-show-signature', '--no-merges', `-n${MOST + 1}`, LOG_FORMAT, ...range, '--']),
    run(top, ['log', '--no-show-signature', '--no-merges', '-M', '-z', '--name-only', `-n${MOST + 1}`, '--format=%x1e%H%x00', ...range, '--']),
    was ? run(top, ['rev-list', '--no-merges', '--count', `${now.hash}..${was.hash}`, '--']) : '0',
    run(top, ['ls-tree', '-r', '-z', '--name-only', now.hash]),
    run(top, ['symbolic-ref', '--short', '-q', 'HEAD'], { okCodes: [0, 1] }),
  ]);
  const files = tree.split('\0').filter(Boolean), from = placesIn(files, throws).slice(0, MOST_LINES), all = placesIn(files, [...throws, ...trace]).slice(0, MOST_LINES);
  const inTrace = [...new Set(all.map((x) => x.path))].slice(0, MOST_FILES), changed = new Map(parseFiles(names)), list = parseLog(log);
  // Who last changed the lines the errors come from, as they were in the run that failed
  const wrote = new Map();
  for (const x of from) {
    const hash = (await run(top, ['blame', '-w', '--porcelain', `-L${x.line},${x.line}`, now.hash, '--', x.path]).catch(() => '')).split(' ')[0];
    if (hash && !wrote.has(hash)) wrote.set(hash, x);
  }
  const commits = list.slice(0, MOST).map((c) => { const f = changed.get(c.hash) || []; return { hash: c.hash, parent: c.parents[0] || '', subject: c.subject, date: c.date, count: f.length, line: wrote.get(c.hash) || null, files: inTrace.filter((p) => f.includes(p)) }; });
  const code = [], patches = [];
  for (const p of inTrace) {
    const lines = all.filter((x) => x.path === p).map((x) => x.line), text = (await run(top, ['show', `${now.hash}:${p}`]).catch(() => '')).split(/\r?\n/);
    const line = lines[0], start = Math.max(1, line - AROUND); if (line > text.length || text[0].includes('\0')) continue;
    code.push({ path: p, lines, from: start, text: text.slice(start - 1, line + AROUND).join('\n') });
  }
  for (const c of [...commits.filter((x) => x.line), ...commits.filter((x) => !x.line && x.files.length)].slice(0, MOST_PATCHES)) {
    const at = [...new Set([...(c.line ? [c.line.path] : []), ...c.files])], text = c.parent ? await run(top, [...DIFF, c.parent, c.hash, '--', ...at]).catch(() => '') : '';
    if (text) patches.push({ hash: c.hash, text: text.length > MAX_PATCH ? `${text.slice(0, MAX_PATCH)}\n(cut off here)` : text });
  }
  return { top, by: how, why, week, branch: branch.trim(), was, now, back: Number(String(back).trim()) || 0, commits, more: list.length > MOST, named: all.length > 0, code, patches };
}

module.exports = { suspects, placesIn };
