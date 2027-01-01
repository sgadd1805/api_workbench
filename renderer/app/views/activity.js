// The icon bar on the far left, a group of pages behind each icon, and the sidebar views it opens. Requests is drawn by sidebar.js; source control, database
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
import { pipelinesSideHtml } from './pipelines.js';
import { filesViewHtml } from './files.js';
import { fileSearchHtml } from './filesearch.js';
import { todosHtml } from './todos.js';
import { commandsHtml } from './commands.js';
import { swaggerSideHtml } from './swagger.js';
import { topicsHtml } from './chat.js';
import { setupSideHtml } from './claudesetup.js';
import { gitlabSideHtml } from './gitlab.js';
import { rallySideHtml } from './rally.js';
import { vaultSideHtml } from './vault.js';
import { keepingPlace } from './keep.js';
import { inOrder, grouped, groupOf } from '../bar.js';
import { showing } from '../groups.js';
import { hasEditor } from './vscode.js';

export const VIEWS = [['requests', 'Requests', 'requests'], ['files', 'Files', 'files'], ['search', 'Search in files', 'search'], ['git', 'Source control', 'git'], ['branches', 'Compare branches', 'branches'], ['stories', 'Story changes', 'layers'], ['rally', 'Rally', 'rally'], ['gitlab', 'GitLab', 'gitlab'], ['database', 'Database', 'database'], ['run', 'Tasks and logs', 'run'], ['pipelines', 'Pipelines', 'pipeline'], ['commands', 'Project commands', 'commands'], ['todos', 'To-do list', 'todos'], ['vault', 'Obsidian vault', 'vault'], ['swagger', 'Swagger viewer', 'book'], ['claude', 'Claude chat', 'chat'], ['claudesetup', 'Claude Code setup', 'gear'], ['tools', 'Tools', 'tools']];
// The views that hold a page's lists.
export const VIEW_OF_PAGE = { git: 'git', branches: 'branches', stories: 'stories', gitlab: 'gitlab', rally: 'rally', database: 'database', tasks: ['run', 'pipelines'], swagger: 'swagger', claude: 'claude', claudesetup: 'claudesetup' };
const L = () => DB.settings.layout;

// The bar's pages: the views above, and pages and panels without a list of their own. bar.js groups them; they can be rearranged (actions/bar.js).
const view = ([id, title, name], action = 'show-view') => ({ id, title, name, action, on: () => viewOpen(id) });
const PAIRED = { branches: 'branches-toggle', stories: 'stories-toggle', gitlab: 'gitlab-toggle', rally: 'rally-toggle', vault: 'vault-toggle', run: 'tasks-toggle', pipelines: 'pipelines-toggle', swagger: 'swagger-icon', claude: 'claude-icon', claudesetup: 'claudesetup-icon' }; // views that open their page as well
export const ICONS = [...VIEWS.slice(0, -3).flatMap((v) => [view(v, PAIRED[v[0]]), ...(v[0] === 'stories' ? [{ id: 'releasecheck', title: 'Release check', name: 'release', action: 'open-releasecheck', on: () => showing('releasecheck') }, { id: 'mdhistory', title: 'Markdown history', name: 'history', action: 'open-mdhistory', on: () => showing('mdhistory') }, { id: 'settingscheck', title: 'Settings check', name: 'compare', action: 'open-settingscheck', on: () => showing('settingscheck') }, { id: 'morning', title: 'Morning', name: 'morning', action: 'open-morning', on: () => showing('morning') }, { id: 'projects', title: 'Projects', name: 'projects', action: 'open-projects', on: () => showing('projects') }] : []), ...(v[0] === 'commands' ? [{ id: 'dashboard', title: 'Dashboard', name: 'dashboard', action: 'open-dashboard', on: () => showing('dashboard') }, { id: 'localaws', title: 'Local AWS', name: 'localcloud', action: 'open-localaws', on: () => showing('localaws') }, { id: 'hang', title: 'Why it hangs', name: 'threads', action: 'open-hang', on: () => showing('hang') }] : []), ...(v[0] === 'vault' ? [{ id: 'meetnotes', title: 'Meeting notes', name: 'meetnotes', action: 'open-meetnotes', on: () => showing('meetnotes') }] : [])]),
  ...(hasEditor() ? [{ id: 'vscode', title: 'VS Code', name: 'plugins', action: 'open-vscode', on: () => showing('vscode') }] : []),
  { id: 'aws', title: 'AWS Batch', name: 'cloud', action: 'open-aws', on: () => showing('aws') },
  { id: 'jobschedules', title: 'Job schedules', name: 'clock', action: 'open-jobschedules', on: () => showing('jobschedules') },
  { id: 'cloudwatch', title: 'CloudWatch logs', name: 'cloudlogs', action: 'open-cloudwatch', on: () => showing('cloudwatch') },
  { id: 's3', title: 'S3 files', name: 'bucket', action: 'open-s3', on: () => showing('s3') },
  { id: 'sqs', title: 'SQS queues', name: 'queue', action: 'open-sqs', on: () => showing('sqs') },
  { id: 'ddb', title: 'DynamoDB', name: 'keytable', action: 'open-ddb', on: () => showing('ddb') },
  view(VIEWS.at(-3), PAIRED.claude), view(VIEWS.at(-2), PAIRED.claudesetup),
  { id: 'knowledge', title: 'Knowledge', name: 'knowledge', action: 'open-knowledge', on: () => showing('knowledge') },
  { id: 'notes', title: 'Notes', name: 'edit', action: 'side-toggle-notes', on: () => L().sideOpen && L().sideTab === 'notes' },
  { id: 'audio', title: 'Audio', name: 'audio', action: 'open-audio', on: () => showing('audio') },
  { id: 'performance', title: 'Performance', name: 'pulse', action: 'open-performance', on: () => showing('performance') }, view(VIEWS.at(-1))];
export const barIcons = () => inOrder(ICONS.map((x) => x.id), L().barOrder);

const iconOf = (id) => ICONS.find((x) => x.id === id);
export const isView = (id) => VIEWS.some(([v]) => v === id);
// Pages the window around the app has its own of: VS Code's files, search and audio (its extension names them).
const elsewhere = () => (document.documentElement.dataset?.barWithout || '').split(' ');
const shownPages = () => barIcons().filter((id) => !L().barHidden.includes(id)).map(iconOf);
export const barGroups = () => { const not = elsewhere(); return grouped(shownPages().filter((x) => !not.includes(x.id))); };
export const barPins = () => { const not = elsewhere(); return (L().barPins || []).filter((id) => iconOf(id) && !L().barHidden.includes(id) && !not.includes(id)); };
// The page the sidebar is on or, while it's closed, one in front that has no list.
export const pageOn = (id) => (id === 'notes' || !L().barOpen ? !!iconOf(id)?.on() : viewOpen(id));
// The page a group's icon opens: the one it was on last. Notes is a panel at the side, so it isn't one to go back to.
export const pageToOpen = (g) => g.pages.find((x) => x.id === L().barLast?.[g.id])?.id || g.pages.find((x) => x.id !== 'notes')?.id || g.pages[0].id;

const SHORT = { git: 'Git', branches: 'Compare', stories: 'Stories', run: 'Tasks', hang: 'Hangs', commands: 'Commands', todos: 'To-do', vault: 'Vault', meetnotes: 'Meetings', aws: 'Batch', jobschedules: 'Schedules', cloudwatch: 'Logs', s3: 'S3', sqs: 'SQS', ddb: 'Dynamo', search: 'Search', swagger: 'Swagger', claude: 'Claude', claudesetup: 'Setup', performance: 'Perf', mdhistory: 'Markdown', settingscheck: 'Settings', releasecheck: 'Release', localaws: 'Local' }; // under a pinned icon
const WHAT = { git: 'changed files', run: 'flagged log lines' };
const badges = () => { const p = currentProject(); return { git: p?.codeFolder ? gitPage(p.codeFolder).overview?.files.length || 0 : 0, run: unseenCount(currentPlace().id) }; };
const titled = (title, ids, badge) => { const some = ids.filter((id) => badge[id]); return title + (some.length ? ` (${some.map((id) => `${badge[id]} ${WHAT[id]}`).join(', ')})` : ''); };
const recording = () => S.meetings.now || S.audio.recording;
const badgeHtml = (n) => (n ? `<span class="activity-badge">${n > 99 ? '99+' : n}</span>` : '');
const dotHtml = '<span class="activity-dot" title="Recording"></span>';

// Draws html into el; the button that had the keyboard keeps it.
function redraw(el, html) {
  const at = el.contains?.(document.activeElement) ? document.activeElement.dataset : null;
  el.innerHTML = html;
  if (at?.key) el.querySelector(`[data-key="${CSS.escape(at.key)}"]`)?.focus({ preventScroll: true });
}

export function renderActivityBar() {
  const badge = badges(), groups = barGroups(), pins = barPins(), el = $('activity-bar');
  const button = ({ key, title, label, name, ids, on, more }) => `<button class="activity${on ? ' active' : ''}" data-key="${key}" ${more} title="${esc(titled(title, ids, badge))}" aria-label="${esc(title)}" aria-pressed="${on}">
      ${icon(name, { size: 20 })}<span class="activity-name">${esc(label)}</span>${ids.includes('audio') && recording() ? dotHtml : ''}${badgeHtml(ids.reduce((n, id) => n + (badge[id] || 0), 0))}</button>`;
  // A pinned page lights its own icon, not its group's.
  const group = (g) => button({ key: `group-${g.id}`, title: g.title, label: g.title, name: g.icon, ids: g.pages.map((x) => x.id), on: g.pages.some((x) => x.id !== 'notes' && !pins.includes(x.id) && pageOn(x.id)), more: `data-action="bar-group" data-group="${g.id}"` });
  const pin = (x) => button({ key: `pin-${x.id}`, title: x.title, label: SHORT[x.id] || x.title, name: x.name, ids: [x.id], on: pageOn(x.id), more: `data-action="bar-pin" data-icon="${x.id}" draggable="true"` });
  // What the VS Code extension's side panel lists.
  if (el.dataset) el.dataset.pages = JSON.stringify(shownPages().map((x) => ({ id: x.id, on: pageOn(x.id), badge: !badge[x.id] ? '' : badge[x.id] > 99 ? '99+' : String(badge[x.id]), hint: titled(x.title, [x.id], badge) })));
  redraw(el, `<div class="activity-icons">${groups.map(group).join('')}${pins.length ? `<div class="activity-sep"></div>${pins.map((id) => pin(iconOf(id))).join('')}` : ''}</div>
    <button class="activity" data-action="open-settings" data-key="settings" title="Settings" aria-label="Settings">${icon('gear', { size: 20 })}</button>`);
  renderPageList(groups, badge);
}

// Above the sidebar's view: the pages of its group. A group of one page has no list.
function renderPageList(groups, badge) {
  const el = $('page-list'), g = groups.find((x) => x.id === groupOf(L().view).id), listed = !!g && (g.pages.length > 1 || g.pages[0].id !== L().view || !isView(L().view));
  el.style.display = listed && L().barOpen ? '' : 'none';
  redraw(el, !listed ? '' : `<div class="page-list-head">${esc(groupOf(L().view).title)}</div>${g.pages.map(({ id, title, name }) => {
    const pinned = (L().barPins || []).includes(id), what = `${pinned ? 'Unpin' : 'Pin'} ${title}`;
    return `<div class="page-row${pageOn(id) ? ' active' : ''}" data-icon="${id}" draggable="true"><button class="page-open" data-action="bar-page" data-id="${id}" data-key="page-${id}" title="${esc(titled(title, [id], badge))}" ${id === 'notes' ? `aria-pressed="${pageOn(id)}"` : pageOn(id) ? 'aria-current="page"' : ''}>
      ${icon(name, { size: 16 })}<span class="grow">${esc(title)}</span>${id === 'audio' && recording() ? dotHtml : ''}${badgeHtml(badge[id])}</button><button class="row-btn page-pin${pinned ? ' on' : ''}" data-action="bar-pin-toggle" data-id="${id}" data-key="pin-toggle-${id}" title="${esc(what)}" aria-label="${esc(what)}">${icon('pin', { size: 13 })}</button></div>`;
  }).join('')}`);
}

const TOOLS = [
  ['Test', [['open-runner', 'Collection runner', 'run'], ['open-load', 'Load test', 'gauge'], ['open-fuzz', 'Fuzz from spec', 'warning'], ['toggle-compare', 'Compare', 'compare']]],
  ['Watch traffic', [['open-dashboard', 'Dashboard', 'dashboard'], ['open-tasks', 'Tasks & logs', 'run'], ['open-proxy', 'Intercepting proxy', 'requests'], ['session-toggle', 'Session toolbar', 'globe'], ['open-actuator', 'Spring Boot Actuator', 'gauge'], ['open-hang', 'Why a Java service hangs', 'threads'], ['open-settingscheck', 'Settings check', 'compare'], ['open-timeline', 'Record timeline', 'timeline'], ['open-fakes', 'Fake services', 'fakes'], ['open-localaws', 'Local AWS', 'localcloud']]],
  ['Claude', [['open-claude', 'Claude chat', 'chat'], ['open-claudesetup', 'Claude Code setup', 'gear'], ['open-knowledge', 'Knowledge: past sessions', 'knowledge'], ['open-compose', 'Describe a request', 'edit'], ['open-meetnotes', 'Meeting notes', 'meetnotes']]],
  ['AWS', [['open-aws', 'AWS Batch', 'cloud'], ['open-jobschedules', 'Job schedules', 'clock'], ['open-cloudwatch', 'CloudWatch logs', 'cloudlogs'], ['open-s3', 'S3 files', 'bucket'], ['open-sqs', 'SQS queues', 'queue'], ['open-ddb', 'DynamoDB', 'keytable']]],
  ['Set up', [['open-envs', 'Environments', 'globe'], ['open-specs', 'API specs', 'file'], ['open-swagger', 'Swagger viewer', 'book'], ['open-tokens', 'Token sources', 'key'], ['open-test-accounts', 'Test accounts', 'key'], ['setupjson-project', 'Setup as JSON', 'gear']]],
  ['More', [['side-toggle-notes', 'Notes', 'edit'], ['open-mdhistory', 'Markdown history', 'history'], ['side-toggle-tools', 'JWT, Base64, JSON, Diff…', 'tools'], ['open-audio', 'Audio', 'audio'], ['open-performance', 'Performance', 'pulse'], ...(hasEditor() ? [['open-vscode', 'VS Code and its plugins', 'plugins']] : [])]],
];
const toolsHtml = () => TOOLS.map(([title, items]) => `<div class="side-list-title">${title}</div>${items.map(([action, label, name]) =>
  `<div class="sidebar-item" data-action="${action}">${icon(name)}<span class="item-name">${esc(label)}</span></div>`).join('')}`).join('');

const HTML = { files: filesViewHtml, search: fileSearchHtml, git: gitSideHtml, branches: branchSideHtml, stories: storiesSideHtml, gitlab: gitlabSideHtml, rally: rallySideHtml, vault: vaultSideHtml, database: databaseListHtml, run: () => taskListHtml({ side: true }), pipelines: pipelinesSideHtml, commands: commandsHtml, todos: todosHtml, swagger: swaggerSideHtml, claude: topicsHtml, claudesetup: setupSideHtml, tools: toolsHtml };
const TITLE = Object.fromEntries(VIEWS.map(([id, title]) => [id, title]));
const PAGE = { git: ['open-git-page', 'Show the commit graph'], database: ['open-database', 'Open the Database page'], run: ['open-tasks', 'Open the Tasks page'], pipelines: ['open-tasks', 'Open the Tasks page'], swagger: ['open-swagger', 'Show the document'] };

export function renderSideView() {
  const { view, barOpen } = L(), html = HTML[view], el = $('other-view');
  $('sidebar').style.display = $('sidebar-resize').style.display = barOpen ? '' : 'none';
  const listless = !html && view !== 'requests' && ICONS.some((x) => x.id === view); // a page that is only a tab: the list of its group is all there is
  $('requests-view').style.display = html || listless ? 'none' : '';
  el.style.display = html ? '' : 'none';
  if (!html || !barOpen) { el.innerHTML = ''; return; }
  const open = PAGE[view];
  keepingPlace(el, () => {
    el.innerHTML = `<div class="side-view-head"><span class="grow">${TITLE[view]}</span>${open ? `<button class="btn-ghost small" data-action="${open[0]}" title="${open[1]}">${view === 'git' ? 'Graph' : 'Open'}</button>` : ''}</div>
      <div class="side-view-body side-${view}" ${['git', 'branches', 'stories', 'gitlab', 'rally', 'files', 'search', 'vault'].includes(view) ? '' : `data-scroll="view-${view}"`}>${html()}</div>`;
  });
}
