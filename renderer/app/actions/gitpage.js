// The Git page (views/gitpage.js): every button and menu runs one operation of main/gitrepo.js, which answers with the
// repository's new state. While the page is in front it also checks for changes made elsewhere (an editor, a terminal).
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentProject, viewOpen } from '../store.js';
import { showing, pageKey } from '../groups.js';
import { gitPage, conflicted, unstagedFiles, stagedFiles, currentBranch, pathsOf, pickedIn, openElsewhere } from '../gitpage.js';
import { parsePatch, buildPatch } from '../gitpatch.js';
import { renderPage, renderStatusBar, forgetBranch, pageEl } from '../views/index.js';
import { gitMainHtml, isOpenIn } from '../views/gitpage.js';
import { renderActivityBar } from '../views/activity.js';
import { keepingPlace } from '../views/keep.js';
import { scrollable, scrollActions, toggleScroll } from '../autoscroll.js';
import { arriveAt, stepChange } from '../diffnav.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { joinPath, relPath } from '../../shared/paths.js';
import { openFile } from './files.js';
import { setPage, closeTabs } from './core.js';
import { noteBranch } from '../copies.js';
import { loadCopies, switchCopy, newWorktree, copyActions, copyMenu } from './copies.js';
import { loadRepo } from './git.js';
import { stepVersionDiff } from './localhistory.js';
import { compareSides, branchesMoved, stepBranchDiff } from './branches.js';
import { stepStoryDiff } from './stories.js';
import { stepGitlabDiff } from './gitlab.js';

const POLL_MS = 4000, COPIES_MS = 30000;
const folderNow = () => currentProject()?.codeFolder || '';
const page = () => gitPage(folderNow());
const api = (op, opts = {}) => window.electronAPI.gitRepo(op, { folder: folderNow(), ...opts });
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// The page and the sidebar's source control view, whichever are on screen, keeping scroll positions and the caret.
export function rerenderGit() {
  renderActivityBar();
  const el = pageEl('git');
  if (el) keepingPlace(el, () => renderPage('git')); else renderPage('git');
}
// Only the open file changed: the middle of the page, and which rows are marked. Drawing the lists of branches and
// files again at every click is slow in a big repository.
function redrawDiff() {
  const pg = page(), el = pageEl('git'), main = el?.querySelector('.gp-main');
  if (!main || !showing('git') || !pg.overview) { rerenderGit(); return; }
  keepingPlace(main, () => { main.innerHTML = gitMainHtml(pg); });
  for (const root of [el, viewOpen('git') && document.getElementById('other-view')]) {
    for (const row of root ? root.querySelectorAll('.gp-file') : []) row.classList.toggle('active', isOpenIn(pg, row.dataset.file, row.dataset.area));
  }
}
const onScreen = () => showing('git') || viewOpen('git');
// Something chosen in the sidebar shows on the page.
const toFront = () => { if (!showing('git')) setPage('git'); };

// ---- loading
const refsKey = (o) => JSON.stringify([o.head, o.branch, o.local, o.remote, o.tags]);

async function loadLog(pg) {
  const asked = pg.logAsked = {};
  const r = await api('log', { folder: pg.folder, scope: pg.scope, limit: pg.limit, query: pg.query, file: pg.file });
  if (pg.logAsked !== asked) return;
  if (r.ok) pg.log = { commits: r.commits, more: r.more, connected: r.connected };
  else { pg.log ||= { commits: [], more: false, connected: true }; pg.error = r.error; }
  rerenderGit();
}

// Takes in a new overview; reloads the graph if a branch moved, and the open diff if it's of the working tree.
async function take(pg, o) {
  const before = pg.overview && refsKey(pg.overview);
  const { ok, ...overview } = o;
  pg.overview = overview;
  noteBranch(overview);
  // The open file may have moved between staged and not staged, or be done with.
  const d = pg.diff;
  if (d && d.area !== 'commit') {
    const f = overview.files.find((x) => x.path === d.file);
    const has = f && { staged: f.staged, untracked: f.untracked, unstaged: f.conflict || (f.unstaged && !f.untracked) };
    if (!has) pg.diff = null;
    else if (!has[d.area]) Object.assign(d, { area: ['unstaged', 'untracked', 'staged'].find((a) => has[a]), from: f.from || '', patch: null, text: null });
    if (pg.diff) d.conflict = f.conflict;
  }
  rerenderGit();
  await Promise.all([before !== refsKey(overview) || !pg.log ? loadLog(pg) : null, pg.diff && pg.diff.area !== 'commit' ? loadDiff(pg) : null]);
}

async function refresh({ quiet = false } = {}) {
  const pg = page(); if (!pg.folder || pg.busy) return;
  if (!quiet || !pg.copies) loadCopies(pg);
  const asked = pg.asked = {};
  const o = await api('overview', { folder: pg.folder });
  if (pg.asked !== asked || pg.busy) return;
  if (!o.ok) { if (!quiet) { pg.error = o.error; pg.overview = null; rerenderGit(); } return; }
  if (!quiet) pg.error = '';
  const { ok, ...now } = o;
  if (quiet && JSON.stringify(now) === JSON.stringify(pg.overview)) { if (pg.diff && pg.diff.area !== 'commit') await loadDiff(pg); return; }
  await take(pg, o);
  branchesMoved();
}

async function loadDiff(pg) {
  const d = pg.diff; if (!d) return;
  const area = d.area;
  const r = await api('fileDiff', { folder: pg.folder, file: d.file, from: d.from, area, hash: d.hash });
  if (pg.diff !== d || d.area !== area) return;
  if (r.ok && r.text === d.text) return;
  pg.picked.clear();
  if (r.ok) Object.assign(d, { text: r.text, patch: parsePatch(r.text), truncated: r.truncated, error: '' });
  else Object.assign(d, { text: null, patch: null, error: r.error });
  redrawDiff();
  arriveAt(diffEl(), d);
}
const diffEl = () => pageEl('git')?.querySelector('.gp-diff');
// The files of the list the open diff is from.
const filesBeside = (pg) => ({ commit: pg.commit?.files, staged: stagedFiles(pg.overview) }[pg.diff.area] || unstagedFiles(pg.overview));
function openDiff(pg, f, area, start = 'first') {
  pg.picked.clear();
  pg.diff = { file: f.path, area, from: (area === 'commit' || area === 'staged') && f.from ? f.from : '', hash: area === 'commit' ? f.hash || pg.commit.hash : '', conflict: !!f.conflict, patch: null, text: null, truncated: false, error: '', start };
  toFront(); redrawDiff(); return loadDiff(pg);
}
// → whether there is another file in that direction
function stepFile(by, start) {
  const pg = page(), files = filesBeside(pg), f = files[files.findIndex((x) => x.path === pg.diff.file) + by]; if (!f) return false;
  openDiff(pg, f, ['commit', 'staged'].includes(pg.diff.area) ? pg.diff.area : f.untracked ? 'untracked' : 'unstaged', start);
  return true;
}
export function stepDiff(by) {
  if (S.page === 'branches') { stepBranchDiff(by); return; }
  if (S.page === 'stories') { stepStoryDiff(by); return; }
  if (S.page === 'gitlab') { stepGitlabDiff(by); return; }
  if (S.page === 'versions') { stepVersionDiff(by); return; }
  const pg = page(), el = diffEl(); if (!pg.diff || !el) return;
  if (!stepChange(el, pg.diff, by)) stepFile(by, by > 0 ? 'first' : 'last');
}
scrollable('diff', { find: diffEl, next: () => stepFile(1), showing: () => { const d = page().diff; return d && (d.patch || d.error) ? d.file + d.area : null; } });

async function selectCommit(pg, hash) {
  pg.sel = hash; pg.commit = null;
  if (pg.diff && (hash === 'wip') === (pg.diff.area === 'commit')) pg.diff = null;
  rerenderGit();
  if (hash === 'wip') return;
  const r = await api('commitDetail', { folder: pg.folder, hash, stash: !!pg.overview?.stashes.some((s) => s.hash === hash) });
  if (pg.sel !== hash) return;
  pg.commit = r.ok ? r.commit : { error: r.error };
  rerenderGit();
}

// Runs one operation. → its result, or null if it failed (shown at the top of the page) or another is still running.
async function run(label, op, opts = {}, { done = '', undo = null } = {}) {
  const pg = page(); if (pg.busy) return null;
  pg.busy = label; pg.error = ''; rerenderGit();
  let r;
  try { r = await api(op, { folder: pg.folder, ...opts }); } catch (err) { r = { ok: false, error: err.message }; }
  pg.busy = '';
  forgetBranch(pg.folder); renderStatusBar(); loadRepo({ force: true });
  if (!r.ok) {
    // It may have got part of the way: show where things stand, then what went wrong.
    const o = await api('overview', { folder: pg.folder });
    pg.error = `${label} failed: ${r.error}`;
    if (o.ok) await take(pg, o); else rerenderGit();
    return null;
  }
  const { conflicts, backup, restored, trashed, pushedTo, ...overview } = r;
  if (conflicts) { pg.sel = 'wip'; pg.diff = null; notify(`${label}: ${plural(conflicted(r).length, 'file')} with conflicts to settle`, 'error', 9000); }
  else if (done) notify(typeof done === 'function' ? done(r) : done, 'info', undo ? 9000 : 4000, undo && { label: 'Undo', run: () => undo(r) });
  await take(pg, overview);
  branchesMoved();
  return r;
}

// The page as it is now, for work that isn't one of the page's own operations (actions/copies.js).
export const gitNow = page;
export const sideHere = () => here(page().overview);

const confirm = (title, hint, ok, onOk) => openModal({ title, hint, ok, cancel: true, fields: [], onOk });

// ---- files
const fileIn = (path, area) => (area === 'commit' ? page().commit?.files : page().overview?.files)?.find((f) => f.path === path);
const rowData = (el) => el.closest('[data-file]')?.dataset || {};

function discardFiles(files) {
  const fresh = files.filter((f) => f.untracked).length, edited = files.length - fresh;
  const what = [edited && `${plural(edited, 'file')} ${edited === 1 ? 'goes' : 'go'} back to the last staged or committed version`, fresh && `${plural(fresh, 'new file')} ${fresh === 1 ? 'goes' : 'go'} to the trash`].filter(Boolean).join(', and ');
  confirm(files.length === 1 ? `Discard changes to ${files[0].path}?` : `Discard changes to ${files.length} files?`, `${what}.`, 'Discard', () =>
    run('Discard', 'discard', { paths: files.map((f) => f.path) }, { done: (r) => `Discarded changes to ${plural(files.length, 'file')}${r.trashed.length ? ' (new files are in the trash)' : ''}`,
      undo: edited ? (r) => run('Undo discard', 'undoDiscard', { backup: r.backup, paths: r.restored }) : null }));
}
// file: from the top of the repository, or with full its whole path
export async function showFileHistory(file, { full = false } = {}) {
  const pg = page();
  if (full) {
    if (!pg.overview) await refresh();
    const rel = pg.overview && relPath(pg.overview.repo, file);
    if (!rel || rel === file) { notify('This file isn\'t in the project\'s repository', 'error'); return; }
    file = rel;
  }
  Object.assign(pg, { file, query: '', diff: null, log: null });
  toFront(); rerenderGit(); await loadLog(pg);
}

function fileMenu({ file, area }, at) {
  const f = fileIn(file, area); if (!f) return;
  const off = !!page().busy;
  openMenu([{ head: file.split('/').pop() },
    ...(area === 'staged' ? [{ label: 'Unstage', disabled: off, run: () => run('Unstage', 'unstage', { paths: pathsOf(f) }) }]
      : area !== 'commit' && !f.conflict ? [{ label: 'Stage', disabled: off, run: () => run('Stage', 'stage', { paths: [file] }) }, { label: 'Discard changes…', danger: true, disabled: off, run: () => discardFiles([f]) }] : []),
    { label: 'Open the file', disabled: f.status === 'D' || f.y === 'D', run: () => openFile(joinPath(page().overview.repo, file)) },
    { label: 'File history', disabled: area === 'untracked', run: () => showFileHistory(file) },
    { label: 'Copy path', run: () => { copyText(file); notify('Path copied', 'info', 2000); } }], at);
}

function conflictMenu({ file }, at) {
  const o = page().overview, rebasing = o.operation === 'rebase';
  // While rebasing, git's "ours" is the branch being rebased onto.
  const side = (s) => () => run('Resolve', 'takeSide', { file, side: s }, { done: `${file} resolved` });
  openMenu([{ head: 'Resolve this file' },
    { label: rebasing ? "Take the other branch's version" : 'Take our version', hint: rebasing ? 'what you rebase onto' : 'current branch', run: side('ours') },
    { label: rebasing ? 'Take your version' : 'Take their version', hint: rebasing ? 'the commit being moved' : 'coming in', run: side('theirs') },
    { label: 'Open it to edit', run: () => openFile(joinPath(page().overview.repo, file)) },
    { label: 'Mark as resolved', hint: 'after editing it', run: () => markResolved(file) }], at);
}
async function markResolved(file) {
  const d = await api('fileDiff', { file, area: 'unstaged' });
  const go = () => run('Resolve', 'stage', { paths: [file] }, { done: `${file} resolved` });
  if (d.ok && /^[ +-]{1,2}(<{7}|>{7}) /m.test(d.text)) return confirm(`${file} still has conflict markers`, 'Lines like <<<<<<< and >>>>>>> are still in the file.', 'Mark as resolved anyway', go);
  return go();
}

// ---- parts of a file
function applyHunk(index, action, label) {
  const pg = page(), d = pg.diff; if (!d?.patch) return null;
  const patch = buildPatch(d.patch, index, { picked: pickedIn(pg, index), reverse: action !== 'stage' });
  return run(label, 'applyPatch', { patch, action }, action === 'discard' ? { done: 'Discarded', undo: () => run('Undo discard', 'applyPatch', { patch, action: 'undiscard' }) } : {});
}

// ---- branches, tags, commits, stashes
// What's checked out, as a side to compare.
const here = (o) => ({ folder: page().folder, ...(o.detached ? { kind: 'commit', name: o.head } : { kind: 'local', name: o.branch }) });
const refOf = (d) => ({ kind: d.kind, name: d.name });
const refHash = (d) => { const o = page().overview; return (d.kind === 'local' ? o.local : d.kind === 'remote' ? o.remote : o.tags).find((b) => b.name === d.name)?.hash; };
const switchTo = (ref) => run('Switch', 'switchTo', { ref }, { done: (r) => (r.detached ? `At ${r.head.slice(0, 7)}, on no branch` : `On ${r.branch}`) });

export function newBranch(from = null, label = '', name = '', after = null) {
  openModal({ title: 'New branch', ok: 'Create', hint: label ? `Starts from ${label}.` : 'Starts from where you are now.', fields: [{ key: 'name', label: 'Name', value: name },
    { key: 'checkout', label: 'Afterwards', type: 'select', value: 'yes', options: [{ value: 'yes', label: 'Switch to it' }, { value: 'no', label: 'Stay on the current branch' }] }],
  onOk: (v) => { if (v.name.trim()) run('New branch', 'createBranch', { name: v.name.trim(), from, checkout: v.checkout === 'yes' }, { done: `Created ${v.name.trim()}` })?.then?.(after); } });
}
function newTag(hash) {
  openModal({ title: `Tag ${hash.slice(0, 7)}`, ok: 'Create tag', fields: [{ key: 'name', label: 'Name' }, { key: 'message', label: 'Message (optional)' }],
    onOk: (v) => { if (v.name.trim()) run('Tag', 'createTag', { hash, name: v.name.trim(), message: v.message }, { done: `Tagged ${v.name.trim()}` }); } });
}
function deleteBranch(d) {
  const hash = refHash(d), restore = () => run('Restore branch', 'createBranch', { name: d.name, from: { kind: 'commit', name: hash }, checkout: false });
  const b = page().overview.local.find((x) => x.name === d.name);
  const go = (force) => run('Delete branch', 'deleteRef', { ref: refOf(d), force }, { done: `Deleted ${d.name}`, undo: restore });
  confirm(`Delete the branch ${d.name}?`, `Only this computer's copy${b?.upstream && !b.gone ? `: ${b.upstream} stays` : ''}. Commits that are on no other branch go with it.`, 'Delete', () => go(true));
}

function refMenu(d, at) {
  const o = page().overview, ref = refOf(d), hash = refHash(d), current = d.kind === 'local' && o.branch === d.name, on = o.detached ? 'here' : o.branch, off = !!page().busy || !!o.operation;
  const elsewhere = d.kind === 'local' && openElsewhere(page(), d.name);
  const items = [{ head: d.name },
    elsewhere ? { label: 'Go to its worktree', hint: elsewhere.name, disabled: !!page().busy, run: () => switchCopy(elsewhere.path) }
      : { label: d.kind === 'tag' ? 'Check out this tag' : 'Switch to it', disabled: current || off, run: () => switchTo(ref) },
    { label: 'New branch from here…', disabled: off, run: () => newBranch(ref, d.name) },
    { label: 'Open in a new worktree…', disabled: current || !!elsewhere || !!page().busy, run: () => newWorktree({ ref }) }];
  if (!current) items.push({ label: `Compare with ${on === 'here' ? 'what is checked out' : on}`, run: () => compareSides(here(o), { folder: page().folder, ...ref }) }, { sep: true },
    { label: `Merge into ${on}`, disabled: off, run: () => run('Merge', 'merge', { ref }, { done: `Merged ${d.name}` }) },
    { label: `Rebase ${on} onto it…`, disabled: off || o.detached, run: () => confirm(`Rebase ${o.branch} onto ${d.name}?`, `The commits of ${o.branch} are written again on top of ${d.name}. If ${o.branch} is already pushed, it needs a force push afterwards.`, 'Rebase', () => run('Rebase', 'rebase', { ref }, { done: `Rebased onto ${d.name}` })) });
  items.push({ sep: true });
  if (d.kind === 'local') items.push({ label: 'Push', disabled: off || !o.remotes.length, run: () => push(d.name) },
    { label: 'Rename…', disabled: off, run: () => openModal({ title: `Rename ${d.name}`, ok: 'Rename', fields: [{ key: 'to', label: 'New name', value: d.name }], onOk: (v) => { if (v.to.trim() && v.to.trim() !== d.name) run('Rename', 'renameBranch', { name: d.name, to: v.to.trim() }); } }) },
    { label: 'Delete…', danger: true, disabled: current || !!elsewhere || off, run: () => deleteBranch(d) });
  if (d.kind === 'remote') items.push({ label: 'Delete from the remote…', danger: true, disabled: off, run: () => confirm(`Delete ${d.name} from the remote?`, 'Everyone who uses the remote loses this branch.', 'Delete', () => run('Delete branch', 'deleteRef', { ref }, { done: `Deleted ${d.name}` })) });
  if (d.kind === 'tag') items.push({ label: 'Push tag', disabled: off || !o.remotes.length, run: () => run('Push tag', 'pushTag', { name: d.name }, { done: (r) => `Pushed ${d.name} to ${r.pushedTo}` }) },
    { label: 'Delete tag…', danger: true, disabled: off, run: () => confirm(`Delete the tag ${d.name}?`, "Only this computer's copy: a pushed tag stays on the remote.", 'Delete', () => run('Delete tag', 'deleteRef', { ref }, { done: `Deleted ${d.name}` })) });
  items.push({ label: 'Copy name', run: () => copyText(d.name) }, { label: 'Copy commit id', run: () => copyText(hash) });
  openMenu(items, at);
}

function resetTo(hash, mode) {
  const o = page().overview, was = o.head, changes = o.files.filter((f) => !f.untracked).length;
  const undo = () => run('Undo reset', 'reset', { hash: was, mode: mode === 'hard' ? 'hard' : mode }, { done: `Back at ${was.slice(0, 7)}` });
  const go = () => run('Reset', 'reset', { hash, mode }, { done: `${o.detached ? 'HEAD' : o.branch} is now at ${hash.slice(0, 7)}`, undo });
  if (mode !== 'hard') return go();
  return confirm(`Reset ${o.detached ? 'HEAD' : o.branch} to ${hash.slice(0, 7)} and discard changes?`, `${changes ? `${plural(changes, 'file')} with uncommitted changes will be lost for good. ` : ''}Later commits leave this branch.`, 'Reset and discard', go);
}

function commitMenu(hash, at) {
  const o = page().overview, off = !!page().busy || !!o.operation, on = o.detached ? 'HEAD' : o.branch, short = hash.slice(0, 7), here = hash === o.head;
  openMenu([{ head: short },
    { label: 'New branch from here…', disabled: off, run: () => newBranch({ kind: 'commit', name: hash }, short) },
    { label: 'New worktree from here…', disabled: !!page().busy, run: () => newWorktree({ from: { kind: 'commit', name: hash }, label: short }) },
    { label: 'Tag this commit…', disabled: off, run: () => newTag(hash) },
    { label: 'Check out this commit', hint: 'on no branch', disabled: off, run: () => switchTo({ kind: 'commit', name: hash }) },
    { sep: true },
    { label: `Cherry-pick onto ${on}`, disabled: off || here, run: () => run('Cherry-pick', 'pick', { hash, kind: 'cherry-pick' }, { done: `Copied ${short} onto ${on}` }) },
    { label: 'Revert', hint: 'a new commit that undoes it', disabled: off, run: () => run('Revert', 'pick', { hash, kind: 'revert' }, { done: `Reverted ${short}` }) },
    { sep: true }, { head: `Reset ${on} to here` },
    { label: 'Keep changes staged', hint: 'soft', disabled: off || here, run: () => resetTo(hash, 'soft') },
    { label: 'Keep changes, not staged', hint: 'mixed', disabled: off || here, run: () => resetTo(hash, 'mixed') },
    { label: 'Discard changes…', hint: 'hard', danger: true, disabled: off, run: () => resetTo(hash, 'hard') },
    { sep: true },
    { label: 'Copy commit id', run: () => { copyText(hash); notify('Commit id copied', 'info', 2000); } }], at);
}

function stashMenu(hash, at) {
  const s = page().overview.stashes.find((x) => x.hash === hash), off = !!page().busy; if (!s) return;
  const use = (label, step, extra) => { if (step !== 'apply' && page().sel === hash) selectCommit(page(), 'wip'); return run(label, 'stashUse', { hash, step }, extra); };
  openMenu([{ head: s.message },
    { label: 'Apply and remove it', hint: 'pop', disabled: off, run: () => use('Apply stash', 'pop', { done: 'Stash applied' }) },
    { label: 'Apply and keep it', disabled: off, run: () => use('Apply stash', 'apply', { done: 'Stash applied' }) },
    { label: 'Delete', danger: true, disabled: off, run: () => use('Delete stash', 'drop', { done: 'Stash deleted', undo: () => run('Restore stash', 'stashRestore', { hash, message: s.message }) }) }], at);
}

const push = (branch, force = false) => run(force ? 'Force push' : 'Push', 'push', { branch, force }, { done: (r) => `Pushed to ${r.pushedTo}` });
const pull = (mode) => run('Pull', 'pull', { mode }, { done: 'Pulled' });

async function commitNow() {
  const pg = page(), o = pg.overview;
  if (!pg.message.trim() || (!stagedFiles(o).length && !pg.amend) || conflicted(o).length || o.operation) return;
  const amend = pg.amend;
  const r = await run(amend ? 'Amend' : 'Commit', 'commit', { message: pg.message, amend }, { done: (x) => `${amend ? 'Amended' : 'Committed'} ${x.head.slice(0, 7)}` });
  if (r) { pg.message = ''; pg.amend = false; rerenderGit(); }
}

// ---- what the page's buttons do
const MENUS = {
  copy: (d, at) => copyMenu(d.path, at),
  ref: (d, at) => refMenu(d, at),
  stash: (d, at) => stashMenu(d.hash, at),
  commit: (d, at) => commitMenu(d.hash, at),
  file: (d, at) => (fileIn(d.file, d.area)?.conflict && d.area !== 'commit' ? conflictMenu(d, at) : fileMenu(d, at)),
};
const open = () => { setPage('git'); return refreshGit(); };
// Reads the repository again if there is one (a project was chosen, the page or the sidebar's view opened).
// Files changed on disk: the overview follows, unless something is under way or an error is there to be read.
export const gitMoved = () => (folderNow() && !page().busy && !page().error ? refresh({ quiet: true }) : null);
export const refreshGit = () => (folderNow() ? refresh() : null);

export const gitPageActions = {
  ...copyActions, ...scrollActions,
  'diff-step'(d, el) { const { page: on } = el.closest('.page-panel').dataset; if (on === 'branches') stepBranchDiff(+d.step); else if (on === 'stories') stepStoryDiff(+d.step); else if (on === 'gitlab') stepGitlabDiff(+d.step); else if (on === 'versions') stepVersionDiff(+d.step); else stepDiff(+d.step); },
  'open-git-page': open,
  'git-page-toggle'() { if (showing('git')) closeTabs([pageKey('git')]); else open(); },
  async 'gp-folder'() {
    const p = currentProject(), folder = await window.electronAPI.pickFolder(); if (!p || !folder) return;
    p.codeFolder = folder; saveDB(); renderStatusBar(); rerenderGit(); refresh();
  },
  async 'gp-init'() { await run('Create repository', 'init', {}, { done: 'Repository created' }); },
  'gp-refresh'() { loadCopies(page(), { search: true }); return refresh(); },
  'gp-error-close'() { page().error = ''; rerenderGit(); },
  'gp-section'(d) { const c = page().closed; if (!c.delete(d.id)) c.add(d.id); rerenderGit(); },
  // A click shows the branch's last commit in the graph; a second one soon after switches to it. (The first click
  // re-renders the list, so the browser doesn't see the two as a double click.)
  async 'gp-ref'(d, el) {
    const pg = page(), ref = refOf(el.closest('[data-name]').dataset), key = `${ref.kind}/${ref.name}`, now = Date.now();
    const twice = pg.refClick?.key === key && now - pg.refClick.at < 450;
    pg.refClick = twice ? null : { key, at: now };
    const at = twice && ref.kind === 'local' && openElsewhere(pg, ref.name);
    if (at) { switchCopy(at.path); return; }
    if (twice) { if (!pg.overview.operation && !(ref.kind === 'local' && ref.name === pg.overview.branch)) switchTo(ref); return; }
    if (pg.file || pg.query) { Object.assign(pg, { file: '', query: '', log: null }); loadLog(pg); }
    pg.diff = null; toFront();
    await selectCommit(pg, d.hash);
    document.getElementById(`gp-c-${d.hash}`)?.scrollIntoView({ block: 'nearest' });
  },
  'gp-ref-menu'(_d, el) { refMenu(el.closest('[data-name]').dataset, el); },
  'gp-stash-menu'(_d, el) { stashMenu(el.closest('[data-hash]')?.dataset.hash || page().sel, el); },
  'gp-commit-menu'(_d, el) { commitMenu(page().sel, el); },
  'gp-select'(d) { toFront(); return selectCommit(page(), d.hash); },
  'gp-more-commits'() { const pg = page(); pg.limit += 700; return loadLog(pg); },

  'gp-file'(_d, el) {
    const pg = page(), { file, area } = rowData(el), f = fileIn(file, area); if (!f) return null;
    return openDiff(pg, f, area);
  },
  'gp-diff-close'() { page().diff = null; redrawDiff(); },
  'gp-split'() { const pg = page(); pg.split = !pg.split; pg.picked.clear(); redrawDiff(); },
  'gp-file-history'() { return showFileHistory(page().diff.file); },
  'gp-file-history-close'() { const pg = page(); Object.assign(pg, { file: '', log: null }); rerenderGit(); return loadLog(pg); },
  'gp-file-menu'(_d, el) { fileMenu(rowData(el), el); },
  'gp-conflict-menu'(_d, el) { conflictMenu(rowData(el), el); },
  'gp-stage'(_d, el) { return run('Stage', 'stage', { paths: [rowData(el).file] }); },
  'gp-unstage'(_d, el) { const f = fileIn(rowData(el).file, 'staged'); return f && run('Unstage', 'unstage', { paths: pathsOf(f) }); },
  'gp-stage-all'() { return run('Stage', 'stage', { paths: unstagedFiles(page().overview).map((f) => f.path) }); },
  'gp-unstage-all'() { return run('Unstage', 'unstage', { paths: stagedFiles(page().overview).flatMap(pathsOf) }); },
  'gp-discard-all'() { discardFiles(unstagedFiles(page().overview)); },
  // Click chooses a line; Shift+click everything from the last one chosen.
  'gp-line'(d, _el, e) {
    const pg = page(), h = +d.hunk, l = +d.line, key = `${h}:${l}`, last = pg.lastPick;
    if (e?.shiftKey && last?.[0] === h) {
      const lines = pg.diff.patch.hunks[h].lines;
      for (let i = Math.min(last[1], l); i <= Math.max(last[1], l); i++) if (lines[i].type !== 'same') pg.picked.add(`${h}:${i}`);
    } else if (!pg.picked.delete(key)) pg.picked.add(key);
    pg.lastPick = [h, l];
    window.getSelection?.()?.removeAllRanges();
    redrawDiff();
  },
  'gp-hunk-stage'(d) { return applyHunk(+d.hunk, 'stage', 'Stage'); },
  'gp-hunk-unstage'(d) { return applyHunk(+d.hunk, 'unstage', 'Unstage'); },
  'gp-hunk-discard'(d) { return applyHunk(+d.hunk, 'discard', 'Discard'); },

  'gp-commit'() { return commitNow(); },
  'gp-op'(d) {
    const op = page().overview.operation, go = () => run(d.step[0].toUpperCase() + d.step.slice(1), 'operation', { step: d.step }, { done: d.step === 'abort' ? `The ${op} was called off` : '' });
    if (d.step === 'abort') return confirm(`Abort the ${op}?`, 'The branch goes back to how it was before. Conflicts you have settled so far are lost.', 'Abort', go);
    return go();
  },
  'gp-fetch'() { return run('Fetch', 'fetch', {}, { done: 'Fetched' }); },
  'gp-pull'() { return pull(''); },
  'gp-pull-menu'(_d, el) {
    openMenu([{ label: 'Only if no merge is needed', hint: 'fast-forward', run: () => pull('ff') }, { label: 'Merge', run: () => pull('merge') }, { label: 'Rebase my commits on top', run: () => pull('rebase') }], el);
  },
  'gp-push'() { return push(page().overview.branch); },
  'gp-push-menu'(_d, el) {
    const b = currentBranch(page().overview);
    openMenu([{ label: 'Force push…', danger: true, hint: 'after an amend or rebase', run: () => confirm(`Force push ${b.name}?`, 'The remote branch is replaced by yours. Git refuses if it holds commits you have not fetched.', 'Force push', () => push(b.name, true)) }], el);
  },
  'gp-branch'() { newBranch(); },
  'gp-stash'() {
    openModal({ title: 'Stash changes', ok: 'Stash', hint: 'Puts the uncommitted changes aside and leaves the working tree clean.', fields: [{ key: 'message', label: 'Message (optional)' },
      { key: 'untracked', label: 'New files', type: 'select', value: 'yes', options: [{ value: 'yes', label: 'Stash them too' }, { value: 'no', label: 'Leave them' }] }],
    onOk: (v) => run('Stash', 'stashSave', { message: v.message, untracked: v.untracked === 'yes' }, { done: 'Changes stashed' }) });
  },
};

// ---- fields and keys
let queryTimer = 0;
export function onGitPageInput(el) {
  const pg = page();
  if (el.id === 'gp-message') {
    pg.message = el.value;
    const b = document.querySelector('[data-action="gp-commit"]');
    if (b) b.disabled = !!pg.busy || !el.value.trim() || !(stagedFiles(pg.overview).length || pg.amend) || conflicted(pg.overview).length > 0;
    return true;
  }
  if (el.id === 'gp-ref-filter') { pg.refFilter = el.value; rerenderGit(); return true; }
  if (el.id === 'gp-query') { pg.query = el.value; clearTimeout(queryTimer); queryTimer = setTimeout(() => loadLog(pg), 250); return true; }
  return false;
}
export function onGitPageChange(el) {
  const pg = page();
  if (el.id === 'gp-scope') { pg.scope = el.value; loadLog(pg); return true; }
  if (el.id === 'gp-amend') {
    pg.amend = el.checked;
    if (!pg.amend || pg.message.trim()) { rerenderGit(); return true; }
    api('commitDetail', { hash: pg.overview.head }).then((r) => { if (r.ok && pg.amend && !pg.message.trim()) pg.message = r.commit.message; rerenderGit(); });
    return true;
  }
  return el.id?.startsWith('gp-') || false;
}
// → true when the key was used
// In a diff: F7 goes to the next change (Shift: the one before). There and in a file, F8 starts and pauses scrolling. → true when handled
export function onDiffKey(e) {
  const id = { git: 'diff', branches: 'branch-diff', stories: 'story-diff', file: `file:${S.file}` }[S.page]; if (!id || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === 'F7' && S.page !== 'file') { stepDiff(e.shiftKey ? -1 : 1); return true; }
  if (e.key === 'F8') { toggleScroll(id); return true; }
  return false;
}
export function onGitPageKey(e) {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'gp-message') { commitNow(); return true; }
  if (e.target.matches?.('input, textarea, select')) return false;
  const pg = page();
  if (e.key === 'Escape' && pg.diff) { gitPageActions['gp-diff-close'](); return true; }
  const row = e.target.closest?.('.gp-row');
  if (row && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    const next = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
    if (next?.matches('.gp-row')) { next.focus(); selectCommit(pg, next.dataset.hash); }
    return true;
  }
  return false;
}

export function wireGitPage() {
  document.addEventListener('contextmenu', (e) => {
    const el = e.target.closest?.('[data-gp-menu]'); if (!el) return;
    e.preventDefault();
    MENUS[el.dataset.gpMenu](el.dataset, { x: e.clientX, y: e.clientY });
  });
  let checking = false; // a slow repository isn't asked again until it has answered
  const check = async () => {
    // An error is left to be read. Off screen, only the icon's count needs it: on coming back to the window.
    if (checking || !folderNow() || page().error || !document.hasFocus() || S.modal || S.menu) return;
    checking = true;
    if (onScreen() && Date.now() - (page().copiesAt || 0) > COPIES_MS) loadCopies(page());
    try { await refresh({ quiet: !!page().overview || !onScreen() }); } finally { checking = false; }
  };
  setInterval(() => { if (onScreen()) check(); }, POLL_MS);
  window.addEventListener('focus', check);
}
