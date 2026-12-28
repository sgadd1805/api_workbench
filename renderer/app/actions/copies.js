// Worktrees and other clones of the project's repository: listing them, moving the project from one to another, making
// and removing them (main/gitcopies.js). Everything a project does follows its code folder, so moving changes that.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { DB, saveDB, currentProject, places } from '../store.js';
import { gitPage } from '../gitpage.js';
import { noteCopies, forgetCopy, copyOf, inCopy, movePaths, branchLabel } from '../copies.js';
import { taskInfo } from '../tasks.js';
import { saveToRepo, loadFromRepo, repoDir } from '../repo.js';
import { renderAll, renderStatusBar, renderPage, renderTabBar, forgetBranch } from '../views/index.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { openTerminalAt, refreshTerminalTabs } from '../terminal.js';
import { gitNow, rerenderGit, refreshGit, sideHere } from './gitpage.js';
import { refreshRepoWatches } from './repo.js';
import { loadRepo } from './git.js';
import { redrawFiles } from './files.js';
import { checkConfig } from './config.js';
import { openPanel } from './panel.js';
import { compareSides, branchesMoved } from './branches.js';

const SEARCH_MS = 5 * 60000; // other clones are searched for this often; in between, the ones found are read again
const api = (op, opts) => window.electronAPI.gitRepo(op, opts);
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const searched = new Map(); // repository folder → { at, clones }

export async function loadCopies(pg, { search = false } = {}) {
  if (!pg.folder) return;
  const asked = pg.copiesAsked = {}, last = searched.get(pg.folder);
  pg.copiesAt = Date.now();
  const fresh = !search && last && Date.now() - last.at < SEARCH_MS;
  // Where the other projects' code is, and folders the user pointed at.
  const look = [...new Set([...DB.projects.map((p) => p.codeFolder), ...(DB.settings.copyFolders || [])].filter((f) => f && f !== pg.folder))];
  const r = await api('copies', fresh ? { folder: pg.folder, known: last.clones } : { folder: pg.folder, look });
  if (pg.copiesAsked !== asked || !r.ok) return; // not a repository: the page says so itself
  if (!fresh) searched.set(pg.folder, { at: Date.now(), clones: r.clones });
  noteCopies(r.copies);
  pg.copies = { current: r.current, prefix: r.prefix, list: r.copies };
  if (pg.folder === currentProject()?.codeFolder) shown();
}
// Everywhere a copy's name or branch is written.
function shown() { rerenderGit(); renderStatusBar(); renderTabBar(); renderPage('tasks'); refreshTerminalTabs(); branchesMoved(); redrawFiles(); }

const tasksIn = (path) => places().flatMap((p) => p.tasks.filter((t) => { const s = taskInfo(t.id); return s.cwd && !['stopped', 'failed'].includes(s.state) && inCopy(s.cwd, path); }));

// Moves the project to another copy. The same subfolder is used there when the code folder is one.
export async function switchCopy(path) {
  const p = currentProject(), pg = gitNow(), had = pg.copies;
  if (!p?.codeFolder || !had || path === had.current || pg.busy) return;
  const folder = had.prefix ? joinPath(path, had.prefix) : path;
  const o = await api('overview', { folder });
  if (!o.ok) { notify(`Can't work in ${folder}: ${o.error}`, 'error', 9000); return; }
  if (p !== currentProject() || p.codeFolder !== pg.folder) return;
  // Requests kept as files belong to the copy: this one's are written first, then the other's are read.
  const synced = !!p.repo?.auto;
  if (synced) await saveToRepo(p, { quietIfSame: true });
  const old = p.codeFolder, root = had.prefix ? old.replace(/[\\/]+$/, '').slice(0, -had.prefix.length - 1) : old.replace(/[\\/]+$/, '');
  movePaths(p, [root, had.current], path);
  p.codeFolder = folder;
  if (synced) await readRequests(p);
  const now = gitPage(folder);
  now.copies ||= { ...had, current: path };
  now.closed = pg.closed;
  saveDB(); refreshRepoWatches(); forgetBranch(folder);
  renderAll(); shown(); refreshGit(); loadRepo({ force: true }); checkConfig(p);
  const still = tasksIn(had.current).map((t) => t.name), c = copyOf(folder);
  notify(`${p.name} is now in ${c?.name || folder}${c ? ` (${branchLabel(c)})` : ''}${still.length ? `. Still running in ${copyOf(old)?.name || old}: ${still.join(', ')}` : ''}`, 'info', 9000, { label: 'Go back', run: () => switchCopy(had.current) });
}
async function readRequests(p) {
  const r = await window.electronAPI.repoRead({ dir: repoDir(p) });
  if (!r.ok) return; // none in this copy yet: the project keeps its requests, and writes them on the next change
  if (r.errors.length) {
    // Syncing now would write over the files that can't be read.
    p.repo.auto = false;
    notify(`Request files in ${repoDir(p)} can't be read, so ${p.name} no longer syncs with them: ${r.errors[0]}`, 'error', 15000);
  } else if (r.requests.length) await loadFromRepo(p);
}

// Runs work on copies, with the page showing what's going on. → its result or null
async function work(label, op, opts) {
  const pg = gitNow(); if (pg.busy) return null;
  pg.busy = label; pg.error = ''; rerenderGit();
  let r;
  try { r = await api(op, { folder: pg.folder, ...opts }); } catch (err) { r = { ok: false, error: err.message }; }
  pg.busy = '';
  if (!r.ok) { pg.error = `${label} failed: ${r.error}`; if (gitNow() !== pg) notify(pg.error, 'error', 9000); }
  rerenderGit();
  await Promise.all([r.ok && refreshGit(), loadCopies(pg, { search: op === 'cloneAgain' })]);
  return r.ok ? r : null;
}

const AFTER = { key: 'go', label: 'Afterwards', type: 'select', value: 'yes', options: [{ value: 'yes', label: 'Move this project to it' }, { value: 'no', label: 'Stay here' }] };

// ref: open this branch or tag in it. Otherwise it gets a new branch, from `from` or a chosen branch.
export function newWorktree({ ref = null, from = null, label = '' } = {}) {
  const o = gitNow().overview; if (!o) return;
  const here = o.detached ? 'HEAD' : o.branch;
  openModal({ title: ref ? `Open ${ref.name} in a new worktree` : 'New worktree', ok: 'Create',
    hint: `A second folder of this repository with a branch of its own, so both can be open at once.${label ? ` Starts from ${label}.` : ''} Files git ignores, such as build output and local settings, aren't in it.`,
    fields: [...(ref ? [] : [{ key: 'branch', label: 'New branch' }]),
      ...(ref || from ? [] : [{ key: 'from', label: 'Starting from', type: 'select', value: '', options: [{ value: '', label: `${here} (where you are now)` }, ...o.local.filter((b) => !b.current).map((b) => ({ value: `local/${b.name}`, label: b.name })), ...o.remote.map((b) => ({ value: `remote/${b.name}`, label: b.name }))] }]),
      { key: 'path', label: 'Folder (empty: beside this copy, named after the branch)' }, AFTER],
    onOk: async (v) => {
      if (!ref && !v.branch.trim()) return;
      const start = from || (v.from ? { kind: v.from.split('/')[0], name: v.from.slice(v.from.indexOf('/') + 1) } : null);
      const r = await work('New worktree', 'worktreeAdd', ref ? { ref, path: v.path } : { branch: v.branch.trim(), from: start, path: v.path });
      if (!r) return;
      if (v.go === 'yes') await switchCopy(r.path); else notify(`Created ${r.path}`);
    } });
}

function newClone() {
  const main = gitNow().copies.list.find((c) => c.main && !c.clone) || gitNow().copies.list[0];
  openModal({ title: 'New clone', ok: 'Clone', hint: 'A separate copy with branches and stashes of its own, from the same remote. A worktree is quicker and shares them.',
    fields: [{ key: 'path', label: 'Folder', value: `${main.path}-2` }, AFTER],
    onOk: async (v) => {
      if (!v.path.trim()) return;
      const r = await work('Clone', 'cloneAgain', { path: v.path.trim() });
      if (!r) return;
      if (v.go === 'yes') await switchCopy(r.path); else notify(`Cloned into ${r.path}`);
    } });
}

function removeWorktree(c, folder) {
  const users = DB.projects.filter((p) => p.codeFolder && inCopy(p.codeFolder, c.path)).map((p) => p.name), busy = tasksIn(c.path).map((t) => t.name);
  if (users.length) return notify(`${users.join(', ')} works in ${c.name}: move it to another copy first`, 'error', 8000);
  if (busy.length) return notify(`Stop ${busy.join(', ')} first: it runs in ${c.name}`, 'error', 8000);
  return openModal({ title: `Remove the worktree ${c.name}?`, ok: 'Remove', cancel: true, fields: [],
    hint: `Deletes the folder ${c.path}. ${c.branch ? `The branch ${c.branch} stays. ` : ''}${c.changes ? `Its ${plural(c.changes, 'uncommitted file')} go to a stash first. ` : ''}Files git ignores, such as build output and local settings, are deleted for good.`,
    onOk: async () => {
      const r = await work('Remove worktree', 'worktreeRemove', { folder, path: c.path }); if (!r) return;
      forgetCopy(c.path); shown();
      notify(`Removed ${c.name}${r.stashed ? '. Its uncommitted work is in a stash' : ''}`);
    } });
}

export function copyMenu(path, at) {
  const pg = gitNow(), { list, current } = pg.copies, c = list.find((x) => x.path === path); if (!c) return;
  const off = !!pg.busy, here = path === current;
  const folder = c.clone || pg.folder; // git answers for a worktree from its own repository
  openMenu([{ head: c.name },
    ...(c.missing ? [{ label: 'Forget it', hint: 'its folder is gone', disabled: off || c.locked, run: async () => { if (await work('Forget worktree', 'worktreePrune', { folder })) { forgetCopy(path); shown(); } } }]
      : [{ label: 'Move this project to it', disabled: here || off, run: () => switchCopy(path) },
        { label: 'Compare its branch with yours', disabled: here || !pg.overview || !c.head, run: () => compareSides(sideHere(), { folder, ...(c.branch ? { kind: 'local', name: c.branch } : { kind: 'commit', name: c.head }) }) },
        { label: 'Open a terminal in it', run: async () => { await openPanel('terminal'); openTerminalAt(path); } }]),
    { label: 'Copy path', run: () => { copyText(path); notify('Path copied', 'info', 2000); } },
    ...(c.main ? [] : [{ sep: true },
      { label: c.locked ? 'Unlock' : 'Lock', hint: c.locked ? c.lockReason : 'keeps it from being removed', disabled: off, run: () => work(c.locked ? 'Unlock' : 'Lock', 'worktreeLock', { folder, path, lock: !c.locked }) },
      ...(c.missing ? [] : [{ label: 'Remove worktree…', danger: true, disabled: here || off || c.locked, run: () => removeWorktree(c, folder) }])])], at);
}

const describe = (c) => [branchLabel(c), c.changes ? `${c.changes} changed` : ''].filter(Boolean).join(' · ');
export const copyActions = {
  'gp-copy'(d) { return switchCopy(d.path); },
  'gp-copy-menu'(_d, el) { copyMenu(el.closest('[data-path]').dataset.path, el); },
  // Every copy, to move the project to.
  'gp-copies'(_d, el) {
    const pg = gitNow(); if (!pg.copies) return;
    const { list, current } = pg.copies, off = !!pg.busy;
    openMenu([{ head: 'Work in' }, ...list.filter((c) => !c.missing).map((c) => ({ label: `${c.path === current ? '✓ ' : ''}${c.name}`, hint: describe(c), disabled: off, run: () => switchCopy(c.path) })),
      { sep: true }, { label: 'New worktree…', disabled: off || !pg.overview?.head, run: () => newWorktree() }, { label: 'New clone…', disabled: off, run: newClone },
      { label: 'Look for clones in a folder…', run: async () => {
        const folder = await window.electronAPI.pickFolder(); if (!folder) return;
        DB.settings.copyFolders = [...new Set([...(DB.settings.copyFolders || []), folder])]; saveDB();
        const before = pg.copies.list.length;
        await loadCopies(pg, { search: true });
        const n = pg.copies.list.length - before;
        notify(n > 0 ? `Found ${plural(n, 'more folder')} of this repository` : `No other clone of this repository in ${folder}`);
      } }], el);
  },
  'gp-worktree-new'() { newWorktree(); },
};
