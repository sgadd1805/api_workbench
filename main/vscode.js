'use strict';
// The VS Code page: a full VS Code editor, so that its plugins work here. It is VSCodium's server build (VS Code's open source code
// without Microsoft's additions), downloaded once from GitHub when the user turns the page on, and checked against the hashes below.
//
//   the page's iframe → the front (createFront, in this process) → the editor's server (a program of its own, on 127.0.0.1)
//
// The front exists for three reasons:
//   - who may come in: the editor can run programs, so its address holds a random name (<name>.localhost) that only this app's page
//     and the editor itself are given. Requests for any other name, or from another site's page, are refused;
//   - what the page may reach: its policy allows the editor itself and the Open VSX store, nothing else;
//   - pages that plugins draw are served from here too. VS Code would load their frame from a Microsoft address.
// The name and port are kept (address.json), because the browser keeps the editor's settings by them.
//
// Plugins are programs that run with the user's rights: neither the front nor the page's policy holds for them.
//
// Files, in userData/vscode/: <version>/ the editor, extensions/ plugins, data/ its own data, address.json, folder, token.
// Must not require Electron at load time (tests run it in plain Node).
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { killTree } = require('./logs');
const { replaceFile } = require('./fsutil');

// Changing the version: every size and hash too (the release has a .sha256 file for each).
const VERSION = '1.143.17232';
const BUILDS = {
  'win32-x64': { bytes: 95599178, sha256: '391348e8fcecce9a6a14907d9663d5d0a67726abb2a001a71aaabe2616613489' },
  'darwin-x64': { bytes: 98187162, sha256: '414a4d2ec2abd60d9a2704d0dd205c256e13ece2f162a3889b914e4a92fb2184' },
  'darwin-arm64': { bytes: 96507870, sha256: '2a33e8d5c39cad9a1f6c81a56c908367a60738f08ff72304ff42b62652c41b01' },
  'linux-x64': { bytes: 102751725, sha256: '0d1e00fa4e3564617aba798a88395d9a5fb507d771d711e0454bb1065a030f7c' },
  'linux-arm64': { bytes: 100314479, sha256: '5ad0ccbda2010e99dbb8306fbabfcfd91c80a56ad579ad7903f6635b95d0615f' },
};
// There is no build for Windows on ARM, which runs the one for x64.
const buildFor = (platform, arch) => { const id = platform === 'win32' && arch === 'arm64' ? 'win32-x64' : `${platform}-${arch}`; return BUILDS[id] ? { id, ...BUILDS[id] } : null; };
const urlOf = (id) => `https://github.com/VSCodium/vscodium/releases/download/${VERSION}/vscodium-reh-web-${id}-${VERSION}.tar.gz`;

const STORE = { serviceUrl: 'https://open-vsx.org/vscode/gallery', itemUrl: 'https://open-vsx.org/vscode/item', latestUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest', controlUrl: '' };
const STORE_HOSTS = 'https://open-vsx.org https://openvsx.eclipsecontent.org';

// What the editor starts with. The user can change each in its settings.
const DEFAULTS = {
  // Nothing goes out by itself
  'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'update.showReleaseNotes': false, 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
  'extensions.ignoreRecommendations': true, 'workbench.enableExperiments': false, 'workbench.settings.enableNaturalLanguageSearch': false,
  'json.schemaDownload.enable': false, 'npm.fetchOnlinePackageInfo': false, 'typescript.disableAutomaticTypeAcquisition': true, 'typescript.surveys.enabled': false,
  'chat.disableAIFeatures': true,
  // This app starts services itself: a message for each port would be noise
  'remote.autoForwardPorts': false, 'remote.restoreForwardedPorts': false,
  'workbench.startupEditor': 'none', 'workbench.secondarySideBar.defaultVisibility': 'hidden', 'window.commandCenter': false,
  'window.confirmBeforeClose': 'never', // Ctrl+W closes a file there, and the app asks itself (main/windows.js)
};
const COMMANDS = ['workbench.view.extensions', 'workbench.extensions.action.installVSIX'];
const LOOKS = { dark: { 'workbench.colorTheme': 'Dark Modern' }, light: { 'workbench.colorTheme': 'Light Modern' },
  system: { 'window.autoDetectColorScheme': true, 'workbench.preferredDarkColorTheme': 'Dark Modern', 'workbench.preferredLightColorTheme': 'Light Modern' } };

// ---- the front

const WEBVIEW = /^[0-9a-v]{52}$/, FRAME_FILES = /^\/[\w-]+\/static\/out\/vs\/workbench\/contrib\/webview\/browser\/pre\/[\w.-]+$/;

// The editor's own page, with this app's settings and a stricter policy
function changePage(html, { origin, theme, token }) {
  const files = /\/[\w-]+(?=\/static\/)/.exec(html)?.[0]; let found = false; // the folder that its scripts are in
  const out = html.replace(/(<meta id="vscode-workbench-web-configuration" data-settings=")([^"]*)(")/, (_m, before, value, after) => {
    const cfg = JSON.parse(value.replaceAll('&quot;', '"')), root = `${origin.replace(/^http:\/\/[^.]+/, 'http://{{uuid}}')}${files}`;
    found = true;
    cfg.connectionToken = token; // the page would look for it in a cookie, which a frame in this app's page doesn't get
    cfg.configurationDefaults = { ...cfg.configurationDefaults, ...DEFAULTS, ...(LOOKS[theme] || LOOKS.system) };
    cfg.productConfiguration = { ...cfg.productConfiguration, extensionsGallery: STORE, webviewContentExternalBaseUrlTemplate: `${root}/static/out/vs/workbench/contrib/webview/browser/pre/` };
    return before + JSON.stringify(cfg).replaceAll('"', '&quot;') + after;
  });
  if (!found || !files) throw new Error('This version of the editor isn\'t one the app can show');
  return out;
}
function changePolicy(policy, { origin, port }) {
  const own = { 'frame-src': `'self' http://*.localhost:${port} data:`, 'connect-src': `'self' ${origin.replace('http:', 'ws:')} ${STORE_HOSTS}`, 'img-src': `'self' data: blob: ${STORE_HOSTS}` };
  const rest = policy.split(';').map((x) => x.trim()).filter((x) => x && !Object.hasOwn(own, x.split(/\s/)[0]));
  return [...rest, ...Object.entries(own).map(([k, v]) => `${k} ${v}`)].join('; ');
}

// address: { name, port }; server(): { port, token } of the running editor, or null; theme(): 'dark' | 'light' | 'system'; shown(query): its page was loaded
// → { url, send(message) → whether the editor was there, close() }
async function createFront({ address, server, theme = () => 'system', shown = () => {} }) {
  const host = `${address.name}.localhost:${address.port}`, origin = `http://${host}`;
  const links = new Set();
  // Who asks: the editor's page (or this app's, for the frame itself), or a plugin's page, for its frame's files alone.
  const allowed = (req) => {
    const asked = String(req.headers.host || '').toLowerCase(), from = req.headers.origin;
    if (asked === host) return !from || from === origin;
    const [name, rest] = asked.split(/\.(.*)/s);
    return rest === `localhost:${address.port}` && WEBVIEW.test(name) && req.method === 'GET' && FRAME_FILES.test(req.url.split('?')[0]);
  };
  const upstream = (req, s) => {
    const headers = { ...req.headers, cookie: `vscode-tkn=${s.token}` };
    delete headers['accept-encoding']; // the page is changed on its way
    return headers;
  };
  const refuse = (res, code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(text); };
  const app = http.createServer((req, res) => {
    if (!allowed(req)) return refuse(res, 403, 'Forbidden');
    if (req.url === '/api-workbench/link') {
      res.useChunkedEncodingByDefault = false; res.writeHead(200, { 'Content-Type': 'application/x-ndjson', Connection: 'close' }); res.flushHeaders();
      links.add(res); res.on('close', () => links.delete(res)); return;
    }
    const s = server(); if (!s) return refuse(res, 503, 'The editor isn\'t running');
    const page = req.method === 'GET' && req.url.split('?')[0] === '/';
    const out = http.request({ host: '127.0.0.1', port: s.port, method: req.method, path: req.url, headers: upstream(req, s) }, (r) => {
      const headers = { ...r.headers }; delete headers['set-cookie'];
      if (!page || r.statusCode !== 200) { res.writeHead(r.statusCode, headers); r.pipe(res); return; }
      const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => {
        try {
          const html = changePage(Buffer.concat(parts).toString('utf8'), { origin, theme: theme(), token: s.token });
          delete headers['content-length']; delete headers['transfer-encoding'];
          headers['content-security-policy'] = changePolicy(headers['content-security-policy'] || '', { origin, port: address.port });
          res.writeHead(200, headers); res.end(html); shown(new URL(req.url, origin).searchParams);
        } catch (err) { refuse(res, 500, err.message); }
      });
    });
    out.on('error', () => { if (res.headersSent) res.destroy(); else refuse(res, 502, 'The editor didn\'t answer'); });
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  const sockets = new Set();
  app.on('upgrade', (req, socket, head) => {
    const s = server();
    // A page of another site could open a socket without asking first, and only the browser says where it is from.
    if (!s || !allowed(req) || req.headers.origin !== origin) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const to = net.connect(s.port, '127.0.0.1', () => {
      to.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(upstream(req, s)).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
      if (head.length) to.write(head);
      socket.pipe(to); to.pipe(socket);
    });
    for (const [a, b] of [[socket, to], [to, socket]]) { a.setNoDelay(true); sockets.add(a); a.on('error', () => b.destroy()); a.on('close', () => { sockets.delete(a); b.destroy(); }); }
  });
  await new Promise((resolve, reject) => { app.once('error', reject); app.listen(address.port, '127.0.0.1', resolve); });
  return {
    host, url: origin,
    send(message) { for (const res of links) res.write(JSON.stringify(message) + '\n'); return links.size > 0; },
    close() { for (const s of sockets) s.destroy(); app.closeAllConnections(); return new Promise((r) => app.close(r)); },
  };
}

// ---- the editor

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Antivirus programs hold on to new files for a moment.
async function patiently(fn) { for (let i = 0; ; i++) try { return await fn(); } catch (err) { if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err.code)) throw err; await wait(250); } }

// Windows has tar as well; Git's, which may come first on PATH, takes C: for the name of a computer.
const tarFor = (platform, env) => (platform === 'win32' ? path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');
const unpack = (file, to, { platform, env }) => new Promise((resolve, reject) => {
  const p = spawn(tarFor(platform, env), ['-xzf', file, '-C', to], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); let said = '';
  p.stderr.on('data', (d) => { said = (said + d).slice(-500); });
  p.on('error', reject); p.on('close', (code) => (code ? reject(new Error(`The download couldn't be unpacked: ${said.trim() || `tar ended with ${code}`}`)) : resolve()));
});

// options: { dir, fetch, changed(state), platform, arch, env, build (tests) }
// state: { supported, bytes, installed: version | '', newer: whether the app has a later one, phase, got, error, url, folder }
//   phase: 'off' (not downloaded) | 'downloading' | 'unpacking' | 'stopped' | 'starting' | 'running'
function createEditor({ dir, fetch, changed = () => {}, platform = process.platform, arch = process.arch, env = process.env, build = buildFor(platform, arch), run = spawn, home = os.homedir() }) {
  const at = (...p) => path.join(dir, ...p);
  const versions = () => { try { return fs.readdirSync(dir).filter((n) => /^\d+(\.\d+)+$/.test(n) && fs.existsSync(at(n, 'out', 'server-main.js'))); } catch { return []; } };
  const best = () => { const all = versions(); return all.includes(VERSION) ? VERSION : all.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1) || ''; };
  let proc = null, front = null, server = null, theme = 'system', starting = null, download = null, waiting = [];
  const lastFolder = () => { try { return fs.readFileSync(at('folder'), 'utf8'); } catch { return ''; } };
  const state = { supported: !!build, bytes: build?.bytes || 0, installed: best(), newer: false, phase: 'off', got: 0, error: '', url: '', folder: lastFolder() };
  const set = (part) => { Object.assign(state, part); state.newer = !!state.installed && state.installed !== VERSION; changed({ ...state }); return { ...state }; };
  state.phase = state.installed ? 'stopped' : 'off'; state.newer = !!state.installed && state.installed !== VERSION;

  async function install() {
    if (!build) throw new Error('There is no VS Code editor for this kind of computer');
    if (download) return { ...state };
    const stop = download = new AbortController(), file = at('download.tar.gz'), part = at('unpacking');
    set({ phase: 'downloading', got: 0, error: '' });
    try {
      fs.mkdirSync(dir, { recursive: true });
      const r = await fetch(urlOf(build.id), { signal: stop.signal });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      const hash = crypto.createHash('sha256'); let got = 0, told = 0;
      await pipeline(Readable.fromWeb(r.body), new Transform({ transform(d, _e, next) {
        hash.update(d); got += d.length;
        if (got > build.bytes) return next(new Error('The download is larger than it should be'));
        if (got - told > build.bytes / 100) { told = got; set({ got }); } next(null, d);
      } }), fs.createWriteStream(file), { signal: stop.signal });
      if (hash.digest('hex') !== build.sha256) throw new Error('The download isn\'t the file that was expected, so it was deleted');
      set({ phase: 'unpacking', got: build.bytes });
      await patiently(() => fs.promises.rm(part, { recursive: true, force: true })); fs.mkdirSync(part);
      await unpack(file, part, { platform, env });
      stop.signal.throwIfAborted();
      await stopEditor();
      await patiently(() => fs.promises.rm(at(VERSION), { recursive: true, force: true }));
      await patiently(() => fs.promises.rename(part, at(VERSION)));
      for (const v of versions()) if (v !== VERSION) await fs.promises.rm(at(v), { recursive: true, force: true }).catch(() => {}); // an earlier one
      return set({ phase: 'stopped', installed: VERSION });
    } catch (err) {
      set({ phase: best() ? 'stopped' : 'off', installed: best(), error: stop.signal.aborted ? '' : `The editor couldn't be downloaded: ${err.message}` });
      return { ...state };
    } finally {
      download = null;
      for (const f of [file, part]) await fs.promises.rm(f, { recursive: true, force: true }).catch(() => {});
    }
  }

  // The folder it shows, also after one was opened with its own menu
  const shown = (query) => {
    const asked = query.get('folder') || '', folder = platform === 'win32' ? asked.replace(/^\/(?=[a-z]:)/i, '').replaceAll('/', '\\') : asked;
    if (folder !== state.folder) replaceFile(at('folder'), folder, { mode: 0o600 });
    set({ folder });
  };
  // The same name and port each time, unless another program has taken the port.
  async function openFront() {
    if (front) return front;
    let address = null; try { address = JSON.parse(fs.readFileSync(at('address.json'), 'utf8')); } catch { /* the first time */ }
    if (!/^[0-9a-f]{32}$/.test(address?.name) || !Number.isInteger(address?.port)) address = null;
    for (let i = 0; ; i++) {
      const next = address && !i ? address : { name: address?.name || crypto.randomBytes(16).toString('hex'), port: crypto.randomInt(20000, 32000) }; // below the ports that systems give out by themselves
      try { front = await createFront({ address: next, server: () => server, theme: () => theme, shown }); } catch (err) { if (i < 20 && ['EADDRINUSE', 'EACCES'].includes(err.code)) continue; throw err; }
      if (next !== address) replaceFile(at('address.json'), JSON.stringify(next), { mode: 0o600 });
      return front;
    }
  }

  async function launch() {
    const version = best(), root = at(version), f = await openFront(), token = crypto.randomBytes(24).toString('hex');
    replaceFile(at('token'), token, { mode: 0o600 });
    const link = path.join(root, 'extensions', 'api-workbench-link'); fs.mkdirSync(link, { recursive: true });
    for (const n of ['package.json', 'extension.js', 'mdwatch.js']) fs.writeFileSync(path.join(link, n), fs.readFileSync(path.join(__dirname, 'vscode-link', n)));
    const { ELECTRON_RUN_AS_NODE: _a, ELECTRON_NO_ATTACH_CONSOLE: _b, NODE_OPTIONS: _c, ...rest } = env;
    const p = run(path.join(root, platform === 'win32' ? 'node.exe' : 'node'), [path.join(root, 'out', 'server-main.js'), '--host', '127.0.0.1', '--port', '0', '--connection-token-file', at('token'),
      '--accept-server-license-terms', '--telemetry-level', 'off', '--enable-remote-auto-shutdown', '--server-data-dir', at('data'), '--extensions-dir', at('extensions')],
    // The computer's own certificates count too, such as those of a company that inspects the traffic.
    { cwd: home, env: { ...rest, NODE_USE_SYSTEM_CA: '1', API_WORKBENCH_LINK: f.host }, windowsHide: true, detached: platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    proc = p;
    const port = await new Promise((resolve, reject) => {
      let said = ''; const late = setTimeout(() => reject(new Error('it didn\'t start within a minute')), 60_000);
      const hear = (d) => { said = (said + d).slice(-4000); const m = /agent listening on (\d+)/.exec(said); if (m) { clearTimeout(late); resolve(+m[1]); } };
      p.stdout.on('data', hear); p.stderr.on('data', hear);
      p.once('error', (err) => { clearTimeout(late); reject(err); });
      p.once('close', (code) => { clearTimeout(late); reject(new Error(said.trim().split('\n').at(-1) || `it ended with ${code}`)); });
    });
    server = { port, token };
    p.once('close', () => { if (proc !== p) return; proc = server = null; set({ phase: 'stopped', url: '', error: 'The editor has stopped.' }); });
    return set({ phase: 'running', url: f.url, error: '' });
  }
  async function start(opts = {}) {
    if (opts.theme) theme = opts.theme;
    if (server || !best() || ['downloading', 'unpacking'].includes(state.phase)) return { ...state };
    if (!starting) {
      set({ phase: 'starting', error: '' });
      starting = launch().catch((err) => { const p = proc; proc = server = null; if (p?.pid) killTree(p, 'SIGKILL'); return set({ phase: 'stopped', error: `The editor couldn't start: ${err.message}` }); }).finally(() => { starting = null; });
    }
    return starting;
  }
  async function stopEditor() {
    await starting; const p = proc; if (!p) return { ...state };
    proc = server = null; waiting = [];
    const gone = new Promise((r) => { p.once('close', r); });
    killTree(p, 'SIGTERM');
    if (!await Promise.race([gone.then(() => true), wait(5000)])) { killTree(p, 'SIGKILL'); await Promise.race([gone, wait(3000)]); }
    return set({ phase: 'stopped', url: '', error: '' });
  }
  // The editor may still be loading: tried again until its part of the link is there. → { opened }
  async function tell(what) {
    waiting.push(what);
    for (let i = 0; i < 120 && waiting.includes(what); i++) { if (server && front?.send(what)) { waiting = waiting.filter((x) => x !== what); return { opened: true }; } await wait(500); }
    waiting = waiting.filter((x) => x !== what);
    return { opened: false };
  }
  return {
    state: () => ({ ...state }), install, start, stop: stopEditor,
    async cancel() { download?.abort(); return { ...state }; },
    open({ file, line }) { if (!path.isAbsolute(String(file || ''))) throw new Error('No file'); return tell({ file, line: +line || 0 }); },
    command({ id }) { if (!COMMANDS.includes(id)) throw new Error(`Unknown command ${id}`); return tell({ command: id }); },
    // Everything it has: the editor, its plugins and their data
    async remove() { download?.abort(); await stopEditor(); await front?.close(); front = null; await patiently(() => fs.promises.rm(dir, { recursive: true, force: true })); return set({ phase: 'off', installed: '', url: '', folder: '', error: '' }); },
    quit() { download?.abort(); if (proc) killTree(proc, 'SIGTERM'); proc = null; },
    origin: () => front?.url || '',
  };
}

let editor = null;
function register(ipcMain) {
  const { app, net: web, session } = require('electron');
  const { windows, alive } = require('./windows');
  const get = () => (editor ||= createEditor({ dir: path.join(app.getPath('userData'), 'vscode'), env: { ...process.env, API_WORKBENCH_MD_HISTORY: path.join(app.getPath('userData'), 'md-history.jsonl') },
    fetch: (url, opts) => web.fetch(url, opts), // Chromium's: the system's proxy and certificates count
    changed: (state) => alive(windows.main)?.webContents.send('vscode-state', state) }));
  const OPS = {
    state: () => get().state(), install: () => get().install(), cancel: () => get().cancel(), start: (a) => get().start(a), stop: () => get().stop(), open: (a) => get().open(a), command: (a) => get().command(a),
    async remove() { const origin = get().origin(); const state = await get().remove(); if (origin) await session.defaultSession.clearStorageData({ origin }); return state; },
  };
  ipcMain.handle('vscode', async (_e, { op, ...args }) => {
    if (!Object.hasOwn(OPS, op)) return { ok: false, error: `Unknown: ${op}` };
    try { return { ok: true, ...await OPS[op](args) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}
const isEditorUrl = (url) => { const origin = editor?.origin(); return !!origin && String(url || '').startsWith(`${origin}/`); };

module.exports = { VERSION, BUILDS, buildFor, urlOf, DEFAULTS, changePage, changePolicy, createFront, createEditor, isEditorUrl, stopAll: () => editor?.quit(), register };
