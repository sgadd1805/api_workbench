// Sends the same requests with the Electron app's main/http.js and with the Rust version, to the same local servers, and
// compares what arrived (byte for byte) and what came back. Run from the repository's folder:
//   cargo build --manifest-path rust/Cargo.toml -p workbench-core --example send && node rust/core/tests/parity.mjs
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import net from 'node:net';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..', '..', '..');
const { proxyFetch } = createRequire(import.meta.url)(path.join(root, 'main', 'http.js'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-')), at = (f) => path.join(dir, f);
const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
const listen = (s, host = '127.0.0.1') => new Promise((ok) => { s.listen(0, host, () => ok(s.address().port)); });

// ---- certificates: a CA, a server's and a client's. macOS takes a server's only when it says that it is for servers.
openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Parity CA', '-keyout', 'ca.key', '-out', 'ca.crt', '-addext', 'basicConstraints=critical,CA:TRUE');
for (const [name, ext] of [['server', 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth'], ['client', 'extendedKeyUsage=clientAuth']]) {
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${name}`, '-keyout', `${name}.key`, '-out', `${name}.csr`);
  fs.writeFileSync(at(`${name}.ext`), ext);
  openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', `${name}.ext`, '-out', `${name}.crt`);
}
openssl('pkcs12', '-export', '-inkey', 'client.key', '-in', 'client.crt', '-passout', 'pass:pw', '-out', 'client.pfx');
fs.writeFileSync(at('upload.bin'), Buffer.from([0, 1, 2, 255, 13, 10]));

// ---- servers. The first answers with exactly the bytes a path stands for, and keeps the bytes it was sent.
let arrived = [];
const big = zlib.gzipSync(JSON.stringify({ text: 'ä'.repeat(50000) }));
const head = (status, ...lines) => `HTTP/1.1 ${status}\r\n${lines.map((l) => `${l}\r\n`).join('')}\r\n`;
const withBody = (body, ...lines) => Buffer.concat([Buffer.from(head('200 OK', ...lines, `Content-Length: ${body.length}`), 'latin1'), Buffer.from(body)]);
let other = 0, port = 0;
const ANSWERS = {
  '/plain': () => withBody('{"a":1}', 'Content-Type: application/json', 'X-Dup: a', 'X-Dup: b', 'Set-Cookie: s=1; Path=/', 'Set-Cookie: t=2', 'X-Latin: caf\u00e9'),
  '/gzip': () => withBody(big, 'Content-Type: application/json', 'Content-Encoding: gzip'),
  '/gzip-cut': () => withBody(big.subarray(0, big.length - 6), 'Content-Encoding: gzip'),
  '/deflate': () => withBody(zlib.deflateSync('deflated'), 'Content-Encoding: deflate'),
  '/deflate-raw': () => withBody(zlib.deflateRawSync('deflated raw'), 'Content-Encoding: deflate'),
  '/br': () => withBody(zlib.brotliCompressSync('brotli'), 'Content-Encoding: br'),
  '/chunked': () => Buffer.from(head('200 Fine by me', 'Transfer-Encoding: chunked') + '5;x=1\r\nhello\r\n1\r\n \r\n5\r\nworld\r\n0\r\nTrailer: x\r\n\r\n'),
  '/until-close': (s) => { s.end(Buffer.from(head('200 OK', 'Connection: close') + 'until the end')); },
  '/cut': (s) => { s.end(Buffer.from(head('200 OK', 'Content-Length: 100') + 'short')); },
  '/hang-up': (s) => { s.end(); },
  '/slow': () => null,
  '/early': () => Buffer.concat([Buffer.from(head('103 Early Hints', 'Link: </a.css>')), withBody('after hints')]),
  '/204': () => head('204 No Content'), '/304': () => head('304 Not Modified', 'Content-Length: 5'), '/500': () => head('500 Internal Server Error', 'Content-Length: 0'),
  '/image': () => withBody(Buffer.from([137, 80, 78, 71, 0, 255]), 'Content-Type: image/png'),
  '/svg': () => withBody('<svg/>', 'Content-Type: image/svg+xml'),
  '/invalid-utf8': () => withBody(Buffer.from([65, 255, 66]), 'Content-Type: text/plain'),
  '/head': () => head('200 OK', 'Content-Length: 1234'),
  '/loop': () => head('302 Found', 'Location: /loop', 'Content-Length: 0'),
  ...Object.fromEntries([301, 302, 303, 307, 308].map((n) => [`/r${n}`, () => head(`${n} Moved`, 'Location: /plain?from=redirect', 'Content-Length: 0', 'Set-Cookie: hop=yes; Path=/', 'Set-Cookie: wrong=1; Domain=example.com')])),
  '/away': () => head('302 Found', `Location: http://localhost:${other}/plain`, 'Content-Length: 0'),
  '/nowhere': () => head('302 Found', 'Location: ftp://example.com/x', 'Content-Length: 0'),
};
const raw = net.createServer((s) => {
  let got = Buffer.alloc(0);
  s.on('error', () => {});
  s.on('data', (d) => {
    got = Buffer.concat([got, d]);
    for (;;) {
      const end = got.indexOf('\r\n\r\n'); if (end < 0) return;
      const text = got.subarray(0, end).toString('latin1'), size = Number(/^content-length: *(\d+)/im.exec(text)?.[1] || 0);
      if (got.length < end + 4 + size) return;
      arrived.push(got.subarray(0, end + 4 + size).toString('latin1'));
      got = got.subarray(end + 4 + size);
      const answer = ANSWERS[new URL(text.split(' ')[1], 'http://x').pathname]?.(s);
      if (answer) s.write(answer);
    }
  });
});
port = await listen(raw); other = await listen(net.createServer(raw.listeners("connection")[0]));
const tlsOptions = { key: fs.readFileSync(at('server.key')), cert: fs.readFileSync(at('server.crt')) };
const seen = (req, res) => { arrived.push(`${req.method} ${req.url} ${JSON.stringify(Object.entries(req.headers).filter(([k]) => k !== 'connection').sort())}`); res.end(`${req.httpVersion} ${req.socket.authorized ?? ''}`); };
const secure = await listen(https.createServer(tlsOptions, seen));
const mutual = await listen(https.createServer({ ...tlsOptions, ca: fs.readFileSync(at('ca.crt')), requestCert: true, rejectUnauthorized: true }, seen));
const h2 = await listen(http2.createSecureServer(tlsOptions, seen));
const proxyServer = http.createServer((req, res) => { arrived.push(`proxy ${req.method} ${req.url} ${JSON.stringify(req.rawHeaders)}`); res.end('from the proxy'); });
proxyServer.on('connect', (req, s) => {
  arrived.push(`CONNECT ${req.url} ${JSON.stringify(req.headers)}`);
  if (req.headers['proxy-authorization'] !== `Basic ${Buffer.from('me:p@ss').toString('base64')}`) { s.end('HTTP/1.1 407 No\r\n\r\n'); return; }
  const [host, p] = req.url.split(':'), to = net.connect(p, host, () => { s.write('HTTP/1.1 200 OK\r\n\r\n'); s.pipe(to).pipe(s); });
  to.on('error', () => s.destroy()); s.on('error', () => to.destroy());
});
const proxy = await listen(proxyServer);

// ---- the requests
const u = (p) => `http://127.0.0.1:${port}${p}`, ca = { caFile: at('ca.crt') }, json = { 'Content-Type': 'application/json' };
const jar = [{ id: 'j;127.0.0.1;/', name: 'j', value: '1', domain: '127.0.0.1', hostOnly: true, path: '/', secure: false, expires: null }];
const secrets = { Authorization: 'Bearer x', 'X-My-Token': 't', 'x-key': 'k', 'Idempotency-Key': 'i', 'X-Trace': 'z' };
const CASES = {
  ...Object.fromEntries(Object.keys(ANSWERS).filter((p) => !/slow|head|loop/.test(p)).map((p) => [`GET ${p}`, { url: u(p) }])),
  'spelling and order of headers': { url: u('/plain?q=a b&x=%20+é#frag'), headers: { 'x-LOWER-Upper': '1', Accept: 'text/html', 'user-AGENT': 'mine', 'X-Empty': '', 'X-Latin': 'café' } },
  'own host': { url: u('/plain'), headers: { Host: 'other.example' } },
  'address with a password': { url: `http://me:p%40ss@127.0.0.1:${port}/plain` },
  'POST': { url: u('/plain'), method: 'POST', headers: json, body: '{"ü":1}' },
  'POST without a body': { url: u('/plain'), method: 'POST' }, 'DELETE without a body': { url: u('/plain'), method: 'DELETE' }, 'DELETE with a body': { url: u('/plain'), method: 'DELETE', body: 'x' },
  'GET with a body': { url: u('/plain'), body: 'x' }, 'own method': { url: u('/plain'), method: 'PROPFIND' }, 'HEAD': { url: u('/head'), method: 'HEAD' },
  'multipart': { url: u('/plain'), method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=XX' }, bodyParts: [{ name: 'a"b\n', value: 'text' }, { name: 'f', file: at('upload.bin') }, { name: 'g', file: at('upload.bin'), filename: 'ü.txt', contentType: 'text/plain' }] },
  'multipart, own boundary': { url: u('/plain'), method: 'POST', bodyParts: [{ name: 'n', value: 5 }] },
  'file as the body': { url: u('/plain'), method: 'PUT', bodyFile: at('upload.bin') }, 'missing file': { url: u('/plain'), method: 'PUT', bodyFile: at('none') },
  ...Object.fromEntries([301, 302, 303, 307, 308].map((n) => [`POST through ${n}`, { url: u(`/r${n}`), method: 'POST', headers: { ...json, ...secrets }, body: '{}', cookieJar: jar }])),
  'PUT through 302': { url: u('/r302'), method: 'PUT', body: 'x' }, 'redirects off': { url: u('/r302'), redirect: 'manual' }, 'redirect loop': { url: u('/loop') },
  'to another site': { url: u('/away'), headers: { ...secrets, Cookie: 'c=1' } }, 'to another site with cookies': { url: u('/away'), headers: { Cookie: 'c=1' }, cookieJar: jar },
  'API key to another site': { url: u('/away'), headers: { 'X-Custom': 'k' }, auth: { type: 'apikey', in: 'header', name: 'X-Custom' } },
  'time limit': { url: u('/slow'), timeoutMs: 200 }, 'too large': { url: u('/gzip'), maxBytes: 1024 }, 'too large as received': { url: u('/chunked'), maxBytes: 6 },
  'invalid address': { url: 'nonsense' }, 'other protocol': { url: 'ftp://x/' }, 'refused': { url: 'http://127.0.0.1:1/' }, 'no such host': { url: 'http://nowhere.invalid/' },
  'line break in a header': { url: u('/plain'), headers: { 'X-A': 'a\r\nX-B: b' } }, 'invalid header name': { url: u('/plain'), headers: { 'X A': 'a' } },
  'https, unknown CA': { url: `https://127.0.0.1:${secure}/x` }, 'https with the CA': { url: `https://localhost:${secure}/x`, network: ca }, 'https, checks off': { url: `https://127.0.0.1:${secure}/x`, network: { insecure: true } },
  'client certificate (PFX)': { url: `https://127.0.0.1:${mutual}/x`, network: { ...ca, pfxFile: at('client.pfx'), passphrase: 'pw' } }, 'client certificate (PEM)': { url: `https://127.0.0.1:${mutual}/x`, network: { ...ca, certFile: at('client.crt'), keyFile: at('client.key') } },
  'no client certificate': { url: `https://127.0.0.1:${mutual}/x`, network: ca },
  'HTTP/2': { url: `https://localhost:${h2}/x?y=1`, network: { ...ca, http2: true }, headers: { 'X-Mixed': '1' } }, 'HTTP/2 POST': { url: `https://localhost:${h2}/x`, method: 'POST', body: 'data', network: { ...ca, http2: true } },
  'http through a proxy': { url: u('/plain?a=1'), network: { proxy: `http://me:p%40ss@127.0.0.1:${proxy}` } }, 'https through a proxy': { url: `https://127.0.0.1:${secure}/x`, network: { ...ca, proxy: `http://me:p%40ss@127.0.0.1:${proxy}` } },
  'refused by a proxy': { url: `https://127.0.0.1:${secure}/x`, network: { ...ca, proxy: `http://127.0.0.1:${proxy}` } },
};

// ---- comparing
const exe = path.join(root, 'rust', 'target', 'debug', 'examples', `send${process.platform === 'win32' ? '.exe' : ''}`);
const rust = spawn(exe, { stdio: ['pipe', 'pipe', 'inherit'] }), answers = readline.createInterface({ input: rust.stdout })[Symbol.asyncIterator]();
const inRust = async (opts) => { rust.stdin.write(`${JSON.stringify(opts)}\n`); return JSON.parse((await answers.next()).value); };
const steady = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'date' ? undefined : typeof x === 'string' ? x.replace(/----api-workbench-[0-9a-f]{24}/g, 'BOUNDARY') : x)));
async function outcome(send, opts) {
  arrived = [];
  const { timing, ...res } = await send(structuredClone(opts));
  const wrong = timing && Object.entries(timing).filter(([, v]) => typeof v === 'number' && !(v >= 0 && v < 60000)).map(([k]) => k);
  return steady({ res, arrived, ...(timing && { wrong, version: timing.httpVersion, hops: timing.redirects.map((h) => [h.url, h.status]), remote: timing.remoteAddress }) });
}
let differ = 0, wording = 0;
for (const [name, opts] of Object.entries(CASES)) {
  const a = await outcome(proxyFetch, opts), b = await outcome(inRust, opts);
  // Two things the Electron app reports wrongly: no server address on a connection it kept, and, for a request with a Host
  // header of its own, the usual one as sent too.
  if (a.remote === '') delete a.remote, delete b.remote;
  if (opts.headers?.Host) delete a.res.sentHeaders.host;
  if (isDeepStrictEqual(a, b)) continue;
  // Failures only have to fail for both; how they're worded is listed to be read.
  const failed = a.res.ok === false && b.res.ok === false && a.res.cancelled === b.res.cancelled && isDeepStrictEqual(a.arrived, b.arrived);
  if (failed) { wording++; console.log(`other words: ${name}\n  Electron: ${a.res.error}\n  Rust:     ${b.res.error}`); continue; }
  differ++;
  console.log(`DIFFERENT: ${name}`);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!isDeepStrictEqual(a[k], b[k])) console.log(`  ${k}\n    Electron: ${JSON.stringify(a[k])?.slice(0, 900)}\n    Rust:     ${JSON.stringify(b[k])?.slice(0, 900)}`);
}
rust.kill();
fs.rmSync(dir, { recursive: true });
console.log(`${Object.keys(CASES).length} requests: ${Object.keys(CASES).length - differ - wording} the same, ${wording} fail in both with other words, ${differ} different`);
process.exit(differ ? 1 : 0);
