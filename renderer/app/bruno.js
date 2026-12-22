// Reading Bruno collections: a collection's folder (.bru files, or the OpenCollection YAML files that newer versions
// write), or one exported to a JSON or YAML file. All become the shape of Bruno's JSON export first, and then a
// project by way of postman.js (see importing.js).
import { bruEnvironment, bruRequest, bruRoot } from './bru.js';
import { buildProject, grpcTarget, localVariables, newReport, OWN_FIELDS, withDefaultScheme, withParams } from './importing.js';
import { note, text } from './postman.js';
import { isAbsPath, joinPath } from '../shared/paths.js';

const isOpenCollection = (data) => !!data?.opencollection && typeof data === 'object';
export const isBrunoCollection = (data) => isOpenCollection(data) || (Array.isArray(data?.items) && String(data.version) === '1' && typeof data.name === 'string');
export const isBrunoEnvironment = (data) => !isBrunoCollection(data) && ((Array.isArray(data?.variables) && typeof data.name === 'string') || (data?.info?.type === 'bruno-environment' && Array.isArray(data.environments)));

const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const row = (x) => ({ name: text(x.name), value: text(x.value), on: x.enabled !== false, description: text(x.description) });
const toPostman = (x) => ({ key: x.name, value: x.value, disabled: !x.on, description: x.description });

// ---- OpenCollection (YAML) → the shape of the JSON export
const words = (d) => text(d && typeof d === 'object' ? d.content : d);
const chosen = (v, key) => (Array.isArray(v) ? (v.find((x) => x?.selected) || v[0])?.[key] : v); // one of several variants
const ocRow = (x) => { const v = chosen(x.value, 'value'); return { name: x.name, value: v && typeof v === 'object' && 'data' in v ? v.data : v, enabled: !x.disabled, secret: x.secret === true, description: words(x.description) }; };
const ocScript = (list_, type) => list(list_).filter((x) => x.type === type).map((x) => text(x.code)).join('\n\n');
function ocAuth(a) {
  if (!a) return undefined;
  if (typeof a === 'string') return { mode: a };
  if (a.type === 'apikey') return { mode: 'apikey', apikey: { ...a, placement: a.placement === 'query' ? 'queryparams' : 'header' } };
  if (a.type !== 'oauth2') return { mode: a.type, [a.type]: a };
  const place = a.tokenConfig?.placement || {};
  return { mode: 'oauth2', oauth2: { grantType: a.flow === 'resource_owner_password_credentials' ? 'password' : a.flow, accessTokenUrl: a.accessTokenUrl, authorizationUrl: a.authorizationUrl, callbackUrl: a.callbackUrl, scope: a.scope, state: a.state,
    clientId: a.credentials?.clientId, clientSecret: a.credentials?.clientSecret, credentialsPlacement: a.credentials?.placement, username: a.resourceOwner?.username, password: a.resourceOwner?.password,
    tokenPlacement: 'query' in place ? 'url' : 'header', tokenHeaderPrefix: place.header, additionalParameters: { token: list(a.additionalParameters?.accessTokenRequest) } } };
}
const ocShared = (x) => ({
  script: { req: ocScript(x?.scripts, 'before-request'), res: ocScript(x?.scripts, 'after-response') }, tests: ocScript(x?.scripts, 'tests'),
  vars: { req: list(x?.variables).map(ocRow), res: list(x?.actions).filter((a) => a.type === 'set-variable' && a.phase !== 'before-request').map((a) => ({ name: a.variable?.name, value: a.selector?.expression, enabled: !a.disabled })) },
  grpcScripts: list(x?.scripts).some((s) => /^grpc:/.test(s.type)),
});
function ocBody(b) {
  const v = chosen(b, 'body');
  if (!v) return { mode: 'none' };
  const rows = () => list(v.data).map((x) => ({ ...ocRow(x), value: x.value, type: x.type, contentType: x.contentType }));
  if (v.type === 'form-urlencoded') return { mode: 'formUrlEncoded', formUrlEncoded: rows() };
  if (v.type === 'multipart-form') return { mode: 'multipartForm', multipartForm: rows() };
  return { mode: v.type || 'none', [v.type]: v.data };
}
const ocRoot = (x) => ({ meta: { name: x.info?.name, seq: x.info?.seq }, docs: words(x.docs), request: { headers: list(x.request?.headers).map(ocRow), auth: ocAuth(x.request?.auth), ...ocShared(x.request) } });
function ocItem(x) {
  const type = x.info?.type || x.type || (x.items ? 'folder' : ''), common = { name: x.info?.name, seq: x.info?.seq, tags: list(x.info?.tags), description: words(x.info?.description) };
  if (type === 'folder') return { ...common, type: 'folder', root: ocRoot(x), items: list(x.items).map(ocItem) };
  const main = x[type] || {}, kind = { http: 'http-request', graphql: 'graphql-request', grpc: 'grpc-request', websocket: 'ws-request' }[type];
  if (!kind) return { ...common, name: common.name || type, type: type === 'script' ? 'js' : type || 'unknown' };
  const messages = (Array.isArray(main.message) ? main.message.map((m) => ({ selected: m.selected, content: m.message?.data ?? m.message })) : main.message ? [{ content: main.message.data ?? main.message }] : []);
  return { ...common, type: kind, settings: x.settings || {}, examples: list(x.examples), hasApp: !!x.app,
    request: { method: main.method, url: main.url, protoPath: main.protoFilePath, headers: list(main.headers || main.metadata).map(ocRow), params: list(main.params).map((p) => ({ ...ocRow(p), type: p.type })),
      auth: ocAuth(main.auth ?? x.runtime?.auth) || { mode: 'none' }, body: kind === 'graphql-request' ? { mode: 'graphql', graphql: chosen(main.body, 'body') } : kind === 'http-request' ? ocBody(main.body) : { grpc: messages, ws: messages },
      ...ocShared(x.runtime), assertions: list(x.runtime?.assertions).map((a) => ({ name: a.expression, value: [a.operator, a.value].filter((v) => v != null).join(' '), enabled: !a.disabled })), docs: words(x.docs) } };
}
const ocEnvironment = (e) => ({ name: text(e.name), extends: [].concat(e.extends || []), externalSecrets: !!e.externalSecrets, variables: list(e.variables).map(ocRow) });
const ocCollection = (data) => ({ name: text(data.info?.name), root: ocRoot(data), items: list(data.items).map(ocItem), environments: list(data.config?.environments).map(ocEnvironment),
  config: { scripts: data.extensions?.bruno?.scripts, certificates: list(data.config?.clientCertificates).length > 0, proxy: data.config?.proxy?.inherit === false && !data.config.proxy.disabled, importPaths: list(data.config?.protobuf?.importPaths).filter((x) => !x.disabled).map((x) => x.path) } });

const configOf = (c = {}) => ({ scripts: c?.scripts, certificates: list(c?.clientCertificates?.certs).length > 0, proxy: c?.proxy?.enabled === true || (c?.proxy?.inherit === false && !c.proxy.disabled), importPaths: list(c?.protobuf?.importPaths).filter((x) => x.enabled !== false).map((x) => x.path) });

// A collection's folder. files: [{ rel, text } for .bru and .json, { rel, data } for YAML] from main/importfiles.js
function collectionFromFiles(files, report) {
  const at = new Map(files.map((f) => [f.rel, f])), read = (f, fn, ...more) => { try { return fn(f.data ?? f.text, ...more); } catch (err) { note(report.left, 'Files that could not be read', `${f.rel} (${err.message})`); return null; } };
  const main = at.get('opencollection.yml') || at.get('opencollection.yaml'), config = at.get('bruno.json');
  const extra = main ? /\.ya?ml$/ : /\.bru$/;
  const settings = config ? read(config, JSON.parse) || {} : {};
  const top = main ? ocCollection(main.data || {}) : { name: text(settings.name), root: at.has('collection.bru') ? read(at.get('collection.bru'), bruRoot) : null, items: [], environments: [], config: configOf(settings) };
  const folders = new Map([['', top]]);
  const folderAt = (dir) => {
    if (folders.has(dir)) return folders.get(dir);
    const cut = dir.lastIndexOf('/'), parent = folderAt(cut < 0 ? '' : dir.slice(0, cut));
    const own = main ? at.get(`${dir}/folder.yml`) || at.get(`${dir}/folder.yaml`) : at.get(`${dir}/folder.bru`);
    const root = own ? read(own, main ? ocRoot : bruRoot) : null;
    const folder = { type: 'folder', name: root?.meta?.name || dir.slice(cut + 1), seq: root?.meta?.seq, root, items: [] };
    folders.set(dir, folder); parent.items.push(folder);
    return folder;
  };
  for (const f of files) {
    const cut = f.rel.lastIndexOf('/'), dir = cut < 0 ? '' : f.rel.slice(0, cut), base = f.rel.slice(cut + 1), name = base.replace(/\.\w+$/, '');
    if (f.error) { note(report.left, 'Files that could not be read', `${f.rel} (${f.error})`); continue; }
    if (/\.js$/.test(base)) { note(report.left, 'JavaScript files that scripts load with require()', f.rel); continue; }
    if (!extra.test(base) || (!dir && (f === main || base === 'collection.bru'))) continue;
    if (dir === 'environments') { const e = read(f, main ? ocEnvironment : bruEnvironment, name); if (e) top.environments.push({ ...e, name: e.name || name }); continue; }
    if (name === 'folder') { folderAt(dir); continue; }
    const item = read(f, main ? ocItem : bruRequest);
    if (item) folderAt(dir).items.push({ ...item, name: item.name || name });
  }
  return top;
}
const collectionFromJson = (data) => ({ name: data.name, root: data.root, items: data.items, config: configOf(data.brunoConfig),
  environments: list(data.environments).map((e) => ({ ...e, extends: [].concat(e.extends || []), externalSecrets: !!e.externalSecrets })) });

// ---- scripts and checks
const MARK = '// From Bruno: bru, req, res, test and expect work as they do there'; // script-worker.js looks for "// From Bruno"
const API = (names) => new RegExp(`\\b${names}\\s*\\(`);
const UNSUPPORTED_IN_SCRIPTS = [
  [API('bru\\s*\\.\\s*(?:sendRequest|runRequest)'), 'bru.sendRequest or bru.runRequest'], [/\brequire\s*\(\s*(?!['"]chai['"])/, 'require()'], [/^\s*import\s.+\sfrom\s/m, 'import'], [/\bbru\s*\.\s*cookies\b/, 'bru.cookies'],
  [API('bru\\s*\\.\\s*(?:cwd|visualize|getEnvName|getCollectionName|isSafeMode|getOauth2CredentialVar|resetOauth2Credential|deleteAllVars|getAssertionResults|getTestResults)'), 'bru.cwd, getEnvName and other details about the run'],
  [/\bbru\s*\.\s*runner\s*\.\s*skipRequest\b/, 'bru.runner.skipRequest'], [API('req\\s*\\.\\s*(?:setTimeout|getTimeout|setMaxRedirects|getAuthMode|getExecutionMode|getTags|disableParsingResponseJson|onFail|getPathParams)'), 'req.setTimeout, setMaxRedirects, getTags and similar'],
  [API('res\\s*\\.\\s*(?:setBody|getDataBuffer)'), 'res.setBody or getDataBuffer'], [/\.\s*(?:jsonSchema|jsonBody)\b|\.\s*(?:be|a|an)\s*\.\s*json\b/, 'the JSON checks of expect(…)'], [/\bassert\s*[.(]/, "Chai's assert"],
];
// Pieces of script that each had a scope of their own.
const joined = (pieces) => {
  const used = pieces.filter((x) => x.code.trim());
  if (!used.length) return '';
  return `${MARK}\n${used.length === 1 ? used[0].code : used.map((x) => `// ${x.name}\nawait (async () => {\n${x.code}\n})();`).join('\n\n')}`;
};
const eventsOf = (pre, post) => [['prerequest', pre], ['test', post]].filter(([, code]) => code).map(([listen, exec]) => ({ listen, script: { exec } }));

const KEYS = "((?:\\.[\\w$-]+|\\[\\d+\\]|\\[(?:'[^']+'|\"[^\"]+\")\\])*)";
const BODY_PATH = new RegExp(`^\\$?res\\.body${KEYS}$`), HEADER = /^\$?res\.(?:headers\[['"]([\w-]+)['"]\]|headers\.(\w+)|getHeader\(['"]([\w-]+)['"]\))$/;
const dotted = (keys) => keys.replace(/\[(?:'([^']+)'|"([^"]+)"|(\d+))\]/g, (_m, a, b, c) => `.${a ?? b ?? c}`).slice(1);
// 'res.body.items[0].id' → 'items.0.id', an extract rule's path; null if a rule can't read it
function rulePath(expr) {
  const h = HEADER.exec(expr), keys = BODY_PATH.exec(expr)?.[1];
  if (h) return `header.${h[1] || h[2] || h[3]}`;
  return keys && /^[\w$.-]+$/.test(dotted(keys)) ? dotted(keys) : null;
}
const setFrom = (x) => `try { const value = ${x.value.replace(/^\$res\b/, 'res')}; if (value !== undefined) bru.setVar(${JSON.stringify(x.name)}, value); } catch (err) { console.log(${JSON.stringify(`${x.name}: `)} + err.message); }`;

const UNARY = {
  isEmpty: (v) => `(${v} == null || ${v} === '' || (typeof ${v} === 'object' && !Object.keys(${v}).length))`, isNotEmpty: (v) => `!${UNARY.isEmpty(v)}`, isNull: (v) => `${v} === null`, isUndefined: (v) => `${v} === undefined`, isDefined: (v) => `${v} !== undefined`,
  isTruthy: (v) => `!!${v}`, isFalsy: (v) => `!${v}`, isJson: (v) => `(typeof ${v} === 'object' && ${v} !== null && !Array.isArray(${v}))`, isNumber: (v) => `typeof ${v} === 'number'`, isString: (v) => `typeof ${v} === 'string'`, isBoolean: (v) => `typeof ${v} === 'boolean'`, isArray: (v) => `Array.isArray(${v})`,
};
const has = (v, x) => `(typeof ${v} === 'string' ? ${v}.includes(String(${x})) : Array.isArray(${v}) && ${v}.includes(${x}))`;
const BINARY = {
  eq: (v, x) => `${v} === ${x}`, neq: (v, x) => `${v} !== ${x}`, gt: (v, x) => `${v} > ${x}`, gte: (v, x) => `${v} >= ${x}`, lt: (v, x) => `${v} < ${x}`, lte: (v, x) => `${v} <= ${x}`,
  contains: has, notContains: (v, x) => `!${has(v, x)}`, length: (v, x) => `${v}?.length === ${x}`, startsWith: (v, x) => `String(${v}).startsWith(${x})`, endsWith: (v, x) => `String(${v}).endsWith(${x})`,
};
const literal = (s) => {
  const v = s.trim(), quoted = /^"(.*)"$|^'(.*)'$/s.exec(v);
  if (quoted) return JSON.stringify(quoted[1] ?? quoted[2]);
  return /^(true|false|null|undefined)$/.test(v) || (v && Number.isFinite(Number(v)) && String(Number(v)) === v) ? v : JSON.stringify(v);
};
const items = (s) => `[${s.trim().replace(/^\[|\]$/g, '').split(',').map(literal).join(', ')}]`;
// An assert row ("res.body.id", "eq 5") → a JavaScript condition on v; null if it isn't known
function condition(v, value) {
  const [, op, rest = ''] = /^\s*(\S+)\s*([\s\S]*)$/.exec(value) || [];
  if (!op) return null;
  if (UNARY[op]) return UNARY[op](v);
  if (BINARY[op]) return BINARY[op](v, literal(rest));
  if (op === 'in' || op === 'notIn') return `${op === 'in' ? '' : '!'}${items(rest)}.includes(${v})`;
  if (op === 'between') { const [a, b] = rest.split(',').map(literal); return b === undefined ? null : `${v} >= ${a} && ${v} <= ${b}`; }
  if (op === 'matches' || op === 'notMatches') { const m = /^\/(.*)\/([a-z]*)$/s.exec(rest.trim()); return `${op === 'matches' ? '' : '!'}new RegExp(${JSON.stringify(m ? m[1] : rest.trim().replace(/^(["'])(.*)\1$/s, '$2'))}${m?.[2] ? `, '${m[2]}'` : ''}).test(${v})`; }
  return BINARY.eq(v, literal(value)); // no operator: equals
}
// The JavaScript for reading res.body.a[0]['b-c'] when any part of it may be missing.
const bodyExpr = (keys) => `body${[...keys.matchAll(/\.([\w$-]+)|\[([^\]]+)\]/g)].map((m) => (m[2] ? `?.[${m[2]}]` : /-/.test(m[1]) || /^\d/.test(m[1]) ? `?.["${m[1]}"]` : `?.${m[1]}`)).join('')}`;
// → { rules: conditions for the Assertions list (they see status and body), code: a test for the ones that need more }
function checksOf(rows, report, where) {
  const rules = [], code = [];
  for (const a of rows) {
    if (!a.on) { note(report.left, 'Assertions that were turned off', where); continue; }
    const expr = a.name.replace(/^\$res\b/, 'res'), keys = BODY_PATH.exec(expr)?.[1], simple = expr === 'res.status' ? 'status' : keys !== undefined ? bodyExpr(keys) : '';
    const usesVars = /\{\{/.test(a.name + a.value), test = condition(simple && !usesVars ? simple : 'v', a.value);
    if (!test) { note(report.left, 'Assertions this app has no match for', `${where} (${a.name} ${a.value})`); continue; }
    if (simple && !usesVars) rules.push(test);
    // A {{variable}} is text when it's filled in, so it is compared as text.
    else code.push(`test(${JSON.stringify(`${a.name} ${a.value}`)}, () => { const v = ${expr}; if (!(${test.replace(/(v (?:===|!==) )?("(?:\\.|[^"\\])*")/g, (m, compare, s) => (!s.includes('{{') ? m : compare ? `String(v) ${compare.slice(2)}bru.interpolate(${s})` : `bru.interpolate(${s})`))})) throw new Error('got ' + JSON.stringify(v)); });`);
  }
  return { rules, code: code.join('\n') };
}

// ---- sign-in → Postman's; undefined = not set here, so it comes from the level above
function authOf(auth, isRequest) {
  const mode = auth?.mode || 'none', o = auth?.[mode] || {};
  if (mode === 'inherit' || (mode === 'none' && !isRequest)) return undefined; // "none" on a folder means "not set" in Bruno
  switch (mode) {
    case 'none': return { type: 'noauth' };
    case 'bearer': case 'basic': case 'digest': case 'ntlm': case 'oauth1': return { type: mode, [mode]: o };
    case 'apikey': return { type: 'apikey', apikey: { key: o.key, value: o.value, in: /^query/.test(o.placement) ? 'query' : 'header' } };
    case 'awsv4': return { type: 'awsv4', awsv4: { accessKey: o.accessKeyId, secretKey: o.secretAccessKey, sessionToken: o.sessionToken, region: o.region, service: o.service } };
    case 'akamai-edgegrid': return { type: 'edgegrid' };
    case 'oauth2': return { type: 'oauth2', oauth2: { grant_type: o.grantType === 'password' ? 'password_credentials' : o.grantType, accessTokenUrl: o.accessTokenUrl, authUrl: o.authorizationUrl, redirect_uri: o.callbackUrl, clientId: o.clientId, clientSecret: o.clientSecret,
      scope: o.scope, state: o.state, username: o.username, password: o.password, client_authentication: o.credentialsPlacement === 'basic_auth_header' ? 'header' : 'body', headerPrefix: o.tokenHeaderPrefix, addTokenTo: o.tokenPlacement === 'url' ? 'queryParams' : 'header',
      tokenRequestParams: list(o.additionalParameters?.token).filter((x) => x.enabled !== false && !x.disabled).map((x) => ({ key: x.name, value: x.value })) } };
    default: return { type: mode };
  }
}

function bodyOf(body, headers, abs, report, where) {
  const mode = body?.mode || 'none', type = (t) => { if (t && !headers.some((h) => h.on && h.name.toLowerCase() === 'content-type')) headers.push({ name: 'Content-Type', value: t, on: true }); };
  if (mode === 'none') return undefined;
  if (mode === 'json') {
    if (/^\s*(\/\/|\/\*)/m.test(text(body.json))) note(report.check, 'JSON bodies with comments. Bruno takes the comments out; here they are sent', where);
    return { mode: 'raw', raw: text(body.json), options: { raw: { language: 'json' } } };
  }
  if (['text', 'xml', 'sparql'].includes(mode)) { if (text(body[mode])) type({ text: 'text/plain', xml: 'application/xml', sparql: 'application/sparql-query' }[mode]); return { mode: 'raw', raw: text(body[mode]) }; }
  if (mode === 'graphql') return { mode, graphql: { query: text(body.graphql?.query), variables: text(body.graphql?.variables) } };
  if (mode === 'formUrlEncoded') return { mode: 'urlencoded', urlencoded: list(body.formUrlEncoded).map((x) => toPostman(row(x))) };
  if (mode === 'multipartForm') return { mode: 'formdata', formdata: list(body.multipartForm).map((x) => ({ ...toPostman(row(x)), ...(x.contentType && { contentType: x.contentType }), ...(x.type === 'file' ? { type: 'file', src: [].concat(x.value ?? []).map(abs) } : { type: 'text' }) })) };
  if (mode === 'file') {
    const files = list(body.file), file = files.find((x) => x.selected) || files[0];
    if (files.length > 1) note(report.left, 'Other files to choose from as the body', where);
    type(file?.contentType);
    return { mode: 'file', file: { src: abs(text(file?.filePath)) } };
  }
  note(report.left, `"${mode}" bodies`, where);
  return undefined;
}

function projectOf(c, report, folderPath) {
  report.unsupportedInScripts = UNSUPPORTED_IN_SCRIPTS;
  const abs = (path) => (path && folderPath && !isAbsPath(path) && !path.startsWith('{{') ? joinPath(folderPath, path) : path);
  const top = c.root?.request || {}, whole = JSON.stringify([c.items, c.root]);
  const collectionVars = list(top.vars?.req).map(row).filter((x) => x.name);
  const variables = collectionVars.map((x) => ({ key: x.name, value: x.value, disabled: !x.on }));
  const locals = localVariables(variables);
  // A variable that scripts or rules also set is one value for everything here, so it can't be written into requests.
  const setLater = new Set([...whole.matchAll(/set(?:Env|GlobalEnv)?Var\(\s*(?:\\"|'|`)([\w.-]+)/g)].map((m) => m[1]));
  (function vars(nodes) { for (const n of list(nodes)) { for (const x of list((n.root?.request || n.request)?.vars?.res)) setLater.add(text(x.name)); vars(n.items); } })([{ request: top }, ...list(c.items)]);
  const localRows = (rows, where, kind) => {
    const on = list(rows).map(row).filter((x) => x.on && x.name), shared = on.filter((x) => setLater.has(x.name)), own = on.filter((x) => !setLater.has(x.name));
    for (const x of shared) { if (!variables.some((v) => v.key === x.name)) variables.push({ key: x.name, value: x.value }); note(report.check, 'Variables of a folder or request that scripts also set. Here they are one variable of the environment, for every request', `${where} (${x.name})`); }
    if (own.length) note(report.check, 'Variables of folders and requests were written into the requests that use them, as there are none like that here', `${where} (${own.map((x) => x.name).join(', ')})`);
    if (list(rows).some((x) => x.enabled === false)) note(report.left, `Variables of ${kind} that were turned off`, where);
    return own;
  };
  const sequential = c.config?.scripts?.flow === 'sequential';
  if (c.config?.certificates || c.config?.proxy) note(report.left, 'Client certificates and proxy settings. Here they are set per environment, under Network');

  // What a level (collection, folder) adds after a response: its variables, then its script
  const after = (r) => [...list(r?.vars?.res).map(row).filter((x) => x.on && x.name && x.value).map(setFrom), text(r?.script?.res)].filter((x) => x.trim()).join('\n');
  const headersOver = (outer, own) => [...outer.filter((h) => !own.some((x) => x.name.toLowerCase() === h.name.toLowerCase())), ...own].filter((h) => h.name);
  const bySeq = (list_) => list(list_).map((x, i) => [x, i]).sort(([a, i], [b, j]) => (Number(a.seq) || 1e9) - (Number(b.seq) || 1e9) || i - j).map(([x]) => x);

  // ctx: what the levels above set: { path, vars, headers, levels: [{ name, pre, post, tests }] }
  const folderOf = (n, ctx) => {
    const path = [...ctx.path, text(n.name) || 'Folder'], where = path.join(' / '), r = n.root?.request || {};
    const vars = locals.add(ctx.vars, localRows(r.vars?.req, where, 'folders'), n.name), own = locals.fill(list(r.headers).map(row), vars);
    if (own.length) note(report.check, 'Headers of folders were added to each of their requests', where);
    const level = { name: `Folder "${where.replace(/\s+/g, ' ')}"`, pre: text(r.script?.req), post: after(r), tests: text(r.tests) };
    return { name: n.name, description: text(n.root?.docs), auth: locals.fill(authOf(r.auth, false), vars), item: bySeq(n.items).map((x) => itemOf(x, { path, vars, headers: headersOver(ctx.headers, own), levels: [...ctx.levels, level] })).filter(Boolean) };
  };
  const itemOf = (n, ctx) => {
    if (n.type === 'folder') return folderOf(n, ctx);
    const type = n.type?.replace(/-request$/, ''), where = [...ctx.path, text(n.name) || 'Imported'].join(' / '), r = n.request;
    if (!r || !['http', 'graphql', 'grpc', 'ws'].includes(type)) { note(report.left, type === 'js' ? 'JavaScript files that scripts load with require()' : `Items of type "${type}"`, where); return null; }
    const vars = locals.add(ctx.vars, localRows(r.vars?.req, where, 'requests'), n.name), fill = (x) => locals.fill(x, vars);
    const headers = headersOver(ctx.headers, fill(list(r.headers).map(row))), params = fill(list(r.params).map((x) => ({ ...row(x), type: x.type })));
    const query = params.filter((x) => x.type !== 'path');
    let url = fill(text(r.url)).trim(), body, method = text(r.method) || 'GET';
    if (!url.includes('?')) url = withParams(url, query); // usually the URL has the ones that are on already
    const mine = {}, settings = n.settings || {}, filled = fill(r.body);
    if (type === 'http' || type === 'graphql') body = bodyOf(type === 'graphql' ? { ...filled, mode: 'graphql' } : filled, headers, abs, report, where);
    const messages = list(filled?.[type]), message = messages.find((x) => x.selected) || messages[0];
    if (messages.length > 1) note(report.left, 'Other messages of gRPC and WebSocket requests than the first or chosen one', `${where} (${messages.length - 1})`);
    if (type === 'ws') { url = withDefaultScheme(url.replace(/^http/i, 'ws'), 'ws'); method = 'GET'; Object.assign(mine, { kind: 'ws', ws: { message: text(message?.content) } }); }
    if (type === 'grpc') {
      url = withDefaultScheme(url, 'grpc');
      if (!r.protoPath) note(report.check, 'gRPC requests without a .proto file: choose one', where);
      Object.assign(mine, { kind: 'grpc', grpc: { protoFile: abs(text(r.protoPath)), includeDirs: list(c.config?.importPaths).map(abs).join('\n'), ...grpcTarget(r.method) }, body: { type: 'json', text: text(message?.content) || '{}', form: [] } });
      method = 'POST';
    }
    if (r.grpcScripts || r.script?.beforeCallStart || r.script?.beforeMessageSend || r.script?.afterMessageReceive || r.script?.afterCallEnd) note(report.left, 'Scripts of gRPC calls and messages', where);

    // After the response: extract rules, then scripts from the request outwards (or the other way, if the collection says so), then tests
    const rules = list(r.vars?.res).map(row).filter((x) => x.name && x.value), direct = rules.filter((x) => rulePath(x.value) && x.name !== 'bearer');
    mine.chain = direct.map((x) => ({ k: rulePath(x.value), v: x.name, on: x.on }));
    const checks = checksOf(fill(list(r.assertions).map(row)), report, where);
    mine.assertions = checks.rules;
    const post = [...ctx.levels.map((l) => ({ name: l.name, code: l.post })), { name: 'This request', code: [...rules.filter((x) => !direct.includes(x) && x.on).map(setFrom), text(r.script?.res)].filter((x) => x.trim()).join('\n') }];
    const event = eventsOf(joined([...ctx.levels.map((l) => ({ name: l.name, code: l.pre })), { name: 'This request', code: text(r.script?.req) }]),
      joined([...(sequential ? post : post.reverse()), ...ctx.levels.map((l) => ({ name: `${l.name}: tests`, code: l.tests })), { name: 'Tests', code: [checks.code, text(r.tests)].filter((x) => x.trim()).join('\n') }]));
    if (!sequential && after(top) && text(r.script?.res).trim()) note(report.check, "The collection's script after the response now runs before the requests' own, where Bruno runs it last", where);

    if (Number(settings.timeout) > 0) mine.options = { timeoutSec: Number(settings.timeout) / 1000 };
    if (list(settings.omitHeaders).length) note(report.left, 'Settings to leave out default headers', where);
    if (list(n.tags).length) note(report.left, 'Tags', `${where} (${n.tags.join(', ')})`);
    if (n.hasApp || n.app?.code) note(report.left, "Bruno's response apps", where);
    const follow = settings.followRedirects;
    return {
      name: n.name, description: [text(n.description), text(r.docs)].filter((x) => x.trim()).join('\n\n'), event, [OWN_FIELDS]: mine, response: list(n.examples),
      request: { method: method.toUpperCase(), header: headers.map(toPostman), body, auth: fill(authOf(r.auth || {}, true)),
        url: { raw: url, query: query.filter((x) => !x.on || x.description).map(toPostman), variable: params.filter((x) => x.type === 'path').map((x) => ({ key: x.name, value: x.value, description: x.description })) } },
      protocolProfileBehavior: follow === undefined || follow === null ? undefined : { followRedirects: String(follow) !== 'false' && String(settings.maxRedirects ?? '') !== '0' },
    };
  };
  const item = bySeq(c.items).map((x) => itemOf(x, { path: [], vars: locals.none, headers: list(top.headers).map(row), levels: [] })).filter(Boolean);
  if (list(top.headers).length) note(report.check, "The collection's headers were added to each request");

  // {{process.env.NAME}} is read from a .env file there. Its values are secrets, so they aren't read here, only asked for.
  const fromEnv = [...new Set([...`${whole}${JSON.stringify(c.environments)}`.matchAll(/process\.env\.(\w+)|getProcessEnv\(\s*(?:\\"|'|`)(\w+)/g)].map((m) => `process.env.${m[1] || m[2]}`))];
  for (const key of fromEnv) { variables.push({ key, value: '', type: 'secret' }); note(report.check, 'Values from the .env file are not read. Fill them in, in the environment', `{{${key}}}`); }

  const byName = new Map(c.environments.map((e) => [e.name, e]));
  const envRows = (e, within) => {
    const own = list(e.variables).filter((v) => v.name).map((v) => ({ key: v.name, value: text(v.value), enabled: v.enabled !== false, ...(v.secret && { type: 'secret' }) }));
    const base = e.extends.filter((n) => byName.has(n) && !within.includes(n)).reduce((rows, n) => { const next = envRows(byName.get(n), [...within, n]); return [...rows.filter((x) => !next.some((v) => v.key === x.key)), ...next]; }, []);
    return [...base.filter((x) => !own.some((v) => v.key === x.key)), ...own];
  };
  const envs = c.environments.map((e) => { if (e.externalSecrets) note(report.left, 'Secrets from a secret manager. Add them as secret variables', e.name); return { name: e.name, values: envRows(e, [e.name]) }; });
  return buildProject({ info: { name: c.name, description: text(c.root?.docs) }, item, variable: variables, auth: authOf(top.auth, false),
    event: eventsOf(joined([{ code: text(top.script?.req) }]), joined([{ name: 'After the response', code: after(top) }, { name: 'Tests', code: text(top.tests) }])) }, { report, envs, baseName: envs.length ? '' : 'Collection variables' });
}

// data: a collection file's contents, or { folder, files } of a collection's folder → { project, report }
export function projectFromBruno(data) {
  const report = newReport('Bruno');
  const c = data.files ? collectionFromFiles(data.files, report) : isOpenCollection(data) ? ocCollection(data) : collectionFromJson(data);
  if (!c.name && data.folder) c.name = data.folder.split(/[\\/]/).filter(Boolean).pop();
  return { project: projectOf(c, report, data.folder), report };
}

// An environment file → [{ name, values }] for postman.js addPostmanEnvironment
export const environmentsFromBruno = (data) => (data.environments ? list(data.environments) : [data]).map((e) => ({ name: text(e.name), values: list(e.variables).map((x) => ({ ...ocRow(x), enabled: x.enabled !== false && !x.disabled })).filter((x) => x.name).map((x) => ({ key: x.name, value: text(x.value), enabled: x.enabled, ...(x.secret && { type: 'secret' }) })) }));
export const environmentFromBru = (source, name) => ({ info: { type: 'bruno-environment' }, environments: [bruEnvironment(source, name)] });
