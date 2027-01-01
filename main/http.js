'use strict';
// Sends the renderer's requests from the main process with Node's http/https modules. Unlike a
// browser (or even Node's fetch, which adds sec-fetch-mode / accept-language / a text/plain
// Content-Type), only the headers the request specifies go out, plus Host, Content-Length,
// Connection and defaults for Accept / Accept-Encoding / User-Agent when it doesn't set them.
// Every send is timed per phase (DNS, TCP, TLS, request, waiting for the first byte, download).
// Requests can be cancelled by id and time out after timeoutMs (0 = never). Per-environment TLS,
// client-certificate, proxy and HTTP/2 settings come in as `network` (see main/network.js).
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { agentFor, httpProxyTarget, h2Session } = require('./network');
const { signedExchange } = require('./signin');
const { SENSITIVE_HEADERS, isSecretName } = require('./secrets');

const MAX_REDIRECTS = 20;
const MAX_BODY_BYTES = 200 * 1024 * 1024; // of a response, as received and unpacked: a small compressed one can hold gigabytes
const DEFAULT_HEADERS = { accept: '*/*', 'accept-encoding': 'gzip, deflate, br', 'user-agent': 'api-workbench/1.0' };
const inflight = new Map(); // id → AbortController

const round = (ms) => Math.round(ms * 10) / 10;

function withDefaults(headers) {
  const out = { ...headers };
  const has = (k) => Object.keys(out).some((x) => x.toLowerCase() === k);
  for (const [k, v] of Object.entries(DEFAULT_HEADERS)) if (!has(k)) out[k] = v;
  return out;
}

const TEXTUAL = /^(text\/|application\/([\w.+-]*\+)?(json|xml|javascript|x-www-form-urlencoded|graphql|yaml|x-yaml|problem\+json)\b)|^image\/svg\+xml/i;
const isBinary = (type) => !!type && /^(image|audio|video|font)\/|^application\/(pdf|octet-stream|zip|gzip|x-tar|vnd\.|msword|x-protobuf|protobuf|grpc)/i.test(type) && !TEXTUAL.test(type);

const tooLarge = (max, how = '') => Object.assign(new Error(`The response is larger than ${Math.round(max / 1024 / 1024)} MB${how}, so it was not read`), { tooLarge: true });

function decode(buffer, encoding, max = MAX_BODY_BYTES) {
  const limit = { maxOutputLength: max };
  try {
    switch ((encoding || '').trim().toLowerCase()) {
      case 'gzip': case 'x-gzip': return zlib.gunzipSync(buffer, { ...limit, finishFlush: zlib.constants.Z_SYNC_FLUSH });
      case 'deflate': try { return zlib.inflateSync(buffer, limit); } catch (err) { if (err.code === 'ERR_BUFFER_TOO_LARGE') throw err; return zlib.inflateRawSync(buffer, limit); }
      case 'br': return zlib.brotliDecompressSync(buffer, limit);
      default: return buffer;
    }
  } catch (err) { throw err.code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge(max, ' once unpacked') : err; }
}

// Keeps a response's chunks up to the limit; past it, stop(error) is called once. → () => the whole body
function collect(stream, max, stop) {
  const chunks = []; let size = 0;
  stream.on('data', (c) => { if (size > max) return; size += c.length; if (size > max) { chunks.length = 0; stop(tooLarge(max)); } else chunks.push(c); });
  return () => Buffer.concat(chunks);
}

// Headers that identify the sender: they don't follow a redirect to another site. A header someone typed can have any name,
// so names that look like a credential count too (Idempotency-Key only names the request).
const isCredentialHeader = (name) => SENSITIVE_HEADERS.has(name.toLowerCase()) || isSecretName(name) || (/[-_]key$/i.test(name) && !/^(x-)?idempotency-key$/i.test(name));

// One HTTP exchange (no redirect following). → { res, body: Buffer, timing, sentHeaders, certificate?: the server's, DER }
// opts.agent: a connection pool of its own (NTLM); otherwise the shared one for these network settings.
// timing (ms from the start of this hop): { dns, tcp, tls, request, wait, download, total, reused, remoteAddress }
function exchange(url, opts) {
  if (opts.network?.http2 && url.protocol === 'https:') return exchangeH2(url, opts);
  const { method, headers, body, signal, network, agent, maxBytes = MAX_BODY_BYTES } = opts;
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const marks = {};
    const mark = (k) => { if (marks[k] === undefined) marks[k] = performance.now() - t0; };
    const mod = url.protocol === 'https:' ? https : http;
    const payload = body ? Buffer.from(body) : null;
    const sentHeaders = { host: url.host, ...headers, ...(payload && { 'content-length': String(payload.length) }) };
    let req;
    try {
      const viaProxy = httpProxyTarget(url, network);
      req = viaProxy
        ? http.request({ host: viaProxy.host, port: viaProxy.port, path: viaProxy.path, method, signal, ...(agent && { agent }), headers: { ...sentHeaders, ...viaProxy.extraHeaders } })
        : mod.request(url, { method, signal, agent: agent || agentFor(url.protocol, network), headers: sentHeaders });
    } catch (err) { return reject(err); }
    let reused = false, remoteAddress = '';
    req.on('socket', (socket) => {
      mark('socket');
      reused = !socket.connecting;
      if (reused) { mark('lookup'); m.connect = m.secure = m.lookup; return; } // one moment, so that none of them takes time
      socket.once('lookup', () => mark('lookup'));
      socket.once('connect', () => { mark('lookup'); mark('connect'); remoteAddress = socket.remoteAddress || ''; if (url.protocol !== 'https:') mark('secure'); });
      socket.once('secureConnect', () => mark('secure'));
    });
    req.on('finish', () => mark('sent'));
    req.on('error', reject);
    req.on('response', (res) => {
      mark('firstByte');
      const certificate = agent && res.socket?.getPeerCertificate?.()?.raw;
      const whole = collect(res, maxBytes, (err) => { reject(err); req.destroy(); });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('Response aborted')));
      res.on('end', () => {
        mark('end');
        remoteAddress ||= res.socket?.remoteAddress || '';
        const m = { lookup: 0, connect: 0, secure: 0, sent: 0, ...marks };
        m.connect = Math.max(m.connect, m.lookup); m.secure = Math.max(m.secure, m.connect); m.sent = Math.max(m.sent, m.secure);
        const timing = {
          dns: round(reused ? 0 : m.lookup - (m.socket || 0)),
          tcp: round(m.connect - m.lookup),
          tls: round(url.protocol === 'https:' ? m.secure - m.connect : 0),
          request: round(m.sent - m.secure),
          wait: round(m.firstByte - m.sent),
          download: round(m.end - m.firstByte),
          total: round(m.end),
          reused, remoteAddress,
        };
        resolve({ res, body: whole(), timing, sentHeaders, certificate });
      });
    });
    req.end(payload || undefined);
  });
}

// HTTP/2 (https only). Same result shape as exchange(); connection phases are measured when a new
// session is opened, and are zero when an existing session is reused.
function exchangeH2(url, { method, headers, body, signal, network, maxBytes = MAX_BODY_BYTES }) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const marks = {};
    const mark = (k) => { if (marks[k] === undefined) marks[k] = performance.now() - t0; };
    let session, reused;
    try { ({ session, reused } = h2Session(url, network)); } catch (err) { return reject(err); }
    const payload = body ? Buffer.from(body) : null;
    // HTTP/2 forbids connection-specific headers; Host becomes :authority.
    const banned = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection']);
    const h2headers = { ':method': method, ':path': url.pathname + url.search, ':authority': url.host, ':scheme': 'https' };
    for (const [k, v] of Object.entries(headers)) if (!banned.has(k.toLowerCase())) h2headers[k.toLowerCase()] = v;
    if (payload) h2headers['content-length'] = String(payload.length);
    const start = () => {
      mark('secure'); mark('connect'); mark('lookup');
      const stream = session.request(h2headers, { signal });
      let resHeaders = {};
      stream.on('response', (h) => { mark('firstByte'); resHeaders = h; });
      const whole = collect(stream, maxBytes, (err) => { reject(err); stream.close(); });
      stream.on('error', reject);
      stream.on('end', () => {
        mark('end'); mark('sent');
        const { ':status': status, ...rest } = resHeaders;
        const res = { statusCode: status, statusMessage: '', headers: rest, httpVersion: '2.0', socket: session.socket };
        const m = { lookup: 0, connect: 0, secure: 0, ...marks };
        resolve({
          res, body: whole(), sentHeaders: h2headers,
          timing: { dns: 0, tcp: reused ? 0 : round(m.connect), tls: reused ? 0 : round(m.secure - m.connect), request: 0, wait: round(m.firstByte - m.secure), download: round(m.end - m.firstByte), total: round(m.end), reused, remoteAddress: session.socket?.remoteAddress || '' },
        });
      });
      stream.end(payload || undefined);
    };
    if (reused || session.connected) start(); else { session.once('connect', start); session.once('error', reject); }
  });
}

// ---- File bodies: multipart/form-data with file parts, or one file as the whole body.
const MAX_FILE_BYTES = 200 * 1024 * 1024;

async function readBodyFile(file, what) {
  if (!file) throw new Error(`${what}: no file chosen`);
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile()) throw new Error('not a file');
    if (st.size > MAX_FILE_BYTES) throw new Error('larger than 200 MB');
    return await fs.promises.readFile(file);
  } catch (err) { throw new Error(`${what}: can't read ${file} (${err.code || err.message})`); }
}

// Header-safe name / filename in Content-Disposition (as browsers do: quotes and line breaks percent-encoded).
const dispositionValue = (s) => String(s).replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

// parts: [{ name, value } | { name, file, filename?, contentType? }]. → Buffer
function multipartBody(parts, files, boundary) {
  const chunks = [];
  parts.forEach((part, i) => {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${dispositionValue(part.name)}"`;
    if (part.file) head += `; filename="${dispositionValue(part.filename || path.basename(part.file))}"\r\nContent-Type: ${part.contentType || 'application/octet-stream'}`;
    chunks.push(Buffer.from(head + '\r\n\r\n'), part.file ? files[i] : Buffer.from(String(part.value ?? '')), Buffer.from('\r\n'));
  });
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

// → { payload: Buffer | string | undefined, headers } with the multipart boundary added to Content-Type.
async function buildPayload({ body, bodyParts, bodyFile, headers }) {
  if (bodyFile) return { payload: await readBodyFile(bodyFile, 'Body file'), headers };
  if (!bodyParts?.length) return { payload: body, headers };
  const files = await Promise.all(bodyParts.map((p) => (p.file != null ? readBodyFile(p.file, `File for part "${p.name}"`) : null)));
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
  const given = key ? headers[key] : '';
  // A boundary the request sets itself is kept; otherwise one is made up and added to Content-Type.
  const boundary = /;\s*boundary="?([^";]+)"?/i.exec(given)?.[1] || `----api-workbench-${crypto.randomBytes(12).toString('hex')}`;
  const out = { ...headers };
  if (key) delete out[key];
  out[key || 'Content-Type'] = /boundary=/i.test(given) ? given : `${given && /^multipart\//i.test(given) ? given.split(';')[0] : 'multipart/form-data'}; boundary=${boundary}`;
  return { payload: multipartBody(bodyParts, files, boundary), headers: out };
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);

// Certificate failures get a pointer to the settings that fix them (instead of Node's command-line hint).
const CERT_ERRORS = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_UNTRUSTED']);
function describeError(err) {
  const msg = err.message.replace(/;? ?if the root CA is installed locally.*$/i, '');
  const text = err.code && !msg.includes(err.code) ? `${err.code}: ${msg}` : msg;
  return CERT_ERRORS.has(err.code)
    ? `${text}. The server's certificate isn't trusted: add its CA file, or tick "Ignore certificate errors", in the environment's Network settings.`
    : text;
}

// bodyParts / bodyFile (renderer/app/http.js buildRequest): file bodies, read here when sending.
// auth: sign-in that's done while sending (main/signin.js).
// cookieJar (renderer/shared/cookies.js): picks the cookies for each redirect, with those set on the way. Without it,
// the request's Cookie header follows redirects on the same origin only.
// maxBytes: how large a response may be.
// → leftOut: the names of credential headers that were not sent on to another site.
// → cookieSets: [{ url, setCookies }] of every response on the way (setCookies: the last one's).
async function proxyFetch({ id, url, method = 'GET', headers = {}, body, bodyParts, bodyFile, timeoutMs = 0, redirect = 'follow', network = null, cookieJar = null, auth = null, maxBytes = MAX_BODY_BYTES }) {
  const ctrl = new AbortController();
  if (id) inflight.set(id, ctrl);
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(new Error(`Timed out after ${timeoutMs / 1000} s`)), timeoutMs) : null;
  const started = performance.now();
  const hops = [], cookieSets = [], leftOut = new Set();
  try {
    const cookies = cookieJar && await import('../renderer/shared/cookies.js');
    let target = new URL(url);
    if (!/^https?:$/.test(target.protocol)) throw new Error(`Unsupported protocol ${target.protocol}`);
    const built = await buildPayload({ body, bodyParts, bodyFile, headers });
    let opts = { method, headers: withDefaults(built.headers), body: built.payload, signal: ctrl.signal, network, maxBytes };
    for (let n = 0; ; n++) {
      const steps = await signedExchange(exchange, target, opts, auth), cookiesOf = (r) => [].concat(r.headers['set-cookie'] || []);
      for (const s of steps) if (cookiesOf(s.res).length) cookieSets.push({ url: target.href, setCookies: cookiesOf(s.res) });
      const { res, body: raw, timing, sentHeaders } = steps.pop();
      for (const s of steps) hops.push({ url: target.href, status: s.res.statusCode, timing: s.timing, signIn: true });
      const location = res.headers.location, setCookies = cookiesOf(res);
      if (redirect === 'follow' && REDIRECT.has(res.statusCode) && location && n < MAX_REDIRECTS) {
        hops.push({ url: target.href, status: res.statusCode, timing });
        const next = new URL(location, target);
        // 303 (and 301/302 for POST, as browsers do) switch to GET without a body; 307/308 resend as-is.
        const toGet = res.statusCode === 303 || ([301, 302].includes(res.statusCode) && opts.method === 'POST');
        let nextHeaders = opts.headers;
        if (toGet) nextHeaders = Object.fromEntries(Object.entries(nextHeaders).filter(([k]) => !/^content-(type|length)$/i.test(k)));
        // Don't carry credentials to another origin.
        if (next.origin !== target.origin) {
          const key = auth?.type === 'apikey' && auth.in !== 'query' ? auth.name.toLowerCase() : '';
          nextHeaders = Object.fromEntries(Object.entries(nextHeaders).filter(([k]) => {
            if (!isCredentialHeader(k) && k.toLowerCase() !== key) return true;
            if (!/^cookie$/i.test(k)) leftOut.add(k); // cookies have rules of their own, below
            return false;
          }));
          auth = null;
        }
        if (cookies) {
          cookieJar = cookies.storeSetCookies(cookieJar, target.href, setCookies).jar;
          nextHeaders = Object.fromEntries(Object.entries(nextHeaders).filter(([k]) => !/^cookie$/i.test(k)));
          const value = cookies.cookieHeader(cookieJar, next.href);
          if (value) nextHeaders.Cookie = value;
        }
        opts = { ...opts, method: toGet ? 'GET' : opts.method, body: toGet ? undefined : opts.body, headers: nextHeaders };
        target = next;
        continue;
      }
      const decoded = decode(raw, res.headers['content-encoding'], maxBytes);
      // Binary bodies (images, PDFs, archives…) also come back as base64 for previews and saving;
      // the text body is then a short placeholder rather than mojibake.
      const binary = isBinary(res.headers['content-type']);
      const text = binary ? `(binary ${res.headers['content-type'] || ''}, ${decoded.length} bytes)` : decoded.toString('utf8');
      const resHeaders = {};
      for (const [k, v] of Object.entries(res.headers)) resHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
      return {
        ok: true, status: res.statusCode, statusText: res.statusMessage || '', headers: resHeaders, setCookies, cookieSets, body: text,
        ...(leftOut.size && { leftOut: [...leftOut] }),
        ...(binary && { binary: true, bodyBase64: decoded.toString('base64'), size: decoded.length }),
        url: target.href, sentHeaders, // exactly what went out on the final hop
        timing: { ...timing, redirects: hops, overall: round(performance.now() - started), httpVersion: res.httpVersion },
      };
    }
  } catch (err) {
    if (ctrl.signal.aborted) return { ok: false, cancelled: true, error: ctrl.signal.reason?.message || 'Cancelled' };
    return { ok: false, error: describeError(err) };
  } finally {
    clearTimeout(timer);
    if (id) inflight.delete(id);
  }
}

function cancel(id) {
  inflight.get(id)?.abort(new Error('Cancelled'));
  return true;
}

function register(ipcMain) {
  ipcMain.handle('do-fetch', (_e, opts) => proxyFetch(opts));
  ipcMain.handle('cancel-fetch', (_e, id) => cancel(id));
}

module.exports = { proxyFetch, cancel, register, isBinary, decode, buildPayload };
