// AWS Batch: signing in (for CloudWatch logs, S3, SQS and DynamoDB too: cloudwatch.js, s3.js, sqs.js, dynamo.js), reading the list and the open job, and following a job that is still going.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { awsState, freshStores, isOver, logText, mergeJobs, pageSignIn as at, showLocal, showsLocal, signInOf } from '../aws.js';
import { openModal } from '../modal.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { scrollable } from '../autoscroll.js';
import { setPage } from './core.js';

export const now = () => awsState(currentPlace().id);
// All the pages show who is signed in. A field that is replaced while it has the focus says it changed: that isn't the reader's doing (isDrawing).
let drawing = false; export const isDrawing = () => drawing;
export function rerender(st) { drawing = true; try { redraw(st); } finally { drawing = false; } }
function redraw(st) {
  if (st !== now()) return; // another project is in front by now
  for (const page of ['cloudwatch', 's3', 'sqs', 'ddb', 'jobschedules']) if (showing(page)) { const el = pageEl(page), draw = () => renderPage(page); if (el) keepingPlace(el, draw); else draw(); }
  if (!showing('aws')) return;
  const el = pageEl('aws'), open = el?.querySelector('.aws-more')?.open, draw = () => renderPage('aws');
  if (!el) return draw();
  keepingPlace(el, draw);
  const more = pageEl('aws')?.querySelector('.aws-more'); if (more && open) more.open = true;
}
// Asks for the project p. An answer that says the sign-in is over brings the sign-in back.
export async function ask(p, st, op, args = {}) {
  const r = await window.electronAPI.aws(op, { ...args, ...at(p) });
  if (r.ok) Object.assign(st, { sso: false, signInError: '' }); else if (r.sso) st.sso = true;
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
// Who is signed in → whether anyone is
export async function readMe(p, st, again) {
  if (!st.me || again) { const me = await window.electronAPI.aws('state', at(p)); if (!me.ok) { notify(me.error, 'error'); return false; } st.me = { ...me, who: me.who || (st.me?.source === at(p).source ? st.me.who : null), source: at(p).source }; rerender(st); }
  return st.me.ready;
}
export async function loadAws({ again = false } = {}) {
  const p = currentPlace(), st = now();
  if (!await readMe(p, st, again)) return null;
  st.read.aws = true;
  if (!st.queues || again) readQueues(p, st);
  if (!st.list.items || again) readList(p, st);
  if (st.open && again) readJob(p, st, st.open);
  return watch();
}
// Another project came to the front, or the sign-in changed while the page was behind another.
export const needsReading = (st, page) => !st.finding?.[page] && (!st.me || (st.me.ready && !st.read[page]));
export function loadFor(st, page, load) { (st.finding ||= {})[page] = true; load().finally(() => { st.finding[page] = false; }); }
export function followAws() { if (showing('aws') && needsReading(now(), 'aws')) loadFor(now(), 'aws', loadAws); }

// ---- the open job
const readers = new Set(); export const onJobRead = (fn) => readers.add(fn); // (p, st, open), each time AWS told of the open job
async function readJob(p, st, o) {
  const r = await ask(p, st, 'job', { job: o.id });
  if (st.open !== o) return;
  if (!r.ok) { o.error = r.error; return rerender(st); }
  const was = o.item; Object.assign(o, { item: r.item, error: '' });
  st.list.items = st.list.items?.map((j) => (j.id === o.id ? { ...j, status: r.item.status, started: r.item.started, stopped: r.item.stopped, exitCode: r.item.exitCode } : j)) || null;
  rerender(st); for (const fn of readers) fn(p, st, o);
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
    const p = currentPlace(), st = now(), o = st.open;
    if (!showing('aws')) return; // opening the page starts it again
    if (!document.hidden && st.me?.ready && o?.item && !isOver(o.item.status)) await readJob(p, st, o);
    watch();
  }, 10_000);
}

// ---- signing in
const HOW = [['pasted', 'Temporary credentials that I paste'], ['profile', 'A profile from my AWS files'], ['env', 'The environment variables this app was started with']];
async function signInModal(p, typed = {}) {
  const filesDir = typed.filesDir ?? p.aws.filesDir, me = await window.electronAPI.aws('state', { ...signInOf(p), filesDir }); if (!me.ok) return notify(me.error, 'error');
  const names = me.profiles.map((x) => x.name), chosen = typed.profile || p.aws.profile;
  const v = { source: showsLocal(p.id) ? 'local' : p.aws.source || (names.length ? 'profile' : 'pasted'), text: '', region: p.aws.region, filesDir, caFile: p.aws.caFile, proxy: p.aws.proxy, ...typed, profile: names.includes(chosen) ? chosen : names[0] || chosen };
  const real = (get) => get('source') !== 'local';
  return openModal({ title: 'Sign in to AWS', ok: 'Sign in', hint: 'Pasted credentials stay in memory until you sign out, they expire or the app closes. They are not saved in the project, exports or logs.',
    fields: [{ key: 'source', label: 'With', type: 'select', value: v.source, options: [...HOW, ...(p.localAws ? [['local', 'Local AWS: the stand-in on this computer']] : [])].map(([value, label]) => ({ value, label })) },
      { key: 'text', label: 'Pasted: the access key id, secret access key and session token, in any form AWS gives them', type: 'secret', value: v.text, when: ['source', 'pasted'] },
      { key: 'profile', label: names.length ? 'Profile' : `Profile (none found in ${me.files})`, value: v.profile, when: ['source', 'profile'], ...(names.length && { type: 'select', options: me.profiles.map((x) => ({ value: x.name, label: profileLabel(x) })) }) },
      { key: 'filesDir', label: 'Folder with your AWS config and credentials files (empty: the usual place)', value: v.filesDir, placeholder: me.files.replace(/[\\/]config$/, ''), when: ['source', 'profile'] },
      { key: 'region', when: real, label: 'Region, such as eu-west-1 (empty: the profile\'s own)', value: v.region },
      { key: 'caFile', when: real, label: 'CA certificate file, if your company has its own', value: v.caFile }, { key: 'proxy', when: real, label: 'Proxy, if one is needed (http://host:port)', value: v.proxy }],
    async onOk(f) {
      if (f.source === 'local') return useLocal(p, true);
      const filesDir = f.filesDir.trim(), next = { ...p.aws, source: f.source, profile: f.profile.trim(), filesDir, region: f.region.trim(), caFile: f.caFile.trim(), proxy: f.proxy.trim() };
      if (f.source === 'profile' && filesDir !== v.filesDir) { notify('Choose a profile from that folder'); return signInModal(p, f); }
      const r = await signIn(p, next, f.text);
      if (!r.ok && !r.sso && !S.modal) signInModal(p, f); // with what was typed
      return null;
    } });
}
const profileLabel = (x) => [x.name, x.region, x.sso && 'single sign-on'].filter(Boolean).join(', ');
// Signs in with these settings, and keeps them once AWS accepts them.
async function signIn(p, next, text = '') {
  const st = awsState(p.id); Object.assign(st, { busy: 'Asking AWS…', signInError: '', sso: false }); rerender(st);
  const r = await window.electronAPI.aws('signIn', { ...signInOf({ ...p, aws: next }), text }); st.busy = '';
  if (!r.ok) {
    if (r.sso) { p.aws = { ...next }; saveDB(); st.me = null; await readMe(p, st, true); } // the button for it needs to know the profile
    Object.assign(st, { signInError: r.sso || !st.me?.ready ? r.error : '', sso: r.sso }); // who is signed in already stays so
    notify(`Not signed in. ${r.error}`, 'error', 10000, r.sso ? { label: 'Sign in with single sign-on', run: () => ssoSignIn(p) } : null); rerender(st); return r;
  }
  const same = !showsLocal(p.id) && ['region', 'source', 'profile', 'filesDir'].every((k) => p.aws[k] === next[k]);
  showLocal(p.id, false); p.aws = next; saveDB(); notify(r.who?.name ? `Signed in as ${r.who.name}` : 'Signed in to AWS');
  Object.assign(st, { me: { source: next.source, who: r.who, ready: true }, read: {}, queues: null, ...(!same && { open: null }) }); st.list.items = null;
  if (!same) { Object.assign(st.logs, { open: null, groups: null }); Object.assign(st, freshStores()); }
  window.electronAPI.alertsCheck?.(); // alerts that waited for it go on
  reload(); return r;
}
// The pages show Local AWS, or AWS again. What was read from the other is forgotten.
export function useLocal(p, on) { if (showsLocal(p.id) === on) return; showLocal(p.id, on); startOver(awsState(p.id)); reload(); }
function startOver(st) { Object.assign(st, { me: null, read: {}, queues: null, open: null, sso: false, signInError: '' }, freshStores()); st.list.items = null; Object.assign(st.logs, { open: null, groups: null, error: '' }); }
// Local AWS was started or stopped (actions/localaws.js).
export function localChanged(id) { startOver(awsState(id)); if (id === currentPlace().id) reload(); }
// The AWS command line opens the browser for it; then the profile is tried again.
async function ssoSignIn(p) {
  const st = awsState(p.id); if (st.busy) return null;
  st.busy = 'Finish signing in in your browser…'; rerender(st);
  const r = await window.electronAPI.aws('ssoSignIn', signInOf(p)); st.busy = '';
  if (!r.ok) { st.signInError = r.error; notify(r.error, 'error', 10000); return rerender(st); }
  return signIn(p, { ...p.aws });
}
// What the pages on screen show is read again.
const others = new Set(); export const onAwsReload = (fn) => others.add(fn);
function reload() { if (showing('aws')) loadAws({ again: true }); if (showing('database')) renderPage('database'); for (const fn of others) fn(); }

// ---- actions
export const here = (fn) => (d, el) => fn(currentPlace(), now(), d, el); // for the project in front, or for no project
export const awsActions = {
  'open-aws'() { setPage('aws'); return loadAws(); },
  'aws-sign-in': here((p) => signInModal(p)),
  'aws-sign-out': here(async (p, st) => { await window.electronAPI.aws('signOut', signInOf(p)); Object.assign(st, { me: null, read: {}, queues: null, open: null }); st.list.items = null; Object.assign(st.logs, { open: null, groups: null, error: '' }); Object.assign(st, freshStores()); notify('The AWS credentials are forgotten'); return readMe(p, st); }),
  'aws-use-profile': here((p, st, d) => { const x = st.me?.profiles.find((y) => y.name === d.id); return !x ? null : x.region || p.aws.region ? signIn(p, { ...p.aws, source: 'profile', profile: x.name }) : signInModal(p, { source: 'profile', profile: x.name }); }),
  'aws-files': here((p) => signInModal(p, { source: 'profile' })),
  'aws-local': here((p) => useLocal(p, true)),
  'aws-local-off': here((p) => useLocal(p, false)),
  'aws-sso': here((p) => ssoSignIn(p)),
  'aws-refresh'() { return loadAws({ again: true }); },
  'aws-more': here((p, st) => readList(p, st, { more: true })),
  'aws-open': here((p, st, d) => { const o = st.open = { id: d.id, back: d.back || '', times: st.open?.times }; rerender(st); watch(); return readJob(p, st, o); }),
  'aws-older': here((p, st) => readOlder(p, st, st.open)),
  'aws-times': here((_p, st) => { st.open.times = !st.open.times; rerender(st); }),
  'aws-log-end': toEnd,
  'aws-save': here(async (_p, st) => {
    const { item, log, times } = st.open, r = await window.electronAPI.saveTextFile(`${item.name}-${item.id.slice(0, 8)}.log`, `${logText(log.lines, times)}\n`);
    if (r.ok) notify(`Saved ${r.filePath}`); else if (!r.canceled) notify(`Could not save it: ${r.error}`, 'error', 8000);
  }),
};

const FIELD = { 'aws-queue': 'queue', 'aws-jobName': 'jobName' };
export const onAwsInput = (el) => !!FIELD[el.id];
export function onAwsChange(el) {
  const p = currentPlace(), st = now(); if (drawing) return false;
  if (el.id === 'aws-log') { const l = st.open.item.logs.find((x) => x.stream === el.value); if (l) openLog(p, st, st.open, l); return true; }
  if (el.id === 'aws-show') st.show = el.value; else if (FIELD[el.id]) { p.aws[FIELD[el.id]] = el.value.trim(); saveDB(); } else return false;
  st.list.items = null; readList(p, st); return true;
}
