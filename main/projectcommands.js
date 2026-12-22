'use strict';
// Project Commands: finds the .vscode/commands.json, sql-commands.json and endpoints.json files anywhere below some folders,
// and the Spring services there with the address of their API documents. Only reads. Nothing found here is ever run or
// requested by this file: the window asks for that after a click.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const KINDS = { 'commands.json': 'commands', 'sql-commands.json': 'sql', 'endpoints.json': 'endpoints' };
const SKIP = new Set(['node_modules', '.git', '.svn', '.hg', 'target', 'build', 'dist', 'out', '.gradle', '.idea', '.venv', 'venv', '__pycache__']);
const MAX_DIRS = 60000, MAX_DEPTH = 14, MAX_BYTES = 2 * 1024 * 1024, AT_ONCE = 24;
const SPRING = /^application\.(properties|ya?ml)$/i;

async function inTurns(list, work) { let i = 0; await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (i < list.length) await work(list[i++]); })); }

async function readCommands(file, kind) {
  const dir = path.dirname(path.dirname(file)), about = { path: file, dir, kind };
  try {
    const st = await fs.promises.stat(file);
    if (st.size > MAX_BYTES) return { ...about, error: 'The file is larger than 2 MB' };
    return { ...about, text: (await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, ''), mtimeMs: st.mtimeMs, size: st.size };
  } catch (err) { return err.code === 'ENOENT' ? null : { ...about, error: err.message }; }
}

// ---- Spring services
// '${PORT:8080}' → '8080': the value it has when nothing is set. Without a default it stays unknown.
const plain = (v) => { const s = String(v ?? '').trim(); const m = /^\$\{[^:{}]+(?::([^{}]*))?\}$/.exec(s); return m ? m[1] ?? '' : s; };
function propertiesOf(text) {
  const out = {};
  for (const line of text.replace(/\\\r?\n\s*/g, '').split(/\r?\n/)) { const m = /^\s*([^#!=:\s][^=:\s]*)\s*[=:\s]\s*(.*?)\s*$/.exec(line); if (m) out[m[1]] = m[2]; }
  return out;
}
function flat(node, at = '', out = {}) {
  for (const [k, v] of Object.entries(node || {})) { const key = at ? `${at}.${k}` : k; if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, key, out); else out[key] = v; }
  return out;
}
// A service's settings file → { port, base, docs } or { why } when its address can't be told from it. null: not a web service's.
function serviceOf(text, name) {
  let p;
  try {
    // Only the first YAML document: later ones are for a profile.
    p = /\.properties$/i.test(name) ? propertiesOf(text) : flat(yaml.loadAll(text, null, { json: true })[0]);
  } catch (err) { return { why: `Its settings could not be read: ${err.message.split('\n')[0]}` }; }
  if (/^none$/i.test(plain(p['spring.main.web-application-type']))) return null;
  const asked = String(p['server.port'] ?? '').trim(), port = plain(asked) || (asked ? asked : '8080');
  if (port === '0') return { why: 'It takes a different port at each start' };
  if (!/^\d{1,5}$/.test(port)) return { why: `Its port is set as ${port}` };
  const slash = (s) => (s ? `/${s.replace(/^\/+|\/+$/g, '')}` : '').replace(/^\/$/, '');
  const base = slash(plain(p['server.servlet.context-path']) || plain(p['spring.webflux.base-path']));
  const tls = p['server.ssl.key-store'] || p['server.ssl.bundle'] || p['server.ssl.certificate'];
  const url = `${tls && plain(p['server.ssl.enabled']) !== 'false' ? 'https' : 'http'}://localhost:${port}${base}`;
  return { port, base: url, docs: url + (slash(plain(p['springdoc.api-docs.path'])) || '/v3/api-docs') };
}
async function readService(file) {
  try {
    const st = await fs.promises.stat(file); if (st.size > MAX_BYTES) return null;
    const found = serviceOf(await fs.promises.readFile(file, 'utf8'), path.basename(file));
    return found && { path: file, dir: path.dirname(file).replace(/[\\/](src[\\/]main[\\/]resources|config)([\\/]config)?$/, ''), ...found };
  } catch { return null; }
}

// → { files: [{ path, dir, kind, text, mtimeMs, size } | { path, dir, kind, error }], services, more: some folders weren't looked in }
async function find(folders) {
  const seen = new Set(), json = new Map(), spring = [], watch = new Set();
  let dirs = [...new Set(folders.map((f) => path.resolve(f)))].map((d) => [d, 0]), more = false;
  while (dirs.length) {
    const next = [];
    await inTurns(dirs, async ([dir, depth]) => {
      if (seen.has(dir)) return;
      if (seen.size >= MAX_DIRS) { more = true; return; }
      seen.add(dir);
      for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const at = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (d.name === '.vscode') { watch.add(at); for (const [name, kind] of Object.entries(KINDS)) json.set(path.join(at, name), kind); }
          else if (!SKIP.has(d.name) && at.split(path.sep).slice(-2).join('/') !== 'src/test') { if (depth < MAX_DEPTH) next.push([at, depth + 1]); else more = true; }
        } else if (d.isFile() && SPRING.test(d.name)) spring.push(at);
      }
    });
    dirs = next;
  }
  const files = [], services = [];
  await inTurns([...json], async ([file, kind]) => { const f = await readCommands(file, kind); if (f) files.push(f); });
  await inTurns(spring, async (file) => { const s = await readService(file); if (s) services.push(s); });
  const byPath = (a, b) => (a.path < b.path ? -1 : 1);
  return { files: files.sort(byPath), services: services.sort(byPath), more, watch: [...watch] };
}

// Follows the .vscode folders found last. told() when one of the files in them changes.
function createWatch(told) {
  let watchers = [], timer = null;
  return (dirs) => {
    for (const w of watchers) w.close();
    watchers = dirs.slice(0, 2000).flatMap((dir) => {
      try {
        const w = fs.watch(dir, (_type, name) => { if (name && !KINDS[String(name)]) return; clearTimeout(timer); timer = setTimeout(told, 200); });
        w.on('error', () => w.close());
        return [w];
      } catch { return []; }
    });
  };
}

function register(ipcMain) {
  const { windows, alive } = require('./windows');
  const follow = createWatch(() => alive(windows.main)?.webContents.send('project-commands'));
  ipcMain.handle('project-commands', async (_e, { folders }) => {
    if (!Array.isArray(folders) || folders.some((f) => typeof f !== 'string' || !path.isAbsolute(f))) return { ok: false, error: 'No such folder' };
    try { const { watch, ...found } = await find(folders); follow(watch); return { ok: true, ...found }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { find, serviceOf, createWatch, register };
