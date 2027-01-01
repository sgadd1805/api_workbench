// Automatic cleanup (retention.js, main/retention.js): pins, and turning it on once the list of what would go was seen.
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB } from '../store.js';
import { openModal } from '../modal.js';
import { renderPage, renderPanel } from '../views/index.js';
import { panelShows } from '../views/panel.js';
import { sizeText } from '../views/space.js';
import { kept, loadKept, setPin, isPinned, planHtml, wantedLimits, KINDS } from '../retention.js';
import { measure } from './space.js';
import { loadRuns } from './runs.js';

const api = () => window.electronAPI;
const copy = (limits) => Object.fromEntries(KINDS.map(([k]) => [k, { ...limits[k] }]));
const forgetWaiting = () => { if (DB.settings.cleanup) { delete DB.settings.cleanup; saveDB(); } };
const things = (n) => `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}`;

async function agree(limits, plan) {
  kept.busy = 'Deleting…'; renderPage('space');
  const r = await api().retention('on', { limits, seen: plan.groups.flatMap((g) => g.gone.map((x) => x.id)) });
  kept.busy = ''; if (r.ok) { kept.editing = null; forgetWaiting(); }
  await loadKept(); await measure();
  if (S.runs.for) await loadRuns();
  if (!r.ok) return notify(`Automatic cleanup isn't on: ${r.error}`, 'error', 9000);
  if (r.failed.length) return notify(`Automatic cleanup is on, but ${things(r.failed.length)} couldn't be deleted: ${r.failed[0]}`, 'error', 9000);
  notify(`Automatic cleanup is on${r.count ? `. ${things(r.count)} deleted, ${sizeText(r.bytes)} freed` : ''}`);
}

export const retentionActions = {
  async 'retention-pin'(d) {
    const r = await setPin(d.kind, d.id, !isPinned(d.kind, d.id));
    if (!r.ok) return notify(r.error, 'error');
    renderPage(d.kind === 'snapshots' ? 'database' : 'tasks'); if (panelShows('runs')) renderPanel();
  },
  'retention-edit'() { kept.editing = copy(kept.settings.limits); renderPage('space'); },
  'retention-cancel'() { kept.editing = null; forgetWaiting(); renderPage('space'); },
  async 'retention-off'() {
    const r = await api().retention('off'); await loadKept(); renderPage('space');
    notify(r.ok ? 'Automatic cleanup is off. Your limits are kept for next time' : r.error, r.ok ? 'info' : 'error');
  },
  async 'retention-plan'() {
    if (kept.busy) return;
    const limits = copy(kept.editing || wantedLimits()), was = kept.settings.on;
    kept.busy = 'Looking…'; renderPage('space');
    const r = await api().retention('plan', { limits });
    kept.busy = ''; renderPage('space');
    if (!r.ok) return notify(r.error, 'error', 9000);
    const { plan } = r, n = plan.count;
    openModal({ title: was ? 'Use these limits?' : 'Turn on automatic cleanup?', wide: true, cancel: true, fields: [], html: planHtml(plan, limits, sizeText),
      hint: n ? `${n === 1 ? 'This one' : `These ${n.toLocaleString()}`} would be deleted now, and later ones as they pass your limits. Deleting can't be undone.` : 'Nothing is past these limits now. Later ones are deleted as they pass them, which can\'t be undone.',
      ok: `${was ? 'Use them' : 'Turn on'}${n ? ` and delete ${n.toLocaleString()} (${sizeText(plan.bytes)})` : ''}`, onOk() { agree(limits, plan); } });
  },
};

export function onRetentionChange(el) {
  const m = /^rt-(runs|pipelines|snapshots)-(last|days)$/.exec(el.id || ''); if (!m) return false;
  kept.editing ||= copy(wantedLimits());
  kept.editing[m[1]][m[2]] = el.value ? +el.value : null;
  return true;
}
