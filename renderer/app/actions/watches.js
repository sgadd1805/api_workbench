// Alerts (watches.js; main/alerts.js looks and tells): adding and changing what is watched, and opening what a message is about.
import { esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace, places, choosePlace, uid } from '../store.js';
import { WATCH_DEFAULTS, watchName, watchProblem, watchSummary } from '../watches.js';
import { awsState } from '../aws.js';
import { gitlabState } from '../gitlab.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { openMenu } from '../views/menu.js';
import { renderStatusBar } from '../views/index.js';
import { refreshPanels } from '../views/dashboard.js';
import { showing } from '../groups.js';
import { awsActions, loadAws, ask as askAws } from './aws.js';
import { gitlabActions, loadGitlab } from './gitlab.js';
import { reveal } from './schedules.js';
import { setPage } from './core.js';

const api = () => window.electronAPI;
const states = () => S.dashboard.alerts;
const show = () => { if (showing('dashboard')) refreshPanels(); renderStatusBar(); };

async function refresh() {
  const r = await api().alertsState(); if (!r?.ok) return;
  S.dashboard.alerts = r.states; show(); seenAlerts();
  if (r.opening) openTarget(r.opening);
}
// Failures on a Dashboard that is in front have been seen.
export function seenAlerts() {
  const p = currentPlace(); if (!showing('dashboard') || document.hidden || !document.hasFocus() || !p.dashboard.some((x) => x.source === 'alerts')) return;
  const ids = p.watches.filter((w) => states()[w.id]?.unseen).map((w) => w.id); if (ids.length) api().alertsSeen(ids);
}
export function initWatches() {
  api().onAlertsChanged(refresh);
  // Said while nobody was looking at this window, it stays until someone does.
  api().onAlert(({ title, body, target, looking }) => notify([title, body].filter(Boolean).join('. '), 'error', looking ? 10000 : 600000, { label: 'Show', run: () => openTarget(target) }));
  window.addEventListener('focus', seenAlerts);
  refresh(); setInterval(refresh, 60000); // another program may be the one that looks
}
// Looks now, once what was changed is saved.
const checkSoon = () => setTimeout(() => api().alertsCheck(), 1200);

function openPanel(p) {
  choosePlace(p); if (!p.dashboard.some((x) => x.source === 'alerts')) { p.dashboard.push({ id: 'alerts', source: 'alerts', w: 8 }); saveDB(); }
  setPage('dashboard'); seenAlerts();
}
// target: { place, kind: 'batch' | 'gitlab' | 'schedule', watch, item, url, signIn }
export async function openTarget(t) {
  const p = places().find((x) => x.id === t.place); if (!p) return;
  if (t.kind === 'schedule') { const s = p.schedules.find((x) => x.id === t.item); if (s) reveal(p, s); return; }
  if (t.watch && t.item) api().alertsSeen([t.watch]);
  if (t.kind === 'batch' && (t.item || t.signIn)) {
    choosePlace(p); setPage('aws'); await loadAws({ again: !!t.signIn });
    if (t.item) await awsActions['aws-open']({ id: t.item });
    return;
  }
  if (t.kind !== 'gitlab' || !t.item) { openPanel(p); return; }
  // On the app's own page where that shows this project, else in the browser.
  const w = p.watches.find((x) => x.id === t.watch); choosePlace(p); setPage('gitlab'); await loadGitlab();
  const at = gitlabState(p.id).place;
  if (at && w && at.server === w.server && at.path === w.path) await gitlabActions['gitlab-open']({ kind: 'pipeline', id: t.item });
  else { openPanel(p); if (/^https?:/.test(t.url || '')) window.open(t.url, '_blank', 'noopener'); }
}

export function watchStatusItem() {
  const { trouble, failed, count } = watchSummary(places(), states(), Date.now());
  const item = (text, title) => `<button class="status-item status-flagged" data-action="watch-show" title="${esc(title)}">${text}</button>`;
  return (trouble.length ? item(`⚠ Not watching ${trouble.length === 1 ? esc(watchName(trouble[0].w)) : `${trouble.length} alerts`}`, trouble[0].s.problem.message) : '')
    + (count ? item(`✕ ${count} failed`, failed.map(({ w }) => watchName(w)).join(', ')) : '');
}

// ---- editing
const option = ([value, label]) => ({ value, label });
// given: what a page's button already knows; draft: what was entered, when something in it has to be put right
export async function openWatchForm(old = null, given = {}, draft = null) {
  const p = currentPlace(), w = { ...WATCH_DEFAULTS, ...old, ...given, ...draft }, st = awsState(p.id);
  const { servers = [] } = await api().gitlab('servers');
  if (!old && !draft && !given.path) { const at = gitlabState(p.id).place || p.gitlab || (servers.length && p.codeFolder && (await api().gitlab('find', { folder: p.codeFolder })).place); if (at) Object.assign(w, { server: at.server, path: at.path }); }
  if (!old && !given.kind && !draft && !p.aws.source && servers.length) w.kind = 'gitlab';
  let queues = st.queues?.map((q) => q.name) || null;
  return openModal({ title: old ? 'Change alert' : 'New alert', ok: old ? 'Save' : 'Add alert', wide: true, hint: 'Tells you when one of these fails, while the app or VS Code is open. It only reads, once a minute, from the AWS account or GitLab server you have set up.', fields: [
    { key: 'kind', label: 'Watch', type: 'radio', inline: true, value: w.kind, options: [['batch', 'AWS Batch jobs'], ['gitlab', 'GitLab pipelines']].map(option) },
    { key: 'queue', label: 'Job queue', value: w.queue, suggest: queues || [], when: ['kind', 'batch'] },
    { key: 'name', label: 'Job names that begin with (empty = every job in the queue)', value: w.name, when: ['kind', 'batch'] },
    { key: 'server', label: 'Server', type: 'select', value: w.server || servers[0]?.id || '', options: servers.length ? servers.map((s) => ({ value: s.id, label: s.url })) : [{ value: '', label: 'None yet: connect one on the GitLab page' }], when: ['kind', 'gitlab'] },
    { key: 'path', label: 'Project, such as group/project', value: w.path, when: ['kind', 'gitlab'] },
    { key: 'ref', label: 'Branch or tag (empty = any)', value: w.ref, when: ['kind', 'gitlab'] },
    { key: 'mine', label: 'Whose', type: 'checklist', options: [{ value: 'mine', label: 'Only pipelines that I started', checked: w.mine }], when: (get) => get('kind') === 'gitlab' && !!servers.find((s) => s.id === get('server'))?.user },
    { key: 'note', label: 'Signed in', type: 'note', when: ['kind', 'batch'] },
  ],
  follow(get, put) {
    put('note', p.aws.source ? '<span class="hint">As on the AWS Batch page. When that sign-in expires you are told, and it goes on once you sign in again.</span>' : '<span class="warn-text">Not signed in to AWS here yet. Sign in on the AWS Batch page.</span>');
    if (queues || !p.aws.source) return;
    queues = []; askAws(p, st, 'queues').then((r) => { if (r.ok) { queues = r.queues.map((q) => q.name); put.suggest('queue', queues); } });
  },
  onOk(v) {
    const next = { kind: v.kind, queue: v.queue.trim(), name: v.name.trim(), server: v.server, path: v.path.trim().replace(/^\/+|\/+$/g, '').replace(/\.git$/, ''), ref: v.ref.trim(), mine: v.mine.includes('mine') }, why = watchProblem(next);
    if (why) {
      notify(why, 'error', 8000, next.kind === 'gitlab' && !next.server ? { label: 'Connect', run: () => gitlabActions['gitlab-connect']() } : null);
      if (next.kind !== 'gitlab' || next.server) openWatchForm(old, given, next);
      return;
    }
    const now = old && p.watches.find((x) => x.id === old.id);
    if (now) Object.assign(now, next, { since: Date.now() }); else p.watches.push({ ...WATCH_DEFAULTS, ...next, id: uid(), since: Date.now() });
    saveDB(); openPanel(p); checkSoon();
    if (next.kind === 'batch' && !p.aws.source) notify('Added. Sign in to AWS for it to start', 'info', 10000, { label: 'Sign in', run: () => awsActions['open-aws']() });
  } });
}

const find = (d) => currentPlace().watches.find((w) => w.id === d.id);
export const watchActions = {
  'watch-new'(d) { return openWatchForm(null, d?.kind ? { kind: d.kind, ...(d.queue && { queue: d.queue }), ...(d.name && { name: d.name }), ...(d.path && { server: d.server, path: d.path, ref: d.ref || '' }) } : {}); },
  'watch-edit'(d) { const w = find(d); if (w) return openWatchForm(w); return null; },
  'watch-toggle'(d) { const w = find(d); if (!w) return; w.on = !w.on; if (w.on) w.since = Date.now(); saveDB(); show(); if (w.on) checkSoon(); },
  'watch-schedule'(d) { const s = currentPlace().schedules.find((x) => x.id === d.id); if (!s) return; s.notify = s.notify === 'never' ? 'fail' : 'never'; saveDB(); show(); },
  'watch-check'() { return api().alertsCheck(); },
  'watch-sign-in'(d) { const w = find(d); return w && openTarget({ place: currentPlace().id, kind: w.kind, watch: w.id, signIn: true }); },
  'watch-open'(d) { const w = find(d), f = w && states()[w.id]?.failures.find((x) => String(x.id) === d.item); return f && openTarget({ place: currentPlace().id, kind: w.kind, watch: w.id, item: f.id, url: f.url }); },
  'watch-show'() { const { trouble, failed } = watchSummary(places(), states(), Date.now()), first = trouble[0] || failed[0]; openPanel(first?.p || currentPlace()); },
  'watch-menu'(d, el) {
    const w = find(d), p = currentPlace(); if (!w) return;
    openMenu([{ label: 'Change…', run: () => openWatchForm(w) }, { label: 'Check now', disabled: !w.on, run: () => api().alertsCheck() }, { sep: true },
      { label: 'Delete alert', danger: true, run: () => undoable(`Deleted the alert for ${watchName(w)}`, () => { p.watches = p.watches.filter((x) => x.id !== w.id); }) }], el);
  },
};
