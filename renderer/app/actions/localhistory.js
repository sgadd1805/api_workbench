// Local history: opening a file's versions, comparing and restoring them (views/localhistory.js).
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { onePath, openFiles, baseName } from '../files.js';
import { showing } from '../groups.js';
import { DB, currentProject, saveDB } from '../store.js';
import { openModal } from '../modal.js';
import { scrollable } from '../autoscroll.js';
import { arriveAt, stepChange } from '../diffnav.js';
import { versions as V, patchOf, firstShown, olderThan, HISTORY_DEFAULTS } from '../localhistory.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { setPage } from './core.js';
import { openFile } from './files.js';

const api = (op, args) => window.electronAPI.localHistory(op, args);
const folderNow = () => currentProject()?.codeFolder || '';
const rerender = () => { const el = pageEl('versions'); if (el) keepingPlace(el, () => renderPage('versions')); };
const diffEl = () => pageEl('versions')?.querySelector('.gp-diff');

export function openVersions(path) {
  Object.assign(V, { path: path && onePath(path), recent: null, list: null, at: 0, diff: null, error: '', gone: false });
  setPage('versions');
  return loadVersions();
}
async function onDisk(path) { const r = await window.electronAPI.projectFile('read', { path }); return r.ok && !r.gone && typeof r.text === 'string' ? (r.bom ? '\ufeff' : '') + r.text : null; }

export async function loadVersions({ start = 'first' } = {}) {
  const asked = V.asked = {}, { path } = V;
  if (!path) {
    if (!folderNow()) { V.recent = null; rerender(); return; }
    const r = await api('recent', { folder: folderNow() }); if (V.asked !== asked) return;
    Object.assign(V, r.ok ? { recent: r.files, error: '' } : { error: r.error }); rerender(); return;
  }
  const r = await api('list', { path }), text = await onDisk(path); if (V.asked !== asked) return;
  if (!r.ok) { V.error = r.error; rerender(); return; }
  Object.assign(V, { list: r.versions, gone: text === null });
  if (!r.versions.some((v) => v.at === V.at)) {
    const newest = r.versions[0] && await api('get', { path, id: r.versions[0].id }); if (V.asked !== asked) return;
    V.at = firstShown(r.versions, newest?.ok && newest.text === text); V.diff = null;
  }
  const mineIs = r.versions.find((v) => v.at === V.at);
  if (!mineIs) { rerender(); return; }
  const older = V.against === 'before' ? olderThan(V.list, V.at) : null, d = { patch: null, error: '', start: V.diff ? '' : start, change: V.diff?.change, changes: V.diff?.changes };
  const [mine, other] = await Promise.all([api('get', { path, id: mineIs.id }), older ? api('get', { path, id: older.id }) : null]); if (V.asked !== asked) return;
  if (!mine.ok || other?.ok === false) d.error = mine.error || other.error;
  else d.patch = V.against === 'before' ? patchOf(other?.text ?? '', mine.text) : patchOf(mine.text, text ?? '');
  V.diff = d; rerender(); arriveAt(diffEl(), d);
}
function show(at, start) { V.at = at; V.diff = null; rerender(); return loadVersions({ start }); }
// On to the next older version → whether there is one
function step(by, start) { const next = V.list?.[V.list.findIndex((v) => v.at === V.at) + by]; if (next) show(next.at, start); return !!next; }
export function stepVersionDiff(by) { const el = diffEl(); if (!V.diff || !el) return; if (!stepChange(el, V.diff, by)) step(by, by > 0 ? 'first' : 'last'); }
scrollable('local-history', { find: diffEl, next: () => step(1), showing: () => (V.diff ? V.at : null) });

// Something was saved, or changed on disk
let soon = 0;
export function versionsMoved() { if (!showing('versions')) return; clearTimeout(soon); soon = setTimeout(loadVersions, 400); }

function tell() { window.electronAPI.localHistory('set', { ...HISTORY_DEFAULTS, ...DB.settings.localHistory }); }
export const initLocalHistory = tell;
export function onHistorySetting(el) {
  if (el.id !== 'set-history' && el.id !== 'set-history-days') return false;
  DB.settings.localHistory = { ...HISTORY_DEFAULTS, ...DB.settings.localHistory, ...(el.id === 'set-history' ? { on: el.checked } : { days: +el.value }) };
  saveDB(); tell(); renderPage('settings'); return true;
}

export const localHistoryActions = {
  'open-versions'() { return openVersions(''); },
  'lh-recent'() { V.path = ''; V.recent = null; rerender(); return loadVersions(); },
  'lh-file'(d) { return openVersions(joinPath(folderNow(), d.path)); },
  'lh-open'() { openFile(V.path); },
  'lh-version'(d) { return show(+d.at, 'first'); },
  'lh-split'() { V.split = !V.split; rerender(); },
  async 'lh-restore'() {
    const { path } = V, id = V.list.find((v) => v.at === V.at)?.id; if (!id) return;
    const open = openFiles.get(path); // of a deleted file the tab holds the last text, and asks if that differs from what comes back
    if (open?.dirty && open.outside !== 'gone') { notify(`${baseName(path)} has unsaved changes. Save or undo them first.`, 'error', 7000); return; }
    const r = await api('restore', { path, id }); if (!r.ok) { notify(`Not restored: ${r.error}`, 'error', 9000); return; }
    const after = await api('list', { path }), undo = after.versions?.[1]?.id;
    notify(`Restored ${baseName(path)}`, 'info', 8000, undo && undo !== id && !V.gone ? { label: 'Undo', run: async () => { const u = await api('restore', { path, id: undo }); if (!u.ok) notify(u.error, 'error'); window.dispatchEvent(new Event('focus')); V.at = 0; loadVersions(); } } : undefined);
    window.dispatchEvent(new Event('focus')); // open files look at the disk again
    V.at = 0; V.diff = null;
    await loadVersions();
  },
  'lh-forget'() {
    const { path } = V;
    openModal({ title: `Forget the versions of ${baseName(path)}?`, ok: 'Forget them', cancel: true, fields: [], hint: 'The file itself stays as it is. Its earlier versions are deleted and can\'t be brought back.',
      onOk: async () => { const r = await api('remove', { path }); if (!r.ok) notify(r.error, 'error'); V.at = 0; V.diff = null; loadVersions(); } });
  },
};
export function onVersionsInput(el) { if (el.id !== 'lh-filter') return false; V.filter = el.value; rerender(); return true; }
export function onVersionsChange(el) { if (el.id !== 'lh-against') return false; V.against = el.value; V.diff = null; loadVersions(); return true; }
