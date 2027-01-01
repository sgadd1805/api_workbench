// Rendering only: each render* function rebuilds one region of index.html from DB + S.
// Interactive elements carry data-action / ids that events.js dispatches on.
// The editor area shows one or two groups of tabs (groups.js, editors.js): requests, Compare, and the pages in PAGES.
// activity.js draws the icon bar and the sidebar's views, panel.js the bottom panel, layout.js the request/response split,
// the right-hand side panel and the status bar.
import { $, esc } from '../../shared/html.js';
import { DB, currentProject, viewOpen } from '../store.js';
import { renderSplit, renderSidePanel, renderStatusBar } from './layout.js';
import { settingsPageHtml } from './settings.js';
import { tokensPageHtml } from './tokens.js';
import { tasksPageHtml } from './tasks.js';
import { runnerPageHtml } from './runner.js';
import { loadPageHtml } from './load.js';
import { fuzzPageHtml } from './fuzz.js';
import { audioPageHtml } from './audio.js';
import { databasePageHtml } from './database.js';
import { timelinePageHtml } from './timeline.js';
import { composePageHtml } from './compose.js';
import { dashboardPageHtml } from './dashboard.js';
import { morningPageHtml } from './morning.js';
import { meetNotesPageHtml } from './meetnotes.js';
import { projectsPageHtml } from './projects.js';
import { fakesPageHtml } from './fakes.js';
import { awsPageHtml } from './aws.js';
import { cloudwatchPageHtml } from './cloudwatch.js';
import { s3PageHtml } from './s3.js';
import { sqsPageHtml } from './sqs.js';
import { dynamoPageHtml } from './dynamo.js';
import { jobSchedulesPageHtml } from './jobschedules.js';
import { jobCausePageHtml } from './jobcause.js';
import { hangPageHtml } from './hang.js';
import { settingsCheckPageHtml } from './settingscheck.js';
import { releaseCheckPageHtml } from './releasecheck.js';
import { localAwsPageHtml } from './localaws.js';
import { claudePageHtml, topicTabHtml } from './chat.js';
import { gitPageHtml } from './gitpage.js';
import { branchesPageHtml } from './branches.js';
import { storiesPageHtml } from './stories.js';
import { versionsPageHtml } from './localhistory.js';
import { mdHistoryPageHtml } from './mdhistory.js';
import { knowledgePageHtml } from './knowledge.js';
import { spacePageHtml } from './space.js';
import { perfPageHtml } from './perf.js';
import { vscodePageHtml } from './vscode.js';
import { gitlabPageHtml } from './gitlab.js';
import { rallyPageHtml } from './rally.js';
import { vaultPageHtml } from './vault.js';
import { renderSidebar, renderRequestRows } from './sidebar.js';
import { idOf, isChat, syncGroups } from '../groups.js';
import { renderTabBar, renderEditors, pageEl, visiblePages, restoreScroll, keepLogs, placeLogs, swappingFocus } from './editors.js';
import { renderActivityBar, renderSideView, VIEW_OF_PAGE } from './activity.js';
import { renderPanel, panelShows } from './panel.js';
import { renderRequestPanel } from './request.js';
import { renderResponsePanel } from './response.js';
import { renderCompare } from './compare.js';
import { envsPageHtml } from './envs.js';
import { accountsPageHtml } from './accounts.js';
import { historyPageHtml, renderHistoryList } from './history.js';
import { specsPageHtml } from './specs.js';
import { proxyPageHtml } from './proxy.js';
import { actuatorPageHtml } from './actuator.js';
import { swaggerPageHtml } from './swagger.js';
import { setupPageHtml } from './claudesetup.js';
import { setupJsonPageHtml, placeJsonEditor, leaveJsonEditor } from './setupjson.js';
import { icon } from '../../shared/icons.js';

export { renderSidebar, renderRequestRows, renderTabBar, renderRequestPanel, renderResponsePanel, renderCompare, renderSplit, renderSidePanel, renderStatusBar, renderPanel, renderSideView, pageEl, swappingFocus };
export { refreshSideSpecSoon, registerStatusItem, toolsFrameReady, toolsFrameWindow } from './layout.js';
export { forgetBranch } from '../repoat.js';
export { refreshTabBody, refreshSendButton, jsonStatus } from './request.js';
export { renderHistoryList, historyResponse } from './history.js';

const PAGES = { projects: projectsPageHtml, cause: jobCausePageHtml, hang: hangPageHtml, settingscheck: settingsCheckPageHtml, releasecheck: releaseCheckPageHtml, localaws: localAwsPageHtml, morning: morningPageHtml, dashboard: dashboardPageHtml, swagger: swaggerPageHtml, envs: envsPageHtml, accounts: accountsPageHtml, history: historyPageHtml, specs: specsPageHtml, settings: settingsPageHtml, tokens: tokensPageHtml, tasks: tasksPageHtml, runner: runnerPageHtml, load: loadPageHtml, fuzz: fuzzPageHtml, audio: audioPageHtml, database: databasePageHtml, timeline: timelinePageHtml, fakes: fakesPageHtml, aws: awsPageHtml, cloudwatch: cloudwatchPageHtml, s3: s3PageHtml, sqs: sqsPageHtml, ddb: dynamoPageHtml, jobschedules: jobSchedulesPageHtml, claude: claudePageHtml, claudesetup: setupPageHtml, knowledge: knowledgePageHtml, compose: composePageHtml, git: gitPageHtml, branches: branchesPageHtml, stories: storiesPageHtml, versions: versionsPageHtml, mdhistory: mdHistoryPageHtml, space: spacePageHtml, performance: perfPageHtml, vscode: vscodePageHtml, gitlab: gitlabPageHtml, rally: rallyPageHtml, vault: vaultPageHtml, meetnotes: meetNotesPageHtml, proxy: proxyPageHtml, actuator: actuatorPageHtml, setupjson: setupJsonPageHtml };

export const PAGE_NAMES = [...Object.keys(PAGES), 'compare'];

export function renderTopbar() {
  const p = currentProject(), l = DB.settings.layout;
  const mac = navigator.platform.startsWith('Mac'), mod = mac ? '⌘' : 'Ctrl+';
  const envSelect = p
    ? `<label class="hint" for="env-select">Env</label><select id="env-select" title="Active environment for ${esc(p.name)}">
        <option value="">No environment</option>${p.envs.map((e) => `<option value="${esc(e.id)}" ${e.id === p.activeEnv ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select>`
    : '';
  const toggle = (action, name, on, title) => `<button class="layout-toggle${on ? ' on' : ''}" data-action="${action}" title="${esc(title)}" aria-label="${esc(title)}" aria-pressed="${on}">${icon(name, { size: 16 })}</button>`;
  $('topbar').innerHTML = `<div class="topbar-left"><span class="app-title"><img class="app-logo" src="assets/logo.svg" alt="" />API Workbench</span>
      <button class="btn-ghost small btn-menu project-pick" data-action="menu-pick-project" ${DB.projects.length ? '' : 'disabled'} title="Switch project">${p ? esc(p.name) : 'No project'}</button>
      <button class="btn-ghost small btn-menu" data-action="menu-project" title="Environments, specs, settings, export">Project</button>
      <button class="btn-ghost small btn-menu" data-action="menu-import" title="cURL, collections, specs, captured traffic">Import</button></div>
    <button class="topbar-search" data-action="open-search" title="Search requests, API operations, files and commands (or press Shift twice)">${icon('search')} Search requests, operations, commands <span class="hint">${mac ? '⌘K' : 'Ctrl+K'}</span></button>
    <div class="topbar-right">${envSelect}
      <button class="btn-ghost small${l.session ? ' compare-active' : ''}" data-action="session-toggle" title="Login window, test accounts and capture" aria-pressed="${l.session}">Session</button>
      ${toggle('bar-toggle', 'side-left', l.barOpen, `Sidebar (${mod}B)`)}
      ${toggle('panel-toggle', 'side-bottom', l.panelOpen, `Bottom panel (${mod}J)`)}
      ${toggle('side-toggle', 'side-right', l.sideOpen, `Side panel: Spec, Git, Notes, Tools (${mod}\\)`)}
    </div>`;
}

// Redraws the pages on screen, or only one of them, by its name or a Claude topic's key (a page that isn't on screen draws when it comes forward).
export function renderPage(name) {
  for (const page of visiblePages()) {
    const el = pageEl(page), html = isChat(page) ? () => topicTabHtml(idOf(page)) : PAGES[page];
    if (el && html && (!name || name === page)) { const json = page === 'setupjson'; keepLogs(el); if (json) leaveJsonEditor(el); el.innerHTML = html(); restoreScroll(page); placeLogs(el); if (json) placeJsonEditor(el); }
  }
  // The sidebar's view of the same thing (branches, queries, tasks) follows.
  if (!name || [].concat(VIEW_OF_PAGE[name]).includes(DB.settings.layout.view)) renderSideView();
}

// Something was added to History: the sidebar's list and the bottom panel's Network tab.
export function renderHistoryViews() {
  if (viewOpen('requests') && DB.settings.layout.sections.includes('history')) renderHistoryList();
  if (panelShows('network')) renderPanel();
}

const drawRequest = () => { renderSplit(); renderRequestPanel(); renderResponsePanel(); };

let afterAll = () => {};
export const onRenderAll = (fn) => { afterAll = fn; };

export function renderAll() {
  syncGroups();
  document.getElementById('dev-toolbar').hidden = !DB.settings.layout.session;
  renderTopbar(); renderActivityBar(); renderSidebar(); renderEditors(drawRequest); renderTabBar(); renderPage(); drawRequest();
  renderCompare(); renderSidePanel(); renderPanel(); renderStatusBar();
  afterAll();
}
