// Runs tab: a task repeated with different options (repeat.js has the order, the checks and the numbers; views/repeat.js draws them).
// Each run starts as Start does and is a recorded run, so its log, settings and database changes can be opened afterwards.
import { $, copyText, flashDone } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { isCredentialName } from '../../shared/redact.js';
import { S, saveDB, currentPlace, uid } from '../store.js';
import { taskState, taskInfo, endedWhy } from '../tasks.js';
import { VARY, newRepeat, newOption, optionTask, repeatProblem, startRepeat } from '../repeat.js';
import { renderPage } from '../views/index.js';
import { openMenu } from '../views/menu.js';
import { startHtml, tableMarkdown, going, changedRows } from '../views/repeat.js';
import { openModal } from '../modal.js';
import { until, checkedDef } from './pipelines.js';
import { loadRuns } from './runs.js';

const api = () => window.electronAPI;
const task = () => { const p = currentPlace(); return p.tasks.find((t) => t.id === S.tasks.id) || (S.tasks.id ? null : p.tasks[0]) || null; };
const shown = () => { const t = task(); return t?.repeats.find((r) => r.id === S.runs.repeat) || null; };
const redraw = () => { saveDB(); renderPage('tasks'); };
const isUp = (id) => !['stopped', 'failed'].includes(taskState(id));
export const isRepeating = (taskId) => going.taskId === taskId;

// ---- running them

// Starts a task and waits for its end. ms: it is stopped after that long (0 = never) → { ok: false, message, rows? } | { ok: true, runId, late, info }
async function runToEnd(p, t, signal, { repeat = null, ms = 0 } = {}) {
  const { def, problem } = await checkedDef(p, t); if (problem) return { ok: false, message: problem };
  if (signal.aborted) return { ok: false, message: 'Stopped' };
  const halt = () => api().taskStop(t.id); let late = false, timer = 0;
  signal.addEventListener('abort', halt); // also while its first snapshot is being taken
  try {
    const r = await api().taskStart(repeat ? { ...def, repeat } : def);
    if (!r.ok) return { ok: false, message: r.error, rows: r.startingData };
    if (ms) timer = setTimeout(() => { late = true; halt(); }, ms);
    const never = new AbortController().signal; // a stopped one is waited for too: its log and last snapshot are still being saved
    const info = await until(() => { const x = taskInfo(t.id); return x.startedAt === r.startedAt && ['stopped', 'failed'].includes(x.state) ? { ...x } : null; }, never);
    return { ok: true, runId: r.runId, late, info };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', halt); }
}

// Its record once it is completely saved. The next reset would otherwise change rows that its last snapshot is still reading.
async function saved(t, id) {
  for (;;) {
    const r = await api().jobRunList({ taskIds: [t.id] });
    if (!r.ok) throw new Error(r.error);
    const run = r.runs.find((x) => x.id === id);
    if (!run) throw new Error('The recorded run was deleted');
    if (run.state !== 'running' && !run.pending) return run;
    await new Promise((done) => { setTimeout(done, 200); });
  }
}

async function start(p, t) {
  const rep = structuredClone(t.repeat), set = p.dbSnapshots.find((x) => x.id === rep.snapshots), was = structuredClone(t); // as they are now, whatever is edited meanwhile
  const exec = {
    async reset(at, signal) {
      Object.assign(going, at, { resetting: true }); renderPage('tasks');
      const r = p.tasks.find((x) => x.id === rep.resetId); if (!r) return { ok: false, message: 'The task that runs before each run was deleted' };
      if (isUp(r.id)) return { ok: false, message: `${r.name} is already running` };
      const res = await runToEnd(p, r, signal);
      if (!res.ok) return res;
      const bad = res.info.state !== 'stopped' || res.info.exitCode !== 0 || res.info.problem;
      return bad ? { ok: false, message: `${r.name}, which runs before each run, failed. ${endedWhy(res.info)}` } : { ok: true };
    },
    async run({ option, n, first }, signal) {
      Object.assign(going, { option, n, resetting: false }); renderPage('tasks');
      const res = await runToEnd(p, optionTask(was, rep, option), signal, { ms: rep.limitMin * 60000, repeat: { id: live.record.id, option, n, first: first && { taskId: t.id, id: first } } });
      if (res.rows) changedRows.set(live.record.id, res.rows);
      if (!res.ok) return { ok: false, message: res.message, changed: !!res.rows };
      const run = await saved(t, res.runId);
      if (n === 1 && run.before) {
        const l = await api().dbSnapshotList({ setId: run.setId }), snap = l.ok && l.snapshots.find((x) => x.id === run.before);
        if (snap) live.record.rows = snap.counts.reduce((k, c) => k + c.rows, 0);
      }
      return { ok: true, id: run.id, state: run.state, late: res.late && run.state === 'stopped' };
    },
  };
  const live = startRepeat({ rep, set: set?.name || '', exec, changed: redraw });
  Object.assign(going, { taskId: t.id, id: live.record.id, stop: live.stop, option: 0, n: 1, resetting: !!rep.resetId, stopping: false });
  t.repeats.unshift(live.record);
  S.runs.repeat = live.record.id; S.runs.changedShown = false; redraw();
  const record = await live.done;
  Object.assign(going, { taskId: null, id: null, stop: null });
  saveDB(); await loadRuns(); renderPage('tasks');
  const { stop } = record;
  notify(!stop ? `${t.name}: all ${record.options.length * record.times} runs are done` : stop.kind === 'user' ? `${t.name}: repeated runs stopped` : `${t.name}: repeated runs stopped at run ${stop.n}`, stop && stop.kind !== 'user' ? 'error' : 'info', 8000);
}

// ---- buttons and fields

const setup = () => (S.runs.repeat === 'setup' ? task()?.repeat : null);
const drawStart = () => { const t = task(); if ($('rep-start')) $('rep-start').innerHTML = startHtml(currentPlace(), t); };

export const repeatActions = {
  'repeat-open'(d) {
    const t = task(); if (!t) return;
    if (d.id) { S.runs.repeat = d.id; return renderPage('tasks'); }
    t.repeat ||= newRepeat({ snapshots: t.snapshots });
    S.runs.repeat = 'setup'; redraw();
  },
  'repeat-close'() { S.runs.repeat = null; renderPage('tasks'); },
  'repeat-option-add'() { const r = setup(); if (r) { r.options.push(newOption()); redraw(); } },
  'repeat-option-delete'(d) { const r = setup(); if (r) { r.options = r.options.filter((o, i) => !i || o.id !== d.id); redraw(); } },
  'repeat-vary-add'(_d, el) {
    const r = setup(), t = task(); if (!r) return;
    const add = (kind, name = '') => { const v = { id: uid(), kind, name }; r.vary.push(v); redraw(); if (kind === 'env' && !name) $(`rep-name-${v.id}`)?.focus(); };
    const has = (kind, name) => r.vary.some((v) => v.kind === kind && (kind !== 'env' || v.name === name));
    openMenu([...['command', 'jvmOpts', 'profile'].map((kind) => ({ label: VARY[kind], disabled: has(kind), run: () => add(kind) })), { sep: true },
      ...t.env.filter((e) => e.on && e.k && !isCredentialName(e.k)).map((e) => ({ label: `Variable ${e.k}`, hint: e.v, disabled: has('env', e.k), run: () => add('env', e.k) })),
      { label: 'Another variable…', run: () => add('env') }], el);
  },
  'repeat-vary-delete'(d) { const r = setup(); if (!r) return; r.vary = r.vary.filter((v) => v.id !== d.id); for (const o of r.options) delete o.values[d.id]; redraw(); },
  'repeat-start'() {
    const p = currentPlace(), t = task(); if (!setup()) return;
    const why = going.taskId ? 'Another task is being repeated: wait for it, or stop it' : isUp(t.id) ? `${t.name} is running: stop it first` : repeatProblem(p, t, t.repeat);
    if (why) return notify(why, 'error', 8000);
    start(p, t);
  },
  'repeat-stop'() { if (going.stop) { going.stopping = true; going.stop(); renderPage('tasks'); } },
  'repeat-rows'() { S.runs.changedShown = !S.runs.changedShown; renderPage('tasks'); },
  async 'repeat-copy'(_d, el) { const r = shown(); if (r) { await copyText(tableMarkdown(task(), r)); flashDone(el); } },
  'repeat-delete'() {
    const t = task(), rec = shown(); if (!rec || going.id === rec.id) return;
    const mine = (S.runs.list || []).filter((x) => x.repeat?.id === rec.id);
    openModal({ title: 'Delete this table and its runs?', ok: 'Delete', cancel: true, fields: [], hint: `${mine.length} recorded run${mine.length === 1 ? '' : 's'} with ${mine.length === 1 ? 'its log' : 'their logs'} and database snapshots go too. This can't be undone.`, async onOk() {
      for (const x of mine) { const r = await api().jobRunDelete({ taskId: x.taskId, id: x.id }); if (!r.ok) { notify(r.error, 'error'); return loadRuns(); } }
      t.repeats = t.repeats.filter((x) => x !== rec); changedRows.delete(rec.id); S.runs.repeat = null; saveDB(); await loadRuns(); renderPage('tasks');
    } });
  },
};

const number = (text) => (/^\s*\d+\s*$/.test(text) ? Number(text) : NaN);
export function onRepeatInput(el) {
  const r = el.id?.startsWith('rep-') && el.matches('input[type=text]') ? setup() : null; if (!r) return false;
  const o = r.options.find((x) => x.id === el.dataset.option), v = r.vary.find((x) => x.id === el.dataset.vary);
  if (o && v) o.values[v.id] = el.value; else if (o) o.name = el.value; else if (v) v.name = el.value.trim();
  else if (el.id === 'rep-times') r.times = number(el.value); else if (el.id === 'rep-limit') r.limitMin = number(el.value);
  saveDB(); drawStart();
  return true;
}
export function onRepeatChange(el) {
  const r = el.id?.startsWith('rep-') ? setup() : null; if (!r) return false;
  const key = { 'rep-order': 'order', 'rep-reset': 'resetId', 'rep-snapshots': 'snapshots', 'rep-onFail': 'onFail' }[el.id];
  if (key) { r[key] = el.value; redraw(); }
  return true;
}
