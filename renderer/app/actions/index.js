// What each data-action="…" button does. Handlers get (dataset, element, click event).
// To add a button: render it with data-action="name" in views/ and add `name` to one of these groups.
import { rowActions } from './rows.js';
import { sidebarActions } from './sidebar.js';
import { requestActions } from './request.js';
import { responseActions } from './response.js';
import { compareActions } from './compare.js';
import { envActions } from './envs.js';
import { accountActions } from './accounts.js';
import { ioActions } from './io.js';
import { historyActions } from './history.js';
import { specActions } from './specs.js';
import { searchActions, bindSearchActions } from './search.js';
import { gitActions } from './git.js';
import { gitPageActions } from './gitpage.js';
import { spaceActions } from './space.js';
import { retentionActions } from './retention.js';
import { perfActions } from './perf.js';
import { vscodeActions } from './vscode.js';
import { gitlabActions } from './gitlab.js';
import { rallyActions } from './rally.js';
import { localHistoryActions } from './localhistory.js';
import { mdHistoryActions } from './mdhistory.js';
import { knowledgeActions } from './knowledge.js';
import { branchActions } from './branches.js';
import { storyActions } from './stories.js';
import { reviewActions } from './review.js';
import { coverageActions } from './coverage.js';
import { askDbActions } from './askdb.js';
import { composeActions } from './compose.js';
import { suggestActions } from './suggest.js';
import { storyCheckActions } from './storycheck.js';
import { storyPathActions } from './storypath.js';
import { buildFixActions } from './buildfix.js';
import { fileActions } from './files.js';
import { markdownActions } from './markdown.js';
import { vaultActions } from './vault.js';
import { noteQueryActions } from './notequeries.js';
import { dataviewActions } from './dataview.js';
import { fileSearchActions } from './filesearch.js';
import { tabHistoryActions } from './tabhistory.js';
import { terminalActions } from '../terminal.js';
import { currentActions } from './current.js';
import { layoutActions, bindActions } from './layout.js';
import { noteActions } from './notes.js';
import { todoActions } from './todos.js';
import { tokenActions } from './tokens.js';
import { networkActions } from './envs.js';
import { taskActions } from './tasks.js';
import { pipelineActions } from './pipelines.js';
import { dashboardActions } from './dashboard.js';
import { morningActions } from './morning.js';
import { projectsActions } from './projects.js';
import { scheduleActions } from './schedules.js';
import { watchActions } from './watches.js';
import { mavenActions } from './maven.js';
import { runnerActions } from './runner.js';
import { loadActions } from './load.js';
import { fuzzActions } from './fuzz.js';
import { audioActions } from './audio.js';
import { databaseActions } from './database.js';
import { codeQueryActions } from './codequery.js';
import { timelineActions } from './timeline.js';
import { fakesActions } from './fakes.js';
import { awsActions } from './aws.js';
import { cloudwatchActions } from './cloudwatch.js';
import { s3Actions } from './s3.js';
import { sqsActions } from './sqs.js';
import { dynamoActions } from './dynamo.js';
import { jobCauseActions } from './jobcause.js';
import { jobBuildActions } from './jobbuild.js';
import { hangActions } from './hang.js';
import { reachActions } from './reach.js';
import { settingsCheckActions } from './settingscheck.js';
import { localAwsActions } from './localaws.js';
import { chatActions } from './chat.js';
import { editorActions } from '../editor.js';
import { specToolActions } from './spectools.js';
import { proxyActions } from './proxy.js';
import { protocolActions } from './protocols.js';
import { repoActions } from './repo.js';
import { configActions } from './config.js';
import { backupActions } from './backup.js';
import { mcpActions } from './mcp.js';
import { updateActions } from '../update.js';
import { logWindowActions } from './logwindows.js';
import { actuatorActions } from './actuator.js';
import { logWatchActions } from './logwatch.js';
import { otelActions } from './otel.js';
import { pickMenuItem } from '../views/menu.js';
import { closeModal, submitModal, runModalDanger } from '../modal.js';
import { showTab, closeTabs, newRequestTab, bindPages } from './core.js';
import { focusGroup } from '../groups.js';
import { openAccounts } from './accounts.js';
import { menuActions, bindMenu } from './menubar.js';
import { panelActions } from './panel.js';
import { barActions, bindBar } from './bar.js';
import { transcriptActions } from './transcripts.js';
import { voiceActions } from './voice.js';
import { meetingActions } from './meetings.js';
import { commandActions } from './commands.js';
import { cookieActions } from './cookies.js';
import { swaggerActions } from './swagger.js';
import { setupActions } from './claudesetup.js';
import { setupJsonActions } from './setupjson.js';

export const ACTIONS = {
  ...jobBuildActions,
  ...menuActions, ...barActions, ...swaggerActions, ...setupActions, ...setupJsonActions, ...commandActions, ...meetingActions, ...transcriptActions, ...voiceActions, ...rowActions, ...sidebarActions, ...requestActions, ...responseActions, ...compareActions,
  ...envActions, ...accountActions, ...ioActions, ...historyActions, ...specActions, ...searchActions, ...gitActions, ...gitPageActions, ...branchActions, ...storyActions, ...reviewActions, ...coverageActions, ...buildFixActions, ...askDbActions, ...composeActions, ...suggestActions, ...storyCheckActions, ...storyPathActions, ...fileActions, ...markdownActions, ...vaultActions, ...noteQueryActions, ...dataviewActions, ...fileSearchActions, ...tabHistoryActions, ...terminalActions, ...currentActions, ...layoutActions, ...noteActions, ...todoActions, ...tokenActions, ...networkActions, ...taskActions, ...mavenActions, ...runnerActions, ...loadActions, ...fuzzActions, ...audioActions, ...databaseActions, ...editorActions, ...specToolActions, ...proxyActions, ...protocolActions, ...repoActions, ...configActions, ...backupActions, ...mcpActions, ...updateActions, ...logWindowActions, ...actuatorActions, ...logWatchActions, ...otelActions, ...panelActions,
  ...localHistoryActions, ...mdHistoryActions, ...knowledgeActions, ...spaceActions, ...retentionActions, ...perfActions, ...gitlabActions, ...rallyActions,
  ...vscodeActions, ...pipelineActions, ...reachActions, ...dashboardActions, ...morningActions, ...projectsActions, ...scheduleActions, ...watchActions, ...timelineActions, ...fakesActions, ...awsActions, ...cloudwatchActions, ...s3Actions, ...sqsActions, ...dynamoActions, ...jobCauseActions, ...hangActions, ...settingsCheckActions, ...localAwsActions, ...codeQueryActions, ...chatActions, ...cookieActions,
  // ---- the tab strips (views/editors.js)
  'switch-tab'(d) { return showTab(d.key); },
  'close-tab'(d) { closeTabs([d.key]); },
  'new-tab'(d) { if (d.group != null) focusGroup(+d.group); newRequestTab(); },
  'open-test-accounts'() { openAccounts(); },
  'menu-pick'(d) { pickMenuItem(+d.idx); },
  'modal-cancel'() { closeModal(); },
  'modal-ok'() { submitModal(); },
  'modal-danger'() { runModalDanger(); },
};

bindActions(ACTIONS);
bindBar(ACTIONS);
bindPages(ACTIONS);
bindMenu(ACTIONS);
bindSearchActions(ACTIONS);

export { openReq, sendCurrent, closeTabs, cycleTab, loadShownPages } from './core.js';
export { onPanelInput, onPanelChange, wireEditorTabs, togglePanel, openPanel, focusSide, tabsHome } from './panel.js';
export { onNoteInput, onNoteChange, initNotesWindow } from './notes.js';
export { initMenu, followMenu, onCommandKey, onZenKey } from './menubar.js';
export { wireBar } from './bar.js';
export { onCommandsInput, wireCommands, initCommands, followCommands } from './commands.js';
export { initTranscripts } from './transcripts.js';
export { initVoice } from './voice.js';
export { initMeetings } from './meetings.js';
export { onSwaggerInput, onSwaggerChange } from './swagger.js';
export { onSetupInput, onSetupChange, initSetup, followSetup } from './claudesetup.js';
export { onSetupJsonChange, followSetupJson } from './setupjson.js';
export { onTodoInput, submitTodo } from './todos.js';
export { onTokenSourceInput, onTokenSourceChange } from './tokens.js';
export { initFiles, followFolder, saveFile, onFileTreeKey } from './files.js';
export { onVaultInput } from './vault.js';
export { onTabHistoryInput, onTabHistoryKey } from './tabhistory.js';
export { openFinder, openFileSearch, onFinderInput, onFinderKey, onFileSearchInput } from './filesearch.js';
export { initRuns } from './runs.js';
export { onTaskInput, onTaskChange, waitForTasks } from './tasks.js';
export { initSchedules, scheduleStatusItem } from './schedules.js';
export { initWatches, watchStatusItem } from './watches.js';
export { initProjects, onProjectsInput, onProjectsChange } from './projects.js';
export { morningFirst, initMorning, onMorningInput, onMorningChange, onMorningKey } from './morning.js';
export { initDashboard, followDashboard, wireDashboard } from './dashboard.js';
export { onPipelineInput, onPipelineChange, initPipelines, wirePipelines } from './pipelines.js';
export { onRunnerInput, onRunnerChange } from './runner.js';
export { onLoadInput } from './load.js';
export { onFuzzInput, onFuzzChange } from './fuzz.js';
export { onAudioInput, onAudioChange } from './audio.js';
export { onTimelineInput, onTimelineChange } from './timeline.js';
export { onAwsInput, onAwsChange } from './aws.js';
export { onCloudwatchInput, onCloudwatchChange } from './cloudwatch.js';
export { onS3Input, onS3Change } from './s3.js';
export { onSqsInput, onSqsChange } from './sqs.js';
export { onDdbInput, onDdbChange } from './dynamo.js';
export { onJobCauseInput, onJobCauseChange } from './jobcause.js';
export { onHangInput, onHangChange } from './hang.js';
export { onReachField } from './reach.js';
export { onSettingsCheckInput, onSettingsCheckChange } from './settingscheck.js';
export { onLocalAwsInput, onLocalAwsChange, localAwsStatusItem, initLocalAws } from './localaws.js';
export { onFakesInput, onFakesChange, fakesStatusItem } from './fakes.js';
export { onCodeQueryInput, onCodeQueryChange, openCodeQuery } from './codequery.js';
export { onDatabaseInput, onDatabaseChange } from './database.js';
export { onRallyInput, onRallyChange, onRallyKey, rallyStatusItem } from './rally.js';
export { wireRallyCustomize } from './rallycustomize.js';
export { onGitlabInput, onGitlabChange, onGitlabKey } from './gitlab.js';
export { onBranchesInput, onBranchesChange, onBranchesKey } from './branches.js';
export { onStoriesChange, onStoriesKey, initStories, followStories } from './stories.js';
export { onReviewChange } from './review.js';
export { onAskDbInput, onAskDbKey } from './askdb.js';
export { onComposeInput, onComposeKey } from './compose.js';
export { onSuggestChange } from './suggest.js';
export { onStoryCheckChange } from './storycheck.js';
export { onStoryPathInput, onStoryPathChange } from './storypath.js';
export { onBuildFixChange } from './buildfix.js';
export { initMdHistory, onMdHistoryInput } from './mdhistory.js';
export { initKnowledge, onKnowledgeInput, onKnowledgeChange } from './knowledge.js';
export { onVersionsInput, onVersionsChange } from './localhistory.js';
export { onGitPageInput, onGitPageChange, onGitPageKey, onDiffKey, wireGitPage, refreshGit } from './gitpage.js';
export { setEncryption, loadSecretsStatus } from './layout.js';
export { applyAiSetting, initChat, onChatInput, onChatChange, onChatKey } from './chat.js';
export { applyAppearance, wireLayoutDrag, onSettingsInput, onSettingsChange, openSide, sendToTool, showShortcuts } from './layout.js';
export { onRowInput } from './rows.js';
export { pickSlot, onCompareChange } from './compare.js';
export { onViewerInput, onSnapshotInput } from './response.js';
export { onSpecToolInput, onSpecToolChange } from './spectools.js';
export { onProxyInput, onProxyChange, proxyStatusItem } from './proxy.js';
export { onProtocolInput, onProtocolChange, initStreams } from './protocols.js';
export { initRepoSync } from './repo.js';
export { checkConfig, checkOpenFolders } from './config.js';
export { initLogWindows } from './logwindows.js';
export { onActuatorInput, onActuatorChange } from './actuator.js';
export { initLogWatch, onLogWatchInput } from './logwatch.js';
export { initOtel } from './otel.js';
export { selectActiveEnv, renameSelectedEnv, onNetworkInput } from './envs.js';
export { openAccounts, onAccountInput } from './accounts.js';
export { importCapture, openCapture, saveCaptureFlow, useLoginSession } from './io.js';
export { linkOperation } from './specs.js';
export { openSearch, onSearchInput, onSearchKey } from './search.js';
