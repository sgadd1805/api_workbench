// Main window entry point (index.html).
import { initTabWindows, canPopOut, startRaising } from './tabwindows.js'; // first: it watches what the others listen to
import { initLocalHistory } from './actions/localhistory.js';
import { resetEdits, track } from './edits.js';
import { adoptCookies } from './cookies.js';
import { initMcp } from './mcp.js';
import { $ } from '../shared/html.js';
import { DB, loadDB, flushDB, hasPendingSave, syncDB, restoreTabs, restorePlace, rememberPlace, currentProject, currentPlace, onAfterSave } from './store.js';
import { ensureProjectSpecs } from './openapi/registry.js';
import { loadSecretsStatus } from './actions/index.js';
import { applyAppearance, tabsHome, focusSide, initMeetings, initTranscripts, initVoice, initCommands, followCommands, followSetupJson, applyAiSetting, initChat, proxyStatusItem, fakesStatusItem, localAwsStatusItem, initLocalAws, rallyStatusItem, initStreams, initSetup, followSetup, initRepoSync, checkConfig, checkOpenFolders, initNotesWindow, openSide, initLogWindows, initLogWatch, initRuns, initPipelines, initSchedules, scheduleStatusItem, initWatches, watchStatusItem, initDashboard, followDashboard, morningFirst, initMorning, initProjects, initOtel, loadShownPages, openPanel, refreshGit, initStories, followStories, initFiles, initMdHistory, initKnowledge, followFolder } from './actions/index.js';
import { initStoryPath } from './actions/storypath.js';
import { initCoverage } from './actions/coverage.js';
import { onNotificationsChanged, notify } from '../shared/notify.js';
import { showFailures } from '../shared/failures.js';
import { followGitlab } from './actions/gitlab.js';
import { initMenu, followMenu } from './actions/menubar.js';
import { followRally } from './actions/rally.js';
import { followAws } from './actions/aws.js';
import { followLocalAws } from './actions/localaws.js';
import { followCloudwatch } from './actions/cloudwatch.js';
import { followS3 } from './actions/s3.js';
import { followSqs } from './actions/sqs.js';
import { followDdb } from './actions/dynamo.js';
import { followSchedules } from './actions/jobschedules.js';
import { initPerf, followPerf } from './actions/perf.js';
import { initVscode, followVscode } from './actions/vscode.js';
import { perfStatusItem } from './views/perf.js';
import { renderStatusBar, renderPage, renderPanel, registerStatusItem } from './views/index.js';
import { initTasks, onTasksChanged, taskInfo } from './tasks.js';
import { refreshLogView, stateChip } from './views/tasks.js';
import { audioStatusItem } from './views/audio.js';
import { meetingStatusItem } from './views/meetings.js';
import { loadHistory, historyEntries } from './history.js';
import { loadTimings } from './timings.js';
import { indexStatusItem } from './views/files.js';
import { renderAll, onRenderAll, PAGE_NAMES } from './views/index.js';
import { restoreGroups, showing, mainSide } from './groups.js';
import { panelShows, renderPanelHead, refreshPanelLog } from './views/panel.js';
import { wireEvents } from './events.js';
import { initUpdates, updateStatusItem } from './update.js';
import { initOutside } from './outside.js';

// Don't lose the last 250 ms of edits when the window closes.
window.addEventListener('beforeunload', () => { if (hasPendingSave()) flushDB(); });

showFailures();
wireEvents();
const [{ secretsUnreadable }] = await Promise.all([loadDB(), loadHistory()]);
if (DB.projects.filter(adoptCookies).length) flushDB(); // cookies from before each had a site (cookies.js)
resetEdits(); onAfterSave(() => track()); // undo / redo of edits (edits.js)
initMcp(); // the MCP server's tools (mcp.js), and the server itself if it's switched on
await loadTimings(historyEntries());
restoreTabs();
restorePlace();
await initTabWindows(tabsHome);
restoreGroups(PAGE_NAMES, { windows: canPopOut() });
morningFirst();
applyAppearance();
applyAiSetting(); initChat();
loadSecretsStatus();
onNotificationsChanged(() => { renderStatusBar(); if (panelShows('messages')) renderPanel(); else renderPanelHead(); });
// Tasks: status bar summary, and the Tasks page follows state changes / new log lines.
initTasks();
registerStatusItem(proxyStatusItem);
registerStatusItem(fakesStatusItem);
registerStatusItem(localAwsStatusItem);
registerStatusItem(rallyStatusItem);
registerStatusItem(audioStatusItem);
registerStatusItem(meetingStatusItem);
registerStatusItem(perfStatusItem);
registerStatusItem(updateStatusItem);
initStreams();
initRepoSync();
initNotesWindow(openSide);
initLogWindows();
initLogWatch();
initRuns();
initPipelines();
initDashboard();
initMorning();
initProjects();
initSetup();
initOtel();
initLocalAws();
registerStatusItem(indexStatusItem);
registerStatusItem(scheduleStatusItem);
registerStatusItem(watchStatusItem);
checkConfig().then((offered) => offered || checkOpenFolders());
registerStatusItem(() => {
  const p = currentPlace(); if (!p.tasks.length) return '';
  const states = p.tasks.map((t) => taskInfo(t.id).state);
  const shown = states.find((s) => s === 'failed') || states.find((s) => s === 'starting') || (states.includes('ready') ? 'ready' : 'stopped');
  const running = states.filter((s) => s === 'ready' || s === 'starting').length;
  return `<button class="status-item" data-action="open-tasks" title="Tasks & logs">${stateChip(shown)} ${running}/${p.tasks.length} task${p.tasks.length === 1 ? '' : 's'}</button>`;
});
onTasksChanged(({ log, task }) => {
  if (task !== undefined || !log) renderStatusBar();
  if (panelShows('logs')) { if (log) refreshPanelLog(); else renderPanel(); }
  if (!showing('tasks')) { if (!log) renderPage('tasks'); return; } // the sidebar's list
  const typing = document.activeElement?.closest?.('.page-panel, #other-view') && document.activeElement.matches('input, textarea, select');
  if (log) refreshLogView(); else if (!typing) { renderPage(); refreshLogView(); }
});
if (secretsUnreadable) notify(`${secretsUnreadable} saved secret(s) couldn't be decrypted here (the data was encrypted on another computer or for another user account) and were cleared: re-enter them, or restore a backup that includes secrets`, 'error', 15000);
if (DB.settings.sidebarWidth) $('sidebar').style.width = DB.settings.sidebarWidth + 'px';
renderAll();
onRenderAll(() => { rememberPlace(); followFolder(); followCommands(); followSetup(); followPerf(); followVscode(); followGitlab(); followRally(); followStories(); followAws(); followLocalAws(); followCloudwatch(); followS3(); followSqs(); followDdb(); followSchedules(); followMenu(); followDashboard(); followSetupJson(); }); followFolder();
initMenu();
initLocalHistory();
initStories(); initStoryPath(); initCoverage();
initFiles();
initMdHistory();
initKnowledge();
initCommands();
initMeetings();
initTranscripts();
initVoice();
initPerf();
initVscode();
initUpdates(() => { renderStatusBar(); renderPage('settings'); });
if (DB.settings.layout.panelOpen) openPanel();
await loadShownPages();
focusSide(mainSide()); startRaising();
if (!showing('git')) refreshGit(); // the count on its icon
initSchedules();
initWatches();
initOutside(); syncDB(); // what was saved while this was starting
if (await ensureProjectSpecs(currentProject())) renderAll();
