// Local AWS: a stand-in for AWS on this computer, and what is created in it at each start. No DOM.
// main/localaws.js runs it and creates things; actions/localaws.js does the work, views/localaws.js draws it.
//
// Project.localAws: { kind: 'floci' | 'moto' | 'running', address: of one that runs already, port, region, keep: it keeps what's in it when it stops,
//   items: [Item] (main/localaws.js says what each kind has) } | null
// Where the programs are is this computer's own: DB.settings.localAws = { floci: path, python: path ('' = the one on PATH) }.
// Task.localAws: its AWS calls go to the stand-in, which is started first (tasks.js).
import { DB, uid } from './store.js';

export const KINDS = { queue: 'Queue', topic: 'Topic', table: 'DynamoDB table', bucket: 'S3 bucket', secret: 'Secret', parameter: 'Parameter' };
export const KEY_TYPES = [['S', 'text'], ['N', 'number'], ['B', 'binary']];
export const LOCAL_AWS_DEFAULTS = { kind: 'floci', address: '', port: 4566, region: 'us-east-1', keep: false, items: [] };
export const RELEASES = 'https://github.com/floci-io/floci/releases';
const FIELDS = { queue: { deadLetter: '', tries: 3, file: '' }, topic: { queues: '' }, table: { key: '', keyType: 'S', sort: '', sortType: 'S', file: '' }, bucket: { folder: '' }, secret: { value: '' }, parameter: { value: '', secure: false } };
export const fieldsOf = (kind) => Object.keys(FIELDS[kind]);
export const isKind = (kind) => Object.hasOwn(FIELDS, kind);
export const newItem = (kind, f = {}) => ({ id: uid(), kind, name: '', ...FIELDS[kind], ...f });
export function normalLocalAws(x) {
  if (!x) return null;
  const s = { ...LOCAL_AWS_DEFAULTS, ...x }; s.items = (s.items || []).filter((i) => isKind(i?.kind)).map((i) => ({ ...newItem(i.kind), ...i })); return s;
}
export const localAwsSetup = (x) => structuredClone(normalLocalAws(x || {}));
export const programs = () => ({ floci: '', python: '', ...DB.settings.localAws });

const programFor = (kind) => (kind === 'floci' ? programs().floci : kind === 'moto' ? programs().python : '');
// What main/localaws.js starts. A place that isn't set up gives one that can't start, so its tasks don't reach the real AWS instead.
export const localAwsDef = (p) => { const s = localAwsSetup(p.localAws); return { ...s, id: p.id, root: p.codeFolder || '', program: programFor(s.kind) }; };

// What keeps the setup from being saved, or ''
export function setupProblem(s, mine) {
  const port = Number(s.port);
  if (s.kind === 'running') return /^(https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/i.test(s.address.trim()) ? '' : 'Give its address on this computer, such as http://127.0.0.1:4566';
  if (s.kind === 'floci' && !mine.floci.trim()) return 'Choose the Floci program first';
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return 'The port must be a number from 1024 to 65535';
  return /^[a-z]{2}(-[a-z]+){1,3}-\d{1,2}$/.test(s.region.trim()) ? '' : 'The region looks like us-east-1';
}
// AWS's own rules for names, so what works here can be created there, too
const NAMES = { queue: [/^[\w-]{1,80}$|^[\w-]{1,75}\.fifo$/, 'letters, numbers, - and _, up to 80'], topic: [/^[\w-]{1,256}$|^[\w-]{1,251}\.fifo$/, 'letters, numbers, - and _'], table: [/^[\w.-]{3,255}$/, 'at least 3 letters, numbers, dots, - and _'],
  bucket: [/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, '3 to 63 lower-case letters, numbers, dots and -'], secret: [/^[\w/+=.@-]{1,512}$/, 'letters, numbers and /_+=.@-'], parameter: [/^\/?[\w.-]+(\/[\w.-]+)*$/, 'letters, numbers, dots, - and _, with / between its parts'] };
export function itemProblem(it, items) {
  const [rule, hint] = NAMES[it.kind], what = KINDS[it.kind].toLowerCase().replace('dynamodb', 'DynamoDB').replace('s3', 'S3');
  if (!rule.test(it.name)) return `The name of a ${what} has ${hint}`;
  if (items.some((x) => x.id !== it.id && x.kind === it.kind && x.name === it.name)) return `There is a ${what} ${it.name} already`;
  if (it.kind === 'table' && !it.key) return 'Give the name of the table\'s key';
  if (it.kind === 'table' && it.key === it.sort) return 'The sort key must be another name than the key';
  if (it.kind === 'queue' && it.deadLetter === it.name) return 'A queue can\'t get its own failed messages';
  return '';
}

// ---- this session
// View: { state: main/localaws.js stateOf(), draft: { setup, programs, tasks: [id] } | null, looked: { state, found, old } | null, error: its answer | null, checked, changed: Set of item ids that differ from what was created }
const views = new Map();
export function localAwsView(id) {
  if (!views.has(id)) views.set(id, { state: { id, state: 'stopped' }, draft: null, looked: null, error: null, checked: null, busy: '', changed: new Set() });
  return views.get(id);
}
export const runningPlaces = () => [...views].filter(([, v]) => v.state.state !== 'stopped').map(([id]) => id);

export const newDraft = (p) => ({ setup: { ...localAwsSetup(p.localAws), items: [] }, programs: programs(), tasks: p.tasks.filter((t) => t.localAws).map((t) => t.id) });

// What the code uses and the list doesn't have
export const notCreated = (v, items) => (v.looked?.found || []).filter((x) => !items.some((it) => it.kind === x.kind && it.name === x.name));
const typeWord = (t) => KEY_TYPES.find(([k]) => k === t)?.[1] || 'text';
// What an item is, in words → [{ text, file }]: file: the name of test data in it
export function describe(it) {
  const out = [], put = (text, file = '') => out.push({ text, file });
  if (it.kind === 'queue') { if (it.file) put('Messages from ', it.file); if (it.deadLetter) put(`After ${it.tries || 3} tries, to ${it.deadLetter}`); if (!out.length) put('Empty'); }
  if (it.kind === 'table') { put(`Key ${it.key} (${typeWord(it.keyType)})${it.sort ? `, then ${it.sort} (${typeWord(it.sortType)})` : ''}`); if (it.file) put('Items from ', it.file); else put('Empty'); }
  if (it.kind === 'bucket') put(it.folder ? 'Files of ' : 'Empty', it.folder);
  if (it.kind === 'topic') put(it.queues ? `To ${it.queues}` : 'To nobody');
  if (it.kind === 'secret') put(it.value ? 'Value, hidden' : 'Made-up value');
  if (it.kind === 'parameter') put(it.value ? (it.secure ? 'Value, hidden' : it.value) : 'Made-up value');
  return out;
}
