// Comparing two branches of the project's repository, or of its other clones (views/branches.js, main/gitcompare.js).
import { notify } from '../../shared/notify.js';
import { viewOpen } from '../store.js';
import { showing } from '../groups.js';
import { gitPage } from '../gitpage.js';
import { branchState, compareFolder, sideOf, sideKey, firstSides, exists, filesShown } from '../branches.js';
import { parsePatch } from '../gitpatch.js';
import { reviewOf } from '../review.js';
import { comparisonMd, fileNameOf } from '../reviewmd.js';
import { copyOf } from '../copies.js';
import { baseName } from '../files.js';
import { openModal } from '../modal.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { scrollable } from '../autoscroll.js';
import { arriveAt, stepChange } from '../diffnav.js';
import { setPage } from './core.js';
import { openFile as openInEditor } from './files.js';
import { showView } from './panel.js';

const now = () => branchState(compareFolder());
const api = (op, opts) => window.electronAPI.gitRepo(op, opts);
const wanted = () => showing('branches') || viewOpen('branches');
const side = (s) => ({ folder: s.folder, ref: { kind: s.kind, name: s.name } });
export const sideArgs = side;

// Reading the test coverage (actions/coverage.js, which uses this file)
let readCoverage = () => {};
export const bindCoverage = (fn) => { readCoverage = fn; };

export { rerender as rerenderBranches, openFile as openBranchFile };
function rerender() { const el = pageEl('branches'); if (el) keepingPlace(el, () => renderPage('branches')); else renderPage('branches'); }

// Reads the branches, then compares the chosen two. quiet: only if one of the two has moved.
export async function loadBranches({ quiet = false } = {}) {
  const st = now(); if (!st.folder) return rerender();
  const asked = st.asked = {}, copies = gitPage(st.folder).copies;
  const clones = [...new Set((copies?.list || []).map((c) => c.clone).filter(Boolean))];
  const r = await api('branchesIn', { folder: st.folder, folders: [st.folder, ...clones] });
  if (st.asked !== asked) return null;
  if (!r.ok) { st.error = r.error; return rerender(); }
  const hashes = JSON.stringify(r.refs), same = hashes === st.hashes;
  st.hashes = hashes;
  st.refs = r.refs.filter((x, i) => !i || x.local.length || x.remote.length);
  if (!st.a || !st.b) { const first = firstSides(st.refs); st.a ||= first.a; st.b ||= first.b; }
  if (quiet && same) { readCoverage(st); return null; }
  return compare(st);
}

async function compare(st) {
  if (!st.a || !st.b) { st.result = null; st.error = st.refs?.[0].local.length ? '' : 'This repository has no branches yet'; return rerender(); }
  for (const s of [st.a, st.b]) if (!exists(st.refs, s)) { st.result = null; st.diff = null; st.error = `${s.name} is gone: choose another branch`; return rerender(); }
  const asked = st.comparing = {};
  st.loading = true; st.error = '';
  const r = await api('compareBranches', { folder: st.folder, a: side(st.a), b: side(st.b), since: st.since, spaces: st.spaces });
  if (st.comparing !== asked) return null;
  st.loading = false;
  if (!r.ok) { st.result = null; st.diff = null; st.error = r.error; return rerender(); }
  st.result = r; readCoverage(st);
  // Keep the open file if it still differs, else open the first.
  const file = r.files.find((f) => f.path === st.diff?.file) || r.files[0];
  if (!file) { st.diff = null; return rerender(); }
  return openFile(st, file, { keep: st.diff?.file === file.path });
}

const diffEl = () => pageEl('branches')?.querySelector('.gp-diff');
// start: which change to show first, 'first' or 'last'
async function openFile(st, f, { keep = false, start = 'first' } = {}) {
  const d = { file: f.path, from: f.from || '', area: 'commit', patch: null, text: null, truncated: false, error: '', start };
  if (!keep && st.reviews) reviewOf(st).view = 'notes';
  if (keep) Object.assign(d, { patch: st.diff.patch, start: '', change: st.diff.change, changes: st.diff.changes });
  st.diff = d; rerender();
  const r = await api('compareFile', { folder: st.folder, a: side(st.a), b: side(st.b), from: st.result.from, to: st.result.to, file: f.path, was: f.from || '', spaces: st.spaces });
  if (st.diff !== d) return;
  Object.assign(d, r.ok ? { text: r.text, patch: parsePatch(r.text), truncated: r.truncated } : { patch: null, error: r.error });
  rerender();
  arriveAt(diffEl(), d);
  document.querySelector(`.gp-file.active[data-area="commit"][data-file="${CSS.escape(f.path)}"]`)?.scrollIntoView({ block: 'nearest' });
}
const choose = (which, s) => { const st = now(); st[which] = s; st.result = null; st.filter = ''; rerender(); return compare(st); };
// → whether there is such a file
function step(by, start) { const st = now(), files = filesShown(st), next = files[files.findIndex((f) => f.path === st.diff?.file) + by]; if (next) openFile(st, next, { start }); return !!next; }
export function stepBranchDiff(by) { const st = now(), el = diffEl(); if (!st.diff || !el) return; if (!stepChange(el, st.diff, by)) step(by, by > 0 ? 'first' : 'last'); }
scrollable('branch-diff', { find: diffEl, next: () => step(1), showing: () => { const d = now().diff; return d && (d.patch || d.error) ? d.file : null; } });

// From a branch's or copy's menu: b compared with a, in a tab.
export function compareSides(a, b) {
  const st = now();
  Object.assign(st, { a, b, result: null, diff: null, filter: '' });
  setPage('branches');
  return loadBranches();
}
// Writes what is compared now to a Markdown file and opens it.
async function saveMarkdown(st, { diffs }) {
  const { a, b, since, spaces, result } = st, folder = st.folder;
  let patches = null;
  if (diffs && result.files.length) {
    notify('Reading the diffs…', 'info', 60000);
    const r = await api('comparePatches', { folder, a: side(a), b: side(b), from: result.from, to: result.to, files: result.files.map((f) => ({ path: f.path, from: f.from || '' })), spaces });
    if (!r.ok) return notify(`Could not read the diffs: ${r.error}`, 'error', 8000);
    patches = r.patches; notify('Choose where to save it');
  }
  const name = (path) => copyOf(path)?.name || baseName(path);
  const said = (s) => ({ name: s.kind === 'commit' ? s.name.slice(0, 7) : s.name, clone: s.folder === st.refs[0].folder ? '' : name(s.folder) }), from = said(a), to = said(b);
  const content = comparisonMd({ a: from, b: to, repo: name(folder), since, spaces, result, patches, at: new Date() });
  const saved = await window.electronAPI.saveTextFile(fileNameOf(from.name, to.name), content);
  if (!saved.ok) return saved.canceled ? null : notify(`Could not save it: ${saved.error}`, 'error', 8000);
  notify(`Saved ${saved.filePath}`);
  return openInEditor(saved.filePath);
}

// The repository changed, here or in another program.
export const branchesMoved = () => (wanted() ? loadBranches({ quiet: true }) : null);

export const branchActions = {
  'open-branches'() { setPage('branches'); return loadBranches(); },
  // The icon opens the list and the page together, and closes the list.
  'branches-toggle'() { const open = viewOpen('branches'); showView('branches', { toggle: true }); if (!open) { if (!showing('branches')) setPage('branches'); loadBranches(); } },
  'bc-swap'() { const st = now(); [st.a, st.b] = [st.b, st.a]; st.result = null; rerender(); return compare(st); },
  'bc-markdown'() {
    const st = now(); if (!st.result) return;
    openModal({ title: 'Save as Markdown', ok: 'Save…', hint: 'The branches, the changed files and the commits, as a document you can read, edit or send.',
      fields: [{ key: 'with', label: 'Include', type: 'checklist', options: [{ value: 'diffs', label: 'The diff of every file', checked: true }] }],
      onOk: (v) => (st.result ? saveMarkdown(st, { diffs: v.with.includes('diffs') }) : null) });
  },
  async 'bc-folder'() { const folder = await window.electronAPI.pickFolder(); if (folder) { compareFolder(folder); rerender(); await loadBranches(); } },
  'bc-refresh'() { return loadBranches(); },
  'bc-list'(d) { now().list = d.list; rerender(); },
  'bc-file'(_d, el) {
    const st = now(), f = st.result?.files.find((x) => x.path === el.closest('[data-file]').dataset.file); if (!f) return null;
    if (!showing('branches')) setPage('branches');
    return openFile(st, f);
  },
  'bc-step'(d) { step(+d.step); },
  'bc-split'() { const st = now(); st.split = !st.split; rerender(); },
};

export function onBranchesInput(el) {
  if (el.id !== 'bc-filter') return false;
  now().filter = el.value; rerender(); return true;
}
export function onBranchesChange(el) {
  const st = now();
  if (el.id === 'bc-a' || el.id === 'bc-b') { if (el.value) choose(el.id.slice(3), sideOf(el.value)); return true; }
  if (el.id === 'bc-folder') { if (el.value) { compareFolder(el.value); rerender(); loadBranches(); } return true; }
  if (el.id === 'bc-since') { st.since = el.value === 'yes'; compare(st); return true; }
  if (el.id === 'bc-spaces') { st.spaces = !el.checked; compare(st); return true; }
  return el.id === 'bc-filter';
}
export function onBranchesKey(e) {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false;
  step(e.key === 'ArrowUp' ? -1 : 1); return true;
}
