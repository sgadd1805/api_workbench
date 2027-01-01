// The Settings check page: its setup, what main/settingscheck.js is asked, and what each result means in words. No DOM.
// actions/settingscheck.js does the work, views/settingscheck.js draws it.
//
// Project.settingsCheck: { codeFolder: '' = the project's, service: which program of the folder, where there are several, environments: [{ id, name,
//   profiles: 'a, b', databaseId, file }], table, nameColumn, valueColumn, where, order: [source, strongest first], hide: 'name, with *', expected: [name] } | null
// Values are never saved: they are only in Check.result, until the page's tab is closed.
import { uid } from './store.js';
import { connectionDef } from './database.js';

export const SOURCES = ['table', 'file', 'profile', 'base', 'code'];
export const SOURCE_NAMES = { table: 'Database table', file: 'Another settings file', profile: 'File of the profile (application-test.yml)', base: 'application.yml', code: 'Default in the code' };
export const newEnvironment = (f = {}) => ({ id: uid(), name: '', profiles: '', databaseId: '', file: '', ...f });
export const SETTINGS_CHECK_DEFAULTS = { codeFolder: '', service: '', environments: [], table: '', nameColumn: '', valueColumn: '', where: '', order: SOURCES, hide: '', expected: [] };
export function settingsSetup(c) {
  const s = { ...structuredClone(SETTINGS_CHECK_DEFAULTS), ...structuredClone(c || {}) };
  s.environments = s.environments.map((e) => newEnvironment(e)); s.order = [...new Set([...s.order.filter((x) => SOURCES.includes(x)), ...SOURCES])];
  return s;
}

// Check: { draft: the setup being changed | null, looked: what is in the code folder | null, run: id of the check under way | '', result, status: filter, find, open: name | '' }
const checks = new Map(); // place id → Check, for this session
export function checkOf(place) {
  if (!checks.has(place)) checks.set(place, { draft: null, looked: null, run: '', result: null, status: 'look', find: '', open: '' });
  return checks.get(place);
}
// → the ids of checks that were under way
export function forgetValues() { const runs = []; for (const c of checks.values()) { if (c.run) runs.push(c.run); Object.assign(c, { result: null, run: '', open: '' }); } return runs; }

export const wordsOf = (text) => String(text || '').split(',').map((x) => x.trim()).filter(Boolean);
export const folderOf = (p, s) => s.codeFolder.trim() || p.codeFolder || '';
// What main/settingscheck.js is given
export function checkDef(p, s) {
  return { root: folderOf(p, s), service: s.service, order: s.order, hide: wordsOf(s.hide),
    table: s.table.trim() ? { table: s.table.trim(), name: s.nameColumn.trim(), value: s.valueColumn.trim(), where: s.where.trim() } : null,
    environments: s.environments.map((e) => ({ id: e.id, name: e.name.trim() || 'Unnamed', profiles: e.profiles, file: e.file.trim(), connection: connectionDef(p, e.databaseId) })) };
}
// What keeps it from being checked, or ''
export function problemOf(p, s) {
  if (!folderOf(p, s)) return 'Choose the folder of the code';
  if (!s.environments.length) return 'Add an environment to compare';
  if (s.table.trim() && !(s.nameColumn.trim() && s.valueColumn.trim())) return 'Give the table\'s column with the name and the one with the value';
  return '';
}

// ---- what a row means
export const LABELS = { missing: ['Missing', 'error-text'], different: ['Different', 'warn-text'], unread: ['Not read by the code', 'hint'], expected: ['Meant to differ', 'hint'], unknown: ['Not known', 'hint'], outside: ['Not known', 'hint'], sealed: ['Not known', 'hint'], same: ['Same', 'assert-pass'], unset: ['Not set', 'hint'] };
export const statusOf = (r, expected) => (r.status === 'different' && expected.includes(r.name) ? 'expected' : r.status);
export const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export function titleOf(r, status, environments) {
  if (status !== 'missing') return LABELS[status][0];
  const none = environments.filter((_e, i) => r.cells[i].state === 'none').map((e) => e.name); return none.length === environments.length ? 'Missing' : `Missing in ${list(none)}`;
}
export function whyOf(r, status, environments) {
  const who = (test) => environments.filter((_e, i) => test(r.cells[i])).map((e) => e.name), set = who((x) => x.state === 'set'), none = who((x) => x.state === 'none');
  if (status === 'missing') return `${set.length ? '' : 'It is set nowhere. '}The code has no default, so ${r.need === 'start' ? 'the service may not start there' : 'it stays empty there'}`;
  if (status === 'unread') return 'Maybe left over, or its name is put together as the code runs';
  if (status === 'outside') return `Comes from ${r.outside}, which is set outside of these files`;
  if (status === 'sealed') return 'Encrypted, so the values can\'t be compared';
  if (status === 'unknown') return `A place that would win couldn't be read for ${list(who((x) => x.state === 'unknown'))}`;
  if (status === 'unset') return 'The code can do without it';
  if (status === 'same') return r.hidden ? 'Secret: compared, but not shown' : '';
  const secret = r.hidden ? 'Secret: compared, but not shown' : '', out = [];
  if (none.length) return [`Set only in ${list(set)}`, secret].filter(Boolean).join('. ');
  const same = new Map(); r.cells.forEach((x, i) => same.set(x.same, [...(same.get(x.same) || []), environments[i].name]));
  const groups = [...same.values()].filter((x) => x.length > 1); if (groups.length) out.push(`The same in ${groups.map(list).join(', and in ')}`);
  const own = who((x) => x.source !== 'code'), table = who((x) => x.source === 'table'), rest = who((x) => x.source !== 'table');
  if (own.length && own.length < set.length) out.push(`Set only in ${list(own)}`);
  else if (!groups.length && table.length && rest.length) out.push(`The database wins in ${list(table)}. ${capital(list(rest))} ${rest.length === 1 ? 'has' : 'have'} no row that counts`);
  if (secret) out.push(secret);
  return out.join('. ');
}

// ---- the filters
export const FILTERS = [['look', 'To look at', ['missing', 'different', 'unread']], ['missing', 'Missing', ['missing']], ['different', 'Different', ['different']], ['unread', 'Not read by the code', ['unread']],
  ['unknown', 'Not known', ['unknown', 'outside', 'sealed']], ['expected', 'Meant to differ', ['expected']], ['all', 'All settings', null]];
const WORST = ['missing', 'different', 'unread'];
export const inFilter = (status, id) => { const of = FILTERS.find(([x]) => x === id)?.[2]; return !of || of.includes(status); };
export function shownSettings(c, expected) {
  const words = c.find.trim().toLowerCase().split(/\s+/).filter(Boolean), at = (s) => (WORST.includes(s) ? WORST.indexOf(s) : WORST.length);
  return c.result.rows.map((r) => ({ r, status: statusOf(r, expected) })).filter(({ r, status }) => inFilter(status, c.status)
    && words.every((w) => `${r.name}\n${r.read?.file || ''}\n${r.cells.map((x) => `${x.value ?? ''}\n${x.label || ''}`).join('\n')}`.toLowerCase().includes(w))).sort((a, b) => at(a.status) - at(b.status));
}
export const valueText = (r, x) => (x.state === 'none' ? 'none' : x.state === 'unknown' ? 'not known' : r.hidden ? 'hidden' : x.value === '' ? '(empty)' : x.value);
export function asText(c, expected) {
  const { environments } = c.result;
  return shownSettings(c, expected).map(({ r, status }) => `${r.name}: ${titleOf(r, status, environments)}\n${environments.map((e, i) => `  ${e.name}: ${valueText(r, r.cells[i])}${r.cells[i].label ? ` (${r.cells[i].label})` : ''}`).join('\n')}${whyOf(r, status, environments) ? `\n  ${whyOf(r, status, environments)}` : ''}`).join('\n\n');
}
// A value that is hidden from now on is taken out of what was read, too.
export function hideValues(r) { r.hidden = true; for (const x of [...r.fallbacks, ...r.cells, ...r.layers.flatMap((l) => l.cells)]) delete x.value; }
