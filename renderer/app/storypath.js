// From a Rally ticket to its merge request, in four steps on the ticket's page: branch, tests, acceptance criteria (storycheck.js), merge
// request. Doing is actions/storypath.js, drawing views/storypath.js. The steps can be taken in any order; none locks another.
//
// Project.storyPath: { tests: { pipeline: id } | { command } | null (what to run), branches: { ticket: branchKey } (picked by hand) }
// Path: { step: the open one, '' = the first that isn't done, name: typed name for the branch | null, from: where it starts, busy: what is going on, error,
//         info: { key, from, to (the commits compared), commits, more, behind } | null (what the branch has that main hasn't), tests: Tests | null, log: its output shows,
//         cover: Coverage of the branch's changes (coverage.js) | null,
//         place: { url, path } of the project in GitLab | null | undefined (not read), mr: merge request | null | undefined, target: branch to merge into }
// Tests: { pipelineId, run (pipelines.js), state, message, hash: the commit they ran on, dirty: files that weren't committed then }
import { DB, currentProject } from './store.js';
import { branchKey, checkOf, sidesFor, working } from './storycheck.js';
import { codeFolderFor, names, rally } from './rally.js';
import { testCounts } from './pipelines.js';

export const STEPS = ['branch', 'tests', 'check', 'merge'];
const all = new Map(); // one for each ticket and folder, for the session
export function pathOf(folder, id) {
  const key = `${folder}\n${id}`;
  if (!all.has(key)) all.set(key, { cover: null, step: '', name: null, from: '', busy: '', error: '', info: null, tests: null, log: false, place: undefined, mr: undefined, target: '' });
  return all.get(key);
}

// ---- the branch
// The one picked for the ticket, else the one that names it. What is merely checked out isn't taken for it.
export function branchFor(sides, id, picked = '') {
  return sides.branches.find((b) => branchKey(b) === picked) || (sides.likely && names(sides.likely.name, id) ? sides.likely : null);
}
// A remote's branch without the remote: origin/main → main
export const onServer = (name, remotes) => { const r = remotes.find((x) => name.startsWith(`${x}/`)); return r ? name.slice(r.length + 1) : name; };
const shortOf = (b, remotes) => (b.kind === 'remote' ? onServer(b.name, remotes) : b.name);
// Where a new branch can start → [{ key, label, ref, fetch }], the best first
export function startsFor(refs, main) {
  if (!main) return [];
  const name = shortOf(main, refs.remotes), away = refs.remote.find((b) => onServer(b.name, refs.remotes) === name), local = refs.local.find((b) => b.name === name), now = refs.local.find((b) => b.current);
  return [away && { key: 'server', label: `${name}, as on the server`, ref: { kind: 'remote', name: away.name }, fetch: true }, local && { key: 'local', label: `${name}, as on this computer`, ref: { kind: 'local', name }, fetch: false },
    now && now.name !== name && { key: 'here', label: `${now.name}, where you are now`, ref: { kind: 'local', name: now.name }, fetch: false }].filter(Boolean);
}
// A branch's own name, and how far it is pushed → { name, pushed, ahead: commits not pushed (0 when none of it is), behind }
export function pushedState(branch, refs) {
  if (branch.kind === 'remote') return { name: shortOf(branch, refs.remotes), pushed: true, ahead: 0, behind: 0 };
  const b = refs.local.find((x) => x.name === branch.name), same = b && !b.gone && refs.remotes.some((r) => b.upstream === `${r}/${b.name}`);
  return { name: branch.name, pushed: !!same && !b.ahead, ahead: same ? b.ahead : 0, behind: same ? b.behind : 0 };
}
// The branches a merge request can go into, by their names on the server
export const targetsFor = (refs, own) => [...new Set(refs.remote.map((b) => onServer(b.name, refs.remotes)))].filter((n) => n !== own && n !== 'HEAD');

const projectFor = (folder) => (currentProject()?.codeFolder === folder ? currentProject() : DB.projects.find((p) => p.codeFolder === folder)) || null;

// The open ticket's path, with its branch as the repository has it now; null while that isn't read
export function pathNow() {
  const o = rally.open, folder = codeFolderFor(); if (!o?.item || !folder || !o.refs || o.folder !== folder) return null;
  const p = projectFor(folder); if (!p) return null;
  const at = pathOf(folder, o.id), ch = checkOf(folder, o.id), sides = sidesFor(o.refs, o.id), branch = branchFor(sides, o.id, p.storyPath.branches[o.id]);
  // The check is about the same branch.
  const key = branch ? branchKey(branch) : ''; if (ch.branch !== key && !working(ch)) { ch.branch = key; ch.off.clear(); ch.key = ''; ch.files = null; }
  return { o, folder, p, at, ch, sides, branch };
}
export const targetOf = ({ at, sides, o }) => at.target || (sides.main && onServer(sides.main.name, sides.main.kind === 'remote' ? o.refs.remotes : [])) || targetsFor(o.refs, '')[0] || 'main';

// ---- the tests
const SOURCE = /^(java|kts?|groovy|scala|[cm]?[jt]sx?|py|go|rs|cs|rb|php|xml|gradle|ya?ml)$/i;
// Which tests failed, from the output of Maven, Gradle, Jest, Vitest, pytest or node:test, or a pipeline's requests → [{ name, why, line: what says where it is, or '' }]
export function failedTests(lines) {
  const out = [], seen = new Set(), texts = lines.map((l) => l.text.replace(/\x1b\[[0-9;]*m/g, ''));
  const add = (name, why, line = '') => { if (!seen.has(name)) { seen.add(name); out.push({ name, why: String(why || '').trim().slice(0, 300), line }); } };
  const after = (i) => texts.slice(i + 1, i + 5).find((t) => t.trim()) || '';
  texts.forEach((t, i) => {
    let m = /^\s*(?:\[ERROR\]\s+)([A-Za-z_$][\w$]*)\.([\w$]+)(?:\([^)]*\))?:(\d+)(?:->\S+)?\s+(?:»\s*)?(.*)$/.exec(t);
    if (m) { if (!SOURCE.test(m[2])) add(`${m[1]}.${m[2]}`, m[4], t); return; }
    m = /^(\S+)(?: > .+)? > (.+?)(?:\(\))? FAILED$/.exec(t); if (m) { add(`${m[1].split('.').pop()}.${m[2]}`, after(i), t); return; }
    m = /^FAILED (\S+?)::(\S+)(?: - (.*))?$/.exec(t); if (m) { add(m[2].replace(/::/g, '.'), m[3], `${m[1]}:1`); return; }
    m = /^\s*(?:● (.+ › .+)|✖ (.+) \([\d.]+m?s\)|✗ (.+))$/.exec(t); if (m) add((m[1] || m[2] || m[3]).trim(), after(i));
  });
  return out;
}
// All tests its steps ran, together → { total, failed } | null
export function countsOf(run) {
  const list = run.steps.filter((s) => ['tests', 'script'].includes(s.kind)).map((s) => testCounts(s.lines || [])).filter(Boolean);
  return list.length ? list.reduce((a, b) => ({ total: a.total + b.total, failed: a.failed + b.failed })) : null;
}
export const failedStep = (run) => run.steps.find((s) => s.state === 'failed') || null;
export const isStale = (tests, branch) => tests.state !== 'running' && tests.hash !== branch.hash;
const some = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
export function testsLine(tests) {
  const n = countsOf(tests.run);
  if (tests.state === 'passed') return n?.total ? `${n.total} passed` : 'Passed';
  if (tests.state === 'stopped') return 'Stopped';
  return n?.failed ? `${n.failed} of ${n.total} failed` : 'Failed';
}
// For the description Claude writes: only what is sure, on the branch as it is now
export function testsFact(tests, branch) {
  if (!tests || tests.state === 'running' || tests.state === 'stopped' || isStale(tests, branch) || tests.dirty) return '';
  const n = countsOf(tests.run);
  if (tests.state === 'passed') return n?.total ? `${some(n.total, 'test')} ran on the latest commit, and all passed.` : `"${tests.run.name}" passed on the latest commit.`;
  return n?.failed ? `${n.failed} of ${some(n.total, 'test')} failed on the latest commit.` : `"${tests.run.name}" failed on the latest commit.`;
}

// ---- the merge request
// Without Claude: the ticket and the commits
export const plainDraft = (item, commits) => ({ title: `${item.id} ${item.name}`.slice(0, 250), text: `${commits.length ? `## Changes\n\n${commits.slice(0, 50).map((c) => `- ${c.subject}`).join('\n')}\n\n` : ''}Rally: [${item.id}](${item.url})\n` });
// GitLab's own page for a new merge request, filled in. A link can only be so long: cut says that the description isn't in it.
export function newMrUrl({ url, path }, { from, to, title, text }, most = 8000) {
  const make = (more) => `${url.replace(/\/$/, '')}/${path.split('/').map(encodeURIComponent).join('/')}/-/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': from, 'merge_request[target_branch]': to, 'merge_request[title]': title, ...more }).toString().replace(/\+/g, '%20')}`; // not +, which some openers of links write as %2B
  const whole = make({ 'merge_request[description]': text });
  return whole.length <= most ? { url: whole, cut: false } : { url: make({}), cut: true };
}
