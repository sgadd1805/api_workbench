// AWS Batch: signing in, reading the list and the open job, and following a job that is still going.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, currentProject, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { awsState, isOver, logText, mergeJobs } from '../aws.js';
import { openModal } from '../modal.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { scrollable } from '../autoscroll.js';
import { setPage } from './core.js';

const now = () => awsState(currentProject()?.id || '');
const at = (p) => ({ project: p.id, source: p.aws.source, profile: p.aws.profile, region: p.aws.region, caFile: p.aws.caFile, proxy: p.aws.proxy });
function rerender(st) {
  if (st !== now()) return; // another project is in front by now
  const el = pageEl('aws'), open = el?.querySelector('.aws-more')?.open, draw = () => renderPage('aws');
  if (!el) return draw();
  keepingPlace(el, draw);
  const more = pageEl('aws')?.querySelector('.aws-more'); if (more && open) more.open = true;
}
// Asks for the project p. An answer that says the sign-in is over brings the sign-in back.
async function ask(p, st, op, args = {}) {
  const r = await window.electronAPI.aws(op, { ...args, ...at(p) });
  if (!r.ok && r.signIn && st.me?.ready) { st.me = await window.electronAPI.aws('state', at(p)); rerender(st); }
  return r;
}

async function readList(p, st, { more = false } = {}) {
  const l = st.list; if (!p.aws.queue) { Object.assign(l, { items: null, next: '', error: '', loading: false }); return rerender(st); }
  const asked = l.asked = {}; Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 'jobs', { queue: p.aws.queue, name: p.aws.jobName, show: st.show, next: more ? l.next : '' });
  if (l.asked !== asked) return null;
  Object.assign(l, { loading: false }, r.ok ? { items: mergeJobs(more ? l.items || [] : [], r.jobs), next: r.next } : { error: r.error, ...(!more && { items: null, next: '' }) });
  return rerender(st);
}
async function readQueues(p, st) {
  const r = await ask(p, st, 'queues'); Object.assign(st, r.ok ? { queues: r.queues, queuesError: '' } : { queuesError: r.signIn ? '' : r.error });
  if (r.ok && !p.aws.queue && r.queues.length === 1) { p.aws.queue = r.queues[0].name; saveDB(); readList(p, st); }
  rerender(st);
}
export async function loadAws({ again = false } = {}) {
  const p = currentProject(); if (!p) return renderPage('aws');
  const st = now();
  if (!st.me || again) { const me = await window.electronAPI.aws('state', at(p)); if (!me.ok) return notify(me.error, 'error'); st.me = { ...me, who: me.who || (st.me?.source === p.aws.source ? st.me.who : null), source: p.aws.source }; rerender(st); }
  if (!st.me.ready) return null;
  if (!st.queues || again) readQueues(p, st);
  if (!st.list.items || again) readList(p, st);
  if (st.open && again) readJob(p, st, st.open);
  return watch();
}
// Another project came to the front.
export function followAws() { if (showing('aws') && currentProject() && !now().me && !now().finding) { const st = now(); st.finding = true; loadAws().finally(() => { st.finding = false; }); } }

// ---- the open job
async function readJob(p, st, o) {
  const r = await ask(p, st, 'job', { job: o.id });
  if (st.open !== o) return;
  if (!r.ok) { o.error = r.error; return rerender(st); }
  const was = o.item; Object.assign(o, { item: r.item, error: '' });
  st.list.items = st.list.items?.map((j) => (j.id === o.id ? { ...j, status: r.item.status, started: r.item.started, stopped: r.item.stopped, exitCode: r.item.exitCode } : j)) || null;
  rerender(st);
  if (r.item.kind) { const c = await ask(p, st, 'children', { job: o.id, kind: r.item.kind }); if (st.open === o) { o.children = c; rerender(st); } return; }
  const { logs } = r.item, last = logs.at(-1); if (!last) return;
  // A new attempt is shown when the last one was; the log someone chose stays.
  const chosen = logs.find((l) => l.stream === o.log?.stream);
  if (!chosen || (was && o.log.stream === was.logs.at(-1)?.stream && last.stream !== o.log.stream)) await openLog(p, st, o, last); else await readNewer(p, st, o);
}
const logEl = () => $('aws-log-text');
const toEnd = () => { const el = logEl(); if (el) el.scrollTop = el.scrollHeight; };
async function openLog(p, st, o, { stream, group, region }) {
  const l = o.log = { stream, group, region, lines: null, older: '', newer: '', error: '' }; rerender(st);
  const r = await ask(p, st, 'log', { group, stream, logRegion: region });
  if (o.log !== l) return;
  Object.assign(l, r.ok ? { lines: r.lines, older: r.older, newer: r.newer } : { error: r.error });
  if (st.open === o) { rerender(st); toEnd(); }
}
// What was written since. A log that is at its end follows it.
async function readNewer(p, st, o) {
  const l = o.log; if (l.loading) return;
  if (!l.newer) return openLog(p, st, o, l);
  l.loading = true;
  const r = await ask(p, st, 'log', { group: l.group, stream: l.stream, logRegion: l.region, newer: l.newer });
  l.loading = false; if (o.log !== l || st.open !== o) return;
  if (!r.ok) { l.error = r.error; return rerender(st); }
  l.newer = r.newer; if (!r.lines.length && !l.error) return;
  const el = logEl(), end = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  l.error = ''; l.lines = [...l.lines, ...r.lines]; rerender(st); if (end) toEnd();
}
async function readOlder(p, st, o) {
  const l = o.log; if (!l?.older || l.loading) return;
  l.loading = true; rerender(st);
  const r = await ask(p, st, 'log', { group: l.group, stream: l.stream, logRegion: l.region, older: l.older });
  l.loading = false; if (o.log !== l || st.open !== o) return;
  if (!r.ok) { l.error = r.error; return rerender(st); }
  const el = logEl(), below = el ? el.scrollHeight - el.scrollTop : 0;
  Object.assign(l, { lines: [...r.lines, ...l.lines], older: r.older, error: '' }); rerender(st);
  if (logEl()) logEl().scrollTop = logEl().scrollHeight - below; // the same lines stay in view
}
scrollable('aws-log', { find: logEl });

let timer = null;
// While a job that is still going is on screen, it's read again.
function watch() {
  clearTimeout(timer); timer = setTimeout(async () => {
    const p = currentProject(), st = now(), o = st.open;
    if (!showing('aws')) return; // opening the page starts it again
    if (p && !document.hidden && st.me?.ready && o?.item && !isOver(o.item.status)) await readJob(p, st, o);
    watch();
  }, 10_000);
}

// ---- signing in
const HOW = [['pasted', 'Temporary credentials that I paste'], ['profile', 'A profile from my AWS files'], ['env', 'The environment variables this app was started with']];
async function signInModal(p, typed = {}) {
  const st = now(), me = await window.electronAPI.aws('state', at(p)); if (!me.ok) return notify(me.error, 'error');
  const v = { source: p.aws.source || 'pasted', text: '', profile: p.aws.profile, region: p.aws.region || me.region, caFile: p.aws.caFile, proxy: p.aws.proxy, ...typed };
  return openModal({ title: 'Sign in to AWS', ok: 'Sign in', hint: 'Pasted credentials stay in memory until you sign out, they expire or the app closes. They are not saved in the project, exports or logs.',
    fields: [{ key: 'source', label: 'With', type: 'select', value: v.source, options: HOW.map(([value, label]) => ({ value, label })) },
      { key: 'text', label: 'Pasted: the access key id, secret access key and session token, in any form AWS gives them', type: 'secret', value: v.text },
      { key: 'profile', label: `Profile${me.profiles.length ? '' : ' (none found in your AWS files)'}`, value: v.profile, suggest: me.profiles.map((x) => x.name) },
      { key: 'region', label: 'Region, such as eu-west-1 (empty: the profile\'s own)', value: v.region },
      { key: 'caFile', label: 'CA certificate file, if your company has its own', value: v.caFile }, { key: 'proxy', label: 'Proxy, if one is needed (http://host:port)', value: v.proxy }],
    async onOk(f) {
      // What was pasted is used, whatever the list above it says.
      const next = { ...p.aws, source: f.text.trim() ? 'pasted' : f.source, profile: f.profile.trim(), region: f.region.trim(), caFile: f.caFile.trim(), proxy: f.proxy.trim() };
      notify('Asking AWS…');
      const r = await window.electronAPI.aws('signIn', { ...at({ ...p, aws: next }), text: f.text });
      if (!r.ok) { notify(`Not signed in. ${r.error}`, 'error', 10000); if (!S.modal) signInModal(p, f); return null; } // with what was typed
      const same = p.aws.region === next.region && p.aws.source === next.source && p.aws.profile === next.profile;
      p.aws = next; saveDB(); notify(r.who?.name ? `Signed in as ${r.who.name}` : 'Signed in to AWS');
      Object.assign(st, { me: { source: next.source, who: r.who }, queues: null, ...(!same && { open: null }) }); st.list.items = null;
      return loadAws({ again: true });
    } });
}

// ---- actions
const withProject = (fn) => (d, el) => { const p = currentProject(); return p ? fn(p, now(), d, el) : null; };
export const awsActions = {
  'open-aws'() { setPage('aws'); return loadAws(); },
  'aws-sign-in': withProject((p) => signInModal(p)),
  'aws-sign-out': withProject(async (p, st) => { await window.electronAPI.aws('signOut', at(p)); Object.assign(st, { me: null, queues: null, open: null }); st.list.items = null; notify('The AWS credentials are forgotten'); return loadAws(); }),
  'aws-refresh'() { return loadAws({ again: true }); },
  'aws-more': withProject((p, st) => readList(p, st, { more: true })),
  'aws-open': withProject((p, st, d) => { const o = st.open = { id: d.id, back: d.back || '', times: st.open?.times }; rerender(st); watch(); return readJob(p, st, o); }),
  'aws-older': withProject((p, st) => readOlder(p, st, st.open)),
  'aws-times': withProject((_p, st) => { st.open.times = !st.open.times; rerender(st); }),
  'aws-log-end': toEnd,
  'aws-save': withProject(async (_p, st) => {
    const { item, log, times } = st.open, r = await window.electronAPI.saveTextFile(`${item.name}-${item.id.slice(0, 8)}.log`, `${logText(log.lines, times)}\n`);
    if (r.ok) notify(`Saved ${r.filePath}`); else if (!r.canceled) notify(`Could not save it: ${r.error}`, 'error', 8000);
  }),
};

const FIELD = { 'aws-queue': 'queue', 'aws-jobName': 'jobName' };
export const onAwsInput = (el) => !!FIELD[el.id];
export function onAwsChange(el) {
  const p = currentProject(), st = now(); if (!p) return false;
  if (el.id === 'aws-log') { const l = st.open.item.logs.find((x) => x.stream === el.value); if (l) openLog(p, st, st.open, l); return true; }
  if (el.id === 'aws-show') st.show = el.value; else if (FIELD[el.id]) { p.aws[FIELD[el.id]] = el.value.trim(); saveDB(); } else return false;
  st.list.items = null; readList(p, st); return true;
}
