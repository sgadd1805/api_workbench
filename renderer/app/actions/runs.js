// Tasks page, Runs tab (views/runs.js): recorded runs, read from main/runs.js as they're needed.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { renderPage, renderPanel } from '../views/index.js';
import { panelShows } from '../views/panel.js';
import { runLogHtml, runLogNote, runWhen } from '../views/runs.js';
import { loadKept } from '../retention.js';
import { openModal } from '../modal.js';
import { onRepeatInput, onRepeatChange } from './repeat.js';

const R = () => S.runs;
const api = () => window.electronAPI;
const visible = () => (showing('tasks') && S.tasks.view === 'runs') || panelShows('runs');
const rerender = () => { if (S.tasks.view === 'runs') renderPage('tasks'); if (panelShows('runs')) renderPanel(); };
const closed = { id: null, run: null, log: null, filter: '', level: 'all', changes: null, other: '', compared: null, busy: '', error: '' };

// A repeat whose runs were all deleted, by automatic cleanup or by hand, has nothing left to show. One without an end may still be going.
function forgetEmptyRepeats(p, list) {
  const left = new Set(list.map((x) => x.repeat?.id)), gone = (x) => !left.has(x.id) && (x.ended || Date.now() - new Date(x.at) > 24 * 3600e3);
  for (const t of p.tasks) if (t.repeats?.some(gone)) { t.repeats = t.repeats.filter((x) => !gone(x)); saveDB(); }
}

export async function loadRuns() {
  const p = currentPlace();
  if (R().for !== p.id) Object.assign(R(), closed, { for: p.id, list: null, repeat: null });
  const [r] = await Promise.all([api().jobRunList({ taskIds: p.tasks.map((t) => t.id) }), loadKept()]);
  if (R().for !== p.id) return;
  Object.assign(R(), r.ok ? { list: r.runs, error: '' } : { error: r.error });
  if (r.ok) forgetEmptyRepeats(p, r.runs);
  rerender();
}

const ref = (id) => { const x = R().list?.find((y) => y.id === id); return x && { taskId: x.taskId, id }; };

async function loadRun() {
  const id = R().id, r = await api().jobRunOpen(ref(id));
  if (R().id !== id) return;
  Object.assign(R(), r.ok ? { run: r.run, error: '' } : { run: null, error: r.error });
  rerender();
}

// The newest request wins: a filter typed quickly starts several.
let asked = 0, typing = 0;
async function loadLog() {
  const st = R(), id = st.id, n = ++asked, target = ref(id); if (!target) return;
  const r = await api().jobRunLog({ ...target, filter: st.filter, level: st.level });
  if (st.id !== id || n !== asked) return;
  st.log = r.ok ? r : { error: r.error };
  if ($('run-log')) { $('run-log').innerHTML = runLogHtml(); $('run-log-note').textContent = runLogNote(); }
}

// Runs one comparison and shows it, unless another run was opened meanwhile.
async function work(key, busy, ask) {
  const st = R(), id = st.id; if (!id || st.busy) return;
  Object.assign(st, { changes: null, compared: null, busy }); rerender();
  const r = await ask();
  if (st.id !== id) return;
  st.busy = ''; st[key] = r.ok ? r : { error: r.error };
  rerender();
}

export const runActions = {
  async 'job-run-open'(d) {
    Object.assign(R(), closed, { id: d.id }); renderPage('tasks');
    await loadRun(); await loadLog();
  },
  'job-run-close'() { Object.assign(R(), closed); renderPage('tasks'); }, // back to the list, or the repeat it was opened from
  'job-run-changes'() { return work('changes', 'Comparing…', () => api().jobRunChanges(ref(R().id))); },
  'job-run-compare'(d = {}) { const a = ref(R().id), b = ref(R().other); if (a && b) return work('compared', 'Comparing…', () => api().jobRunCompare({ a, b, pairs: d.pairs })); },
  'job-run-delete'() {
    const { run } = R(), target = run && ref(run.id); if (!target) return;
    openModal({ title: `Delete the run of ${runWhen(run.startedAt)}?`, ok: 'Delete', cancel: true, fields: [], hint: 'Its log and the snapshots taken for it are deleted too. They can\'t be made again.', async onOk() {
      const r = await api().jobRunDelete(target);
      if (!r.ok) return notify(r.error, 'error');
      Object.assign(R(), closed); await loadRuns();
    } });
  },
};

export function onRunInput(el) {
  if (onRepeatInput(el)) return true;
  if (el.id !== 'run-filter') return false;
  R().filter = el.value;
  clearTimeout(typing); typing = setTimeout(loadLog, 250);
  return true;
}
export function onRunChange(el) {
  if (onRepeatChange(el)) return true;
  if (el.id === 'run-level') { R().level = el.value; loadLog(); return true; }
  if (el.id === 'run-pairs') { runActions['job-run-compare']({ pairs: el.value }); return true; }
  if (el.id === 'run-other') { Object.assign(R(), { other: el.value, compared: null }); renderPage('tasks'); return true; }
  return el.id === 'run-filter';
}

// A run started, ended, or got its last snapshot.
export function initRuns() {
  api().onJobRun(async ({ taskId }) => {
    if (!visible()) return;
    await loadRuns();
    if (R().run?.taskId === taskId) { await loadRun(); await loadLog(); }
  });
}
