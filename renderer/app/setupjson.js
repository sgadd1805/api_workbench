// The Setup as JSON page: the setup of a project, of no project, or of the app itself as one text in the form of api-client.json (config.js), and
// what an edited text would change. No DOM: views/setupjson.js draws it, actions/setupjson.js does the work.
//
// Unlike applying a file, taking something out of the text removes it. Both texts, the one that was shown and the edited one, are applied to an
// empty project, and what differs between the two results is then made in the real one (shared/merge.js). So what a text can't say, such as a
// password, the value of a secret variable or a request's history, stays as it is.
import { applyConfig, exportApp, exportConfig, linkOperations } from './config.js';
import { CHAT_KEYS, CLEANUP_WAITS, scheduleOut, targetName, withoutLogin } from './configparts.js';
import { stepFields, labelOf as known, showValue, mapText, MONO, RUNS_TEXT } from './setup.js';
import { DB, GENERAL, places, normalizeDB, normalizeProject, allRequests, general, project } from './store.js';
import { settleLimits, wantedLimits } from './retention.js';
import { nextTimes, scheduleProblem, timeText } from './schedules.js';
import { mergeDB, updateInPlace, same } from '../shared/merge.js';
import { joinPath, relPath, samePath } from '../shared/paths.js';

export const APP = 'app';
const clone = (v) => structuredClone(v), isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const placeOf = (id) => (id === GENERAL ? general() : project(id));
export const scopeName = (id) => (id === APP ? 'the app\'s settings' : id === GENERAL ? 'no project' : project(id)?.name || '');

// ---- the data a text is about: { project, features, notes } or { settings, notes, todos }, and the token sources
function stateOf(id) {
  if (id === APP) return clone({ settings: { ...DB.settings, ...(Object.keys(wantedLimits()).length && { cleanup: wantedLimits() }) }, tokenSources: DB.tokenSources, notes: DB.notes.filter((n) => !n.projectId), todos: DB.todos, epics: DB.epics });
  const p = placeOf(id), ids = new Set(allRequests(p).map((r) => r.id));
  return clone({ project: p, tokenSources: DB.tokenSources, notes: id === GENERAL ? [] : DB.notes.filter((n) => n.projectId === id), features: DB.features.filter((f) => f.requestIds.some((x) => ids.has(x))) });
}
// Runs fn while the app's data is `state` and nothing else. Nothing may wait in fn.
function within(state, fn) {
  const real = { ...DB };
  const p = state.project, set = { projects: p && p.id !== GENERAL ? [p] : [], general: p?.id === GENERAL ? p : undefined, features: state.features || [], notes: state.notes, todos: state.todos || [], epics: state.epics || [], tokenSources: state.tokenSources, settings: state.settings || real.settings };
  Object.assign(DB, set);
  try { const out = fn(); for (const k of Object.keys(state)) if (k !== 'project') state[k] = DB[k]; return out; } finally { for (const k of Object.keys(DB)) if (!Object.hasOwn(real, k)) delete DB[k]; Object.assign(DB, real); }
}
const cfgOf = (state, servers) => within(state, () => {
  if (state.settings) return exportApp({ servers }).config;
  const { config } = exportConfig(state.project, { servers, local: true }); delete config.tokenSources; // they are the app's: a file has the ones its project uses
  if (state.project.id === GENERAL) delete config.project.name;
  return config;
});
export const setupCfg = (id, servers = []) => cfgOf(stateOf(id), servers);
// What fits on a line is on one, but each thing in a list has its own.
function written(v, pad, room) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  const list = Array.isArray(v), parts = list ? v.map((x) => ['', x]) : Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [`${JSON.stringify(k)}: `, x]), [a, b] = list ? '[]' : '{}'; if (!parts.length) return a + b;
  const lines = parts.map(([k, x]) => k + written(x, `${pad}  `, 98 - pad.length - k.length)), one = list ? `[${lines.join(', ')}]` : `{ ${lines.join(', ')} }`;
  return pad.length > 1 && one.length <= room && !one.includes('\n') && !(list && v.some(isObject)) ? one : `${a}\n${lines.map((x) => `${pad}  ${x}`).join(',\n')}\n${pad}${b}`;
}
export const textOf = (cfg) => `${written(cfg, '', 0)}\n`;
// What a file holds on top of what there is, as applying it would leave it → { cfg, warnings }
export function withFile(id, file, servers = []) {
  const state = stateOf(id), { accounts: _a, ...cfg } = file, warnings = within(state, () => {
    if (id === APP) { const res = applyConfig({ version: 1, settings: {}, ...Object.fromEntries(['settings', 'todos', 'epics', 'tokenSources', 'notes'].filter((k) => cfg[k]).map((k) => [k, k === 'notes' ? cfg.notes.filter((n) => n.global) : cfg[k]])) }, { servers }); return res.warnings; }
    const { settings: _s, todos: _t, epics: _e, ...own } = cfg; return applyConfig(own, { project: state.project, adoptCodeFolder: false, codeFolder: state.project.codeFolder, servers }).warnings;
  });
  const out = cfgOf(state, servers), more = (file.settings?.servers || []).filter((x) => id === APP && !servers.some((s) => s.url === x.url)); if (more.length) out.settings.servers = [...(out.settings.servers || []), ...more];
  const docs = id === APP ? (file.settings?.swaggerDocs || []).filter((l) => !out.settings.swaggerDocs?.includes(l)) : []; if (docs.length) out.settings.swaggerDocs = [...(out.settings.swaggerDocs || []), ...docs];
  if (file.specs && id !== APP) out.specs = [...new Set([...(out.specs || []), ...file.specs])];
  return { cfg: out, warnings };
}

// ---- a text applied to an empty place
function applied(now, cfg, known, { servers, analysisOf }) {
  const p = now.project, state = clone({ tokenSources: now.settings ? [] : now.tokenSources, notes: [], ...(now.settings ? { settings: { apiDocs: now.settings.apiDocs || [] }, todos: [], epics: [] } : { features: [], project: null }) }); let specs = [], docs = [], warnings = [], codeFolder = '';
  cfg = clone(cfg);
  if (p) {
    // A limit that the text doesn't mention is no limit, except for something new.
    for (const t of cfg.tasks || []) if (known.tasks.has(t.name)) t.onlyListed ??= false;
    for (const pl of cfg.pipelines || []) if (known.pipelines.has(pl.name)) for (const s of pl.steps || []) if (['script', 'tests'].includes(s.type)) s.onlyListed ??= false;
    codeFolder = String(cfg.project?.codeFolder ?? '');
    state.project = normalizeProject({ id: p.id, name: p.id === GENERAL ? p.name : String(cfg.project?.name || p.name), codeFolder, specs: clone(p.specs) });
  }
  within(state, () => {
    if (state.settings) normalizeDB(DB);
    const { accounts: _a, ...rest } = cfg;
    if (!p) { const r = applyConfig({ version: 1, ...rest, settings: { swaggerDocs: [], ...rest.settings } }, { servers }); ({ warnings, docs } = r); return; }
    const { settings: _s, todos: _t, epics: _e, ...own } = rest, r = applyConfig(own, { project: state.project, adoptCodeFolder: false, codeFolder, servers });
    warnings = r.warnings; specs = r.specs; if (r.links.length) warnings.push(...linkOperations(state.project, r.links, analysisOf).filter(() => !specs.length));
  });
  if (p) { const listed = new Set((cfg.specs || []).map((s) => joinPath(codeFolder, typeof s === 'string' ? s : s.location))); state.project.specs = state.project.specs.filter((s) => [...listed].some((l) => samePath(l, s.source.location))); }
  return { state, warnings, specs, docs, cfg };
}

// ---- telling which thing in one result is which in another
const TIMES = ['savedAt', 'createdAt', 'updatedAt', 'since', 'doneAt'];
const keyOf = (x) => x.name || x.title || x.text || x.job || '';
function namesIn(v, out = new Map()) { if (Array.isArray(v)) v.forEach((x) => namesIn(x, out)); else if (isObject(v)) { if (typeof v.id === 'string' && keyOf(v)) out.set(v.id, `\u0000${keyOf(v)}`); Object.values(v).forEach((x) => namesIn(x, out)); } return out; }
// A thing's content, with the names of what it refers to instead of their ids
const contentOf = (v, names, without = []) => JSON.stringify(v, function (k, x) { return k === 'id' || TIMES.includes(k) || (this === v && without.includes(k)) ? undefined : typeof x === 'string' && names.has(x) ? names.get(x) : x; });
function pairs(from, to, nf, nt) {
  const left = new Set(from), free = new Set(to), out = [];
  const match = (key, other) => { const by = new Map(); for (const t of free) { const k = other(t); if (k) by.set(k, [...(by.get(k) || []), t]); } for (const f of left) { const t = by.get(key(f))?.shift(); if (t) { out.push([f, t]); left.delete(f); free.delete(t); } } };
  match(keyOf, keyOf);
  match((x) => contentOf(x, nf), (x) => contentOf(x, nt));
  match((x) => keyOf(x) && contentOf(x, nf, ['name', 'title', 'text', 'job']), (x) => keyOf(x) && contentOf(x, nt, ['name', 'title', 'text', 'job'])); // only its name differs
  for (const f of left) { const t = to[from.indexOf(f)]; if (free.has(t) && !keyOf(f) && !keyOf(t)) { out.push([f, t]); free.delete(t); } }
  return out;
}
// from's things get the ids and times of the same ones in `to`
function align(from, to) {
  const ids = new Map(), nf = namesIn(from), nt = namesIn(to);
  const walk = (a, b) => {
    if (Array.isArray(a) && Array.isArray(b)) { const own = (l) => l.filter((x) => typeof x?.id === 'string'); for (const [x, y] of pairs(own(a), own(b), nf, nt)) { ids.set(x.id, y.id); walk(x, y); } } else if (isObject(a) && isObject(b)) {
      for (const k of Object.keys(a)) if (TIMES.includes(k)) { if (b[k] !== undefined) a[k] = b[k]; } else walk(a[k], b[k]);
    }
  };
  walk(from, to);
  // A request in another folder is still that request.
  if (from.project && to.project) { const all = allRequests(to.project), had = new Set([...ids.values()]); for (const r of allRequests(from.project)) if (!ids.has(r.id)) { const l = all.filter((x) => x.name === r.name && !had.has(x.id)); if (l.length === 1) { ids.set(r.id, l[0].id); had.add(l[0].id); walk(r, l[0]); } } }
  const put = (v) => (typeof v === 'string' ? ids.get(v) ?? v : Array.isArray(v) ? v.map(put) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [ids.get(k) ?? k, put(x)])) : v); // ids are names in some, such as a repeat's values
  return put(from);
}

// What is in `before` and not in `after` any more goes from `now`, also when `now` knows more of it.
const idOf = (x) => (isObject(x) ? x.id ?? x.k : undefined);
function takeOut(now, before, after) {
  if (Array.isArray(now) && Array.isArray(before) && Array.isArray(after)) {
    const was = new Map(before.map((x) => [idOf(x), x])), is = new Map(after.map((x) => [idOf(x), x]));
    return now.filter((x) => idOf(x) === undefined || !was.has(idOf(x)) || is.has(idOf(x))).map((x) => (idOf(x) === undefined ? x : takeOut(x, was.get(idOf(x)), is.get(idOf(x)))));
  }
  return isObject(now) && isObject(before) && isObject(after) ? Object.fromEntries(Object.entries(now).map(([k, v]) => [k, takeOut(v, before[k], after[k])])) : now;
}
function moveRequests(state, after) {
  const placed = new Map([after, ...after.folders].flatMap((c) => c.requests.map((r) => [r.id, c === after ? '' : c.id])));
  for (const c of [state, ...state.folders]) for (const r of [...c.requests]) {
    const to = placed.get(r.id), own = c === state ? '' : c.id; if (to === undefined || to === own) continue;
    let into = to ? state.folders.find((f) => f.id === to) : state; if (!into) { into = { ...clone(after.folders.find((f) => f.id === to)), requests: [] }; state.folders.push(into); }
    c.requests.splice(c.requests.indexOf(r), 1); into.requests.push(r);
  }
}

// ---- what the texts hold, one entry each: key → { section, name, entry, folder }
const SECTIONS = { environments: 'environment', folders: 'folder', requests: 'request', features: 'feature group', epics: 'epic', specs: 'API spec', fakeServices: 'fake service', fakeScenarios: 'fake scenario', databases: 'database connection', queries: 'query', preflights: 'preflight check', dbSnapshots: 'snapshot set', changelogs: 'Liquibase changelog', schemaComparisons: 'schema comparison', permissionChecks: 'permissions check', tasks: 'task', logSources: 'log source', pipelines: 'pipeline', schedules: 'schedule', alerts: 'alert', tokenSources: 'token source', notes: 'note', todos: 'to-do', servers: 'server' };
const nameIn = (section, x) => String({ specs: () => (typeof x === 'string' ? x : x.location), schedules: () => x.task || x.pipeline, alerts: () => (x.batch ? `${x.jobs || 'every job'} in ${x.batch}` : `${x.project}${x.branch ? `, ${x.branch}` : ''}`), notes: () => x.title, todos: () => x.text, servers: () => x.url }[section]?.() ?? x?.name ?? '');
export function entriesOf(cfg) {
  const out = new Map(), twice = [];
  const add = (section, entry, folder = '') => { const name = nameIn(section, entry); let key = `${section}\n${folder}\n${name}`, n = 1; if (out.has(key)) { twice.push(out.get(key)); while (out.has(`${key}\n${n}`)) n++; key += `\n${n}`; } out.set(key, { section, name, folder, entry }); };
  for (const one of ['project', 'settings']) if (cfg[one]) { const { servers, ...entry } = cfg[one]; out.set(one, { section: one, name: '', folder: '', entry }); if (one === 'settings') for (const x of servers || []) add('servers', x); }
  for (const section of Object.keys(SECTIONS)) for (const x of cfg[section] || []) {
    if (section !== 'folders') { add(section, x); continue; }
    const { requests = [], ...rest } = x; add('folders', rest); for (const r of requests) add('requests', r, x.name);
  }
  return { entries: out, twice: twice.filter((x) => !['schedules', 'todos'].includes(x.section)) };
}
function fromEntries(entries) {
  const cfg = { version: 1 };
  for (const { section, entry, folder } of entries.values()) {
    if (section === 'project' || section === 'settings') cfg[section] = clone(entry);
    else if (section === 'servers') ((cfg.settings ||= {}).servers ||= []).push(entry);
    else if (section === 'requests' && folder) { let f = (cfg.folders ||= []).find((x) => x.name === folder); if (!f) cfg.folders.push(f = { name: folder }); (f.requests ||= []).push(entry); }
    else if (section === 'folders') { const f = (cfg.folders ||= []).find((x) => x.name === entry.name); if (f) Object.assign(f, entry); else cfg.folders.push({ ...clone(entry), requests: [] }); }
    else (cfg[section] ||= []).push(entry);
  }
  return cfg;
}

// ---- what differs, in words
const MAPS = ['coverage', 'noteDatabases', 'variables', 'loginUrls', 'headers', 'env', 'extract'];
const OWN_LABELS = { url: 'Address', gitlab: 'GitLab server', batch: 'AWS Batch queue', jdkHome: 'JDK folder', docsUrl: 'Docs address', cleanup: 'Automatic cleanup', testPlan: 'Test plan', meetingNotes: 'Meeting notes', meetings: 'Recorded meetings', coverage: 'Test coverage', swaggerDocs: 'Documents in the Swagger viewer', noteDatabases: 'Database of a note', signIn: 'Sign-in', runs: 'Recorded runs', pipelines: 'Pipeline runs', snapshots: 'Database snapshots', aws: 'AWS', otel: 'OpenTelemetry', localAws: 'Local AWS', aiPrompt: 'What Claude is sent', on: 'On' }, IN_APP = { profile: 'AWS profile' };
function fieldsOf(section, a, b, states) {
  const whole = section === 'settings' || section === 'project', labelOf = (k) => (whole && IN_APP[k]) || OWN_LABELS[k] || known(k), part = (k) => (/^[A-Z]{2}/.test(labelOf(k)) ? labelOf(k) : labelOf(k).toLowerCase());
  const out = [], put = (label, x, y, mono) => { if (x !== y) out.push({ label, before: x, after: y, mono }); };
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const [x, y] = [a?.[k], b?.[k]]; if (same(x, y)) continue;
    if (section === 'pipelines' && k === 'steps') { out.push(...stepFields(states.before, states.after, a, b || { name: '', steps: [] })); continue; }
    if ((isObject(x) || isObject(y)) && (MAPS.includes(k) || whole)) { for (const n of new Set([...Object.keys(x || {}), ...Object.keys(y || {})])) if (!same(x?.[n], y?.[n])) put(`${labelOf(k)}: ${MAPS.includes(k) ? n : part(n)}`, ...(MAPS.includes(k) ? [mapText(x?.[n]), mapText(y?.[n])] : [showValue(n, x?.[n]), showValue(n, y?.[n])]), true); continue; }
    put(labelOf(k), showValue(k, x), showValue(k, y), MONO.has(k) || isObject(x) || isObject(y) || Array.isArray(x) || Array.isArray(y));
  }
  return out;
}
const CERTS = (e) => e?.network?.insecure, SCRIPTS = (e) => JSON.stringify(e?.scripts || null);
function warnOf(section, a, b, gone) {
  const out = [], changed = (k) => b && b[k] !== undefined && !same(a?.[k], b[k]);
  if (!b) return section === 'servers' ? 'Its token is forgotten, which Undo can\'t bring back.' : ['databases', 'environments'].includes(section) ? 'What was entered for it in the app, such as a password, goes too.' : '';
  if (section === 'tasks' && ['command', 'cwd', 'env', 'javaHome', 'jvmOpts', 'mavenSettings', 'repeat'].some(changed)) out.push(RUNS_TEXT.tasks);
  if (section === 'databases' && changed('passwordCommand')) out.push(RUNS_TEXT.databases);
  if (section === 'logSources' && b.type !== 'file' && !same(a, b)) out.push(RUNS_TEXT.logSources);
  if (section === 'pipelines' && changed('steps') && b.steps.some((s) => ['script', 'tests', 'task'].includes(s.type))) out.push('Its steps run on your computer each time the pipeline runs.');
  if (['requests', 'project'].includes(section) && b.scripts && SCRIPTS(a) !== SCRIPTS(b)) out.push('Its scripts run on your computer with each send, and can read your variables.');
  if (section === 'schedules' && b.on !== false) out.push('Starts by itself while the app or VS Code is open.');
  if (section === 'environments' && CERTS(b) && !CERTS(a)) out.push('Certificates aren\'t checked any more, so someone on the way could read what is sent.');
  if (section === 'settings' && changed('coverage')) out.push('The command runs on your computer when you run the tests with coverage.');
  if (section === 'settings' && changed('cleanup')) out.push(`${CLEANUP_WAITS}.`);
  if (section === 'servers' && !a) out.push('Enter its token on its page in the app.');
  if (gone) out.push('It points somewhere else, so its saved password is forgotten and you enter it again.');
  return out.join(' ');
}

// What the edited text would change → { items: [{ key, section, name, what, fields, warn }], problems: [text], warnings: [text], specs, servers: { add, change, remove }, state, now, cfg }
// edited: the text as an object. off: keys of items that are left out. analysisOf: as config.js linkOperations
export function planText(id, shown, edited, { servers = [], off = [], analysisOf = () => null, at = Date.now() } = {}) {
  const now = stateOf(id), none = { items: [], warnings: [], specs: [], docs: [], servers: { add: [], change: [], remove: [] } };
  const wrong = Object.keys(edited).filter((k) => !['$schema', 'version', ...(id === APP ? ['settings', 'todos', 'epics', 'tokenSources', 'notes'] : ['project', 'tokenSources', 'notes', ...Object.keys(SECTIONS).filter((s) => !['todos', 'epics', 'servers'].includes(s))])].includes(k));
  if (wrong.length) return { ...none, problems: [`"${wrong[0]}" belongs ${id === APP ? 'to a project: choose one on the left' : 'to the app: choose App settings on the left'}`] };
  const was = entriesOf(shown), want = entriesOf(edited);
  for (const x of [...was.twice, ...want.twice]) { const of = ({ entries }) => JSON.stringify([...entries.values()].filter((y) => y.section === x.section && y.name === x.name && y.folder === x.folder).map((y) => y.entry)); if (of(was) !== of(want)) return { ...none, problems: [`There are two of ${SECTIONS[x.section]} "${x.name}", so it can't be told which one you mean. Give one another name${was.twice.includes(x) ? ' on its page first' : ''}`] }; }
  const known = { tasks: new Set((shown.tasks || []).map((t) => t.name)), pipelines: new Set((shown.pipelines || []).map((x) => x.name)) };
  const make = (cfg) => {
    const ctx = { servers, analysisOf }, a = applied(now, shown, known, ctx), b = applied(now, cfg, known, ctx);
    const before = align(a.state, now), after = align(b.state, before);
    let mine = clone(now); if (mine.project) { moveRequests(mine.project, after.project); moveRequests(before.project, after.project); }
    const shared = new Map((mine.features || []).map((f) => [f.id, f])), ours = new Set(mine.project ? allRequests(mine.project).map((r) => r.id) : []);
    mine = takeOut(mine, before, after);
    const wrap = (s) => ({ projects: [{ id: 'state', ...s }] }), { id: _id, ...state } = mergeDB(wrap(before), wrap(after), wrap(mine)).db.projects[0];
    for (const [fid, f] of shared) { const rest = f.requestIds.filter((x) => !ours.has(x)); if (rest.length && !state.features.some((x) => x.id === fid)) state.features.push({ ...f, requestIds: rest }); } // it groups other projects' requests too
    const old = a.warnings, warnings = b.warnings.filter((w) => !old.includes(w) && w !== CLEANUP_WAITS), lost = settle(now, state, at, warnings);
    return { state, warnings, specs: b.specs, docs: b.docs, lost };
  };
  let r = make(edited);
  const isCfg = cfgOf(r.state, servers); if (r.specs.length) isCfg.specs = [...(isCfg.specs || []), ...r.specs.map((x) => relPath(r.state.project.codeFolder, x))];
  if (r.docs.length) isCfg.settings.swaggerDocs = [...(isCfg.settings.swaggerDocs || []), ...r.docs];
  const list = edited.settings?.servers; if (id === APP) { if (list?.length) isCfg.settings.servers = list; else delete isCfg.settings.servers; }
  const a = entriesOf(cfgOf(now, servers)).entries, b = entriesOf(isCfg).entries, items = [], states = { before: now.project, after: r.state.project }, added = [...b].filter(([k]) => !a.has(k)), gone = new Set([...a.keys()].filter((k) => !b.has(k)));
  const item = (key, from, to) => {
    const x = to || from, section = x.section, whole = section === 'project' || section === 'settings', simple = typeof x.entry === 'string';
    if (simple && from && to) return;
    const fields = simple ? [{ label: 'File or address', before: from ? x.name : '', after: to ? x.name : '', mono: true }] : fieldsOf(section, from?.entry, to?.entry, states).filter((f) => (from && to) || ![f.before, f.after].includes(x.name)); if (!fields.length && from && to) return;
    if (section === 'schedules' && to && to.entry.on !== false) { const s = r.state.project.schedules.find((y) => targetName(r.state.project, y) === x.name && same(scheduleOut(r.state.project, y), to.entry)); if (s && !scheduleProblem(s)) fields.push({ label: 'Next runs', before: '', after: nextTimes(s, at, 3).map((t) => timeText(t, at, { soon: false })).join(', ') }); }
    items.push({ key, from: from && key.split('\u0001')[0], to: to && key.split('\u0001').at(-1), section, name: whole ? (section === 'settings' ? 'App settings' : scopeName(id)) : x.folder ? `${x.folder} / ${x.name}` : x.name, what: whole ? 'Change' : `${!from ? 'New' : !to ? 'Remove' : 'Change'} ${SECTIONS[section]}`, fields: to ? fields : fields.slice(0, 4), warn: warnOf(section, from?.entry, to?.entry, r.lost.has(x.name) && section === 'databases') });
  };
  const bare = ({ name: _n, title: _t, ...x }) => JSON.stringify(x);
  for (const [k, x] of a) {
    if (b.has(k)) { item(k, x, b.get(k)); continue; }
    const again = typeof x.entry === 'object' && ('name' in x.entry || 'title' in x.entry) && added.find(([, y]) => y.section === x.section && y.folder === x.folder && !y.used && bare(y.entry) === bare(x.entry)); // only its name differs
    if (again) { again[1].used = true; gone.delete(k); item(`${k}\u0001${again[0]}`, x, again[1]); } else item(k, x, null);
  }
  for (const [k, x] of added) if (!x.used) item(k, null, x);
  const problems = [], left = items.filter((x) => off.includes(x.key));
  if (left.length) {
    const entries = new Map(b); for (const x of left) { if (x.to) entries.delete(x.to); if (x.from) entries.set(x.from, a.get(x.from)); }
    const cfg = fromEntries(entries); r = make(cfg); return { ...finish(cfg), items, problems };
  }
  function finish(cfg) {
    const urls = (c) => (c.settings?.servers || []), key = (s) => `${s.type || s.kind}\n${s.url}`, had = (x) => servers.find((s) => key(s) === key(x));
    // Only what the text changes, as a proxy's sign-in isn't in it
    const change = id === APP ? urls(cfg).flatMap((x) => { const s = had(x); if (!s) return []; const d = { ...((x.caFile || '') !== (s.caFile || '') && { caFile: x.caFile || '' }), ...((x.proxy || '') !== withoutLogin(s.proxy || '') && { proxy: x.proxy || '' }) }; return Object.keys(d).length ? [{ id: s.id, ...d }] : []; }) : [];
    return { warnings: r.warnings, specs: r.specs, docs: r.docs, state: r.state, now, cfg, servers: { add: id === APP ? urls(cfg).filter((x) => !had(x)) : [], change, remove: id === APP ? servers.filter((s) => !urls(cfg).some((x) => key(x) === key(s))) : [] } };
  }
  return { ...finish(isCfg), items, problems };
}

// What follows from a change, as in the app's own pages. → names of the databases whose password was forgotten
function settle(now, state, at, warnings) {
  const lost = new Set(), p = state.project, old = now.project;
  if (p) {
    for (const d of p.databases) { const was = old.databases.find((x) => x.id === d.id); if (was?.password && d.password && (String(was.host) !== String(d.host) || String(was.port) !== String(d.port))) { d.password = ''; lost.add(d.name); } }
    // Nothing from before the change is due, or told.
    for (const k of ['schedules', 'watches']) for (const x of p[k]) { const was = old[k].find((y) => y.id === x.id); if (was && !same({ ...was, notify: 0 }, { ...x, notify: 0 })) x.since = at; }
  }
  if (state.settings) {
    const s = state.settings, c = now.settings.chat;
    if (c?.on && CHAT_KEYS.some((k) => c[k] !== s.chat[k])) { s.chat.on = false; warnings.push('Claude chat is turned off until you check its new connection'); }
    if (s.vaults && !s.vaults.some((v) => v.path === s.vault)) s.vault = s.vaults[0]?.path || '';
  }
  for (const n of state.notes) { const was = now.notes.find((x) => x.id === n.id); if (was && was.body !== n.body) n.updatedAt = at; }
  return lost;
}

// Makes it → a function that takes it back, and leaves what was changed since
export function makePlan(id, plan) {
  const put = (state) => {
    if (state.project) { updateInPlace(placeOf(id), state.project); for (const x of places()) if (x.id !== id) for (const path of Object.keys(state.project.noteDatabases)) delete x.noteDatabases?.[path]; } // a note has one connection
    if (state.settings) { settleLimits(state.settings); updateInPlace(DB.settings, state.settings); }
    if (state.todos) updateInPlace(DB.todos, state.todos);
    if (state.epics) updateInPlace(DB.epics, state.epics);
    updateInPlace(DB.tokenSources, state.tokenSources);
    const mine = id === APP ? (n) => !n.projectId : (n) => n.projectId === id; if (id !== GENERAL) replace(DB.notes, mine, state.notes);
    if (state.features) { const ids = new Set([...plan.now.features, ...plan.state.features].map((f) => f.id)); replace(DB.features, (f) => ids.has(f.id), state.features); }
  };
  put(clone(plan.state)); const after = stateOf(id), wrap = (s) => ({ projects: [{ id: 'state', ...s }] });
  return () => { const { id: _id, ...state } = mergeDB(wrap(after), wrap(plan.now), wrap(stateOf(id))).db.projects[0]; put(state); };
}
function replace(list, mine, items) {
  const left = new Map(items.map((x) => [x.id, x])), out = list.flatMap((x) => { if (!mine(x)) return [x]; const y = left.get(x.id); left.delete(x.id); return y ? [y] : []; });
  updateInPlace(list, [...out, ...left.values()]);
}
