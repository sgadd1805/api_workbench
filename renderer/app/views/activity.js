// The icon bar on the far left and the sidebar views it opens. Requests is drawn by sidebar.js; source control, database
// and run show the lists of the Git, Database and Tasks pages, which leave them out while they're here; tools lists every page.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, currentProject, viewOpen } from '../store.js';
import { gitPage } from '../gitpage.js';
import { unseenCount } from '../logwatch.js';
import { gitSideHtml } from './gitpage.js';
import { branchSideHtml } from './branches.js';
import { databaseListHtml } from './database.js';
import { taskListHtml } from './tasks.js';
import { fileTreeHtml } from './files.js';
import { fileSearchHtml } from './filesearch.js';
import { todosHtml } from './todos.js';
import { keepingPlace } from './keep.js';

export const VIEWS = [['requests', 'Requests', 'requests'], ['files', 'Files', 'files'], ['search', 'Search in files', 'search'], ['git', 'Source control', 'git'], ['branches', 'Compare branches', 'branches'], ['database', 'Database', 'database'], ['run', 'Tasks and logs', 'run'], ['todos', 'To-do list', 'todos'], ['tools', 'Tools', 'tools']];
// The page whose lists a view holds.
export const VIEW_OF_PAGE = { git: 'git', branches: 'branches', database: 'database', tasks: 'run' };
const L = () => DB.settings.layout;

export function renderActivityBar() {
  const p = currentProject(), badge = { git: p?.codeFolder ? gitPage(p.codeFolder).overview?.files.length : 0, run: p ? unseenCount(p.id) : 0 };
  const what = { git: 'changed files', run: 'flagged log lines' };
  const button = ([id, title, name]) => `<button class="activity${viewOpen(id) ? ' active' : ''}" data-action="${id === 'branches' ? 'branches-toggle' : 'show-view'}" data-view="${id}" title="${esc(title)}${badge[id] ? ` (${badge[id]} ${what[id]})` : ''}" aria-label="${esc(title)}" aria-pressed="${viewOpen(id)}">
      ${icon(name, { size: 20 })}${badge[id] ? `<span class="activity-badge">${badge[id] > 99 ? '99+' : badge[id]}</span>` : ''}</button>`;
  $('activity-bar').innerHTML = `${VIEWS.map(button).join('')}<span class="grow"></span>
    <button class="activity" data-action="open-settings" title="Settings" aria-label="Settings">${icon('gear', { size: 20 })}</button>`;
}

const TOOLS = [
  ['Test', [['open-runner', 'Collection runner', 'run'], ['open-load', 'Load test', 'gauge'], ['open-fuzz', 'Fuzz from spec', 'warning'], ['toggle-compare', 'Compare', 'compare']]],
  ['Watch traffic', [['open-proxy', 'Intercepting proxy', 'requests'], ['session-toggle', 'Session toolbar', 'globe'], ['open-actuator', 'Spring Boot Actuator', 'gauge']]],
  ['Set up', [['open-envs', 'Environments', 'globe'], ['open-specs', 'API specs', 'file'], ['open-tokens', 'Token sources', 'key'], ['open-test-accounts', 'Test accounts', 'key']]],
  ['More', [['side-toggle-notes', 'Notes', 'edit'], ['side-toggle-tools', 'JWT, Base64, JSON, Diff…', 'tools'], ['open-audio', 'Audio', 'audio']]],
];
const toolsHtml = () => TOOLS.map(([title, items]) => `<div class="side-list-title">${title}</div>${items.map(([action, label, name]) =>
  `<div class="sidebar-item" data-action="${action}">${icon(name)}<span class="item-name">${esc(label)}</span></div>`).join('')}`).join('');

const HTML = { files: fileTreeHtml, search: fileSearchHtml, git: gitSideHtml, branches: branchSideHtml, database: databaseListHtml, run: taskListHtml, todos: todosHtml, tools: toolsHtml };
const TITLE = Object.fromEntries(VIEWS.map(([id, title]) => [id, title]));
const PAGE = { git: ['open-git-page', 'Show the commit graph'], database: ['open-database', 'Open the Database page'], run: ['open-tasks', 'Open the Tasks page'] };

export function renderSideView() {
  const { view, barOpen } = L(), html = HTML[view], el = $('other-view');
  $('sidebar').style.display = $('sidebar-resize').style.display = barOpen ? '' : 'none';
  $('requests-view').style.display = html ? 'none' : '';
  el.style.display = html ? '' : 'none';
  if (!html || !barOpen) { el.innerHTML = ''; return; }
  const open = PAGE[view];
  keepingPlace(el, () => {
    el.innerHTML = `<div class="side-view-head"><span class="grow">${TITLE[view]}</span>${open ? `<button class="btn-ghost small" data-action="${open[0]}" title="${open[1]}">${view === 'git' ? 'Graph' : 'Open'}</button>` : ''}</div>
      <div class="side-view-body side-${view}" ${['git', 'branches', 'files', 'search'].includes(view) ? '' : `data-scroll="view-${view}"`}>${html()}</div>`;
  });
}
