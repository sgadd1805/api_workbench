// Projects page (S.page === 'projects'; projects.js says what is in it): every project with its code folder, branch, tasks and latest run.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, GENERAL } from '../store.js';
import { overview as O, ORDERS, RUNS_SHOWN, order, tasksOf, isOn, mainTask, runsOf, nextOf, isNow, rowsShown, summary, gitText } from '../projects.js';
import { duration } from '../pipelines.js';
import { endedWhy } from '../tasks.js';
import { timeText } from '../schedules.js';
import { btn } from './gitpage.js';

const MARK = { passed: ['check', 'ok'], failed: ['close', 'bad'], running: ['play', 'going'] };
const mark = (r) => { const [name, cls] = MARK[r.state] || ['stop', 'hint']; return `<span class="ds-${cls}">${icon(name, { size: 11 })} ${esc(r.word)}</span>`; };
const two = (a, b = '', title = '') => `<span class="pj-a"${title ? ` title="${esc(title)}"` : ''}>${a}</span>${b ? `<span class="pj-b">${b}</span>` : ''}`;
const dot = (state) => `<i class="pj-dot ${state === 'failed' ? 'failed' : state === 'ready' ? 'ready' : state === 'stopped' ? '' : 'going'}"></i>`;
const iconBtn = (action, id, name, title, more = '') => `<button class="row-btn" data-action="${action}" data-id="${esc(id)}" ${more} title="${esc(title)}" aria-label="${esc(title)}">${icon(name, { size: 13 })}</button>`;
const today = (t) => timeText(t, Date.now(), { soon: false });
const taskText = (info) => (info.state === 'failed' ? `failed: ${endedWhy(info)}` : [info.state === 'ready' ? '' : info.state, info.port && `port ${info.port}`, info.startedAt && info.state !== 'stopped' && `since ${today(info.startedAt)}`].filter(Boolean).join(', '));
const runText = (r) => [r.kind === 'schedule' ? 'scheduled task' : r.kind, r.why || (r.ms === null ? '' : duration(r.ms))].filter(Boolean).join(', ');

function branchHtml(p) {
  if (!p.codeFolder) return '';
  const g = O.git.get(p.codeFolder);
  if (!g) return '<span class="hint">Reading…</span>';
  if (g.error) return `<span class="hint pj-b" title="${esc(g.error)}">${esc(g.error)}</span>`;
  return two(`${icon('branches', { size: 12 })} ${esc(g.branch)}`, esc(gitText(g)), g.branch);
}
function tasksHtml(p) {
  const all = tasksOf(p), x = mainTask(all); if (!x) return '<span class="hint">nothing running</span>';
  const others = all.filter((y) => y !== x && isOn(y)).length, text = esc(taskText(x.info));
  return two(`${dot(x.info.state)}${esc(x.t.name)}`, x.info.state === 'failed' ? `<span class="ds-bad" title="${text}">${text}</span>${others ? `, ${others} running` : ''}` : others ? `and ${others} more running` : text || 'running', x.t.name);
}
function folderHtml(p) {
  if (p.id === GENERAL) return 'tasks and logs of their own';
  return p.codeFolder ? `<span class="mono" title="${esc(p.codeFolder)}">${esc(p.codeFolder)}</span>` : `no code folder <button class="link-btn" data-action="projects-folder" data-id="${esc(p.id)}">Choose…</button>`;
}

function rowHtml(p) {
  const id = esc(p.id), open = O.open.has(p.id), runs = runsOf(p), [last] = runs;
  return `<div class="pj-row${open ? ' open' : ''}">${iconBtn('projects-open', p.id, open ? 'chevron-down' : 'chevron-right', `${open ? 'Show less' : 'Show more'} of ${p.name}`, `aria-expanded="${open}"`)}
    <div class="pj-name">${two(`<button class="ds-name" data-action="projects-open" data-id="${id}" tabindex="-1">${esc(p.name)}</button>${isNow(p) ? ' <span class="gp-chip">current</span>' : ''}`, folderHtml(p))}</div>
    <div class="pj-branch">${branchHtml(p)}</div><div class="pj-tasks">${tasksHtml(p)}</div>
    <div class="pj-run">${last ? two(`${mark(last)} ${esc(last.name)}`, esc(`${today(last.at)}, ${runText(last)}`), last.name) : `<span class="hint">${O.at ? 'no runs yet' : 'Reading…'}</span>`}</div>
    ${iconBtn('projects-menu', p.id, 'more', `More for ${p.name}`)}</div>${open ? moreHtml(p, runs) : ''}`;
}
function moreHtml(p, runs) {
  const id = esc(p.id), data = { data: `data-id="${id}"` }, next = nextOf(p);
  const task = (x) => `<div class="pj-line">${dot(x.info.state)}<button class="ds-name" data-action="projects-task" data-id="${id}" data-task="${esc(x.t.id)}">${esc(x.t.name)}</button><span class="hint pj-cut">${esc(x.info.state === 'stopped' ? 'stopped' : taskText(x.info))}</span><span class="grow"></span>${isOn(x) ? iconBtn('list-stop', x.t.id, 'stop', `Stop ${x.t.name}`) : iconBtn('list-start', x.t.id, 'play', `Start ${x.t.name}`)}</div>`;
  const run = (r) => `<div class="pj-line">${mark(r)}<button class="ds-name" data-action="projects-run" data-id="${id}" data-kind="${r.kind}" data-of="${esc(r.of)}" data-run="${esc(r.id)}">${esc(r.name)}</button><span class="hint pj-cut" title="${esc(r.why)}">${esc(runText(r))}</span><span class="grow"></span><span class="hint">${esc(today(r.at))}</span></div>`;
  return `<div class="pj-more"><div><h4>Tasks</h4>${tasksOf(p).map(task).join('') || '<p class="hint">No tasks yet.</p>'}</div>
    <div><h4>Latest runs</h4>${runs.slice(0, RUNS_SHOWN).map(run).join('') || '<p class="hint">None yet. Pipelines are kept here, and tasks that record their runs.</p>'}${next ? `<p class="hint">Next: ${esc(next.name)}, ${esc(timeText(next.at))}</p>` : ''}</div>
    <div class="pj-go">${isNow(p) ? '' : btn('projects-switch', p.id === GENERAL ? 'Switch to no project' : 'Switch to this project', '', { ...data, cls: 'btn-primary' })}${p.codeFolder ? btn('projects-go', 'Source control', '', { data: `${data.data} data-to="git"` }) : ''}${btn('projects-go', 'Tasks &amp; logs', '', { data: `${data.data} data-to="tasks"` })}${btn('projects-go', 'Dashboard', '', { data: `${data.data} data-to="dashboard"` })}${p.codeFolder ? btn('projects-go', 'Files', '', { data: `${data.data} data-to="files"` }) : ''}</div></div>`;
}

export const projectRowsHtml = () => rowsShown().map(rowHtml).join('') || `<p class="pj-none hint">${DB.projects.length ? 'No project fits the filter.' : 'Add your first project with + Project.'}</p>`;
export const projectsPageHtml = () => `<div class="mn-top"><div class="grow"><h2>Projects</h2><p class="hint" id="pj-summary">${esc(summary())}</p></div>
    <input type="text" id="pj-filter" placeholder="Filter: name, branch…" aria-label="Filter the projects" spellcheck="false" value="${esc(O.filter)}" />
    <select id="pj-order" aria-label="Order">${ORDERS.map(([id, label]) => `<option value="${id}" ${id === order() ? 'selected' : ''}>${label}</option>`).join('')}</select>
    ${btn('projects-refresh', O.busy ? 'Reading…' : 'Refresh', 'Read branches and runs again', { off: O.busy })}<button class="btn-primary small" data-action="projects-new">+ Project</button></div>
  ${O.errors.map((x) => `<p class="warn-text mb-8">${esc(x)}</p>`).join('')}
  <section class="mn-card" aria-label="Projects"><div class="pj-row pj-head" aria-hidden="true"><span></span><span>Project and code folder</span><span>Branch</span><span>Tasks</span><span>Latest run</span><span></span></div>
    <div id="pj-rows">${projectRowsHtml()}</div><footer>Read from this computer only. What is left to pull is as of your last fetch.</footer></section>`;
