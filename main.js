'use strict';
// Electron entry point: app lifecycle plus IPC registration. Each main/*.js module owns one
// feature area and registers its own ipcMain handlers (channel names mirror preload.js).
const { app, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

// One copy per data folder: two would each keep their own copy of the data in memory. Starting it again brings the
// open one to the front. (Another --user-data-dir is other data, and does open.)
const mcp = process.argv.includes('--mcp') || process.env.API_WORKBENCH_MCP === '1';
if (!app.requestSingleInstanceLock({ mcp })) {
  console.log('API Workbench is already open: showing its window.');
  app.quit();
  return;
}

// The app used to be called api-client-thick: move its data into the new user-data folder once,
// before any module reads from it. Entries already in the new folder are left alone.
(function moveLegacyData() {
  const from = path.join(app.getPath('appData'), 'api-client-thick'), to = app.getPath('userData');
  if (!fs.existsSync(from) || fs.existsSync(path.join(to, 'db.json'))) return;
  try {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) if (!fs.existsSync(path.join(to, name))) fs.renameSync(path.join(from, name), path.join(to, name));
    fs.rmdirSync(from); // only if now empty
  } catch { /* keep whatever couldn't be moved where it was */ }
})();

const { windows, openMainWindow, showMainWindow, ICON } = require('./main/windows');
const { trustedIpc, harden } = require('./main/security');

// IPC handlers answer the app's own pages only (main/security.js).
const ipc = trustedIpc(ipcMain);

for (const mod of [
  require('./main/windows'),
  require('./main/menu'),
  require('./main/storage'),
  require('./main/http'),
  require('./main/folders'),
  require('./main/har'),
  require('./main/login'),
  require('./main/oauth'),
  require('./main/accounts'),
  require('./main/claude'),
  require('./main/files'),
  require('./main/importfiles'),
  require('./main/fileindex'),
  require('./main/projectfiles'),
  require('./main/obsidian'),
  require('./main/meetingnotes'),
  require('./main/localhistory'),
  require('./main/stories'),
  require('./main/cleanup'),
  require('./main/projectcommands'),
  require('./main/history'),
  require('./main/mdhistory'),
  require('./main/specs'),
  require('./main/git'),
  require('./main/gitrepo'),
  require('./main/terminal'),
  require('./main/logs'),
  require('./main/db'),
  require('./main/preflight'),
  require('./main/dbsnapshots'),
  require('./main/liquibase'),
  require('./main/schemadiff'),
  require('./main/permissions'),
  require('./main/runs'),
  require('./main/timeline'),
  require('./main/netguard'),
  require('./main/tasks'),
  require('./main/pipelines'),
  require('./main/retention'),
  require('./main/schedules'),
  require('./main/load'),
  require('./main/mock'),
  require('./main/proxy'),
  require('./main/protocols'),
  require('./main/repofiles'),
  require('./main/serverlogs'),
  require('./main/perf'),
  require('./main/threaddump'),
  require('./main/springquery'),
  require('./main/settingscheck'),
  require('./main/releasecheck'),
  require('./main/localaws'),
  require('./main/vscode'),
  require('./main/gitlab'),
  require('./main/rally'),
  require('./main/aws'),
  require('./main/alerts'),
  require('./main/chat'),
  require('./main/sessions'),
  require('./main/knowledge'),
  require('./main/claudesetup'),
  require('./main/otel'),
  require('./main/backup'),
  require('./main/timings'),
  require('./main/mcp'),
  require('./main/audio'),
  require('./main/meetings'),
  require('./main/dictate'),
  require('./main/update'),
]) mod.register(ipc);

// Windows groups taskbar buttons and pins by this id; without it they show as Electron. The installer's shortcuts have
// the appId of electron-builder.yml.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'io.github.sgadd1805.api-workbench' : 'API Workbench');

app.whenReady().then(() => {
  harden(app, session);
  app.dock?.setIcon(ICON); // macOS: run from source, the dock would show Electron's icon
  require('./main/menu').start();
  openMainWindow();
  app.on('activate', () => {
    if (!windows.main) openMainWindow();
  });
});

app.on('second-instance', (_e, _argv, _cwd, asked) => app.whenReady().then(() => {
  showMainWindow();
  if (asked?.mcp) require('./main/mcp').askWhileRunning();
}));
app.on('will-quit', () => { require('./main/terminal').stopAll(); require('./main/vscode').stopAll(); });
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
