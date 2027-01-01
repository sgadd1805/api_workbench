// Rally: connecting, choosing where to look, reading the list and tickets, and what a ticket has in your code. Nothing is written to Rally.
import { $, copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { emit } from '../../shared/bus.js';
import { DB, currentProject, saveDB, viewOpen } from '../store.js';
import { showing } from '../groups.js';
import { rally, currentIteration, isTicket, branchName, commitsNaming, names, onTicketsShown, titleOf, codeFolderFor } from '../rally.js';
import { addTodo, ticketsIn } from '../todos.js';
import { gitPage } from '../gitpage.js';
import { openModal } from '../modal.js';
import { renderPage, pageEl, renderStatusBar } from '../views/index.js';
import { renderSideView } from '../views/activity.js';
import { rallyListHtml, rallyStatusHtml } from '../views/rally.js';
import { layoutOf } from '../rallypage.js';
import { bindCustomize, customizeActions, onCustomizeInput } from './rallycustomize.js';
import { keepingPlace } from '../views/keep.js';
import { gitPageActions, newBranch, refreshGit } from './gitpage.js';
import { setPage } from './core.js';
import { showView } from './panel.js';

const OLD = 5 * 60_000, HOME = 'https://rally1.rallydev.com';
const here = () => ({ server: rally.server.id, workspace: DB.settings.rally.workspace.id, team: DB.settings.rally.team?.id });
const ask = (op, args) => window.electronAPI.rally(op, args);
const wanted = () => showing('rally') || viewOpen('rally');
export { rerender as rerenderRally };
function rerender() {
  if (viewOpen('rally')) renderSideView();
  const el = pageEl('rally'); if (el) keepingPlace(el, () => renderPage('rally'));
}

// ---- where to look
async function readServer() {
  const r = await ask('servers'); if (!r.ok) { rally.error = r.error; return; }
  rally.server = r.servers[0] || null; rally.error = rally.server?.unreadable ? 'The API key was encrypted on another computer or for another user: enter it again' : rally.server && !rally.server.hasToken ? `Enter the API key for ${rally.server.url} first` : '';
}
let starting = null;
export { start as startRally };
const start = () => (starting ||= begin().finally(() => { starting = null; }));
async function begin() {
  await readServer(); if (!rally.server || rally.error) return rerender();
  rerender();
  const r = await ask('start', { server: rally.server.id });
  if (!r.ok) { rally.error = r.error; return rerender(); }
  Object.assign(rally, { user: r.user, workspaces: r.workspaces, error: '' });
  const at = DB.settings.rally ||= {}, known = (w) => w && r.workspaces.find((x) => x.id === w.id);
  if (!known(at.workspace)) { const w = known(r.user.workspace) || (r.workspaces.length === 1 ? r.workspaces[0] : null); Object.assign(at, { workspace: w, team: w && known(r.user.workspace) ? r.user.team : null }); saveDB(); }
  return at.workspace ? readPlace() : rerender();
}
async function readPlace() {
  Object.assign(rally, { iterations: [], iteration: '', customizing: false }); rally.list.items = null; rerender();
  if (DB.settings.rally.team) {
    const r = await ask('iterations', here());
    if (r.ok) { rally.iterations = r.iterations; rally.iteration = currentIteration(r.iterations)?.id || ''; } else notify(`The iterations could not be read: ${r.error}`, 'error');
  }
  await readList();
}
async function readList() {
  const l = rally.list, asked = l.asked = {}, it = rally.iterations.find((i) => i.id === rally.iteration) || null;
  Object.assign(l, { loading: true, error: '' }); rerender();
  const r = await ask('items', { ...here(), iteration: it, mine: DB.settings.rally.mine !== false });
  if (l.asked !== asked) return;
  Object.assign(l, r.ok ? { items: r, at: Date.now() } : { error: r.error }, { loading: false });
  if (r.ok) for (const x of [...r.stories, ...r.defects, ...r.tasks]) rally.titles.set(x.id, { item: x, at: Date.now() });
  rerender();
}
export function rallyServerChanged() { rally.server = undefined; rally.list.items = null; followRally(); } // from a setup file
export function followRally() {
  if (rally.server === undefined && !starting && (wanted() || DB.settings.rally)) start().then(() => { if (viewOpen('todos')) renderSideView(); renderStatusBar(); });
}

function connect() {
  const s = rally.server, form = (v) => openModal({ title: s ? 'Rally' : 'Connect to Rally', ok: s ? 'Check and save' : 'Connect', danger: s && { label: 'Remove', run: disconnect },
    hint: 'Make an API key in Rally: your picture → API Keys. Choose Read Only, which is all the app needs. It is kept encrypted when your system can do that, and is only ever sent to this address.',
    fields: [{ key: 'url', label: 'Address', value: v.url }, { key: 'token', label: s?.hasToken ? 'API key (empty keeps the one there is)' : 'API key', type: 'password', value: v.token }, { key: 'caFile', label: 'CA certificate file, if your company has its own', value: v.caFile }, { key: 'proxy', label: 'Proxy, if one is needed (http://host:port)', value: v.proxy }],
    async onOk(typed) {
      notify('Asking Rally…');
      const r = await ask('connect', { url: typed.url, token: typed.token, caFile: typed.caFile.trim(), proxy: typed.proxy.trim() });
      if (!r.ok) { notify(`Not saved. ${r.error}`, 'error', 10000); if (!document.querySelector('.modal')) form(typed); return; }
      notify(`Connected as ${r.user.name}`); rally.titles.clear(); await start(); emit('connected', 'rally');
    } });
  form({ url: s?.url || HOME, token: '', caFile: s?.caFile || '', proxy: s?.proxy || '' });
}
async function disconnect() {
  const r = await ask('disconnect', { id: rally.server.id }); if (!r.ok) return notify(r.error, 'error');
  Object.assign(rally, { server: null, user: null, error: '', open: null, customizing: false, more: { workspace: 0, fields: null, reading: false, error: '', filter: '' }, iterations: [] }); rally.list.items = null; rally.titles.clear(); delete DB.settings.rally; saveDB();
  notify('Rally and its API key are removed from the app'); rerender(); return renderStatusBar();
}
async function chooseTeam(workspace) {
  const r = await ask('teams', { server: rally.server.id, workspace: workspace.id }); if (!r.ok) return notify(r.error, 'error');
  const at = DB.settings.rally;
  return openModal({ title: `Team in ${workspace.name}`, ok: 'Use it', hint: 'Teams below it are included. Iterations belong to a team.', fields: [{ key: 'team', label: 'Team', type: 'select', value: String(at.team?.id || ''), options: [{ value: '', label: 'Every team' }, ...r.teams.map((t) => ({ value: String(t.id), label: t.name }))] }],
    onOk(v) { const team = r.teams.find((t) => String(t.id) === v.team) || null; if (at.workspace?.id !== workspace.id) { rally.titles.clear(); rally.open = null; } Object.assign(at, { workspace, team }); saveDB(); readPlace().then(() => emit('connected', 'rally')); } });
}
function choose() {
  if (rally.workspaces.length === 1) return chooseTeam(rally.workspaces[0]);
  return openModal({ title: 'Workspace', ok: 'Next', fields: [{ key: 'w', label: 'Workspace', type: 'select', value: String(DB.settings.rally.workspace?.id || ''), options: rally.workspaces.map((w) => ({ value: String(w.id), label: w.name })) }],
    onOk(v) { const w = rally.workspaces.find((x) => String(x.id) === v.w); if (w) chooseTeam(w); } });
}

// ---- one ticket
async function openTicket(id, { again = false } = {}) {
  if (!showing('rally')) setPage('rally');
  if (rally.server === undefined) await start();
  if (!rally.server || !DB.settings.rally?.workspace) return rerender();
  const o = again && rally.open?.id === id ? rally.open : (rally.open = { id, item: null, error: '', code: null });
  rerender(); if (!again) pageEl('rally')?.querySelector('.rl-main')?.scrollTo(0, 0);
  readCode(o);
  const asked = o.asked = {}, r = await ask('item', { ...here(), id, extra: layoutOf(DB.settings.rally.page).extra.map((f) => f.id) });
  if (rally.open !== o || o.asked !== asked) return null;
  if (r.ok) { Object.assign(o, { item: r.item, error: '' }); rally.titles.set(r.item.id, { item: r.item, at: Date.now() }); } else if (o.item) notify(`Could not read it again: ${r.error}`, 'error'); else o.error = r.error;
  return rerender();
}
let codeRead = () => {}; // actions/storypath.js reads on from there
export const onCodeRead = (fn) => { codeRead = fn; };
// Branches and commits that name it, in the project's repository on this computer (without a project: the one chosen for the check, storycheck.js)
export async function readCode(o) {
  const folder = codeFolderFor(); if (!folder) return;
  const [refs, log] = await Promise.all([window.electronAPI.gitRepo('overview', { folder }), window.electronAPI.gitRepo('log', { folder, query: o.id, limit: 200 })]);
  const bad = [refs, log].find((r) => !r.ok);
  o.refs = refs.ok ? refs : null;
  if (bad) o.code = { error: 'This project\'s folder has no Git repository to look in.' };
  else {
    const local = refs.local.filter((b) => names(b.name, o.id)), away = refs.remote.filter((b) => names(b.name, o.id) && !local.some((l) => l.upstream === b.name));
    o.code = { branches: [...local, ...away], commits: commitsNaming(log.commits, o.id) };
  }
  o.folder = folder; if (rally.open === o) { rerender(); codeRead(o); }
}

// ---- the to-do list's tags
let reading = false;
async function readTitles(ids) {
  if (reading || !rally.server || !DB.settings.rally?.workspace) return;
  const need = [...new Set(ids)].filter((id) => isTicket(id) && !(Date.now() - rally.titles.get(id)?.at < OLD)); if (!need.length) return;
  reading = true; const r = await ask('titles', { ...here(), ids: need }); reading = false;
  // What could not be read isn't asked for again at once.
  for (const id of need.slice(0, 200)) rally.titles.set(id, { item: r.ok ? r.items.find((x) => x.id === id) || null : titleOf(id), at: Date.now() });
  if ((viewOpen('todos') || viewOpen('stories')) && r.ok) renderSideView();
  if (r.ok && pageEl('stories')) keepingPlace(pageEl('stories'), () => renderPage('stories'));
  renderStatusBar();
}
onTicketsShown(readTitles);
// What Rally says a ticket is part of → { id, name }, null when it's nothing (or only another ticket), undefined when it can't be asked
export async function rallyParent(id) {
  if (!rally.server || !DB.settings.rally?.workspace) return undefined;
  const r = await ask('item', { ...here(), id }); if (!r.ok) return undefined;
  const p = r.item.partOf; return p?.id && !/^(US|DE|TA|TC|S|D)\d/i.test(p.id) ? { id: p.id, name: p.name } : null;
}

const branchTicket = () => { const p = currentProject(); return ticketsIn((p?.codeFolder && gitPage(p.codeFolder).overview?.branch || '').replace(/[-_/]/g, ' '))[0]; };
export function rallyStatusItem() { const id = rally.server && branchTicket(); if (!id) return ''; if (!rally.titles.has(id)) readTitles([id]); return rallyStatusHtml(id, titleOf(id)); }

bindCustomize({ rerender, reread: () => (rally.open ? openTicket(rally.open.id, { again: true }) : null) });

const load = () => (rally.server === undefined ? start() : rally.server && !rally.error && DB.settings.rally?.workspace && !rally.list.loading && Date.now() - rally.list.at > OLD ? readList() : rerender());
export const rallyActions = {
  ...customizeActions,
  'open-rally'() { setPage('rally'); return load(); },
  'rally-toggle'() { const open = viewOpen('rally'); showView('rally', { toggle: true }); if (!open) { if (!showing('rally')) setPage('rally'); return load(); } return null; },
  'rally-connect'() { connect(); },
  'rally-choose'() { choose(); },
  async 'rally-refresh'() { if (rally.error || !rally.user) await start(); else await readList(); if (rally.open) await openTicket(rally.open.id, { again: true }); },
  'rally-open'(d) { return openTicket(d.id); },
  async 'rally-copy'() { const { id } = rally.open.item; await copyText(id); notify(`Copied ${id}`); },
  async 'rally-new-branch'() {
    const o = rally.open; if (!o?.item) return;
    if (!gitPage(currentProject().codeFolder).overview) await refreshGit();
    newBranch(null, '', branchName(o.item), () => readCode(o));
  },
  async 'rally-commit'(d) { await gitPageActions['open-git-page'](); return gitPageActions['gp-select'](d); },
};

export function onRallyInput(el) {
  if (el.id === 'rl-todo' || onCustomizeInput(el)) return true;
  if (el.id !== 'rl-filter') return false;
  rally.filter = el.value; const list = $('rl-list'); if (list && rally.list.items) list.innerHTML = rallyListHtml();
  return true;
}
export function onRallyChange(el) {
  if (el.id === 'rl-mine') { DB.settings.rally.mine = el.value === 'mine'; saveDB(); readList(); return true; }
  if (el.id === 'rl-iteration') { rally.iteration = Number(el.value) || ''; readList(); return true; }
  return ['rl-filter', 'rl-todo', 'rc-filter'].includes(el.id);
}
export function onRallyKey(e) {
  if (e.key !== 'Enter') return false;
  if (e.target.id === 'rl-filter') { if (isTicket(e.target.value)) openTicket(e.target.value.trim().toUpperCase()); return true; }
  if (e.target.id !== 'rl-todo') return false;
  if (addTodo(e.target.value, [rally.open.item.id])) { e.target.value = ''; saveDB(); rerender(); if (viewOpen('todos')) renderSideView(); $('rl-todo')?.focus(); }
  return true;
}
