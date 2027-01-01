// Document-level event delegation for the main window. Clicks go to ACTIONS (actions/);
// edits are mapped by element id below, key/value rows by their data-list.
import { onRetentionChange } from './actions/retention.js';
import { $ } from '../shared/html.js';
import { on } from '../shared/bus.js';
import { DB, S, saveDB, setRequestUrl, activeTab } from './store.js';
import { renderResponsePanel, renderSidebar, renderRequestRows, renderRequestPanel, renderTopbar, renderTabBar, refreshTabBody, jsonStatus, renderHistoryList, refreshSideSpecSoon } from './views/index.js';
import { closeMenu } from './views/menu.js';
import { filterBranches } from './actions/git.js';
import { onReplayInput, onReplayChange } from './actions/history.js';
import {
  ACTIONS, onCommandKey, onZenKey, sendCurrent, closeTabs, cycleTab, onPanelInput, onPanelChange, wireEditorTabs, togglePanel, focusSide, onRowInput, pickSlot, selectActiveEnv, renameSelectedEnv,
  openAccounts, onAccountInput, importCapture, openCapture, saveCaptureFlow, useLoginSession, linkOperation, openSearch, onSearchInput, onSearchKey,
  onSchedulesInput, onSchedulesChange, onNetworkInput, onCodeQueryInput, onCodeQueryChange, openCodeQuery, onTaskInput, onTaskChange, onPipelineInput, onPipelineChange, onReachField, wirePipelines, wireRallyCustomize, wireDashboard, onProjectsInput, onProjectsChange, onMorningInput, onMorningChange, onMorningKey, onRunnerInput, onRunnerChange, onLoadInput, onFuzzInput, onFuzzChange, onAudioInput, onAudioChange, onDatabaseInput, onDatabaseChange, onAskDbInput, onAskDbKey, onSuggestChange, onStoryCheckChange, onStoryPathInput, onStoryPathChange, onTestPlanInput, onTestPlanChange, onComposeInput, onComposeKey, onTimelineInput, onTimelineChange, onFakesInput, onFakesChange, onAwsInput, onAwsChange, onCloudwatchInput, onCloudwatchChange, onS3Input, onS3Change, onSqsInput, onSqsChange, onDdbInput, onDdbChange, onJobCauseInput, onJobCauseChange, onHangInput, onHangChange, onSettingsCheckInput, onSettingsCheckChange, onReleaseCheckInput, onReleaseCheckChange, onReleaseCheckKey, onSetupJsonChange, onLocalAwsInput, onLocalAwsChange, onChatInput, onChatChange, onChatKey, onGitPageInput, onGitPageChange, onGitPageKey, onDiffKey, wireGitPage, saveFile, onFileTreeKey, openFinder, openFileSearch, onFinderInput, onFinderKey, onTabHistoryInput, onTabHistoryKey, onFileSearchInput, onVaultInput, onMeetNotesInput, onMeetNotesChange, onVersionsInput, onMdHistoryInput, onKnowledgeInput, onKnowledgeChange, onRallyInput, onRallyChange, onRallyKey, onGitlabInput, onGitlabChange, onGitlabKey, onVersionsChange, onBranchesInput, onBranchesChange, onReviewChange, onBuildFixChange, onBranchesKey, onStoriesChange, onStoriesKey, onCompareChange, onViewerInput, onSnapshotInput, onSpecToolInput, onSpecToolChange, onProxyInput, onProxyChange, onActuatorInput, onActuatorChange, onLogWatchInput, onProtocolInput, onProtocolChange, wireLayoutDrag, onSettingsInput, onSettingsChange, showShortcuts, onNoteInput, onTodoInput, onSetupInput, onSetupChange, onSwaggerInput, onCommandsInput, wireCommands, onSwaggerChange, wireBar, submitTodo, onNoteChange, onTokenSourceInput, onTokenSourceChange,
} from './actions/index.js';
import { closeModal } from './modal.js';
import { sides, MAX_GROUPS } from './groups.js';
import { appKey, inTerminal, onTerminalKey, selectShell } from './terminal.js';
import { wireEditors } from './editor.js';
import { wireSidebar } from './actions/sidebar.js';
import { wireAutoScroll } from './autoscroll.js';
import { wireDoubleShift } from '../shared/doubleshift.js';
import { wireA11y } from './a11y.js';
import { mcpIfAsked } from './mcp.js';
import { runAssertions } from './assertions.js';
import { AUTH_INPUT_KEYS, newAuth } from './auth.js';

// 'input' events on the request editor, keyed by element id. Each one saves the DB afterwards.
const ON_INPUT = {
  'url-input': (r, el) => { setRequestUrl(r, el.value); renderRequestRows(r); renderTabBar(); if (activeTab()?.editorTab === 'params') refreshTabBody(); },
  'body-text': (r, el) => { r.body.text = el.value; const st = $('json-status'); if (st) st.innerHTML = jsonStatus(el.value); },
  'body-file': (r, el) => { r.body.file = el.value; },
  'assert-text': (r, el) => { r.assertions = el.value.split('\n'); recheckAssertionsSoon(); },
  ...Object.fromEntries(AUTH_INPUT_KEYS.map(([id, key]) => [id, (r, el) => { r.auth[key] = el.value; }])),
  'opt-timeout': (r, el) => { r.options.timeoutSec = Math.max(0, Number(el.value) || 0); },
  'script-pre': (r, el) => { r.scripts.pre = el.value; },
  'script-post': (r, el) => { r.scripts.post = el.value; },
};

// Editing assertions re-checks them (in the sandbox) against the open response.
let assertTimer = 0;
function recheckAssertionsSoon() {
  clearTimeout(assertTimer);
  assertTimer = setTimeout(async () => {
    const res = activeTab()?.response, r = S.req;
    if (!res || res.error || !r) return;
    res.assertionResults = await runAssertions(r.assertions, res.status, res.body);
    if (activeTab()?.response === res) renderResponsePanel();
  }, 400);
}

// 'change' events on the request editor, keyed by element id (or radio name). Each one saves the DB afterwards.
const ON_CHANGE = {
  'method-select': (r, el) => { r.method = el.value; renderRequestRows(r); renderTabBar(); },
  'auth-type': (r, el) => { r.auth = { ...newAuth(el.value), ...(el.value === 'token' && { sourceId: DB.tokenSources[0]?.id || '' }) }; renderRequestPanel(); },
  'auth-in': (r, el) => { r.auth.in = el.value; },
  'auth-source': (r, el) => { r.auth.sourceId = el.value; renderRequestPanel(); },
  body_type: (r, el) => { r.body.type = el.value; renderRequestPanel(); },
  'opt-redirects': (r, el) => { r.options.followRedirects = el.checked; },
};

function onClick(e) {
  // A click outside an open menu closes it (and does nothing else).
  if (S.menu && !e.target.closest('.menu')) { closeMenu(); if (!e.target.closest('[data-action^="menu-"],[data-action="status-env"]')) return; }
  const el = e.target.closest('[data-action]');
  if (el && !el.disabled) ACTIONS[el.dataset.action]?.(el.dataset, el, e);
}

function onInput(e) {
  const el = e.target;
  if (el.dataset.accField) return onAccountInput(el);
  if (onChatInput(el)) return;
  if (el.id === 'env-name') { renameSelectedEnv(el.value); renderTopbar(); return; }
  if (onPanelInput(el)) return;
  if (el.id === 'history-search') { S.history.filter = el.value; renderHistoryList(); return; }
  if (S.page === 'history' && el.id?.startsWith('replay-') && onReplayInput(el)) return;
  if (el.id === 'git-branch-filter') return filterBranches(el.value);
  if (onTabHistoryInput(el) || onFinderInput(el) || onFileSearchInput(el) || onVaultInput(el)) return;
  if (el.id === 'api-search-input') return onSearchInput(el.value);
  if (el.classList?.contains('view-filter') || el.classList?.contains('view-search')) return onViewerInput(el);
  if (onSnapshotInput(el)) return;
  if (S.page === 'envs' && el.id?.startsWith('net-') && el.type !== 'checkbox' && onNetworkInput(el)) return;
  if (S.page === 'tasks' && onLogWatchInput(el)) return;
  if (S.page === 'tasks' && onReachField(el)) return;
  if (S.page === 'tasks' && onPipelineInput(el)) return;
  if (S.page === 'tasks' && el.type !== 'checkbox' && onTaskInput(el)) return;
  if (S.page === 'runner' && onRunnerInput(el)) return;
  if (S.page === 'specs' && onSpecToolInput(el)) return;
  if (S.page === 'proxy' && onProxyInput(el)) return;
  if (S.page === 'actuator' && onActuatorInput(el)) return;
  if (S.page === 'load' && onLoadInput(el)) return;
  if (S.page === 'fuzz' && onFuzzInput(el)) return;
  if (S.page === 'audio' && onAudioInput(el)) return;
  if (S.page === 'meetnotes' && onMeetNotesInput(el)) return;
  if (S.page === 'database' && (onAskDbInput(el) || onCodeQueryInput(el) || onDatabaseInput(el))) return;
  if (S.page === 'compose' && onComposeInput(el)) return;
  if (S.page === 'timeline' && onTimelineInput(el)) return;
  if (S.page === 'fakes' && onFakesInput(el)) return;
  if (S.page === 'aws' && onAwsInput(el)) return;
  if (S.page === 'cloudwatch' && onCloudwatchInput(el)) return;
  if ((S.page === 's3' && onS3Input(el)) || (S.page === 'sqs' && onSqsInput(el)) || (S.page === 'ddb' && onDdbInput(el)) || (S.page === 'jobschedules' && onSchedulesInput(el))) return;
  if (S.page === 'cause' && onJobCauseInput(el)) return;
  if (S.page === 'hang' && onHangInput(el)) return;
  if (S.page === 'settingscheck' && onSettingsCheckInput(el)) return;
  if (S.page === 'releasecheck' && onReleaseCheckInput(el)) return;
  if (S.page === 'localaws' && onLocalAwsInput(el)) return;
  if (el.id?.startsWith('gp-') && onGitPageInput(el)) return;
  if (onProjectsInput(el) || onMorningInput(el) || onVersionsInput(el) || onMdHistoryInput(el) || onKnowledgeInput(el) || onRallyInput(el) || onStoryPathInput(el) || onTestPlanInput(el) || onGitlabInput(el) || onBranchesInput(el) || onSwaggerInput(el) || onSetupInput(el) || onCommandsInput(el)) return;
  if (onSettingsInput(el) || onNoteInput(el) || onTodoInput(el) || (S.page === 'tokens' && onTokenSourceInput(el))) return;
  if (onProtocolInput(el)) return;
  if (onRowInput(el)) { refreshSideSpecSoon(); return; }
  const r = S.req;
  if (r && ON_INPUT[el.id]) { ON_INPUT[el.id](r, el); saveDB(); refreshSideSpecSoon(); }
}

function onChange(e) {
  const el = e.target;
  if (onChatChange(el) || onSuggestChange(el)) return;
  if (el.id?.startsWith('slot-sel')) return pickSlot(+el.dataset.slot, el.value);
  if (S.page === 'compare' && onCompareChange(el)) return;
  if (onPanelChange(el)) return;
  if (el.id === 'env-select') return selectActiveEnv(el.value);
  if (S.page === 'history' && el.id?.startsWith('replay-') && onReplayChange(el)) return;
  if (el.id === 'spec-op-select') return linkOperation(el.value);
  if (el.id === 'term-shell') return selectShell(el.value);
  if (S.page === 'envs' && el.id?.startsWith('net-') && el.type === 'checkbox' && onNetworkInput(el)) return;
  if (S.page === 'tasks' && onLogWatchInput(el)) return;
  if (S.page === 'tasks' && onReachField(el, true)) return;
  if (S.page === 'tasks' && onPipelineChange(el)) return;
  if (S.page === 'tasks' && (onBuildFixChange(el) || onTaskChange(el))) return;
  if (S.page === 'runner' && onRunnerChange(el)) return;
  if (S.page === 'fuzz' && onFuzzChange(el)) return;
  if (S.page === 'audio' && onAudioChange(el)) return;
  if (S.page === 'meetnotes' && onMeetNotesChange(el)) return;
  if (S.page === 'database' && (onCodeQueryChange(el) || onDatabaseChange(el))) return;
  if (S.page === 'timeline' && onTimelineChange(el)) return;
  if (S.page === 'fakes' && onFakesChange(el)) return;
  if (onRetentionChange(el)) return;
  if (S.page === 'aws' && onAwsChange(el)) return;
  if (S.page === 'cloudwatch' && onCloudwatchChange(el)) return;
  if ((S.page === 's3' && onS3Change(el)) || (S.page === 'sqs' && onSqsChange(el)) || (S.page === 'ddb' && onDdbChange(el)) || (S.page === 'jobschedules' && onSchedulesChange(el))) return;
  if (S.page === 'cause' && onJobCauseChange(el)) return;
  if (S.page === 'hang' && onHangChange(el)) return;
  if (S.page === 'settingscheck' && onSettingsCheckChange(el)) return;
  if (S.page === 'releasecheck' && onReleaseCheckChange(el)) return;
  if (S.page === 'setupjson' && onSetupJsonChange(el)) return;
  if (S.page === 'localaws' && onLocalAwsChange(el)) return;
  if (el.id?.startsWith('gp-') && onGitPageChange(el)) return;
  if (onProjectsChange(el) || onMorningChange(el) || onKnowledgeChange(el) || onVersionsChange(el) || onRallyChange(el) || onStoryCheckChange(el) || onStoryPathChange(el) || onTestPlanChange(el) || onGitlabChange(el) || onBranchesChange(el) || onStoriesChange(el) || onReviewChange(el) || onSwaggerChange(el) || onSetupChange(el)) return;
  if (S.page === 'specs' && onSpecToolChange(el)) return;
  if (S.page === 'proxy' && onProxyChange(el)) return;
  if (S.page === 'actuator') { onActuatorChange(el); return; }
  if (onSettingsChange(el) || onNoteChange(el) || (S.page === 'tokens' && onTokenSourceChange(el))) return;
  if (onProtocolChange(el)) return;
  const handler = ON_CHANGE[el.id] || ON_CHANGE[el.name];
  if (handler && S.req) { handler(S.req, el); saveDB(); refreshSideSpecSoon(); }
}

// What's selected, if it's a piece of one line: searching in files starts with it.
function chosenText() { const t = String(getSelection()); return t.length < 200 && !t.includes('\n') ? t.trim() : ''; }

const typing = (el) => el.matches?.('input, textarea, select, [contenteditable]');

function onKeydown(e) {
  if (e.key === 'Escape' && S.menu) { closeMenu(); return; }
  if (onZenKey(e)) return;
  if (onChatKey(e) || onAskDbKey(e) || onComposeKey(e)) { e.preventDefault(); return; }
  if (e.target.id === 'api-search-input' && onSearchKey(e)) { e.preventDefault(); return; }
  if (e.target.id === 'tab-history-input' && onTabHistoryKey(e)) { e.preventDefault(); return; }
  if (e.target.id === 'file-find-input' && onFinderKey(e)) { e.preventDefault(); return; }
  if (!S.modal && !S.menu && onFileTreeKey(e)) { e.preventDefault(); return; }
  if (inTerminal(e.target)) { if (!appKey(e)) return; if (onTerminalKey(e)) { e.preventDefault(); return; } }
  if (!e.defaultPrevented && onCommandKey(e)) { e.preventDefault(); return; } // the menus' keys
  if (e.key === 'Enter' && e.target.classList?.contains('view-search')) { e.preventDefault(); return ACTIONS['view-step']({ dir: e.shiftKey ? -1 : 1 }); }
  if (!S.modal && !S.menu && onDiffKey(e)) { e.preventDefault(); return; }
  if ((S.page === 'git' || e.target.id === 'gp-message') && !S.modal && !S.menu && onGitPageKey(e)) { e.preventDefault(); return; }
  if (!S.modal && !S.menu && (onMorningKey(e) || onRallyKey(e) || onGitlabKey(e))) { e.preventDefault(); return; }
  if (!S.modal && !S.menu && onStoriesKey(e)) { e.preventDefault(); return; }
  if (!S.modal && !S.menu && S.page === 'releasecheck' && onReleaseCheckKey(e)) return;
  if (S.page === 'branches' && !S.modal && !S.menu && onBranchesKey(e)) { e.preventDefault(); return; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'g') { e.preventDefault(); return ACTIONS['git-page-toggle'](); }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f' && !S.modal) { e.preventDefault(); return openFileSearch({ text: chosenText() }); }
  if (e.ctrlKey && e.key === '`') { e.preventDefault(); return togglePanel('terminal'); }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); return ACTIONS['bar-toggle'](); }
    if (k === 'j') { e.preventDefault(); return togglePanel(); }
    if (k === 'e' && S.page === 'file' && !S.modal && (e.metaKey || !navigator.platform.startsWith('Mac'))) { e.preventDefault(); return ACTIONS['md-toggle-reading'](); }
    if (k === 's' && S.page === 'file' && !S.modal) { e.preventDefault(); return saveFile(); }
    if (k === 'p' && !S.modal) { e.preventDefault(); return openFinder(); }
    if (k >= '1' && k <= String(MAX_GROUPS)) { e.preventDefault(); return sides()[+k - 1] && ACTIONS['side-focus']({ i: +k - 1 }); }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); return ACTIONS['side-toggle'](); }
  if (e.key === '?' && !typing(e.target) && !S.modal) { e.preventDefault(); return showShortcuts(); }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); return openSearch(); }
  // ⌘⇧P / Ctrl+Shift+P: the palette with only actions, settings and pages.
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); return openSearch('>'); }
  // ⌘Z / Ctrl+Z undoes the last edit, ⌘⇧Z / Ctrl+Shift+Z / Ctrl+Y redoes it; inside a text field they're the field's own.
  if ((e.metaKey || e.ctrlKey) && !typing(e.target) && !S.modal && !S.search.open) {
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); return ACTIONS[e.shiftKey ? 'redo-edit' : 'undo-edit'](); }
    if (k === 'y' && e.ctrlKey) { e.preventDefault(); return ACTIONS['redo-edit'](); }
  }
  if (e.key === 'Enter' && e.target.id === 'new-project-input') ACTIONS['new-project']();
  if (e.key === 'Enter' && e.target.id === 'new-feature-input') ACTIONS['new-feature']();
  if (e.key === 'Enter' && e.target.id === 'todo-new') submitTodo();
  if (e.key === 'Enter' && e.target.type === 'text' && e.target.id?.startsWith('cw-')) { e.preventDefault(); onCloudwatchChange(e.target, { enter: true }); return; }
  if (e.key === 'Enter' && e.target.type === 'text' && e.target.id?.startsWith('ddb-')) { e.preventDefault(); onDdbChange(e.target, { enter: true }); return; }
  if (e.key === 'Enter' && ['s3-find', 's3-begins', 'sqs-find'].includes(e.target.id)) { e.preventDefault(); (e.target.id === 'sqs-find' ? onSqsChange : onS3Change)(e.target, { enter: true }); return; }
  if (e.key === 'Enter' && e.target.id === 'tl-recordId') { e.preventDefault(); return ACTIONS['timeline-show'](); }
  if (e.key === 'Enter' && e.target.id === 'ls-q') { e.preventDefault(); return ACTIONS['log-search'](); }
  if (e.key === 'Enter' && e.target.id === 'act-base') { e.preventDefault(); return ACTIONS['act-load'](); }
  if (e.key === 'Enter' && e.target.id === 'act-new-logger') { e.preventDefault(); return ACTIONS['act-set-new'](); }
  // Ctrl+Tab / Ctrl+Shift+Tab, and ⌘⇧] / ⌘⇧[ on macOS, cycle tabs.
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
  if (e.metaKey && e.shiftKey && (e.key === ']' || e.key === '}')) { e.preventDefault(); cycleTab(1); }
  if (e.metaKey && e.shiftKey && (e.key === '[' || e.key === '{')) { e.preventDefault(); cycleTab(-1); }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && S.req && S.page === 'request' && !S.modal) sendCurrent();
  if (e.key === 'Escape' && S.modal) closeModal();
}

// ⌘W / Ctrl+W (forwarded by main/windows.js instead of closing the window): close the active tab,
// or the window when no tabs are open.
function onCloseShortcut() {
  if (S.modal) return closeModal();
  const { active } = S.groups[S.focus];
  if (active) closeTabs([active]); else if (!S.groups.some((g) => g.win)) window.close(); // that would close the windows of tabs too
}

function wireSidebarResize() {
  const handle = $('sidebar-resize'), sidebar = $('sidebar'); let drag = false;
  handle.addEventListener('mousedown', () => { drag = true; handle.classList.add('dragging'); document.body.style.userSelect = 'none'; });
  window.addEventListener('mousemove', (e) => { if (drag) sidebar.style.width = Math.min(600, Math.max(160, e.clientX - sidebar.getBoundingClientRect().left)) + 'px'; });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    drag = false; handle.classList.remove('dragging'); document.body.style.userSelect = '';
    DB.settings.sidebarWidth = sidebar.offsetWidth; saveDB();
  });
}

// Shift Shift, here or in the side panel's Tools
function searchEverywhere() {
  if (S.modal || S.search.open) return;
  if (S.menu) closeMenu();
  openSearch();
}

export function wireEvents() {
  wireDoubleShift(searchEverywhere);
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('keydown', onKeydown);
  wireEditors();
  wireBar();
  wireCommands();
  wirePipelines();
  wireRallyCustomize();
  wireDashboard();
  wireSidebar(ACTIONS);
  wireA11y();
  wireSidebarResize();
  wireEditorTabs();
  wireLayoutDrag();
  wireGitPage();
  wireAutoScroll();
  window.electronAPI.onShortcut((name) => {
    if (name === 'close-tab') onCloseShortcut();
    if (name === 'dock-tools') ACTIONS['open-tools']();
    if (name === 'mcp-launch') mcpIfAsked();
  });
  // Requests from the dev toolbar (renderer/toolbar/toolbar.js).
  on('use-login-session', useLoginSession);
  on('import-capture', importCapture);
  on('open-capture', openCapture);
  on('capture-flow', saveCaptureFlow);
  on('open-accounts', openAccounts);
  on('run-query', openCodeQuery); // a @Query in VS Code's own editor (the extension's host/querylens.js)
  on('search-everywhere', searchEverywhere); // from the Tools page (renderer/tools/main.js)
}
