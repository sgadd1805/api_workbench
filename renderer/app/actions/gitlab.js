// GitLab: reading lists and what is opened from them, keeping running pipelines up to date, and saving a merge request as Markdown.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { emit } from '../../shared/bus.js';
import { S, currentProject, choosePlace, saveDB, viewOpen } from '../store.js';
import { showing } from '../groups.js';
import { forgetServers, gitlabState, filesOf, isGoing } from '../gitlab.js';
import { mergeRequestMd } from '../gitlabmd.js';
import { fileNameOf } from '../reviewmd.js';
import { parsePatch } from '../gitpatch.js';
import { openModal } from '../modal.js';
import { openMenu } from '../views/menu.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { useMarkdown } from '../views/gitlab.js';
import { scrollable } from '../autoscroll.js';
import { arriveAt, stepChange } from '../diffnav.js';
import { setPage } from './core.js';
import { openFile as openInEditor } from './files.js';
import { showView } from './panel.js';

const ask = (op, args) => window.electronAPI.gitlab(op, args);
const now = () => gitlabState(currentProject()?.id || '');
const wanted = () => showing('gitlab') || viewOpen('gitlab');
const here = (st) => ({ server: st.place.server, path: st.place.path });
function rerender(st) {
  if (st && st !== now()) return; // another project is in front by now
  const el = pageEl('gitlab'), side = $('other-view'), draw = () => renderPage('gitlab');
  if (el) keepingPlace(el, () => (side && viewOpen('gitlab') ? keepingPlace(side, draw) : draw())); else draw();
}
let loadingMd = null;
const needMarkdown = () => { loadingMd ||= import('../mdrender.js').then((m) => { useMarkdown(m.renderMarkdown); rerender(); }).catch(() => {}); };

// ---- where the project is, and its lists
async function locate(st, p) {
  const r = await ask('find', { folder: p.codeFolder || '' });
  if (!r.ok) { st.error = r.error; return; }
  const known = p.gitlab && r.servers.find((s) => s.id === p.gitlab.server || s.url === p.gitlab.server); // by its address when a setup file came before the server
  const chosen = known ? { ...p.gitlab, server: known.id } : null, place = chosen || r.place;
  if (JSON.stringify(place) !== JSON.stringify(st.place)) { st.open = null; st.diff = null; for (const l of Object.values(st.lists)) Object.assign(l, { items: null, next: 0, error: '' }); }
  Object.assign(st, { servers: r.servers, hosts: r.hosts || [], place, error: '', folder: p.codeFolder });
}
async function readList(st, { more = false } = {}) {
  const tab = st.tab, l = st.lists[tab], asked = l.asked = {};
  Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(tab, { ...here(st), ...l.query, page: more ? l.next : 1 });
  if (l.asked !== asked) return;
  l.loading = false;
  if (r.ok) Object.assign(l, { items: more ? [...l.items, ...r.list] : r.list, next: r.next }); else Object.assign(l, { error: r.error, next: 0, items: more ? l.items : null });
  rerender(st);
}
export async function loadGitlab({ again = false } = {}) {
  const p = currentProject(), st = now(); if (!p) return rerender(st);
  if (again || !st.servers || st.folder !== p.codeFolder) { await locate(st, p); rerender(st); }
  if (st.place && (again || !st.lists[st.tab].items) && !st.lists[st.tab].loading) await readList(st);
  if (again && st.open) await openItem(st, st.open.kind, st.open.iid || st.open.id, { again: true });
  return null;
}
export function gitlabServersChanged() { forgetServers(); if (wanted()) loadGitlab(); } // from a setup file
// Another project came to the front.
export function followGitlab() { const st = now(), p = currentProject(); if (p && wanted() && (!st.servers || st.folder !== p.codeFolder) && !st.finding) { st.finding = true; loadGitlab().finally(() => { st.finding = false; }); } watch(); }

// ---- the open one
async function openItem(st, kind, n, { again = false, back = 0 } = {}) {
  const old = st.open, same = old && old.kind === kind && (old.iid || old.id) === n;
  const o = same && again ? old : kind === 'pipeline' ? { kind, id: n, back } : { kind, iid: n, tab: 'about' };
  if (o !== old) { st.open = o; st.diff = null; st.filter = ''; }
  rerender(st);
  if (kind !== 'pipeline') needMarkdown();
  const r = kind === 'pipeline' ? await ask('pipeline', { ...here(st), id: n }) : await ask(kind, { ...here(st), iid: n });
  if (st.open !== o) return;
  if (!r.ok) { if (o.item) notify(`Could not read it again: ${r.error}`, 'error'); else o.error = r.error; rerender(st); return; }
  o.item = r.item; delete o.error;
  if (again) for (const [tab, [k]] of Object.entries(PARTS)) if (tab !== o.tab) delete o[k];
  rerender(st);
  if (kind === 'pipeline') { const failed = !o.log && r.item.jobs.find((j) => j.status === 'failed' && !j.mayFail); if (failed) readLog(st, failed.id); else if (o.log && again) readLog(st, o.log.id); watch(); return; }
  const talk = await ask('talk', { ...here(st), iid: n, what: kind });
  if (st.open !== o) return;
  o.talk = talk.ok ? { threads: talk.threads, more: talk.more } : { error: talk.error };
  rerender(st);
  if (again) await readPart(st, { again: true });
}
// From another page: a merge request or pipeline of the project p
export async function openInGitlab(p, kind, n, url) {
  choosePlace(p); if (!currentProject()) { window.open(url, '_blank', 'noopener'); return; }
  now().tab = kind === 'pipeline' ? 'pipelines' : 'mrs'; setPage('gitlab'); await loadGitlab();
  if (now().place) await openItem(now(), kind, n);
}
const PARTS = { changes: ['files', 'mrFiles'], commits: ['commits', 'mrCommits'], runs: ['runs', 'mrPipelines'] };
async function readPart(st, { again = false } = {}) {
  const o = st.open, part = PARTS[o?.tab]; if (!part || (o[part[0]] && !again)) return;
  const r = await ask(part[1], { ...here(st), iid: o.iid });
  if (st.open !== o) return;
  o[part[0]] = r; rerender(st);
  if (part[0] === 'files' && r.ok && o.tab === 'changes') { const f = r.files.find((x) => x.path === st.diff?.file) || filesOf(st)[0]; if (f) showFile(st, f); }
}

const diffEl = () => pageEl('gitlab')?.querySelector('.gp-diff');
function showFile(st, f, { start = 'first' } = {}) {
  st.diff = { file: f.path, from: f.from, area: 'commit', left: f.patch == null, patch: parsePatch(f.patch), text: f.patch, truncated: false, error: '', start };
  rerender(st);
  if (!st.diff.left) arriveAt(diffEl(), st.diff);
  pageEl('gitlab')?.querySelector('.gp-file.active')?.scrollIntoView({ block: 'nearest' });
}
function step(by, start) { const st = now(), files = filesOf(st), next = files[files.findIndex((f) => f.path === st.diff?.file) + by]; if (next) showFile(st, next, { start }); return !!next; }
export function stepGitlabDiff(by) { const st = now(), el = diffEl(); if (!st.diff || !el) return; if (st.diff.left || !stepChange(el, st.diff, by)) step(by, by > 0 ? 'first' : 'last'); }
scrollable('gitlab-diff', { find: diffEl, next: () => step(1), showing: () => now().diff?.file || null });
scrollable('gitlab-log', { find: () => $('gl-log') });

// ---- jobs. A log that is at its end follows it.
async function readLog(st, id) {
  const o = st.open, going = o.log?.id === id ? o.log : null;
  if (!going) { o.log = { id }; rerender(st); }
  const mine = o.log, r = await ask('log', { ...here(st), id });
  if (st.open !== o || o.log !== mine) return;
  const el = $('gl-log'), atEnd = !going || (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40), was = mine.text;
  Object.assign(mine, r.ok ? { job: r.job, text: r.text, cut: r.cut, error: '' } : { error: r.error });
  if (going && was === mine.text && mine.job?.status === going.shown) return;
  mine.shown = mine.job?.status;
  rerender(st);
  if (atEnd && $('gl-log') && !$('gl-log').closest('.page-panel')?.querySelector('.auto-scroll .icon-pause')) $('gl-log').scrollTop = $('gl-log').scrollHeight;
}
let timer = null;
// While a pipeline that is still going is on screen, it's read again.
function watch() {
  clearTimeout(timer); timer = setTimeout(async () => {
    const st = now(), o = st.open;
    if (showing('gitlab') && !document.hidden && o?.kind === 'pipeline' && o.item && isGoing(o.item.status)) await openItem(st, 'pipeline', o.id, { again: true });
    else if (showing('gitlab') && o?.kind === 'pipeline') watch();
  }, 10_000);
}

// ---- servers and projects
const TOKEN_HINT = 'Make a token in GitLab under Preferences → Access tokens, with only the scope read_api. It is kept encrypted when your system can do that, and is only ever sent to this address.';
function serverModal(s = null, { url = s?.url || 'https://gitlab.com', token = '', caFile = s?.caFile || '', proxy = s?.proxy || '' } = {}) {
  openModal({ title: s ? 'GitLab server' : 'Connect to GitLab', ok: s ? 'Check and save' : 'Connect', hint: TOKEN_HINT, danger: s && { label: 'Remove', run: () => removeServer(s) },
    fields: [{ key: 'url', label: 'Address', value: url }, { key: 'token', label: s?.hasToken ? 'Token (empty keeps the one there is)' : 'Token (empty for public projects only)', type: 'password', value: token },
      { key: 'caFile', label: 'CA certificate file, if your company has its own', value: caFile }, { key: 'proxy', label: 'Proxy, if one is needed (http://host:port)', value: proxy }],
    async onOk(v) {
      notify('Asking GitLab…');
      const r = await ask('connect', { id: s?.id || '', url: v.url, token: v.token, caFile: v.caFile.trim(), proxy: v.proxy.trim() });
      if (!r.ok) { notify(`Not saved. ${r.error}`, 'error', 10000); if (!S.modal) serverModal(s, v); return null; } // with what was typed
      notify(r.server.user ? `Connected as ${r.server.user}` : 'Connected without a token: only public projects can be read'); emit('connected', 'gitlab');
      window.electronAPI.alertsCheck?.(); // alerts that waited for it go on
      return loadGitlab({ again: true });
    } });
}
async function removeServer(s) { const r = await ask('disconnect', { id: s.id }); if (!r.ok) return notify(r.error, 'error'); notify(`${s.url} and its token are removed`); return loadGitlab({ again: true }); }
function chooseProject() {
  const p = currentProject(), st = now(); if (!st.servers?.length) return serverModal();
  return openModal({ title: 'The project in GitLab', ok: 'Use it', hint: 'Usually found from the folder\'s Git remote. Leave the project empty to go back to that.',
    fields: [{ key: 'server', label: 'Server', type: 'select', value: st.place?.server, options: st.servers.map((s) => ({ value: s.id, label: s.url })) }, { key: 'path', label: 'Project, such as group/project', value: st.place?.path || '' }],
    async onOk(v) {
      const path = v.path.trim().replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
      if (path) { const r = await ask('project', { server: v.server, path }); if (!r.ok) return notify(`${path}: ${r.error}`, 'error', 8000); p.gitlab = { server: v.server, path: r.project.path }; } else delete p.gitlab;
      saveDB(); return loadGitlab({ again: true });
    } });
}

// ---- a merge request as a file
async function saveMarkdown(st, o, { diffs, talk }) {
  notify('Reading the merge request…', 'info', 60000);
  const get = (op, had) => (had?.ok ? had : ask(op, { ...here(st), iid: o.iid }));
  const [files, commits, said] = await Promise.all([get('mrFiles', o.files), get('mrCommits', o.commits), talk ? ask('talk', { ...here(st), iid: o.iid, what: 'mr' }) : null]);
  for (const r of [files, commits]) if (!r.ok) return notify(`Could not read all of it: ${r.error}`, 'error', 8000);
  if (said && !said.ok) return notify(`Could not read the discussion: ${said.error}`, 'error', 8000);
  notify('Choose where to save it');
  const content = mergeRequestMd({ item: o.item, project: st.place.path, commits, files, talk: said, diffs, at: new Date() });
  const saved = await window.electronAPI.saveTextFile(fileNameOf(`MR-${o.iid}-${o.item.title.slice(0, 80)}`), content);
  if (!saved.ok) return saved.canceled ? null : notify(`Could not save it: ${saved.error}`, 'error', 8000);
  notify(`Saved ${saved.filePath}`);
  return openInEditor(saved.filePath);
}

const show = () => { if (!showing('gitlab')) setPage('gitlab'); };
export const gitlabActions = {
  'open-gitlab'() { setPage('gitlab'); return loadGitlab(); },
  'gitlab-toggle'() { const open = viewOpen('gitlab'); showView('gitlab', { toggle: true }); if (!open) { show(); loadGitlab(); } },
  'gitlab-connect'() { const h = now().hosts[0]; serverModal(null, { url: `https://${h && h !== 'github.com' ? h.replace(/^(alt)?ssh\./, '') : 'gitlab.com'}` }); },
  'gitlab-choose'() { chooseProject(); },
  'gitlab-servers'(_d, el) {
    openMenu([...(now().servers || []).map((s) => ({ label: s.url.replace(/^https?:\/\//, ''), hint: s.unreadable ? 'token needed' : s.user || 'no token', run: () => serverModal(s) })), { sep: true }, { label: 'Add a server…', run: () => serverModal() }, { label: 'Choose the project…', run: chooseProject }], el);
  },
  'gitlab-refresh'() { return loadGitlab({ again: true }); },
  'gitlab-tab'(d) { const st = now(); st.tab = d.tab; rerender(st); if (!st.lists[d.tab].items) readList(st); },
  'gitlab-everyone'() { const st = now(), l = st.lists[st.tab]; l.query = { ...l.query, mine: '' }; return readList(st); },
  'gitlab-more'() { readList(now(), { more: true }); },
  'gitlab-open'(d) { const st = now(), back = d.kind === 'pipeline' && st.open?.kind === 'mr' ? st.open.iid : 0; show(); return openItem(st, d.kind, +d.id, { back }); },
  'gitlab-part'(d) { const st = now(); st.open.tab = d.tab; rerender(st); return readPart(st); },
  'gitlab-file'(d, el) {
    const st = now(), path = el.closest('[data-file]').dataset.file, go = () => { const f = st.open.files?.files?.find((x) => x.path === path || x.from === path); if (f) showFile(st, f); };
    if (st.open.tab === 'changes') return go();
    st.open.tab = 'changes'; rerender(st); return readPart(st).then(go);
  },
  'gitlab-step'(d) { step(+d.step); },
  'gitlab-split'() { const st = now(); st.split = !st.split; rerender(st); },
  'gitlab-log'(d) { const st = now(); if (st.open.log?.id !== +d.id) st.open.log = null; return readLog(st, +d.id); },
  'gitlab-log-end'() { const el = $('gl-log'); if (el) el.scrollTop = el.scrollHeight; },
  'gitlab-markdown'() {
    const st = now(), o = st.open; if (!o?.item) return;
    openModal({ title: 'Save as Markdown', ok: 'Save…', hint: 'Title, description, author, branches, status, commits and changed files, as a document you can read, edit or send.',
      fields: [{ key: 'with', label: 'Include', type: 'checklist', options: [{ value: 'diffs', label: 'The diff of every file', checked: true }, { value: 'talk', label: 'The discussion', checked: !o.talk?.error }] }],
      onOk: (v) => { saveMarkdown(st, o, { diffs: v.with.includes('diffs'), talk: v.with.includes('talk') }); } });
  },
};

export function onGitlabInput(el) {
  if (el.id !== 'gl-filter') return ['gl-search', 'gl-ref'].includes(el.id);
  const st = now(); st.filter = el.value; rerender(st); return true;
}
const QUERY = { 'gl-search': 'search', 'gl-ref': 'ref', 'gl-state': 'state', 'gl-mine': 'mine', 'gl-status': 'status' };
export function onGitlabChange(el) {
  const key = QUERY[el.id]; if (!key) return el.id === 'gl-filter';
  const st = now(), l = st.lists[st.tab]; l.query = { ...l.query, [key]: el.value.trim() }; readList(st);
  return true;
}
export function onGitlabKey(e) {
  if (e.key === 'Enter' && (e.target.id === 'gl-search' || e.target.id === 'gl-ref')) { if (now().lists[now().tab].query[QUERY[e.target.id]] === e.target.value.trim()) readList(now()); else onGitlabChange(e.target); return true; }
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || S.page !== 'gitlab' || now().open?.tab !== 'changes') return false;
  step(e.key === 'ArrowUp' ? -1 : 1); return true;
}
