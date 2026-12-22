'use strict';
// Digest access authentication (RFC 7616, and RFC 2617 servers): reading WWW-Authenticate and answering it.
const crypto = require('crypto');

// A WWW-Authenticate value, which can hold several challenges → [{ scheme: 'digest', token?, params: { realm, … } }]
function parseChallenges(value) {
  const out = [], s = String(value || '');
  const re = /\s*,?\s*(?:([\w!#$%&'*+.^`|~-]+)\s*=(?!=)\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]*))|([\w!#$%&'*+.^`|~-]+)(?:\s+([\w.~+/-]+=*)(?=\s*(?:,|$)))?)/gy;
  for (let m; (m = re.exec(s)) && m[0];) {
    if (m[4]) out.push({ scheme: m[4].toLowerCase(), ...(m[5] && { token: m[5] }), params: {} });
    else if (out.length) out.at(-1).params[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3];
  }
  return out;
}

const HASHES = { md5: 'md5', 'sha-256': 'sha256', 'sha-512-256': 'sha512-256' };
// → { name: as in the challenge, hash(data), sess } or null for one that isn't known
function algorithmOf(params) {
  const name = params.algorithm || 'MD5', [, base, sess] = /^(.*?)(-sess)?$/i.exec(name), id = HASHES[base.toLowerCase()];
  if (!id || !crypto.getHashes().some((h) => h.toLowerCase() === id)) return null;
  return { name, sess: !!sess, hash: (...data) => data.reduce((h, d) => h.update(d), crypto.createHash(id)).digest('hex') };
}
// Servers list what they like best first.
const digestChallenge = (value) => parseChallenges(value).filter((c) => c.scheme === 'digest').find((c) => algorithmOf(c.params) && c.params.nonce !== undefined) || null;

const quoted = (s) => `"${String(s).replace(/["\\]/g, '\\$&')}"`;

// → the Authorization header. uri: path and query as sent. cnonce: for tests.
function answer({ params, method, uri, body = '', user, pass, cnonce = crypto.randomBytes(16).toString('base64url') }) {
  const { name, hash, sess } = algorithmOf(params), { realm = '', nonce, opaque } = params, nc = '00000001';
  const offered = (params.qop || '').toLowerCase().split(',').map((x) => x.trim()), qop = offered.includes('auth') ? 'auth' : offered.includes('auth-int') ? 'auth-int' : '';
  let a1 = hash(`${user}:${realm}:${pass}`);
  if (sess) a1 = hash(`${a1}:${nonce}:${cnonce}`);
  const a2 = hash(`${method}:${uri}${qop === 'auth-int' ? `:${hash(body)}` : ''}`);
  const response = hash(qop ? `${a1}:${nonce}:${nc}:${cnonce}:${qop}:${a2}` : `${a1}:${nonce}:${a2}`);
  const hashed = /^true$/i.test(params.userhash || '');
  // A name outside ASCII can't be in a quoted string.
  // eslint-disable-next-line no-control-regex
  const username = hashed ? `username=${quoted(hash(`${user}:${realm}`))}` : /^[\x20-\x7e]*$/.test(user) ? `username=${quoted(user)}`
    : `username*=UTF-8''${encodeURIComponent(user).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  return `Digest ${[username, `realm=${quoted(realm)}`, `nonce=${quoted(nonce)}`, `uri=${quoted(uri)}`, `response="${response}"`,
    ...(params.algorithm ? [`algorithm=${name}`] : []), ...(opaque !== undefined ? [`opaque=${quoted(opaque)}`] : []),
    ...(qop ? [`qop=${qop}`, `nc=${nc}`] : []), ...(qop || sess ? [`cnonce=${quoted(cnonce)}`] : []), ...(hashed ? ['userhash=true'] : [])].join(', ')}`;
}

module.exports = { parseChallenges, digestChallenge, answer };
