// Job schedules: reading what AWS starts by itself, and how the runs of those jobs are going. Signing in is actions/aws.js.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { runKey } from '../../shared/jobschedules.js';
import { currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { POLICY, unread, wantRuns } from '../jobschedules.js';
import { ask, awsActions, here, isDrawing, loadAws, loadFor, needsReading, now, onAwsReload, readMe, rerender } from './aws.js';
import { setPage } from './core.js';

const TICK = 30_000; // how often 'in 32 min' is worked out again. AWS isn't asked for that.
const AT_ONCE = 4;
async function readRuns(p, st) {
  const l = st.sched, { runs } = l, left = wantRuns(l, Date.now()); for (const s of left) runs.set(runKey(s), { error: 'Reading…' });
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let s = left.shift(); s; s = left.shift()) { const r = await ask(p, st, 'jobRuns', { queue: s.queue, definition: s.definition }); runs.set(runKey(s), r.ok ? r : { error: r.error }); if (st.sched.runs === runs) rerender(st); }
  }));
}
async function read(p, st) {
  const l = st.sched, asked = l.asked = {}; Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 'schedules', { all: l.all });
  if (l.asked !== asked || st.sched !== l) return null;
  Object.assign(l, { loading: false }, r.ok ? { items: r.schedules, sources: r.sources, at: Date.now(), runs: new Map() } : { error: r.error, items: null, sources: null });
  if (r.ok && !l.items.some((s) => s.key === l.open)) l.open = '';
  if (r.ok && unread(l).length && !l.open) l.help = true; if (r.ok && !unread(l).length) l.help = false;
  rerender(st); return r.ok ? readRuns(p, st) : null;
}
let timer = null;
function tick() { clearTimeout(timer); timer = setTimeout(() => { if (!showing('jobschedules')) return; if (!document.hidden) rerender(now()); tick(); }, TICK); }

export async function loadSchedules({ again = false } = {}) {
  const p = currentPlace(), st = now(); tick();
  if (!await readMe(p, st, again)) return;
  st.read.jobschedules = true;
  if (!st.sched.items || again) read(p, st);
}
onAwsReload(() => { if (showing('jobschedules')) loadSchedules({ again: true }); });
export function followSchedules() { if (showing('jobschedules') && needsReading(now(), 'jobschedules')) loadFor(now(), 'jobschedules', loadSchedules); }

const show = (p, st, key) => { Object.assign(st.sched, { open: key, help: false }); rerender(st); return readRuns(p, st); };
export const jobScheduleActions = {
  'open-jobschedules'() { setPage('jobschedules'); return loadSchedules(); },
  'js-refresh'() { return loadSchedules({ again: true }); },
  'js-open': here((p, st, d) => show(p, st, d.id)),
  'js-help': here((_p, st) => { Object.assign(st.sched, { help: true, open: '' }); rerender(st); }),
  async 'js-copy'() { await copyText(POLICY); notify('Copied'); },
  'js-show': here((p, st, d) => { Object.assign(st.sched, { open: d.id, help: false }); setPage('jobschedules'); return loadSchedules({ again: true }); }),
  // The jobs of this schedule on the AWS Batch page, as if its queue and name were typed there
  'js-runs': here((p, st) => {
    const s = st.sched.items?.find((x) => x.key === st.sched.open); if (!s) return null;
    Object.assign(p.aws, { queue: s.queue, jobName: s.job }); saveDB(); Object.assign(st, { show: 'week', open: null }); st.list.items = null; setPage('aws'); return loadAws();
  }),
  'js-run': here((_p, _st, d) => { awsActions['open-aws'](); return awsActions['aws-open']({ id: d.id }); }),
};

export function onSchedulesInput(el) {
  if (el.id !== 'js-find') return false;
  const st = now(); st.sched.find = el.value.trim(); st.sched.typed = { find: el.value }; rerender(st); return true;
}
export function onSchedulesChange(el) {
  if (isDrawing() || !el.id?.startsWith('js-')) return false;
  const p = currentPlace(), st = now();
  if (el.id === 'js-all') { st.sched.all = el.value === 'all'; read(p, st); }
  if (el.id === 'js-close') { p.aws.closeMinutes = /^\d{1,5}$/.test(el.value.trim()) ? el.value.trim() : ''; saveDB(); rerender(st); }
  return true;
}
