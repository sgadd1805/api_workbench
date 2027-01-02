// The parts of api-client.json (config.js) that came after the first ones: schedules, alerts, the dashboard, what the Settings check compares, to-dos
// and the app's own settings. For each: how the app's data is written in a file (…Out) and how a file changes it (apply…). No DOM.
// What a file names, such as a task or a query, is by name there and by id here.
import { DB, places, uid, LAYOUT_DEFAULTS, AI_PROMPT_DEFAULTS, CHAT_DEFAULTS, KNOWLEDGE_DEFAULTS } from './store.js';
import { SCHEDULE_DEFAULTS, scheduleProblem } from './schedules.js';
import { WATCH_DEFAULTS, watchProblem } from './watches.js';
import { AS_SHAPES, BUILT_IN, PANEL_DEFAULTS, SOURCES as PANEL_SOURCES, firstPanels } from './dashboard.js';
import { MORNING_DEFAULTS, PARTS as MORNING_PARTS } from './morning.js';
import { HISTORY_DEFAULTS } from './localhistory.js';
import { RELEASE_CHECK_DEFAULTS, releaseSetup } from './releasecheck.js';
import { SETTINGS_CHECK_DEFAULTS, SOURCES as SETTING_SOURCES, newEnvironment, settingsSetup, wordsOf } from './settingscheck.js';
import { KINDS as CLEANED, wantedLimits } from './retention.js';
import { newOption, newRepeat } from './repeat.js';
import { baseName } from './files.js';
import { isCredentialName } from '../shared/redact.js';
import { joinPath, relPath, samePath } from '../shared/paths.js';

const pick = (src, keys) => Object.fromEntries(keys.filter((k) => src?.[k] !== undefined).map((k) => [k, src[k]]));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byName = (list, name) => list.find((x) => x.name === name);
const nameOf = (list, id) => list.find((x) => x.id === id)?.name || '';
// What differs from the usual, which is all a file has to say
const unusual = (v, usual, keys = Object.keys(usual)) => Object.fromEntries(keys.filter((k) => v?.[k] !== undefined && !same(v[k], usual[k])).map((k) => [k, v[k]]));

// ---- schedules, which name what they run. The nth one here that runs something is the nth one there.
export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const targetName = (p, s) => nameOf(s.kind === 'task' ? p.tasks : p.pipelines, s.targetId);
export function scheduleOut(p, s) {
  const by = { minutes: { minutes: +s.minutes, ...(s.from && { from: s.from }), ...(s.to && { to: s.to }) }, day: { at: s.at }, days: { days: s.days.map((d) => DAYS[d]), at: s.at }, cron: { cron: s.cron } }[s.every];
  return { [s.kind]: targetName(p, s), on: s.on, every: s.every, ...by, ...(s.envId && { environment: nameOf(p.envs, s.envId) }), ifRunning: s.busy, ifMissed: s.missed, tellMe: s.notify };
}
const TIMING = ['every', 'minutes', 'from', 'to', 'days', 'at', 'cron'];
// → for each entry, the schedule it is about, or null for a new one
export function schedulesMeant(p, list) {
  const nth = new Map();
  return list.map((c) => {
    const kind = c.task ? 'task' : 'pipeline', key = `${kind}:${c[kind]}`, n = nth.get(key) || 0; nth.set(key, n + 1);
    return p.schedules.filter((s) => s.kind === kind && targetName(p, s) === c[kind])[n] || null;
  });
}
export function applySchedules(p, list, warnings, now = Date.now()) {
  schedulesMeant(p, list).forEach((old, i) => {
    const c = list[i], kind = c.task ? 'task' : 'pipeline', target = byName(kind === 'task' ? p.tasks : p.pipelines, c[kind]);
    if (!target) { warnings.push(`Schedule: no ${kind} "${c[kind]}"`); return; }
    const env = c.environment && byName(p.envs, c.environment); if (c.environment && !env) warnings.push(`Schedule of "${c[kind]}": no environment "${c.environment}"`);
    const s = { ...SCHEDULE_DEFAULTS, ...old, kind, targetId: target.id, ...Object.fromEntries(['on', ...TIMING].filter((k) => c[k] !== undefined && k !== 'days').map((k) => [k, c[k]])),
      ...(c.days && { days: c.days.map((d) => DAYS.indexOf(String(d).slice(0, 3).toLowerCase())) }), ...(c.environment !== undefined && { envId: env?.id || '' }), ...(c.ifRunning && { busy: c.ifRunning }), ...(c.ifMissed && { missed: c.ifMissed }), ...(c.tellMe && { notify: c.tellMe }) };
    const wrong = s.days.includes(-1) ? 'days are written mon, tue, wed, thu, fri, sat and sun' : scheduleProblem(s); if (wrong) warnings.push(`Schedule of "${c[kind]}": ${wrong}`);
    if (!old) p.schedules.push({ ...s, id: uid(), since: now });
    else Object.assign(old, s, (TIMING.some((k) => !same(s[k], old[k])) || (s.on && !old.on)) && { since: now }); // nothing from before the change is due
  });
}

// ---- alerts. servers: [{ id, url }] of GitLab (main/connections.js), which a file names by their address.
const plainUrl = (url) => String(url || '').trim().replace(/\/+$/, '').toLowerCase();
const serverBy = (servers, url) => servers.find((s) => plainUrl(s.url) === plainUrl(url));
export const alertOut = (w, servers = []) => ({ ...(w.kind === 'batch' ? { batch: w.queue, ...(w.name && { jobs: w.name }) } : { gitlab: servers.find((s) => s.id === w.server)?.url || w.server, project: w.path, ...(w.ref && { branch: w.ref }), ...(w.mine && { onlyMine: true }) }), ...(!w.on && { on: false }) });
const alertKey = (w) => (w.kind === 'batch' ? `batch\n${w.queue}\n${w.name}` : `gitlab\n${w.server}\n${w.path}\n${w.ref}`);
export function applyAlerts(p, list, { servers = [], count = () => {}, warnings = [], now = Date.now() } = {}) {
  for (const c of list) {
    if (!c.batch && !c.gitlab) { warnings.push('An alert without "batch" or "gitlab" was skipped'); continue; }
    const w = { ...WATCH_DEFAULTS, ...(c.batch ? { kind: 'batch', queue: String(c.batch), name: String(c.jobs ?? '') } : { kind: 'gitlab', server: serverBy(servers, c.gitlab)?.id || String(c.gitlab), path: String(c.project ?? ''), ref: String(c.branch ?? '') }) };
    const why = watchProblem(w); if (why) { warnings.push(`Alert for "${c.batch || c.project || c.gitlab}" was skipped: ${why}`); continue; }
    if (c.gitlab && !serverBy(servers, c.gitlab)) warnings.push(`Alert for "${w.path}": connect to ${c.gitlab} on the GitLab page for it to start`);
    let old = p.watches.find((x) => alertKey(x) === alertKey(w));
    if (!old) { old = { ...w, id: uid(), since: now }; p.watches.push(old); count('alerts'); }
    const on = c.on === undefined ? old.on : !!c.on; if (on && !old.on) old.since = now; old.on = on;
    if (c.onlyMine !== undefined) old.mine = !!c.onlyMine;
  }
}

// ---- the dashboard: its panels in order. A file's list replaces the one there is.
const inLogs = (p) => [...p.tasks, ...p.logSources];
const LINKS = { query: ['queryId', (p) => p.queries], log: ['sourceId', inLogs], task: ['taskId', (p) => p.tasks] };
export function panelOut(p, x) {
  const out = { show: x.source }; if (x.name) out.name = x.name; if (+x.w !== PANEL_DEFAULTS.w) out.width = +x.w;
  if (x.source === 'query') Object.assign(out, { query: nameOf(p.queries, x.queryId), as: x.as }, x.x && { x: x.x }, x.y && { y: x.y }, +x.refreshSec !== PANEL_DEFAULTS.refreshSec && { refreshSec: +x.refreshSec }, x.limitOp && { limit: { [x.limitOp]: Number(x.limit) } });
  if (x.source === 'logs' && x.sourceId) out.log = nameOf(inLogs(p), x.sourceId);
  if (x.source === 'requests' && x.folder) out.folder = nameOf(p.folders, x.folder) || x.folder;
  if (x.source === 'task') out.task = nameOf(p.tasks, x.taskId);
  return out;
}
const dashboardOut = (p) => (same(p.dashboard, firstPanels()) ? undefined : p.dashboard.map((x) => panelOut(p, x)));
function applyDashboard(p, list, warnings) {
  p.dashboard = list.flatMap((c) => {
    if (Object.hasOwn(BUILT_IN, c.show)) return [{ id: c.show, source: c.show, w: Number(c.width) || firstPanels().find((x) => x.id === c.show)?.w || 6 }];
    if (!PANEL_SOURCES.some(([v]) => v === c.show)) { warnings.push(`project.dashboard: unknown panel "${c.show}"`); return []; }
    const x = { ...PANEL_DEFAULTS, id: uid(), source: c.show, name: String(c.name ?? ''), w: Number(c.width) || PANEL_DEFAULTS.w };
    for (const [key, [own, list2]] of Object.entries(LINKS)) if (c[key]) { const at = byName(list2(p), c[key]); if (at) x[own] = at.id; else warnings.push(`project.dashboard: no ${key} "${c[key]}"`); }
    if (c.folder) { const f = byName(p.folders, c.folder); if (f) x.folder = f.id; else warnings.push(`project.dashboard: no folder "${c.folder}"`); }
    if (AS_SHAPES.includes(c.as)) x.as = c.as;
    for (const k of ['x', 'y']) if (c[k] !== undefined) x[k] = String(c[k]);
    if (c.refreshSec !== undefined) x.refreshSec = Number(c.refreshSec) || 0;
    const op = ['above', 'below'].find((k) => c.limit?.[k] !== undefined); if (op) Object.assign(x, { limitOp: op, limit: String(c.limit[op]) });
    return [x];
  }).filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i);
}

// ---- what the Settings check page compares
const CHECK_KEYS = ['service', 'table', 'nameColumn', 'valueColumn', 'where'];
function settingsCheckOut(p) {
  if (!p.settingsCheck) return undefined;
  const s = settingsSetup(p.settingsCheck), base = p.codeFolder;
  return { ...(s.codeFolder && { codeFolder: relPath(base, s.codeFolder) }), ...unusual(s, SETTINGS_CHECK_DEFAULTS, CHECK_KEYS),
    environments: s.environments.map((e) => ({ name: e.name, ...(e.profiles && { profiles: wordsOf(e.profiles) }), ...(e.databaseId && { database: nameOf(p.databases, e.databaseId) }), ...(e.file && { file: relPath(base, e.file) }) })),
    ...(!same(s.order, SETTING_SOURCES) && { order: s.order }), ...(s.hide && { hide: wordsOf(s.hide) }), ...(s.expected.length && { meantToDiffer: [...s.expected] }) };
}
function applySettingsCheck(p, c, base, warnings) {
  const s = settingsSetup(p.settingsCheck);
  for (const k of CHECK_KEYS) if (c[k] !== undefined) s[k] = String(c[k]);
  if (c.codeFolder !== undefined) s.codeFolder = c.codeFolder && joinPath(base, c.codeFolder);
  if (c.environments) s.environments = c.environments.map((e) => {
    const d = e.database && byName(p.databases, e.database); if (e.database && !d) warnings.push(`project.settingsCheck: no database "${e.database}"`);
    return newEnvironment({ id: byName(s.environments, e.name)?.id || uid(), name: String(e.name ?? ''), profiles: [].concat(e.profiles ?? []).join(', '), databaseId: d?.id || '', file: e.file ? joinPath(base, e.file) : '' });
  });
  if (c.order) s.order = c.order; if (c.hide !== undefined) s.hide = [].concat(c.hide).join(', '); if (c.meantToDiffer) s.expected = c.meantToDiffer.map(String);
  p.settingsCheck = settingsSetup(s);
}

// ---- what the Release check page goes by. In a file they are lists.
const releaseCheckOut = (p) => { const s = releaseSetup(p.releaseCheck), out = Object.fromEntries(Object.keys(RELEASE_CHECK_DEFAULTS).filter((k) => s[k]).map((k) => [k, wordsOf(s[k])])); return Object.keys(out).length ? out : undefined; };
function applyReleaseCheck(p, c) {
  const s = releaseSetup(p.releaseCheck); for (const k of Object.keys(RELEASE_CHECK_DEFAULTS)) if (c[k] !== undefined) s[k] = [].concat(c[k]).map(String).join(', ');
  p.releaseCheck = Object.values(s).some(Boolean) ? s : null;
}

// ---- tasks[].repeat: the options that a task's repeat runs compare. The first one is the task as it is, so a file has only the others.
const VARIED = ['command', 'jvmOpts', 'profile'], REPEAT_KEYS = ['times', 'order', 'onFail', 'limitMin'];
export function repeatOut(p, r) {
  const options = r.options.slice(1).map((o) => {
    const out = o.name ? { name: o.name } : {}, env = {};
    for (const v of r.vary) { const x = o.values[v.id]; if (!x) continue; if (v.kind !== 'env') out[v.kind] = x; else if (v.name && !isCredentialName(v.name)) env[v.name] = x; }
    return { ...out, ...(Object.keys(env).length && { env }) };
  });
  return { options, ...pick(r, REPEAT_KEYS), ...(r.resetId && { reset: nameOf(p.tasks, r.resetId) }), ...(r.snapshots && { snapshots: nameOf(p.dbSnapshots, r.snapshots) }) };
}
export function applyRepeats(p, list, warnings) {
  for (const { name, repeat: c } of list) {
    const t = c && byName(p.tasks, name); if (!t) continue;
    const r = t.repeat ||= newRepeat(), find = (key, all) => { const x = c[key] && byName(all, c[key]); if (c[key] && !x) warnings.push(`Task "${name}": repeat names no ${key === 'reset' ? 'task' : 'snapshot set'} "${c[key]}"`); return x?.id || ''; };
    Object.assign(r, pick(c, REPEAT_KEYS), c.reset !== undefined && { resetId: find('reset', p.tasks) }, c.snapshots !== undefined && { snapshots: find('snapshots', p.dbSnapshots) });
    if (!c.options) continue;
    const vary = [...VARIED.filter((k) => c.options.some((o) => o[k])).map((kind) => ({ id: uid(), kind, name: '' })), ...[...new Set(c.options.flatMap((o) => Object.keys(o.env || {})))].map((v) => ({ id: uid(), kind: 'env', name: v }))];
    r.vary = vary.length ? vary : newRepeat().vary;
    r.options = [r.options[0], ...c.options.map((o) => newOption({ name: String(o.name ?? ''), values: Object.fromEntries(vary.map((v) => [v.id, String((v.kind === 'env' ? o.env?.[v.name] : o[v.kind]) ?? '')]).filter(([, x]) => x)) }))];
  }
}

// ---- smaller things of a project
// local: also what is this computer's own
export function projectPartsOut(p, servers = [], local = false) {
  const t = p.storyPath.tests, tests = t?.pipeline ? { pipeline: nameOf(p.pipelines, t.pipeline) } : t?.command ? { command: t.command } : undefined, q = p.codeQueries;
  const gitlab = p.gitlab && { server: servers.find((s) => s.id === p.gitlab.server)?.url || p.gitlab.server, project: p.gitlab.path };
  const notes = local && Object.entries(p.noteDatabases).flatMap(([path, id]) => { const name = nameOf(p.databases, id); return name ? [[path, name]] : []; });
  const out = { dashboard: dashboardOut(p), noteDatabases: notes?.length ? Object.fromEntries(notes) : undefined, settingsCheck: settingsCheckOut(p), releaseCheck: releaseCheckOut(p), docsUrl: p.docsUrl || undefined, gitlab: gitlab || undefined, tests,
    springQueries: q && (q.folder || q.databaseId) ? { ...(q.folder && { folder: relPath(p.codeFolder, q.folder) }), ...(q.databaseId && { database: nameOf(p.databases, q.databaseId) }) } : undefined };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
export function applyProjectParts(p, pc, { base = '', servers = [], warnings = [] } = {}) { // after all that they name
  if (pc.dashboard) applyDashboard(p, pc.dashboard, warnings);
  for (const [path, name] of Object.entries(pc.noteDatabases || {})) {
    const d = byName(p.databases, name); if (!d) { warnings.push(`project.noteDatabases: no database "${name}"`); continue; }
    for (const x of places()) delete x.noteDatabases?.[path]; p.noteDatabases[path] = d.id; // a note has one
  }
  if (pc.settingsCheck) applySettingsCheck(p, pc.settingsCheck, base, warnings);
  if (pc.releaseCheck) applyReleaseCheck(p, pc.releaseCheck);
  if (pc.docsUrl !== undefined) p.docsUrl = String(pc.docsUrl);
  if (pc.gitlab) p.gitlab = { server: serverBy(servers, pc.gitlab.server)?.id || String(pc.gitlab.server ?? ''), path: String(pc.gitlab.project ?? '') };
  if (pc.tests) {
    const pl = pc.tests.pipeline && byName(p.pipelines, pc.tests.pipeline); if (pc.tests.pipeline && !pl) warnings.push(`project.tests: no pipeline "${pc.tests.pipeline}"`);
    if (pl || pc.tests.command !== undefined) p.storyPath.tests = pl ? { pipeline: pl.id } : { command: String(pc.tests.command) };
  }
  if (pc.springQueries) {
    const { folder, database } = pc.springQueries, d = database && byName(p.databases, database); if (database && !d) warnings.push(`project.springQueries: no database "${database}"`);
    p.codeQueries = { folder: '', databaseId: '', ...p.codeQueries, ...(folder !== undefined && { folder: folder && joinPath(base, folder) }), ...(database !== undefined && { databaseId: d?.id || '' }) };
  }
}

// ---- to-dos: one list for the whole app
export const todosOut = () => DB.todos.map((t) => ({ text: t.text, ...(t.tickets.length && { tickets: [...t.tickets] }), ...(t.done && { done: true }) }));
export function applyTodos(list, { count = () => {}, warnings = [] } = {}) {
  for (const c of list) {
    const text = String(c.text ?? '').trim(); if (!text) { warnings.push('A to-do without a text was skipped'); continue; }
    let t = DB.todos.find((x) => x.text === text);
    if (!t) { t = { id: uid(), text, done: false, tickets: [], createdAt: Date.now(), doneAt: null }; DB.todos.push(t); count('to-dos'); }
    if (c.tickets) t.tickets = [...new Set(c.tickets.map((x) => String(x).toUpperCase()))];
    if (c.done !== undefined && !!c.done !== t.done) Object.assign(t, { done: !!c.done, doneAt: c.done ? Date.now() : null });
  }
}

// ---- epics of the Story changes page, matched by name. A story is a ticket, or { repository, branch } for a branch that names none; it is in one epic at a time.
export const epicsOut = () => DB.epics.map((e) => ({ name: e.name, ...(e.rally && { rally: e.rally }), stories: e.stories.map((k) => { const [repository, branch] = k.split('\n'); return branch === undefined ? k : { repository, branch }; }) }));
export function applyEpics(list, { count = () => {}, warnings = [] } = {}) {
  for (const c of list) {
    const name = String(c.name ?? '').trim(); if (!name) { warnings.push('An epic without a name was skipped'); continue; }
    let e = byName(DB.epics, name); if (!e) { e = { id: uid(), name, rally: '', stories: [], createdAt: Date.now() }; DB.epics.push(e); count('epics'); }
    if (c.rally !== undefined) e.rally = String(c.rally);
    if (!Array.isArray(c.stories)) continue;
    e.stories = [...new Set(c.stories.map((s) => (isObject(s) ? `${s.repository}\n${s.branch}` : String(s).toUpperCase())))];
    for (const x of DB.epics) if (x !== e) x.stories = x.stories.filter((k) => !e.stories.includes(k));
  }
}

// ---- the app's own settings. Not here, as only a person turns them on, in the app: Claude chat, keeping sessions for the Knowledge page, other devices
// using the proxy, the MCP server, updates by itself, the VS Code page, and storing secrets without encryption.
const PROXY_KEYS = ['port', 'decryptHttps', 'insecureUpstream', 'toHistory', 'breakpoints'], PROXY_DEFAULTS = { port: 8899, decryptHttps: false, insecureUpstream: false, toHistory: true, breakpoints: '' };
const OTEL_DEFAULTS = { autoStart: false, httpPort: 4318, grpcPort: 4317 };
// Automatic cleanup: what stays of each kind. A limit that isn't there is none. They wait on the Stored data page (retention.js), since nothing is deleted before its list was seen.
const isLimit = (v) => Number.isInteger(v) && v >= 1 && v <= 100000, LIMITS = ['last', 'days'];
const cleanupOut = (s) => { const l = wantedLimits(s); return Object.fromEntries(CLEANED.filter(([k]) => l[k]).map(([k]) => [k, Object.fromEntries(LIMITS.filter((x) => l[k][x]).map((x) => [x, l[k][x]]))])); };
function applyCleanup(s, c, warnings) {
  const was = wantedLimits(s), next = {};
  for (const [k] of CLEANED) {
    if (!isObject(c[k])) continue;
    const bad = LIMITS.filter((x) => (c[k][x] ?? null) !== null && !isLimit(c[k][x])); // a limit that can't be read isn't "no limit", nor the other way round
    if (bad.length) { warnings.push(`settings.cleanup.${k}: ${bad.join(' and ')} must be a whole number from 1`); continue; }
    next[k] = Object.fromEntries(LIMITS.map((x) => [x, c[k][x] ?? null]));
  }
  if (Object.keys(next).some((k) => !same(was[k], next[k]))) { s.cleanup = { ...s.cleanup, ...next }; warnings.push(CLEANUP_WAITS); }
}
export const CLEANUP_WAITS = 'The limits of automatic cleanup count once you have seen what they would delete, under Settings → Stored data';

const LAYOUT_KEYS = ['split', 'sideOpen', 'session', 'projectOrder'], BAR = { order: 'barOrder', hidden: 'barHidden', pinned: 'barPins' };
export const CHAT_KEYS = ['profile', 'region', 'address', 'model', 'caFile', 'filesDir'];
const WHISPER_KEYS = ['kind', 'program', 'model', 'url', 'language'], RALLY_PAGE = ['fields', 'top', 'left', 'right', 'hidden', 'extra'];
const MARKDOWN_MODES = ['live', 'source', 'read'];
// A name in the file ↔ a setting that is a single value: [the setting, what it is when nothing was chosen, how it is read]
const text = (v) => String(v ?? ''), yes = (v) => !!v;
const FILES = { autoSave: ['autoSave', false, yes], scrollSpeed: ['scrollSpeed', 2, Number], markdown: ['mdMode', 'live', (v) => (MARKDOWN_MODES.includes(v) ? v : 'live')] };

const PLAN = { format: '', useFormat: false, name: '{{id}} test plan' }, MEETING = { device: '', microphone: true, computer: true };
const planOut = (s) => { const t = s.testPlan || {}; return unusual({ folder: s.vaultFolders?.testplan, format: t.format, useFormat: t.like, name: t.name }, { folder: '', ...PLAN }); };
const meetingOut = (a) => unusual({ device: a?.micId, microphone: a?.meetMic, computer: a?.meetComputer }, MEETING);

export function settingsOut(s = DB.settings, servers = []) {
  const l = { ...LAYOUT_DEFAULTS, ...s.layout }, r = s.rally, w = s.audio?.whisper;
  const single = (map) => Object.fromEntries(Object.entries(map).map(([k, [own, usual]]) => [k, s[own] ?? usual]));
  const bar = Object.fromEntries(Object.entries(BAR).filter(([, own]) => l[own]?.length).map(([k, own]) => [k, [...l[own]]]));
  const some = (o) => (o && Object.keys(o).length ? o : undefined);
  const out = {
    theme: s.theme, zoom: s.zoom, editorWrap: !!s.editorWrap, layout: pick(l, LAYOUT_KEYS), leftBar: some(bar), statusBar: { performance: s.perf?.bar !== false },
    mavenSettings: s.mavenSettings || undefined, jdkHome: s.jdkHome || undefined, terminal: s.termShell ? { shell: s.termShell } : undefined,
    localHistory: pick({ ...HISTORY_DEFAULTS, ...s.localHistory }, ['on', 'days']), files: single(FILES),
    cleanup: some(cleanupOut(s)),
    morning: pick({ ...MORNING_DEFAULTS, ...s.morning }, ['auto', 'since', 'every', 'hidden']),
    projectCommands: s.commandsAll ? { everyProject: true } : undefined, copyFolders: s.copyFolders?.length ? [...s.copyFolders] : undefined,
    vaults: s.vaults?.length ? s.vaults.map((v) => (v.name === baseName(v.path) ? v.path : { path: v.path, name: v.name })) : undefined,
    rally: r ? some({ ...pick(r, ['workspace', 'team']), ...(r.mine !== undefined && { mine: r.mine }), ...(r.page && { ticketPage: pick(r.page, RALLY_PAGE) }) }) : undefined,
    servers: servers.length ? servers.map((x) => ({ type: x.kind, url: x.url, ...(x.caFile && { caFile: x.caFile }), ...(x.proxy && { proxy: withoutLogin(x.proxy) }) })) : undefined,
    audio: some({ ...(s.audio?.baud && s.audio.baud !== 'fast' && { baud: s.audio.baud }), ...(s.audio?.device && { device: s.audio.device }), ...(some(meetingOut(s.audio)) && { meetings: meetingOut(s.audio) }), ...(w && some(unusual(w, { kind: '', program: '', model: '', url: '', language: '' }, WHISPER_KEYS)) && { whisper: unusual(w, { kind: '', program: '', model: '', url: '', language: '' }, WHISPER_KEYS) }) }),
    testPlan: some(planOut(s)), meetingNotes: s.vaultFolders?.meeting !== undefined ? { folder: s.vaultFolders.meeting } : undefined, coverage: some({ ...s.coverage }), swaggerDocs: s.apiDocs?.length ? s.apiDocs.map((d) => d.source.location) : undefined,
    localAws: some(unusual(s.localAws, { floci: '', python: '' })), chat: some(unusual(s.chat, CHAT_DEFAULTS, CHAT_KEYS)), knowledge: s.knowledge?.leaveOut?.length ? { leaveOut: [...s.knowledge.leaveOut] } : undefined,
    otel: s.otel && pick(s.otel, Object.keys(OTEL_DEFAULTS)), proxy: s.proxy && pick(s.proxy, PROXY_KEYS), aiPrompt: { ...AI_PROMPT_DEFAULTS, ...s.aiPrompt },
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
// A proxy's address may hold a name and password
export const withoutLogin = (url) => String(url).replace(/^([a-z]+:\/\/)?[^/@]*@/i, '$1');

// docs: gets the addresses of API documents that have to be read first
export function applySettings(c, { warnings = [], docs = [] } = {}) {
  const s = DB.settings, part = (v) => isObject(v);
  if (c.theme) s.theme = c.theme;
  if (c.zoom !== undefined) s.zoom = Math.min(1.6, Math.max(0.7, Number(c.zoom) || 1));
  if (c.editorWrap !== undefined) s.editorWrap = !!c.editorWrap;
  if (part(c.layout)) s.layout = { ...LAYOUT_DEFAULTS, ...s.layout, ...pick(c.layout, LAYOUT_KEYS) };
  if (part(c.leftBar)) s.layout = { ...LAYOUT_DEFAULTS, ...s.layout, ...Object.fromEntries(Object.entries(BAR).filter(([k]) => Array.isArray(c.leftBar[k])).map(([k, own]) => [own, k === 'order' && !c.leftBar[k].length ? null : c.leftBar[k].map(String)])) };
  if (c.statusBar?.performance !== undefined) s.perf = { ...s.perf, bar: !!c.statusBar.performance };
  for (const k of ['mavenSettings', 'jdkHome']) if (c[k] !== undefined) s[k] = text(c[k]);
  if (c.terminal?.shell !== undefined) s.termShell = text(c.terminal.shell);
  if (part(c.localHistory)) s.localHistory = { ...HISTORY_DEFAULTS, ...s.localHistory, ...(c.localHistory.on !== undefined && { on: !!c.localHistory.on }), ...(Number(c.localHistory.days) > 0 && { days: Number(c.localHistory.days) }) };
  if (part(c.cleanup)) applyCleanup(s, c.cleanup, warnings);
  if (part(c.files)) for (const [k, [own, , read]] of Object.entries(FILES)) if (c.files[k] !== undefined) s[own] = read(c.files[k]);
  if (part(c.morning)) s.morning = { ...MORNING_DEFAULTS, ...s.morning, ...pick(c.morning, ['auto', 'since', 'every']), ...(Array.isArray(c.morning.hidden) && { hidden: c.morning.hidden.filter((x) => MORNING_PARTS.some(([id]) => id === x)) }) };
  if (c.projectCommands?.everyProject !== undefined) s.commandsAll = !!c.projectCommands.everyProject;
  if (Array.isArray(c.copyFolders)) s.copyFolders = c.copyFolders.map(String).filter(Boolean);
  if (Array.isArray(c.vaults)) {
    s.vaults = c.vaults.map((v) => (isObject(v) ? { path: text(v.path), name: text(v.name) || baseName(text(v.path)) } : { path: text(v), name: baseName(text(v)) })).filter((v, i, all) => v.path && all.findIndex((x) => samePath(x.path, v.path)) === i);
    if (!s.vaults.some((v) => v.path === s.vault)) s.vault = s.vaults[0]?.path || '';
  }
  if (part(c.rally)) s.rally = { ...s.rally, ...pick(c.rally, ['workspace', 'team']), ...(c.rally.mine !== undefined && { mine: !!c.rally.mine }), ...(part(c.rally.ticketPage) && { page: pick(c.rally.ticketPage, RALLY_PAGE) }) };
  if (part(c.audio)) s.audio = { device: '', baud: 'fast', ...s.audio, ...pick(c.audio, ['device', 'baud']), ...(c.audio.baud !== undefined && { baudSet: true }), ...(part(c.audio.whisper) && { whisper: { ...s.audio?.whisper, ...pick(c.audio.whisper, WHISPER_KEYS) } }) };
  if (part(c.audio?.meetings)) { const m = c.audio.meetings; Object.assign(s.audio, { ...(m.device !== undefined && { micId: text(m.device) }), ...(m.microphone !== undefined && { meetMic: !!m.microphone }), ...(m.computer !== undefined && { meetComputer: !!m.computer }) }); }
  if (part(c.testPlan)) {
    const t = c.testPlan; s.testPlan = { format: '', like: false, name: PLAN.name, ...s.testPlan, ...(t.format !== undefined && { format: text(t.format) }), ...(t.useFormat !== undefined && { like: !!t.useFormat }), ...(t.name !== undefined && { name: text(t.name) || PLAN.name }) };
    if (t.folder !== undefined) s.vaultFolders = { ...s.vaultFolders, testplan: text(t.folder) };
  }
  if (c.meetingNotes?.folder !== undefined) s.vaultFolders = { ...s.vaultFolders, meeting: text(c.meetingNotes.folder) };
  if (part(c.coverage)) s.coverage = { ...s.coverage, ...Object.fromEntries(Object.entries(c.coverage).filter(([, v]) => text(v).trim()).map(([k, v]) => [k, text(v).trim()])) };
  if (Array.isArray(c.swaggerDocs)) {
    const want = [...new Set(c.swaggerDocs.map(String).filter(Boolean))], have = s.apiDocs || [];
    s.apiDocs = have.filter((d) => want.includes(d.source.location)); docs.push(...want.filter((l) => !have.some((d) => d.source.location === l)));
  }
  if (part(c.localAws)) s.localAws = { floci: '', python: '', ...s.localAws, ...pick(c.localAws, ['floci', 'python']) };
  if (part(c.chat)) {
    const next = { ...CHAT_DEFAULTS, ...s.chat, ...Object.fromEntries(CHAT_KEYS.filter((k) => c.chat[k] !== undefined).map((k) => [k, text(c.chat[k])])) };
    if (!same(next, { ...CHAT_DEFAULTS, ...s.chat }) && next.on) { next.on = false; warnings.push('Claude chat was turned off, as its connection changed: check it and turn it on again'); }
    s.chat = next;
  }
  if (Array.isArray(c.knowledge?.leaveOut)) s.knowledge = { ...KNOWLEDGE_DEFAULTS, ...s.knowledge, leaveOut: c.knowledge.leaveOut.map(String) };
  if (part(c.otel)) s.otel = { ...OTEL_DEFAULTS, ...s.otel, ...pick(c.otel, Object.keys(OTEL_DEFAULTS)) };
  if (part(c.proxy)) s.proxy = { ...PROXY_DEFAULTS, ...s.proxy, ...pick(c.proxy, PROXY_KEYS), ...(Array.isArray(c.proxy.breakpoints) && { breakpoints: c.proxy.breakpoints.join('\n') }) };
  if (part(c.aiPrompt)) s.aiPrompt = { ...AI_PROMPT_DEFAULTS, ...s.aiPrompt, ...pick(c.aiPrompt, Object.keys(AI_PROMPT_DEFAULTS)) };
}

// What in the new parts starts programs by itself, or decides which program runs, which sign-in is used or where something is sent. diff: config.js riskyChanges'
export function riskyParts(cfg, p, diff) {
  const s = DB.settings, c = cfg.settings || {}, app = (what, field, before, after) => diff('App settings', what, field, before, after);
  const meant = p ? schedulesMeant(p, cfg.schedules || []) : [];
  (cfg.schedules || []).forEach((x, i) => diff('Schedule', x.task || x.pipeline || '', 'runs by itself', meant[i] && scheduleOut(p, meant[i]), { ...(meant[i] && scheduleOut(p, meant[i])), ...x }));
  for (const c of cfg.tasks || []) if (c.repeat?.options) { const t = p?.tasks.find((x) => x.name === c.name); diff('Task', c.name || '', 'repeat options', t?.repeat ? repeatOut(p, t.repeat).options : '', c.repeat.options); }
  const tests = cfg.project?.tests; if (tests?.command !== undefined) diff('Project', p?.name || cfg.project.name || '', 'test command', p?.storyPath.tests?.command, tests.command);
  for (const [k, what] of [['caFile', 'CA file'], ['proxy', 'proxy'], ['filesDir', 'sign-in files']]) if (cfg.project?.aws?.[k] !== undefined) diff('Project', p?.name || cfg.project.name || '', `AWS ${what}`, p?.aws[k], cfg.project.aws[k]);
  if (cfg.project?.aws?.signIn !== undefined) diff('Project', p?.name || cfg.project.name || '', 'AWS sign-in', p?.aws.source, cfg.project.aws.signIn);
  for (const [folder, command] of Object.entries(c.coverage || {})) app(`Test coverage of ${folder}`, 'command', s.coverage?.[folder] || '', command);
  for (const k of ['mavenSettings', 'jdkHome']) if (c[k] !== undefined) app(k === 'jdkHome' ? 'JDK' : 'Maven', k, s[k] || '', c[k]);
  for (const k of ['program', 'url']) if (c.audio?.whisper?.[k] !== undefined) app('Whisper', k, s.audio?.whisper?.[k] || '', c.audio.whisper[k]);
  for (const k of ['floci', 'python']) if (c.localAws?.[k] !== undefined) app('Local AWS', k, s.localAws?.[k] || '', c.localAws[k]);
  for (const k of ['profile', 'region', 'address', 'caFile', 'filesDir']) if (c.chat?.[k] !== undefined) app('Claude chat', k, s.chat?.[k] || '', c.chat[k]);
  if (c.knowledge?.leaveOut) app('Knowledge', 'folders left out', s.knowledge?.leaveOut || [], c.knowledge.leaveOut);
}
