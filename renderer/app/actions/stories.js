// Story changes: reading branches, ticking files off as read, and epics (stories.js, views/stories.js, main/stories.js).
// The repository and Rally are only read.
import { notify } from '../../shared/notify.js';
import { DB, S, currentPlace, saveDB, viewOpen } from '../store.js';
import { showing } from '../groups.js';
import { codeFolders, titleOf } from '../rally.js';
import { onePath } from '../files.js';
import { joinPath } from '../../shared/paths.js';
import { parseTickets } from '../todos.js';
import { addEpic, epic, epicOf, fileOpen, filesListed, isTicketKey, keyOf, nameFrom, nextUnread, removeEpic, sameBranch, stories as st, storyNow, tagStory, taggedHere, ticketOf } from '../stories.js';
import { parsePatch } from '../gitpatch.js';
import { openModal } from '../modal.js';
import { renderAll, renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { scrollable } from '../autoscroll.js';
import { arriveAt, stepChange } from '../diffnav.js';
import { setPage } from './core.js';
import { openFile as openInEditor } from './files.js';
import { showView } from './panel.js';
import { rallyParent } from './rally.js';

const EVERY_MS = 5000, BESIDE_MS = 15_000, CLAUDE_MS = 15_000;
const api = (op, args = {}) => window.electronAPI.stories(op, { folder: st.folder, ...args });
const wanted = () => showing('stories') || viewOpen('stories');
function rerender() { const el = pageEl('stories'); if (el) keepingPlace(el, () => renderPage('stories')); else renderPage('stories'); }
const toFront = () => { if (!showing('stories')) setPage('stories'); };

// ---- reading
// The project's code, else a folder open in VS Code, else one of a project's
async function whereNow() {
  const own = currentPlace().codeFolder, here = own ? [] : (await window.electronAPI.openFolders()) || [];
  st.folders = own ? [own] : [...new Set([...here, ...codeFolders().map((p) => p.codeFolder)].map(onePath))];
  const folder = st.folders.includes(st.folder) ? st.folder : st.folders[0] || '';
  if (folder !== st.folder) Object.assign(st, { folder, repo: '', list: null, error: '', edits: null, claudeAt: 0, open: st.open?.epic ? st.open : null, detail: null, diff: null });
}
export async function loadStories({ quiet = false } = {}) {
  const asked = st.asked = {}; await whereNow(); if (st.asked !== asked) return null;
  if (!st.folder) return rerender();
  if (!quiet && !st.list) rerender();
  readClaude();
  const r = await api('list', { tagged: taggedHere() }); if (st.asked !== asked) return null;
  if (!r.ok) { if (r.error !== st.error) { st.error = r.error; rerender(); } return null; }
  const { ok, ...now } = r, text = JSON.stringify(now), same = text === st.seen && !st.error && st.list, was = JSON.stringify(storyNow());
  if (!same) { Object.assign(st, { ...now, stories: undefined, list: r.stories, error: '', seen: text }); if (st.open?.epic && !epic(st.open.epic)) st.open = null; }
  if (st.open?.branch) { const s = storyNow(); if (s ? !quiet || JSON.stringify(s) !== was || !st.detail : true) await loadDetail(); }
  if (!same) rerender();
  return null;
}
async function readClaude() {
  if (Date.now() - (st.claudeAt || 0) < CLAUDE_MS) return; st.claudeAt = Date.now();
  const { folder } = st, r = await api('claude'); if (folder !== st.folder || !r.ok || JSON.stringify(r.edits) === JSON.stringify(st.edits)) return;
  st.edits = r.edits; rerender();
}
async function loadDetail() {
  const o = st.open, asked = st.reading = {}, r = await api('open', { branch: o.branch, kind: o.kind }); if (st.reading !== asked || st.open !== o) return;
  if (!r.ok) { Object.assign(st, { detail: null, diff: null, problem: r.error }); rerender(); return; }
  st.detail = r; st.problem = '';
  const f = fileOpen() || nextUnread(r) || filesListed(r)[0]; if (!f) { st.diff = null; rerender(); return; }
  await openFile(f, { keep: st.diff?.file === f.path });
}
const diffEl = () => pageEl('stories')?.querySelector('.gp-diff');
async function openFile(f, { keep = false, start = 'first' } = {}) {
  const old = st.diff, d = { file: f.path, from: f.from || '', area: 'commit', patch: null, text: null, id: '', since: false, truncated: false, error: '', start };
  if (keep) Object.assign(d, { patch: old.patch, text: old.text, id: old.id, since: old.since, start: '', change: old.change, changes: old.changes }); else if (old?.file !== f.path) st.whole = false;
  st.diff = d; rerender();
  const r = await api('diff', { branch: st.open.branch, kind: st.open.kind, base: st.detail.base, file: f.path, was: f.from || '', since: f.again && !st.whole });
  if (st.diff !== d) return;
  if (r.ok && r.text === d.text && r.id === d.id && r.since === d.since) return;
  Object.assign(d, r.ok ? { text: r.text, patch: parsePatch(r.text), truncated: r.truncated, id: r.id, since: r.since } : { patch: null, id: '', error: r.error });
  rerender(); arriveAt(diffEl(), d);
  document.querySelector(`.st-file[data-file="${CSS.escape(f.path)}"]`)?.scrollIntoView({ block: 'nearest' });
}
function openStory(s) {
  if (!sameBranch(st.open, s)) Object.assign(st, { open: { branch: s.branch, kind: s.kind }, detail: null, diff: null, problem: '', whole: false });
  toFront(); rerender(); const t = ticketOf(s); if (t) parentOf(t);
  return loadDetail();
}
function openEpic(id) { Object.assign(st, { open: { epic: id }, detail: null, diff: null }); toFront(); rerender(); }

// → whether there is a file in that direction
function step(by, start) { const files = filesListed(st.detail || { files: [] }), next = files[files.findIndex((f) => f.path === st.diff?.file) + by]; if (next) openFile(next, { start }); return !!next; }
export function stepStoryDiff(by) { const el = diffEl(); if (!st.diff || !el) return; if (!stepChange(el, st.diff, by)) step(by, by > 0 ? 'first' : 'last'); }
scrollable('story-diff', { find: diffEl, next: () => step(1), showing: () => { const d = st.diff; return d && (d.patch || d.error) ? d.file : null; } });

// ---- ticking off
async function mark(f, read, id) {
  const o = st.open, was = { read: f.read, again: f.again };
  Object.assign(f, { read, again: false }); rerender();
  const r = await api('mark', { branch: o.branch, kind: o.kind, file: f.path, id, read });
  if (!r.ok || r.moved) {
    Object.assign(f, was);
    notify(r.ok ? `${f.path.split('/').at(-1)} changed in the meantime, so it isn't ticked. It's shown as it is now.` : `Not saved: ${r.error}`, r.ok ? 'info' : 'error', 7000); rerender();
  }
  return st.open === o ? loadStories() : null;
}

// ---- epics
const changed = () => { saveDB(); rerender(); return loadStories({ quiet: true }); };
async function parentOf(ticket) {
  if (!st.parents.has(ticket)) { const p = rallyParent(ticket).then((x) => { if (x === undefined) st.parents.delete(ticket); return x || null; }); st.parents.set(ticket, p); }
  return st.parents.get(ticket);
}
const nameIt = (title, ok, value, onName) => openModal({ title, ok, fields: [{ key: 'name', label: 'Name', value }], onOk(v) { if (v.name.trim()) onName(v.name.trim()); } });
async function tag(s) {
  const key = keyOf(s), ticket = ticketOf(s), now = epicOf(key);
  // Rally is asked while the story is opened; one that is slow to answer isn't waited for.
  const parent = ticket ? await Promise.race([parentOf(ticket), new Promise((r) => { setTimeout(r, 2000, null); })]) : null, made = parent && DB.epics.find((e) => e.rally === parent.id);
  const count = (e) => (e.stories.length === 1 ? '1 story' : `${e.stories.length} stories`);
  openModal({ title: `Tag ${ticket ? `${ticket} ${titleOf(ticket)?.name || nameFrom(s)}` : s.branch}`, ok: 'Save', hint: 'A story is in one epic at a time. Epics are saved on this computer, and nothing is changed in Rally.',
    fields: [{ key: 'epic', label: 'Epic', type: 'radio', value: now?.id || made?.id || (parent ? 'rally' : DB.epics.length ? '' : 'new'), options: [...DB.epics.map((e) => ({ value: e.id, label: e.name, hint: `${count(e)}${e === made ? ', its parent in Rally' : ''}` })),
      ...(parent && !made ? [{ value: 'rally', label: `${parent.id} ${parent.name}`, hint: 'New, its parent in Rally' }] : []), { value: '', label: 'No epic' }, { value: 'new', label: 'New epic…' }] },
    { key: 'name', label: 'Name of the new epic', when: ['epic', 'new'] }],
    onOk(v) {
      if (v.epic === 'new' && !v.name.trim()) return notify('Give the new epic a name', 'error');
      tagStory(key, v.epic === 'new' ? addEpic(v.name) : v.epic === 'rally' ? addEpic(`${parent.id} ${parent.name}`, parent.id) : epic(v.epic));
      return changed();
    } });
}
function addTo(e) {
  const rows = [...new Map((st.list || []).filter((s) => !s.main && !e.stories.includes(keyOf(s))).map((s) => [keyOf(s), s])).entries()];
  openModal({ title: `Add to ${e.name}`, ok: 'Add', hint: 'A story is in one epic at a time: one that is in another moves here.', fields: [
    { key: 'keys', label: 'Branches in this repository', type: 'checklist', options: rows.map(([key, s]) => ({ value: key, label: `${isTicketKey(key) ? `${key} ${titleOf(key)?.name || nameFrom(s)}` : s.branch}${epicOf(key) ? `, now in ${epicOf(key).name}` : ''}${s.merged ? ', merged' : ''}` })) },
    { key: 'ids', label: 'Rally stories without a branch, such as US1234, DE1234', value: '' }],
  onOk(v) {
    const { tickets, unknown } = parseTickets(v.ids); for (const key of [...v.keys, ...tickets]) tagStory(key, e);
    if (unknown.length) notify(`Not a ticket ID, left out: ${unknown.join(', ')}`, 'error', 7000);
    return changed();
  } });
}

const storyIn = (d) => st.list?.find((s) => s.branch === d.branch && s.kind === d.kind), epicNow = () => epic(st.open?.epic);
export const storyActions = {
  'open-stories'() { setPage('stories'); return loadStories(); },
  // The icon opens the list and the page together, and closes the list.
  'stories-toggle'() { const open = viewOpen('stories'); showView('stories', { toggle: true }); if (open) return null; toFront(); return loadStories(); },
  async 'st-choose'() { const p = currentPlace(), folder = await window.electronAPI.pickFolder(); if (!folder) return null; p.codeFolder = onePath(folder); saveDB(); renderAll(); return loadStories(); },
  'st-open'(d) { const s = storyIn(d); return s && openStory(s); },
  'st-epic'(d) { openEpic(d.id); },
  'st-fold'(d) { if (!st.shut.delete(d.id)) st.shut.add(d.id); rerender(); },
  'st-files-fold'(d) { if (!st.unfolded.delete(d.id)) st.unfolded.add(d.id); rerender(); },
  'st-file'(_d, el) { const f = st.detail?.files.find((x) => x.path === el.closest('[data-file]').dataset.file); return f && openFile(f); },
  'st-next'() { const f = nextUnread(st.detail, st.diff?.file); return f && openFile(f); },
  'st-mark'() { const f = fileOpen(); return f && mark(f, !f.read, st.diff.id); },
  'st-whole'() { const f = fileOpen(); st.whole = !st.whole; return f && openFile(f, { keep: true }); },
  'st-split'() { st.split = !st.split; rerender(); },
  'st-edit'() { return openInEditor(joinPath(st.detail.top, st.diff.file)); },
  'st-tag'(d) { const s = storyIn(d); return s && tag(s); },
  'st-untag'(d) { tagStory(d.key, null); return changed(); },
  'st-new-epic'() { nameIt('New epic', 'Create', '', (name) => { const e = addEpic(name); saveDB(); openEpic(e.id); }); },
  'st-rename'() { const e = epicNow(); if (e) nameIt('Rename the epic', 'Rename', e.name, (name) => { e.name = name; changed(); }); },
  'st-delete'() {
    const e = epicNow(); if (!e) return; const putBack = removeEpic(e); st.open = null; changed();
    notify(`Deleted the epic ${e.name}. Its stories stay.`, 'info', 9000, { label: 'Undo', run: () => { putBack(); st.open = { epic: e.id }; changed(); } });
  },
  'st-add'() { const e = epicNow(); if (e) addTo(e); },
};
export function onStoriesChange(el) {
  if (el.id === 'st-folder') { Object.assign(st, { folder: el.value, repo: '', list: null, error: '', edits: null, claudeAt: 0, open: null, detail: null, diff: null }); loadStories(); return true; }
  const path = el.dataset?.stRead; if (path === undefined) return false;
  const f = st.detail?.files.find((x) => x.path === path); if (f) mark(f, el.checked, st.diff?.file === path && st.diff.id ? st.diff.id : f.id); return true;
}
export function onStoriesKey(e) {
  if (S.page !== 'stories' || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false;
  step(e.key === 'ArrowUp' ? -1 : 1); return true;
}

// Claude Code and editors work in programs of their own: looked at again and again while it's on screen, less often while you work in another.
let checking = false, checkedAt = 0;
async function check() {
  if (checking || !wanted() || document.hidden || S.modal || S.menu || (!document.hasFocus() && Date.now() - checkedAt < BESIDE_MS)) return;
  checking = true; checkedAt = Date.now(); try { await loadStories({ quiet: true }); } finally { checking = false; }
}
let placeSeen = null;
export function followStories() { const place = currentPlace().codeFolder || ''; if (place === placeSeen) return; const first = placeSeen === null; placeSeen = place; if (wanted() && !(first && showing('stories'))) loadStories(); }
export function initStories() { setInterval(check, EVERY_MS); window.addEventListener('focus', check); }
