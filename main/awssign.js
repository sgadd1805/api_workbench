'use strict';
// AWS Signature Version 4, for the AWS page (main/aws.js) and for requests with AWS auth (main/signin.js).
const crypto = require('crypto');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mac = (key, s, as) => crypto.createHmac('sha256', key).update(s).digest(as);

// What AWS calls URI encoding: everything but A-Z a-z 0-9 - . _ ~ (encodeURIComponent leaves !'()* too).
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const isS3 = (service) => /^s3(-|$)/.test(service);

// S3 signs the path encoded once; every other service signs the path as sent, encoded again, without repeated slashes.
function canonicalPath(pathname, service) {
  if (isS3(service)) return pathname.split('/').map((x) => enc(decoded(x))).join('/');
  return pathname.replace(/\/{2,}/g, '/').split('/').map(enc).join('/');
}
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const canonicalQuery = (u) => [...u.searchParams].map((kv) => kv.map(enc)).sort((a, b) => order(a[0], b[0]) || order(a[1], b[1])).map((kv) => kv.join('=')).join('&');

// headers: lower-case names, all of them signed. An x-amz-content-sha256 among them (such as UNSIGNED-PAYLOAD) is used
// as it is; S3 always needs one. creds: { key, secret, token? }. → the headers to send
function sign({ method = 'POST', url, headers = {}, body = '', service, region, creds, now = new Date() }) {
  const u = new URL(url), at = now.toISOString().replace(/[-:]|\.\d+/g, ''), day = at.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  const hash = headers['x-amz-content-sha256'] || sha(body);
  const all = { host: u.host, ...headers, 'x-amz-date': at, ...(creds.token && { 'x-amz-security-token': creds.token }), ...(isS3(service) && { 'x-amz-content-sha256': hash }) }, names = Object.keys(all).sort();
  const canonical = [method, canonicalPath(u.pathname, service), canonicalQuery(u), ...names.map((n) => `${n}:${String(all[n]).trim().replace(/ +/g, ' ')}`), '', names.join(';'), hash].join('\n');
  const key = [day, region, service, 'aws4_request'].reduce((k, s) => mac(k, s), `AWS4${creds.secret}`);
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${creds.key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${mac(key, ['AWS4-HMAC-SHA256', at, scope, sha(canonical)].join('\n'), 'hex')}` };
}

module.exports = { sign, enc };
