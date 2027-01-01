'use strict';
// What Claude Code is set up with on this computer, to see and change (renderer/app/claudesetup.js): skills, slash commands, subagents,
// CLAUDE.md files and rules, hooks, MCP servers, plugins, permissions and settings files, the person's own and a project's. Only files
// here are read and written, nothing is sent. The places and formats are Claude Code's: code.claude.com/docs/en/settings, /skills,
// /sub-agents, /mcp, /plugins/loading, /memory and /hooks. What it says only by example was tried with Claude Code 2.1.358.
// Every change names an item by its id and is made on what the files hold then, so a page that is behind changes nothing else.
// These files can hold keys and tokens: the page gets HIDE<n> in their place until it asks for them (reveal).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const yaml = require('./yaml');
const { replaceFile } = require('./fsutil');
const { redactText, isSecretName } = require('./secrets');

const HIDE = '••••••', MOST = 2 * 1024 * 1024, FILES = 200;
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x.filter((v) => typeof v === 'string') : []);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hash = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x) ?? '').digest('hex').slice(0, 16);
const isDir = (p) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);
const exists = (p) => fs.promises.lstat(p).then(() => true, () => false);
const names = async (dir) => (await fs.promises.readdir(dir).catch(() => [])).sort();
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } }; // a linked file is written where it is, and stays linked
const text = (x) => (typeof x === 'string' ? x : x === undefined || x === null || typeof x === 'object' ? '' : String(x));

// ---- Markdown files with fields at their top
const LEAD = /^(?:[ \t]*\r?\n)+/; // blank lines before the text, which a save keeps
const TOP = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;
function topOf(source) {
  const m = TOP.exec(source) || (/^\uFEFF?---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/.test(source) ? [source.match(/^\uFEFF?---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/)[0], '', '', ''] : null);
  if (!m) return { fields: {}, body: source.replace(/^\uFEFF/, ''), broken: false };
  const body = source.slice(m[0].length); let fields, broken = false;
  const read = (s) => { const x = yaml.load(s); return isObj(x) ? x : {}; };
  // A text with ": " in it is often left without quotes. That much is understood.
  try { fields = read(m[2]); } catch { try { fields = read(m[2].replace(/^([\w-]+):[ \t]+(?!["'|>[{])(.*?)[ \t]*$/gm, (_l, k, v) => `${k}: ${JSON.stringify(v)}`)); } catch { fields = {}; broken = true; } }
  return { fields, body, broken };
}
// The file with some of its fields changed (undefined takes one out) and another body; all else stays as it was written.
function withTop(source, changes, body) {
  const eol = /\r\n/.test(source) ? '\r\n' : '\n', m = TOP.exec(source), lines = m ? m[2].split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(changes)) {
    const at = lines.findIndex((l) => l.startsWith(`${key}:`)), now = value === undefined ? [] : yaml.dump({ [key]: value }, { lineWidth: -1 }).trimEnd().split('\n');
    if (at < 0) { lines.push(...now); continue; }
    let end = at + 1; while (end < lines.length && (/^([ \t]|- |-$)/.test(lines[end]) || !lines[end].trim())) end++;
    while (end > at + 1 && !lines[end - 1].trim()) end--;
    lines.splice(at, end - at, ...now);
  }
  const text = (body ?? topOf(source).body).replace(/\r?\n/g, eol), top = lines.join(eol);
  return `${source.startsWith('\uFEFF') ? '\uFEFF' : ''}${top.trim() ? `---${eol}${top}${eol}---${eol}` : ''}${text}`;
}
// "Read, Bash(git add *)", with commas or spaces between, or a list
function toolsOf(value) {
  if (Array.isArray(value)) return list(value);
  const out = []; let now = '', deep = 0;
  for (const c of text(value)) { if (c === '(') deep++; if (c === ')') deep = Math.max(0, deep - 1); if (!deep && /[\s,]/.test(c)) { if (now) out.push(now); now = ''; } else now += c; }
  return now ? [...out, now] : out;
}
const whoOf = (f) => (f['disable-model-invocation'] === true ? 'you' : f['user-invocable'] === false ? 'claude' : 'both');
const WHO = { both: {}, you: { 'disable-model-invocation': true }, claude: { 'user-invocable': false } };

// ---- JSON files. Their parser's message can quote a key, so it isn't passed on.
async function readJson(file) {
  let source; try { const st = await fs.promises.stat(file); if (st.size > 50 * MOST) throw new Error('big'); source = await fs.promises.readFile(file, 'utf8'); } catch (err) { return { file, there: err.code !== 'ENOENT' && err.code !== 'ENOTDIR', data: {}, source: '', error: ['ENOENT', 'ENOTDIR'].includes(err.code) ? '' : `${file} couldn't be read (${err.code || err.message})` }; }
  try { const data = source.trim() ? JSON.parse(source.replace(/^\uFEFF/, '')) : {}; if (!isObj(data)) throw new Error('not an object'); return { file, there: true, data, source, error: '' }; } catch { return { file, there: true, data: {}, source, error: `${file} isn't valid JSON` }; }
}
// What differs → [{ at: [key], had, before, after }]; a list counts as one value
function changesOf(before, after, at = []) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((k) => {
    const a = before[k], b = after[k], had = Object.hasOwn(before, k); if (had === Object.hasOwn(after, k) && same(a, b)) return [];
    return isObj(a) && isObj(b) ? changesOf(a, b, [...at, k]) : [{ at: [...at, k], had, before: a, has: Object.hasOwn(after, k), after: b }];
  });
}
// Claude Code's own lock while it writes ~/.claude.json: a folder beside it, left behind by a crash when it's older than 10 seconds
async function locked(file, work) {
  const lock = `${file}.lock`; await fs.promises.mkdir(path.dirname(file), { recursive: true });
  for (let go = 0; ; go++) {
    try { await fs.promises.mkdir(lock); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const st = await fs.promises.stat(lock).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 10_000) await fs.promises.rmdir(lock).catch(() => {}); else if (go > 100) throw new Error('Claude Code is writing its file. Try again.'); else await new Promise((r) => { setTimeout(r, 50); });
    }
  }
  try { return await work(); } finally { await fs.promises.rmdir(lock).catch(() => {}); }
}

// ---- keys and tokens
const PLAIN = /^(true|false|on|off|yes|no|\d{1,6}|localhost|127\.0\.0\.1|\$\{[^}]*\}|)$/i, PLAIN_NAME = /(^|_)(HOST|PORT|REGION|PROFILE|LEVEL|MODE|ENV|USER|DATABASE|DIR|PATH|HOME|CERTS?)$/i, PLAIN_HEADER = /^(accept|content-type|user-agent)$/i;
// → { shown, secrets: { HIDE<n>: value } }, the same every time for the same server
function hideServer(raw) {
  const secrets = {}; let n = 0;
  const hide = (v) => { const key = `${HIDE}${++n}`; secrets[key] = v; return key; };
  const inText = (s) => {
    let out = s.replace(/^([a-z][\w+.-]*:\/\/[^\s:/@]*:)([^\s@/]+)(@)/i, (_m, a, v, b) => a + (PLAIN.test(v) ? v : hide(v)) + b);
    out = out.replace(/([?&;]|^|\s)([\w.-]+)=([^&;\s]+)/g, (m, a, name, v) => (isSecretName(name.replace(/^-+/, '')) && !PLAIN.test(v) && !v.startsWith(HIDE) ? `${a}${name}=${hide(v)}` : m));
    out = out.replace(/^([\w-]+)(:\s*)(\S.*)$/, (m, name, sep, v) => (isSecretName(name) && !PLAIN.test(v) && !v.startsWith(HIDE) ? `${name}${sep}${hide(v)}` : m));
    return out === s && redactText(s) !== s ? hide(s) : out;
  };
  const args = list(raw.args).map((a, i, all) => { const flag = /^--?([\w-]+)$/.exec(all[i - 1] || ''); return flag && isSecretName(flag[1]) && !a.startsWith('-') && !PLAIN.test(a) ? hide(a) : inText(a); });
  const pairs = (x, plain) => Object.entries(isObj(x) ? x : {}).map(([name, v]) => { const s = text(v); return { name, value: PLAIN.test(s) || (plain.test(name) && !isSecretName(name) && inTextSame(s)) ? s : hide(s) }; });
  const inTextSame = (s) => redactText(s) === s && !/:\/\/[^/]*@/.test(s);
  const shown = { type: text(raw.type) || (raw.url ? '' : 'stdio'), command: inText(text(raw.command)), args, url: inText(text(raw.url)), env: pairs(raw.env, PLAIN_NAME), headers: pairs(raw.headers, PLAIN_HEADER) };
  return { shown, secrets };
}
const unhide = (s, secrets) => String(s).replace(new RegExp(`${HIDE}\\d+`, 'g'), (k) => (Object.hasOwn(secrets, k) ? secrets[k] : k));

const FIELDS = { // what the page can change in each kind of file → { field of the page: name at the top of the file }
  skill: { description: 'description', tools: 'allowed-tools' }, command: { description: 'description', hint: 'argument-hint', tools: 'allowed-tools' }, agent: { description: 'description', tools: 'tools', model: 'model' },
};
const FOLDER = { skill: 'skills', command: 'commands', agent: 'agents' }, WORD = { skill: 'skill', command: 'command', agent: 'subagent' };
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d|synced)$/i;

// options (all for tests): { env, home, managed: the folder of the organization's settings, platform, note(file, why): local history, trash(path) }
function createClaudeSetup({ env = process.env, home = os.homedir(), platform = process.platform, managed, note = async () => {}, trash = async () => { throw new Error('There is no trash here'); } } = {}) {
  const win = platform === 'win32', own = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const claudeJson = env.CLAUDE_CONFIG_DIR ? path.join(own, '.claude.json') : path.join(home, '.claude.json');
  managed ||= win ? 'C:\\Program Files\\ClaudeCode' : platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
  const keyOf = (p) => { const s = path.resolve(p).replace(/\\/g, '/'); return win ? s.toLowerCase() : s; };
  const undos = new Map(); // id → { file, changes, made } of the last changes to JSON files
  let last = Promise.resolve();
  const inOrder = (work) => { const now = last.then(work); last = now.catch(() => {}); return now; };

  // ---- where a project's things are
  async function placeOf(folder) {
    if (!folder) return null;
    if (!path.isAbsolute(folder) || !await isDir(folder)) throw new Error(`There is no folder ${folder}`);
    let top = ''; for (let d = path.resolve(folder); ; d = path.dirname(d)) { if (await exists(path.join(d, '.git'))) { top = d; break; } if (path.dirname(d) === d) break; }
    // A worktree's .git is a file that names the main checkout's.
    let main = top; if (top) { const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(await fs.promises.readFile(path.join(top, '.git'), 'utf8').catch(() => '')); if (m) main = path.resolve(top, m[1]); }
    const up = [path.resolve(folder)]; while (top && keyOf(up.at(-1)) !== keyOf(top)) up.push(path.dirname(up.at(-1)));
    return { folder: up[0], up, main: main || up[0], local: path.join(!top || win || keyOf(main) === keyOf(home) ? up[0] : main, '.claude', 'settings.local.json') };
  }
  async function layersOf(place) {
    const at = [['user', path.join(own, 'settings.json')], ...(place ? [['project', path.join(place.folder, '.claude', 'settings.json')], ['local', place.local]] : []), ['managed', path.join(managed, 'managed-settings.json')]];
    const out = await Promise.all(at.map(async ([scope, file]) => ({ scope, ...(await readJson(file)) })));
    return out.filter((l, i) => out.findIndex((x) => keyOf(x.file) === keyOf(l.file)) === i); // the home folder as a project
  }
  // An entry of a map in the settings: the highest file that has it decides.
  const entryIn = (layers, key, name) => { const l = layers.findLast((x) => isObj(x.data[key]) && Object.hasOwn(x.data[key], name)); return l ? { scope: l.scope, value: l.data[key][name] } : null; };
  const allOf = (layers, get) => layers.flatMap((l) => list(get(l.data)).map((value) => ({ scope: l.scope, value })));
  const projectKey = (data, place) => Object.keys(isObj(data.projects) ? data.projects : {}).find((k) => keyOf(k) === keyOf(place.main)) || (win ? place.main.replace(/\\/g, '/') : place.main);
  const projectOf = (data, place) => { const x = place && data.projects?.[projectKey(data, place)]; return isObj(x) ? x : {}; };

  // ---- reading
  async function mdFile(file, item) {
    const st = await fs.promises.stat(file).catch(() => null); if (!st?.isFile()) return null;
    if (st.size > MOST) return { ...item, path: file, big: true, fields: {}, body: '', seen: '' };
    const source = await fs.promises.readFile(file, 'utf8').catch(() => null); if (source === null) return null;
    return { ...item, path: file, ...topOf(source), seen: hash(source) };
  }
  async function under(dir, deep = 6) { // every .md file, by its path from there
    const out = [], seen = new Set();
    const walk = async (d, rel, left) => { const r = real(d); if (seen.has(r)) return; seen.add(r); for (const n of await names(d)) { const p = path.join(d, n); if (/\.md$/i.test(n)) out.push([...rel, n.slice(0, -3)]); else if (left && out.length < 1000 && await isDir(p)) await walk(p, [...rel, n], left - 1); } };
    await walk(dir, [], deep); return out;
  }
  const skillsIn = async (dir, item) => (await Promise.all((await names(dir)).filter((n) => n !== 'synced').map((n) => mdFile(path.join(dir, n, 'SKILL.md'), { ...item, dir: path.join(dir, n), folderName: n })))).filter(Boolean);
  const commandsIn = async (dir, item) => (await Promise.all((await under(dir)).map((rel) => mdFile(`${path.join(dir, ...rel)}.md`, { ...item, folderName: rel.join(':') })))).filter(Boolean);
  const agentsIn = async (dir, item) => (await Promise.all((await under(dir)).map((rel) => mdFile(`${path.join(dir, ...rel)}.md`, { ...item, folderName: rel.at(-1) })))).filter(Boolean);
  const IN = { skill: skillsIn, command: commandsIn, agent: agentsIn };

  async function pluginsOf(place, layers) {
    const root = env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(own, 'plugins'), record = await readJson(path.join(root, 'installed_plugins.json')), out = [];
    const installs = Object.entries(isObj(record.data.plugins) ? record.data.plugins : {}).map(([id, x]) => [id, [].concat(x).filter(isObj)]);
    const here = (x) => !x.projectPath || (place && [place.folder, place.main].some((f) => keyOf(f) === keyOf(x.projectPath)));
    for (const [id, all] of installs) {
      const x = all.filter(here).at(-1); if (!x) continue;
      const dir = text(x.installPath), manifest = (await readJson(path.join(dir, '.claude-plugin', 'plugin.json'))).data, set = entryIn(layers, 'enabledPlugins', id);
      out.push({ id, name: text(manifest.name) || id.split('@')[0], from: id.split('@').slice(1).join('@'), version: text(x.version), description: text(manifest.description), scope: text(x.scope) || 'user', dir, manifest,
        there: await isDir(dir), on: set ? set.value !== false : manifest.defaultEnabled !== false, fixed: set?.scope === 'managed' });
    }
    for (const id of new Set(layers.flatMap((l) => Object.keys(isObj(l.data.enabledPlugins) ? l.data.enabledPlugins : {})))) if (!installs.some(([x]) => x === id) && !/@(builtin|synced|inline|skills-dir)$/.test(id)) {
      const set = entryIn(layers, 'enabledPlugins', id); if (set.value !== false) out.push({ id, name: id.split('@')[0], from: id.split('@').slice(1).join('@'), version: '', description: '', scope: set.scope, dir: '', manifest: {}, there: false, on: true, fixed: set.scope === 'managed' });
    }
    return out;
  }
  // Paths a plugin names in its manifest, which must stay inside it
  const pathsOf = (p, key) => (typeof p.manifest[key] === 'string' ? [p.manifest[key]] : list(p.manifest[key])).map((x) => path.resolve(p.dir, x)).filter((x) => { const rel = path.relative(p.dir, x); return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); });
  async function partsOf(p, kind) {
    const item = { scope: 'plugin', plugin: p.id, off: !p.on }, key = FOLDER[kind], named = pathsOf(p, key), out = [], usual = path.join(p.dir, key);
    if (kind === 'skill') { for (const dir of [...new Set([usual, ...named])]) { out.push(...await skillsIn(dir, item)); if (dir !== usual) out.push(...[await mdFile(path.join(dir, 'SKILL.md'), { ...item, dir, folderName: path.basename(dir) })].filter(Boolean)); } } else {
      for (const at of named.length ? named : [usual]) out.push(...(/\.md$/i.test(at) ? [await mdFile(at, { ...item, folderName: path.basename(at).slice(0, -3) })].filter(Boolean) : await IN[kind](at, item)));
    }
    return out.map((x) => ({ ...x, name: `${p.name}:${(kind !== 'command' && text(x.fields.name)) || x.folderName}` }));
  }
  async function mapsOf(p, key, usual) { // hooks and MCP servers: the usual file, the files the manifest names, and what stands in it
    const files = [path.join(p.dir, ...usual), ...pathsOf(p, key).filter((f) => /\.json$/i.test(f))];
    const read = await Promise.all([...new Set(files)].map(async (f) => { const d = (await readJson(f)).data; return isObj(d[key]) ? d[key] : key === 'mcpServers' ? d : {}; }));
    return [...read, ...[].concat(p.manifest[key] ?? []).filter(isObj)];
  }
  function hooksIn(map, scope, more = {}) {
    return Object.entries(isObj(map) ? map : {}).flatMap(([event, groups]) => (Array.isArray(groups) ? groups : []).flatMap((g, at) => (Array.isArray(g?.hooks) ? g.hooks : []).map((h, i) => ({
      id: ['hook', scope, more.plugin || '', event, at, i, hash(h)].join('|'), scope, event, matcher: text(g.matcher), type: text(h?.type), timeout: text(h?.timeout),
      what: redactText([h?.command || h?.url || h?.prompt || [h?.server, h?.tool].filter(Boolean).join(' '), ...list(h?.args)].map(text).join(' ')), ...more }))));
  }

  async function read({ folder } = {}) {
    const place = await placeOf(folder), layers = await layersOf(place), plugins = await pluginsOf(place, layers), account = await readJson(claudeJson), problems = [];
    const out = { own, home, state: claudeJson, local: place?.local || '', folder: place?.folder || '', plugins: [], problems, trash: platform === 'darwin' ? 'Trash' : 'Recycle Bin' };
    for (const f of [...layers, account]) if (f.error) problems.push({ kind: 'files', text: `${f.error}. Claude Code skips what is in it.` });

    // Skills, commands and subagents
    for (const kind of ['skill', 'command', 'agent']) {
      const mine = await IN[kind](path.join(own, FOLDER[kind]), { scope: 'user' }), theirs = (await Promise.all((place?.up || []).map((d) => IN[kind](path.join(d, '.claude', FOLDER[kind]), { scope: 'project' })))).flat();
      const synced = kind === 'skill' ? await skillsIn(path.join(own, 'skills', 'synced'), { scope: 'synced' }) : [], org = await IN[kind](path.join(managed, '.claude', FOLDER[kind]), { scope: 'managed' });
      const all = [...org, ...mine, ...synced, ...theirs, ...(await Promise.all(plugins.filter((p) => p.there).map((p) => partsOf(p, kind)))).flat()], seen = new Set();
      out[`${kind}s`] = all.filter((x) => { const k = keyOf(x.path); if (seen.has(k)) return false; seen.add(k); return true; }).map((x) => {
        const f = x.fields, name = x.name || (kind !== 'command' && text(f.name)) || x.folderName;
        return { id: `${kind}|${x.scope}|${x.path}`, kind, scope: x.scope, name, path: x.path, dir: x.dir || '', plugin: x.plugin || '', off: !!x.off, broken: x.broken, big: !!x.big, seen: x.seen, description: text(f.description), hint: Array.isArray(f['argument-hint']) ? `[${f['argument-hint'].join(', ')}]` : text(f['argument-hint']),
          model: text(f.model), tools: toolsOf(f[FIELDS[kind].tools]), who: whoOf(f), body: (x.body || '').replace(LEAD, ''), state: 'on', fixed: false, shadowed: '' };
      });
      for (const x of out[`${kind}s`]) if (x.broken) problems.push({ kind: `${kind}s`, id: x.id, text: `The top of ${x.name} isn't valid YAML, so Claude Code may miss what it says.` });
    }
    const byName = new Map(); // personal before the project's; for subagents the other way round
    for (const x of out.skills) if (x.scope !== 'plugin') { const o = entryIn(layers, 'skillOverrides', x.name); if (o) Object.assign(x, { state: ['on', 'name-only', 'user-invocable-only', 'off'].includes(o.value) ? o.value : 'on', fixed: o.scope === 'managed' }); if (byName.has(x.name)) x.shadowed = byName.get(x.name).scope; else byName.set(x.name, x); }
    for (const x of out.commands) if (x.scope !== 'plugin' && byName.has(x.name)) x.shadowed = 'skill';
    const denied = allOf(layers, (d) => d.permissions?.deny), firstAgent = new Map();
    for (const x of [...out.agents].sort((a, b) => ['managed', 'project', 'user', 'plugin'].indexOf(a.scope) - ['managed', 'project', 'user', 'plugin'].indexOf(b.scope))) {
      const by = denied.filter((r) => r.value === `Agent(${x.name})` || r.value === `Task(${x.name})`); if (by.length) Object.assign(x, { state: 'off', fixed: by.some((r) => r.scope === 'managed') });
      if (firstAgent.has(x.name)) x.shadowed = firstAgent.get(x.name).scope; else firstAgent.set(x.name, x);
      if (x.scope !== 'plugin' && !x.broken && !x.description) problems.push({ kind: 'agents', id: x.id, text: `The subagent ${x.name} has no description, which Claude Code needs.` });
    }
    for (const x of out.skills) if (x.shadowed) problems.push({ kind: 'skills', id: x.id, text: `The skill ${x.name} is there twice. Claude Code uses ${x.shadowed === 'managed' ? 'your organization\'s' : x.shadowed === 'user' ? 'yours' : 'the other one'}, ${x.scope === 'project' ? 'not the project\'s' : `not the one in ${x.dir}`}.` });

    // CLAUDE.md files and rules
    const docs = [], add = async (file, scope, more = {}) => { if (docs.some((d) => keyOf(d.path) === keyOf(file))) return null; const x = await mdFile(file, {}); if (!x) return null; const d = { id: `doc|${file}`, scope, path: file, lines: x.body ? x.body.trimEnd().split('\n').length : 0, note: '', ...more }; docs.push(d); return x; };
    await add(path.join(managed, 'CLAUDE.md'), 'managed'); await add(path.join(own, 'CLAUDE.md'), 'user');
    const rules = async (dir, scope) => { for (const rel of await under(dir)) { const x = await add(`${path.join(dir, ...rel)}.md`, scope), on = x && [].concat(x.fields.paths ?? []).map(text).filter(Boolean); if (on?.length) docs.at(-1).note = `Only for ${on.join(', ')}`; } };
    await rules(path.join(own, 'rules'), 'user');
    if (place) {
      const above = []; for (let d = place.folder; path.dirname(d) !== d; d = path.dirname(d)) above.unshift(d);
      let has = false, told = ''; const agents = [];
      for (const d of above) for (const [rel, scope] of [[['CLAUDE.md'], 'project'], [['.claude', 'CLAUDE.md'], 'project'], [['CLAUDE.local.md'], 'local'], [['AGENTS.md'], 'agents'], [['.claude', 'AGENTS.md'], 'agents']]) {
        if (scope === 'agents') { agents.push(path.join(d, ...rel)); continue; }
        const x = await add(path.join(d, ...rel), scope); if (x) { has = true; told += `\n${x.body}`; }
      }
      const conf = [layers[0], layers.find((l) => l.scope === 'managed')].map((l) => (l?.data.pluginConfigs?.['cc-plugin-agents-md@builtin'] || l?.data.pluginConfigs?.['agents-md@builtin'])?.options?.instructionFiles).filter(Boolean).at(-1);
      for (const f of agents) if (await add(f, 'project') && has && conf !== 'claude-md-and-agents-md') docs.at(-1).note = /(^|\s)@\S*AGENTS\.md/m.test(told) ? 'Read through CLAUDE.md' : 'Not read, because there is a CLAUDE.md';
      await rules(path.join(place.folder, '.claude', 'rules'), 'project');
      await add(path.join(own, 'projects', place.main.replace(/[^a-zA-Z0-9]/g, '-'), 'memory', 'MEMORY.md'), 'memory');
    }
    out.docs = docs;
    out.missing = [[path.join(own, 'CLAUDE.md'), 'user'], ...(place ? [[path.join(place.folder, 'CLAUDE.md'), 'project'], [path.join(place.folder, 'CLAUDE.local.md'), 'local']] : [])].filter(([f, scope]) => !docs.some((d) => keyOf(d.path) === keyOf(f) || (scope === 'project' && keyOf(d.path) === keyOf(path.join(place.folder, '.claude', 'CLAUDE.md'))))).map(([p, scope]) => ({ path: p, scope }));

    // Hooks
    out.hooks = [...layers.flatMap((l) => hooksIn(l.data.hooks, l.scope)), ...(await Promise.all(plugins.filter((p) => p.there).map(async (p) => (await mapsOf(p, 'hooks', ['hooks', 'hooks.json'])).flatMap((m) => hooksIn(m, 'plugin', { plugin: p.id, off: !p.on }))))).flat()];
    out.hooksOff = layers.findLast((l) => typeof l.data.disableAllHooks === 'boolean')?.data.disableAllHooks === true;

    // MCP servers
    const { servers } = await serversOf(place, layers, account, plugins);
    out.servers = servers.map(({ raw, ...s }) => { const { shown, secrets } = hideServer(raw); return { ...s, ...shown, hidden: Object.keys(secrets).length, seen: hash(raw) }; });
    for (const s of out.servers) if (s.url && !s.type) problems.push({ kind: 'servers', id: s.id, text: `The MCP server ${s.name} has an address but no type, so Claude Code can't use it. Choose http or sse.` });

    out.plugins = await Promise.all(plugins.map(async ({ manifest, ...p }) => { const n = (k) => out[k].filter((x) => x.plugin === p.id).length; return { ...p, has: { skills: n('skills'), commands: n('commands'), agents: n('agents'), hooks: n('hooks'), servers: out.servers.filter((x) => x.plugin === p.id).length } }; }));
    for (const p of out.plugins) if (p.on && !p.there) problems.push({ kind: 'plugins', id: p.id, text: `The plugin ${p.id} is turned on but isn't installed on this computer.` });
    out.rules = layers.flatMap((l) => ['deny', 'ask', 'allow'].flatMap((which) => list(l.data.permissions?.[which]).map((rule) => ({ id: ['rule', l.scope, which, hash(rule)].join('|'), scope: l.scope, which, rule: redactText(rule) }))));
    out.modes = layers.filter((l) => typeof l.data.permissions?.defaultMode === 'string').map((l) => ({ scope: l.scope, mode: l.data.permissions.defaultMode }));
    const mcp = place && await readJson(path.join(place.folder, '.mcp.json'));
    if (mcp?.error) problems.push({ kind: 'files', text: `${mcp.error}. Claude Code skips what is in it.` });
    out.files = [...layers.filter((l) => l.scope !== 'managed' || l.there), ...(mcp ? [{ scope: 'project', ...mcp }] : []), { scope: 'state', ...account }].map((l) => ({ scope: l.scope, path: l.file, there: l.there, error: l.error, keys: Object.keys(l.data).slice(0, 60) }));
    return out;
  }

  async function serversOf(place, layers, account, plugins) {
    const mine = projectOf(account.data, place), out = [], off = new Set(list(mine.disabledMcpServers)), at = place && await readJson(path.join(place.folder, '.mcp.json'));
    const add = (map, scope, more = () => ({})) => { for (const [name, raw] of Object.entries(isObj(map) ? map : {})) if (isObj(raw)) { const m = more(name), key = m.key || name; out.push({ id: `server|${scope}|${key}`, key, scope, name, state: off.has(key) ? 'off' : 'on', fixed: false, off: false, plugin: '', raw, ...m }); } };
    add(account.data.mcpServers, 'user'); add(mine.mcpServers, 'local');
    if (at) {
      const no = new Set([...allOf(layers, (d) => d.disabledMcpjsonServers).map((x) => x.value), ...list(mine.disabledMcpjsonServers)]), yes = new Set([...allOf(layers, (d) => d.enabledMcpjsonServers).map((x) => x.value), ...list(mine.enabledMcpjsonServers)]), every = layers.some((l) => l.data.enableAllProjectMcpServers === true);
      add(at.data.mcpServers, 'project', (name) => ({ state: no.has(name) || off.has(name) ? 'off' : every || yes.has(name) ? 'on' : 'ask' }));
    }
    for (const p of plugins) if (p.there) for (const m of await mapsOf(p, 'mcpServers', ['.mcp.json'])) add(m, 'plugin', (name) => ({ key: `plugin:${p.name}:${name}`, name: `${p.name}:${name}`, plugin: p.id, off: !p.on }));
    return { servers: out, account };
  }

  // ---- changing
  const find = async (kind, id, folder) => { const x = (await read({ folder }))[kind].find((i) => i.id === id); if (!x) throw new Error('It isn\'t there any more. The list was read again.'); return x; };
  const mine = (x) => { if (!['user', 'project'].includes(x.scope)) throw new Error('This one can\'t be changed here'); return x; };
  async function writeMd(file, source) {
    await note(file, 'opened'); await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const at = real(file), st = await fs.promises.stat(at).catch(() => null); replaceFile(at, source, st ? { mode: st.mode & 0o777 } : {}); await note(file, 'saved');
  }
  // change(data) alters a copy → { undo }, or {} when nothing changed
  async function writeJson(file, change, { create = true } = {}) {
    const work = async () => {
      const now = await readJson(file); if (now.error) throw new Error(`${now.error}. Repair it first.`); if (!now.there && !create) throw new Error(`There is no ${file}`);
      const data = structuredClone(now.data); change(data);
      const changes = changesOf(now.data, data); if (!changes.length) return {};
      const indent = /^[{[]\s*\n([ \t]+)/.exec(now.source.replace(/^\uFEFF/, ''))?.[1] || 2, eol = /\r\n/.test(now.source) ? '\r\n' : '\n';
      const source = `${now.source.startsWith('\uFEFF') ? '\uFEFF' : ''}${JSON.stringify(data, null, indent).replace(/\n/g, eol)}${!now.source || /\n$/.test(now.source) ? eol : ''}`;
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const at = real(file), st = await fs.promises.stat(at).catch(() => null); replaceFile(at, source, { mode: st ? st.mode & 0o777 : file === claudeJson ? 0o600 : 0o644 });
      const undo = crypto.randomUUID(); undos.set(undo, { file, changes }); if (undos.size > 30) undos.delete(undos.keys().next().value);
      return { undo, made: !now.there };
    };
    return keyOf(file) === keyOf(claudeJson) ? locked(real(file), work) : work();
  }
  // The person's own settings of a project stay out of Git, as Claude Code sees to when it makes the file.
  const git = (cwd, args) => new Promise((resolve) => { execFile('git', args, { cwd, windowsHide: true, timeout: 5000 }, (err, stdout) => resolve({ code: err ? err.code : 0, out: String(stdout).trim() })); });
  async function writeSettings(scope, place, change) {
    const file = scope === 'user' ? path.join(own, 'settings.json') : !place ? '' : scope === 'project' ? path.join(place.folder, '.claude', 'settings.json') : scope === 'local' ? place.local : '';
    if (!file) throw new Error('Choose a project first');
    const r = await writeJson(file, change), dir = path.dirname(path.dirname(file));
    if (r.made && scope === 'local' && (await git(dir, ['check-ignore', '-q', file])).code === 1) {
      const to = (await git(dir, ['rev-parse', '--git-path', 'info/exclude'])).out;
      if (to) { const f = path.resolve(dir, to), had = await fs.promises.readFile(f, 'utf8').catch(() => ''); await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.writeFile(f, `${had}${had && !had.endsWith('\n') ? '\n' : ''}**/.claude/settings.local.json\n`); }
    }
    return r.undo ? { undo: r.undo } : {};
  }
  const put = (data, key, name, value) => { if (value === undefined) { if (isObj(data[key])) { delete data[key][name]; if (!Object.keys(data[key]).length) delete data[key]; } } else { if (!isObj(data[key])) data[key] = {}; data[key][name] = value; } };
  const inList = (data, key, value, on) => { const now = list(data[key]), next = on ? (now.includes(value) ? now : [...now, value]) : now.filter((x) => x !== value); if (next.length || Array.isArray(data[key])) data[key] = next; };
  // An entry of a map, for the person only: never in the file they share. usual: what holds without an entry
  async function choose(place, key, name, value, usual, scope) {
    const layers = await layersOf(place), at = (s) => isObj(layers.find((l) => l.scope === s)?.data[key]) && Object.hasOwn(layers.find((l) => l.scope === s).data[key], name);
    if (at('managed')) throw new Error('Your organization\'s settings decide this one');
    const to = place && (at('local') || at('project') || scope !== 'user') ? 'local' : 'user', rest = entryIn(layers.filter((l) => l.scope !== to), key, name);
    return writeSettings(to, place, (d) => put(d, key, name, value === usual && (rest ? rest.value : usual) === usual ? undefined : value));
  }

  // What the page sends for a file, checked → the fields to write
  function fieldsFor(kind, values, now) {
    const out = {}, as = FIELDS[kind], was = (f) => now?.[f] ?? '';
    for (const f of ['description', 'hint', 'model']) if (as[f] && f in values && String(values[f]).trim() !== was(f).trim()) out[as[f]] = String(values[f]).trim() || undefined;
    if (values.tools && !same(values.tools, now?.tools || [])) out[as.tools] = values.tools.length ? list(values.tools).map((t) => t.trim()).join(', ') : undefined;
    if (kind !== 'agent' && WHO[values.who] && values.who !== (now?.who || 'both')) Object.assign(out, { 'disable-model-invocation': undefined, 'user-invocable': undefined }, WHO[values.who]);
    return out;
  }
  const checkName = (kind, name) => { const s = String(name || '').trim(); if (!(kind === 'command' ? /^[a-z0-9][\w-]{0,63}(:[a-z0-9][\w-]{0,63}){0,3}$/i : /^[a-z0-9][a-z0-9-]{0,63}$/).test(s) || s.split(':').some((x) => RESERVED.test(x))) throw new Error('A name has small letters, digits and hyphens, such as refund-check'); return s; };
  const fileFor = (kind, dir, name) => (kind === 'skill' ? path.join(dir, 'skills', name, 'SKILL.md') : `${path.join(dir, FOLDER[kind], ...name.split(':'))}.md`);
  const dirFor = (scope, place) => { if (scope === 'user') return own; if (scope !== 'project' || !place) throw new Error('Choose a project first'); return path.join(place.folder, '.claude'); };

  function serverFrom(values, before = {}, secrets = {}) {
    const type = ['stdio', 'http', 'sse'].includes(values.type) ? values.type : before.type, pairs = (all) => Object.fromEntries((all || []).filter((x) => x.name.trim()).map((x) => [x.name.trim(), unhide(x.value, secrets)]));
    const { command, args, env: _e, url, headers, ...rest } = before, out = { ...rest, type };
    if (!type) throw new Error('Choose what kind of server it is'); if (type === 'stdio') { if (!values.command?.trim()) throw new Error('Enter the command that starts it'); return { ...out, command: unhide(values.command.trim(), secrets), args: list(values.args).map((a) => unhide(a, secrets)), env: pairs(values.env) }; }
    const at = unhide(values.url || '', secrets).trim(); if (!/^(https?:\/\/|\$\{)/i.test(at)) throw new Error('Enter an address that starts with http:// or https://');
    const h = pairs(values.headers); return { ...out, url: at, ...(Object.keys(h).length || headers ? { headers: h } : {}) };
  }
  // Where a server's entry is → change(map of servers)
  function writeServers(scope, place, change) {
    if (scope === 'project') { if (!place) throw new Error('Choose a project first'); return writeJson(path.join(place.folder, '.mcp.json'), (d) => { if (!isObj(d.mcpServers)) d.mcpServers = {}; change(d.mcpServers); }); }
    if (scope !== 'user' && !(scope === 'local' && place)) throw new Error('Choose a project first');
    return writeJson(claudeJson, (d) => { const x = scope === 'user' ? d : inProject(d, place); if (!isObj(x.mcpServers)) x.mcpServers = {}; change(x.mcpServers); });
  }
  const inProject = (d, place) => { if (!isObj(d.projects)) d.projects = {}; const k = projectKey(d, place); if (!isObj(d.projects[k])) d.projects[k] = {}; return d.projects[k]; };
  async function rawServer(place, id) {
    const layers = await layersOf(place), { servers } = await serversOf(place, layers, await readJson(claudeJson), await pluginsOf(place, layers)), s = servers.find((x) => x.id === id);
    if (!s) throw new Error('It isn\'t there any more. The list was read again.'); return { s, layers };
  }
  const settingsWith = async (place, scope) => (await layersOf(place)).find((l) => l.scope === scope)?.data || {};
  const hookAt = (data, id) => { const [, , , event, at, i, h] = id.split('|'), g = data.hooks?.[event]?.[at], x = g?.hooks?.[i]; if (!x || hash(x) !== h) throw new Error('It isn\'t there any more. The list was read again.'); return { event, at: +at, i: +i, g, x }; };
  function dropHook(data, { event, at, i, g }) {
    g.hooks.splice(i, 1); if (!g.hooks.length) data.hooks[event].splice(at, 1); if (!data.hooks[event].length) delete data.hooks[event]; if (!Object.keys(data.hooks).length) delete data.hooks;
  }
  const onlyOwn = (scope) => { if (!['user', 'project', 'local'].includes(scope)) throw new Error('This one can\'t be changed here'); return scope; };

  const ops = {
    read,
    // The other files of a skill
    async extras({ folder, id }) {
      const x = await find('skills', id, folder), out = [];
      const walk = async (d, deep) => { for (const e of await fs.promises.readdir(d, { withFileTypes: true }).catch(() => [])) { if (out.length >= FILES) return; const p = path.join(d, e.name); if (e.isDirectory()) { if (deep && e.name !== '.git' && e.name !== 'node_modules') await walk(p, deep - 1); } else if (p !== x.path) out.push(path.relative(x.dir, p)); } };
      await walk(x.dir, 4); return { files: out.sort() };
    },
    async save({ folder, kind, id, seen, values }) {
      const x = mine(await find(`${kind}s`, id, folder)); if (x.seen !== seen) throw new Error('The file was changed meanwhile. Look at it again before you save.');
      if (x.broken) throw new Error('The top of the file isn\'t valid YAML. Open the file and repair it first.');
      const source = await fs.promises.readFile(x.path, 'utf8'); await writeMd(x.path, withTop(source, fieldsFor(kind, values, x), typeof values.body === 'string' ? (LEAD.exec(topOf(source).body)?.[0] || '') + values.body : undefined)); return {};
    },
    async create({ folder, kind, scope, name, values }) {
      const place = await placeOf(folder), called = checkName(kind, name), file = fileFor(kind, dirFor(scope, place), called);
      if (kind === 'agent' && !String(values.description || '').trim()) throw new Error('Say when to use it: Claude Code needs that');
      if (await exists(kind === 'skill' ? path.dirname(file) : file)) throw new Error(`There is a ${WORD[kind]} ${called} already`);
      await writeMd(file, withTop('', { ...(kind !== 'command' && { name: called }), ...fieldsFor(kind, values, null) }, `\n${String(values.body || '').trim()}\n`)); return { id: `${kind}|${scope}|${file}`, path: file };
    },
    async copy({ folder, kind, id, scope }) {
      const x = await find(`${kind}s`, id, folder), dir = dirFor(scope, await placeOf(folder)), name = checkName(kind, x.name.split(':').at(-1)), file = fileFor(kind, dir, name);
      if (await exists(kind === 'skill' ? path.dirname(file) : file)) throw new Error(`There is a ${WORD[kind]} ${name} already`);
      await fs.promises.mkdir(path.dirname(kind === 'skill' ? path.dirname(file) : file), { recursive: true });
      if (kind === 'skill') await fs.promises.cp(real(x.dir), path.dirname(file), { recursive: true, errorOnExist: true, force: false }); else await fs.promises.copyFile(x.path, file, fs.constants.COPYFILE_EXCL);
      return { id: `${kind}|${scope}|${file}`, path: file };
    },
    async rule({ folder, scope, name, paths }) {
      const file = `${path.join(dirFor(scope, await placeOf(folder)), 'rules', checkName('skill', name))}.md`; if (await exists(file)) throw new Error('There is a rule with this name already');
      await writeMd(file, withTop('', list(paths).length ? { paths } : {}, '\n')); return { path: file };
    },
    async removeDoc({ folder, id }) { const x = await find('docs', id, folder); if (!['user', 'project', 'local'].includes(x.scope)) throw new Error('This one can\'t be deleted here'); await note(x.path, 'deleted'); await trash(x.path); return {}; },
    async remove({ folder, kind, id }) { const x = mine(await find(`${kind}s`, id, folder)); await note(x.path, 'deleted'); await trash(kind === 'skill' ? x.dir : x.path); return {}; },
    // A new CLAUDE.md, or an empty settings file
    async make({ folder, path: file }) {
      const now = await read({ folder }), doc = now.missing.some((m) => m.path === file), json = now.files.some((f) => f.path === file && !f.there && f.scope !== 'state'); if (!doc && !json) throw new Error('This file can\'t be made here');
      if (doc) { await fs.promises.mkdir(path.dirname(file), { recursive: true }); await fs.promises.writeFile(file, '', { flag: 'wx' }); return {}; }
      await fs.promises.mkdir(path.dirname(file), { recursive: true }); await fs.promises.writeFile(file, '{\n}\n', { flag: 'wx' }); return {};
    },
    async state({ folder, kind, id, value }) {
      const place = await placeOf(folder), x = await find(kind, id, folder); if (x.fixed) throw new Error('Your organization\'s settings decide this one');
      if (kind === 'skills') { if (x.scope === 'plugin' || !['on', 'name-only', 'user-invocable-only', 'off'].includes(value)) throw new Error('This one goes on and off with its plugin'); return choose(place, 'skillOverrides', x.name, value, 'on', x.scope === 'project' ? 'project' : 'user'); }
      if (kind === 'plugins') return choose(place, 'enabledPlugins', x.id, value === 'on', null, x.scope);
      if (kind === 'agents') {
        const rules = [`Agent(${x.name})`, `Task(${x.name})`], to = x.scope === 'user' || !place ? 'user' : 'local', deny = (d, fn) => { if (!isObj(d.permissions)) d.permissions = {}; d.permissions.deny = fn(list(d.permissions.deny)); if (!d.permissions.deny.length) delete d.permissions.deny; if (!Object.keys(d.permissions).length) delete d.permissions; };
        if (value !== 'on') return writeSettings(to, place, (d) => deny(d, (all) => [...all, rules[0]]));
        const by = (await layersOf(place)).filter((l) => list(l.data.permissions?.deny).some((r) => rules.includes(r))).map((l) => l.scope); if (by.includes('project')) throw new Error('The settings shared with the team turn it off. Take the rule out under Permissions.');
        let r = {}; for (const scope of by) r = await writeSettings(scope, place, (d) => deny(d, (all) => all.filter((y) => !rules.includes(y)))); return by.length > 1 ? {} : r;
      }
      if (kind !== 'servers') throw new Error('This can\'t be turned on or off');
      if (!place) throw new Error('A server is turned off for one project. Choose the project first.');
      if (x.scope !== 'project') return writeJson(claudeJson, (d) => inList(inProject(d, place), 'disabledMcpServers', x.key, value !== 'on')).then(({ undo }) => ({ undo }));
      const on = value === 'on'; if (on && list((await settingsWith(place, 'project')).disabledMcpjsonServers).includes(x.name)) throw new Error('The settings shared with the team turn it off. Take it out of disabledMcpjsonServers there.');
      const lists = projectOf((await readJson(claudeJson)).data, place); // where earlier versions of Claude Code keep the answer
      if (['disabledMcpServers', 'disabledMcpjsonServers', 'enabledMcpjsonServers'].some((k) => list(lists[k]).includes(x.name))) await writeJson(claudeJson, (d) => { const p = inProject(d, place); for (const k of ['disabledMcpServers', 'disabledMcpjsonServers', 'enabledMcpjsonServers']) inList(p, k, x.name, false); });
      if (on && list((await settingsWith(place, 'user')).disabledMcpjsonServers).includes(x.name)) await writeSettings('user', place, (d) => inList(d, 'disabledMcpjsonServers', x.name, false));
      return writeSettings('local', place, (d) => { inList(d, 'disabledMcpjsonServers', x.name, !on); inList(d, 'enabledMcpjsonServers', x.name, on); });
    },
    // ---- MCP servers
    async reveal({ folder, id }) { return { secrets: hideServer((await rawServer(await placeOf(folder), id)).s.raw).secrets }; },
    async server({ folder, id, seen, scope, name, values }) {
      const place = await placeOf(folder);
      if (!id) {
        const called = String(name || '').trim(); if (!/^[\w-]{1,64}$/.test(called) || called === '__proto__') throw new Error('A name has letters, digits, hyphens and underscores');
        const raw = serverFrom(values), { undo } = await writeServers(scope, place, (map) => { if (Object.hasOwn(map, called)) throw new Error(`There is a server ${called} already`); map[called] = raw; }); return { undo, id: `server|${scope}|${called}` };
      }
      const { s } = await rawServer(place, id); onlyOwn(s.scope); if (hash(s.raw) !== seen) throw new Error('It was changed meanwhile. Look at it again before you save.');
      const raw = serverFrom(values, s.raw, hideServer(s.raw).secrets), { undo } = await writeServers(s.scope, place, (map) => { if (hash(map[s.name]) !== seen) throw new Error('It was changed meanwhile. Look at it again before you save.'); map[s.name] = raw; }); return { undo };
    },
    async dropServer({ folder, id }) { const place = await placeOf(folder), { s } = await rawServer(place, id); onlyOwn(s.scope); const { undo } = await writeServers(s.scope, place, (map) => { delete map[s.name]; }); return { undo }; },
    // ---- hooks and permissions
    async hook({ folder, id }) { const [, scope] = id.split('|'); onlyOwn(scope); const { event, g, x } = hookAt(await settingsWith(await placeOf(folder), scope), id); return { hook: { scope, event, matcher: text(g.matcher), command: text(x.command), timeout: text(x.timeout), args: list(x.args) } }; },
    async saveHook({ folder, id, scope, event, matcher, command, timeout }) {
      const place = await placeOf(folder), from = id?.split('|')[1]; if (!/^[A-Za-z]{2,40}$/.test(event)) throw new Error('Choose when it runs'); if (!command?.trim()) throw new Error('Enter the command it runs');
      return writeSettings(onlyOwn(from || scope), place, (d) => {
        const old = id && hookAt(d, id), { timeout: _t, ...kept } = old ? old.x : { type: 'command' }, h = { ...kept, command: command.trim(), ...(Number(timeout) > 0 && { timeout: Number(timeout) }) }, m = String(matcher || '').trim();
        if (old && old.event === event && text(old.g.matcher) === m) { old.g.hooks[old.i] = h; return; }
        if (old) dropHook(d, old);
        if (!isObj(d.hooks)) d.hooks = {}; const groups = Array.isArray(d.hooks[event]) ? d.hooks[event] : d.hooks[event] = [], g = groups.find((x) => text(x?.matcher) === m && Array.isArray(x.hooks));
        if (g) g.hooks.push(h); else groups.push({ ...(m && { matcher: m }), hooks: [h] });
      });
    },
    async dropHook({ folder, id }) { return writeSettings(onlyOwn(id.split('|')[1]), await placeOf(folder), (d) => dropHook(d, hookAt(d, id))); },
    async addRule({ folder, scope, which, rule }) {
      const r = String(rule || '').trim(); if (!/^[\w*-]+(\([\s\S]+\))?$/.test(r)) throw new Error('A rule is the name of a tool, or a tool with what it is about: Bash(npm run test *)'); if (!['allow', 'ask', 'deny'].includes(which)) throw new Error('Choose what happens');
      return writeSettings(onlyOwn(scope), await placeOf(folder), (d) => { if (!isObj(d.permissions)) d.permissions = {}; if (list(d.permissions[which]).includes(r)) throw new Error('This rule is there already'); d.permissions[which] = [...list(d.permissions[which]), r]; });
    },
    async dropRule({ folder, id }) {
      const [, scope, which, h] = id.split('|');
      return writeSettings(onlyOwn(scope), await placeOf(folder), (d) => { const all = d.permissions?.[which]; if (!list(all).some((r) => hash(r) === h)) throw new Error('It isn\'t there any more. The list was read again.'); d.permissions[which] = all.filter((r) => hash(r) !== h); });
    },
    // Takes back one change to a JSON file, if what it changed is still as it left it.
    async undo({ undo }) {
      const u = undos.get(undo); if (!u) throw new Error('This can\'t be undone any more'); undos.delete(undo);
      await writeJson(u.file, (d) => { for (const c of u.changes) {
        let x = d; for (const k of c.at.slice(0, -1)) { if (!isObj(x[k])) x[k] = {}; x = x[k]; }
        const k = c.at.at(-1); if (Object.hasOwn(x, k) !== c.has || !same(x[k], c.after)) throw new Error('It was changed again since, so it stays as it is');
        if (c.had) x[k] = c.before; else delete x[k];
      } });
      return {};
    },
  };
  return Object.fromEntries(Object.entries(ops).map(([k, fn]) => [k, (args) => inOrder(() => fn(args || {}))]));
}

function register(ipcMain) {
  const history = () => require('./localhistory').localHistory();
  const ops = createClaudeSetup({ note: (file, why) => history().note(file, why), trash: (p) => require('electron').shell.trashItem(p) });
  ipcMain.handle('claude-setup', async (_e, { op, ...args }) => {
    try { if (!Object.hasOwn(ops, op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...(await ops[op](args)) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { createClaudeSetup, topOf, withTop, toolsOf, hideServer, register };
