// Schedules (schedules.js says when they are due): starting what is due, and editing them on the Dashboard. The program that makes a run's
// file first is the one that runs it (main/schedules.js), as the desktop app and VS Code windows can share their data.
import { esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace, places, choosePlace, uid } from '../store.js';
import { taskState } from '../tasks.js';
import { lastRun } from '../pipelines.js';
import { SCHEDULE_DEFAULTS, dueNow, nextTime, nextTimes, scheduleProblem, timeText } from '../schedules.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { openMenu } from '../views/menu.js';
import { renderStatusBar } from '../views/index.js';
import { targetOf, refreshPanels } from '../views/dashboard.js';
import { showing } from '../groups.js';
import { runPipeline, runTaskOnce, pipelineRunning, pipelineActions } from './pipelines.js';
import { setPage } from './core.js';

const api = () => window.electronAPI;
const EVERY = 10000;
const page = uid(); // this load of the page
const held = new Set(), begun = new Map(); // schedules waiting for something to end; the ones this page runs: id → the time each was due
const show = () => { if (showing('dashboard')) refreshPanels(); };

async function readRuns() {
  const ids = places().flatMap((p) => p.schedules.map((s) => s.id));
  if (!ids.length) { S.dashboard.ran = {}; return true; }
  const r = await api().scheduleRuns({ ids, page }); if (!r?.ok) return false;
  S.dashboard.ran = Object.fromEntries(Object.entries(r.runs).map(([id, [last]]) => [id, last]));
  return true;
}

const goingOn = (s) => begun.has(s.id) || S.dashboard.ran[s.id]?.state === 'running' || (s.kind === 'task' ? ['starting', 'ready', 'stopping'].includes(taskState(s.targetId)) : lastRun(s.targetId)?.state === 'running');

// Claims and runs it. → false if another window has it
async function begin(p, s, due) {
  const target = targetOf(p, s);
  begun.set(s.id, due);
  try {
    const c = await api().scheduleClaim({ id: s.id, due, page });
    if (!c?.ok) { notify(`A schedule couldn't run: ${c?.error}`, 'error', 8000); return true; }
    if (!c.claimed) return false;
    await readRuns(); show();
    let r;
    try {
      r = !target ? { state: 'failed', message: `The ${s.kind} it runs was deleted` } : s.envId && !p.envs.some((e) => e.id === s.envId) ? { state: 'failed', message: 'Its environment was deleted' }
        : s.kind === 'task' ? await runTaskOnce(p, target, { envId: s.envId }) : await runPipeline(p, target, { envId: s.envId, unattended: true });
    } catch (err) { r = { state: 'failed', message: err.message }; }
    await api().scheduleFinish({ id: s.id, due, state: r.state, message: r.message });
    const name = target?.name || 'A schedule', bad = r.state === 'failed';
    if (s.notify !== 'never' && bad) api().alertsTell({ title: `${name} failed`, body: r.message || '', target: { place: p.id, kind: 'schedule', item: s.id } }); // where this window isn't the one in front
    if (s.notify === 'always' || (s.notify === 'fail' && bad)) notify(`${name}: ${bad ? r.message || 'failed' : r.state}`, bad ? 'error' : 'info', 10000, { label: 'Show', run: () => reveal(p, s) });
    return true;
  } finally { begun.delete(s.id); await readRuns(); show(); renderStatusBar(); }
}
export function reveal(p, s) {
  choosePlace(p); if (!targetOf(p, s)) return setPage('dashboard');
  if (s.kind === 'pipeline') { pipelineActions['pipeline-select']({ id: s.targetId }); return pipelineActions['pipeline-tab']({ tab: lastRun(s.targetId) ? 'run' : 'earlier' }); }
  S.tasks.id = s.targetId; return setPage('tasks');
}

let looking = false;
export async function checkSchedules(now = Date.now()) {
  if (looking) return; looking = true;
  try {
    const all = places().flatMap((p) => p.schedules.filter((s) => s.on).map((s) => ({ p, s })));
    if (!all.length || !(await readRuns())) return;
    for (const { p, s } of all) {
      const d = dueNow(s, S.dashboard.ran[s.id]?.due, now); if (!d) continue;
      const pass = (state, message) => api().scheduleClaim({ id: s.id, due: d.due, state, message, page });
      if (d.missed && s.missed === 'skip' && !held.has(s.id)) { await pass('missed', 'API Workbench wasn\'t open, or the computer was asleep'); continue; }
      if (goingOn(s)) { if (s.busy === 'wait') held.add(s.id); else await pass('skipped', 'The last run was still going'); continue; }
      if (s.kind === 'pipeline' && pipelineRunning()) { held.add(s.id); continue; } // pipelines run one at a time: when that one has ended
      held.delete(s.id); begin(p, s, d.due);
      if (s.kind === 'pipeline') await new Promise((r) => { setTimeout(r, 300); }); // it is known to run before the next one is looked at
    }
    await readRuns();
  } catch (err) { console.warn('Schedules:', err); } finally { looking = false; show(); renderStatusBar(); }
}
export function initSchedules() { api().scheduleTidy({ ids: places().flatMap((p) => p.schedules.map((s) => s.id)) }); checkSchedules(); setInterval(checkSchedules, EVERY); }

export function scheduleStatusItem() {
  const p = currentPlace(), now = Date.now(), next = p.schedules.filter((s) => s.on && targetOf(p, s)).map((s) => ({ s, t: nextTime(s, now) })).filter((x) => x.t !== null).sort((a, b) => a.t - b.t)[0];
  return next ? `<button class="status-item" data-action="open-dashboard" title="The next scheduled run">next: ${esc(targetOf(p, next.s).name)} ${esc(timeText(next.t, now))}</button>` : '';
}

// ---- editing
const NAMES = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];
const option = ([value, label]) => ({ value, label });
function fromForm(v, old) {
  const [kind, targetId] = [v.target.slice(0, v.target.indexOf(':')), v.target.slice(v.target.indexOf(':') + 1)];
  return { ...SCHEDULE_DEFAULTS, ...old, kind, targetId, every: v.every, minutes: Math.round(+v.minutes) || 0, from: v.from, to: v.to, days: v.days.map(Number), at: v.at, cron: v.cron.trim(), envId: v.envId ?? '', busy: v.busy, missed: v.missed, notify: v.notify };
}
// old: the schedule being changed; draft: what was entered, when something in it has to be put right
export function openScheduleForm(old = null, draft = null, target = '') {
  const p = currentPlace(), s = draft || old || { ...SCHEDULE_DEFAULTS };
  const targets = [...p.pipelines.map((x) => [`pipeline:${x.id}`, `${x.name} (pipeline)`]), ...p.tasks.map((x) => [`task:${x.id}`, `${x.name} (task)`])];
  if (!targets.length) return notify('Add a pipeline or a task first: a schedule runs one of them', 'info', 7000, { label: '+ Pipeline', run: () => pipelineActions['pipeline-new']() });
  const now = s.targetId ? `${s.kind}:${s.targetId}` : target || targets[0][0], gone = !targets.some(([v]) => v === now);
  openModal({ title: old ? 'Change schedule' : 'New schedule', ok: old ? 'Save' : 'Add schedule', wide: true, fields: [
    { key: 'target', label: 'Run', type: 'select', value: now, options: [...(gone ? [[now, '(deleted: choose another)']] : []), ...targets].map(option) },
    { key: 'every', label: 'How often', type: 'radio', inline: true, value: s.every, options: [['minutes', 'Every few minutes'], ['day', 'Every day'], ['days', 'Chosen days'], ['cron', 'Cron']].map(option) },
    { key: 'minutes', label: 'Minutes between runs', type: 'number', value: s.minutes, when: ['every', 'minutes'] },
    { key: 'from', label: 'From (empty = midnight)', type: 'time', value: s.from, when: ['every', 'minutes'] },
    { key: 'to', label: 'To (empty = the end of the day)', type: 'time', value: s.to, when: ['every', 'minutes'] },
    { key: 'days', label: 'Days', type: 'checklist', inline: true, options: NAMES.map(([value, label]) => ({ value, label, checked: s.days.includes(+value) })), when: ['every', 'days'] },
    { key: 'at', label: 'At', type: 'time', value: s.at, when: (get) => ['day', 'days'].includes(get('every')) },
    { key: 'cron', label: 'Cron line: minute, hour, day of the month, month, day of the week', value: s.cron, placeholder: '0 7 * * 1-5', when: ['every', 'cron'] },
    { key: 'next', label: 'Next runs, in this computer\'s time', type: 'note' },
    ...(p.envs.length ? [{ key: 'envId', label: 'Environment', type: 'select', value: s.envId, options: [['', 'The active one at that time'], ...p.envs.map((e) => [e.id, e.name])].map(option) }] : []),
    { key: 'busy', label: 'If the last run is still going', type: 'select', value: s.busy, options: [['skip', 'Skip this run'], ['wait', 'Run when it has ended']].map(option) },
    { key: 'missed', label: 'If a run was missed', type: 'select', value: s.missed, options: [['run', 'Run once when the app opens or the computer wakes'], ['skip', 'Skip it']].map(option), hint: 'Schedules only run while the app or VS Code is open and the computer is awake.' },
    { key: 'notify', label: 'Tell me', type: 'select', value: s.notify, options: [['fail', 'Only when it fails'], ['always', 'Each time it has run'], ['never', 'Never']].map(option) },
  ],
  follow(get, put) {
    const x = fromForm({ target: get('target'), every: get('every'), minutes: get('minutes'), from: get('from'), to: get('to'), days: get('days'), at: get('at'), cron: get('cron') }, null), why = scheduleProblem(x), t = Date.now();
    put('next', why ? `<span class="warn-text">${esc(why)}</span>` : esc(nextTimes(x, t, 3).map((k) => timeText(k, t, { soon: false })).join(', ')));
  },
  onOk(v) {
    const x = fromForm(v, old), why = scheduleProblem(x); if (why) { notify(why, 'error', 7000); return openScheduleForm(old, x); }
    const timing = ({ kind, targetId, every, minutes, from, to, days, at, cron }) => JSON.stringify([kind, targetId, every, minutes, from, to, days, at, cron]);
    if (!old) p.schedules.push({ ...x, id: uid(), on: true, since: Date.now() });
    else { const now2 = p.schedules.find((k) => k.id === old.id); if (now2) Object.assign(now2, x, timing(x) !== timing(old) && { since: Date.now() }); }
    if (!p.dashboard.some((k) => k.source === 'schedule')) p.dashboard.unshift({ id: 'schedule', source: 'schedule', w: 8 });
    saveDB(); setPage('dashboard'); readRuns().then(show);
  } });
}

const find = (d) => currentPlace().schedules.find((s) => s.id === d.id);
export const scheduleActions = {
  'schedule-new'(d) { openScheduleForm(null, null, d?.target); },
  'schedule-edit'(d) { const s = find(d); if (s) openScheduleForm(s); },
  'schedule-toggle'(d) { const s = find(d); if (!s) return; s.on = !s.on; if (s.on) s.since = Date.now(); saveDB(); show(); renderStatusBar(); },
  async 'schedule-run'(d) {
    const s = find(d), p = currentPlace(); if (!s) return;
    const other = s.kind === 'pipeline' && pipelineRunning();
    if (goingOn(s) || other) return notify(`${other ? other.name : targetOf(p, s)?.name} is still running`, 'error');
    await begin(p, s, Date.now());
  },
  'schedule-menu'(d, el) {
    const s = find(d), p = currentPlace(); if (!s) return; const t = targetOf(p, s);
    openMenu([{ label: 'Change…', run: () => openScheduleForm(s) }, { label: `Open its ${s.kind}`, disabled: !t, run: () => reveal(p, s) }, { sep: true },
      { label: 'Delete schedule', danger: true, run: () => undoable(`Deleted the schedule of ${t?.name || 'something deleted'}`, () => { p.schedules = p.schedules.filter((x) => x.id !== s.id); }) }], el);
  },
};
