// Persistent data (DB) and UI state (S), plus every function that changes the DB's shape.
//
// DB shape:
//   { settings: { sidebarWidth, openTabs: [requestId], activeTab: requestId | null, tabHistory: [{ key, at, closed? }] (tabhistory.js),
//                 theme: 'dark' | 'light' | 'system', zoom, morning: MORNING_DEFAULTS (morning.js), layout: LAYOUT_DEFAULTS (below),
//                 knowledge: KNOWLEDGE_DEFAULTS (keeping what was said in Claude Code's sessions, and the folders it leaves out; main/knowledge.js),
//                 chat: CHAT_DEFAULTS (Claude chat on, and its connection), aiPrompt: AI_PROMPT_DEFAULTS (what Claude prompts include; main/claude.js),
//                 audio: { device: microphone for Record Audio ('' = system default), baud: 'fast' | 50 | 100 | 200 | 400, baudSet: the speed was chosen } (Audio page),
//                          micId, meetMic, meetComputer: what a meeting recording takes (actions/meetings.js);
//                          whisper: { kind: 'cpp' | 'python' | 'server', program, model, url, language } (actions/transcripts.js) },
//     projects: [Project],
//     general?: Project (id GENERAL: tasks, log sources, AWS settings, databases … that belong to no project. It never has requests or
//               environments, and isn't in `projects`; see currentPlace()),
//     features: [Feature],
//     notes: [Note],
//     todos: [Todo] (todos.js),
//     epics: [Epic] (stories.js; global: stories and branches tagged together on the Story changes page),
//     tokenSources: [TokenSource] (tokens.js; global, not part of collection exports) }
// Note: { id, title, body (Markdown), tags: [string] (lower case, no '#'), projectId | null (null = not tied to a project), createdAt, updatedAt }
// Feature: { id, name, notes, branch, done, collapsed, createdAt, requestIds: [requestId] }
//          (the sidebar's Current view: requests being worked on, grouped by feature, across projects)
// Project: { id, name, auth, cookieJar: [Cookie] (shared/cookies.js), cookies: 'a=1; b=2' (from before cookies had a site; cookies.js), activeEnv: envId | null,
//            envs: [{ id, name, vars: [Row], loginUrls: [Row] (k = label, v = URL; the Session toolbar's Login picker),
//                     network: NETWORK_DEFAULTS (TLS / client certificate / proxy / HTTP/2; see main/network.js) }], folders: [{ id, name, auth, requests }], requests: [Request],
//            specs: [{ id, title, version, specVersion, operationCount, source: { type: 'file' | 'url', location }, importedAt }],
//            docsUrl?: address of an API document for Project Commands' Swagger tab, when no service was found to ask,
//            codeFolder: the project's source checkout (git history, terminal working folder) | '',
//            tasks: [Task], logSources: [LogSource] (tasks.js), pipelines: [Pipeline] (pipelines.js), schedules: [Schedule] (schedules.js), watches: [Watch] (watches.js), dashboard: [Panel] (dashboard.js), databases, queries, preflights, dbSnapshots, changelogs, schemaComparisons, permissionChecks (database.js), codeQueries: the queries in code page (codequery.js) | null, reach: what runs may connect to (reach.js), settingsCheck: what the Settings check page compares (settingscheck.js) | null, releaseCheck: which branches are releases (releasecheck.js) | null, localAws: the stand-in for AWS and what is created in it (localaws.js) | null, correlation: stamp X-Request-Id / traceparent on sends,
//            traceUrl: link template for a trace viewer, e.g. http://localhost:16686/trace/{traceId} }
//            (spec documents themselves are stored by main/specs.js; see openapi/registry.js)
// Request: { id, name, method, url, headers: [Row],
//            captured?: { status, statusText, body, truncated?, at } (what the login window got, for "vs captured"; capture.js),
//            body: { type: 'none' | 'raw' | 'json' | 'form' | 'multipart' | 'binary', text, form: [Row],
//                    file?: path of the file sent as the body (binary) },
//                    (multipart rows: { k, v, on, file?: true → v is a file path, type?: its Content-Type };
//                     file paths are absolute, or relative to the project's code folder; main/http.js reads them when sending)
//            auth: { type: 'inherit' | 'none' | 'bearer' | 'basic' | 'apikey' | 'aws' | 'digest' | 'ntlm' | 'token', sourceId? (tokens.js),
//                    and the fields of its type (auth.js AUTH_FIELDS): token?, user?, pass?, name?, in?, region?, service?, domain? },
//            assertions: [string],
//            chain: [Row]  (k = response path, v = target: 'bearer' or a variable name),
//            options: { timeoutSec, followRedirects },
//            spec: { specId, opKey: 'GET /pets/{id}' } | null  (operation to validate against; null = match by URL),
//            scripts: { pre, post } (JavaScript; see scripts.js — projects have the same field, run first),
//            snapshot?: { status, body, savedAt, ignore: [rule] } (the expected response; snapshot.js) }
// Row: { k, v, on }

import { recordVar } from './varlog.js';
import { AWS_DEFAULTS } from './aws.js';
import { normalLocalAws } from './localaws.js';
import { SCHEDULE_DEFAULTS } from './schedules.js';
import { SCRIPT_DEFAULTS } from './pipelines.js';
import { WATCH_DEFAULTS } from './watches.js';
import { firstPanels } from './dashboard.js';
import { QUERY_DEFAULTS } from './database.js';
import { MORNING_DEFAULTS } from './morning.js';
import { mergeDB, updateInPlace, same } from '../shared/merge.js';

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const NEW_REQUEST_NAME = 'New request';
export const DEFAULT_OPTIONS = { timeoutSec: 60, followRedirects: true };
// split: 'row' (request | response) or 'column' (request above response); ratio: the request panel's share.
export const NETWORK_DEFAULTS = { caFile: '', insecure: false, certFile: '', keyFile: '', pfxFile: '', passphrase: '', proxy: '', http2: false };
// A token source's browser sign-in (oauth.js). clientAuth: how the token request identifies the app: 'body' (client_id and
// client_secret fields) or 'basic' (an Authorization header). params: [Row], extra parameters for the sign-in page (audience, prompt …).
export const OAUTH_DEFAULTS = { authUrl: '', clientId: '', clientSecret: '', scope: '', redirectUri: 'http://localhost:8976/callback', clientAuth: 'body', params: [] };
export const oauthFields = (o) => ({ ...structuredClone(OAUTH_DEFAULTS), ...o });
// barOpen, view: the left sidebar and which icon's view it shows (views/activity.js); sections: the Requests view's open lists; recentOpen: the Files view's recent files; vaultTags: the vault view's tags;
// projectId: the project in front, null = none (rememberPlace);
// panel*: the bottom panel (actions/panel.js); groups, focus: the editor area's open tabs and split (groups.js).
// Claude chat (actions/chat.js, main/chat.js): the AWS profile and region it signs in with (filesDir: their folder, '' = ~/.aws), the private
// Bedrock address ('' = Amazon's public one), the model, and a company's own certificate file where it inspects web traffic. on: only once a check of all that has passed.
export const CHAT_DEFAULTS = { on: false, profile: '', region: '', address: '', model: 'claude-opus-4-8', filesDir: '', caFile: '' };
export const KNOWLEDGE_DEFAULTS = { on: false, leaveOut: [] };
export const LAYOUT_DEFAULTS = { split: 'row', ratio: 0.45, sideOpen: false, sideTab: 'spec', sideWidth: 400, session: false,
  barOpen: true, view: 'requests', sections: ['projects'], recentOpen: true, vaultTags: false, panelOpen: false, panelTab: 'terminal', panelHeight: 280, groups: null, focus: 0,
  barOrder: null, barHidden: [], barPins: [], barLast: {}, projectId: undefined, // the left bar's pages (bar.js); barLast: group → its page opened last
  projectUsed: {}, projectOrder: 'used', // project id → when it was last put in front; the Projects page's order
  chatFolded: [] }; // the projects whose Claude topics are hidden (id, or '' for no project)
// What Claude is told about a response or the login page (false leaves one out), and extra instructions for Claude.
export const AI_PROMPT_DEFAULTS = {
  request: true, requestBody: true, response: true, responseBody: true, spec: true, warnings: true, timing: true,
  logs: true, lastGood: true, commits: true, commitAuthors: true, setup: true, page: true, console: true, network: true, networkBodies: true,
  instructions: '',
};

export const viewOpen = (view) => !!DB.settings.layout?.barOpen && DB.settings.layout.view === view; // the sidebar shows it

export const DB = { projects: [], features: [], notes: [], todos: [], epics: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } };

export const S = {
  commands: { tab: 'commands', filter: '', open: new Map(), shut: new Set(), unfolded: new Set(), key: null, loaded: false, error: '', files: [], services: [], problems: [], here: [], more: false, reading: false, unread: new Map() }, // Project Commands (projectcommands.js). open: entry → its name; here: the folders open in VS Code (what no project shows until it has a folder); shut: projects; unfolded: groups; unread: address → why its API document couldn't be read
  swagger: { id: null, at: null, filter: '', open: new Set() }, // the Swagger viewer (apidocs.js): document, item picked last, open items
  claudeSetup: { kind: 'skills', filter: 'all', find: '', picked: null, here: [], at: '', draft: null, form: null, data: null, asked: null, error: '', extras: {} }, // the Claude Code setup page (claudesetup.js)
  page: 'request', // what the front group shows: 'request' | 'morning' | 'projects' | 'compare' | 'envs' | 'accounts' | 'history' | 'specs' | 'settings' | 'tokens' | 'tasks' | 'runner' | 'load' | 'proxy' | 'actuator' | 'fuzz' | 'audio' | 'database' | 'vscode' | 'claudesetup' | 'knowledge' | 'compose' | 'git' | 'branches' | 'stories' | 'versions' | 'mdhistory' | 'space' | 'performance' | 'gitlab' | 'rally' | 'vault' | 'swagger' | 'timeline' | 'fakes' | 'aws' | 'cloudwatch' | 's3' | 'sqs' | 'ddb' | 'jobschedules' | 'cause' | 'claude'
  file: '',        // the path of the file in front, while page is 'file' (files.js)
  projectId: null, folderOpen: {}, projectOpen: {},
  groups: [], focus: 0, // the editor area's groups: [{ tabs: [key], active: key }], and the one in front (groups.js)
  req: null,       // the active tab's request
  tabs: [],        // open request tabs, in tab-bar order: [Tab] (see newTab)
  compare: { mode: 'requests', slots: [null, null], results: [null, null], resTab: 'body', ab: { reqId: null, envA: null, envB: null, results: [null, null] } },
  panel: { logId: null, filter: '', level: 'all' }, // the bottom panel's Logs tab
  currentShowDone: false,  // Current view: the Done group is expanded
  notes: { id: null, preview: false, scope: 'project', filter: '', tag: '', popped: false }, // popped: shown in its own window (actions/notes.js)
  todos: { filter: '', ticket: '', showDone: false }, // the sidebar's To-do list; ticket: only the to-dos tagged with it
  tokens: { id: null, test: null },
  tasks: { id: null, tag: '', filter: '', level: 'all', follow: true, editing: false, view: 'live', reach: null, // reach: the list of what runs may reach while it is edited (actions/reach.js): { p: project id, at: what was selected, hosts, stop, newOn, use: ids }
    search: { pattern: '', regex: false, ignoreCase: true, context: 2, since: '1h', max: 200, scope: 'source', running: false, results: [] } },
  runs: { for: null, list: null, repeat: null /* 'setup', or the id of one of Task.repeats */, id: null, run: null, log: null, filter: '', level: 'all', changes: null, other: '', compared: null, busy: '' }, // Tasks page, Runs tab (actions/runs.js): the project's recorded runs, the one open with its log, its row changes, and a comparison with another
  pipelines: { tab: 'steps', open: new Set(), more: new Set(), scans: new Map(), pick: null, shells: null, list: null, earlier: null, cmp: null }, // Tasks page, a pipeline (actions/pipelines.js): open: the steps whose settings show; more: the script steps whose checks show; scans: what scripts take, by 'code folder|file'; pick: the step of a run whose output shows; list: its earlier runs ({ for, runs }); earlier: the one opened; cmp: the shown run against an earlier one ({ for: its id, runs: those it can be compared with, other: the one it is, open: the comparison shows, result (pipelinecompare.js), error })
  dashboard: { arrange: false, rows: new Set(), data: new Map(), runs: new Map(), ran: {}, alerts: {} }, // Dashboard page (actions/dashboard.js): rows: charts shown as a table; data: panel id → its result; runs: pipeline id → its earlier runs; ran: schedule id → its last run (actions/schedules.js); alerts: watch id → what main/alerts.js knows of it
  scan: { for: '', busy: false, error: '', result: null, open: [], rows: null, editing: false }, // Tasks page: the errors in a live log or a recorded run by cause, and the rows of a record they name (actions/logscan.js)
  timeline: { recordId: '', runId: '', runs: null, busy: false, dbRunId: null, result: null, open: [], editing: false }, // Record timeline page (actions/timeline.js): the record asked for, the recorded run whose log is read ('' = live logs), and what was found ({ for: project id, recordId, events, problems })
  load: { reqId: null, total: 100, concurrency: 10, durationSec: 0, running: false, runId: null, done: 0, target: null, stats: null },
  actuator: { base: '', projectId: null, tab: 'health', data: {}, loading: false, error: '', filter: '', showInternal: false, onlyConfigured: true, changed: {}, picked: new Set() }, // Actuator page
  proxy: { mocks: {}, running: false, port: 8899, lan: [], decryptHttps: false, allowLan: false, insecureUpstream: false, toHistory: true, breakpoints: '', filter: '', exchanges: [], selected: null, paused: [], ca: null }, // Proxy page (actions/proxy.js)
  fakes: { running: {}, hits: [], open: [] }, // Fake services page (actions/fakes.js). running: service id → { url, sent }; open: the responses shown in full
  specTools: { drift: null, diff: null, mock: {}, mockOpen: null }, // Specs page extras (actions/spectools.js)
  respView: { mode: 'pretty', filter: '', search: '', wrap: true, full: false }, // response body viewer options (views/viewer.js)
  runner: { scopeKey: '', envId: null, iterations: 1, delayMs: 0, stopOnFailure: false, rows: null, dataName: '', running: false, stop: false, results: [], label: '',
    breakpoints: new Set(), stepMode: false, pauseNext: false, paused: null, overrides: {}, at: null }, // breakpoints: request ids to pause before; paused: the step waiting (actions/runner.js) // Tasks page: selected task / log source and log view // Token sources page: source being edited, last Test result // Notes side tab: open note, Markdown preview, list scope
  meetings: { list: null, mics: [], now: null, starting: false, open: null, track: 'mix', convert: false, platform: '' }, // Audio page: meeting recordings (actions/meetings.js); now: the one under way
  transcripts: { setup: false, finding: null, found: null, testing: false, tested: null, job: null, open: null }, // Audio page: speech to text (actions/transcripts.js); job: { id, done, step }, open: the transcript shown; finding: { step }, found: { using, others, steps, platform, failed }
  audio: { status: null, recording: null, last: null, text: '', playing: false, saving: false, decoding: false, decoded: null, error: '', install: '' }, // Audio page (actions/audio.js): main/audio.js's status, the recording under way / last saved, the decode result
  database: { kind: 'database', id: null, limit: 200, runId: null, doing: '', result: null, taskId: null, restart: false, confirm: '', taken: null, label: '', before: '', after: '', pairs: true, status: '', find: '', change: null, source: null, editing: false, settings: false, part: 0, fileError: '', alone: false }, // Database page (actions/database.js): what's selected, the run under way, its result, the task a preflight check is for, and a set's snapshots ({ for, list }) with the two to compare, and whether paired queries are compared with each other; for a changelog: the status and text its changesets are filtered by, the one that's open (its place in the result) with its text, and whether its settings show; settings: a connection's settings show below its questions (askdb.js)
  fuzz: { scopeKey: '', envId: null, oversized: true, includeDelete: false, maxPerOp: 60, delayMs: 0, running: false, stop: false,
    results: [], skipped: [], selected: null, open: {}, onlyProblems: true, progress: { done: 0, total: 0 } }, // Fuzz page (actions/fuzz.js)
  history: { id: null, filter: '', resTab: 'body', // History panel: entry open on the 'history' page, search text
    replay: { kind: 'header', name: '', value: '', remove: false, envId: '', running: false, result: null, open: [] } }, // "Send again with one change" (replay.js)
  search: { open: false, query: '', results: [], selected: 0 }, // API search palette (search.js)
  envId: null,          // environment open on the envs page
  chat: null,           // the Claude topic in front, with page 'chat' (groups.js)
  accounts: null,       // accounts page draft (loaded from main)
  modal: null,
  menu: null, // open dropdown/context menu: { items, x, y } (views/menu.js)
};

// ---- persistence
export async function loadDB() {
  const stored = await window.electronAPI.storageGet();
  const db = stored && (stored.db || stored);
  if (db && Array.isArray(db.projects)) Object.assign(DB, db);
  normalizeDB(DB);
  return { secretsUnreadable: stored?.secretsUnreadable || 0 };
}

let saveTimer = null;
export function saveDB() { clearTimeout(saveTimer); saveTimer = setTimeout(flushDB, 250); }
export function flushDB() { clearTimeout(saveTimer); saveTimer = null; answered(window.electronAPI.storageSet({ db: DB, rev })); for (const fn of afterSave) fn(); }

// Another program sharing the data (the VS Code extension) saved: main/storage.js merges what it changed with this
// page's data and answers a save with the result. rev: the last such answer taken in here.
let rev = 0;
let around = (take) => take(); // see onOutsideChange
export const syncDB = () => answered(window.electronAPI.storageSync({ db: DB, rev }));
// fn(take) runs when DB is about to change that way: take() changes it. → [names of items both sides changed]
export const onOutsideChange = (fn) => { around = fn; };
async function answered(reply) {
  const r = await reply;
  if (!r?.db) return;
  rev = r.rev;
  // r.base is what this page sent; edits made since then stay.
  const { db, conflicts } = mergeDB(r.base, DB, r.db);
  const all = [...new Set([...r.conflicts, ...conflicts])];
  if (!same(DB, db)) around(() => { updateInPlace(DB, db); normalizeDB(DB); if (S.tabs.some((t) => !findReq(t.id))) dropMissingSelection(); return all; });
  else if (all.length) around(() => all);
}
const afterSave = [];
export const onAfterSave = (fn) => afterSave.push(fn); // e.g. repo auto-sync (repo.js)
export const hasPendingSave = () => saveTimer !== null;

// Fill in fields older/imported data may lack, so lookups and renders don't throw.
export function normalizeDB(db) {
  db.settings ||= {};
  // Up to version 1 the sidebar showed one of its three lists at a time (sidebarMode); now each opens and closes.
  db.settings.layout = { ...LAYOUT_DEFAULTS, ...(db.settings.sidebarMode && { sections: [db.settings.sidebarMode] }), ...db.settings.layout };
  delete db.settings.sidebarMode;
  db.settings.knowledge = { ...KNOWLEDGE_DEFAULTS, ...db.settings.knowledge };
  db.settings.chat = { ...CHAT_DEFAULTS, ...db.settings.chat };
  delete db.settings.ai; // sent to Anthropic over the internet, up to version 1
  db.settings.aiPrompt = { ...AI_PROMPT_DEFAULTS, ...db.settings.aiPrompt };
  db.settings.morning = { ...MORNING_DEFAULTS, ...db.settings.morning };
  db.settings.theme ||= 'dark';
  db.settings.zoom ||= 1;
  db.settings.mavenSettings ??= ''; // the settings.xml Maven runs with where a task names none ('' = Maven's own)
  db.settings.audio = { device: '', baud: 'fast', ...db.settings.audio };
  if (db.settings.audio.baud === 100 && !db.settings.audio.baudSet) db.settings.audio.baud = 'fast'; // what every one had before there was 'fast'
  db.projects.forEach(normalizeProject);
  for (const [path, [place, id]] of Object.entries(db.settings.noteDatabases || {})) { const p = place === GENERAL ? db.general : db.projects.find((x) => x.id === place); if (p) (p.noteDatabases ||= {})[path] = id; } // kept with the app's settings up to version 1
  delete db.settings.noteDatabases;
  if (db.general) normalizeProject(db.general);
  db.features ||= [];
  for (const f of db.features) { f.requestIds ||= []; f.notes ??= ''; f.branch ??= ''; f.done ??= false; f.collapsed ??= false; }
  db.notes ||= [];
  db.todos ||= [];
  for (const t of db.todos) { t.text ??= ''; t.done ??= false; t.tickets ||= []; t.createdAt ??= Date.now(); t.doneAt ??= t.done ? t.createdAt : null; }
  db.epics ||= [];
  for (const e of db.epics) { e.name ??= ''; e.rally ??= ''; e.stories ||= []; e.createdAt ??= Date.now(); }
  db.tokenSources ||= [];
  for (const t of db.tokenSources) {
    t.method ||= 'POST'; t.url ??= ''; t.headers ||= []; t.body ||= { type: 'raw', text: '' }; t.body.form ||= []; t.tokenPath ||= 'access_token'; t.kind ||= 'request';
    if (t.kind === 'browser') t.oauth = oauthFields(t.oauth);
  }
  for (const n of db.notes) { n.title ??= ''; n.body ??= ''; n.tags ||= []; n.projectId ??= null; n.updatedAt ??= n.createdAt ?? Date.now(); }
  if (db === DB) pruneFeatures();
  return db;
}
export function normalizeProject(p) {
  p.folders ||= []; p.requests ||= []; p.envs ||= []; p.activeEnv ??= null; p.cookies ??= ''; p.cookieJar ||= []; p.specs ||= []; p.codeFolder ??= ''; p.tasks ||= []; p.logSources ||= []; p.pipelines ||= []; for (const x of p.pipelines) { x.label ??= ''; x.tags ||= []; } for (const x of p.pipelines) x.steps = (x.steps || []).map((s) => (s.kind === 'script' ? { ...SCRIPT_DEFAULTS, ...s } : s.kind === 'tests' ? { onlyListed: false, ...s } : s)); p.schedules = (p.schedules || []).map((x) => ({ ...SCHEDULE_DEFAULTS, ...x })); p.watches = (p.watches || []).map((x) => ({ ...WATCH_DEFAULTS, ...x })); p.dashboard ??= firstPanels(); p.databases ||= []; p.queries ||= []; p.preflights ||= []; p.dbSnapshots ||= []; p.changelogs ||= []; p.schemaComparisons ||= []; p.permissionChecks ||= []; p.correlation ??= true; p.traceUrl ??= ''; p.scripts = { pre: '', post: '', ...p.scripts };
  p.storyPath = { tests: null, branches: {}, ...p.storyPath };
  for (const t of p.tasks) { t.env ||= []; t.waitForReady ??= true; t.preflight ??= ''; t.record ??= false; t.snapshots ??= ''; t.mavenSettings ??= ''; t.label ??= ''; t.tags ||= []; t.totals ||= []; t.localAws ??= false; t.onlyListed ??= false; t.repeat ??= null; t.repeats ||= []; }
  for (const q of p.queries) for (const [k, v] of Object.entries(QUERY_DEFAULTS())) q[k] ??= v;
  for (const f of p.preflights) { f.rules ||= []; f.queue ??= ''; f.definition ??= ''; }
  for (const s of p.dbSnapshots) s.queries ||= [];
  for (const c of p.changelogs) for (const k of ['file', 'contexts', 'labels', 'table']) c[k] ??= '';
  for (const c of p.permissionChecks) { c.ignore ??= ''; c.sides = (c.sides || []).map((s) => ({ ...s, id: s.id || uid(), databaseId: s.databaseId ?? '', role: s.role ?? '' })); }
  for (const c of p.schemaComparisons) for (const k of ['databaseId', 'otherId', 'changelogId', 'ignore']) c[k] ??= '';
  p.timeline = { databaseZone: 'local', logZone: 'local', queries: [], ...p.timeline };
  p.jobCauses ||= []; p.noteDatabases ||= {};
  p.reach ??= null; p.codeQueries ??= null; p.settingsCheck ??= null; p.releaseCheck ??= null; if (p.settingsCheck) { p.settingsCheck.environments ||= []; p.settingsCheck.expected ||= []; }
  p.localAws = normalLocalAws(p.localAws);
  p.fakes = { services: [], scenarios: [], active: '', ...p.fakes };
  for (const s of p.fakes.services) s.routes ||= [];
  for (const s of p.fakes.scenarios) s.rules ||= [];
  p.aws = { ...AWS_DEFAULTS, ...p.aws }; for (const k of ['logGroups', 's3Places', 'sqsQueues', 'dynamoTables']) p.aws[k] = [...new Set(p.aws[k])];
  p.auth ||= { type: 'none' };
  for (const f of p.folders) { f.requests ||= []; f.auth ||= { type: 'inherit' }; }
  for (const e of p.envs) { e.vars ||= []; e.loginUrls ||= []; e.network = { ...NETWORK_DEFAULTS, ...e.network }; }
  for (const r of allRequests(p)) normalizeRequest(r);
  return p;
}
export function normalizeRequest(r) {
  r.method ||= 'GET'; r.url ??= ''; r.headers ||= []; r.assertions ||= [];
  r.body ||= { type: 'none', text: '' }; r.body.text ??= ''; r.body.form ||= [];
  r.auth ||= { type: 'inherit' };
  r.spec ??= null;
  r.scripts = { pre: '', post: '', ...r.scripts };
  r.options = { ...DEFAULT_OPTIONS, ...r.options };
  // Older chain rules were { path } / { from: 'body.x' }, always targeting the bearer token.
  r.chain = (r.chain || []).map((c) => ('k' in c ? c : { k: String(c.path ?? c.from ?? '').replace(/^body\./, ''), v: 'bearer', on: true }));
  return r;
}

// Request kinds besides plain HTTP (renderer/app/protocols.js). r.kind is absent for HTTP.
export const kindOf = (r) => r?.kind || 'http';
const KIND_LABEL = { ws: 'WS', sse: 'SSE', graphql: 'GQL', grpc: 'gRPC' };
export const methodLabel = (r) => KIND_LABEL[kindOf(r)] || r.method;

// ---- lookups
export const project = (id) => DB.projects.find((p) => p.id === id);
export const currentProject = () => project(S.projectId);

// Tasks, logs, AWS, databases and the like work without a project too: then they belong to DB.general, which has a
// project's shape. currentPlace() is where those pages read and write; what needs requests or environments asks currentProject().
export const GENERAL = 'general';
export const emptyGeneral = () => normalizeProject({ id: GENERAL, name: 'No project' });
export const general = () => (DB.general ||= emptyGeneral());
export const currentPlace = () => currentProject() || general();
export const places = () => (DB.general ? [...DB.projects, DB.general] : DB.projects);
export const choosePlace = (p) => { S.projectId = p.id === GENERAL ? null : p.id; };
export const folder = (p, id) => p?.folders.find((f) => f.id === id);
export const allRequests = (p) => [...p.requests, ...p.folders.flatMap((f) => f.requests)];

// A request's location: { p: project, f: folder | null, r: request }.
export function findReq(id) {
  for (const p of DB.projects) {
    for (const r of p.requests) if (r.id === id) return { p, f: null, r };
    for (const f of p.folders) for (const r of f.requests) if (r.id === id) return { p, f, r };
  }
  return null;
}

// Request auth falls back to its folder's, then its project's.
export function effectiveAuth(loc) {
  return [loc.r.auth, loc.f?.auth, loc.p.auth].find((a) => a && a.type && a.type !== 'inherit') || { type: 'none' };
}

// ---- projects, folders
export function addProject(name) {
  const p = normalizeProject({ id: uid(), name, auth: { type: 'none' } });
  DB.projects.push(p);
  return p;
}

export function addFolder(p, name) {
  const f = { id: uid(), name, auth: { type: 'inherit' }, requests: [] };
  p.folders.push(f);
  return f;
}

// Deleting can remove open requests: close their tabs and, if the active one went, activate a neighbour.
function dropMissingSelection() {
  const activeIdx = S.tabs.findIndex((t) => t.id === S.req?.id);
  S.tabs = S.tabs.filter((t) => findReq(t.id));
  if (S.req && !findReq(S.req.id)) {
    const next = S.tabs[Math.min(Math.max(activeIdx, 0), S.tabs.length - 1)];
    S.req = next ? findReq(next.id).r : null;
  }
  pruneFeatures();
  rememberTabs();
}

export function deleteProject(id) { DB.projects = DB.projects.filter((p) => p.id !== id); dropMissingSelection(); }
export function deleteFolder(p, id) { p.folders = p.folders.filter((f) => f.id !== id); dropMissingSelection(); }

// ---- requests
export function newReq(fields) {
  return normalizeRequest({ id: uid(), name: NEW_REQUEST_NAME, ...fields });
}

// Adds to the folder when given, else to the project root.
export function addRequest(p, f, req = newReq()) {
  (f || p).requests.push(req);
  return req;
}

const containerOf = (loc) => loc.f || loc.p;

export function deleteRequest(id) {
  const loc = findReq(id); if (!loc) return;
  const list = containerOf(loc).requests;
  list.splice(list.indexOf(loc.r), 1);
  dropMissingSelection();
}

// Copy placed right after the original.
export function duplicateRequest(id) {
  const loc = findReq(id); if (!loc) return null;
  const copy = { ...structuredClone(loc.r), id: uid(), name: loc.r.name + ' copy' };
  const list = containerOf(loc).requests;
  list.splice(list.indexOf(loc.r) + 1, 0, copy);
  return copy;
}

// folderId '' = project root.
export function moveRequest(id, folderId) {
  const loc = findReq(id); if (!loc) return;
  const target = folderId ? folder(loc.p, folderId) : loc.p;
  if (!target || target === containerOf(loc)) return;
  const list = containerOf(loc).requests;
  list.splice(list.indexOf(loc.r), 1);
  target.requests.push(loc.r);
}

// Moves a request into a project's root or one of its folders (any project), before another request
// of that list or at its end. → true if it moved.
export function placeRequest(id, { projectId, folderId = null, beforeId = null }) {
  const loc = findReq(id), p = project(projectId);
  const target = p && (folderId ? folder(p, folderId) : p);
  if (!loc || !target || beforeId === id) return false;
  const from = containerOf(loc).requests;
  from.splice(from.indexOf(loc.r), 1);
  const at = beforeId ? target.requests.findIndex((r) => r.id === beforeId) : -1;
  target.requests.splice(at < 0 ? target.requests.length : at, 0, loc.r);
  return true;
}

// An auto-generated name ('New request' or a prefix of the URL) keeps following the URL.
export function setRequestUrl(r, url) {
  const auto = r.name === NEW_REQUEST_NAME || (r.name && r.url.startsWith(r.name));
  r.url = url;
  if (auto) r.name = url.slice(0, 60) || NEW_REQUEST_NAME;
}

// ---- environments
export const activeEnv = (p) => p?.envs?.find((e) => e.id === p.activeEnv) || null;

export function addEnv(p, name) {
  const env = { id: uid(), name, vars: [], loginUrls: [], network: { ...NETWORK_DEFAULTS } };
  p.envs.push(env);
  if (!p.activeEnv) p.activeEnv = env.id;
  return env;
}

export function deleteEnv(p, id) {
  p.envs = p.envs.filter((e) => e.id !== id);
  if (p.activeEnv === id) p.activeEnv = p.envs[0]?.id ?? null;
}

// Sets a variable in the active environment, creating a "Default" one when there is none.
// source / kind: what set it, for the variable history (varlog.js).
export function setVar(p, name, value, { source = '', kind = 'other' } = {}) {
  const env = activeEnv(p) || addEnv(p, 'Default');
  p.activeEnv = env.id;
  const row = env.vars.find((v) => v.k === name);
  recordVar({ p, env, name, before: row?.v, value, secret: !!row?.secret, source, kind });
  if (row) { row.v = value; row.on = true; } else env.vars.push({ k: name, v: value, on: true });
}

// ---- request tabs
// Each open request keeps its own UI state, so a request can be sending in one tab while you work in another.
// Tab: { id: request id,
//        editorTab: 'params' | 'headers' | … (views/request.js REQUEST_TABS), resTab: 'body' | 'headers' | 'history',
//        response, sending: in-flight send id (for Cancel) | null, unseen: a response arrived while in the background,
//        historyBase: which earlier run the History tab diffs against (index into history.js runsFor()),
//        pendingParam: Params shows an extra empty row until something is typed in it }
export const newTab = (id) => ({ id, editorTab: 'params', resTab: 'body', response: null, sending: null, unseen: false, historyBase: 1, pendingParam: false });
export const tabFor = (reqId) => S.tabs.find((t) => t.id === reqId) || null;
export const activeTab = () => (S.req ? tabFor(S.req.id) : null);

// Opens (or finds) the request's tab and makes it active. New tabs go right after the active one.
export function activateTab(reqId) {
  const loc = findReq(reqId); if (!loc) return null;
  let tab = tabFor(reqId);
  if (!tab) {
    tab = newTab(reqId);
    const at = S.tabs.indexOf(activeTab());
    S.tabs.splice(at < 0 ? S.tabs.length : at + 1, 0, tab);
  }
  tab.unseen = false;
  S.req = loc.r; S.projectId = loc.p.id;
  rememberTabs();
  return tab;
}

// Closes a tab; when it was active, the tab to its right (else left) becomes active. → the closed tab
export function closeTab(reqId) {
  const i = S.tabs.findIndex((t) => t.id === reqId); if (i < 0) return null;
  const [tab] = S.tabs.splice(i, 1);
  if (S.req?.id === reqId) {
    const next = S.tabs[Math.min(i, S.tabs.length - 1)];
    if (next) activateTab(next.id); else S.req = null;
  }
  rememberTabs();
  return tab;
}

// Open tabs survive restarts (their responses don't).
function rememberTabs() {
  DB.settings.openTabs = S.tabs.map((t) => t.id);
  DB.settings.activeTab = S.req?.id ?? null;
  saveDB();
}
export function restoreTabs() {
  S.tabs = (DB.settings.openTabs || []).filter((id) => findReq(id)).map(newTab);
  const active = tabFor(DB.settings.activeTab) || S.tabs[0];
  if (active) activateTab(active.id);
}

// The project in front, or none, is chosen again on the next start. (Its tabs alone don't say: none may be open.)
export function rememberPlace() {
  const id = currentProject()?.id ?? null, l = DB.settings.layout;
  if (l.projectId === id) return;
  l.projectId = id; if (id) l.projectUsed = { ...Object.fromEntries(Object.entries(l.projectUsed).filter(([x]) => project(x))), [id]: Date.now() };
  saveDB();
}
export function restorePlace() {
  const { projectId: id } = DB.settings.layout;
  if (id === null || project(id)) S.projectId = id;
}

// ---- feature groups (sidebar → Current work)
export const feature = (id) => DB.features.find((f) => f.id === id) || null;
export const openFeatures = () => DB.features.filter((f) => !f.done);
export const featuresWith = (reqId) => DB.features.filter((f) => f.requestIds.includes(reqId));

export function addFeature(name) {
  const f = { id: uid(), name, notes: '', branch: '', done: false, collapsed: false, createdAt: Date.now(), requestIds: [] };
  DB.features.unshift(f); // newest on top
  return f;
}

export function deleteFeature(id) { DB.features = DB.features.filter((f) => f.id !== id); }

// No duplicates; → true if it was added.
export function addToFeature(featureId, reqId) {
  const f = feature(featureId);
  if (!f || !findReq(reqId) || f.requestIds.includes(reqId)) return false;
  f.requestIds.push(reqId);
  return true;
}

export function removeFromFeature(featureId, reqId) {
  const f = feature(featureId);
  if (f) f.requestIds = f.requestIds.filter((id) => id !== reqId);
}

// Drop references to requests that no longer exist (deleted requests, folders or projects).
export function pruneFeatures() {
  for (const f of DB.features) f.requestIds = f.requestIds.filter((id) => findReq(id));
}

// ---- notes (side panel → Notes)
export const note = (id) => DB.notes.find((n) => n.id === id) || null;

export function addNote(projectId = null) {
  const n = { id: uid(), title: '', body: '', tags: [], projectId, createdAt: Date.now(), updatedAt: Date.now() };
  DB.notes.unshift(n);
  return n;
}

export function updateNote(id, fields) {
  const n = note(id); if (!n) return;
  Object.assign(n, fields, { updatedAt: Date.now() });
  // Most recently edited first.
  DB.notes = [n, ...DB.notes.filter((x) => x !== n)];
}

export function deleteNote(id) { DB.notes = DB.notes.filter((n) => n.id !== id); }

// Notes for the current project (plus unassigned ones), or all of them.
export function visibleNotes(scope, projectId) {
  return scope === 'all' ? DB.notes : DB.notes.filter((n) => !n.projectId || n.projectId === projectId);
}

