// The icon bar on the far left and the sidebar views it opens. Requests is drawn by sidebar.js; source control, database
// and run show the lists of the Git, Database and Tasks pages, which leave them out while they're here; tools lists every page.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S, currentProject, currentPlace, viewOpen } from '../store.js';
import { gitPage } from '../gitpage.js';
import { unseenCount } from '../logwatch.js';
import { gitSideHtml } from './gitpage.js';
import { branchSideHtml } from './branches.js';
import { storiesSideHtml } from './stories.js';
import { databaseListHtml } from './database.js';
import { taskListHtml } from './tasks.js';
import { fileTreeHtml } from './files.js';
import { fileSearchHtml } from './filesearch.js';
import { todosHtml } from './todos.js';
import { commandsHtml } from './commands.js';
import { swaggerSideHtml } from './swagger.js';
import { topicsHtml } from './chat.js';
import { gitlabSideHtml } from './gitlab.js';
import { rallySideHtml } from './rally.js';
import { keepingPlace } from './keep.js';
import { inOrder } from '../bar.js';
import { showing } from '../groups.js';

export const VIEWS = [['requests', 'Requests', 'requests'], ['files', 'Files', 'files'], ['search', 'Search in files', 'search'], ['git', 'Source control', 'git'], ['branches', 'Compare branches', 'branches'], ['stories', 'Story changes', 'layers'], ['gitlab', 'GitLab', 'gitlab'], ['rally', 'Rally', 'rally'], ['database', 'Database', 'database'], ['run', 'Tasks and logs', 'run'], ['commands', 'Project commands', 'commands'], ['todos', 'To-do list', 'todos'], ['swagger', 'Swagger viewer', 'book'], ['claude', 'Claude chat', 'chat'], ['tools', 'Tools', 'tools']];
// The page whose lists a view holds.
export const VIEW_OF_PAGE = { git: 'git', branches: 'branches', stories: 'stories', gitlab: 'gitlab', rally: 'rally', database: 'database', tasks: 'run', swagger: 'swagger', claude: 'claude' };
const L = () => DB.settings.layout;

// The bar: the views above, and pages and panels worth an icon of their own. It can be rearranged (bar.js, actions/bar.js).
const view = ([id, title, name], action = 'show-view') => ({ id, title, name, action, on: () => viewOpen(id) });
const PAIRED = { branches: 'branches-toggle', stories: 'stories-toggle', gitlab: 'gitlab-toggle', rally: 'rally-toggle', run: 'tasks-toggle', swagger: 'swagger-icon', claude: 'claude-icon' }; // views that open their page as well
export const ICONS = [view(VIEWS[0], PAIRED.requests), { id: 'dashboard', title: 'Dashboard', name: 'dashboard', action: 'open-dashboard', on: () => showing('dashboard') }, ...VIEWS.slice(1, -2).map((v) => view(v, PAIRED[v[0]])),
  { id: 'aws', title: 'AWS Batch', name: 'cloud', action: 'open-aws', on: () => showing('aws') },
  { id: 'cloudwatch', title: 'CloudWatch logs', name: 'cloudlogs', action: 'open-cloudwatch', on: () => showing('cloudwatch') },
  view(VIEWS.at(-2), PAIRED.claude),
  { id: 'notes', title: 'Notes', name: 'edit', action: 'side-toggle-notes', on: () => L().sideOpen && L().sideTab === 'notes' },
  { id: 'audio', title: 'Audio', name: 'audio', action: 'open-audio', on: () => showing('audio') },
  { id: 'performance', title: 'Performance', name: 'pulse', action: 'open-performance', on: () => showing('performance') }, view(VIEWS.at(-1))];
export const barIcons = () => inOrder(ICONS.map((x) => x.id), L().barOrder);

export function renderActivityBar() {
  const p = currentProject(), badge = { git: p?.codeFolder ? gitPage(p.codeFolder).overview?.files.length : 0, run: unseenCount(currentPlace().id) };
  const what = { git: 'changed files', run: 'flagged log lines' };
  const button = ({ id, title, name, action, on }) => `<button class="activity${on() ? ' active' : ''}" data-action="${action}" data-view="${id}" data-icon="${id}" draggable="true" title="${esc(title)}${badge[id] ? ` (${badge[id]} ${what[id]})` : ''}" aria-label="${esc(title)}" aria-pressed="${on()}">
      ${icon(name, { size: 20 })}${id === 'audio' && (S.meetings.now || S.audio.recording) ? '<span class="activity-dot" title="Recording"></span>' : ''}${badge[id] ? `<span class="activity-badge">${badge[id] > 99 ? '99+' : badge[id]}</span>` : ''}</button>`;
  const shown = barIcons().filter((id) => !L().barHidden.includes(id)).map((id) => ICONS.find((x) => x.id === id));
  $('activity-bar').innerHTML = `<div class="activity-icons">${shown.map(button).join('')}</div>
    <button class="activity" data-action="open-settings" title="Settings" aria-label="Settings">${icon('gear', { size: 20 })}</button>`;
}

const TOOLS = [
  ['Test', [['open-runner', 'Collection runner', 'run'], ['open-load', 'Load test', 'gauge'], ['open-fuzz', 'Fuzz from spec', 'warning'], ['toggle-compare', 'Compare', 'compare']]],
  ['Watch traffic', [['open-dashboard', 'Dashboard', 'dashboard'], ['open-tasks', 'Tasks & logs', 'run'], ['open-proxy', 'Intercepting proxy', 'requests'], ['session-toggle', 'Session toolbar', 'globe'], ['open-actuator', 'Spring Boot Actuator', 'gauge'], ['open-timeline', 'Record timeline', 'timeline'], ['open-fakes', 'Fake services', 'fakes']]],
  ['Claude', [['open-claude', 'Claude chat', 'chat'], ['open-compose', 'Describe a request', 'edit']]],
  ['AWS', [['open-aws', 'AWS Batch', 'cloud'], ['open-cloudwatch', 'CloudWatch logs', 'cloudlogs']]],
  ['Set up', [['open-envs', 'Environments', 'globe'], ['open-specs', 'API specs', 'file'], ['open-swagger', 'Swagger viewer', 'book'], ['open-tokens', 'Token sources', 'key'], ['open-test-accounts', 'Test accounts', 'key']]],
  ['More', [['side-toggle-notes', 'Notes', 'edit'], ['side-toggle-tools', 'JWT, Base64, JSON, Diff…', 'tools'], ['open-audio', 'Audio', 'audio'], ['open-performance', 'Performance', 'pulse']]],
];
const toolsHtml = () => TOOLS.map(([title, items]) => `<div class="side-list-title">${title}</div>${items.map(([action, label, name]) =>
  `<div class="sidebar-item" data-action="${action}">${icon(name)}<span class="item-name">${esc(label)}</span></div>`).join('')}`).join('');

const HTML = { files: fileTreeHtml, search: fileSearchHtml, git: gitSideHtml, branches: branchSideHtml, stories: storiesSideHtml, gitlab: gitlabSideHtml, rally: rallySideHtml, database: databaseListHtml, run: taskListHtml, commands: commandsHtml, todos: todosHtml, swagger: swaggerSideHtml, claude: topicsHtml, tools: toolsHtml };
const TITLE = Object.fromEntries(VIEWS.map(([id, title]) => [id, title]));
const PAGE = { git: ['open-git-page', 'Show the commit graph'], database: ['open-database', 'Open the Database page'], run: ['open-tasks', 'Open the Tasks page'], swagger: ['open-swagger', 'Show the document'] };

export function renderSideView() {
  const { view, barOpen } = L(), html = HTML[view], el = $('other-view');
  $('sidebar').style.display = $('sidebar-resize').style.display = barOpen ? '' : 'none';
  $('requests-view').style.display = html ? 'none' : '';
  el.style.display = html ? '' : 'none';
  if (!html || !barOpen) { el.innerHTML = ''; return; }
  const open = PAGE[view];
  keepingPlace(el, () => {
    el.innerHTML = `<div class="side-view-head"><span class="grow">${TITLE[view]}</span>${open ? `<button class="btn-ghost small" data-action="${open[0]}" title="${open[1]}">${view === 'git' ? 'Graph' : 'Open'}</button>` : ''}</div>
      <div class="side-view-body side-${view}" ${['git', 'branches', 'stories', 'gitlab', 'rally', 'files', 'search'].includes(view) ? '' : `data-scroll="view-${view}"`}>${html()}</div>`;
  });
}
