'use strict';
// Servers the app reads from on your behalf (GitLab: main/gitlab.js, Rally: main/rally.js): their addresses and tokens, in connections.json in userData, and
// asking them something (main/aws.js does that too, and keeps its own credentials). A token is sealed like every other secret (main/vault.js), never reaches the page, and is only ever sent to
// the server it was given for.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { pipeline } = require('stream');
const zlib = require('zlib');
const { replaceFile } = require('./fsutil');
const { sealValue, openValue, isSealed } = require('./secrets');
const { agentFor, httpProxyTarget } = require('./network');

const MAX_BYTES = 40e6;

// file: connections.json. vault: main/vault.js, or a stand-in.
function createConnections({ file, vault }) {
  let queue = Promise.resolve();
  const inOrder = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  async function load() {
    let list; try { list = JSON.parse(fs.readFileSync(file, 'utf8')).connections; } catch { return []; }
    await vault.ready();
    return Promise.all((Array.isArray(list) ? list : []).map(async (c) => { const t = await openValue(c.token, vault.decrypt); return { ...c, token: t.value, unreadable: t.failed, sealed: isSealed(c.token) }; }));
  }
  async function write(list) {
    await vault.ready();
    const enc = vault.active() ? vault.encrypt : null;
    const connections = await Promise.all(list.map(async ({ unreadable: _u, sealed: _s, ...c }) => ({ ...c, token: await sealValue(c.token, enc) })));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    replaceFile(file, JSON.stringify({ version: 1, connections }, null, 2), { mode: 0o600 });
  }
  const shown = ({ id, kind, url, caFile, proxy, user, token, unreadable }) => ({ id, kind, url, caFile, proxy, user, hasToken: !!token, unreadable: !!unreadable });
  const api = {
    list: async (kind) => (await load()).filter((c) => c.kind === kind).map(shown),
    // A file that names a server before it is set up (renderer/app/config.js) has its address in place of its id.
    find: async (id) => { const all = await load(), c = all.find((x) => x.id === id) || all.find((x) => x.url.toLowerCase() === String(id).replace(/\/+$/, '').toLowerCase()); if (!c) throw Object.assign(new Error('This server is no longer set up'), { gone: true }); if (c.unreadable) throw Object.assign(new Error('The token was encrypted on another computer or for another user: enter it again'), { gone: true }); return c; },
    // An empty token keeps the one there is, as long as the address stays the same.
    put: ({ id, kind, url, token = '', caFile = '', proxy = '', user = '', clearToken = false }) => inOrder(async () => {
      const list = await load(), old = list.find((c) => c.id === id);
      const next = { id: old?.id || crypto.randomUUID(), kind, url, caFile, proxy, user, token: clearToken ? '' : token || (old && old.url === url ? old.token : '') };
      await write(old ? list.map((c) => (c === old ? next : c)) : [...list, next]);
      return shown(next);
    }),
    // Keeps an address without asking it anything: its token is entered in the app. id: a server there is, which keeps what isn't given.
    keep: async ({ id = '', kind, url = '', caFile, proxy }) => {
      const list = await load(), old = list.find((c) => (id ? c.id === id : c.kind === kind && c.url === cleanUrl(url)));
      if (id && !old) throw new Error('This server is no longer set up');
      if (old?.unreadable) throw new Error(`The token of ${old.url} was encrypted on another computer or for another user: enter it again first`);
      return api.put({ id: old?.id, kind: old?.kind || kind, url: old?.url || cleanUrl(url), user: old?.user || '', caFile: String(caFile ?? old?.caFile ?? ''), proxy: String(proxy ?? old?.proxy ?? '') });
    },
    remove: (id) => inOrder(async () => write((await load()).filter((c) => c.id !== id))),
    // After encryption was switched on or off
    reseal: () => inOrder(async () => { if (fs.existsSync(file)) { const list = await load(); if (!list.some((c) => c.unreadable)) await write(list); } }),
  };
  return api;
}

// → an address without a trailing slash. Without encryption the token could be read on the way, so that is only for this computer unless allowed.
function cleanUrl(text) {
  let u; try { u = new URL(/^[a-z]+:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`); } catch { throw new Error('This is not a web address'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('The address has to start with https://');
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address');
  if (u.protocol === 'http:' && !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(u.hostname)) throw new Error('With http:// anyone on the way could read your token. Use the https:// address.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

const WHY = { ENOTFOUND: 'is not known: is the address right, and are you on the network it is in (VPN)?', ECONNREFUSED: 'refuses the connection', ETIMEDOUT: 'does not answer', ECONNRESET: 'closed the connection', EHOSTUNREACH: 'can not be reached' };
const CERT = /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)/;
// GET, or POST with a body → { status, headers, body: Buffer, cut }. last: keep only the last so many bytes. Redirects are followed when allowed, without the token.
// raw: the answer as it was sent, neither unpacked nor sent on. into: a file that a good answer's body is written to, however large; onStart(bytes), onBytes(more) and signal go with it.
function get(conn, url, { headers = {}, timeout = 30_000, last = 0, follow = 0, body = null, raw = false, into = '', onStart = null, onBytes = null, signal = null } = {}) {
  const u = new URL(url), net = { caFile: conn.caFile || '', proxy: conn.proxy || '' }, via = httpProxyTarget(u, net);
  return new Promise((resolve, reject) => {
    const fail = (err) => reject(new Error(CERT.test(err.code || '') ? `${u.host} has a certificate this computer doesn't trust. If it is your company's own, set the CA certificate file. (${err.code})` : WHY[err.code] ? `${u.host} ${WHY[err.code]}` : err.message));
    let agent; try { agent = agentFor(u.protocol, net); } catch (err) { return reject(err); }
    const req = (u.protocol === 'https:' ? https : http).request({ method: body == null ? 'GET' : 'POST', host: via?.host || u.hostname.replace(/^\[|\]$/g, ''), port: via?.port || u.port || undefined, path: via?.path || u.pathname + u.search, agent, servername: u.protocol === 'https:' && !/^[\d.]+$|:/.test(u.hostname) ? u.hostname : undefined,
      headers: { host: u.host, accept: 'application/json', 'accept-encoding': raw ? 'identity' : 'gzip', 'user-agent': 'api-workbench', ...headers, ...via?.extraHeaders } }, (res) => {
      if (!raw && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const to = new URL(res.headers.location, u);
        if (!follow || body != null || !/^https?:$/.test(to.protocol) || (u.protocol === 'https:' && to.protocol === 'http:')) return reject(new Error(`${u.host} sends this on to ${to.host}${to.pathname}: is the address right?`));
        return get(conn, to.href, { timeout, last, follow: follow - 1 }).then(resolve, reject);
      }
      if (into && res.statusCode === 200) {
        onStart?.(+res.headers['content-length'] || 0); res.on('data', (d) => onBytes?.(d.length));
        pipeline(res, fs.createWriteStream(into, { mode: 0o600 }), (err) => (err ? fail(err.code === 'ERR_STREAM_PREMATURE_CLOSE' ? Object.assign(err, { code: 'ECONNRESET' }) : err) : resolve({ status: 200, headers: res.headers, body: Buffer.alloc(0), cut: false })));
        return undefined;
      }
      const stream = !raw && res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip()) : res;
      let parts = [], size = 0, cut = false;
      stream.on('data', (d) => {
        parts.push(d); size += d.length;
        if (last) { while (size - parts[0].length >= last) { size -= parts.shift().length; cut = true; } } else if (size > MAX_BYTES) { req.destroy(); reject(new Error('The answer is too large')); }
      });
      stream.on('end', () => { let all = Buffer.concat(parts); if (last && all.length > last) { all = all.subarray(-last); cut = true; } resolve({ status: res.statusCode, headers: res.headers, body: all, cut }); });
      stream.on('error', fail); res.on('aborted', () => fail(Object.assign(new Error('The connection broke'), { code: 'ECONNRESET' })));
      return undefined;
    });
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', fail);
    if (signal) { if (signal.aborted) req.destroy(new Error('Stopped')); else signal.addEventListener('abort', () => req.destroy(new Error('Stopped')), { once: true }); }
    req.end(body ?? undefined);
    return undefined;
  });
}

let shared = null;
const connections = () => (shared ||= createConnections({ file: path.join(require('electron').app.getPath('userData'), 'connections.json'), vault: require('./vault') }));

module.exports = { createConnections, connections, cleanUrl, get };
