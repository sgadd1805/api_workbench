// What runs may reach (main/netguard.js): the addresses, the proxy, the Java add-on and the watch, with real programs on this computer.
// Another computer is stood in for by this one's own network address, which the list treats like any other.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url), win = process.platform === 'win32';
const guard = require('../main/netguard.js'), tasks = require('../main/tasks.js'), logs = require('../main/logs.js');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'net guard-')); // a space, as Windows user folders can have
guard.setBase(path.join(temp, 'base'));
const other = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$|^_?JAVA_(TOOL_)?OPTIONS$/i.test(k)));
const LOCAL = { host: 'local', port: '' };
let server, port, got = [];
before(async () => {
  server = http.createServer((q, r) => { got.push(q.url); q.resume(); q.on('end', () => r.end('real')); });
  await new Promise((r) => { server.listen(0, '0.0.0.0', r); }); port = server.address().port;
});
after(() => { server.close(); server.closeAllConnections(); guard.idle(); fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); });
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const has = (cmd, args = ['--version']) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;

// Runs a task to its end → its last state, with its log
async function run(command, network, more = {}) {
  const id = `t${Math.random().toString(36).slice(2)}`, was = process.env; process.env = { ...clean };
  let r; try { r = await tasks.launch({ id, name: 'Job', command, cwd: temp, env: [], network, ...more }); } finally { process.env = was; }
  if (!r.ok) return r;
  for (let i = 0; i < 600 && ['starting', 'ready', 'stopping'].includes(tasks.stateOf(id).state); i++) await wait(100);
  return { ...tasks.stateOf(id), log: logs.linesSince(id, 0).map((l) => l.text).join('\n') };
}
const node = (code) => { const f = path.join(temp, `s${Math.random().toString(36).slice(2)}.cjs`); fs.writeFileSync(f, code); return `"${process.execPath}" "${f}"`; };

test('an address fits the list by name, by all names below one, by number and by port', () => {
  const allow = guard.rulesOf({ allow: [LOCAL, { host: 'SQS.example.com', port: 443 }, { host: '*.test.example.com', port: '' }, { host: '10.0.0.5', port: '5432' }] });
  for (const [host, ip, p, ok] of [['localhost', '', 80, true], ['x', '127.0.0.1', 1, true], ['', '::1', 1, true], ['', '::ffff:127.0.0.1', 1, true], ['sqs.example.com', '', 443, true], ['sqs.example.com', '', 80, false],
    ['a.b.test.example.com', '', 9, true], ['test.example.com', '', 9, false], ['eviltest.example.com', '', 9, false], ['', '10.0.0.5', 5432, true], ['', '10.0.0.5', 5433, false], ['sqs.example.com.evil.org', '', 443, false]]) assert.equal(guard.permits(allow, host, ip, p), ok, `${host} ${ip} ${p}`);
  assert.throws(() => guard.rulesOf({ allow: [{ host: 'http://x/y', port: '' }] }), /isn't an address/);
  assert.throws(() => guard.rulesOf({ allow: [{ host: 'a*b', port: '' }] }), /isn't an address/);
  assert.throws(() => guard.rulesOf({ allow: [{ host: 'x', port: '99999' }] }), /isn't a port/);
});

test('the tables of Windows, macOS and Linux are read', () => {
  const w = guard.windowsTable('\r\nAktive Verbindungen\r\n\r\n  Proto  Lokale Adresse  Remoteadresse  Status  PID\r\n  TCP    0.0.0.0:8080    0.0.0.0:0    ABHÖREN    12\r\n  TCP    10.0.0.4:50000    203.0.113.7:443    HERGESTELLT    34\r\n  TCP    [fe80::1%4]:50001    [2001:db8::9]:443    HERGESTELLT    35\r\n  UDP    0.0.0.0:53    *:*    36\r\n');
  assert.deepEqual(w, { open: [{ pid: 34, localPort: 50000, ip: '203.0.113.7', port: 443 }, { pid: 35, localPort: 50001, ip: '2001:db8::9', port: 443 }], listening: [{ pid: 12, port: 8080 }] });
  assert.deepEqual(guard.macTable('p12\nf5\nn*:8080\nf6\nn10.0.0.4:50000->203.0.113.7:443\np13\nf7\nn[::1]:5->[2001:db8::9]:443\n'),
    { open: [{ pid: 12, localPort: 50000, ip: '203.0.113.7', port: 443 }, { pid: 13, localPort: 5, ip: '2001:db8::9', port: 443 }], listening: [{ pid: 12, port: 8080 }] });
  assert.deepEqual(guard.linuxAddress('0100007F:1F90'), ['127.0.0.1', 8080]);
  assert.deepEqual(guard.linuxAddress('0000000000000000FFFF00000100007F:0050'), ['127.0.0.1', 80]);
  assert.deepEqual(guard.linuxAddress('00000000000000000000000001000000:0050'), ['::1', 80]);
  assert.deepEqual(guard.linuxAddress('B80D0120000000000000000009000000:01BB'), ['2001:db8::9', 443]);
});

test('the proxy a task already had is used for what is allowed, except where it is told not to', () => {
  const env = { HTTPS_PROXY: 'http://u:p@corp.example.com:3128', no_proxy: '.internal.example.com, 10.0.0.5' };
  assert.equal(guard.upstreamFor(env, true, 'sqs.example.com').hostname, 'corp.example.com');
  for (const h of ['a.internal.example.com', '10.0.0.5', '127.0.0.1', 'localhost']) assert.equal(guard.upstreamFor(env, true, h), null, h);
  assert.equal(guard.upstreamFor(env, false, 'sqs.example.com'), null);
});

test('a program that follows proxy settings is refused what is not listed, and gets what is', { skip: !other }, async () => {
  got = [];
  const code = (host) => node(`const http=require('http');http.get(new URL('http://${host}:${port}/x?y=1'),(r)=>{let t='';r.on('data',(d)=>t+=d).on('end',()=>console.log(r.statusCode,t.trim()));});setTimeout(()=>{},1200)`);
  const no = await run(code(other), { allow: [LOCAL], stop: true });
  assert.match(no.log, new RegExp(`403 Blocked by API Workbench: ${other}:${port}`)); assert.deepEqual(got, []);
  assert.equal(no.state, 'stopped'); assert.equal(no.net.refused.length, 1);
  assert.deepEqual([no.net.refused[0].host, no.net.refused[0].port, no.net.refused[0].tries], [other, port, 1]); assert.match(no.net.refused[0].by, /node/i);
  assert.match(no.log, /⛔ refused/); assert.ok(no.net.programs.some((x) => x.how === 'proxy' && /node/i.test(x.name)));
  const yes = await run(code(other), { allow: [{ host: other, port: String(port) }], stop: true });
  assert.match(yes.log, /200 real/); assert.deepEqual(got, ['/x?y=1']); assert.deepEqual([yes.net.refused, yes.net.passed], [[], []]);
});

test('https goes through the proxy unread, also by way of another proxy', async () => {
  const echo = net.createServer((s) => s.pipe(s)); await new Promise((r) => { echo.listen(0, '127.0.0.1', r); });
  const seen = [], corp = http.createServer(); corp.on('connect', (q, c) => { seen.push([q.url, q.headers['proxy-authorization']]); const s = net.connect(echo.address().port, '127.0.0.1', () => { c.write('HTTP/1.1 200 OK\r\n\r\n'); s.pipe(c); c.pipe(s); }); s.on('error', () => {}); c.on('error', () => {}); });
  await new Promise((r) => { corp.listen(0, '127.0.0.1', r); });
  const g = await guard.begin({ allow: [LOCAL, { host: 'real.example.com', port: '443' }] }, { https_proxy: `http://u:p@127.0.0.1:${corp.address().port}` }, { processes: async () => [] });
  const ask = (to) => new Promise((resolve) => { let t = ''; const s = net.connect(g.port, '127.0.0.1', () => s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`)); s.on('data', (d) => { t += d; if (/200/.test(t) && !/hello/.test(t)) s.write('hello'); if (/hello|403/.test(t)) { s.destroy(); resolve(t); } }); });
  assert.match(await ask(`127.0.0.1:${echo.address().port}`), /200 Connection Established[^]*hello/);
  assert.deepEqual(seen, []);
  assert.match(await ask('real.example.com:443'), /200[^]*hello/);
  assert.deepEqual(seen, [['real.example.com:443', `Basic ${Buffer.from('u:p').toString('base64')}`]]);
  assert.match(await ask('real.example.com:8443'), /403 Blocked/);
  assert.equal(g.found().refused[0].port, 8443);
  assert.ok(!Object.keys(g.env).some((k) => /^no_proxy$/i.test(k)));
  await g.end(); assert.equal(fs.existsSync(g.dir), false); echo.close(); corp.close(); corp.closeAllConnections();
});

const SOCKET = (host, p, ms = 60000) => node(`require('net').connect(${p},'${host}');console.log('connected');setTimeout(()=>process.exit(0),${ms})`);
test('a connection that gets past ends the run, or is only reported', { skip: !other }, async () => {
  const t0 = Date.now(), cut = await run(SOCKET(other, port), { allow: [LOCAL], stop: true });
  assert.equal(cut.state, 'failed'); assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual([cut.net.passed.length, cut.net.passed[0].ip, cut.net.passed[0].port], [1, other, port]); assert.match(cut.net.passed[0].by, /node/i);
  assert.match(cut.problem, /^It connected to .* isn't on the list/); assert.match(cut.log, /couldn't be blocked: the run is stopped/);
  const told = await run(SOCKET(other, port, 9000), { allow: [LOCAL], stop: false });
  assert.deepEqual([told.state, told.net.passed.length], ['stopped', 1]);
});

test('curl is refused, and Windows PowerShell, which ignores the proxy for its own sockets, is caught by the watch', { skip: !other || !has('curl') }, async () => {
  got = []; const c = await run(`curl -s http://${other}:${port}/ http://localhost:${port}/mine`, { allow: [LOCAL], stop: true });
  assert.match(c.log, /Blocked by API Workbench/); assert.match(c.log, /real/); assert.deepEqual(got, ['/mine']);
  if (!win) return;
  const ps = await run(`powershell -NoProfile -Command "$c=New-Object Net.Sockets.TcpClient('${other}',${port}); Start-Sleep 40"`, { allow: [LOCAL], stop: true });
  assert.deepEqual([ps.state, ps.net.passed[0]?.ip, ps.net.passed[0]?.by], ['failed', other, 'powershell.exe']);
});

test('what is allowed, and a caller from elsewhere, are left alone by the watch', { skip: !other }, async () => {
  const listed = await run(SOCKET(other, port, 5000), { allow: [{ host: other, port: '' }], stop: true });
  assert.deepEqual([listed.state, listed.net.passed], ['stopped', []]);
  const p = port + 1 > 65535 ? port - 1 : port + 1;
  const serving = run(node(`require('net').createServer((s)=>s.on('error',()=>{})).listen(${p},'0.0.0.0',()=>console.log('up'));setTimeout(()=>process.exit(0),6000)`), { allow: [{ host: 'x.example.com', port: '1' }], stop: true });
  let s = null; for (let i = 0; i < 20 && !s; i++) { await wait(300); s = await new Promise((r) => { const c = net.connect(p, other, () => r(c)).on('error', () => r(null)); }); }
  assert.ok(s); s.on('error', () => {});
  const r = await serving; s.destroy(); assert.deepEqual([r.state, r.net.passed], ['stopped', []]);
});

// Every JDK that JAVA_HOMES names, or the one on the PATH
const homes = (process.env.JAVA_HOMES || '').split(path.delimiter).filter(Boolean), javas = homes.length ? homes.map((h) => path.join(h, 'bin', win ? 'java.exe' : 'java')) : has('java', ['-version']) ? ['java'] : [];
test('a Java program is refused in every way it can connect', { skip: !other || !javas.length || !has('javac', ['-version']) }, async () => {
  const classes = path.join(temp, 'classes'); fs.mkdirSync(classes);
  execFileSync('javac', ['-nowarn', '-Xlint:-options', '--release', '8', '-d', classes, path.join(import.meta.dirname, 'fixtures', 'netguard', 'Calls.java')], { env: clean, stdio: 'ignore' });
  for (const java of javas) {
    const call = `"${java}" -cp "${classes}" Calls ${other} ${port} --password=hunter2`;
    got = []; const no = await run(call, { allow: [{ host: 'local', port: '1' }], stop: true }), ways = no.log.split('\n').filter((l) => / (reached|refused|failed)/.test(l) && !/⛔/.test(l));
    assert.ok(ways.length >= 5 && ways.every((l) => / refused$/.test(l)), `${java}\n${no.log}`); assert.deepEqual(got, []);
    assert.equal(no.state, 'stopped'); assert.equal(no.net.refused.length, 1); assert.ok(no.net.refused[0].tries >= 5); assert.match(no.net.refused[0].by, /^java \d+, Calls$/);
    assert.ok(no.net.programs.some((x) => x.how === 'java')); assert.ok(!JSON.stringify(no.net).includes('hunter2'));
    const yes = await run(call, { allow: [{ host: other, port: '' }], stop: true });
    assert.ok(yes.log.split('\n').filter((l) => / reached$/.test(l)).length >= 5, yes.log); assert.deepEqual([yes.net.refused, yes.net.passed], [[], []]);
  }
});

test('a limited task never starts without its limits', async () => {
  const bad = await run('echo hi', { allow: [{ host: 'not an address', port: '' }] }); assert.deepEqual([bad.ok, /isn't an address/.test(bad.error)], [false, true]);
  assert.match(tasks.start({ id: 'x', name: 'Job', command: 'echo hi', cwd: temp, env: [], network: { allow: [] } }).error, /can't be limited/);
  const plain = await run('echo hi', null); assert.deepEqual([plain.state, 'net' in plain], ['stopped', false]);
});

test('where an address is set: the setting and its line, never its value', async () => {
  const root = path.join(temp, 'code'), res = path.join(root, 'src', 'main', 'resources'); fs.mkdirSync(res, { recursive: true }); fs.mkdirSync(path.join(root, 'target'));
  fs.writeFileSync(path.join(res, 'application-local.yml'), 'payments:\n  key: abc\n  url: https://u:secret@payments.example.com/api\n# mail.example.com\n');
  fs.writeFileSync(path.join(root, 'target', 'application.yml'), 'payments:\n  url: https://payments.example.com\n');
  fs.writeFileSync(path.join(root, 'export.sh'), '#!/bin/sh\n# curl payments.example.com\ncurl https://mail.example.com/x\ncurl https://notmail.example.com https://mail.example.com.evil.org\n');
  const r = await guard.places({ root, hosts: ['payments.example.com', 'mail.example.com', '10.0.0.5'] });
  assert.deepEqual(r['payments.example.com'].map((x) => [x.file, x.line, x.name]), [['src/main/resources/application-local.yml', 3, 'payments.url']]);
  assert.deepEqual(r['mail.example.com'].map((x) => [x.file, x.line, x.name]), [['export.sh', 3, '']]);
  assert.deepEqual(r['10.0.0.5'], []); assert.ok(!JSON.stringify(r).includes('secret'));
});
