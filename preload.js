'use strict';
// The only bridge between the app pages and the main process. Channel names must match the
// ipcMain.handle registrations in main/*.js. (Sandboxed preloads can't require local files,
// so the names can't be shared from a module.)
const { contextBridge, ipcRenderer, webFrame } = require('electron');
const inv = (ch, arg) => ipcRenderer.invoke(ch, arg);

contextBridge.exposeInMainWorld('electronAPI', {
  // main/http.js
  doFetch: (opts) => inv('do-fetch', opts),
  cancelFetch: (id) => inv('cancel-fetch', id),
  // main/storage.js
  storageGet: () => inv('storage-get'),
  storageSet: (data) => inv('storage-set', data),
  storageSync: (data) => inv('storage-sync', data),
  onStorageChanged: (cb) => { ipcRenderer.on('storage-changed', () => cb()); },
  // main/login.js
  openLoginWindow: (url) => inv('open-login-window', { url }),
  hideLoginWindow: () => inv('hide-login-window'),
  loginSession: (url) => inv('login-session', { url }),
  listTabs: () => inv('list-tabs'),
  // main/oauth.js
  oauthSignIn: (opts) => inv('oauth-sign-in', opts),
  oauthCancel: (id) => inv('oauth-cancel', id),
  // main/accounts.js
  accountsList: () => inv('accounts-list'),
  accountsSave: (edits) => inv('accounts-save', edits),
  accountsFill: (id) => inv('accounts-fill', id),
  accountsSecret: (id, field) => inv('accounts-secret', { id, field }),
  accountsTotp: (id) => inv('accounts-totp', id),
  accountsBackup: (includeSecrets) => inv('accounts-backup', includeSecrets),
  accountsRestore: (list) => inv('accounts-restore', list),
  // main/backup.js
  backupReadFiles: (what) => inv('backup-read-files', what),
  backupWriteFiles: (files) => inv('backup-write-files', files),
  // main/claude.js
  investigate: (opts) => inv('investigate-browser', opts || {}),
  claudeSections: (data) => inv('claude-sections', data),
  // main/chat.js
  claudeChat: (op, args) => inv('claude-chat', { ...args, op }),
  onClaudeChat: (cb) => { ipcRenderer.on('claude-chat-event', (_e, x) => cb(x)); },
  // main/sessions.js
  claudeSessions: (op, args) => inv('claude-sessions', { ...args, op }),
  // main/knowledge.js: the kept, searchable copy of those sessions; op: 'state' | 'update' | 'search' | 'open' | 'remove' | 'clear'
  knowledge: (op, args) => inv('knowledge', { ...args, op }),
  onKnowledge: (cb) => { ipcRenderer.on('knowledge', (_e, m) => cb(m)); },
  // main/claudesetup.js
  claudeSetup: (op, args) => inv('claude-setup', { ...args, op }),
  // main/har.js
  harCount: () => inv('har-count'),
  harEntries: () => inv('har-entries'),
  harEntry: (index) => inv('har-entry', index),
  harImport: () => inv('har-import'),
  downloadHar: () => inv('download-har'),
  clearHar: () => inv('clear-har'),
  // main/windows.js
  openToolsWindow: () => inv('open-tools-window'),
  openNotesWindow: () => inv('open-notes-window'),
  tabWindow: (op, args) => inv('tab-window', { ...args, op }), // windows with tabs in them; op: 'can' | 'show' | 'focus' | 'close' | 'zoom'
  onTabWindow: (cb) => { ipcRenderer.on('tab-window', (_e, msg) => cb(msg)); },
  secretsStatus: () => inv('secrets-status'),
  // main/mcp.js
  mcpStart: (opts) => inv('mcp-start', opts),
  mcpStop: () => inv('mcp-stop'),
  mcpStatus: () => inv('mcp-status'),
  mcpLaunchRequest: () => inv('mcp-launch-request'),
  mcpAllowEdits: (on) => inv('mcp-allow-edits', on),
  mcpAllowRuns: (on) => inv('mcp-allow-runs', on),
  mcpResult: (msg) => inv('mcp-result', msg),
  onMcpCall: (cb) => { ipcRenderer.on('mcp-call', (_e, call) => cb(call)); },
  notesToMain: (msg) => inv('notes-to-main', msg),
  notesToWindow: (msg) => inv('notes-to-window', msg),
  notesDock: () => inv('notes-dock'),
  onNotesMessage: (cb) => { ipcRenderer.on('notes-msg', (_e, msg) => cb(msg)); },
  // main/menu.js
  menuSet: (menus) => inv('menu-set', menus),
  onMenu: (cb) => { ipcRenderer.on('menu-run', (_e, id) => cb(id)); },
  windowDo: (what) => inv('window-do', what),
  appRoot: () => inv('app-root'),
  // main/update.js
  updateState: () => inv('update-state'),
  updateCheck: () => inv('update-check'),
  updateAutomatic: (on) => inv('update-automatic', on),
  updateRestart: () => inv('update-restart'),
  updateReleases: () => inv('update-releases'),
  onUpdateState: (cb) => { ipcRenderer.on('update-state', (_e, state) => cb(state)); },
  onShortcut: (cb) => { ipcRenderer.on('shortcut', (_e, name) => cb(name)); },
  toolsSend: (payload) => inv('tools-send', payload),
  onToolsSend: (cb) => { ipcRenderer.on('tools-send', (_e, payload) => cb(payload)); },
  dockTools: () => inv('tools-dock'),
  setZoom: (factor) => webFrame.setZoomFactor(Math.min(2, Math.max(0.5, Number(factor) || 1))),
  // main/folders.js
  compareFolders: (a, b) => inv('compare-folders', { pathA: a, pathB: b }),
  pickFolder: () => inv('pick-folder'),
  // main/history.js
  historyLoad: () => inv('history-load'),
  historyAppend: (entry) => inv('history-append', entry),
  historyDelete: (id) => inv('history-delete', id),
  historyClear: () => inv('history-clear'),
  // main/timings.js
  timingsLoad: () => inv('timings-load'),
  timingsAppend: (reqId, sample) => inv('timings-append', { reqId, sample }),
  timingsClear: (reqId) => inv('timings-clear', reqId),
  // main/specs.js
  specsFind: (folder) => inv('specs-find', folder),
  specsRead: (location) => inv('specs-read', location),
  specsPickFile: () => inv('specs-pick-file'),
  specStoreSave: (id, doc) => inv('spec-store-save', { id, doc }),
  specStoreLoad: (id) => inv('spec-store-load', id),
  specStoreDelete: (id) => inv('spec-store-delete', id),
  // main/gitrepo.js: the Git page. op: an operation there, opts: { folder, … }
  gitRepo: (op, opts) => inv('git-repo', { ...opts, op }),
  // main/git.js
  gitInfo: (folder) => inv('git-info', folder),
  gitRequestHistory: (opts) => inv('git-request-history', opts),
  gitShow: (opts) => inv('git-show', opts),
  gitBrief: (folder) => inv('git-brief', folder),
  gitStatus: (folder) => inv('git-status', folder),
  gitFileVersions: (file) => inv('git-file-versions', { file }),
  gitFileAt: (file, hash, rel) => inv('git-file-at', { file, hash, rel }),
  specsParse: (text, name) => inv('specs-parse', { text, name }),
  mockStart: (opts) => inv('mock-start', opts),
  mockUpdate: (opts) => inv('mock-update', opts),
  mockReset: (id) => inv('mock-reset', id),
  mockState: (id) => inv('mock-state', id),
  mockStop: (id) => inv('mock-stop', id),
  mockList: () => inv('mock-list'),
  proxyStart: (opts) => inv('proxy-start', opts),
  proxyStop: () => inv('proxy-stop'),
  proxyUpdate: (patch) => inv('proxy-update', patch),
  proxyResume: (id, decision) => inv('proxy-resume', { id, decision }),
  proxyCa: (opts) => inv('proxy-ca', opts),
  proxyCaOpen: () => inv('proxy-ca-open'),
  onProxyExchange: (cb) => { ipcRenderer.on('proxy-exchange', (_e, x) => cb(x)); },
  onProxyPaused: (cb) => { ipcRenderer.on('proxy-paused', (_e, x) => cb(x)); },
  wsConnect: (opts) => inv('ws-connect', opts),
  wsSend: (opts) => inv('ws-send', opts),
  wsClose: (opts) => inv('ws-close', opts),
  sseStart: (opts) => inv('sse-start', opts),
  sseStop: (id) => inv('sse-stop', { id }),
  onStreamEvent: (cb) => { ipcRenderer.on('ws-event', (_e, x) => cb('ws', x)); ipcRenderer.on('sse-event', (_e, x) => cb('sse', x)); },
  grpcDescribe: (opts) => inv('grpc-describe', opts),
  grpcCall: (opts) => inv('grpc-call', opts),
  grpcCancel: (id) => inv('grpc-cancel', { id }),
  otelStart: (opts) => inv('otel-start', opts),
  otelStop: () => inv('otel-stop'),
  otelStatus: () => inv('otel-status'),
  otelTrace: (traceId) => inv('otel-trace', traceId),
  otelRecent: () => inv('otel-recent'),
  onOtelSpans: (cb) => { ipcRenderer.on('otel-spans', (_e, ids) => cb(ids)); },
  logsSearch: (searchId, def, query) => inv('logs-search', { searchId, def, query }),
  logsSearchCancel: (searchId) => inv('logs-search-cancel', searchId),
  repoWrite: (opts) => inv('repo-write', opts),
  repoRead: (opts) => inv('repo-read', opts),
  repoWatch: (dir, on) => inv('repo-watch', { dir, on }),
  onRepoChanged: (cb) => { ipcRenderer.on('repo-changed', (_e, dir) => cb(dir)); },
  onMockHit: (cb) => { ipcRenderer.on('mock-hit', (_e, h) => cb(h)); },
  gitCheckout: (opts) => inv('git-checkout', opts),
  gitFetch: (folder) => inv('git-fetch', folder),
  // main/aws.js
  aws: (op, args) => inv('aws', { ...args, op }),
  s3Download: (args) => inv('s3-download', args),
  jobLogScan: (opts) => inv('job-log-scan', opts), // main/joblog.js
  // main/gitlab.js
  gitlab: (op, args) => inv('gitlab', { ...args, op }),
  // main/rally.js
  rally: (op, args) => inv('rally', { ...args, op }),
  // main/stories.js: what changed on each story's branch, and what was read; op: 'list' | 'open' | 'diff' | 'mark' | 'claude'
  stories: (op, args) => inv('stories', { ...args, op }),
  // main/perf.js. level: 0 off, 1 for the status bar, 2 with processes
  perfWatch: (level, folder) => inv('perf-watch', { level, folder }),
  // main/threaddump.js; op: 'list' | 'dump' | 'open'
  threadDump: (op, opts) => inv('thread-dump', { ...opts, op }),
  // main/settingscheck.js; op: 'look' | 'check' | 'cancel'
  settingsCheck: (op, opts) => inv('settings-check', { ...opts, op }),
  // main/releasecheck.js; op: 'refs' | 'check' | 'lines'
  releaseCheck: (op, opts) => inv('release-check', { ...opts, op }),
  // main/localaws.js; op: 'start' | 'renew' | 'stop' | 'add' | 'check' | 'states' | 'log' | 'look'
  localAws: (op, opts) => inv('local-aws', { ...opts, op }),
  onLocalAwsState: (cb) => { ipcRenderer.on('local-aws-state', (_e, msg) => cb(msg)); },
  onPerfSample: (cb) => { ipcRenderer.on('perf-sample', (_e, msg) => cb(msg)); },
  // main/terminal.js
  termShells: () => inv('term-shells'),
  termStart: (opts) => inv('term-start', opts),
  termState: (id) => inv('term-state', { id }),
  termInput: (id, text) => ipcRenderer.send('term-input', { id, text }),
  termSize: (id, cols, rows) => ipcRenderer.send('term-size', { id, cols, rows }),
  termDrawn: (id, n) => ipcRenderer.send('term-drawn', { id, n }),
  termKill: (id) => ipcRenderer.send('term-kill', id),
  termFocus: (on) => ipcRenderer.send('term-focus', on),
  termOpenExternal: (cwd) => inv('term-open-external', cwd),
  onTermData: (cb) => { ipcRenderer.on('term-data', (_e, msg) => cb(msg)); },
  onTermExit: (cb) => { ipcRenderer.on('term-exit', (_e, msg) => cb(msg)); },
  // main/tasks.js + main/logs.js
  taskDetect: (folder) => inv('task-detect', folder),
  taskStart: (def) => inv('task-start', def),
  netPlaces: (args) => inv('net-places', args),
  taskStop: (id) => inv('task-stop', id),
  taskRestart: (def) => inv('task-restart', def),
  mavenCommand: (opts) => inv('maven-command', opts),
  buildFix: (op, opts) => inv('build-fix', { ...opts, op }), // main/buildfix.js
  taskStates: () => inv('task-states'),
  // main/vscode.js
  vscode: (op, args) => inv('vscode', { ...args, op }),
  onVscodeState: (cb) => { ipcRenderer.on('vscode-state', (_e, state) => cb(state)); },
  // main/pipelines.js
  pipelineShells: () => inv('pipeline-shells'),
  pipelineScriptScan: (opts) => inv('pipeline-script-scan', opts),
  pipelineStepStart: (def) => inv('pipeline-step-start', def),
  pipelineRunSave: (run) => inv('pipeline-run-save', run),
  pipelineRunList: (opts) => inv('pipeline-run-list', opts),
  pipelineRunOpen: (opts) => inv('pipeline-run-open', opts),
  pipelineRunDelete: (opts) => inv('pipeline-run-delete', opts),
  // main/schedules.js
  scheduleRuns: (opts) => inv('schedule-runs', opts),
  scheduleClaim: (opts) => inv('schedule-claim', opts),
  scheduleFinish: (opts) => inv('schedule-finish', opts),
  scheduleTidy: (opts) => inv('schedule-tidy', opts),
  // main/alerts.js
  alertsState: () => inv('alerts-state'),
  alertsCheck: () => inv('alerts-check'),
  alertsSeen: (ids) => inv('alerts-seen', { ids }),
  alertsTell: (msg) => inv('alerts-tell', msg),
  onAlertsChanged: (cb) => { ipcRenderer.on('alerts-changed', () => cb()); },
  onAlert: (cb) => { ipcRenderer.on('alert', (_e, msg) => cb(msg)); },
  onTaskState: (cb) => { ipcRenderer.on('task-state', (_e, s) => cb(s)); },
  logsLines: (id, after) => inv('logs-lines', { id, after }),
  logsScan: (opts) => inv('logs-scan', opts),
  logsFind: (ids, needles) => inv('logs-find', { ids, needles }),
  logsSourceStart: (def) => inv('logs-source-start', def),
  logsSourceStop: (id) => inv('logs-source-stop', id),
  logsClear: (id) => inv('logs-clear', id),
  logsRunning: () => inv('logs-running'),
  onLogLines: (cb) => { ipcRenderer.on('log-lines', (_e, msg) => cb(msg)); },
  onLogSourceState: (cb) => { ipcRenderer.on('log-source-state', (_e, msg) => cb(msg)); },
  openLogsWindow: (id, title) => inv('open-logs-window', { id, title }),
  logsToMain: (msg) => inv('logs-to-main', msg),
  logsToWindow: (id, msg) => inv('logs-to-window', { id, msg }),
  logsDock: (id) => inv('logs-dock', id),
  onLogsMessage: (cb) => { ipcRenderer.on('logs-msg', (_e, msg) => cb(msg)); },
  onLogSourceState: (cb) => { ipcRenderer.on('log-source-state', (_e, msg) => cb(msg)); },
  // main/load.js
  loadRun: (opts) => inv('load-run', opts),
  loadStop: (id) => inv('load-stop', id),
  onLoadProgress: (cb) => { ipcRenderer.on('load-progress', (_e, p) => cb(p)); },
  // main/files.js
  saveTextFile: (defaultName, content) => inv('save-text-file', { defaultName, content }),
  saveBinaryFile: (defaultName, base64) => inv('save-text-file', { defaultName, base64 }),
  readTextFile: (filePath) => inv('read-text-file', filePath),
  openFolders: () => inv('open-folders'),
  openInDefaultApp: (name, data) => inv('open-in-default-app', { name, ...data }),
  openTextFile: (extensions) => inv('open-text-file', extensions),
  pickSave: (defaultPath) => inv('pick-save', defaultPath),
  pickFile: (opts) => inv('pick-file', opts),
  // main/importfiles.js: YAML text → { ok, data }; a Bruno collection's folder → { ok, folder, files }
  importYaml: (text) => inv('import-yaml', text),
  importBrunoFolder: (folder) => inv('import-bruno-folder', folder),
  // main/fileindex.js: names and text of a folder's files; op: 'open' | 'find' | 'search' | 'children'
  fileIndex: (op, opts) => inv('file-index', { ...opts, op }),
  onFileIndex: (cb) => { ipcRenderer.on('file-index', (_e, m) => cb(m)); },
  // main/cleanup.js: what the app's own data takes, by kind, and deleting it
  cleanupSizes: () => inv('cleanup-sizes'),
  cleanupClear: (kinds) => inv('cleanup-clear', { kinds }),
  // main/retention.js: automatic cleanup of runs and snapshots; op: 'state' | 'plan' | 'on' | 'off' | 'pin'
  retention: (op, args) => inv('retention', { ...args, op }),
  // main/localhistory.js: earlier versions of files; op: 'set' | 'list' | 'get' | 'recent' | 'restore' | 'remove'
  localHistory: (op, opts) => inv('local-history', { ...opts, op }),
  // main/mdhistory.js: the Markdown files that were opened; op: 'note' | 'before' | 'list' | 'open' | 'moved' | 'forget' | 'clear'
  mdHistory: (op, opts) => inv('md-history', { ...opts, op }),
  // main/projectfiles.js: files open in the editor, and the Files view's operations
  projectCommands: (folders) => inv('project-commands', { folders }),
  onProjectCommands: (cb) => { ipcRenderer.on('project-commands', () => cb()); },
  projectFile: (op, opts) => inv('project-file', { ...opts, op }),
  // main/meetingnotes.js; op: 'list' | 'transcript' | 'file'
  meetingNotes: (op, opts) => inv('meeting-notes', { ...opts, op }),
  // main/obsidian.js: vaults on this computer and their settings; op: 'known' | 'settings' | 'open'
  obsidian: (op, opts) => inv('obsidian', { ...opts, op }),
  // main/springquery.js; op: 'find' | 'at' | 'again' | 'marks' | 'sql' | 'cancel'
  springQuery: (op, opts) => inv('spring-query', { ...opts, op }),
  // main/db.js, main/preflight.js, main/dbsnapshots.js, main/liquibase.js
  dbRun: (opts) => inv('db-run', opts),
  dbRunAll: (opts) => inv('db-run-all', opts),
  dbFile: (opts) => inv('db-file', opts),
  dbEach: (opts) => inv('db-each', opts),
  dbTest: (opts) => inv('db-test', opts),
  dbSchema: (opts) => inv('db-schema', opts),
  dbCheck: (opts) => inv('db-check', opts),
  dbExplain: (opts) => inv('db-explain', opts),
  dbCancel: (id) => inv('db-cancel', id),
  dbCompareTables: (opts) => inv('db-compare-tables', opts),
  dbSnapshotTake: (opts) => inv('db-snapshot-take', opts),
  dbSnapshotList: (opts) => inv('db-snapshot-list', opts),
  dbSnapshotDelete: (opts) => inv('db-snapshot-delete', opts),
  dbSnapshotCompare: (opts) => inv('db-snapshot-compare', opts),
  preflightRun: (opts) => inv('preflight-run', opts),
  liquibaseCheck: (opts) => inv('liquibase-check', opts),
  liquibaseSource: (opts) => inv('liquibase-source', opts),
  // main/schemadiff.js
  schemaCompare: (opts) => inv('schema-compare', opts),
  schemaChangeSource: (opts) => inv('schema-change-source', opts),
  // main/permissions.js
  permissionsCheck: (opts) => inv('permissions-check', opts),
  // main/runs.js
  jobRunList: (opts) => inv('job-run-list', opts),
  jobRunOpen: (opts) => inv('job-run-open', opts),
  jobRunLog: (opts) => inv('job-run-log', opts),
  jobRunScan: (opts) => inv('job-run-scan', opts),
  jobRunChanges: (opts) => inv('job-run-changes', opts),
  jobRunCompare: (opts) => inv('job-run-compare', opts),
  jobRunDelete: (opts) => inv('job-run-delete', opts),
  timelineLogs: (opts) => inv('timeline-logs', opts),
  onJobRun: (cb) => { ipcRenderer.on('job-run', (_e, msg) => cb(msg)); },
  // main/meetings.js
  meeting: (op, args) => (/^[a-z]+$/.test(op) ? inv(`meeting-${op}`, args) : Promise.reject(new Error('Unknown'))),
  onMeetingProgress: (cb) => { ipcRenderer.on('meeting-progress', (_e, p) => cb(p)); },
  // main/dictate.js
  dictateStart: (args) => inv('dictate-start', args),
  dictateHear: (args) => inv('dictate-hear', args),
  dictateCancel: () => inv('dictate-cancel'),
  dictateCheck: (args) => inv('dictate-check', args),
  whisperFind: (args) => inv('whisper-find', args), // main/whisperfind.js
  onDictate: (cb) => { ipcRenderer.on('dictate', (_e, x) => cb(x)); },
  // main/audio.js
  audioStatus: () => inv('audio-status'),
  audioRecordStart: (opts) => inv('audio-record-start', opts),
  audioRecordStop: () => inv('audio-record-stop'),
  onAudioRecordLevel: (cb) => { ipcRenderer.on('audio-record-level', (_e, l) => cb(l)); },
  onAudioRecordEnded: (cb) => { ipcRenderer.on('audio-record-ended', (_e, r) => cb(r)); },
  audioPlay: (opts) => inv('audio-play', opts),
  audioPlayStop: () => inv('audio-play-stop'),
  audioSave: (opts) => inv('audio-save', opts),
  audioDecode: (opts) => inv('audio-decode', opts),
  audioDecodeCancel: () => inv('audio-decode-cancel'),
  audioSaveDecoded: () => inv('audio-save-decoded'),
  audioOpen: (file) => inv('audio-open', file),
  audioReveal: (file) => inv('audio-reveal', file),
});
