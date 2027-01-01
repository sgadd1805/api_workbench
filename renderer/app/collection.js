// Project ⇄ file: this app's own JSON format, and Postman Collection v2.1 (import: postman.js), and the
// Insomnia and Bruno files it can import (insomnia.js, bruno.js).
import { renewFakeIds } from './fakes.js';
import { withoutSecrets } from './auth.js';
import { isBrunoCollection, projectFromBruno } from './bruno.js';
import { insomniaProblem, isInsomniaCollection, projectsFromInsomnia } from './insomnia.js';
import { isPostmanCollection, newReport, postmanProblem, projectFromPostman } from './postman.js';
import { uid, normalizeProject } from './store.js';

export const NATIVE_FORMAT = 'api-workbench-collection';
const LEGACY_FORMAT = 'thick-client-collection'; // exports from before the app was renamed
const POSTMAN_SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

// Exports leave out the cookie jar (session state), attached specs (their documents live outside db.json)
// and the code folder (a path on this machine). Unless includeSecrets, auth tokens and passwords,
// secret variables and certificate passphrases are blanked too.
export function stripSecrets(p) {
  const blank = (a) => { if (a) Object.assign(a, withoutSecrets(a).auth); };
  blank(p.auth);
  for (const f of p.folders) { blank(f.auth); f.requests.forEach((r) => blank(r.auth)); }
  p.requests.forEach((r) => blank(r.auth));
  for (const e of p.envs) { for (const v of e.vars) if (v.secret) v.v = ''; if (e.network?.passphrase) e.network.passphrase = ''; }
  for (const d of p.databases || []) d.password = '';
  for (const x of p.localAws?.items || []) if (x.kind === 'secret' || x.secure) x.value = '';
  if (p.aws?.proxy?.includes('@')) p.aws.proxy = ''; // a name and password in its address
  return p;
}
// Whoever imports a project decides themselves what runs by itself on their computer.
export const schedulesOff = (p) => { for (const x of [...(p.schedules || []), ...(p.watches || [])]) x.on = false; };
const shareable = (p, includeSecrets) => {
  const copy = { ...structuredClone(p), cookies: '', cookieJar: [], specs: [], codeFolder: '', noteDatabases: {} }; schedulesOff(copy); for (const t of copy.tasks || []) t.repeats = []; if (copy.aws) copy.aws.filesDir = ''; for (const x of copy.jobCauses || []) x.folder = '';
  return includeSecrets ? copy : stripSecrets(copy);
};

export function exportNative(p, { includeSecrets = false } = {}) {
  return JSON.stringify({ format: NATIVE_FORMAT, version: 1, project: shareable(p, includeSecrets) }, null, 2);
}

// ---- Postman export
const pmKv = (rows) => rows.filter((r) => r.k).map((r) => ({ key: r.k, value: r.v, ...(r.on ? {} : { disabled: true }) }));

const PM_AUTH = {
  apikey: ['apikey', { key: 'name', value: 'token', in: 'in' }], digest: ['digest', { username: 'user', password: 'pass' }], ntlm: ['ntlm', { username: 'user', password: 'pass', domain: 'domain' }],
  aws: ['awsv4', { accessKey: 'user', secretKey: 'pass', sessionToken: 'token', region: 'region', service: 'service' }],
};
function pmAuth(auth) {
  if (!auth || auth.type === 'inherit') return undefined;
  if (auth.type === 'bearer') return { type: 'bearer', bearer: [{ key: 'token', value: auth.token || '', type: 'string' }] };
  if (auth.type === 'basic') return { type: 'basic', basic: [{ key: 'username', value: auth.user || '', type: 'string' }, { key: 'password', value: auth.pass || '', type: 'string' }] };
  const as = PM_AUTH[auth.type]; // [their type, { their name: ours }]
  if (as) return { type: as[0], [as[0]]: Object.entries(as[1]).filter(([, k]) => auth[k]).map(([key, k]) => ({ key, value: auth[k], type: 'string' })) };
  return { type: 'noauth' };
}

function pmBody(body) {
  if (body.type === 'form') return { mode: 'urlencoded', urlencoded: pmKv(body.form) };
  if (body.type === 'json') return { mode: 'raw', raw: body.text, options: { raw: { language: 'json' } } };
  if (body.type === 'raw') return { mode: 'raw', raw: body.text };
  return undefined;
}

const pmItem = (r) => ({
  name: r.name,
  request: { method: r.method, header: pmKv(r.headers), url: r.url, body: pmBody(r.body), auth: pmAuth(r.auth) },
});

export function exportPostman(source, { includeSecrets = false } = {}) {
  const p = includeSecrets ? source : stripSecrets(structuredClone(source));
  const env = p.envs.find((e) => e.id === p.activeEnv);
  return JSON.stringify({
    info: { name: p.name, schema: POSTMAN_SCHEMA },
    auth: pmAuth(p.auth),
    variable: env ? pmKv(env.vars) : [],
    item: [...p.folders.map((f) => ({ name: f.name, auth: pmAuth(f.auth), item: f.requests.map(pmItem) })), ...p.requests.map(pmItem)],
  }, null, 2);
}

// ---- Import (either format) → a new, normalized project with fresh ids
// report (postman.js newReport) is filled with what a Postman collection had that the project doesn't.
export function importCollection(text, report = newReport()) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Not a JSON file'); }
  return projectFrom(data, report);
}

// Any file a project can be made from, parsed. An Insomnia file can hold several collections. → [{ project, report }]
export function importProjects(data) {
  if (isInsomniaCollection(data)) return projectsFromInsomnia(data);
  if (data?.files || isBrunoCollection(data)) return [projectFromBruno(data)];
  const report = newReport();
  return [{ project: projectFrom(data, report), report }];
}

function projectFrom(data, report) {
  if ((data?.format === NATIVE_FORMAT || data?.format === LEGACY_FORMAT) && data.project) { const p = normalizeProject(data.project); p.aws.filesDir = ''; p.noteDatabases = {}; for (const x of p.jobCauses) x.folder = ''; return reId(p); } // a folder on someone else's computer
  if (isPostmanCollection(data)) return projectFromPostman(data, report);
  throw new Error(postmanProblem(data) || insomniaProblem(data) || 'Unrecognised collection format (expected this app\'s export, or a Postman v2, Insomnia or Bruno collection)');
}

function reId(p) {
  p.id = uid();
  const envIds = new Map(p.envs.map((e) => [e.id, (e.id = uid())]));
  p.activeEnv = envIds.get(p.activeEnv) ?? p.envs[0]?.id ?? null;
  schedulesOff(p); for (const x of p.schedules) { x.id = uid(); x.envId = envIds.get(x.envId) || ''; }
  for (const x of p.watches) x.id = uid();
  const folderIds = new Map(p.folders.map((f) => [f.id, (f.id = uid())]));
  for (const x of p.dashboard) if (x.folder) x.folder = folderIds.get(x.folder) || x.folder;
  for (const r of [...p.requests, ...p.folders.flatMap((f) => f.requests)]) r.id = uid();
  renewFakeIds(p);
  return p;
}
