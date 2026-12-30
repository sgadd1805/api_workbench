// Markdown history (views/mdhistory.js): reading it, and opening or taking off its files.
import { notify } from '../../shared/notify.js';
import { DB, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { openModal } from '../modal.js';
import { recentFiles } from '../recentfiles.js';
import { mdHistory as H, onMdHistory, ROWS } from '../mdhistory.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { setPage } from './core.js';
import { openFile } from './files.js';

const api = (op, args) => window.electronAPI.mdHistory(op, args);
const rerender = () => { const el = pageEl('mdhistory'); if (el) keepingPlace(el, () => renderPage('mdhistory')); };

async function load() {
  const asked = H.asked = {}, r = await api('list'); if (H.asked !== asked) return;
  Object.assign(H, r.ok ? { entries: r.entries, gone: new Set(r.gone), error: '' } : { error: r.error }); rerender();
}
async function change(op, args) { const r = await api(op, args); if (!r.ok) notify(r.error, 'error', 7000); return load(); }
const again = () => { if (showing('mdhistory') && !document.hidden) load(); };

export async function initMdHistory() {
  onMdHistory(again);
  window.addEventListener('focus', again); document.addEventListener('visibilitychange', again); // VS Code may have added to it
  // What the app still knows from before there was a history
  if (DB.settings.mdHistoryBegun) return;
  if ((await api('before', { paths: recentFiles() })).ok) { DB.settings.mdHistoryBegun = true; saveDB(); }
}
export function onMdHistoryInput(el) { if (el.id !== 'mh-filter') return false; H.filter = el.value; H.rows = ROWS; rerender(); return true; }

export const mdHistoryActions = {
  'open-mdhistory'() { setPage('mdhistory'); return load(); },
  async 'mdhistory-pick'({ path }) { const r = await api('open', { path }); if (r.here) openFile(path); else if (!r.ok) { notify(r.error, 'error'); load(); } },
  'mdhistory-by'({ by }) { H.by = by; H.rows = ROWS; rerender(); },
  'mdhistory-more'() { H.rows += ROWS; rerender(); },
  'mdhistory-forget'({ path }) { return change('forget', { path }); },
  'mdhistory-clear'() { openModal({ title: 'Clear the Markdown history?', ok: 'Clear', cancel: true, fields: [], hint: 'Every file and time in it goes, here and in VS Code. The files themselves stay. This cannot be undone.', onOk: () => { change('clear'); } }); },
};
