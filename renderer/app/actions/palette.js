// Every setting and page in the ⌘K palette (actions/search.js), so the app can be driven from the keyboard.
// Items: { kind: 'setting' | 'page', group, title, state?, keywords, run, keepOpen? }
//   state: what the setting is now ('on' / 'off', '120%', 'current') — shown at the right
//   keepOpen: toggles leave the palette open and refresh, so several can be flipped in a row
import { DB, S, saveDB, currentProject, currentPlace, findReq, AI_PROMPT_DEFAULTS, LAYOUT_DEFAULTS } from '../store.js';
import { renderAll } from '../views/index.js';
import { AI_SECTIONS } from '../views/settings.js';
import { applyAppearance, openSide, sendToTool, setEncryption } from './layout.js';
import { setPage } from './core.js';
import { startReceiver, stopReceiver } from './otel.js';
import { setProxyOption, proxyOptions } from './proxy.js';
import { watchOf } from './logwatch.js';
import { openAccounts } from './accounts.js';
import { setMcpEnabled } from './mcp.js';
import { openModal } from '../modal.js';
import { gitPage } from '../gitpage.js';
import { branchLabel } from '../copies.js';
import { newWorktree, switchCopy } from './copies.js';
import { varHistory } from '../varlog.js';
import { hasEditor } from '../views/vscode.js';
import { varChangesHtml } from '../views/envs.js';

const onOff = (v) => (v ? 'on' : 'off');
const TOOLS = [['jwt', 'JWT'], ['url', 'URL'], ['base64', 'Base64'], ['json', 'JSON'], ['diff', 'Diff'], ['hash', 'Hash'], ['timestamp', 'Timestamp'], ['regex', 'Regex'], ['xml', 'XML'], ['string', 'String']];

// actions: the full action table (actions/index.js), for pages that open through an action.
// render: redraws the app after a setting changes.
export function settingItems(actions, { render = renderAll } = {}) {
  const items = [];
  const s = DB.settings, L = () => (s.layout ||= { ...LAYOUT_DEFAULTS });
  const act = (name, d = {}) => () => actions[name]?.(d, document.body, { target: document.body });
  const save = (fn) => () => { fn(); saveDB(); render(); };
  const toggle = (group, title, get, set, keywords = '') => items.push({ kind: 'setting', group, title, state: onOff(get()), keywords, keepOpen: true, run: save(() => set(!get())) });
  const choice = (group, title, current, run, keywords = '') => items.push({ kind: 'setting', group, title, state: current ? 'current' : '', keywords, keepOpen: true, run: save(run) });
  const page = (title, run, keywords = '', group = 'Go to') => items.push({ kind: 'page', group, title, keywords, run });

  // ---- Appearance and layout
  for (const [v, label] of [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']]) choice('Appearance', `Theme: ${label}`, s.theme === v, () => { s.theme = v; applyAppearance(); }, 'colour color mode');
  const zoom = (z) => { s.zoom = Math.round(Math.min(1.6, Math.max(0.7, z)) * 100) / 100; applyAppearance(); };
  items.push({ kind: 'setting', group: 'Appearance', title: 'Zoom in', state: `${Math.round(s.zoom * 100)}%`, keywords: 'bigger larger font size scale', keepOpen: true, run: save(() => zoom(s.zoom + 0.1)) });
  items.push({ kind: 'setting', group: 'Appearance', title: 'Zoom out', state: `${Math.round(s.zoom * 100)}%`, keywords: 'smaller font size scale', keepOpen: true, run: save(() => zoom(s.zoom - 0.1)) });
  items.push({ kind: 'setting', group: 'Appearance', title: 'Reset zoom', state: `${Math.round(s.zoom * 100)}%`, keywords: 'font size scale 100', keepOpen: true, run: save(() => zoom(1)) });
  choice('Layout', 'Request and response side by side', L().split === 'row', () => { L().split = 'row'; }, 'split horizontal columns');
  choice('Layout', 'Request above response (stacked)', L().split === 'column', () => { L().split = 'column'; }, 'split vertical rows');
  toggle('Layout', 'Side panel', () => L().sideOpen, (v) => { L().sideOpen = v; }, 'spec git notes tools right');
  toggle('Layout', 'Sidebar', () => L().barOpen, (v) => { L().barOpen = v; }, 'left projects icons');
  toggle('Layout', 'Session toolbar', () => L().session, (v) => { L().session = v; }, 'login creds capture accounts');
  toggle('Editor', 'Wrap long lines in editors', () => !!s.editorWrap, (v) => { s.editorWrap = v; }, 'word wrap code body');

  // ---- Privacy and AI
  items.push({ kind: 'setting', group: 'Privacy', title: 'Encrypt secrets on this computer', state: onOff(s.encryptSecrets !== false), keywords: 'keychain dpapi credential security passwords tokens', keepOpen: true, run: () => setEncryption(s.encryptSecrets === false) });
  items.push({ kind: 'setting', group: 'MCP', title: 'MCP server (let Claude Code / Claude Desktop use the app)', state: onOff(!!s.mcp?.enabled), keywords: 'mcp model context protocol claude agent ai server', keepOpen: true, run: () => setMcpEnabled(!s.mcp?.enabled) });
  const prompt = (s.aiPrompt ||= { ...AI_PROMPT_DEFAULTS });
  for (const [, sections] of AI_SECTIONS) for (const [key, label] of sections) {
    toggle('AI prompt', `Send to Claude: ${label}`, () => prompt[key] !== false, (v) => { prompt[key] = v; }, 'ai claude prompt include privacy');
  }
  page('Edit extra instructions for Claude…', () => { setPage('settings'); setTimeout(() => document.getElementById('set-ai-instructions')?.focus(), 0); }, 'ai claude prompt instructions', 'AI prompt');

  // ---- Trace receiver and proxy
  const otel = (s.otel ||= { autoStart: false, httpPort: 4318, grpcPort: 4317 });
  items.push({ kind: 'setting', group: 'Traces', title: S.otel?.running ? 'Stop the trace receiver' : 'Start the trace receiver', state: S.otel?.running ? `on :${S.otel.ports.http}` : 'off', keywords: 'opentelemetry otel otlp spans', keepOpen: true, run: () => (S.otel?.running ? stopReceiver() : startReceiver()) });
  toggle('Traces', 'Start the trace receiver with the app', () => !!otel.autoStart, (v) => { otel.autoStart = v; }, 'opentelemetry otel auto');
  const px = proxyOptions();
  items.push({ kind: 'setting', group: 'Proxy', title: px.running ? 'Stop the intercepting proxy' : 'Start the intercepting proxy', state: px.running ? `on :${px.port}` : 'off', keywords: 'capture traffic mitm', keepOpen: true, run: () => actions[px.running ? 'proxy-stop' : 'proxy-start']?.() });
  for (const [key, label, kw] of [['decryptHttps', 'Proxy: decrypt HTTPS', 'tls ssl ca mitm'], ['toHistory', 'Proxy: add captured traffic to History', ''], ['insecureUpstream', 'Proxy: don\'t verify upstream certificates', 'tls ssl insecure'], ['allowLan', 'Proxy: allow other devices (phones, other computers)', 'lan network wifi mobile']]) {
    toggle('Proxy', label, () => !!px[key], (v) => setProxyOption(key, v), `proxy ${kw}`);
  }

  // ---- The selected project, its environment and the open request
  const p = currentProject();
  if (p) {
    toggle('Project', `${p.name}: correlation headers (X-Request-Id, traceparent)`, () => p.correlation !== false, (v) => { p.correlation = v; }, 'logs trace request id');
    const w = watchOf(p);
    toggle('Log watch', `${p.name}: flag ERROR / FATAL log lines`, () => w.levels !== false, (v) => { w.levels = v; }, 'logs errors flagged');
    toggle('Log watch', `${p.name}: notify about flagged log lines`, () => w.notify !== false, (v) => { w.notify = v; }, 'logs errors alerts');
    page(`${p.name}: project settings…`, act('project-settings', { id: p.id }), 'auth code folder scripts repo sync', 'Project');
    page(`${p.name}: cookies…`, act('open-cookies', { id: p.id }), 'cookie jar session site', 'Project');
    const env = p.envs.find((e) => e.id === p.activeEnv);
    if (env) {
      toggle('Environment', `${env.name}: skip TLS certificate verification`, () => !!env.network.insecure, (v) => { env.network.insecure = v; }, 'ssl insecure self-signed network');
      toggle('Environment', `${env.name}: HTTP/2`, () => !!env.network.http2, (v) => { env.network.http2 = v; }, 'h2 network');
    }
  }
  const loc = S.req && findReq(S.req.id);
  if (loc) {
    const r = loc.r;
    toggle('Request', `${r.name}: follow redirects`, () => r.options.followRedirects !== false, (v) => { r.options.followRedirects = v; }, '3xx location');
  }

  // ---- Pages, panels and tools
  page('Request editor', () => setPage('request'), 'home main');
  page('Settings', act('open-settings'), 'preferences options');
  page('Setup as JSON: app settings', act('setupjson-app'), 'config edit text preferences api-client.json');
  page(`Setup as JSON: ${currentPlace().name}`, act('setupjson-project'), 'config edit text project api-client.json');
  page('Maven settings.xml…', act('maven-browse'), 'mvn mvnw repository mirror -s');
  page('Environments', act('open-envs'), 'variables');
  page('Session test accounts', () => openAccounts(), 'creds logins passwords totp');
  page('Token sources', act('open-tokens'), 'oauth bearer');
  page('API specs', act('open-specs'), 'openapi swagger');
  page('Swagger viewer', act('open-swagger'), 'openapi api documentation docs read browse operations schemas');
  page('Open a Swagger or OpenAPI file…', act('swagger-file'), 'openapi yaml json documentation');
  page('Open a Swagger or OpenAPI address…', act('swagger-url'), 'openapi url api-docs documentation');
  page('Choose the pages in the left bar…', act('bar-icons'), 'activity sidebar icons groups hide show pin reorder');
  page('Collection runner', act('open-runner'), 'run tests junit');
  page('Load test', act('open-load'), 'performance');
  page('Fuzz from spec', act('open-fuzz'), 'openapi invalid input edge cases negative testing security');
  page(S.meetings.now ? 'Stop recording the meeting' : 'Record a meeting', () => { act('open-audio')(); act(S.meetings.now ? 'meet-stop' : 'meet-start')(); }, 'audio microphone system computer sound teams zoom call');
  page('Audio: speech to text with your own Whisper', () => { S.transcripts.setup = true; act('open-audio')(); }, 'transcribe transcript local model meeting');
  page('Audio: record, play and decode text as sound', act('open-audio'), 'microphone record recording sound wav modem audiomodem decode message speakers');
  page('Database: queries, snapshots and preflight checks', act('open-database'), 'postgres postgresql sql select read-only slow explain plan index rows compare before after diff');
  page('Liquibase: which changes have run', act('open-changelogs'), 'database changelog changeset migration pending not run databasechangelog');
  page('Compare the schemas of two databases', act('open-schema-comparisons'), 'database postgres structure tables columns indexes constraints difference diff drift liquibase');
  page('Check database permissions per environment', act('open-permission-checks'), 'database postgres role user login grant grants privileges permission denied sequence table rights');
  page('Fake services: stand-ins that can be slow or fail', act('open-fakes'), 'mock stub fault scenario downstream timeout retry');
  page('AWS Batch: jobs and their logs', act('open-aws'), 'amazon cloudwatch cloud job queue status log credentials');
  page('Job schedules: when AWS starts each job next', act('open-jobschedules'), 'amazon aws batch eventbridge scheduler cron rule timer upcoming overlap');
  page('CloudWatch logs: search and follow log groups', act('open-cloudwatch'), 'amazon aws cloud watch log group stream tail credentials profile');
  page('S3 files: look through buckets, read and download files', act('open-s3'), 'amazon aws bucket object folder csv json browse');
  page('SQS queues: waiting messages and dead-letter queues', act('open-sqs'), 'amazon aws message queue dlq redrive backlog');
  page('DynamoDB: find items by their key', act('open-ddb'), 'amazon aws dynamo table nosql item index query');
  page('Claude chat: earlier chats and new ones', act('open-claude'), 'ai assistant ask bedrock conversation');
  page('Describe a request in words', act('open-compose'), 'claude ai new create write natural language openapi spec');
  page('Claude Code setup: skills, commands, subagents, CLAUDE.md, hooks, MCP servers, plugins', act('open-claudesetup'), 'claude code settings permissions rules agents memory manage');
  page('Claude Code sessions saved on this computer', act('open-claude'), 'history previous conversations resume transcript');
  page('Set up Claude chat (Amazon Bedrock)', act('chat-setup'), 'ai assistance claude anthropic aws vpn privatelink turn on off why did this fail', 'Privacy');
  page('Record timeline', act('open-timeline'), 'one record id rows log lines time order history events');
  page('Open a file by name…', act('file-find'), 'files quick open go to find');
  page('Search in files', act('file-search'), 'text find grep content');
  page('Git: commit graph, changes and branches', act('open-git-page'), 'commit stage push pull merge rebase stash branch tag history diff cherry-pick');
  page('Clear caches and logs', act('space-clear-caches'), 'delete cache log data free space clean');
  page('Projects: folder, branch, tasks and latest run of each', act('open-projects'), 'all overview list switch repositories');
  page('Morning: what failed, reviews, stories and to-dos', act('open-morning'), 'today overview start day overnight waiting');
  page('End of day: what you did, as a summary for a standup', act('open-day-end'), 'today yesterday daily status report commits stories claude draft copy');
  page('Rally: stories, defects and tasks', act('open-rally'), 'ticket iteration sprint backlog user story agile');
  page('GitLab: merge requests, pipelines and issues', act('open-gitlab'), 'mr review ci cd jobs logs diff');
  if (hasEditor()) page('VS Code: a full editor with its plugins', act('open-vscode'), 'extensions vsix open vsx codium marketplace ide');
  page('Performance: processor, memory, disk and network', act('open-performance'), 'system monitor cpu ram usage processes speed storage space drives slow kill');
  page('Stored data: what the app keeps, and deleting it', act('open-space'), 'clear cache logs storage disk space recordings runs history snapshots');
  page('Local history: earlier versions of files', act('open-versions'), 'restore undo deleted file versions timeline without git');
  page('Meeting notes: a transcript to a summary, decisions and to-dos', act('open-meetnotes'), 'claude minutes recording transcript actions teams zoom vtt obsidian');
  page('Markdown history: every Markdown file you opened', act('open-mdhistory'), 'md files recent opened when list history page');
  page('Knowledge: search what was said in past Claude Code sessions', act('open-knowledge'), 'claude history find archive conversation transcript base kept');
  page('Compare two branches', act('open-branches'), 'git diff branch pull request files changed worktree clone');
  page('Story changes: what changed per story or branch, and what you read', act('open-stories'), 'git review read files epic tag ticket branch claude ai');
  const copies = p && gitPage(p.codeFolder).copies;
  if (copies) {
    page('Git: new worktree…', () => newWorktree(), 'copy branch folder checkout');
    for (const c of copies.list) if (!c.missing && c.path !== copies.current) page(`Git: work in ${c.name} (${branchLabel(c)})`, () => switchCopy(c.path), 'worktree clone copy switch move');
  }
  page('Project commands', act('open-view', { view: 'commands' }), 'vscode commands.json run shell build test sql endpoints services');
  page('To-do list', act('open-view', { view: 'todos' }), 'todo tasks rally ticket story defect add');
  page('Obsidian vault: notes', act('vault-toggle'), 'obsidian markdown notes connect folder tags daily sql dataview queries');
  page('Obsidian vault: connect or disconnect', act('open-vault'), 'obsidian markdown notes folder');
  page('Tasks & logs', act('open-tasks'), 'services java spring recorded job runs');
  for (const pl of currentPlace().pipelines) page(`Run pipeline: ${pl.name}`, act('pipeline-run', { id: pl.id }), `task steps scripts tests query logs ${pl.label} ${pl.tags.join(' ')}`, 'Pipelines');
  page('Dashboard', act('open-dashboard'), 'schedule tasks pipelines panels data chart numbers query');
  page('New alert', act('watch-new'), 'dashboard watch notify notification fail failed aws batch job gitlab pipeline');
  page('New schedule', act('schedule-new'), 'dashboard cron every day run task pipeline at a time');
  page('Import scripts as a pipeline', act('pipeline-import'), 'import sh bash shell validation steps');
  page('New pipeline', act('pipeline-new'), 'task steps run scripts sh tests query database watch logs');
  page('Flagged log lines', act('open-log-watch'), 'log watch errors');
  page('Intercepting proxy', act('open-proxy'), 'capture');
  page('Why a Java service hangs: threads, locks and deadlocks', act('open-hang'), 'thread dump jstack jcmd stuck frozen deadlock slow pool hikari');
  page('Release check: is a story in a release', act('open-releasecheck'), 'story release branch missing commits cherry-pick backport git deploy liquibase settings');
  page('Settings check: values by environment', act('open-settingscheck'), 'config configuration properties application.yml compare environments missing default database table profile');
  page('Local AWS: a stand-in on this computer', act('open-localaws'), 'localstack floci moto queue table bucket secret parameter topic test data offline fake');
  page('Spring Boot Actuator', act('open-actuator'), 'health loggers mappings');
  page('Compare', act('toggle-compare'), 'diff a/b environments');
  page('Recent messages (notifications)', act('notifications'), 'errors alerts');
  page('Variable history', () => openModal({ title: 'Variable history', ok: 'Close', wide: true, fields: [],
    hint: 'Every change to an environment variable on this computer, newest first: extract rules, scripts, captures and edits. Secret values are never kept.',
    html: `<div class="var-history-box">${varChangesHtml(varHistory().slice(0, 300), { showEnv: true })}</div>` }), 'variables who set extract script changes log');
  for (const [mode, label] of [['projects', 'Projects'], ['current', 'Current work (feature groups)'], ['history', 'History']]) page(`Sidebar: ${label}`, act('sidebar-mode', { mode }), 'sidebar left panel', 'Sidebar');
  for (const [view, label] of [['files', 'Files'], ['search', 'Search in files'], ['git', 'Source control'], ['branches', 'Compare branches'], ['stories', 'Story changes'], ['database', 'Database'], ['run', 'Tasks and logs'], ['todos', 'To-do list'], ['tools', 'Tools']]) page(`Sidebar: ${label}`, act('open-view', { view }), 'sidebar left panel view', 'Sidebar');
  for (const [tab, label] of [['terminal', 'Terminal'], ['logs', 'Logs'], ['runs', 'Runs'], ['network', 'Network'], ['messages', 'Messages']]) page(`Bottom panel: ${label}`, act('panel-tab', { tab }), 'bottom panel', 'Bottom panel');
  for (const [tab, label] of [['spec', 'Spec'], ['git', 'Git'], ['notes', 'Notes'], ['tools', 'Tools']]) page(`Side panel: ${label}`, () => openSide(tab), 'side panel right', 'Side panel');
  for (const [id, label] of TOOLS) page(`Tool: ${label}`, () => sendToTool(id, null), 'tools', 'Tools');
  return items;
}
