'use strict';
// Release check (renderer/app/actions/releasecheck.js): is all of a story in a release branch? Finds the story's commits, tells which of them the
// release has (also as a cherry-pick, a squash or a picked merge), and which database changes and settings the missing ones need. Only reads: what
// git has to write for an answer goes to a folder of its own. Must not require Electron at load time.
//
// A "change" below is one piece of the story's work with every commit that carries it: the one on main, its cherry-picks, the one before a rebase. Two
// commits are the same change when git's patch id is the same, when one says it was picked from the other, or when author, time and subject match.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, topOf, refArg, parseRefs, REF_FORMAT, nameArg } = require('./gitrepo');
const { look, startOf } = require('./stories');
const { readChangelog } = require('./changelog');
const { parseSettings, conditionOf } = require('./settingsfiles');
const { readCode, placeholders, keyOf, IGNORED } = require('./codesettings');
const { isSecretName, redactText } = require('./secrets');

const F = '\x1f', R = '\x1e', META = `--format=${R}${['%H', '%P', '%an', '%ae', '%aI', '%cI', '%s', '%b'].join(F)}`;
const PATCH = ['-p', '--no-ext-diff', '--no-textconv', '--no-renames', '--full-index', '--diff-algorithm=myers', '-U3', '--src-prefix=a/', '--dst-prefix=b/', '--no-show-signature'];
const LIMITS = { story: 500, release: 20000, patches: 3000, files: 2000, text: 1024 * 1024, lines: 400, value: 500 };
const RELEASES = ['release/*', 'releases/*', 'release-*', 'hotfix/*'];
const SETTINGS = /^(?:application|bootstrap)(?:-([\w.-]+?))?\.(?:properties|ya?ml)$/i, ENV = /^\.env(\.[\w-]+)?$/i, CHANGELOG = /\.(xml|ya?ml|json|sql|groovy)$/i, JVM = /\.(java|kt)$/i;
const TICKET = /^[a-z]{1,10}-?\d+$/i;

const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const glob = (p) => new RegExp(`^${p.trim().split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
const shortName = (r) => (r.kind === 'remote' ? r.name.slice(r.name.indexOf('/') + 1) : r.name);
const listed = (x) => (Array.isArray(x) ? x : []).map((s) => String(s).trim()).filter(Boolean);
const fits = (patterns) => { const all = patterns.map(glob); return (name) => all.some((re) => re.test(name)); };
const parseMeta = (out) => out.split(R).filter((s) => s.trim()).map((rec) => {
  const [hash, parents, author, email, date, committed, subject, ...body] = rec.split(F);
  return { hash, parents: parents.split(' ').filter(Boolean), author, email, date, committed, subject, body: body.join(F).trim() };
});
// Commits and paths go in through stdin: Windows stops at 32,767 characters on a command line
const revs = (yes, no = [], paths = []) => `${[...yes, ...no.map((x) => `^${x}`), ...(paths.length ? ['--', ...paths] : [])].join('\n')}\n`;
const logOf = async (top, args, input) => parseMeta(await run(top, ['log', '--no-show-signature', META, ...args, '--stdin'], { input }));
const inRange = async (top, yes, no) => new Set((yes.length ? await run(top, ['rev-list', '--stdin'], { input: revs(yes, no) }) : '').split('\n').filter(Boolean));

// ---- patches
// → Map hash → { id, text }. A commit that changes nothing isn't in it.
async function patchesOf(top, hashes) {
  const out = new Map();
  async function read(list) {
    if (!list.length) return;
    let text; try { text = await run(top, ['log', '--no-walk=unsorted', `--format=${R}commit %H`, ...PATCH, '--stdin'], { input: revs(list) }); } catch (err) {
      if (list.length === 1) { out.set(list[0], { id: `large ${list[0]}`, text: '' }); return; } // more than git's answer may hold
      const half = list.length >> 1; await read(list.slice(0, half)); await read(list.slice(half)); return;
    }
    const plain = text.replaceAll(R, ''), ids = new Map((await run(top, ['patch-id', '--stable'], { input: plain })).trim().split('\n').map((l) => l.split(' ').reverse()));
    for (const part of text.split(R)) { const hash = /^commit ([0-9a-f]+)/.exec(part)?.[1], at = part.indexOf('\ndiff --git '); if (hash && at >= 0) out.set(hash, { id: ids.get(hash) || `none ${part.slice(at)}`, text: part.slice(at + 1) }); }
  }
  for (let i = 0; i < hashes.length; i += 100) await read(hashes.slice(i, i + 100));
  return out;
}
async function patchBetween(top, a, b) {
  const text = await run(top, ['diff', ...PATCH.filter((x) => x !== '--no-show-signature'), a, b, '--']); if (!text) return null;
  return { id: (await run(top, ['patch-id', '--stable'], { input: text })).split(' ')[0], text };
}
// The lines a patch adds and takes out → Map 'path' → [line with its sign]. Lines with nothing but spaces aren't counted.
function linesOf(text) {
  const all = new Map(); let file = '', body = false;
  for (const l of text.split('\n')) {
    if (l.startsWith('diff --git ')) { body = false; continue; }
    if (!body && /^(\+\+\+|---) /.test(l)) { const p = l.slice(4).replace(/\t$/, ''); if (p !== '/dev/null') file = p.slice(2); continue; }
    if (l.startsWith('@@ ')) { body = true; continue; }
    if (body && /^[+-]\s*\S/.test(l)) { if (!all.has(file)) all.set(file, []); all.get(file).push(l.replace(/\s+$/, '')); }
  }
  return all;
}
// What differs between two patches → [{ file, main: [line], release: [line] }]
function differing(a, b) {
  const x = linesOf(a), y = linesOf(b), out = [], less = (l, m) => { const n = new Map(); for (const s of m) n.set(s, (n.get(s) || 0) + 1); return l.filter((s) => { const k = n.get(s) || 0; if (k) n.set(s, k - 1); return !k; }); };
  for (const file of new Set([...x.keys(), ...y.keys()])) { const p = x.get(file) || [], q = y.get(file) || [], main = less(p, q), release = less(q, p); if (main.length || release.length) out.push({ file, main, release }); }
  return out;
}
const countOf = (d) => d.reduce((n, f) => n + f.main.length + f.release.length, 0);
// Two patches are the same work when they change the same lines, whatever is around them. Binary files have no lines to go by.
const sameWork = (a, b) => a.id === b.id || (!/^Binary files /m.test(a.text + b.text) && !!a.text && !!b.text && !countOf(differing(a.text, b.text)));

// ---- branches
const byVersion = (a, b) => shortName(b).localeCompare(shortName(a), 'en', { numeric: true }) || (a.kind === 'remote' ? -1 : 1);
async function refsOf({ folder, releases }) {
  const top = await topOf(folder), isRelease = fits(listed(releases).length ? listed(releases) : RELEASES);
  const [found, common] = await Promise.all([run(top, ['for-each-ref', `--format=${REF_FORMAT}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes', 'refs/tags']).then(parseRefs), run(top, ['rev-parse', '--git-common-dir'])]);
  const all = [...found.remote.map((b) => ({ kind: 'remote', name: b.name })), ...found.local.map((b) => ({ kind: 'local', name: b.name }))];
  let fetched = 0; try { fetched = fs.statSync(path.join(path.resolve(top, common.trim()), 'FETCH_HEAD')).mtimeMs; } catch { /* never */ }
  return { top, releases: all.filter((b) => isRelease(shortName(b))).sort(byVersion), others: all.filter((b) => !isRelease(shortName(b))), tags: found.tags.map((t) => ({ kind: 'tag', name: t.name })), fetched, canFetch: found.remote.length > 0 };
}

// ---- the story's commits
const REVERTS = /\bThis reverts commit ([0-9a-f]{7,64})/gi, PICKED = /\(cherry picked from commit ([0-9a-f]{7,64})\)/gi;
const named = (re, c) => [...c.body.matchAll(re)].map((m) => m[1].toLowerCase());
const last = (list) => list.at(-1);

async function check({ folder, story, release, releases, settingsFiles }) {
  const asked = String(story || '').trim(); if (!asked) throw new Error('Type the number of a story, or the name of its branch');
  const at = await look(folder), { top } = at, isRelease = fits(listed(releases).length ? listed(releases) : RELEASES), warnings = [];
  const tip = (await run(top, ['rev-parse', '-q', '--verify', `${refArg(release)}^{commit}`], { okCodes: [0, 1] })).trim(); if (!tip) throw new Error(`${release.name} is gone`);
  const own = at.branches.filter((b) => !(b.kind === release.kind && b.name === release.name)), exact = own.filter((b) => b.name === asked || shortName(b) === asked), ticket = !exact.length && TICKET.test(asked) ? asked.toUpperCase() : '';
  if (!exact.length && !ticket) { nameArg(asked); throw new Error(`There is no branch ${asked} here, and it isn't the number of a story`); }
  const mains = at.mains.some((m) => m.kind === release.kind && m.name === release.name) ? [] : at.mains, // main itself can be asked about: then it's all there is to compare with
    mainTips = [...new Set(mains.map((m) => m.hash))], word = ticket && new RegExp(`(^|[^A-Za-z0-9])${ticket}(?![A-Za-z0-9])`, 'i'), names = (s) => !!word && word.test(s);
  const tips = [...new Set([tip, ...at.branches.map((b) => b.hash)])], all = revs(tips);

  // By the number in their message. git's own search is the first sieve: [^A-Za-z0-9] in it would not see an underscore as we do.
  const said = ticket ? await logOf(top, ['-i', '--fixed-strings', `--grep=${ticket}`, `-n${LIMITS.story * 4}`], all) : [], found = new Map(), merges = new Map(), from = new Map();
  for (const c of said) if (c.parents.length < 2 && names(`${c.subject}\n${c.body}`)) found.set(c.hash, c);
  // By a merge that names it, unless it's the one that brought main into the story's branch
  const bring = async (m) => { if (!merges.has(m.hash)) merges.set(m.hash, await logOf(top, ['--no-merges', `-n${LIMITS.story}`], revs([m.parents[1]], [m.parents[0]]))); return merges.get(m.hash); };
  const isMain = new Set(['main', 'master', 'develop', 'trunk', ...at.mains.map(shortName)]);
  for (const m of said) if (m.parents.length === 2) {
    const source = m.subject.replace(/\s+into\s+\S+\s*$/i, ''), what = /(?:branch|from)\s+'?([^\s']+)/i.exec(source)?.[1]?.replace(/^(origin|upstream)\//, '') || '';
    if (!names(`${source}\n${m.body}`) || isMain.has(what) || isRelease(what)) continue;
    for (const c of await bring(m)) { found.set(c.hash, c); }
  }
  // By its branches. One that was made from a release has that release's commits too: those aren't the story's.
  const bundles = [], lines = own.filter((b) => isRelease(shortName(b))).map((b) => b.hash).concat(tip);
  for (const b of own) {
    if (b.main || (!exact.includes(b) && (isRelease(shortName(b)) || !names(b.name.replace(/_/g, ' '))))) continue;
    const { base } = await startOf(at, b); if (!base || base === b.hash) continue;
    const not = [base]; for (const l of new Set(lines)) { const fork = (await run(top, ['merge-base', b.hash, l], { okCodes: [0, 1] })).trim(); 
      if (fork === b.hash) { const merge = (await run(top, ['rev-list', '--merges', '--first-parent', '--ancestry-path', '--reverse', `${b.hash}..${l}`, '--'])).split('\n')[0]; if (merge) not.push(`${merge}^1`); } // it's merged there: what was there before is that branch's
      else if (fork && (await inRange(top, [fork], mainTips)).size) not.push(l); }
    const list = await logOf(top, ['--no-merges', `-n${LIMITS.story}`], revs([b.hash], not)); for (const c of list) { found.set(c.hash, c); if (!from.has(c.hash)) from.set(c.hash, b.name); }
    if (list.length > 1 && not.length === 1) bundles.push({ hash: '', commits: list, patch: () => patchBetween(top, base, b.hash) });
  }
  if (found.size > LIMITS.story) warnings.push(`The story has more than ${LIMITS.story} commits, so only the latest are looked at`);
  const main = (mains.find((m) => m.kind === 'remote') || mains[0])?.name || '', answer = { ok: true, at: Date.now(), story: ticket || asked, release: shortName(release), main: main.replace(/^[^/]+\/(?=(main|master|develop|trunk)$)/, ''), commits: [], database: [], settings: [], warnings };
  const mine = [...found.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, LIMITS.story); if (!mine.length) return answer;

  // ---- what the release has
  const notIn = await inRange(top, mine.map((c) => c.hash), [tip]), notMain = mainTips.length ? await inRange(top, mine.map((c) => c.hash), mainTips) : new Set(mine.map((c) => c.hash));
  const fork = (await run(top, ['merge-base', '--octopus', tip, ...mine.slice(0, 100).map((c) => c.hash)], { okCodes: [0, 1, 128] })).trim().split('\n')[0];
  const there = await logOf(top, ['--topo-order', `-n${LIMITS.release}`], revs([tip], fork ? [fork] : [])), onMain = mainTips.length ? await logOf(top, ['--topo-order', `-n${LIMITS.release}`], revs(mainTips, fork ? [fork] : [])) : [];
  if (there.length === LIMITS.release) warnings.push(`Only the latest ${LIMITS.release.toLocaleString('en-US')} commits of ${answer.release} are looked at`);
  const patches = await patchesOf(top, mine.map((c) => c.hash)), paths = [...new Set([...patches.values()].flatMap((p) => [...p.text.matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map((m) => m[1])))].slice(0, LIMITS.files);
  // Any commit that touches the story's files can be one of its changes under another message
  const touching = new Set(paths.length ? (await run(top, ['rev-list', '--no-merges', '--full-history', `-n${LIMITS.patches + 1}`, '--stdin'], { input: revs([tip, ...mainTips], fork ? [fork] : [], paths) })).split('\n').filter(Boolean) : []);
  if (touching.size > LIMITS.patches) warnings.push(`Only the latest ${LIMITS.patches.toLocaleString('en-US')} commits that touch the story's files are compared`);
  const info = new Map([...there, ...onMain, ...mine].map((c) => [c.hash, c])), near = [...new Set([...touching, ...[...info.values()].filter((c) => c.parents.length < 2 && named(PICKED, c).length).map((c) => c.hash)])].filter((h) => !patches.has(h) && info.has(h));
  for (const [h, p] of await patchesOf(top, near)) patches.set(h, p);

  // ---- changes
  const changes = [], of = new Map(), put = (k, c) => { k.commits.push(c); of.set(c.hash, k); }, keyed = (c) => [c.email, c.date, c.subject].join('\n');
  const full = (h) => (info.has(h) ? h : h.length < 40 ? [...info.keys()].find((x) => x.startsWith(h)) || h : h);
  const known = (c) => { const p = patches.get(c.hash); for (const h of named(PICKED, c)) { const k = of.get(full(h)); if (k) return k; } return changes.find((k) => k.ids.has(p?.id) || k.keys.has(keyed(c)) || k.sources.has(c.hash)) || null; };
  const join = (c, k) => { put(k, c); k.ids.add(patches.get(c.hash).id); k.keys.add(keyed(c)); for (const h of named(PICKED, c)) k.sources.add(full(h)); };
  // A revert is something that happens to a change, not one itself; the same goes for the revert of a revert.
  const undoes = new Map([...info.values()].map((c) => [c.hash, named(REVERTS, c).map(full)]).filter(([, l]) => l.length));
  const isUndo = (c) => (undoes.get(c.hash) || []).some((h) => found.has(h) || undoes.has(h) || (merges.get(h) || []).length);
  for (const [, list] of undoes) for (const h of list) if (!found.has(h) && !undoes.has(h) && !merges.has(h)) { const m = info.get(h); if (m?.parents.length === 2 && (await bring(m)).every((c) => !found.has(c.hash))) merges.set(h, []); }
  for (const c of [...mine].reverse()) if (patches.has(c.hash) && !isUndo(c)) { let k = known(c); if (!k) { k = { commits: [], ids: new Set(), keys: new Set(), sources: new Set() }; changes.push(k); } join(c, k); }
  for (const c of near.map((h) => info.get(h)).sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) { const k = patches.has(c.hash) && !isUndo(c) && known(c); if (k) join(c, k); }

  // ---- several changes in one commit: a squash of the branch, or a merge that was picked as one
  for (const [hash, commits] of merges) if (commits.length) { const m = info.get(hash) || said.find((c) => c.hash === hash); if (m) bundles.push({ hash, commits, patch: () => patchBetween(top, m.parents[0], hash) }); }
  const together = new Map(); // commit → { changes, patch: what it should be }
  for (const b of bundles) {
    const all_ = [...new Set(b.commits.map((c) => of.get(c.hash)).filter(Boolean))]; if (!all_.length) continue;
    const patch = await b.patch(); if (!patch) continue;
    for (const [h, p] of patches) {
      const c = info.get(h); if (!c || b.commits.some((x) => x.hash === h)) continue;
      if (p.id === patch.id || (b.hash && named(PICKED, c).map(full).includes(b.hash))) { const now = together.get(h); if (!now || now.changes.length < all_.length) together.set(h, { changes: all_, patch }); }
    }
  }
  // A commit of the release that holds several of them isn't one more
  const gone = new Set();
  // Squashed on main: the squash is the story's commit, and the branch's own ones are what it was made of
  const mainSet = new Set(mine.filter((c) => !notMain.has(c.hash)).map((c) => c.hash).concat(onMain.map((c) => c.hash))), has = new Set(mine.filter((c) => !notIn.has(c.hash)).map((c) => c.hash).concat(there.map((c) => c.hash)));
  for (const [h, t] of together) { const k = of.get(h); if (!mainSet.has(h) || t.changes.length < 1 || t.changes.every((x) => x === k)) continue;
    const parts = t.changes.filter((x) => x !== k && !x.commits.some((c) => mainSet.has(c.hash))); if (!parts.length) continue;
    let s = k; if (!s) { s = { commits: [], ids: new Set(), keys: new Set(), sources: new Set() }; changes.push(s); join(info.get(h), s); for (const c of info.values()) if (!of.has(c.hash) && patches.has(c.hash) && !isUndo(c) && known(c) === s) join(c, s); }
    for (const x of parts) { x.into = s; gone.add(x); } }

  for (const h of together.keys()) { const k = of.get(h); if (k && !k.commits.some((c) => mainSet.has(c.hash)) && k.commits.every((c) => together.has(c.hash))) gone.add(k); }

  // ---- the last thing that happened to each change in a branch: it came, or it was undone
  const order = (list, mineToo) => new Map([...list.map((c) => c.hash), ...mine.map((c) => c.hash).filter((h) => mineToo.has(h))].reverse().map((h, i) => [h, i]).reverse());
  const orders = { release: order(there, has), main: order(onMain, mainSet) };
  const touched = (h, seen = new Set()) => { // → { changes, on }
    if (seen.has(h)) return null; seen.add(h);
    if (undoes.has(h) && !of.has(h)) { const all_ = undoes.get(h).map((x) => touched(x, seen)).filter(Boolean); return all_.length ? { changes: all_.flatMap((x) => x.changes), on: !all_[0].on } : null; }
    const t = together.get(h); if (t) return { changes: [...new Set([...t.changes, of.get(h)].filter(Boolean))], on: true };
    if (merges.get(h)?.length) return { changes: merges.get(h).map((c) => of.get(c.hash)).filter(Boolean), on: true };
    return of.has(h) ? { changes: [of.get(h)], on: true } : null;
  };
  const lastOf = (side) => { const out = new Map(); for (const [h, i] of [...orders[side]].sort((a, b) => a[1] - b[1])) { const e = touched(h); if (!e || merges.has(h)) continue; for (const k of e.changes) out.set(k, { hash: h, on: e.on, i }); } return out; };
  const inRelease = lastOf('release'), inMain = lastOf('main');

  for (const k of changes) {
    if (gone.has(k)) continue;
    const r = inRelease.get(k), m = inMain.get(k), pickOf = (set) => k.commits.find((c) => set.has(c.hash)), rep = pickOf(mainSet) || (!mainTips.length && pickOf(has)) || k.commits.find((c) => !has.has(c.hash)) || k.commits[0], by = r && info.get(r.hash);
    const row = { hash: rep.hash, subject: rep.subject, author: rep.author, date: rep.date, onMain: mainSet.has(rep.hash), branch: from.get(rep.hash) || '', landed: '', state: 'missing', by: null, differs: 0 };
    if (by) row.by = { hash: by.hash, subject: by.subject, date: by.committed };
    if (m && !m.on) { row.state = r?.on ? 'undone' : 'off'; row.by = { hash: m.hash, subject: info.get(m.hash).subject, date: info.get(m.hash).committed }; }
    else if (r && !r.on) row.state = 'reverted';
    else if (r && by.hash === rep.hash) row.state = row.onMain || !mainTips.length ? 'in' : 'only';
    else if (r) {
      const t = together.get(by.hash), want = t && t.changes.includes(k) && of.get(by.hash) !== k ? t.patch : patches.get(rep.hash), got = undoes.has(by.hash) ? null : patches.get(by.hash);
      row.together = !!t && of.get(by.hash) !== k;
      if (!got || sameWork(want, got)) row.state = 'picked'; else { row.state = 'changed'; row.differs = countOf(differing(want.text, got.text)); }
    }
    k.row = row; answer.commits.push(row);
  }
  await asIfPicked(top, tip, answer.commits.filter((c) => c.state === 'missing'));
  await Promise.all(answer.commits.filter((c) => c.onMain).slice(0, 100).map(async (c) => {
    const chain = await run(top, ['rev-list', '--first-parent', '--ancestry-path', '--reverse', '--stdin'], { input: revs([mains.find((x) => x.name === main).hash], [c.hash]) }).catch(() => ''), first = chain.split('\n')[0];
    const merge = first && await run(top, ['show', '-s', '--no-show-signature', '--format=%P%n%cI', first]).catch(() => ''), [parents, date] = (merge || '').split('\n');
    c.landed = parents && !parents.startsWith(c.hash) ? date : info.get(c.hash).committed;
  }));
  // Oldest first is the order to pick them in; the page turns it round. A commit never comes before one it is made on.
  const place = new Map([...new Set([...orders.main.entries(), ...mine.map((c, i) => [c.hash, 1e9 - i])].sort((a, b) => a[1] - b[1]).map(([h]) => h))].map((h, i) => [h, i]));
  answer.commits.sort((a, b) => (place.get(a.hash) ?? 1e9) - (place.get(b.hash) ?? 1e9));
  const need = answer.commits.filter((c) => c.state === 'missing' || c.state === 'reverted'); if (need.length) Object.assign(answer, await needs(top, tip, need, listed(settingsFiles), warnings));
  return answer;
}

// A commit that would change nothing when it's picked is there under another name. Needs git 2.40; an older one leaves it missing.
async function asIfPicked(top, tip, rows) {
  if (!rows.length) return;
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'release-'));
  try {
    const objects = path.resolve(top, (await run(top, ['rev-parse', '--git-path', 'objects'])).trim()), env = { GIT_OBJECT_DIRECTORY: tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects) }, tree = (await run(top, ['rev-parse', `${tip}^{tree}`])).trim();
    for (const c of rows) { const out = await run(top, ['merge-tree', '--write-tree', `--merge-base=${c.hash}^`, tip, c.hash], { env }).catch(() => ''); if (out.trim().split('\n')[0] === tree) c.state = 'there'; }
  } finally { await fs.promises.rm(tmp, { recursive: true, force: true }); }
}

// ---- what the missing commits need
const textAt = async (top, ref, file) => { const t = await run(top, ['cat-file', 'blob', `${ref}:${file}`], { maxBuffer: LIMITS.text }).catch(() => null); return t === null || t.slice(0, 8000).includes('\0') ? null : t; };
const serviceOf = (file) => { const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''; return dir.replace(/(^|\/)(src\/main\/resources|config)(\/config)?$/, ''); };
const profileOf = (file) => SETTINGS.exec(baseName(file))?.[1] || '';

// The changesets of one file as it was in a commit → Map key → { id, author, does, line, source }
async function changesetsOf(file, text) {
  if (text === null) return new Map();
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'release-')), disk = path.join(tmp, baseName(file));
  try {
    await fs.promises.writeFile(disk, text, { mode: 0o600 });
    return new Map(readChangelog(disk).changes.filter((c) => c.disk === disk).map((c) => [JSON.stringify([c.id, c.author]), { id: c.id === 'raw' && c.author === 'includeAll' ? '' : c.id, author: c.author, does: c.does, line: c.line, runOnChange: c.runOnChange, source: c.source.replace(/\s+/g, ' ').trim() }]));
  } finally { await fs.promises.rm(tmp, { recursive: true, force: true }); }
}
// → Map key → { name, value, line, when: the profiles it's for }
function settingsIn(file, text) {
  const out = new Map(); if (text === null) return out;
  for (const doc of parseSettings(text, baseName(file))) { const when = conditionOf(doc); for (const [name, x] of doc) if (!/^spring\.(config\.activate|profiles)/.test(name)) out.set(`${when}\n${keyOf(name)}`, { name, value: x.value, line: x.line, when }); }
  return out;
}

async function needs(top, tip, commits, also, warnings) {
  const { foldOf, kindOf } = await import('../renderer/shared/storyfiles.js'), extra = fits(also), isSettings = (f) => (SETTINGS.test(baseName(f)) || ENV.test(baseName(f)) || (also.length > 0 && extra(f))) && foldOf(f) !== 'tests';
  const database = new Map(), settings = new Map(), reads = new Map(), failed = new Set();
  const attempt = async (file, work) => { try { return await work(); } catch (err) { if (!failed.has(file)) { failed.add(file); warnings.push(`${file} was not read: ${err.reason || String(err.message).split('\n')[0].slice(0, 200)}`); } return null; } };
  for (const c of commits) {
    const files = (await run(top, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', c.hash])).split('\0').filter(Boolean).slice(0, LIMITS.files);
    for (const f of files) {
      const code = JVM.test(f), set = isSettings(f), log = !set && CHANGELOG.test(f) && foldOf(f) === ''; if (foldOf(f) === 'tests' || !(code || set || log)) continue;
      const [now, was] = await Promise.all([textAt(top, c.hash, f), textAt(top, `${c.hash}^`, f)]); if (now === null) { for (const m of [database, settings, reads]) for (const [k, x] of m) if (x.file === f) m.delete(k); continue; }
      if (log && (/databaseChangeLog|liquibase\s+formatted/i.test(now) || (/\.sql$/i.test(f) && kindOf(f, []).kind === 'Database'))) await attempt(f, async () => {
        const before = await changesetsOf(f, was).catch(() => new Map());
        for (const [k, x] of await changesetsOf(f, now)) if (before.get(k)?.source !== x.source) database.set(`${f}\n${k}`, { ...x, key: k, file: f, commit: c.hash });
      });
      if (set) await attempt(f, () => { let before = new Map(); try { before = settingsIn(f, was); } catch { /* it couldn't be read before this commit */ } const after = settingsIn(f, now);
        for (const [k] of before) if (!after.has(k)) settings.delete(`${f}\n${k}`);
        for (const [k, x] of after) if (before.get(k)?.value !== x.value) settings.set(`${f}\n${k}`, { ...x, key: k, file: f, commit: c.hash }); });
      if (code) { const before = new Set(was === null ? [] : readCode(was).reads.map((r) => keyOf(r.name))), after = readCode(now).reads; for (const [k, x] of reads) if (x.file === f && !after.some((r) => keyOf(r.name) === x.key)) reads.delete(k);
        for (const r of after) if (!before.has(keyOf(r.name))) reads.set(`${f}\n${keyOf(r.name)}`, { ...r, key: keyOf(r.name), file: f, commit: c.hash }); }
    }
  }

  const out = { database: [], settings: [] }, inRelease = new Map();
  for (const x of database.values()) {
    if (!inRelease.has(x.file)) inRelease.set(x.file, await attempt(x.file, async () => changesetsOf(x.file, await textAt(top, tip, x.file))) || new Map());
    const there = inRelease.get(x.file).get(x.key);
    out.database.push({ id: x.id, author: x.author, does: x.does, file: x.file, line: x.line, commit: x.commit, state: !there ? 'missing' : there.source === x.source ? 'there' : 'differs', runOnChange: x.runOnChange });
  }

  // The settings files as they'd be with the missing commits picked
  const names = (await run(top, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', tip])).split('\0').filter((f) => f && isSettings(f)).slice(0, 300), have = new Map();
  for (const f of names) have.set(f, await attempt(f, async () => settingsIn(f, await textAt(top, tip, f))) || new Map());
  const hidden = (name, value) => isSecretName(name.replace(/\[\d+\]/g, '').split('.').pop()) || isSecretName(name.replace(/[.[\]\d]/g, '')) || redactText(`${name}=${value}`) !== `${name}=${value}` || redactText(value) !== value || /^(ENC\(.*\)|\{cipher\}.*)$/s.test(value);
  const merged = new Map([...have].map(([f, m]) => [f, new Map(m)]));
  for (const x of settings.values()) {
    const there = have.get(x.file)?.get(x.key), secret = hidden(x.name, x.value) || (!!there && hidden(x.name, there.value));
    out.settings.push({ name: x.name, file: x.file, line: x.line, when: x.when, commit: x.commit, hidden: secret, state: !there ? 'missing' : there.value === x.value ? 'there' : 'differs', ...(!secret && { value: x.value.slice(0, LIMITS.value), ...(there && { release: there.value.slice(0, LIMITS.value) }) }) });
    if (!merged.has(x.file)) merged.set(x.file, new Map()); merged.get(x.file).set(x.key, x);
  }
  // Which files have a value for a setting, of the program that the file belongs to
  const filesFor = (file) => { const mine = [...merged.keys()].filter((f) => { const s = serviceOf(f); return !s || file === s || file.startsWith(`${s}/`); }); return mine.length ? mine : [...merged.keys()]; };
  const loose = (k) => k.replace(/[.[\]]/g, '');
  function valueFor(key, file) { // → '' no value, 'all', or the profiles that have none
    const files = filesFor(file), holds = (f) => [...merged.get(f).values()].filter((x) => { const k = keyOf(x.name); return k === key || k.startsWith(`${key}[`) || loose(k) === loose(key); });
    const got = files.flatMap((f) => holds(f).map((x) => ({ profile: profileOf(f), when: x.when }))); if (!got.length) return ''; if (got.some((x) => !x.profile && !x.when)) return 'all';
    const lacking = [...new Set(files.map(profileOf).filter(Boolean))].filter((p) => !got.some((x) => x.profile === p || x.when)); return lacking.length ? lacking : 'all';
  }
  const seen = new Set(), missing = (name, place, need) => {
    const key = keyOf(name); if (seen.has(key)) return; const v = valueFor(key, place.file); if (v === 'all') return; seen.add(key);
    out.settings.push({ name, file: '', line: 0, when: '', commit: place.commit, read: { file: place.file, line: place.line }, hidden: false, state: /^[A-Z][A-Z0-9_]*$/.test(name) ? 'outside' : v ? 'some' : need === 'start' ? 'none' : 'empty', lacking: v || [] });
  };
  for (const r of reads.values()) if (r.fallback === null && r.need) missing(r.name, r, r.need);
  for (const x of settings.values()) for (const p of placeholders(x.value)) if (p.fallback === null && !p.inner && p.name && !IGNORED.test(p.name)) missing(p.name, x, 'start');
  const first = ['none', 'some', 'outside', 'empty', 'missing', 'differs', 'there'], place = (x) => first.indexOf(x.state); out.settings.sort((x, y) => place(x) - place(y)); out.database.sort((x, y) => (x.state === 'there') - (y.state === 'there'));
  return out;
}

// What a cherry-pick has that the original hasn't, and the other way round. → { files: [{ file, main, release }], more }
async function lines({ folder, a, b }) {
  const top = await topOf(folder), [x, y] = [a, b].map((name) => refArg({ kind: 'commit', name })), p = await patchesOf(top, [x, y]); let left = LIMITS.lines, more = false;
  const cut = (l) => { const out = l.slice(0, left).map((s) => s.slice(0, 1000)); more ||= out.length < l.length; left -= out.length; return out; };
  return { files: differing(p.get(x)?.text || '', p.get(y)?.text || '').map((f) => ({ file: f.file, main: cut(f.main), release: cut(f.release) })).filter((f) => f.main.length || f.release.length), more };
}

const OPS = { refs: refsOf, check, lines };
async function releaseCheck({ op, ...args } = {}) {
  try { if (!Object.hasOwn(OPS, op)) throw new Error('Unknown request'); if (!args.folder) throw new Error('Choose a code folder first'); return { ok: true, ...await OPS[op](args) }; } catch (err) { return { ok: false, error: err.message }; }
}
const register = (ipcMain) => ipcMain.handle('release-check', (_e, args) => releaseCheck(args || {}));

module.exports = { releaseCheck, register };
