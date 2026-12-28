// Project Commands: what the .vscode files of a project offer (commandfile.js reads them, main/projectcommands.js finds them), and
// what can be made of an entry: a query for the read-only database page, a request, a curl command.
import { DB, S, currentPlace, GENERAL } from './store.js';
import { baseName, onePath } from './files.js';
import { relPath } from '../shared/paths.js';
import { readEntries } from './commandfile.js';
import { requestFieldsFor, variablesFor } from './openapi/generate.js';
import { signIn, docList } from './apidocs.js';
import { tokenize, toCurl } from './curl.js';

export const KINDS = [['commands', 'Commands'], ['sql', 'SQL'], ['endpoints', 'Endpoints'], ['swagger', 'Swagger']];
export const FILE_OF = { commands: 'commands.json', sql: 'sql-commands.json', endpoints: 'endpoints.json' };

export function foldersNow() {
  const p = currentPlace(), own = p.id === GENERAL && !p.codeFolder ? S.commands.here : [p.codeFolder];
  const all = DB.settings.commandsAll ? [...DB.projects.map((x) => x.codeFolder), ...(p.id === GENERAL ? own : [])] : own;
  return [...new Set(all.filter(Boolean).map(onePath))];
}

// main's answer → S.commands.files / services / problems, ready to show
export function take(found, folders) {
  const problems = [], files = [];
  const names = [...found.files, ...found.services].map((f) => baseName(f.dir));
  const nameOf = (dir) => { const name = baseName(dir), top = folders.find((f) => dir === f || dir.startsWith(f + '/') || dir.startsWith(f + '\\')); return { project: name, where: new Set([...found.files, ...found.services].filter((_f, i) => names[i] === name).map((f) => f.dir)).size > 1 && top && dir !== top ? relPath(top, dir) : '' }; };
  for (const f of found.files) {
    const at = { path: f.path, dir: f.dir, kind: f.kind, ...nameOf(f.dir) };
    if (f.error) { problems.push({ ...at, why: f.error }); continue; }
    try {
      const { entries, odd } = readEntries(f.text, f.kind);
      if (odd.length) problems.push({ ...at, why: `${odd.slice(0, 3).join('; ')}${odd.length > 3 ? '; …' : ''}. The others are listed.` });
      files.push({ ...at, seen: { mtimeMs: f.mtimeMs, size: f.size }, entries });
    } catch (err) { problems.push({ ...at, why: err.message }); }
  }
  return { files, problems, services: found.services.map((s) => ({ ...s, ...nameOf(s.dir) })) };
}

const fits = (query, ...texts) => { const all = texts.join(' ').toLowerCase(); return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => all.includes(w)); };
// What a tab lists: [{ project, where, dir, path, categories: [{ name, entries }] }], as filtered
export function grouped(kind, query = '') {
  return S.commands.files.filter((f) => f.kind === kind).map((f) => {
    const by = new Map();
    for (const e of f.entries) if (fits(query, f.project, e.name, e.category, e.description, e.command || '', e.url || '', e.method || '')) { if (!by.has(e.category)) by.set(e.category, []); by.get(e.category).push(e); }
    return { ...f, categories: [...by].map(([name, entries]) => ({ name, entries })).sort((a, b) => (a.name === 'Other') - (b.name === 'Other')) };
  }).filter((f) => f.categories.length);
}

// Where the Swagger tab's documents come from: the services found, and the address entered by hand. → [{ name, location, meta }], meta
// being the copy read last (apidocs.js docList). Services at the same address (the default port, usually) are one.
export function docSources() {
  const by = new Map(), { project, opened } = docList(), mine = currentPlace().docsUrl;
  for (const s of S.commands.services) if (s.docs) by.set(s.docs, [...(by.get(s.docs) || []), s.project]);
  if (mine && !by.has(mine)) by.set(mine, [mine.replace(/^https?:\/\//i, '')]);
  return [...by].map(([location, names]) => ({ name: [...new Set(names)].join(', '), location, meta: [...project, ...opened].find((d) => d.source.location === location) || null }));
}

export const keyOf = (path, index) => `${path}#${index}`;
export function entryAt(key) {
  const cut = key.lastIndexOf('#'), file = S.commands.files.find((f) => f.path === key.slice(0, cut));
  const entry = file?.entries.find((e) => e.index === +key.slice(cut + 1));
  return entry ? { file, entry } : null;
}

// ---- SQL
const LIST_TABLES = `SELECT table_schema AS schema, table_name AS name, table_type AS type\nFROM information_schema.tables\nWHERE table_schema NOT IN ('pg_catalog', 'information_schema')\nORDER BY 1, 2`;
const SQL = /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(select|with|show|explain|table|values|insert|update|delete|merge|create|alter|drop|truncate|call|do)\b/i;
// The query in a line written for a shell (psql … -c "…") or plain SQL → { sql, database } or { why } it can't run on the Database page.
export function sqlOf(command) {
  if (SQL.test(command)) return { sql: command.trim(), database: '' };
  const outside = command.replace(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, 'x');
  const words = tokenize(command.trim());
  while (/^[A-Za-z_]\w*=/.test(words[0] || '')) words.shift();
  if (!/^(?:.*[\\/])?psql(?:\.exe)?$/i.test(words[0] || '')) return { why: 'it is neither SQL nor a psql command' };
  if (/[|;&<>`\n]|\$\(/.test(outside)) return { why: 'it does more than one psql command' };
  let sql = null, database = '';
  for (let i = 1; i < words.length; i++) {
    const w = words[i], m = /^(--command|--dbname|--file)=([\s\S]*)$/.exec(w) || /^(-[cdf])([\s\S]+)$/.exec(w), key = m ? m[1] : w, value = () => (m ? m[2] : words[++i]);
    if (key === '-c' || key === '--command') { if (sql != null) return { why: 'it runs more than one query' }; sql = value() ?? ''; }
    else if (key === '-d' || key === '--dbname') database = value() || '';
    else if (key === '-f' || key === '--file') return { why: 'it runs a file' };
  }
  if (!sql?.trim()) return { why: 'it has no query (psql -c "…")' };
  if (/^\s*\\dt\+?\s*$/.test(sql)) return { sql: LIST_TABLES, database };
  if (/^\s*\\/.test(sql)) return { why: `${sql.trim().split(/\s/)[0]} is a command of psql itself` };
  return { sql: sql.trim(), database };
}

// ---- endpoints
export const TOKEN = /\$AUTH_TOKEN\b|\$\{AUTH_TOKEN\}/g;
// A curl command for a shell. The token stays the variable $AUTH_TOKEN, never its value.
export function curlFor({ method, url, headers = {}, body = '', bodyParts = null, token = false }) {
  const all = { ...headers };
  if (token && !Object.keys(all).some((k) => k.toLowerCase() === 'authorization')) all.Authorization = 'Bearer $AUTH_TOKEN';
  const open = ([, v]) => v.search(TOKEN) >= 0, quote = (s) => `"${s.replace(/[\\"`]/g, '\\$&').replace(/\$(?!AUTH_TOKEN\b|\{AUTH_TOKEN\})/g, '\\$')}"`;
  const s = toCurl({ method, url, headers: Object.fromEntries(Object.entries(all).filter((h) => !open(h))), body, bodyParts });
  return s + Object.entries(all).filter(open).map(([k, v]) => ` \\\n  -H ${quote(`${k}: ${v}`)}`).join('');
}
// The same for an operation of an API document, with example values.
export function operationCurl(a, op, server) {
  const f = requestFieldsFor(a, op, null), vars = Object.fromEntries(variablesFor(a, [op]).map((v) => [v.k, encodeURIComponent(v.v)]));
  const url = f.url.replace(/\{\{([^}]+)\}\}/g, (m, k) => (k === 'baseUrl' ? String(server || '').replace(/\/$/, '') : vars[k] ?? m)), form = f.body.form.map((x) => `${encodeURIComponent(x.k)}=${encodeURIComponent(x.v)}`).join('&');
  const type = { json: 'application/json', form: 'application/x-www-form-urlencoded' }[f.body.type], headers = Object.fromEntries(f.headers.filter((h) => h.on).map((h) => [h.k, h.v]));
  if (type && !named(headers, 'content-type')) headers['Content-Type'] = type;
  return curlFor({ method: f.method, url, headers, body: f.body.type === 'form' ? form : f.body.type === 'multipart' ? '' : f.body.text, bodyParts: f.body.type === 'multipart' ? f.body.form.map((x) => ({ name: x.k, ...(x.file ? { file: 'FILE' } : { value: x.v }) })) : null,
    token: signIn(a, op).some((alt) => alt.some((n) => /^(Bearer|OAuth|OpenID)/.test(n.how))) });
}
const isJson = (text) => { try { JSON.parse(text); return true; } catch { return false; } };
const named = (headers, name) => Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1] || '';
export const endpointUrl = (e) => (/^(https?:)?\/\//i.test(e.url) || /^\{\{/.test(e.url) ? e.url : `{{baseUrl}}/${e.url.replace(/^\/+/, '')}`);
// The fields of a request (store.js newReq). $AUTH_TOKEN becomes the environment variable {{AUTH_TOKEN}}.
export function requestFrom(e) {
  const json = /json/i.test(named(e.headers, 'content-type')) || (!named(e.headers, 'content-type') && isJson(e.payload));
  return { name: e.name, method: e.method, url: endpointUrl(e), headers: Object.entries(e.headers).filter(([k]) => !(json && /^content-type$/i.test(k))).map(([k, v]) => ({ k, v: v.replace(TOKEN, '{{AUTH_TOKEN}}'), on: true })),
    body: { type: !e.payload ? 'none' : json ? 'json' : 'raw', text: e.payload, form: [] } };
}
// 'Name: value' lines ⇄ headers
export const headerLines = (h) => Object.entries(h || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
export function headersFrom(text) { return Object.fromEntries(text.split('\n').map((l) => /^\s*([^:\s][^:]*?)\s*:\s*(.*?)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]])); }
// A credential written out in full: these files are shared through Git.
export const secretIn = (headers) => Object.entries(headers).find(([k, v]) => /^(authorization|cookie|.*(token|api-?key|secret|password).*)$/i.test(k) && v.replace(/^(bearer|basic)\s+/i, '') && !/\$|\{\{/.test(v))?.[0] || '';
