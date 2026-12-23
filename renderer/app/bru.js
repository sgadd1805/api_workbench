// Bruno's .bru files: blocks of "key: value" lines, of text, or of names. → the objects Bruno itself makes from
// them (its JSON export has the same shape), which bruno.js reads.

// → [{ name, pairs: [{ k, v, on, description? }] | text: string | names: [string] }]
export function parseBru(source) {
  const lines = String(source).replace(/^\uFEFF/, '').split(/\r?\n/), blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (!line.trim()) continue;
    const m = /^([a-z][\w:-]*)\s*(\{\s*\}|\{|\[.*)$/i.exec(line);
    if (!m) {
      const value = /^(color|extends)\s*:\s*(.*)$/.exec(line);
      if (!value) throw new Error(`line ${i + 1} isn't valid: "${line.trim().slice(0, 60)}"`);
      blocks.push({ name: value[1], names: [value[2]] });
      continue;
    }
    const name = m[1], inside = [], start = i;
    if (m[2][0] === '[') {
      let text = m[2].slice(1);
      while (!/\]\s*$/.test(text)) { if (++i >= lines.length) throw new Error(`the "${name}" list that starts on line ${start + 1} has no end`); text += `\n${lines[i]}`; }
      blocks.push({ name, names: text.replace(/\]\s*$/, '').split(/[\n,]/).map((x) => x.trim()).filter((x) => x && !x.startsWith('@')).map((x) => x.replace(/^"(.*)"$/, '$1')) });
      continue;
    }
    if (m[2] === '{') {
      for (i++; i < lines.length && !/^\}\s*$/.test(lines[i]); i++) inside.push(lines[i]);
      if (i >= lines.length) throw new Error(`the "${name}" block that starts on line ${start + 1} has no end`);
    }
    blocks.push(TEXT.test(name) ? { name, text: inside.map((l) => l.replace(/^ {2}/, '')).join('\n').replace(/^\n+/, '') } : { name, pairs: pairsOf(inside) });
  }
  return blocks;
}
const TEXT = /^(body|body:(json|text|xml|sparql|graphql|graphql:vars)|script:.+|tests|docs|example)$/;

function pairsOf(lines) {
  const pairs = [];
  let description;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (!line.trim()) continue;
    // Notes on the next line's pair: @description("…"), possibly over several lines between '''
    if (/^\s*@[\w-]+(\(.*)?$/.test(line) && (!line.includes('(') || /\)\s*$/.test(line) || line.includes("('''"))) {
      if (line.includes("('''")) while (!/'''\)\s*$/.test(line.replace("('''", '(')) && i + 1 < lines.length) line += `\n${lines[++i]}`;
      const m = /^\s*@description\(\s*(?:'''([\s\S]*)'''|"((?:\\.|[^"\\])*)"|'([^']*)'|([\s\S]*?))\s*\)\s*$/.exec(line);
      if (m) description = (m[1] ?? m[2]?.replace(/\\([rnt"\\])/g, (_m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] ?? c)) ?? m[3] ?? m[4]).split('\n').map((l) => l.trim()).join('\n').trim();
      continue;
    }
    const m = /^\s*(~?)(?:"((?:\\"|[^"])*)"|([^:]*?))\s*:\s?(.*)$/.exec(line);
    if (!m) throw new Error(`"${line.trim().slice(0, 60)}" isn't a "name: value" line`);
    const key = (m[2]?.replace(/\\"/g, '"') ?? m[3]).trim();
    let v = m[4].trim();
    if (v.startsWith("'''")) {
      let text = v.slice(3), end = text.indexOf("'''");
      while (end < 0 && i + 1 < lines.length) { text += `\n${lines[++i].replace(/^ {1,4}/, '')}`; end = text.indexOf("'''"); }
      if (end < 0) end = text.length;
      const after = text.slice(end + 3).trim(), whole = text.slice(0, end);
      v = (whole.includes('\n') ? whole.replace(/^\n/, '').replace(/\n[ \t]*$/, '') : whole) + (after ? ` ${after}` : '');
    } else if (v === '[') {
      v = [];
      while (++i < lines.length && lines[i].trim() !== ']') if (lines[i].trim()) v.push(lines[i].trim());
    }
    const off = m[1] === '~' || (m[2] === undefined && key.startsWith('~'));
    pairs.push({ k: key.replace(m[2] === undefined ? /^~/ : /^$/, ''), v, on: !off, ...(description && { description }) });
    description = undefined;
  }
  return pairs;
}

// ---- blocks → Bruno's JSON
const reader = (blocks) => {
  const all = (name) => blocks.filter((b) => b.name === name);
  const pairs = (name) => all(name).flatMap((b) => b.pairs || []);
  const rows = (name) => pairs(name).map((x) => ({ name: x.k, value: x.v, enabled: x.on, ...(x.description && { description: x.description }) }));
  return { all, pairs, rows, text: (name) => all(name)[0]?.text ?? null, object: (name) => Object.fromEntries(pairs(name).map((x) => [x.k, x.v])) };
};
const camel = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_(\w)/g, (_m, c) => c.toUpperCase()), v]));

function authIn(b, mode) {
  const out = { mode };
  for (const type of ['awsv4', 'basic', 'bearer', 'digest', 'ntlm', 'wsse', 'apikey', 'oauth1']) if (b.all(`auth:${type}`).length) out[type] = b.object(`auth:${type}`);
  if (b.all('auth:oauth2').length) {
    const extra = ['headers', 'queryparams', 'body'].flatMap((where) => b.rows(`auth:oauth2:additional_params:access_token_req:${where}`));
    out.oauth2 = { ...camel(b.object('auth:oauth2')), ...(extra.length && { additionalParameters: { token: extra } }) };
  }
  return out;
}
const CONTENT_TYPE = /^([\s\S]*?)\s*@contentType\(([\s\S]*?)\)\s*$/;
function fileRow(x) {
  const m = CONTENT_TYPE.exec(x.value), value = m ? m[1] : x.value, file = /^@file\(([\s\S]*)\)$/.exec(value.trim());
  return { ...x, value: file ? file[1].split('|').filter(Boolean) : value, type: file ? 'file' : 'text', ...(m && { contentType: m[2] }) };
}
const local = (rows) => rows.map((x) => ({ ...x, name: x.name.replace(/^@/, '') }));
const sharedParts = (b) => ({
  script: { req: b.text('script:pre-request'), res: b.text('script:post-response') }, tests: b.text('tests'),
  vars: { req: local(b.rows('vars:pre-request')), res: local(b.rows('vars:post-response')) },
});
const GRPC_SCRIPTS = ['before-call-start', 'before-message-send', 'after-message-receive', 'after-call-end'];

// A request file → an item as in Bruno's JSON export
export function bruRequest(source) {
  const b = reader(parseBru(source)), meta = b.object('meta');
  const type = { graphql: 'graphql-request', grpc: 'grpc-request', ws: 'ws-request', app: 'app', js: 'js' }[meta.type] || 'http-request';
  const verb = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'connect', 'trace', 'http', 'grpc', 'ws'].find((x) => b.all(x).length);
  const main = verb ? b.object(verb) : {};
  const messages = (name) => { const list = []; for (const x of b.pairs(name)) { if (x.k === 'name' || !list.length) list.push({}); list.at(-1)[x.k] = x.v; } return list.map((x) => ({ ...x, selected: x.selected === 'true' })); };
  const legacy = b.text('body'); // a JSON body, in old files
  return {
    type, name: meta.name, seq: Number(meta.seq) || 0, tags: Array.isArray(meta.tags) ? meta.tags : [],
    settings: b.object('settings'), examples: b.all('example'), hasApp: b.all('app').length > 0,
    request: {
      method: verb === 'grpc' ? main.method : verb === 'http' ? main.method : String(verb || 'get').toUpperCase(), url: main.url || '', protoPath: main.protoPath,
      headers: b.rows(verb === 'grpc' ? 'metadata' : 'headers'),
      params: [...b.rows('query'), ...b.rows('params:query')].map((x) => ({ ...x, type: 'query' })).concat(b.rows('params:path').map((x) => ({ ...x, type: 'path' }))),
      auth: authIn(b, main.auth || 'none'),
      body: { mode: legacy !== null && !main.body ? 'json' : { 'form-urlencoded': 'formUrlEncoded', 'multipart-form': 'multipartForm' }[main.body] || main.body || 'none',
        json: b.text('body:json') ?? legacy, text: b.text('body:text'), xml: b.text('body:xml'), sparql: b.text('body:sparql'),
        graphql: { query: b.text('body:graphql'), variables: b.text('body:graphql:vars') }, formUrlEncoded: b.rows('body:form-urlencoded'),
        multipartForm: b.rows('body:multipart-form').map(fileRow), file: b.rows('body:file').map(fileRow).map((x) => ({ filePath: [].concat(x.value)[0] || '', contentType: x.contentType, selected: x.enabled })),
        grpc: messages('body:grpc'), ws: messages('body:ws') },
      ...sharedParts(b), assertions: b.rows('assert'), docs: b.text('docs'),
      ...(GRPC_SCRIPTS.some((x) => b.text(`script:grpc:${x}`)?.trim()) && { grpcScripts: true }),
    },
  };
}
// collection.bru or folder.bru → the "root" of Bruno's JSON export
export function bruRoot(source) {
  const b = reader(parseBru(source)), meta = b.object('meta');
  return { meta: { name: meta.name, seq: Number(meta.seq) || 0 }, docs: b.text('docs'), request: { headers: b.rows('headers'), auth: authIn(b, b.object('auth').mode), ...sharedParts(b) } };
}
// environments/<name>.bru
export function bruEnvironment(source, name) {
  const blocks = parseBru(source), b = reader(blocks), names = (block) => b.all(block).flatMap((x) => x.names);
  return { name, extends: names('extends').filter(Boolean), externalSecrets: blocks.some((x) => x.name.startsWith('vars:externalsecrets')),
    variables: [...b.rows('vars').map((x) => ({ ...x, secret: false })), ...names('vars:secret').map((x) => ({ name: x.replace(/^~/, ''), value: '', enabled: !x.startsWith('~'), secret: true }))] };
}
