// Projects page (projects.js, views/projects.js): reading each project's branch and runs, and going to one. It only reads, never
// fetches, and only while the page is shown.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, GENERAL, saveDB, places, addProject, project } from '../store.js';
import { showing } from '../groups.js';
import { overview as O } from '../projects.js';
import { onTasksChanged } from '../tasks.js';
import { onRunChanged } from '../pipelines.js';
import { openModal } from '../modal.js';
import { openMenu } from '../views/menu.js';
import { renderPage, renderAll, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { projectRowsHtml } from '../views/projects.js';
import { switchProject, showView } from './panel.js';
import { openPipeline, pipelineActions } from './pipelines.js';
import { sidebarActions } from './sidebar.js';
import { taskActions } from './tasks.js';
import { dashboardActions } from './dashboard.js';
import { gitPageActions } from './gitpage.js';
import { loadRuns, runActions } from './runs.js';
import { setPage } from './core.js';

const api = () => window.electronAPI, AGAIN = 60_000, AT_ONCE = 4;
const visible = () => showing('projects') && !document.hidden;
const place = (id) => places().find((p) => p.id === id);
let timer = 0;
export function rerenderProjects() { const el = showing('projects') && pageEl('projects'); if (el) keepingPlace(el, () => renderPage('projects')); }
const soon = () => { if (showing('projects')) timer ||= setTimeout(() => { timer = 0; rerenderProjects(); }, 250); };
const asking = async (what) => { try { return await what || { ok: false, error: 'No answer' }; } catch (err) { return { ok: false, error: err.message }; } };
const atOnce = (list, fn) => { const left = [...list]; return Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left.length) await fn(left.shift()); })); };

const readGit = () => atOnce(new Set(DB.projects.map((p) => p.codeFolder).filter(Boolean)), async (folder) => {
  const r = await asking(api().gitBrief(folder)); O.git.set(folder, r.ok ? r : { error: r.error }); soon();
});
let asked = 0;
async function readRuns() {
  const mine = ++asked, all = places(), errors = [], kept = new Map();
  const [jobs, scheduled] = await Promise.all([asking(api().jobRunList({ taskIds: all.flatMap((p) => p.tasks.map((t) => t.id)) })), asking(api().scheduleRuns({ ids: all.flatMap((p) => p.schedules.map((s) => s.id)) })),
    atOnce(all.flatMap((p) => p.pipelines), async (pl) => { const r = await asking(api().pipelineRunList({ pipelineId: pl.id })); if (r.ok) kept.set(pl.id, r.runs); else errors.push(`${pl.name}'s runs weren't read: ${r.error}`); })]);
  if (mine !== asked) return; // asked again meanwhile
  if (!jobs.ok) errors.push(`The runs of tasks weren't read: ${jobs.error}`);
  if (!scheduled.ok) errors.push(`Scheduled runs weren't read: ${scheduled.error}`);
  Object.assign(O, { jobs: jobs.ok ? jobs.runs : [], pipelines: kept, scheduled: scheduled.ok ? Object.fromEntries(Object.entries(scheduled.runs).map(([id, [last]]) => [id, last])) : {}, errors, at: Date.now() });
  soon();
}
async function read() {
  if (O.busy) return; O.busy = true; soon();
  try { await Promise.all([readGit(), readRuns()]); } finally { O.busy = false; rerenderProjects(); }
}
let later = 0;
const runsSoon = () => { if (showing('projects')) { clearTimeout(later); later = setTimeout(readRuns, 400); } }; // a run is kept a moment after it ends

export function initProjects() {
  onTasksChanged((what) => { if (!what.log) soon(); });
  onRunChanged(() => { soon(); runsSoon(); });
  api().onJobRun(runsSoon);
  const again = () => { if (visible() && Date.now() - O.at > AGAIN) read(); };
  setInterval(again, 10_000); document.addEventListener('visibilitychange', again);
}

const show = (p) => switchProject(p.id === GENERAL ? null : p.id);
const GO = {
  git: () => gitPageActions['open-git-page'](), files: () => showView('files'), dashboard: () => dashboardActions['open-dashboard'](),
  tasks: () => { S.tasks.view = 'live'; taskActions['open-tasks'](); },
};
export const projectsActions = {
  'open-projects'() { setPage('projects'); return read(); },
  'projects-refresh'() { return read(); },
  'projects-open'(d) { if (O.open.has(d.id)) O.open.delete(d.id); else O.open.add(d.id); rerenderProjects(); },
  'projects-switch'(d) { const p = place(d.id); if (p) show(p); },
  'projects-go'(d) { const p = place(d.id); if (!p) return null; show(p); return GO[d.to]?.(); },
  'projects-task'(d) { const p = place(d.id); if (!p) return null; show(p); S.tasks.view = 'live'; return taskActions['task-select']({ id: d.task }); },
  async 'projects-run'(d) {
    const p = place(d.id); if (!p) return null;
    show(p);
    if (d.kind === 'schedule') { S.tasks.view = 'live'; return taskActions['task-select']({ id: d.of }); }
    if (d.kind === 'task') { Object.assign(S.tasks, { id: d.of, view: 'runs' }); setPage('tasks'); await loadRuns(); return runActions['job-run-open']({ id: d.run }); }
    openPipeline(p, d.of);
    if (!O.pipelines.get(d.of)?.some((r) => r.id === d.run)) return pipelineActions['pipeline-tab']({ tab: 'run' }); // still going, so not kept yet
    pipelineActions['pipeline-tab']({ tab: 'earlier' }); return pipelineActions['pipeline-earlier-open']({ id: d.run });
  },
  async 'projects-folder'(d) {
    const folder = await api().pickFolder(), p = project(d.id); if (!folder || !p) return;
    p.codeFolder = folder; saveDB(); renderAll(); await readGit();
  },
  'projects-menu'(d, el) {
    const p = place(d.id); if (!p) return;
    const go = (to) => () => projectsActions['projects-go']({ id: p.id, to });
    openMenu([{ label: p.id === GENERAL ? 'Switch to no project' : 'Switch to this project', run: () => show(p) }, { sep: true },
      ...(p.codeFolder ? [{ label: 'Source control', run: go('git') }, { label: 'Files', run: go('files') }] : []), { label: 'Tasks & logs', run: go('tasks') }, { label: 'Dashboard', run: go('dashboard') },
      ...(p.id === GENERAL ? [] : [{ sep: true }, { label: 'Project settings…', run: () => sidebarActions['project-settings']({ id: p.id }) }])], el);
  },
  'projects-new'() {
    openModal({ title: 'New project', ok: 'Add project', fields: [{ key: 'name', label: 'Name' }, { key: 'codeFolder', label: 'Code folder (optional)' }], onOk(v) {
      if (!v.name.trim()) { notify('Give the project a name', 'error'); return; }
      const p = addProject(v.name.trim()); p.codeFolder = v.codeFolder.trim(); saveDB(); show(p); readGit();
    } });
  },
};

export function onProjectsInput(el) {
  if (el.id !== 'pj-filter') return false;
  O.filter = el.value; if ($('pj-rows')) $('pj-rows').innerHTML = projectRowsHtml(); return true;
}
export function onProjectsChange(el) {
  if (el.id !== 'pj-order') return el.id === 'pj-filter';
  DB.settings.layout.projectOrder = el.value; saveDB(); rerenderProjects(); return true;
}
