'use strict';
// Reads Liquibase changelog files as Liquibase itself does: XML, YAML, JSON, formatted SQL and Groovy (main/groovy.js), with their includes. Runs nothing
// and changes nothing. main/liquibase.js compares the result with what a database says has run.
//
// Liquibase knows a changeset by its id, author and file path, and the path depends on the folder Liquibase was started
// from or the classpath: src/main/resources/db/changelog/a.xml may be stored as db/changelog/a.xml. So a file found from
// the main changelog keeps its place on disk (disk), and nameUnder() gives its path below a folder; a file that was included
// by a full path, or that has a logicalFilePath, has that text as its name.
//
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const path = require('path');
const yaml = require('./yaml');
const { parseGroovy } = require('./groovy');

const LIMITS = { fileBytes: 20 * 1024 * 1024, files: 20000, changes: 100000, depth: 50, source: 20000, text: 1_000_000 };
const DBMS = 'postgresql';
const GROOVY = /\.groovy$/i, FORMATS = /\.(xml|ya?ml|json|sql|groovy)$/i;

// ---- paths

// The form in which Liquibase compares paths (DatabaseChangeLog.normalizePath).
function normalizePath(file) {
  const text = String(file).replace(/^classpath:/, '').replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\//, '');
  return path.posix.normalize(text).replace(/\/$/, '');
}
const slashes = (p) => p.replace(/\\/g, '/');
// name: { disk } | { text } → the path as stored in the database, if Liquibase ran from this folder
const nameUnder = (name, root) => normalizePath(name.text ?? slashes(path.relative(root, name.disk)));
function foldersAbove(file) {
  const out = [];
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) { out.push(dir); if (path.dirname(dir) === dir) return out; }
}
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isFolder = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

// ---- contexts, labels and dbms (Liquibase's ExpressionMatcher, ContextExpression, LabelExpression and DatabaseList)

const splitList = (s) => String(s ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

function matchesExpression(expression, items) {
  let text = expression.trim().replace(/\s+/g, ' ');
  if (text === ':TRUE') return true;
  if (text === ':FALSE') return false;
  while (text.includes('(')) {
    const m = /\(([^()]+)\)/.exec(text);
    if (!m) throw new Error(`Can't read the expression "${expression}"`);
    text = `${text.slice(0, m.index)} :${String(matchesExpression(m[1], items)).toUpperCase()} ${text.slice(m.index + m[0].length)}`;
  }
  text = text.replace(/ ?, ?/g, ' or ');
  const or = text.split(/\s+or\s+/); if (or.length > 1) return or.some((x) => matchesExpression(x, items));
  const and = text.split(/\s+and\s+/); if (and.length > 1) return and.every((x) => matchesExpression(x, items));
  text = text.trim();
  const not = /^(?:!|not\s|@\s*(?:!|not\s))\s*/i.exec(text); if (not) text = text.slice(not[0].length).trim();
  const required = text.startsWith('@'); if (required) text = text.slice(1).trim();
  if (!required && !items.length) return true;
  if (text === ':TRUE') return !not;
  if (text === ':FALSE') return !!not;
  return items.some((x) => x.replace(/^@\s*/, '').toLowerCase() === text.toLowerCase()) ? !not : !!not;
}
const matchesContexts = (expressions, given) => (!expressions.length && !given.some((c) => c.startsWith('@'))) || expressions.some((x) => matchesExpression(x, given));
// change.contexts: its own expression; change.inherited.contexts: those of the files and includes around it.
function contextsAllow({ contexts, inherited }, given) {
  const group = (x) => (/[,\s]/.test(x) ? `(${x})` : x);
  const all = [...inherited.contexts, ...(contexts ? [contexts] : [])], full = all.length > 1 ? all.map(group).join(' AND ') : all.join('');
  return (matchesContexts(given, splitList(full)) || matchesContexts(splitList(contexts), given)) && inherited.contexts.every((x) => matchesContexts(splitList(x), given));
}
const labelsAllow = ({ labels, inherited }, filter) => { const has = splitList([...inherited.labels, labels].join(',')); return !filter.length || filter.some((x) => matchesExpression(x, has)); };
function dbmsAllows(list) {
  const names = splitList(list);
  if (!names.length || names.includes('all')) return true;
  if (names.includes('none') || names.includes(`!${DBMS}`)) return false;
  const only = names.filter((x) => !x.startsWith('!'));
  return !only.length || only.includes(DBMS);
}

// ---- ${properties}: the first one set wins, global ones before those of a file; one that isn't known stays as written

class Properties {
  constructor(contexts, labels) { this.contexts = contexts; this.labels = labels; this.global = [{ key: 'database.typename', value: DBMS }, { key: 'database.databaseproductname', value: 'PostgreSQL' }]; }
  set(log, { name, value, context, contextFilter, labels, dbms, global }) {
    const none = { contexts: [], labels: [] };
    if (!name || value === undefined || !dbmsAllows(dbms) || !contextsAllow({ contexts: contextFilter || context || '', inherited: none }, this.contexts) || !labelsAllow({ labels: labels || '', inherited: none }, this.labels)) return;
    const entry = { key: String(name).toLowerCase(), value: String(value) };
    if (isTrue(global, true)) this.global.push(entry); else log.properties.unshift(entry);
  }
  get(log, key) {
    for (let list = this.global, at = log; list; list = at?.properties, at = at?.parent) { const hit = list.find((x) => x.key === key.toLowerCase()); if (hit) return hit.value; }
    return undefined;
  }
  expand(log, text, depth = 0) {
    if (typeof text !== 'string' || !text.includes('${') || depth > 20) return text;
    let size = 0; // properties made of properties can grow without end
    return text.replace(/\$\{([^${}]*)\}/g, (all, key) => {
      const v = key.startsWith(':') ? undefined : this.get(log, key.trim()), out = v === undefined ? all : this.expand(log, v, depth + 1);
      if ((size += out.length) > LIMITS.text) throw new Error('The changelog has properties that stand for too much text');
      return out;
    });
  }
}
const isTrue = (v, otherwise = false) => (v === undefined || v === null || v === '' ? otherwise : /^(true|yes|on)$/i.test(String(v)));

// A .properties file → [[name, value]]
function readProperties(text) {
  const plain = (s) => s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c) => (c.length > 1 ? String.fromCharCode(parseInt(c.slice(1), 16)) : { t: '\t', n: '\n', r: '\r', f: '\f' }[c] ?? c));
  return text.replace(/\\\r?\n[ \t]*/g, '').split(/\r?\n/).map((l) => l.trimStart()).filter((l) => l && !/^[#!]/.test(l)).map((line) => {
    const m = /^((?:\\.|[^\\\s=:])*)\s*[=:]?\s*(.*)$/.exec(line);
    return [plain(m[1]), plain(m[2])];
  });
}

// ---- XML → { name, attrs, children, start, end }. No entities are read from elsewhere.

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' };
const unescapeXml = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  const code = hex ? parseInt(hex, 16) : dec ? +dec : 0;
  return code ? (code <= 0x10ffff ? String.fromCodePoint(code) : all) : ENTITIES[name] ?? all;
});
const lineAt = (text, at) => { let n = 1; for (let i = text.indexOf('\n'); i !== -1 && i < at; i = text.indexOf('\n', i + 1)) n++; return n; };

function parseXml(text) {
  const root = { name: '', children: [] }, open = [root];
  const fail = (what, at) => { throw new Error(`${what} on line ${lineAt(text, at)}`); };
  const skip = (from, end) => { const at = text.indexOf(end, from); if (at === -1) fail('Something isn\'t closed', from); return at + end.length; };
  const NAME = /[^\s/>=<]+/y, ATTR = /\s*([^\s/>=<"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  for (let i = text.indexOf('<'); i !== -1; i = text.indexOf('<', i)) {
    const start = i;
    if (text.startsWith('<!--', i)) { i = skip(i, '-->'); continue; }
    if (text.startsWith('<![CDATA[', i)) { i = skip(i, ']]>'); continue; }
    if (text.startsWith('<?', i)) { i = skip(i, '?>'); continue; }
    if (text.startsWith('<!', i)) { const inner = text.indexOf('[', i), end = skip(i, '>'); i = inner !== -1 && inner < end ? skip(skip(inner, ']'), '>') : end; continue; }
    const closing = text[i + 1] === '/';
    NAME.lastIndex = i + (closing ? 2 : 1);
    const full = NAME.exec(text)?.[0]; if (!full) fail('Not valid XML', start);
    const name = full.slice(full.indexOf(':') + 1);
    if (closing) {
      const node = open.pop(); if (node === root || node.name !== name) fail(`</${full}> closes nothing`, start);
      i = node.end = skip(i, '>'); continue;
    }
    const attrs = Object.create(null); let at = NAME.lastIndex, m;
    for (ATTR.lastIndex = at; (m = ATTR.exec(text)); at = ATTR.lastIndex) attrs[m[1]] = unescapeXml(m[2] ?? m[3]);
    while (/\s/.test(text[at] || '')) at++;
    const alone = text[at] === '/'; if (text[alone ? at + 1 : at] !== '>') fail(`<${full}> isn't valid XML`, start);
    i = at + (alone ? 2 : 1);
    const node = { name, attrs, children: [], start, end: i };
    open.at(-1).children.push(node);
    if (!alone) open.push(node);
  }
  if (open.length > 1) fail(`<${open.at(-1).name}> isn't closed`, open.at(-1).start);
  return root;
}

// ---- YAML and JSON → the same nodes

// Numbers as Java would write them, since an id is compared as text: 1.10 is 1.1, 007 is 7. Anything else stays text.
const scalar = (tag, pattern, construct) => new yaml.Type(tag, { kind: 'scalar', resolve: (s) => s !== null && pattern.test(s), construct });
const SCHEMA = yaml.FAILSAFE_SCHEMA.extend({ implicit: [
  yaml.types.merge,
  scalar('tag:yaml.org,2002:null', /^(?:~|null|Null|NULL|)$/, () => null),
  scalar('tag:yaml.org,2002:int', /^[-+]?(?:0|[1-9][\d_]*|0[0-7_]+|0x[\da-fA-F_]+)$/, (s) => { const t = s.replace(/_/g, '').replace(/^\+/, ''); return /^-?0[0-7]+$/.test(t) ? BigInt(t.replace('-', '').replace(/^0+(?=.)/, '0o0')).toString().replace(/^/, t[0] === '-' ? '-' : '') : /^-?0x/.test(t) ? `${t[0] === '-' ? '-' : ''}${BigInt(t.replace('-', ''))}` : t; }),
  scalar('tag:yaml.org,2002:float', /^[-+]?(?:\d[\d_]*\.[\d_]*|\.\d[\d_]*)$/, (s) => { const n = Number(s.replace(/_/g, '')); return Number.isInteger(n) && Math.abs(n) < 1e7 ? `${n}.0` : Math.abs(n) >= 1e7 ? n.toExponential().replace(/^(-?\d)e/, '$1.0e').replace('e+', 'E') : String(n); }),
], explicit: [new yaml.Type('!', { kind: 'scalar', multi: true, construct: (s) => s })] });

function parseYaml(text) {
  const at = new Map(), open = []; // each mapping's place in the text, to show its source
  const doc = yaml.load(text, { schema: SCHEMA, json: true, listener(event, state) {
    if (event === 'open') open.push(state.position);
    else { const start = open.pop(); if (state.result && typeof state.result === 'object' && !at.has(state.result)) at.set(state.result, { start, end: state.position }); }
  } });
  const list = doc?.databaseChangeLog;
  if (list === undefined) throw new Error('It has no databaseChangeLog');
  if (list !== null && !Array.isArray(list)) throw new Error('databaseChangeLog isn\'t a list');
  const nodes = (items, around) => (Array.isArray(items) ? items : []).filter((x) => x && typeof x === 'object').flatMap((x) => Object.entries(x).map(([name, v]) => node(name, v, at.get(x) || around)));
  const node = (name, v, place) => {
    const entries = Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').flatMap(Object.entries) : v && typeof v === 'object' ? Object.entries(v) : [];
    const attrs = Object.create(null);
    for (const [k, x] of entries) if (typeof x === 'string') attrs[k] = x;
    const children = name === 'changeSet' ? entries.flatMap(([k, x]) => (k === 'changes' ? nodes(x, place) : typeof x === 'object' && x ? [{ name: k, attrs: {}, children: [] }] : []))
      : name === 'modifyChangeSets' ? nodes(Array.isArray(v) ? v : Object.values(v || {}).flat(), place) : [];
    return { name, attrs, children, value: v, ...place };
  };
  return { attrs: Object.create(null), children: nodes(list), ofLog: (list || []).flatMap((x) => (x && typeof x === 'object' ? Object.entries(x) : [])).filter(([, v]) => typeof v === 'string') };
}

// ---- formatted SQL

const HEADER = /^\s*--\s*liquibase\s*formatted/i;
const CHANGESET = /^\s*--\s*changeset\s+("[^"]+"|[^:]+):\s*("[^"]+"|\S+)/i;
const unquote = (s) => s?.replace(/^(["'])([\s\S]*)\1$/, '$2');
const option = (line, name) => { const all = [...line.matchAll(new RegExp(`${name}:("[^"]*"|\\S*)`, 'gi'))]; return all.length ? unquote(all.at(-1)[1]) : undefined; }; // the last one counts

// → { header, properties: [attrs], changes: [{ attrs, start, end }] } (line numbers from 0), or null for plain SQL
function parseSql(text) {
  const lines = text.split(/\r?\n/), first = lines.find((l) => l.trim());
  if (first === undefined) throw new Error('It is empty');
  if (!HEADER.test(first)) return null;
  const out = { lines, logicalFilePath: option(first, 'logicalFilePath'), items: [] };
  let change = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].length > 10000 ? '' : lines[i]; // data, not a comment
    const ignored = /^\s*--\s*ignoreLines:(\w+)/i.exec(line)?.[1];
    if (ignored) {
      if (ignored === 'start') { while (++i < lines.length && !/^\s*--\s*ignoreLines:end/i.test(lines[i])); } else i += Number(ignored) || 0;
      continue;
    }
    if (/^\s*--\s*property\s/i.test(line)) {
      const get = (k) => /\s*(\S+)/.exec(line.slice(line.search(new RegExp(`\\b${k}:`, 'i')) + k.length + 1))?.[1];
      const has = (k) => new RegExp(`\\b${k}:`, 'i').test(line);
      out.items.push({ property: { name: has('name') ? get('name') : '', value: has('value') ? get('value') : undefined, context: option(line, 'contextFilter') || option(line, 'context'), labels: option(line, 'labels'), dbms: option(line, 'dbms'), global: option(line, 'global') } });
      continue;
    }
    const m = CHANGESET.exec(line); if (!m) continue;
    if (change) change.end = i;
    const rest = line.slice(m[0].length);
    change = { attrs: { id: unquote(m[2]), author: unquote(m[1]), ...Object.fromEntries(['logicalFilePath', 'runOnChange', 'runAlways', 'contextFilter', 'context', 'labels', 'dbms', 'ignore'].map((k) => [k, option(rest, `(?:^|\\s)${k}`)])) }, start: i, end: lines.length };
    out.items.push({ change });
  }
  return out;
}

// ---- what a change does, in a few words

const words = (name) => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, (c) => c.toUpperCase());
const NOT_CHANGES = new Set(['comment', 'rollback', 'preConditions', 'preconditions', 'validCheckSum', 'validCheckSums', 'modifySql', 'property', 'changes', 'tagDatabase']);
function summary(node) {
  const does = node.children.filter((c) => !NOT_CHANGES.has(c.name));
  if (!does.length) return node.children.some((c) => c.name === 'tagDatabase') ? 'Tag database' : 'Empty';
  const one = ({ name, attrs }) => {
    if (name === 'sql') return 'SQL';
    const on = attrs.tableName || attrs.baseTableName, what = attrs.viewName || attrs.indexName || attrs.sequenceName || attrs.columnName || attrs.oldTableName || attrs.oldColumnName || attrs.procedureName || attrs.path || attrs.class;
    return `${words(name)}${what ? ` ${what}` : ''}${on ? (what ? ` on ${on}` : ` ${on}`) : ''}`;
  };
  return `${one(does[0])}${does.length > 1 ? `, and ${does.length - 1} more` : ''}`;
}

// ---- reading a changelog and everything it includes

// What the changes of a changeset name, for main/schemadiff.js: SQL as it's written, or a change's kind and the names in it.
const NAME_KEY = /names?$/i, WRITTEN = /([A-Za-z]\w*)\s*[=:]\s*(?:"([^"]*)"|'([^']*)')/g;
function namesIn(value, out = []) {
  if (Array.isArray(value)) for (const x of value) namesIn(x, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (typeof v !== 'string') namesIn(v, out); else if (NAME_KEY.test(k)) out.push(v); }
  return out;
}
const sqlIn = (written) => { // <sql>…</sql>, or Groovy's sql('…')
  if (written[0] === '<') return written.replace(/^<[^>]*>/, '').replace(/<\/[^<>]*>$/, '').split(/(<!\[CDATA\[[\s\S]*?\]\]>)/).map((x) => (x.startsWith('<![CDATA[') ? x.slice(9, -3) : unescapeXml(x))).join('');
  const m = /'''|"""|['"]/.exec(written), end = m ? written.lastIndexOf(m[0]) : -1;
  return m && end > m.index ? written.slice(m.index + m[0].length, end) : '';
};

// file: the main changelog; contexts, labels: as given to Liquibase, comma separated; parts: also tell what each changeset names.
// → { file, changes, warnings }, changes in the order Liquibase would run them:
//   { id, author, names: [name] (the first is the one it's stored under; it may already have run under the second), disk, line, does, source,
//     contexts, labels, dbms, inherited: { contexts, labels, ignore }, ignore, runAlways, runOnChange, parts?: [{ sql } | { change: 'addColumn', names }] }
// A file that can't be read is a warning, except the main one.
function readChangelog(file, { contexts = '', labels = '', parts = false } = {}) {
  const main = path.resolve(file), roots = foldersAbove(main);
  const properties = new Properties(splitList(contexts), splitList(labels));
  const changes = [], warnings = [], reading = new Set(), listing = new Set();
  let files = 0;
  const shown = (disk) => slashes(path.relative(path.dirname(main), disk));
  const warn = (text) => { if (warnings.length < 100 && !warnings.includes(text)) warnings.push(text); };
  const load = (disk) => {
    if (++files > LIMITS.files) throw new Error(`The changelog includes more than ${LIMITS.files} files`);
    if (fs.statSync(disk).size > LIMITS.fileBytes) throw new Error('It is larger than 20 MB');
    return fs.readFileSync(disk, 'utf8').replace(/^\uFEFF/, '');
  };

  // A path written in the file `log` → { disk, name } | null. test: isFile or isFolder
  const locate = (log, written, relative, test) => {
    const text = written.replace(/^classpath:/, '').replace(/\\/g, '/');
    if (relative) {
      const disk = path.resolve(path.dirname(log.disk), text);
      return test(disk) ? { disk, name: log.name.text === undefined ? { disk } : { text: path.posix.join(path.posix.dirname(log.name.text), text) } } : null;
    }
    const at = [...(path.isAbsolute(text) ? [text] : []), ...roots.map((r) => path.join(r, text))].find(test);
    return at ? { disk: at, name: { text: normalizePath(text) } } : null;
  };

  const partOf = (log, c) => {
    const full = (s) => properties.expand(log, s), written = () => (c.value === undefined && c.end ? log.text.slice(c.start, c.end) : '');
    if (c.name === 'sql') return { sql: c.written ?? full(c.attrs.sql ?? (typeof c.value === 'string' ? c.value : sqlIn(written()))) };
    if (c.name === 'sqlFile') { const at = c.attrs.path && locate(log, c.attrs.path, isTrue(c.attrs.relativeToChangelogFile), isFile); return { sql: at ? full(load(at.disk)) : '' }; }
    const names = c.value === undefined ? [...written().matchAll(WRITTEN)].filter((m) => NAME_KEY.test(m[1])).map((m) => m[2] ?? m[3]) : namesIn(c.value);
    return { change: c.name, names: names.flatMap((n) => full(n).split(',')).map((n) => n.trim()).filter(Boolean) };
  };

  const add = (log, node, line, source, own = '') => {
    if (changes.length >= LIMITS.changes) throw new Error(`The changelog has more than ${LIMITS.changes} changesets`);
    const a = node.attrs, around = [];
    for (let l = log; l; l = l.parent) around.push(l);
    // Its own path, its file's, or that of the nearest file around it that has one.
    const logical = a.logicalFilePath || own || log.logical, outer = logical ? '' : around.find((l) => l.logical)?.logical || log.includedAs;
    let names = logical ? [{ text: logical }] : outer && !node.raw ? [{ text: outer }, log.name] : [log.name];
    if (GROOVY.test(log.disk)) { // the Groovy DSL (4.0) has a filePath too, and stores a changeset with a logicalFilePath of its own under its file's path
      const file = a.filePath ? { text: a.filePath } : log.logical ? { text: log.logical } : log.name;
      names = a.logicalFilePath ? [file, { text: a.logicalFilePath }] : outer ? [{ text: outer }, file] : [file];
    }
    changes.push({ id: a.id ?? '', author: a.author ?? '', names, disk: log.disk, line, does: summary(node), source: source.length > LIMITS.source ? `${source.slice(0, LIMITS.source)}\n…` : source,
      contexts: a.contextFilter || a.context || '', labels: a.labels || '', dbms: a.dbms || '', ignore: isTrue(a.ignore), runAlways: isTrue(a.runAlways ?? a.alwaysRun), runOnChange: isTrue(a.runOnChange),
      inherited: { contexts: around.flatMap((l) => [l.contexts, l.include.contexts]).filter(Boolean), labels: around.map((l) => l.include.labels).filter(Boolean), ignore: log.include.ignore },
      ...(parts && { parts: node.children.filter((c) => !NOT_CHANGES.has(c.name)).map((c) => partOf(log, c)) }) });
  };

  const setProperties = (log, a) => {
    if (!a.file) return properties.set(log, a);
    const at = locate(log, a.file, isTrue(a.relativeToChangelogFile), isFile);
    if (!at) return isTrue(a.errorIfMissing, true) && warn(`${a.file}, a properties file of ${shown(log.disk)}, wasn't found`);
    for (const [name, value] of readProperties(load(at.disk))) properties.set(log, { ...a, name, value });
  };

  function include(log, a) {
    if (!a.file) return warn(`An include in ${shown(log.disk)} names no file`);
    const at = locate(log, a.file, isTrue(a.relativeToChangelogFile), isFile);
    if (!at) return isTrue(a.errorIfMissing, true) && warn(`${a.file}, included by ${shown(log.disk)}, wasn't found, so its changes aren't listed`);
    if (!FORMATS.test(at.disk)) return warn(`${a.file}, included by ${shown(log.disk)}, isn't XML, YAML, JSON, SQL or Groovy, so its changes aren't listed`);
    readInto(at, a, log);
  }

  function includeAll(log, a) {
    if (!a.path) return warn(`An includeAll in ${shown(log.disk)} names no folder`);
    const at = locate(log, a.path, isTrue(a.relativeToChangelogFile), isFolder), required = isTrue(a.errorIfMissingOrEmpty, true);
    if (!at) return required && warn(`${a.path}, a folder included by ${shown(log.disk)}, wasn't found, so its changes aren't listed`);
    if (a.filter || a.resourceFilter) warn(`${a.path} is included with a filter written in Java, which isn't applied here: all its files are listed`);
    if (listing.has(at.disk)) return;
    const min = Number(a.minDepth) || 0, max = a.maxDepth === undefined ? Infinity : Number(a.maxDepth), ends = (a.endsWithFilter || '').trim().toLowerCase(), found = [];
    const walk = (dir, rel, depth) => {
      if (depth > Math.min(max, LIMITS.depth)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const disk = path.join(dir, e.name), name = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(disk, name, depth + 1);
        else if (depth >= min && name.toLowerCase().endsWith(ends) && FORMATS.test(name) && !reading.has(disk) && found.push({ disk, rel: name }) > LIMITS.files) throw new Error(`${a.path} holds more than ${LIMITS.files} files`);
      }
    };
    walk(at.disk, '', 1);
    if (!found.length && required) warn(`${a.path}, a folder included by ${shown(log.disk)}, holds no changelogs`);
    const base = at.name.text;
    listing.add(at.disk);
    for (const f of found.sort((x, y) => (x.rel < y.rel ? -1 : 1))) readInto({ disk: f.disk, name: base === undefined ? { disk: f.disk } : { text: path.posix.join(base, f.rel) } }, a, log, true);
    listing.delete(at.disk);
  }

  function readInto({ disk, name }, a, parent, quiet = false) {
    if (reading.has(disk)) return warn(`${shown(disk)} includes itself`);
    if (reading.size >= LIMITS.depth) throw new Error('The changelog\'s includes are nested too deeply');
    const log = { disk, name, parent, logical: '', contexts: '', includedAs: a.logicalFilePath || '', properties: [], include: { contexts: a.contextFilter || a.context || '', labels: a.labels || '', ignore: isTrue(a.ignore) } };
    reading.add(disk);
    try { readFile(log); } catch (err) {
      if (!parent || /^The changelog/.test(err.message)) throw new Error(parent ? err.message : `${path.basename(disk)}: ${err.message.split('\n')[0]}`);
      // includeAll skips what isn't a changelog, such as a JSON file with data
      if (!quiet || !/no databaseChangeLog/.test(err.message)) warn(`${shown(disk)} couldn't be read, so its changes aren't listed: ${err.message.split('\n')[0]}`);
    } finally { reading.delete(disk); }
  }

  function readFile(log) {
    const text = log.text = load(log.disk), expand = (attrs) => { const out = Object.create(null); for (const k of Object.keys(attrs)) out[k] = properties.expand(log, attrs[k]); return out; };
    if (/\.sql$/i.test(log.disk)) {
      const sql = parseSql(text);
      if (!sql) return add(log, { raw: true, attrs: { id: 'raw', author: 'includeAll' }, children: [{ name: 'sql', attrs: {}, written: text }] }, 1, text);
      log.logical = sql.logicalFilePath || '';
      for (const { property, change } of sql.items) {
        if (property) setProperties(log, expand(property));
        else { const written = sql.lines.slice(change.start, change.end).join('\n').trimEnd(); add(log, { attrs: expand(change.attrs), children: [{ name: 'sql', attrs: {}, written: parts ? properties.expand(log, written) : '' }] }, change.start + 1, written); }
      }
      return;
    }
    const groovy = GROOVY.test(log.disk); let doc;
    if (/\.xml$/i.test(log.disk)) {
      doc = parseXml(text).children.find((n) => n.name === 'databaseChangeLog');
      if (!doc) throw new Error('It has no databaseChangeLog');
    } else if (groovy) doc = parseGroovy(text, (name) => properties.get(log, name));
    else {
      doc = parseYaml(text); // its properties count from the start of the file
      for (const [k, v] of doc.ofLog) doc.attrs[k] = v;
      for (const n of doc.children) if (n.name === 'property') setProperties(log, expand(n.attrs));
    }
    const own = expand(doc.attrs);
    log.logical = own.logicalFilePath || ''; log.contexts = own.contextFilter || own.context || '';
    let line = 1, upTo = 0; // changesets come in order, so lines are counted once
    const handle = (n) => {
      const a = expand(n.attrs);
      if (n.name === 'changeSet') {
        const from = text.lastIndexOf('\n', n.start) + 1, lead = text.slice(from, n.start), indent = lead.trim() ? 0 : lead.length;
        const source = text.slice(indent ? from : n.start, n.end).split('\n').map((l) => (l.slice(0, indent).trim() ? l : l.slice(indent))).join('\n').trimEnd();
        for (let i = text.indexOf('\n', upTo); i !== -1 && i < n.start; i = text.indexOf('\n', i + 1)) { line++; upTo = i + 1; }
        add(log, { attrs: a, children: n.children.map((c) => ({ ...c, attrs: expand(c.attrs) })) }, line, source);
      } else if (n.name === 'include') include(log, a);
      else if (n.name === 'includeAll') includeAll(log, a);
      else if (n.name === 'property' && (groovy || /\.xml$/i.test(log.disk))) setProperties(log, a);
      else if (n.name === 'modifyChangeSets') n.children.forEach(handle);
    };
    for (const n of doc.children) handle(n);
    if (groovy) {
      const lines = (at) => { const all = []; let n = 1, i = 0; for (const x of at) { for (; i < x; i++) if (text[i] === '\n') n++; if (all.at(-1) !== n) all.push(n); } return `line${all.length > 1 ? 's' : ''} ${all.slice(0, 5).join(', ')}${all.length > 5 ? ` and ${all.length - 5} more` : ''}`; };
      const { changes: made, values } = doc.unread;
      if (made.length) warn(`${shown(log.disk)} has Groovy code on ${lines(made)} that isn't run here. Changes it makes aren't listed, or show as not in files if they ran`);
      if (values.length) warn(`${shown(log.disk)} has values on ${lines(values)} that Groovy code works out, which isn't run here. Changes that use them may show the wrong status`);
    }
  }

  if (!isFile(main)) throw new Error(`There is no file ${file}`);
  if (!FORMATS.test(main)) throw new Error('Choose a changelog in XML, YAML, JSON, SQL or Groovy');
  readInto({ disk: main, name: { disk: main } }, {}, null);
  return { file: main, changes, warnings };
}

module.exports = { readChangelog, normalizePath, nameUnder, foldersAbove, splitList, matchesExpression, contextsAllow, labelsAllow, dbmsAllows, parseXml, parseYaml, parseSql, readProperties };
