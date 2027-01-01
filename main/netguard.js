'use strict';
// "What runs may reach": a task or a pipeline step that may connect to the listed addresses only (def.network). Three layers, none of
// which needs administrator rights or a change in the program:
//   1. Java programs get an add-on (netguard/src, in JAVA_TOOL_OPTIONS) that refuses a connection where Java makes it.
//   2. Programs that follow the usual proxy variables (curl, git, the AWS CLI, Python …) are sent to a proxy here, which refuses.
//   3. The connections of everything the run started are looked at once a second. One that is neither allowed nor refused got past the
//      first two: it is reported, and by default ends the run. It can't be undone, and a shorter one can be missed.
//
// def.network: { allow: [{ host, port }], stop: end the run when something gets past }
//   host: a name, *.example.com, an IP address, or 'local' (this computer); port: a number, or '' for any
// What is found, as the page gets it with the task's state (main/tasks.js): { refused: [{ host, port, tries, by }],
//   passed: [{ ip, port, by, at }], programs: [{ name, how: 'java' | 'proxy' | 'watched' }], problem }
//
// Must not require Electron at load time (tests run it in plain Node).
const { execFile } = require('child_process');
const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');

const EVERY = 1000, TREE_EVERY = 3000, NAMES_EVERY = 5000;
const SHELLS = /^(cmd|conhost|powershell|pwsh|bash|sh|zsh|dash|env|sleep|tee|cat|grep|sed|awk|timeout|ps|lsof|netstat|taskkill)(\.exe)?$/i; // not worth a line of their own
let base = null; // where the add-on and each run's lists are, set by register()

// ---- addresses

const bare = (ip) => String(ip || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.)/, '');
const isLocal = (ip) => /^127\.\d+\.\d+\.\d+$/.test(ip) || ['::1', '::', '0.0.0.0', '0:0:0:0:0:0:0:1'].includes(ip);
// As Guard.java decides it
function permits(allow, host, ip, port) {
  const name = bare(host), at = bare(ip);
  return allow.some((a) => (!a.port || +a.port === +port) && (a.host === 'local' ? isLocal(at) || isLocal(name) || name === 'localhost' : a.host.startsWith('*.') ? name.endsWith(a.host.slice(1)) : a.host === name || a.host === at));
}
function rulesOf(network) {
  return (network.allow || []).map(({ host, port }) => {
    const h = bare(String(host || '').trim()), p = String(port || '').trim();
    if (!h || /[\s/,]/.test(h) || (h.includes('*') && !/^\*\.[^*]+$/.test(h))) throw new Error(`"${host}" in the list of what runs may reach isn't an address`);
    if (p && !(/^\d+$/.test(p) && +p > 0 && +p < 65536)) throw new Error(`"${port}" in the list of what runs may reach isn't a port`);
    return { host: h, port: p };
  });
}

// ---- the system's connections: [{ pid, localPort, ip, port }], and the ports each process listens on

const out = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 8000, maxBuffer: 32e6, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } }, (err, text) => resolve(err && !text ? '' : String(text))));
const split = (s) => { const i = s.lastIndexOf(':'); return [bare(s.slice(0, i)), Number(s.slice(i + 1)) || 0]; };

// netstat -ano. The names of the states are in the system's language, so they aren't looked at.
function windowsTable(text) {
  const open = [], listening = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/); if (f[0] !== 'TCP' || f.length < 4) continue;
    const pid = +f.at(-1), [, localPort] = split(f[1]), [ip, port] = split(f[2]);
    if (port) open.push({ pid, localPort, ip, port }); else listening.push({ pid, port: localPort });
  }
  return { open, listening };
}
// lsof -Fpn: a line "p<pid>", then a line "n<local>-><remote>" or "n<local>" for each of its sockets
function macTable(text) {
  const open = [], listening = []; let pid = 0;
  for (const line of text.split('\n')) {
    if (line[0] === 'p') pid = +line.slice(1);
    if (line[0] !== 'n') continue;
    const [from, to] = line.slice(1).split('->'), [, localPort] = split(from);
    if (to) { const [ip, port] = split(to); open.push({ pid, localPort, ip, port }); } else listening.push({ pid, port: localPort });
  }
  return { open, listening };
}
// /proc/net/tcp and tcp6, whose addresses are hex in groups of four bytes, each backwards
function linuxAddress(hex) {
  const [a, p] = hex.split(':'), bytes = a.match(/.{8}/g).flatMap((g) => g.match(/../g).reverse().map((x) => parseInt(x, 16)));
  const port = parseInt(p, 16); if (bytes.length === 4) return [bytes.join('.'), port];
  if (bytes.slice(0, 10).every((b) => !b) && bytes[10] === 255) return [bytes.slice(12).join('.'), port];
  const groups = Array.from({ length: 8 }, (_, i) => ((bytes[2 * i] << 8) | bytes[2 * i + 1]).toString(16));
  return [groups.every((g, i) => g === (i === 7 ? '1' : '0')) ? '::1' : new URL(`http://[${groups.join(':')}]`).hostname.slice(1, -1), port];
}
function linuxTable(text, pidOf) {
  const open = [], listening = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/); if (!/^\d+:$/.test(f[0])) continue;
    const pid = pidOf.get(f[9]); if (!pid) continue;
    const [, localPort] = linuxAddress(f[1]), [ip, port] = linuxAddress(f[2]);
    if (port) open.push({ pid, localPort, ip, port }); else listening.push({ pid, port: localPort });
  }
  return { open, listening };
}
async function connections(pids) {
  if (process.platform === 'win32') return windowsTable(await out('netstat', ['-ano']));
  if (process.platform === 'darwin') return macTable(await out('/usr/sbin/lsof', ['-nP', '-iTCP', '-a', '-p', pids.join(','), '-Fpn']));
  const pidOf = new Map(); // what a program starts can hold the same socket: the one that is first in the tree is named
  for (const [pid, sockets] of (await Promise.all(pids.map(async (pid) => {
    const dir = `/proc/${pid}/fd`, fds = await fs.promises.readdir(dir).catch(() => []);
    return [pid, await Promise.all(fds.map(async (fd) => /^socket:\[(\d+)\]$/.exec(await fs.promises.readlink(`${dir}/${fd}`).catch(() => ''))?.[1]))];
  }))).reverse()) for (const s of sockets) if (s) pidOf.set(s, pid);
  const read = (f) => fs.promises.readFile(f, 'utf8').catch(() => '');
  return linuxTable(`${await read('/proc/net/tcp')}\n${await read('/proc/net/tcp6')}`, pidOf);
}

// ---- the proxy

// Where the task's own proxy settings would have sent a request, or null
function upstreamFor(env, secure, host) {
  const get = (name) => Object.entries(env).find(([k, v]) => k.toLowerCase() === name && v)?.[1] || '';
  const none = get('no_proxy').split(/[\s,]+/).filter(Boolean).map((x) => x.toLowerCase().replace(/:\d+$/, '').replace(/^\*?\./, ''));
  if (isLocal(host) || host === 'localhost' || none.some((x) => x === '*' || host === x || host.endsWith(`.${x}`))) return null;
  const text = (secure ? get('https_proxy') : get('http_proxy')) || get('all_proxy'); if (!text) return null;
  try { const u = new URL(/^[a-z][\w+.-]*:\/\//i.test(text) ? text : `http://${text}`); return /^https?:$/.test(u.protocol) ? u : null; } catch { return null; }
}
const authOf = (u) => (u.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}` } : {});
const proxyPort = (u) => +u.port || (u.protocol === 'https:' ? 443 : 80);

// judge(host, port, client's port) → a promise: may it be reached. → { port, close() }
async function startProxy({ judge, env }) {
  const sockets = new Set(), refusal = (host, port) => `Blocked by API Workbench: ${host}:${port} is not on the list of what this run may reach\n`;
  const server = http.createServer(async (req, res) => {
    let url; try { url = new URL(req.url); } catch { res.writeHead(400); res.end('This is a proxy\n'); return; }
    const host = bare(url.hostname), port = +url.port || 80;
    if (!await judge(host, port, req.socket.remotePort)) { res.writeHead(403, { 'Content-Type': 'text/plain', 'X-Blocked-By': 'API Workbench' }); res.end(refusal(host, port)); return; }
    const { 'proxy-connection': _c, 'proxy-authorization': _a, ...headers } = req.headers, up = upstreamFor(env, false, host);
    const to = up ? { host: bare(up.hostname), port: proxyPort(up), path: req.url, headers: { ...headers, ...authOf(up) } } : { host, port, path: url.pathname + url.search, headers };
    // Not http.request: VS Code replaces that one, and sends it through its own proxy.
    const dial = () => (up?.protocol === 'https:' ? tls.connect({ host: to.host, port: to.port, servername: net.isIP(to.host) ? undefined : to.host }) : net.connect(to.port, to.host));
    const ahead = new http.ClientRequest({ ...to, method: req.method, agent: false, createConnection: dial }, (r) => { res.writeHead(r.statusCode, r.statusMessage, r.rawHeaders); r.pipe(res); r.on('error', () => res.destroy()); });
    ahead.on('error', (err) => { if (res.headersSent) res.destroy(); else { res.writeHead(502); res.end(`${err.message}\n`); } });
    res.on('close', () => ahead.destroy());
    req.pipe(ahead);
  });
  server.on('connect', async (req, client, head) => {
    client.on('error', () => {});
    const [host, port] = split(req.url);
    if (!await judge(host, port, client.remotePort)) { client.end(`HTTP/1.1 403 Blocked\r\nContent-Type: text/plain\r\nX-Blocked-By: API Workbench\r\nConnection: close\r\n\r\n${refusal(host, port)}`); return; }
    const up = upstreamFor(env, true, host), at = up && { host: bare(up.hostname), port: proxyPort(up) };
    const ahead = !up ? net.connect(port, host) : up.protocol === 'https:' ? tls.connect({ ...at, servername: net.isIP(at.host) ? undefined : at.host }) : net.connect(at);
    sockets.add(ahead); ahead.on('close', () => { sockets.delete(ahead); client.destroy(); }); client.on('close', () => ahead.destroy());
    let open = false;
    ahead.on('error', () => { if (!open) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); });
    ahead.on(up?.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
      open = true;
      // The other proxy answers the CONNECT itself.
      ahead.write(up ? `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n${Object.entries(authOf(up)).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n` : '');
      if (!up) client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) ahead.write(head);
      ahead.pipe(client); client.pipe(ahead);
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { port: server.address().port, close() { server.close(); for (const s of sockets) s.destroy(); } };
}

// ---- one run

// The add-on, where a Java program can read it: inside the packed app it can't. Its name has to stay guard.jar (its own manifest).
function addOn() {
  const jar = fs.readFileSync(path.join(__dirname, 'netguard', 'guard.jar')), dir = path.join(base, crypto.createHash('sha256').update(jar).digest('hex').slice(0, 12)), file = path.join(dir, 'guard.jar');
  let there = null; try { there = fs.readFileSync(file); } catch { /* not yet */ }
  if (!there?.equals(jar)) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, jar); }
  return file;
}

// env: the variables the program would get. → a run: { env, watch(pid), end(), found() }
// changed(): something new was found. refusedOne({ host, port, by }), gotPast({ ip, port, by, at }): once for each address.
// processes(): [{ pid, ppid, name, at }] of this computer
async function begin(network, env, { changed = () => {}, refusedOne = () => {}, gotPast = () => {}, processes = listProcesses, every = EVERY } = {}) {
  const allow = rulesOf(network), dir = path.join(base, 'runs', `${process.pid}-${crypto.randomUUID()}`);
  const jar = addOn(), refused = new Map(), passed = new Map(), programs = new Map(), known = new Set(), read = new Map(), naming = new Set();
  let problem = '', root = 0, tree = new Map(), treeAt = 0, timer = null, over = false, ended = null, names = new Map(), namesAt = 0;
  const program = (name, how) => { const key = `${how} ${name}`; if (programs.has(key)) return; programs.set(key, { name, how }); if (how !== 'watched') programs.delete(`watched ${name}`); changed(); };
  const refuse = (key, host, port, by, tries) => {
    const at = `${host}:${port}`, was = refused.get(at) || { host, port, by: '', parts: new Map() };
    was.by ||= by; was.parts.set(key, tries ?? (was.parts.get(key) || 0) + 1);
    if (!refused.has(at)) { refused.set(at, was); if (by || key !== 'proxy') refusedOne({ host, port, by }); }
    changed(); return was;
  };

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const proxy = await startProxy({ env, async judge(host, port, from) {
    if (permits(allow, host, net.isIP(host) ? host : '', port)) return true;
    const first = !refused.has(`${host}:${port}`), what = refuse('proxy', host, port, '');
    if (!first) return false;
    // Whose connection it is can be seen only while it is open, so the program waits a moment for its first refusal.
    const named = (async () => {
      const by = await whoHas(from).catch(() => '');
      if (by && !/^java/i.test(by)) program(by, 'proxy');
      what.by ||= by; changed(); refusedOne({ host, port, by: what.by });
    })();
    naming.add(named); named.finally(() => naming.delete(named));
    await Promise.race([named, new Promise((r) => { setTimeout(r, 1500); })]); return false;
  } });
  fs.writeFileSync(path.join(dir, 'allow.txt'), [...allow, { host: '127.0.0.1', port: proxy.port }].map((a) => `${a.host}:${a.port || '*'}\n`).join(''), { mode: 0o600 });

  const own = {};
  for (const [k, v] of Object.entries(env)) if (!/^((https?|all|no)_proxy|node_use_env_proxy)$/i.test(k)) own[k] = v;
  const url = `http://127.0.0.1:${proxy.port}`;
  // NO_PROXY is left out: this proxy also decides about this computer's own ports.
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) { own[k] = url; if (process.platform !== 'win32') own[k.toLowerCase()] = url; }
  own.NODE_USE_ENV_PROXY = '1';
  own.JAVA_TOOL_OPTIONS = [env.JAVA_TOOL_OPTIONS, `"-javaagent:${jar}=${dir}"`].filter(Boolean).join(' ');
  // A Gradle daemon that is already there wouldn't have the add-on, and a new one would keep it for later builds.
  own.GRADLE_OPTS = [env.GRADLE_OPTS, '-Dorg.gradle.daemon=false'].filter(Boolean).join(' ');

  async function readTree() {
    treeAt = Date.now();
    const all = await processes(); if (!all?.length || over) return;
    // What once belonged to the run still does when the process that started it is gone.
    const inside = new Map([...tree].filter(([pid, p]) => all.some((x) => x.pid === pid && Math.abs((x.at || 0) - (p.at || 0)) < 3000)));
    for (const x of all) if (x.pid === root) inside.set(root, x);
    for (let more = true; more;) { more = false; for (const x of all) if (!inside.has(x.pid) && (inside.has(x.ppid) || (process.platform !== 'win32' && x.group === root))) { inside.set(x.pid, x); more = true; } }
    tree = inside;
    for (const x of tree.values()) if (x.name && !SHELLS.test(x.name) && !/^javaw?(\.exe)?$/i.test(x.name) && ![...programs.values()].some((p) => p.name === x.name)) program(x.name, 'watched');
  }
  const nameOf = (pid) => tree.get(pid)?.name || '';
  // Both are read anew: a shell may have become the program it started, under the same number. On Windows that list is slow to come, so one it doesn't have yet is asked for by itself.
  async function whoHas(port) {
    const find = async () => (await connections([...tree.keys()])).open.find((c) => c.localPort === port && c.port === proxy.port && c.pid !== process.pid)?.pid;
    if (process.platform !== 'win32') { await readTree(); return nameOf(await find()); }
    const pid = await find(); if (!pid) return '';
    return nameOf(pid) || /^"([^"]+)"/.exec((await out('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'])).trim())?.[1] || '';
  }

  // What the Java programs wrote since the last look
  function readReports() {
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.startsWith('java-')); } catch { return; }
    for (const f of files) {
      let text; try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      const from = read.get(f)?.at || 0, to = text.lastIndexOf('\n') + 1, me = read.get(f) || { at: 0, name: 'java' }; if (to <= from) continue;
      me.at = to; read.set(f, me);
      for (const line of text.slice(from, to).split('\n')) {
        const [what, a, b, c] = line.split('\t');
        if (what === 'guarded') { me.name = `java ${b.split('.')[0] === '1' ? b.split('.')[1] : b.split('.')[0]}${a ? `, ${a}` : ''}`; program(me.name, 'java'); }
        else if (what === 'refused') refuse(f, bare(a), +b, me.name, +c);
        else if (what === 'allowed') known.add(`${bare(a)}:${b}`);
        else if (what === 'problem') { problem = `A Java program couldn't be limited: ${a}`; changed(); }
      }
    }
  }

  // The addresses that the names on the list stand for now. Asked only when a connection to an unknown one is seen.
  async function isNamed(ip, port) {
    const has = () => allow.some((a) => (!a.port || +a.port === port) && names.get(a.host)?.has(ip));
    if (has() || Date.now() - namesAt < NAMES_EVERY) return has();
    namesAt = Date.now();
    await Promise.all(allow.filter((a) => a.host !== 'local' && a.host[0] !== '*' && !net.isIP(a.host)).map(async ({ host }) => {
      const found = await dns.promises.lookup(host, { all: true }).catch(() => []), set = names.get(host) || new Set();
      for (const x of found) set.add(bare(x.address)); names.set(host, set);
    }));
    return has();
  }

  async function look() {
    if (Date.now() - treeAt > (process.platform === 'win32' ? TREE_EVERY : 0)) await readTree();
    let table = await connections([...tree.keys()]);
    const odd = (c) => c.port !== proxy.port && !passed.has(`${c.ip}:${c.port}`) && !permits(allow, '', c.ip, c.port);
    if (process.platform === 'win32' && table.open.some((c) => c.pid && odd(c) && !tree.has(c.pid) && !strangers.has(c.pid))) {
      await readTree(); for (const c of table.open) if (!tree.has(c.pid)) strangers.add(c.pid);
    }
    readReports(); // after the connections: a Java program writes one down before it makes it
    const serves = new Set(table.listening.filter((l) => tree.has(l.pid)).map((l) => l.port));
    // Java connects to itself on Windows, and has closed the port it listened on by then
    const within = new Set(table.open.filter((c) => isLocal(c.ip) && tree.has(c.pid)).map((c) => `${c.localPort}>${c.port}`));
    for (const c of table.open) {
      if (!tree.has(c.pid) || !odd(c) || known.has(`${c.ip}:${c.port}`) || serves.has(c.localPort) || (isLocal(c.ip) && (serves.has(c.port) || within.has(`${c.port}>${c.localPort}`))) || await isNamed(c.ip, c.port) || over) continue;
      const what = { ip: c.ip, port: c.port, by: nameOf(c.pid), at: Date.now() };
      passed.set(`${c.ip}:${c.port}`, what); changed(); gotPast(what);
    }
  }
  const strangers = new Set(); // processes that aren't the run's
  async function turn() { try { await look(); } catch { /* the next look may do */ } if (!ended) timer = setTimeout(turn, every); }


  return {
    env: own, port: proxy.port, dir,
    watch(pid) { root = pid; tree.set(pid, { pid, name: '' }); turn(); },
    found: () => ({ refused: [...refused.values()].map(({ parts, ...r }) => ({ ...r, tries: [...parts.values()].reduce((a, b) => a + b, 0) })), passed: [...passed.values()], programs: [...programs.values()], problem }),
    end: () => (ended ||= (async () => {
      clearTimeout(timer); readReports(); proxy.close();
      await Promise.race([Promise.all(naming), new Promise((r) => { setTimeout(r, 5000); })]); over = true;
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    })()),
  };
}

// ---- processes

let source = null, asking = Promise.resolve();
// One question at a time: on Windows they go to one PowerShell, which stays open while runs are watched.
const listProcesses = () => (asking = asking.then(async () => { source ||= require('./perf').processSource(); return source.list(); }).catch(() => null));
function idle() { source?.stop(); source = null; }

// ---- where an address is set

const SKIP = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'bin', 'venv', '__pycache__', 'coverage', 'vendor']);
const SETTINGS = /\.(ya?ml|properties|conf|cfg|ini|toml|json|xml|sh|bat|cmd|ps1)$|(^|[\\/])\.env(\.[\w-]+)?$/i, MAX = { files: 20000, bytes: 1024 * 1024, each: 5 };

// hosts → { host: [{ path, file, line, name }] }: the lines of the settings files and scripts that name it. Only the setting's name is given.
async function places({ root, hosts }) {
  const found = Object.fromEntries(hosts.map((h) => [h, []])); let dirs = root ? [root] : [], count = 0;
  const { parseSettings } = require('./settingsfiles');
  const re = new Map(hosts.map((h) => [h, new RegExp(`(?<![\\w.-])${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-]|\\.\\w)`, 'i')]));
  while (dirs.length) {
    const next = [];
    for (const dir of dirs) for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const at = path.join(dir, d.name);
      if (d.isDirectory()) { if (d.name[0] !== '.' && !SKIP.has(d.name) && !/[\\/]src[\\/]test$/.test(at)) next.push(at); continue; }
      if (!d.isFile() || !SETTINGS.test(d.name) || /^package(-lock)?\.json$/.test(d.name) || ++count > MAX.files) continue;
      if ((await fs.promises.stat(at).catch(() => null))?.size > MAX.bytes) continue;
      const text = await fs.promises.readFile(at, 'utf8').catch(() => ''); let settings = null;
      for (const host of hosts) {
        if (found[host].length >= MAX.each || !re.get(host).test(text)) continue;
        if (!settings) { settings = []; if (/\.(ya?ml|properties)$|\.env/i.test(d.name)) try { settings = parseSettings(text, d.name).flatMap((doc) => [...doc].map(([name, x]) => ({ name, ...x }))); } catch { /* as plain text */ } }
        const named = settings.filter((x) => x.line && re.get(host).test(x.value)).map((x) => ({ line: x.line, name: x.name }));
        const lines = named.length ? named : text.split(/\r?\n/).flatMap((l, i) => (!/^\s*(#|\/\/|;)/.test(l) && re.get(host).test(l) ? [{ line: i + 1, name: '' }] : []));
        for (const x of lines.slice(0, MAX.each - found[host].length)) found[host].push({ path: at, file: path.relative(root, at).split(path.sep).join('/'), ...x });
      }
    }
    dirs = next;
  }
  for (const list of Object.values(found)) list.sort((a, b) => !a.name - !b.name); // settings before scripts
  return found;
}

const setBase = (dir) => { base = dir; };
function register(ipcMain) {
  const { app } = require('electron');
  setBase(path.join(app.getPath('userData'), 'net-guard'));
  // Left by a run that the app's end cut short. Another window's are still in use.
  let left = []; try { left = fs.readdirSync(path.join(base, 'runs')); } catch { /* none yet */ }
  for (const name of left) { try { process.kill(parseInt(name, 10), 0); } catch (err) { if (err.code === 'ESRCH') fs.rmSync(path.join(base, 'runs', name), { recursive: true, force: true }); } }
  ipcMain.handle('net-places', async (_e, { root, hosts } = {}) => {
    try { return { ok: true, places: await places({ root: String(root || '').replace(/^~(?=$|[\\/])/, () => os.homedir()), hosts: (hosts || []).map(String).slice(0, 50) }) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { begin, idle, permits, rulesOf, upstreamFor, windowsTable, macTable, linuxTable, linuxAddress, places, setBase, register };
