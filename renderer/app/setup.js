// Setting things up by asking Claude: what a project (or no project) has set up, as Claude is told it; what a change Claude asks for would do,
// for the person to look at before it is made; and making it and taking it back. No DOM. Its card is views/setup.js; the tool Claude
// calls is change_setup in main/setuptool.js.
//
// A change is written as in api-client.json (config.js), with the sections and fields of FIELDS only, plus `schedules`, which a file can't
// have: { [section]: [entry] }. What the card shows is worked out by making the change to a copy and comparing the two, so it shows what
// really happens, not what was asked for.
import { applyConfig, exportConfig } from './config.js';
import { GENERAL, uid } from './store.js';
import { KINDS, stepProblem, stepWhat } from './pipelines.js';
import { TLS_MODES } from './database.js';
import { SCHEDULE_DEFAULTS, nextTimes, scheduleProblem, timeText, whenText } from './schedules.js';
import { mergeDB, updateInPlace } from '../shared/merge.js';
import { joinPath } from '../shared/paths.js';

const HIDDEN = '[REDACTED]';
// text, number, yes: true or false, words: a list of texts or one with commas, lines: a list of texts or one, map: name → value,
// logins: name → address, part: an object of texts, list: a list of objects; or the values it can have
export const FIELDS = {
  environments: { name: 'text', active: 'yes', variables: 'map', loginUrls: 'logins' },
  specs: { location: 'text' },
  databases: { name: 'text', host: 'text', port: 'text', database: 'text', schema: 'text', user: 'text', passwordCommand: 'text', tls: TLS_MODES.map(([v]) => v), caFile: 'text' },
  queries: { name: 'text', database: 'text', sql: 'lines', file: 'text' },
  preflights: { name: 'text', database: 'text', rules: 'list' },
  dbSnapshots: { name: 'text', database: 'text', queries: 'list' },
  changelogs: { name: 'text', file: 'text', database: 'text', contexts: 'words', labels: 'words', table: 'text' },
  schemaComparisons: { name: 'text', database: 'text', against: 'text', changelog: 'text', ignore: 'words' },
  tasks: { name: 'text', label: 'text', tags: 'words', command: 'text', cwd: 'text', env: 'map', javaHome: 'text', profile: 'text', jvmOpts: 'text', mavenSettings: 'text', readyLog: 'text', readyUrl: 'text', waitForReady: 'yes', preflight: 'text', record: 'yes', snapshots: 'text' },
  logSources: { name: 'text', type: ['file', 'command', 'ssh', 'kubernetes', 'docker'], path: 'text', command: 'text', ssh: 'part', kubernetes: 'part', docker: 'part' },
  pipelines: { name: 'text', label: 'text', tags: 'words', steps: 'list' },
  schedules: { pipeline: 'text', task: 'text', on: 'yes', every: ['minutes', 'day', 'days', 'cron'], minutes: 'number', from: 'text', to: 'text', days: 'words', at: 'text', cron: 'text', environment: 'text', ifRunning: ['skip', 'wait'], ifMissed: ['run', 'skip'], tellMe: ['fail', 'always', 'never'] },
};
const NAMES = { environments: 'environment', specs: 'API spec', databases: 'database connection', queries: 'query', preflights: 'preflight check', dbSnapshots: 'snapshot set', changelogs: 'Liquibase changelog', schemaComparisons: 'schema comparison', tasks: 'task', logSources: 'log source', pipelines: 'pipeline', schedules: 'schedule' };
const LABELS = { table: 'Table, if it isn\'t databasechangelog', cwd: 'Folder', env: 'Variable', variables: 'Variable', loginUrls: 'Login address', sql: 'SQL', tls: 'Encryption', caFile: 'Certificate file', passwordCommand: 'Password command', javaHome: 'JDK folder', profile: 'Spring profile', jvmOpts: 'JVM options', mavenSettings: 'Maven settings file', ask: 'Asks when it runs', warnCodes: 'Exit codes that are warnings', failOn: 'Fails if it says', mustSay: 'Has to say', readyLog: 'Ready when it logs', readyUrl: 'Ready when this answers', waitForReady: 'Others wait until it is ready', preflight: 'Preflight check', record: 'Record its runs', active: 'In use', ssh: 'SSH', every: 'How often', ifRunning: 'If still running', ifMissed: 'If missed', tellMe: 'Tell me' };
export const labelOf = (k) => LABELS[k] || k[0].toUpperCase() + k.slice(1).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
const MONO = new Set(['command', 'cwd', 'file', 'path', 'sql', 'passwordCommand', 'location', 'caFile', 'javaHome', 'jvmOpts', 'mavenSettings', 'readyLog', 'readyUrl', 'cron', 'rules', 'queries', 'ssh', 'kubernetes', 'docker']);
// The step fields with a few possible values
const STEP_VALUES = { onFail: ['stop', 'go'], mode: ['watch', 'wait'], since: ['run', 'step'], wait: ['ready', 'end'] };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v), scalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const wordsOf = (v) => [].concat(v ?? []).flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean);
const placeName = (p) => (p.id === GENERAL ? '' : p.name);

// ---- schedules, which name what they run. The nth one here that runs something is the nth one there.
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const targetName = (p, s) => (s.kind === 'task' ? p.tasks : p.pipelines).find((x) => x.id === s.targetId)?.name || '';
function scheduleOut(p, s) {
  const by = { minutes: { minutes: +s.minutes, ...(s.from && { from: s.from }), ...(s.to && { to: s.to }) }, day: { at: s.at }, days: { days: s.days.map((d) => DAYS[d]), at: s.at }, cron: { cron: s.cron } }[s.every];
  return { [s.kind]: targetName(p, s), on: s.on, every: s.every, ...by, ...(s.envId && { environment: p.envs.find((e) => e.id === s.envId)?.name || '' }), ifRunning: s.busy, ifMissed: s.missed, tellMe: s.notify };
}
const TIMING = ['every', 'minutes', 'from', 'to', 'days', 'at', 'cron'];
// → for each entry, the schedule it is about, or null for a new one
function schedulesMeant(p, list) {
  const nth = new Map();
  return list.map((c) => {
    const kind = c.task ? 'task' : 'pipeline', key = `${kind}:${c[kind]}`, n = nth.get(key) || 0; nth.set(key, n + 1);
    return p.schedules.filter((s) => s.kind === kind && targetName(p, s) === c[kind])[n] || null;
  });
}
function applySchedules(p, list, warnings, now) {
  schedulesMeant(p, list).forEach((old, i) => {
    const c = list[i], kind = c.task ? 'task' : 'pipeline', target = (kind === 'task' ? p.tasks : p.pipelines).find((x) => x.name === c[kind]);
    if (!target) { warnings.push(`Schedule: no ${kind} "${c[kind]}"`); return; }
    const env = c.environment && p.envs.find((e) => e.name === c.environment); if (c.environment && !env) warnings.push(`Schedule of "${c[kind]}": no environment "${c.environment}"`);
    const s = { ...SCHEDULE_DEFAULTS, ...old, kind, targetId: target.id, ...Object.fromEntries(['on', ...TIMING].filter((k) => c[k] !== undefined && k !== 'days').map((k) => [k, c[k]])),
      ...(c.days && { days: c.days.map((d) => DAYS.indexOf(d.slice(0, 3).toLowerCase())) }), ...(c.environment !== undefined && { envId: env?.id || '' }), ...(c.ifRunning && { busy: c.ifRunning }), ...(c.ifMissed && { missed: c.ifMissed }), ...(c.tellMe && { notify: c.tellMe }) };
    const wrong = s.days.includes(-1) ? 'days are written mon, tue, wed, thu, fri, sat and sun' : scheduleProblem(s); if (wrong) warnings.push(`Schedule of "${c[kind]}": ${wrong}`);
    if (!old) p.schedules.push({ ...s, id: uid(), since: now });
    else Object.assign(old, s, (TIMING.some((k) => JSON.stringify(s[k]) !== JSON.stringify(old[k])) || (s.on && !old.on)) && { since: now }); // nothing from before the change is due
  });
}

// ---- what there is, by section → [{ entry, key }]. key: how the entry is found again
const light = (p) => ({ ...p, requests: p.requests.map(({ id, name }) => ({ id, name })), folders: p.folders.map((f) => ({ id: f.id, name: f.name, requests: f.requests.map(({ id, name }) => ({ id, name })) })) }); // requests aren't part of this
const exported = (p) => { const { config } = exportConfig(light(p)); return { ...config, specs: (config.specs || []).map((location) => ({ location })), schedules: p.schedules.map((s) => scheduleOut(p, s)) }; };

// What Claude is told. Environments with the names of their variables only.
const MOST = 40_000;
export function setupText(p) {
  const cfg = exported(p), out = [placeName(p) ? `Project: ${p.name}` : 'No project: this belongs to none of the projects', p.codeFolder ? 'It has a code folder. Paths are relative to it.' : 'It has no code folder, so paths have to be full ones.'];
  const folders = p.folders.map((f) => f.name); if (folders.length) out.push(`Folders of requests: ${folders.join(', ')}`);
  for (const section of Object.keys(FIELDS)) {
    const list = cfg[section] || []; if (!list.length) continue;
    out.push(`${section}:`, ...list.map((x) => JSON.stringify(section !== 'environments' ? x : { name: x.name, ...(x.active && { active: true }), variables: Object.entries(x.variables).map(([k, v]) => (v?.secret ? `${k} (secret)` : k)), ...(x.loginUrls && { loginUrls: Object.keys(x.loginUrls) }) })));
  }
  const text = out.join('\n'); return text.length > MOST ? `${text.slice(0, MOST)}\n(there is more, which is left out here)` : text;
}

// ---- reading what Claude asks for
function valueOf(kind, v) {
  if (Array.isArray(kind)) return kind.includes(v) ? { v } : { wrong: `has to be one of ${kind.join(', ')}` };
  if (kind === 'text') return typeof v === 'string' || typeof v === 'number' ? { v: String(v) } : { wrong: 'has to be a text' };
  if (kind === 'number') return Number.isFinite(v) ? { v } : { wrong: 'has to be a number' };
  if (kind === 'yes') return typeof v === 'boolean' ? { v } : { wrong: 'has to be true or false' };
  if (kind === 'words' || kind === 'lines') { const l = [].concat(v); return l.every((x) => typeof x === 'string') ? { v: kind === 'words' ? wordsOf(l) : l.join('\n') } : { wrong: 'has to be a list of texts' }; }
  if (kind === 'part' || kind === 'logins') return isObject(v) && Object.values(v).every(scalar) ? { v: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) } : { wrong: 'has to be an object with a text for each name' };
  if (kind === 'map') return isObject(v) && Object.values(v).every((x) => scalar(x) || (isObject(x) && Object.values(x).every(scalar))) ? { v } : { wrong: 'has to be an object with a value for each name' };
  return Array.isArray(v) && v.every((x) => isObject(x) && Object.values(x).every((y) => scalar(y) || (Array.isArray(y) && y.every(scalar)))) ? { v } : { wrong: 'has to be a list of objects' };
}
const plain = (v) => (isObject(v) ? String(v.value ?? '') : String(v));
// → { cfg, problems: [text for Claude] }. cfg holds only what is known here, each value in the form it is kept in.
export function readChange(p, changes) {
  const problems = [], cfg = {}, bad = (text) => problems.push(text);
  if (!isObject(changes) || !Object.keys(changes).length) return { cfg, problems: ['Say what to add or change'] };
  for (const [section, list] of Object.entries(changes)) {
    const fields = Object.hasOwn(FIELDS, section) ? FIELDS[section] : null;
    if (!fields) { bad(`"${section}" can't be changed here. What can: ${Object.keys(FIELDS).join(', ')}`); continue; }
    if (!Array.isArray(list) || !list.every(isObject)) { bad(`${section} has to be a list of objects`); continue; }
    const names = new Set(); cfg[section] = list.map((c, i) => {
      const out = {}, where = `${section} ${c.name || c.location || c.pipeline || c.task || i + 1}`;
      for (const [k, v] of Object.entries(c)) {
        if (!Object.hasOwn(fields, k)) { bad(/pass|secret|token/i.test(k) ? `${where}: passwords and secrets can't be set here. The person enters them in the app` : `${where}: there is no field "${k}". What there is: ${Object.keys(fields).join(', ')}`); continue; }
        if (v === null || v === undefined) continue;
        const r = valueOf(fields[k], v); if (r.wrong) bad(`${where}: ${k} ${r.wrong}`); else out[k] = r.v;
      }
      if (section === 'schedules') { if (!out.pipeline === !out.task) bad(`${where}: say either which pipeline or which task it runs`); return out; }
      const id = section === 'specs' ? 'location' : 'name'; if (!out[id]?.trim()) { bad(`${where}: ${id} is missing`); return out; }
      if (names.has(out[id])) bad(`${where} is there twice`); names.add(out[id]);
      // A value that was hidden from Claude stays what it is.
      if (section === 'tasks' && out.env) { const had = p.tasks.find((t) => t.name === out.name)?.env || []; out.env = Object.fromEntries(Object.entries(out.env).map(([k, v]) => { const old = plain(v) === HIDDEN && had.find((x) => x.k === k); return [k, old ? (isObject(v) ? { ...v, value: old.v } : old.on === false ? { value: old.v, enabled: false } : old.v) : v]; })); }
      if (section === 'environments' && out.variables) {
        const had = p.envs.find((e) => e.name === out.name)?.vars || [];
        for (const [k, v] of Object.entries(out.variables)) if (had.some((x) => x.k === k && x.secret) && !(isObject(v) && v.secret)) bad(`${where}: ${k} is a secret, whose value only the person can change, under Environments`);
      }
      if (section === 'pipelines') for (const s of out.steps || []) for (const [k, l] of Object.entries(STEP_VALUES)) if (s[k] !== undefined && !l.includes(s[k])) bad(`${where}: ${k} of a step has to be one of ${l.join(', ')}`);
      return out;
    });
    if (JSON.stringify(cfg[section]).includes(HIDDEN)) bad(`${section}: ${HIDDEN} stands for something you can't see. Leave that field out, and it stays as it is`);
  }
  return { cfg, problems };
}

// Makes the change to p → { warnings, specs: [address or path to attach] }
function make(p, cfg, now) {
  const { schedules = [], specs = [], ...rest } = cfg;
  const { warnings } = applyConfig({ version: 1, ...rest }, { project: p, adoptCodeFolder: false });
  applySchedules(p, schedules, warnings, now);
  return { warnings, specs: specs.map((s) => joinPath(p.codeFolder, s.location)).filter((l) => !p.specs.some((x) => x.source.location === l)) };
}

// ---- what a change would do
const PASSWORD_GONE = /saved password was cleared/;
// A step, with all that it does
const SAID = { script: ['file', 'args'], tests: ['command'], requests: ['folder'], db: ['query', 'column', 'op', 'value'], logs: ['log', 'mode', 'levels', 'patterns', 'text'], task: ['task', 'wait'] };
const stepText = (p, s, out) => `${KINDS[s.kind].label}: ${s.kind === 'task' && !s.name ? `${out.task}, ` : ''}${stepWhat(p, s)}${Object.entries(out).filter(([k]) => k !== 'type' && !SAID[s.kind].includes(k)).map(([k, v]) => `, ${labelOf(k).toLowerCase()}: ${k === 'onFail' ? (v === 'go' ? 'go on' : 'stop') : v === true ? 'yes' : v}`).join('')}`;
function stepFields(before, after, was, is) {
  const texts = (p, pl, list) => (pl ? pl.steps.map((s, i) => stepText(p, s, list[i])) : []);
  const old = texts(before, before.pipelines.find((x) => x.name === is.name), was?.steps || []), now = texts(after, after.pipelines.find((x) => x.name === is.name), is.steps);
  if (old.join('\n') === now.join('\n')) return [];
  // The longest run of steps that stay, in their order
  const len = Array.from({ length: old.length + 1 }, () => new Array(now.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--) for (let j = now.length - 1; j >= 0; j--) len[i][j] = old[i] === now[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) { out.push({ label: old.length ? `Stays as step ${j + 1}` : `Step ${j + 1}`, after: now[j] }); i++; j++; }
    else if (i < old.length && (j === now.length || len[i + 1][j] >= len[i][j + 1])) out.push({ label: 'Removed step', before: old[i++] });
    else out.push({ label: `${old.length ? 'New step' : 'Step'} ${j + 1}`, after: now[j++] });
  }
  return out;
}
const DAY_NAMES = { minutes: 'Every few minutes' };
const TOLD = { ifRunning: { skip: 'Skip that run', wait: 'Run when it has ended' }, ifMissed: { run: 'Run once when the app opens', skip: 'Skip it' }, tellMe: { fail: 'Only when it fails', always: 'Each time it has run', never: 'Never' }, tls: Object.fromEntries(TLS_MODES), every: DAY_NAMES };
const show = (k, v) => (v === undefined || v === '' ? '' : v === true ? 'yes' : v === false ? 'no' : TOLD[k]?.[v] || (Array.isArray(v) && v.every(scalar) ? v.join(k === 'sql' ? '\n' : ', ') : typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v)));
const mapText = (v) => (isObject(v) ? (v.secret ? 'secret: you enter its value under Environments' : `${v.value}${v.enabled === false ? ' (off)' : ''}`) : v === undefined ? '' : String(v) || '(empty)');
const RUNS = { tasks: ['command', 'cwd', 'env', 'javaHome', 'jvmOpts', 'mavenSettings'], databases: ['passwordCommand'], logSources: ['command', 'ssh', 'kubernetes', 'docker', 'type'] };
const RUNS_TEXT = { tasks: 'Runs on your computer each time the task starts.', databases: 'The password command runs on your computer when it connects.', logSources: 'Its command runs on your computer when the log is read.' };

function scheduleFields(before, old, after, s, now) {
  const at = (p, x) => ({ When: whenText(x), Environment: x.envId ? p.envs.find((e) => e.id === x.envId)?.name || '' : 'the one in use at that time', 'If still running': TOLD.ifRunning[x.busy], 'If missed': TOLD.ifMissed[x.missed], 'Tell me': TOLD.tellMe[x.notify], On: x.on ? 'yes' : 'no' });
  const was = old && at(before, old), is = at(after, s), plainOnes = { 'If still running': TOLD.ifRunning[SCHEDULE_DEFAULTS.busy], 'If missed': TOLD.ifMissed[SCHEDULE_DEFAULTS.missed], On: 'yes' };
  const out = Object.entries(is).filter(([k, v]) => (was ? was[k] !== v : plainOnes[k] !== v)).map(([label, v]) => ({ label, before: was?.[label] || '', after: v }));
  if (out.length && s.on && !scheduleProblem(s)) out.splice(out[0].label === 'When' ? 1 : 0, 0, { label: 'Next runs', after: nextTimes(s, now, 3).map((t) => timeText(t, now, { soon: false })).join(', ') });
  return out;
}

// → { items: [{ key, section, name, isNew, what, fields: [{ label, before, after, mono }], warn, hint }], problems: [text for Claude] }
// key: section and place in the change. Entries that change nothing are left out.
export function planChange(p, changes, now = Date.now()) {
  const { cfg, problems } = readChange(p, changes); if (problems.length) return { items: [], problems };
  const before = structuredClone(light(p)), after = structuredClone(light(p)), meant = schedulesMeant(before, cfg.schedules || []); let done;
  try { done = make(after, cfg, now); } catch (err) { return { items: [], problems: [err.message] }; }
  const gone = done.warnings.filter((w) => PASSWORD_GONE.test(w)); problems.push(...done.warnings.filter((w) => !PASSWORD_GONE.test(w)));
  for (const c of cfg.pipelines || []) { const pl = c.steps && after.pipelines.find((x) => x.name === c.name); pl?.steps.forEach((s, i) => { const why = stepProblem(after, s, pl.steps); if (why) problems.push(`Pipeline "${c.name}", step ${i + 1}: ${why}`); }); }
  if (problems.length) return { items: [], problems };
  const was = exported(before), is = exported(after), items = [];
  const add = (section, i, name, isNew, fields, more = {}) => { if (isNew || fields.length) items.push({ key: `${section}:${i}`, section, name, isNew, what: `${isNew ? 'New' : 'Change'} ${NAMES[section]}`, fields, warn: '', hint: '', ...more }); };
  const nowMeant = schedulesMeant(after, cfg.schedules || []);
  for (const section of Object.keys(FIELDS)) (cfg[section] || []).forEach((c, i) => {
    if (section === 'schedules') return add(section, i, targetName(after, nowMeant[i]), !meant[i], scheduleFields(before, meant[i], after, nowMeant[i], now), { hint: 'Runs only while the app or VS Code is open and the computer is awake.' });
    if (section === 'specs') { const l = joinPath(p.codeFolder, c.location); return done.specs.includes(l) && add(section, i, c.location.split(/[\\/]/).pop() || c.location, true, [{ label: 'File or address', before: '', after: l, mono: true }]); }
    const old = was[section]?.find((x) => x.name === c.name), x = is[section].find((y) => y.name === c.name), fields = [];
    for (const k of new Set([...Object.keys(FIELDS[section]), ...Object.keys(old || {})])) {
      if (k === 'name' || JSON.stringify(old?.[k]) === JSON.stringify(x[k])) continue;
      if (k === 'steps') fields.push(...stepFields(before, after, old, x));
      else if (['map', 'logins'].includes(FIELDS[section][k])) { for (const n of new Set([...Object.keys(old?.[k] || {}), ...Object.keys(x[k] || {})])) { const [a, b] = [mapText(old?.[k]?.[n]), mapText(x[k]?.[n])]; if (a !== b) fields.push({ label: `${labelOf(k)} ${n}`, before: a, after: b, mono: true }); } }
      else { const [a, b] = [show(k, old?.[k]), show(k, x[k])]; if (a !== b) fields.push({ label: labelOf(k), before: a, after: b, mono: MONO.has(k) }); }
    }
    const runs = section === 'pipelines' ? JSON.stringify(old?.steps) !== JSON.stringify(x.steps) && x.steps.some((s) => ['script', 'tests', 'task'].includes(s.type)) : RUNS[section]?.some((k) => JSON.stringify(old?.[k]) !== JSON.stringify(x[k]) && x[k] !== undefined) && !(section === 'logSources' && x.type === 'file');
    const lost = gone.some((w) => w.includes(`"${c.name}"`));
    return add(section, i, c.name, !old, fields, { warn: [runs ? RUNS_TEXT[section] || 'Its steps run on your computer each time the pipeline runs.' : '', lost ? 'It points somewhere else, so its saved password is forgotten and you enter it again.' : ''].filter(Boolean).join(' '),
      hint: section === 'databases' && !old ? 'It is only ever read. You enter the password in the app.' : ['databases', 'queries', 'changelogs', 'schemaComparisons'].includes(section) ? 'The database is only read.' : '' });
  });
  return { items, problems: items.length ? [] : ['Nothing would change: it is already set up like this'] };
}

// The change without the items that were left out (their keys)
export const partOf = (changes, off = []) => Object.fromEntries(Object.entries(changes).map(([section, list]) => [section, list.filter((_x, i) => !off.includes(`${section}:${i}`))]).filter(([, list]) => list.length));

// Makes the change. attach(location) attaches one API spec → whether it could. → { undo: () => void, failed: [spec that couldn't be read] }
export async function makeChange(p, changes, { attach = async () => true, now = Date.now() } = {}) {
  const { cfg, problems } = readChange(p, changes); if (problems.length) throw new Error(problems[0]);
  const before = structuredClone(p), { specs } = make(p, cfg, now), failed = [];
  if (cfg.schedules && !p.dashboard.some((x) => x.source === 'schedule')) p.dashboard.unshift({ id: 'schedule', source: 'schedule', w: 8 });
  let after = structuredClone(p);
  for (const l of specs) if (!await attach(l)) failed.push(l);
  if (specs.length) after = { ...after, specs: structuredClone(p.specs) };
  // Taken back is only what this changed: what was changed since stays.
  return { failed, undo: () => updateInPlace(p, mergeDB({ projects: [after] }, { projects: [before] }, { projects: [structuredClone(p)] }).db.projects[0]) };
}

// ---- changing it by hand first: one entry's plain fields → [{ key, label, value, type?, options? }]
export function editFields(p, changes) {
  const [section, [c]] = Object.entries(changes)[0], kinds = FIELDS[section], fresh = !p[{ environments: 'envs' }[section] || section]?.some((x) => x.name === c.name);
  const names = { database: p.databases, against: p.databases, changelog: p.changelogs, pipeline: p.pipelines, task: p.tasks, environment: p.envs };
  const full = section === 'schedules' ? { ...scheduleOut(p, { ...SCHEDULE_DEFAULTS, ...schedulesMeant(p, [c])[0] }), ...c } : { ...exported(p)[section]?.find((x) => x.name === c.name), ...c };
  return Object.entries(kinds).filter(([k, kind]) => (Array.isArray(kind) || ['text', 'number', 'words', 'lines', 'yes'].includes(kind)) && !(k === 'name' && !fresh) && !(section === 'schedules' && ((k === 'task' && !c.task) || (k === 'pipeline' && !c.pipeline)))).map(([k, kind]) => {
    const v = full[k], options = kind === 'yes' ? ['yes', 'no'] : Array.isArray(kind) ? kind : null, first = { tls: 'verify', waitForReady: 'yes' }[k] || (kind === 'yes' ? 'no' : options?.[0]);
    const value = kind === 'yes' ? (v === undefined ? first : v ? 'yes' : 'no') : kind === 'lines' ? [].concat(v ?? []).join('\n') : kind === 'words' ? wordsOf(v).join(', ') : String(v ?? first ?? '');
    return { key: k, label: labelOf(k), value, ...(options ? { type: 'select', options: options.map((o) => ({ value: o, label: TOLD[k]?.[o] || { day: 'Every day', days: 'Chosen days', cron: 'Cron line' }[o] || o })) } : kind === 'lines' ? { type: 'textarea' } : names[k] ? { suggest: names[k].map((x) => x.name) } : {}) };
  });
}
// values: what editFields gave, as it was left → the change with it
export function edited(changes, fields, values) {
  const [section, [c]] = Object.entries(changes)[0], out = { ...c };
  for (const f of fields) {
    const v = values[f.key]; if (v === f.value) continue; const kind = FIELDS[section][f.key];
    out[f.key] = kind === 'yes' ? v === 'yes' : kind === 'number' ? Number(v) : kind === 'words' ? wordsOf(v) : v.trim();
  }
  return { [section]: [out] };
}
