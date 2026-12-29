// The VS Code page's main side (main/vscode.js): its download, who can reach the editor, and what is changed on its page; and the page's own texts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { createFront, createEditor, changePage, changePolicy, buildFor, BUILDS, VERSION } = createRequire(import.meta.url)('../main/vscode.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-vscode-')); after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const NAME = 'a'.repeat(32), VIEW = 'b'.repeat(52);
const PAGE = '<meta id="vscode-workbench-web-configuration" data-settings="{&quot;remoteAuthority&quot;:&quot;x&quot;,&quot;productConfiguration&quot;:{&quot;extensionsGallery&quot;:{&quot;serviceUrl&quot;:&quot;https://elsewhere.example&quot;}}}"><script src="/stable-abc/static/out/main.js"></script>';
const settingsOf = (html) => JSON.parse(/data-settings="([^"]*)"/.exec(html)[1].replaceAll('&quot;', '"'));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
// fetch doesn't let the Host header be set
const get = (port, headers, url = '/', method = 'GET') => new Promise((resolve, reject) => http.request({ host: '127.0.0.1', port, path: url, method, headers }, (res) => { let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body })); }).on('error', reject).end());

test('each system has a download, with its size and checksum', () => {
  for (const [p, a] of [['win32', 'x64'], ['win32', 'arm64'], ['darwin', 'x64'], ['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) assert.ok(buildFor(p, a), `${p} ${a}`);
  assert.ok(!buildFor('freebsd', 'x64'));
  for (const b of Object.values(BUILDS)) { assert.match(b.sha256, /^[0-9a-f]{64}$/); assert.ok(b.bytes > 5e7); }
});

test('the editor\'s page gets the Open VSX store, no telemetry and no updates, and the app\'s theme', () => {
  const cfg = settingsOf(changePage(PAGE, { origin: `http://${NAME}.localhost:21000`, theme: 'light', token: 't' }));
  assert.match(cfg.productConfiguration.extensionsGallery.serviceUrl, /^https:\/\/open-vsx\.org\//);
  assert.equal(cfg.productConfiguration.webviewContentExternalBaseUrlTemplate, 'http://{{uuid}}.localhost:21000/stable-abc/static/out/vs/workbench/contrib/webview/browser/pre/');
  assert.equal(cfg.configurationDefaults['telemetry.telemetryLevel'], 'off'); assert.equal(cfg.configurationDefaults['extensions.autoUpdate'], false); assert.equal(cfg.configurationDefaults['extensions.autoCheckUpdates'], false);
  assert.equal(cfg.configurationDefaults['workbench.colorTheme'], 'Light Modern'); assert.equal(cfg.remoteAuthority, 'x');
  assert.throws(() => changePage('<html></html>', { origin: 'http://x.localhost:1' }), /isn't one the app can show/);
});

test('the page may contact only itself and the store', () => {
  const p = changePolicy("default-src 'self'; connect-src 'self' ws: wss: https:; img-src https: data:; frame-src 'self' https://*.vscode-cdn.net", { origin: `http://${NAME}.localhost:21000`, port: 21000 });
  const of = (k) => p.split('; ').find((x) => x.startsWith(`${k} `));
  assert.equal(of('connect-src'), `connect-src 'self' ws://${NAME}.localhost:21000 https://open-vsx.org https://openvsx.eclipsecontent.org`);
  assert.doesNotMatch(p, /vscode-cdn|https:[ ;]|wss:/); assert.equal(of('default-src'), "default-src 'self'");
});

test('only the app\'s own page reaches the editor', async (t) => {
  const seen = [];
  const inner = http.createServer((req, res) => { seen.push(req); res.setHeader('Set-Cookie', 'vscode-tkn=secret'); res.end(req.url === '/' ? PAGE : 'file'); });
  inner.on('upgrade', (req, socket) => { seen.push(req); socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); });
  await new Promise((r) => inner.listen(0, '127.0.0.1', r));
  const port = await freePort(), host = `${NAME}.localhost:${port}`, front = await createFront({ address: { name: NAME, port }, server: () => ({ port: inner.address().port, token: 'secret' }) });
  t.after(async () => { await front.close(); inner.closeAllConnections(); inner.close(); });
  const page = await get(port, { host });
  assert.equal(page.status, 200); assert.equal(page.headers['set-cookie'], undefined); assert.equal(seen.at(-1).headers.cookie, 'vscode-tkn=secret'); assert.match(page.headers['content-security-policy'], /open-vsx/);
  const n = seen.length;
  for (const h of [{ host: `localhost:${port}` }, { host: `127.0.0.1:${port}` }, { host: `${'c'.repeat(32)}.localhost:${port}` }, { host, origin: 'http://evil.example' }, { host, origin: 'null' }, { host, origin: `http://${VIEW}.localhost:${port}` }]) assert.equal((await get(port, h)).status, 403, JSON.stringify(h));
  // a plugin's page: its frame's files, nothing else
  const files = '/stable-abc/static/out/vs/workbench/contrib/webview/browser/pre/', view = { host: `${VIEW}.localhost:${port}` };
  assert.equal((await get(port, view)).status, 403); assert.equal((await get(port, view, `${files}../x`)).status, 403); assert.equal((await get(port, view, `${files}index.html`, 'POST')).status, 403);
  assert.equal(seen.length, n); assert.equal((await get(port, view, `${files}index.html?id=1`)).status, 200);
  // sockets need the page's origin
  const upgrade = (headers) => new Promise((r) => { const q = http.request({ host: '127.0.0.1', port, headers: { host, connection: 'Upgrade', upgrade: 'websocket', ...headers } }); q.on('upgrade', (res, s) => { s.destroy(); r(res.statusCode); }); q.on('response', (res) => { res.resume(); r(res.statusCode); }); q.on('error', () => r(0)); q.end(); });
  assert.equal(await upgrade({}), 403); assert.equal(await upgrade({ origin: 'http://evil.example' }), 403); assert.equal(await upgrade({ origin: `http://${host}` }), 101);
  // the plugin that opens files
  assert.equal(front.send({ file: '/x' }), false);
  const line = await new Promise((resolve) => { http.get({ host: '127.0.0.1', port, path: '/api-workbench/link', headers: { host } }, (res) => { res.once('data', (d) => { res.destroy(); resolve(String(d)); }); front.send({ file: '/x', line: 3 }); }); });
  assert.deepEqual(JSON.parse(line), { file: '/x', line: 3 });
});

// A stand-in for the editor's download. Git's tar on Windows takes C: for a computer, so no whole paths.
const pack = (name) => execFileSync('tar', ['-czf', name, '-C', 'made', '.'], { cwd: tmp });
const made = path.join(tmp, 'made'); fs.mkdirSync(path.join(made, 'out'), { recursive: true }); fs.mkdirSync(path.join(made, 'extensions')); fs.writeFileSync(path.join(made, 'out', 'server-main.js'),
  'const h=require("http").createServer((q,r)=>r.end("x"));h.listen(0,"127.0.0.1",()=>console.log("Extension host agent listening on "+h.address().port))');
pack('e.tgz');
const bytes = fs.readFileSync(path.join(tmp, 'e.tgz')), good = { name: 'x', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
let n = 0;
const editorWith = (more = {}) => { const dir = path.join(tmp, `d${n++}`), phases = []; return { dir, phases, editor: createEditor({ dir, build: good, fetch: async () => new Response(bytes), changed: (s) => { if (phases.at(-1) !== s.phase) phases.push(s.phase); }, ...more }) }; };

test('a download that isn\'t the expected file is deleted, and nothing of it is run', async () => {
  for (const [build, says] of [[{ ...good, sha256: '0'.repeat(64) }, /isn't the file that was expected/], [{ ...good, bytes: 10 }, /larger than it should be/]]) {
    const { editor, dir } = editorWith({ build, run: () => assert.fail('started') }), s = await editor.install();
    assert.equal(s.phase, 'off'); assert.match(s.error, says); assert.deepEqual(fs.readdirSync(dir), []);
  }
  const s = await editorWith({ fetch: async () => new Response('no', { status: 404 }) }).editor.install(); assert.equal(s.phase, 'off'); assert.match(s.error, /404/);
});

test('cancelling a download leaves nothing behind', async () => {
  const { editor, dir } = editorWith({ fetch: async (_u, { signal }) => new Response(new ReadableStream({ start(c) { c.enqueue(bytes.subarray(0, 5)); signal.addEventListener('abort', () => c.error(new Error('aborted'))); } })) });
  const going = editor.install(); await new Promise((r) => setTimeout(r, 50)); await editor.cancel(); const s = await going;
  assert.equal(s.phase, 'off'); assert.equal(s.error, ''); assert.deepEqual(fs.readdirSync(dir), []);
});

test('turned on, started, stopped and removed; its name and port stay the same', { skip: process.platform === 'win32' && 'the stand-in starts with a shell script' }, async () => {
  fs.writeFileSync(path.join(made, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$1"\n`, { mode: 0o755 }); pack('f.tgz');
  const all = fs.readFileSync(path.join(tmp, 'f.tgz')), build = { ...good, bytes: all.length, sha256: createHash('sha256').update(all).digest('hex') };
  const { editor, dir, phases } = editorWith({ build, fetch: async () => new Response(all) });
  assert.equal(editor.state().phase, 'off'); assert.equal((await editor.install()).installed, VERSION);
  const first = await editor.start({ theme: 'dark' }); assert.equal(first.phase, 'running', first.error); assert.match(first.url, /^http:\/\/[0-9a-f]{32}\.localhost:\d+$/);
  assert.equal((await editor.stop()).phase, 'stopped'); assert.equal((await editor.start()).url, first.url);
  assert.deepEqual(phases, ['downloading', 'unpacking', 'stopped', 'starting', 'running', 'stopped', 'starting', 'running']);
  assert.throws(() => editor.open({ file: 'relative.txt' }), /No file/); assert.throws(() => editor.command({ id: 'workbench.action.terminal.new' }), /Unknown command/);
  assert.equal(createEditor({ dir, build }).state().phase, 'stopped'); // found again after the app was closed
  const gone = await editor.remove(); assert.equal(gone.phase, 'off'); assert.equal(fs.existsSync(dir), false);
});

test('the page says what turning it on does, and escapes what it shows', async () => {
  globalThis.window = { electronAPI: {} };
  const { V, vscodePageHtml, vscodeSettingsHtml, sameFolder } = await import('../renderer/app/views/vscode.js');
  const s = { supported: true, bytes: 102751725, installed: '', newer: false, phase: 'off', got: 0, error: '', url: '', folder: '' };
  V.state = null; assert.equal(vscodePageHtml(), ''); assert.equal(vscodeSettingsHtml(), '');
  V.state = s; for (const text of ['103 MB', 'Open VSX', 'runs as you', 'vscode-install']) assert.ok(vscodePageHtml().includes(text), text);
  V.state = { ...s, supported: false }; assert.ok(!vscodePageHtml().includes('vscode-install'));
  V.state = { ...s, installed: '1.0.0', phase: 'running', folder: '/x/<b>' }; assert.ok(vscodePageHtml().includes('&lt;b&gt;')); assert.ok(!vscodePageHtml().includes('<b>'));
  V.state = { ...s, installed: '1.0.0', phase: 'stopped', error: '<i>' }; assert.ok(vscodePageHtml().includes('&lt;i&gt;'));
  assert.ok(sameFolder('C:\\Code\\shop', 'c:/Code/shop/')); assert.ok(!sameFolder('/a', '/b'));
});
