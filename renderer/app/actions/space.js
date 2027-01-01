// Stored data: measuring and deleting what the app keeps (views/space.js, main/cleanup.js).
import { notify } from '../../shared/notify.js';
import { S } from '../store.js';
import { openModal } from '../modal.js';
import { clearHistory } from '../history.js';
import { clearAllTimings } from '../timings.js';
import { forgetLines } from '../tasks.js';
import { renderAll, renderPage, renderHistoryViews } from '../views/index.js';
import { space, CACHES, KEPT, sizeText, sumOf } from '../views/space.js';
import { loadKept } from '../retention.js';
import { setPage } from './core.js';
import { loadMeetings } from './meetings.js';
import { loadRuns } from './runs.js';
import { knowledgeCleared } from './knowledge.js';

const api = () => window.electronAPI;
export async function measure() {
  const [r] = await Promise.all([api().cleanupSizes(), loadKept()]);
  Object.assign(space, r.ok ? { sizes: r.kinds, error: '' } : { error: r.error });
  renderPage('space');
}
async function clearCaches() {
  if (space.busy) return;
  space.busy = 'caches'; renderPage('space');
  const before = await api().cleanupSizes(), r = await api().cleanupClear(CACHES.map(([k]) => k));
  forgetLines();
  space.busy = ''; await measure();
  if (!r.ok) { notify(`Not everything was cleared: ${r.error}`, 'error', 9000); return; }
  const freed = before.ok && space.sizes ? sumOf(before.kinds, CACHES) - sumOf(space.sizes, CACHES) : 0;
  notify(`Caches and logs cleared${freed > 0 ? `, ${sizeText(freed)} freed` : ''}`);
  renderAll();
}
async function remove(kind) {
  space.busy = kind; renderPage('space');
  let r = { ok: true };
  // The page holds these two itself, and main writes them shortly after.
  if (kind === 'history') { clearHistory(); S.history.id = null; renderHistoryViews(); } else if (kind === 'timings') clearAllTimings(); else r = await api().cleanupClear([kind]);
  if (kind === 'history' || kind === 'timings') await new Promise((done) => setTimeout(done, 700));
  if (kind === 'knowledge' && r.ok) knowledgeCleared();
  if (kind === 'recordings' && S.meetings.list) await loadMeetings();
  if (kind === 'runs') { S.runs.for = null; await loadRuns(); }
  space.busy = ''; await measure();
  if (r.ok) notify(`${KEPT.find(([k]) => k === kind)[1]} deleted`); else notify(`Not everything was deleted: ${r.error}`, 'error', 9000);
}

export const spaceActions = {
  'open-space'() { setPage('space'); return measure(); },
  'space-clear-caches'() { return clearCaches(); },
  'space-delete'(d) {
    const [kind, name, what] = KEPT.find(([k]) => k === d.kind);
    openModal({ title: `Delete ${name.toLowerCase()}?`, ok: `Delete ${sizeText(space.sizes[kind].bytes)}`, cancel: true, fields: [], hint: `${what} This cannot be undone.`, onOk: () => { remove(kind); } });
  },
};
