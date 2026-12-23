// Reading Postman files: a collection (v2.0 / v2.1) → a new project, an environment → an environment of a project.
// Insomnia and Bruno collections come through here too, turned into Postman's shape first (insomnia.js, bruno.js).
// Nothing is dropped silently: what has no place in this app, and what needs a look after the import, goes into
// the report that the import shows (actions/io.js).
import { b64utf8 } from './http.js';
import { splitUrl } from './query.js';
import { uid, normalizeProject, newReq, addEnv } from './store.js';
import { newTokenSource } from './tokens.js';
import { encodeKeepingVars, resolve } from './vars.js';
import { isDynamic, VAR_SOURCE } from '../shared/dynvars.js';

// { left: [Item] (not imported), check: [Item] (imported, but look at it), tokenSources: [TokenSource] to add to DB,
//   docs: Markdown of the collection's descriptions ('' = none), from: the app the file is from };  Item: { text, where: [name] }
export const newReport = (from = 'Postman') => ({ left: [], check: [], tokenSources: [], docs: '', from });
// On an item (request): fields of this app's own that Postman has no place for, such as extract rules. A symbol, so no file can set it.
export const OWN_FIELDS = Symbol('own fields');
export function note(list, text, where) {
  let item = list.find((x) => x.text === text);
  if (!item) list.push(item = { text, where: [] });
  if (where && !item.where.includes(where)) item.where.push(where);
}

export const isPostmanCollection = (data) => Array.isArray(data?.item) && !!data.info;
export const isPostmanEnvironment = (data) => Array.isArray(data?.values) && (typeof data.name === 'string' || !!data._postman_variable_scope);
// Why a Postman file can't be read, for the ones that are recognisably Postman's. → string | ''
export function postmanProblem(data) {
  if (Array.isArray(data?.requests) && (Array.isArray(data.order) || Array.isArray(data.folders))) return 'This is a Postman v1 collection. In Postman, export it as Collection v2.1 and import that file';
  if (Array.isArray(data?.collections) && Array.isArray(data?.environments)) return 'This is a Postman data dump. In Postman, export each collection (v2.1) and environment as its own file and import those';
  return '';
}

export const text = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const describe = (d) => text(d && typeof d === 'object' ? d.content : d).trim();
const rows = (list) => (Array.isArray(list) ? list : []).filter(Boolean).map((x) => ({ k: text(x.key), v: text(x.value), on: !x.disabled }));
const variableRows = (list) => (Array.isArray(list) ? list : []).filter(Boolean)
  .map((x) => ({ k: text(x.key ?? x.id), v: text(x.value), on: !x.disabled && x.enabled !== false, ...(x.type === 'secret' && { secret: true }) })).filter((v) => v.k);
// v2.1 auth parameters are [{ key, value }]; v2.0 used an object.
const param = (params, key) => (Array.isArray(params) ? params.find((x) => x?.key === key)?.value : params?.[key]) ?? '';

const AUTH_NAMES = { awsv4: 'AWS Signature', digest: 'Digest', ntlm: 'NTLM', hawk: 'Hawk', oauth1: 'OAuth 1.0', oauth2: 'OAuth 2.0', edgegrid: 'Akamai EdgeGrid', jwt: 'JWT Bearer', asap: 'ASAP', netrc: '.netrc', wsse: 'WSSE' };

// Script features the sandbox doesn't have (postman-api.js); a script that uses one stops with an error there.
// Insomnia's scripts have the same API under the name insomnia.
const UNSUPPORTED_IN_SCRIPTS = [
  [/\b(?:pm|insomnia)\s*\.\s*sendRequest\b/, 'pm.sendRequest'], [/\b(?:pm|insomnia)\s*\.\s*require\b|\brequire\s*\(/, 'require()'], [/\b(?:pm|insomnia)\s*\.\s*cookies\b/, 'pm.cookies'], [/\b(?:pm|insomnia)\s*\.\s*vault\b/, 'pm.vault'],
  [/\b(?:pm|insomnia)\s*\.\s*execution\s*\.\s*(skipRequest|runRequest|location)\b/, 'pm.execution.skipRequest, runRequest or location'], [/\.\s*jsonSchema\s*\(|\btv4\b|\bnew\s+Ajv\b/, 'JSON schema checks'],
  [/\bCryptoJS\b/, 'CryptoJS'], [/\bcheerio\b/, 'cheerio'], [/\bmoment\s*\(/, 'moment'], [/\bxml2Json\b/, 'xml2Json'], [/(^|[^\w$.])_\s*\.\s*\w+\s*\(/, 'lodash'],
  [/\b(?:pm|insomnia)\s*\.\s*visualizer\b/, 'pm.visualizer'], [/\b(?:pm|insomnia)\s*\.\s*(environment|globals|collectionVariables|variables)\s*\.\s*(clear|name)\b/, "a scope's clear() or name"], [/\bsetTimeout\s*\(|\bsetInterval\s*\(/, 'setTimeout / setInterval (not waited for)'],
];

export function projectFromPostman(data, report = newReport()) {
  const { left, check, from } = report;
  const p = normalizeProject({ id: uid(), name: text(data.info.name) || 'Imported collection' });
  const docs = []; // Markdown sections
  const varRows = variableRows(data.variable);
  const env = () => p.envs.find((e) => e.collectionVars) || (() => { const e = addEnv(p, 'Collection variables'); e.collectionVars = true; e.vars = varRows; return e; })();
  if (varRows.length) env();

  // A credential the app has no secret field for (a header, a token request's body) goes in a secret variable:
  // masked on screen, encrypted on disk, left out of exports. One that is already a {{variable}} stays as it is.
  const secretVar = (name, value) => {
    const v = text(value);
    if (!v || v.includes('{{')) return v;
    const vars = env().vars, had = vars.find((x) => x.secret && x.imported === name && x.v === v);
    if (had) return `{{${had.k}}}`;
    let k = name;
    for (let n = 2; vars.some((x) => x.k === k); n++) k = `${name}${n}`;
    vars.push({ k, v, on: true, secret: true, imported: name });
    return `{{${k}}}`;
  };

  const oauth2 = (o, where) => {
    const grant = param(o, 'grant_type'), url = text(param(o, 'accessTokenUrl')), token = text(param(o, 'accessToken'));
    if (['client_credentials', 'password_credentials'].includes(grant) && url) {
      const id = text(param(o, 'clientId')), secret = text(param(o, 'clientSecret')), scope = text(param(o, 'scope'));
      const form = [{ k: 'grant_type', v: grant === 'client_credentials' ? grant : 'password', on: true }], headers = [];
      if (grant === 'password_credentials') form.push({ k: 'username', v: text(param(o, 'username')), on: true }, { k: 'password', v: secretVar('oauthPassword', param(o, 'password')), on: true });
      if (scope) form.push({ k: 'scope', v: scope, on: true });
      const inBody = param(o, 'client_authentication') === 'body', hasVars = `${id}${secret}`.includes('{{');
      if (!inBody && !hasVars && secret) headers.push({ k: 'Authorization', v: `Basic ${secretVar('oauthClientBasic', b64utf8(`${id}:${secret}`))}`, on: true });
      else {
        form.push({ k: 'client_id', v: id, on: true });
        if (secret) form.push({ k: 'client_secret', v: secretVar('oauthClientSecret', secret), on: true });
        if (!inBody && secret) note(check, 'OAuth 2.0 token requests now send the client id and secret in the body, not in a Basic header. Change the token source if the server refuses that', where);
      }
      const extra = param(o, 'tokenRequestParams');
      if (Array.isArray(extra) && extra.length) note(left, 'Extra OAuth 2.0 token request parameters', where);
      const prefix = text(param(o, 'headerPrefix')).trim();
      if (param(o, 'addTokenTo') === 'queryParams' || (prefix && prefix !== 'Bearer')) note(check, `The OAuth 2.0 token is sent as "Authorization: Bearer", where ${from} put it in the URL or used another prefix`, where);
      const fields = { method: 'POST', url: withScheme(url), headers, body: { type: 'form', text: '', form } };
      const same = report.tokenSources.find((t) => t.url === fields.url && JSON.stringify([t.headers, t.body.form]) === JSON.stringify([headers, form]));
      const source = same || newTokenSource({ ...fields, name: `${text(param(o, 'tokenName')) || p.name} (OAuth 2.0)` });
      if (!same) report.tokenSources.push(source);
      note(check, 'OAuth 2.0 became a token source, which fetches the token when needed (Token sources page)', where);
      return { type: 'token', sourceId: source.id };
    }
    if (token) {
      note(check, 'OAuth 2.0 was imported as the bearer token saved in the file. It is not renewed when it expires', where);
      return { type: 'bearer', token };
    }
    note(left, 'OAuth 2.0 sign-in, so these are sent without a token', where);
    return { type: 'none' };
  };

  // → { auth, apiKey } for one level; null = nothing set here, so it inherits. An auth type the app doesn't have
  // becomes "none", not "inherit", so another level's credentials are never sent in its place.
  const authOf = (auth, where) => {
    if (!auth?.type) return null;
    const o = auth[auth.type];
    if (auth.type === 'bearer') return { auth: { type: 'bearer', token: text(param(o, 'token')) } };
    if (auth.type === 'basic') return { auth: { type: 'basic', user: text(param(o, 'username')), pass: text(param(o, 'password')) } };
    if (auth.type === 'noauth') return { auth: { type: 'none' } };
    if (auth.type === 'oauth2') return { auth: oauth2(o, where) };
    if (auth.type === 'apikey') {
      const inQuery = param(o, 'in') === 'query', name = text(param(o, 'key'));
      if (!name) { note(left, 'API key auth without a key name', where); return { auth: { type: 'none' } }; }
      note(check, `API key auth became a ${inQuery ? 'URL parameter' : 'header'} on each request that uses it, with the key in a secret variable`, where);
      return { auth: { type: 'none' }, apiKey: { inQuery, name, value: secretVar('apiKey', param(o, 'value')) } };
    }
    note(left, `${AUTH_NAMES[auth.type] || auth.type} auth, so these are sent without it`, where);
    return { auth: { type: 'none' } };
  };

  // → { pre, post }: this item's scripts
  const scriptsOf = (item, where) => {
    const out = { pre: '', post: '' };
    for (const e of Array.isArray(item.event) ? item.event : []) {
      const phase = { prerequest: 'pre', test: 'post' }[e?.listen];
      const exec = typeof e?.script === 'string' ? e.script : [].concat(e?.script?.exec ?? []).join('\n');
      if (e?.script?.src) note(left, 'Scripts kept in a separate file', where);
      if (!exec.trim()) continue;
      if (!phase || e.disabled) { note(left, phase ? 'Scripts that were turned off' : `"${e?.listen}" scripts`, where); continue; }
      out[phase] += (out[phase] && '\n\n') + exec;
      for (const [re, name] of report.unsupportedInScripts || UNSUPPORTED_IN_SCRIPTS) if (re.test(exec)) note(check, `Scripts use ${from === 'Insomnia' ? name.replace(/^pm\b/, 'insomnia') : name}, which this app doesn't have. Change them before you rely on these requests`, where);
    }
    return out;
  };
  // Folders have no scripts here, so theirs go in front of each request's own, in a scope of their own.
  const withFolderScripts = (chain, own, phase) => [
    ...chain.filter((c) => c.scripts[phase]).map((c) => `// From the ${from} folder "${c.name.replace(/\s+/g, ' ')}"\nawait (async () => {\n${c.scripts[phase]}\n})();`), own[phase],
  ].filter(Boolean).join('\n\n');

  const bodyOf = (body, method, headers, where) => {
    const none = { type: 'none', text: '', form: [] };
    if (!body?.mode) return none;
    const content = body[body.mode];
    const empty = content == null || content === '' || (typeof content === 'object' && !Object.keys(content).length);
    if (body.disabled) { if (!empty) note(left, 'Bodies that were turned off', where); return none; }
    if (!empty && ['GET', 'HEAD'].includes(method) && body.mode !== 'graphql') note(check, "GET and HEAD requests with a body: it was imported, but this app doesn't send it", where);
    if (body.mode === 'urlencoded') {
      // v2.0 files can hold the encoded text instead of rows.
      return typeof content === 'string' ? { type: 'form', text: '', form: [...new URLSearchParams(content)].map(([k, v]) => ({ k, v, on: true })) } : { type: 'form', text: '', form: rows(content) };
    }
    if (body.mode === 'formdata') {
      const form = (Array.isArray(content) ? content : []).filter(Boolean).flatMap((x) => {
        const row = { k: text(x.key), on: !x.disabled, ...(x.contentType && { type: text(x.contentType) }) };
        if (x.type !== 'file') return [{ ...row, v: text(x.value) }];
        note(check, "Files to upload: check their paths, which are from the computer the collection was made on", where);
        const files = [].concat(x.src ?? x.value ?? '').map(text);
        return (files.length ? files : ['']).map((v) => ({ ...row, v, file: true }));
      });
      return { type: 'multipart', text: '', form };
    }
    if (body.mode === 'file') {
      const src = text(typeof content === 'string' ? content : content?.src);
      if (!src && content?.content) return { type: 'raw', text: text(content.content), form: [] };
      note(check, "Files to upload: check their paths, which are from the computer the collection was made on", where);
      return { ...none, type: 'binary', file: src };
    }
    if (body.mode === 'raw') {
      const language = body.options?.raw?.language, given = headers.find((h) => h.on && h.k.toLowerCase() === 'content-type');
      // Postman sends these types by itself; here only JSON bodies get one.
      const type = { xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' }[language];
      if (type && !given && text(content)) headers.push({ k: 'Content-Type', v: type, on: true });
      return { type: language === 'json' || (!language && /json/i.test(given?.v || '')) ? 'json' : 'raw', text: text(content), form: [] };
    }
    if (body.mode !== 'graphql' && !empty) note(left, `"${body.mode}" bodies`, where);
    return none;
  };

  const urlOf = (u, where) => {
    if (!u) return '';
    if (typeof u === 'string') return withScheme(u);
    const joined = (x, by) => (Array.isArray(x) ? x.map((s) => text(typeof s === 'object' ? s?.value : s)).join(by) : text(x));
    const query = (Array.isArray(u.query) ? u.query : []).filter(Boolean);
    let url = text(u.raw);
    if (!url && u.host) {
      const on = query.filter((q) => !q.disabled).map((q) => (q.value == null ? text(q.key) : `${text(q.key)}=${text(q.value)}`)).join('&'), path = joined(u.path, '/');
      url = `${u.protocol ? `${text(u.protocol).replace(/:?\/*$/, '')}://` : ''}${joined(u.host, '.')}${u.port ? `:${u.port}` : ''}${path ? `/${path.replace(/^\//, '')}` : ''}${on ? `?${on}` : ''}${u.hash ? `#${u.hash}` : ''}`;
    }
    const off = query.filter((q) => q.disabled && q.key);
    if (off.length) note(left, 'URL parameters that were turned off', `${where} (${off.map((q) => q.key).join(', ')})`);
    // Path variables (/pets/:id) aren't a thing here: the value goes in the URL, or a {{variable}} where there is none.
    const values = new Map((Array.isArray(u.variable) ? u.variable : []).filter(Boolean).map((v) => [text(v.key ?? v.id), text(v.value)]));
    const { base, query: q, hash } = splitUrl(url);
    let filled = false;
    const path = base.replace(/\/:([^/:?#]+)(?=\/|$)/g, (m, name) => {
      if (!values.has(name)) return m;
      filled = true;
      const v = values.get(name), k = name.replace(/[^\w.-]/g, '_');
      if (!v) note(check, 'Path variables without a value became {{variables}} to define in the environment', `${where} (${k})`);
      return `/${v ? encodeKeepingVars(v) : `{{${k}}}`}`;
    });
    if (filled) note(check, 'Path variables (/:id) were written into the URL', where);
    return withScheme(path + (q ? `?${q}` : '') + hash);
  };

  const optionsOf = (behavior, where) => {
    const out = {};
    for (const [k, v] of Object.entries(behavior || {})) {
      if (k === 'followRedirects') out.followRedirects = v !== false;
      else if (k === 'strictSSL') { if (v === false) note(check, `Certificate checks were turned off in ${from}. Here that is set per environment, under Network`, where); }
      else if (!['disableBodyPruning', 'disabledSystemHeaders'].includes(k) || (v && (typeof v !== 'object' || Object.values(v).some(Boolean)))) note(left, `The "${k}" setting`, where);
    }
    return out;
  };

  const requestOf = (item, ctx) => {
    const req = typeof item.request === 'string' ? { url: item.request } : item.request || {};
    const where = [...ctx.path, text(item.name) || 'Imported'].join(' / ');
    let method = text(req.method || 'GET').toUpperCase(), url = urlOf(req.url, where), auth = { type: 'inherit' }, apiKey = ctx.apiKey;
    const headers = typeof req.header === 'string'
      ? req.header.split(/\r?\n/).filter((l) => l.includes(':')).map((l) => ({ k: l.slice(0, l.indexOf(':')).trim(), v: l.slice(l.indexOf(':') + 1).trim(), on: true }))
      : rows(req.header);
    const body = bodyOf(req.body, method, headers, where);
    const own = authOf(req.auth, where);
    if (own) ({ auth, apiKey } = own);
    if (apiKey?.inQuery) {
      const { base, query, hash } = splitUrl(url);
      url = `${base}?${query ? `${query}&` : ''}${encodeKeepingVars(apiKey.name)}=${encodeKeepingVars(apiKey.value)}${hash}`;
    } else if (apiKey) headers.push({ k: apiKey.name, v: apiKey.value, on: true });
    const scripts = scriptsOf(item, where);
    const fields = {
      name: text(item.name) || url || 'Imported', method, url, headers, body, auth, options: { ...ctx.options, ...optionsOf(item.protocolProfileBehavior, where) },
      scripts: { pre: withFolderScripts(ctx.scripts, scripts, 'pre'), post: withFolderScripts(ctx.scripts, scripts, 'post') },
    };
    if (req.body?.mode === 'graphql' && !req.body.disabled) {
      const g = req.body.graphql || {};
      if (method !== 'POST') note(check, `GraphQL requests are sent as POST here`, `${where} (${method})`);
      Object.assign(fields, { kind: 'graphql', method: 'POST', graphql: { query: text(g.query), variables: text(g.variables), ...(g.operationName && { operationName: text(g.operationName) }) } });
    }
    if (Array.isArray(item.response) && item.response.length) note(left, 'Saved example responses', `${where} (${item.response.length})`);
    if (req.proxy || req.certificate) note(left, 'Proxy and certificate settings of single requests. Here they are set per environment, under Network', where);
    const described = [['Path', req.url?.variable], ['Parameter', req.url?.query], ['Header', req.header], ['Field', req.body?.urlencoded], ['Field', req.body?.formdata]]
      .flatMap(([kind, list]) => (Array.isArray(list) ? list : []).filter((x) => x?.key && describe(x.description)).map((x) => `- ${kind} \`${x.key}\`: ${describe(x.description).replace(/\s*\n\s*/g, ' ')}`));
    const about = [describe(req.description) || describe(item.description), described.join('\n')].filter(Boolean).join('\n\n');
    if (about) docs.push(`## ${where}\n\n\`${fields.method} ${splitUrl(url).base}\`\n\n${about}`);
    const mine = item[OWN_FIELDS];
    return newReq({ ...fields, ...mine, options: { ...fields.options, ...mine?.options } });
  };

  // Our model has one folder level, so nested Postman folders become "Parent / Child" folders.
  // ctx: what the levels above set: { path, folder, auth, apiKey, scripts: [{ name, scripts }], options }
  const walk = (items, ctx) => {
    for (const item of items) {
      if (!item) continue;
      if (!Array.isArray(item.item)) { (ctx.folder || p).requests.push(requestOf(item, ctx)); continue; }
      const path = [...ctx.path, text(item.name) || 'Folder'], where = path.join(' / ');
      const own = authOf(item.auth, where), { auth, apiKey } = own || ctx;
      const about = describe(item.description);
      if (about) docs.push(`## ${where}\n\n${about}`);
      if (variableRows(item.variable).length) note(left, 'Variables of folders', `${where} (${variableRows(item.variable).map((v) => v.k).join(', ')})`);
      const folder = { id: uid(), name: where, auth, requests: [] };
      if (!item.item.length || item.item.some((x) => !Array.isArray(x?.item))) p.folders.push(folder);
      walk(item.item, { path, folder, auth, apiKey, scripts: [...ctx.scripts, { name: where, scripts: scriptsOf(item, where) }], options: { ...ctx.options, ...optionsOf(item.protocolProfileBehavior, where) } });
    }
  };

  const top = authOf(data.auth, 'The whole collection');
  p.auth = top?.auth || { type: 'none' };
  p.scripts = scriptsOf(data, 'The whole collection');
  if (describe(data.info.description)) docs.push(describe(data.info.description));
  walk(data.item, { path: [], folder: null, auth: { type: 'inherit' }, apiKey: top?.apiKey, scripts: [], options: optionsOf(data.protocolProfileBehavior, 'The whole collection') });

  for (const v of varRows) delete v.imported;
  noteFilledIn(fillIn(varRows), check);
  const used = new Set([...JSON.stringify([p.folders, p.requests, p.envs]).matchAll(/\{\{\s*([^{}"\\]+?)\s*\}\}/g)].map((m) => m[1]));
  const nameOk = new RegExp(`^${VAR_SOURCE}$`);
  for (const name of used) {
    if (name.startsWith('$')) { if (!isDynamic(name)) note(left, `${from}'s random values that this app doesn't make. They are sent as written`, `{{${name}}}`); }
    else if (!nameOk.test(`{{${name}}}`)) note(check, 'Variable names with spaces or symbols are not filled in here. Rename them using letters, digits, "_", "-" and "."', `{{${name}}}`);
  }
  if (docs.length) report.docs = `# ${p.name}\n\n${docs.join('\n\n')}\n`;
  return normalizeProject(p);
}

// Postman fills in {{variables}} inside a variable's value when sending; this app doesn't, so it is done here. The
// row keeps what it was made from (template), for an environment that sets the inner variable differently.
// → { filled: [names], unknown: [names whose value still has a {{…}}] }
function fillIn(vars) {
  const byName = new Map(vars.filter((v) => v.on).map((v) => [v.k, v])), original = new Map(vars.map((v) => [v, v.v])), out = { filled: [], unknown: [] };
  const expand = (row, within) => original.get(row).replace(new RegExp(VAR_SOURCE, 'g'), (m, name) => {
    const inner = byName.get(name);
    if (!inner || within.includes(inner)) return m;
    if (inner.secret) within[0].secret = true;
    return expand(inner, [...within, inner]);
  });
  for (const row of vars) {
    if (!row.v.includes('{{')) continue;
    const wasSecret = row.secret, v = expand(row, [row]);
    if (v !== row.v) {
      if (!wasSecret) row.template = row.v; // a secret's own text is only ever kept in v, which is encrypted
      row.v = v; out.filled.push(row.k);
    }
    if (v.includes('{{')) out.unknown.push(row.k);
  }
  return out;
}
function noteFilledIn({ filled, unknown }, check) {
  for (const k of filled) note(check, 'Variables made from other variables were filled in with their current values, and no longer follow them', `{{${k}}}`);
  for (const k of unknown) note(check, "Variables whose value holds a {{variable}} that isn't in the file. That part is sent as written", `{{${k}}}`);
}

// Postman assumes http:// when a URL has no scheme; this app needs one.
const withScheme = (url) => (!url || /^([a-z][\w+.-]*:\/\/|\{\{|\/)/i.test(url) ? url : `http://${url}`);

// Adds a Postman environment (or globals) file to a project as a new environment and makes it the active one.
// Only one environment is active here, while Postman also looks in the collection's variables, so the ones this
// environment doesn't set are copied in. → { env, copied: number }
export function addPostmanEnvironment(p, data, report = newReport()) {
  const wanted = text(data.name) || (data._postman_variable_scope === 'globals' ? 'Globals' : 'Imported environment');
  let name = wanted;
  for (let n = 2; p.envs.some((e) => e.name === name); n++) name = `${wanted} (${n})`;
  const base = p.envs.find((e) => e.collectionVars);
  const env = addEnv(p, name);
  env.vars = variableRows(data.values);
  for (const v of env.vars) if (v.on && !v.v) note(report.check, report.from === 'Postman' ? 'Variables without a value. Postman leaves out values that were only kept on that computer'
    : report.from === 'Bruno' ? 'Variables without a value. Bruno keeps secret values out of its files, so fill these in' : 'Variables without a value', `{{${v.k}}}`);
  const missing = (base?.vars || []).filter((v) => v.on && !env.vars.some((x) => x.k === v.k && x.on));
  env.vars = env.vars.filter((v) => v.on || !missing.some((x) => x.k === v.k));
  // A copied value made from other variables is made again, from this environment's; unless it was edited since.
  const known = Object.fromEntries((base?.vars || []).filter((v) => v.on).map((v) => [v.k, v.v]));
  env.vars.push(...missing.map(({ template, ...v }) => ({ ...v, v: template && resolve(template, known) === v.v ? template : v.v })));
  noteFilledIn(fillIn(env.vars), report.check);
  p.activeEnv = env.id;
  return { env, copied: missing.length };
}

// The reports of several collections as one, with each name after its collection's. reports: [{ name, report }]
export function mergeReports(reports) {
  const out = newReport(reports[0]?.report.from);
  for (const { name, report } of reports) for (const k of ['left', 'check']) for (const x of report[k]) for (const w of x.where.length ? x.where : ['']) note(out[k], x.text, w ? `${name}: ${w}` : name);
  return out;
}

// The report as Markdown, for keeping it as a note.
export function reportMarkdown(title, { left, check }) {
  const list = (heading, items) => (items.length ? `## ${heading}\n\n${items.map((x) => `- [ ] ${x.text}${x.where.length ? `\n${x.where.map((w) => `  - ${w}`).join('\n')}` : ''}`).join('\n')}\n` : '');
  return [`# ${title}\n`, list('Not imported', left), list('Imported, but check', check)].filter(Boolean).join('\n');
}
