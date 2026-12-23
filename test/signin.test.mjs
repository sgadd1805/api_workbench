// API key, AWS Signature, Digest and NTLM auth: the published examples, and whole sends against small servers that check them.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { proxyFetch } = require('../main/http.js');
const { signAws, streamHeaders } = require('../main/signin.js');
const { sign } = require('../main/awssign.js');
const { answer, parseChallenges, digestChallenge } = require('../main/digest.js');
const ntlm = require('../main/ntlm.js');
const { trimForDisk } = require('../main/history.js');
const { sealSecrets, openSecrets } = require('../main/secrets.js');
globalThis.window = { electronAPI: { storageSet() {}, historyAppend() {}, doFetch: (o) => proxyFetch(o) } };
const { normalizeProject, newReq, addProject, addRequest } = await import('../renderer/app/store.js');
const { buildRequest, send } = await import('../renderer/app/http.js');
const { toCurl, parseCurl } = await import('../renderer/app/curl.js');
const { snippet } = await import('../renderer/app/snippets.js');
const { awsTarget } = await import('../renderer/shared/awshost.js');
const { authFromModal, authModalFields, authFieldsHtml } = await import('../renderer/app/auth.js');
const { exportNative, exportPostman } = await import('../renderer/app/collection.js');
const { exportConfig, applyConfig } = await import('../renderer/app/config.js');
const { toRepo } = await import('../renderer/app/repo.js');
const { entryFromSend } = await import('../renderer/app/history.js');
const { fuzzCases } = await import('../renderer/app/openapi/fuzz.js');

const locOf = (r, p = {}) => ({ p: normalizeProject({ id: 'p', name: 'P', correlation: false, ...p }), f: null, r: newReq(r) });
const listen = async (t, handler) => {
  const server = http.createServer(handler);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const bodyOf = async (req) => { let s = ''; for await (const c of req) s += c; return s; };

test('API key: a header or a URL parameter, with variables, replacing one already there', () => {
  const env = { envs: [{ id: 'e', name: 'e', vars: [{ k: 'key', v: 'a b&c', on: true }] }], activeEnv: 'e' };
  const header = buildRequest(locOf({ url: 'https://x.test/a', headers: [{ k: 'x-key', v: 'old', on: true }], auth: { type: 'apikey', name: 'X-Key', token: '{{key}}', in: 'header' } }, env));
  assert.deepEqual([header.headers, header.url], [{ 'X-Key': 'a b&c' }, 'https://x.test/a']);
  const query = (url) => buildRequest(locOf({ url, auth: { type: 'apikey', name: 'api key', token: '{{key}}', in: 'query' } }, env)).url;
  assert.equal(query('https://x.test/a'), 'https://x.test/a?api%20key=a%20b%26c');
  assert.equal(query('https://x.test/a?api%20key=old&b=1#top'), 'https://x.test/a?b=1&api%20key=a%20b%26c#top');
});

test('API key: its header is not passed on to another site by a redirect, but is on the same one', async (t) => {
  const seen = [];
  const other = await listen(t, (req, res) => { seen.push(['other', req.headers['x-key']]); res.end('ok'); });
  const base = await listen(t, (req, res) => { seen.push([req.url, req.headers['x-key']]); if (req.url === '/end') return res.end('ok'); res.writeHead(302, { Location: req.url === '/out' ? `${other}/` : '/end' }); res.end(); });
  const go = (path) => send(locOf({ url: base + path, auth: { type: 'apikey', name: 'X-Key', token: 'K', in: 'header' } }));
  await go('/in'); await go('/out');
  assert.deepEqual(seen, [['/in', 'K'], ['/end', 'K'], ['/out', 'K'], ['other', undefined]]);
});

test('AWS: the published Signature Version 4 examples', () => {
  const creds = { key: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, now = new Date('2013-05-24T00:00:00Z');
  const s3 = (o) => /Signature=(\w+)/.exec(sign({ method: 'GET', service: 's3', region: 'us-east-1', creds, now, ...o }).authorization)[1];
  assert.equal(s3({ url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' } }), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  assert.equal(s3({ url: 'https://examplebucket.s3.amazonaws.com/?lifecycle' }), 'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
  assert.equal(s3({ url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J' }), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
});

test('AWS: paths, queries and tokens are signed as botocore signs them, and sent as signed', async () => {
  const at = new Date('2026-01-02T03:04:05Z'), auth = { type: 'aws', user: 'AKID', pass: 'SECRET', token: 'TOK/+=', region: '', service: '' };
  const api = await signAws({ method: 'POST', url: 'https://abc.execute-api.eu-west-1.amazonaws.com/prod/a%20b/x:y//z?b=2&a=1&a=0&A=~', headers: { 'Content-Type': 'application/json', 'X-Amz-Target': 'T.x', 'X-Other': 'n', Authorization: 'old' }, body: '{"é":1}' }, auth, at);
  assert.match(api.headers.authorization, /\/eu-west-1\/execute-api\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target, Signature=eb4ada667ddcdb2a8972c7448ddf7ab5f15504a7ec6cd06d6a1b05949655984c$/);
  assert.deepEqual([api.headers['X-Other'], api.headers.Authorization, api.headers['x-amz-security-token']], ['n', undefined, 'TOK/+=']);
  const s3 = await signAws({ method: 'GET', url: 'https://s3.eu-west-1.amazonaws.com/buck/a%20b/(x)!*\'%C3%A9+$&,;=:@.txt?list-type=2&prefix=a%2Fb&acl&x=(1)*' }, auth, at);
  assert.match(s3.headers.authorization, /Signature=f7d6e21c1545d7077dc1077bd6e188a506b7105a3393c1e2761506f349566631$/);
  assert.equal((await signAws({ url: 'https://iam.amazonaws.com/?q=a+b' }, auth, at)).url.search, '?q=a%20b');
  await assert.rejects(signAws({ url: 'https://api.example.com/' }, auth, at), /needs the region and service .*api\.example\.com doesn't say/);
  await assert.rejects(signAws({ url: 'https://iam.amazonaws.com/' }, { type: 'aws' }, at), /access key ID/);
});

test('AWS: region and service from the address; what the request says wins', () => {
  const of = (host, given) => Object.values(awsTarget(`https://${host}/x`, given)).join(' ');
  assert.equal(of('abc.execute-api.eu-west-1.amazonaws.com'), 'eu-west-1 execute-api');
  assert.equal(of('buck.s3.dualstack.us-west-2.amazonaws.com'), 'us-west-2 s3');
  assert.equal(of('buck.s3.amazonaws.com'), 'us-east-1 s3');
  assert.equal(of('search-x.eu-central-1.es.amazonaws.com'), 'eu-central-1 es');
  assert.equal(of('id.lambda-url.us-east-1.on.aws'), 'us-east-1 lambda');
  assert.equal(of('batch.cn-north-1.amazonaws.com.cn'), 'cn-north-1 batch');
  assert.equal(of('api.example.com', { region: 'eu-west-1' }), 'eu-west-1 ');
  assert.equal(of('email.us-gov-west-1.amazonaws.com', { service: 'x' }), 'us-gov-west-1 x');
});

test('AWS: event streams are signed; Digest and NTLM say they can\'t be', async () => {
  const signed = await streamHeaders({ url: 'wss://abc.execute-api.eu-west-1.amazonaws.com/prod', headers: { A: '1' }, auth: { type: 'aws', user: 'K', pass: 'S' } });
  assert.match(signed.url, /^wss:/); assert.match(signed.headers.authorization, /^AWS4-HMAC-SHA256/); assert.equal(signed.headers.A, '1');
  await assert.rejects(streamHeaders({ url: 'http://x', headers: {}, auth: { type: 'ntlm' } }), /NTLM auth only works for HTTP/);
  assert.deepEqual(await streamHeaders({ url: 'http://x', headers: { A: '1' }, auth: null }), { url: 'http://x', headers: { A: '1' } });
});

test('Digest: the RFC 7616 examples', () => {
  const base = { method: 'GET', uri: '/dir/index.html', user: 'Mufasa', pass: 'Circle of Life', cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ' };
  const params = { realm: 'http-auth@example.org', qop: 'auth, auth-int', nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v', opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS' };
  const response = (p) => /response="(\w+)"/.exec(answer({ ...base, params: { ...params, ...p } }))[1];
  assert.equal(response({ algorithm: 'MD5' }), '8ca523f5e9506fed4657c9700eebdbec');
  assert.equal(response({ algorithm: 'SHA-256' }), '753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1');
  // RFC 2617's, and an old server without qop
  const old = { method: 'GET', uri: '/dir/index.html', user: 'Mufasa', pass: 'Circle Of Life', cnonce: '0a4f113b' }, nonce = 'dcd98b7102dd2f0e8b11d0f600bfb0c093', realm = 'testrealm@host.com';
  assert.match(answer({ ...old, params: { realm, nonce, qop: 'auth,auth-int' } }), /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(answer({ ...old, params: { realm, nonce } }), /response="670fd8c2df070c60b045671b8b24ff02"$/);
  assert.match(answer({ ...old, user: 'zoë', params: { realm, nonce } }), /username\*=UTF-8''zo%C3%AB,/);
  assert.match(answer({ ...old, params: { realm, nonce, userhash: 'true' } }), /username="[0-9a-f]{32}".*userhash=true$/);
});

test('Digest: several challenges in one header, and unknown algorithms skipped', () => {
  const list = parseChallenges('Negotiate, NTLM TlRMTVNTUAAC==, Digest realm="a, \\"b", algorithm=NEW, nonce="1", Digest realm="c",nonce="2",stale=TRUE, Basic realm=""');
  assert.deepEqual(list.map((c) => c.scheme), ['negotiate', 'ntlm', 'digest', 'digest', 'basic']);
  assert.deepEqual([list[1].token, list[2].params.realm], ['TlRMTVNTUAAC==', 'a, "b']);
  assert.equal(digestChallenge('Digest realm="a", algorithm=NEW, nonce="1", Digest realm="c", nonce="2"').params.nonce, '2');
  assert.equal(digestChallenge('Basic realm="x"'), null);
});

test('Digest: a send answers the challenge, once more for a stale nonce, and gives up on a wrong password', async (t) => {
  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex'), seen = [];
  const base = await listen(t, async (req, res) => {
    const body = await bodyOf(req), h = req.headers.authorization || ''; seen.push(body);
    const get = (k) => new RegExp(`\\b${k}="?([^",]*)`).exec(h)?.[1];
    const ok = get('response') === md5(`${md5('u:R:p')}:${get('nonce')}:${get('nc')}:${get('cnonce')}:auth:${md5(`${req.method}:${req.url}`)}`);
    if (ok && get('nonce') === 'new') return res.end(`hello ${body}`);
    res.writeHead(401, { 'WWW-Authenticate': `Digest realm="R", qop="auth", nonce="${ok ? 'new' : 'old'}"${ok ? ', stale=true' : ''}` }); res.end();
  });
  const go = (pass) => send(locOf({ method: 'POST', url: `${base}/a?b=c%20d`, body: { type: 'raw', text: 'hi', form: [] }, auth: { type: 'digest', user: 'u', pass } }));
  const res = await go('p');
  assert.deepEqual([res.status, res.body, seen], [200, 'hello hi', ['hi', 'hi', 'hi']]);
  assert.deepEqual(res.timing.redirects.map((h) => [h.status, h.signIn]), [[401, true], [401, true]]);
  assert.deepEqual(res.requestData.auth, { type: 'digest' }, 'the password is not kept with the response');
  seen.length = 0;
  assert.deepEqual([(await go('wrong')).status, seen.length], [401, 2]);
});

// The server side of NTLMv2, checked with MS-NLMP's formulas written the other way round.
function ntlmServer({ user, pass, domain, closes = false }) {
  const hmac = (k, ...d) => d.reduce((h, x) => h.update(x), crypto.createHmac('md5', k)).digest(), u16 = (s) => Buffer.from(s, 'utf16le');
  const connections = new WeakMap(), nonce = Buffer.from('0123456789abcdef', 'hex');
  const pair = (id, v) => { const b = Buffer.alloc(4); b.writeUInt16LE(id); b.writeUInt16LE(v.length, 2); return Buffer.concat([b, v]); };
  const info = Buffer.concat([pair(2, u16('CORP')), pair(7, Buffer.from('0090d336b734c301', 'hex')), pair(0, Buffer.alloc(0))]);
  return async (req, res) => {
    const body = await bodyOf(req), [scheme, token] = (req.headers.authorization || '').split(' '), m = Buffer.from(token || '', 'base64');
    const no = (value) => { res.writeHead(401, { 'WWW-Authenticate': value, ...(closes && { Connection: 'close' }) }); res.end(); };
    if (!token) return no(['Negotiate', 'NTLM']);
    if (m[8] === 1) {
      const t2 = Buffer.alloc(56); t2.write('NTLMSSP\0', 'latin1'); t2.writeUInt32LE(2, 8); t2.writeUInt32LE(56, 16); t2.writeUInt32LE(0xa0888205, 20); nonce.copy(t2, 24);
      t2.writeUInt16LE(info.length, 40); t2.writeUInt16LE(info.length, 42); t2.writeUInt32LE(56, 44);
      const all = Buffer.concat([t2, info]); connections.set(req.socket, [m, all]);
      return no(`${scheme} ${all.toString('base64')}`);
    }
    const before = connections.get(req.socket); if (!before) return no('NTLM');
    const field = (at) => m.subarray(m.readUInt32LE(at + 4), m.readUInt32LE(at + 4) + m.readUInt16LE(at));
    const nt = field(20), key = hmac(ntlm.md4(u16(pass)), u16(user.toUpperCase() + domain)), proof = hmac(key, nonce, nt.subarray(16));
    const bare = Buffer.from(m); bare.fill(0, 72, 88);
    const good = proof.equals(nt.subarray(0, 16)) && field(36).equals(u16(user)) && field(28).equals(u16(domain)) && hmac(hmac(key, proof), ...before, bare).equals(m.subarray(72, 88));
    return good ? res.end(`hello ${body}`) : no('NTLM');
  };
}

test('NTLM: MD4 and the NTLMv2 example of MS-NLMP', () => {
  assert.equal(ntlm.md4(Buffer.from('')).toString('hex'), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(ntlm.md4(Buffer.from('12345678901234567890123456789012345678901234567890123456789012345678901234567890')).toString('hex'), 'e33b4ddc9c38f2199c3e7b164fcc0536');
  const u16 = (s) => Buffer.from(s, 'utf16le'), pair = (id, v) => Buffer.concat([Buffer.from([id, 0, v.length, 0]), v]);
  const info = Buffer.concat([pair(2, u16('Domain')), pair(1, u16('Server')), Buffer.alloc(4)]), t2 = Buffer.alloc(48);
  t2.write('NTLMSSP\0', 'latin1'); t2.writeUInt32LE(2, 8); t2.writeUInt32LE(0xe28a8233, 20); Buffer.from('0123456789abcdef', 'hex').copy(t2, 24); t2.writeUInt16LE(info.length, 40); t2.writeUInt32LE(48, 44);
  const m = ntlm.authenticateMessage({ negotiate: ntlm.negotiateMessage(), challenge: Buffer.concat([t2, info]), user: 'User', pass: 'Password', domain: 'Domain', random: Buffer.alloc(8, 0xaa), now: -11644473600000 });
  const field = (at) => m.subarray(m.readUInt32LE(at + 4), m.readUInt32LE(at + 4) + m.readUInt16LE(at)).toString('hex');
  assert.equal(field(12), '86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
  assert.equal(field(20).slice(0, 32), '68cd0ab851e51c96aabc927bebef6a1c');
  assert.throws(() => ntlm.readChallenge(Buffer.from('nonsense')), /isn't valid/);
});

test('NTLM: a send signs in over one connection; the body goes with the last message', async (t) => {
  const base = await listen(t, ntlmServer({ user: 'zoë', pass: 'pä55', domain: 'CORP' }));
  const go = (auth) => send(locOf({ method: 'POST', url: `${base}/a`, body: { type: 'raw', text: 'hi', form: [] }, auth: { type: 'ntlm', ...auth } }));
  const res = await go({ user: 'zoë', pass: 'pä55', domain: 'CORP' });
  assert.deepEqual([res.status, res.body, res.timing.redirects.length], [200, 'hello hi', 2]);
  assert.equal((await go({ user: 'CORP\\zoë', pass: 'pä55' })).body, 'hello hi');
  assert.equal((await go({ user: 'zoë', pass: 'no', domain: 'CORP' })).status, 401);
  assert.equal((await Promise.all(Array.from({ length: 5 }, () => go({ user: 'CORP\\zoë', pass: 'pä55' })))).every((r) => r.status === 200), true, 'several at once');
});

test('NTLM: says so when the connection is closed halfway; a server without it answers as usual', async (t) => {
  const closing = await listen(t, ntlmServer({ user: 'u', pass: 'p', domain: '', closes: true })), open = await listen(t, (_q, res) => res.end('open'));
  const auth = { type: 'ntlm', user: 'u', pass: 'p' };
  assert.match((await proxyFetch({ url: closing, auth })).error, /closed the connection halfway/);
  assert.equal((await proxyFetch({ url: open, auth })).body, 'open');
});

test('signed-in types don\'t follow a redirect to another site', async (t) => {
  const seen = [];
  const other = await listen(t, (req, res) => { seen.push(req.headers.authorization); res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="x", nonce="1"' }); res.end(); });
  const base = await listen(t, (_q, res) => { res.writeHead(307, { Location: other }); res.end(); });
  for (const type of ['digest', 'ntlm', 'aws']) assert.equal((await proxyFetch({ url: base, auth: { type, user: 'u', pass: 'p', region: 'eu-west-1', service: 'x' } })).status, 401);
  assert.deepEqual(seen, [undefined, undefined, undefined]);
});

const AUTHS = {
  apikey: { type: 'apikey', name: 'X-Key', token: 'SECRET-1', in: 'query' },
  aws: { type: 'aws', user: 'AKIDSECRET-2', pass: 'SECRET-3', token: 'SECRET-4', region: 'eu-west-1', service: 'execute-api' },
  digest: { type: 'digest', user: 'u', pass: 'SECRET-5' },
  ntlm: { type: 'ntlm', user: 'u', pass: 'SECRET-6', domain: 'D' },
};

test('secrets: sealed on disk, left out of every export, and never in History', () => {
  const p = addProject('Keys');
  for (const [name, auth] of Object.entries(AUTHS)) addRequest(p, null, newReq({ name, url: 'https://x.test/a', auth: structuredClone(auth) }));
  const { config, warnings } = exportConfig(p);
  for (const text of [exportNative(p), exportPostman(p), JSON.stringify(config), JSON.stringify(toRepo(p))]) assert.doesNotMatch(text, /SECRET-/);
  assert.match(warnings.join('\n'), /"apikey": a literal key was left out[\s\S]*"aws": a literal secret access key was left out/);
  const db = { projects: [structuredClone(p)] }; sealSecrets(db, (s) => Buffer.from(s).toString('hex'));
  assert.doesNotMatch(JSON.stringify(db), /SECRET-/);
  openSecrets(db, (s) => Buffer.from(s, 'hex').toString());
  assert.deepEqual(db.projects[0].requests.map((r) => r.auth), Object.values(AUTHS));
  for (const place of ['query', 'header']) {
    const loc = locOf({ url: 'https://x.test/a?b=1', auth: { ...AUTHS.apikey, name: 'Shop', in: place } });
    const kept = JSON.stringify(trimForDisk(entryFromSend(loc, { requestData: buildRequest(loc), status: 200, headers: {}, body: '' }), []));
    assert.doesNotMatch(kept, /SECRET-/); assert.match(kept, /b=1/);
  }
  const postman = JSON.parse(exportPostman(p, { includeSecrets: true })).item.map((i) => i.request.auth);
  assert.deepEqual(postman.map((a) => a.type), ['apikey', 'awsv4', 'digest', 'ntlm']);
  assert.deepEqual(postman[1].awsv4.map((x) => x.key), ['accessKey', 'secretKey', 'sessionToken', 'region', 'service']);
});

test('api-client.json: the new types go in and come out the same with {{variables}}', () => {
  const auths = [{ type: 'apikey', name: 'X-Key', token: '{{k}}', in: 'header' }, { type: 'aws', user: '{{id}}', pass: '{{s}}', region: 'eu-west-1' }, { type: 'ntlm', user: 'u', pass: '{{p}}', domain: 'D' }, { type: 'digest', user: 'u', pass: '{{p}}' }];
  const { project } = applyConfig({ project: { name: 'Round trip' }, requests: auths.map((auth, i) => ({ name: `r${i}`, url: 'https://x', auth })) });
  const { config, warnings } = exportConfig(project);
  assert.deepEqual([config.requests.map((r) => r.auth), warnings], [auths, []]);
});

test('cURL: the options curl has for each type, and back', () => {
  for (const type of ['aws', 'digest', 'ntlm']) {
    const curl = toCurl(buildRequest(locOf({ url: 'https://x.test/a', auth: AUTHS[type] })));
    assert.match(curl, { aws: /--aws-sigv4 'aws:amz:eu-west-1:execute-api'/, digest: /--digest/, ntlm: /--ntlm[\s\S]*--user 'D\\u:SECRET-6'/ }[type]);
    const back = parseCurl(curl);
    assert.deepEqual(back.auth, type === 'ntlm' ? { type, user: 'D\\u', pass: 'SECRET-6' } : AUTHS[type]);
    assert.deepEqual(back.headers, []);
  }
  assert.deepEqual(parseCurl('curl -u a:b https://x').auth, { type: 'basic', user: 'a', pass: 'b' });
});

test('copied code signs in where its language can, and says so where it can\'t', () => {
  const code = (id, type) => snippet(id, buildRequest(locOf({ url: 'https://x.test/a', auth: AUTHS[type] })));
  assert.match(code('python', 'digest'), /auth = HTTPDigestAuth\("u", "SECRET-5"\)[\s\S]*auth=auth/);
  assert.match(code('python', 'aws'), /AWS4Auth\("AKIDSECRET-2", "SECRET-3", "eu-west-1", "execute-api", session_token="SECRET-4"\)/);
  assert.match(code('csharp', 'ntlm'), /"NTLM", new System\.Net\.NetworkCredential\(@"u", @"SECRET-6", @"D"\)/);
  assert.match(code('fetch', 'digest'), /^\/\/ Not included: Digest sign-in/);
  assert.doesNotMatch(code('fetch', 'apikey'), /Not included/);
});

test('project settings: the fields of each type go into the dialog and back', () => {
  for (const auth of Object.values(AUTHS)) {
    const values = Object.fromEntries(authModalFields(auth, 'authType').map((f) => [f.key, f.value]));
    assert.deepEqual(authFromModal(auth.type, values), auth);
  }
  assert.deepEqual(authFromModal('basic', { 'auth-basic-user': 'u', 'auth-basic-pass': 'p:q' }), { type: 'basic', user: 'u', pass: 'p:q' });
  assert.deepEqual([authFromModal('none', {}), authFromModal('token', {}, 's1')], [{ type: 'none' }, { type: 'token', sourceId: 's1' }]);
  assert.match(authFieldsHtml({ type: 'aws' }, 'https://a.execute-api.eu-west-1.amazonaws.com'), /placeholder="eu-west-1 \(from the address\)"/);
  assert.match(authFieldsHtml({ type: 'digest', user: '"><b>' }), /value="&quot;&gt;&lt;b&gt;"/);
});

test('fuzzing: "no credentials" also leaves out a sign-in done while sending', () => {
  const analysis = { doc: {}, security: [{ d: [] }], securitySchemes: { d: { type: 'http', scheme: 'digest' } } };
  const wire = { method: 'GET', url: 'https://x/a', headers: { Authorization: 'Digest x' }, auth: { type: 'digest' } };
  const none = fuzzCases(analysis, { parameters: [] }, wire, {}).find((c) => c.label === 'no credentials').mutate({ ...wire, auth: AUTHS.digest });
  assert.deepEqual([none.headers, none.auth], [{}, undefined]);
});

test('WebSocket and event streams: the app hands the sign-in to the main process', async () => {
  const { startStream } = await import('../renderer/app/protocols.js');
  const calls = [], api = globalThis.window.electronAPI;
  Object.assign(api, { wsConnect: async (o) => { calls.push(['ws', o]); return { ok: true }; }, sseStart: async (o) => { calls.push(['sse', o]); return { ok: true }; } });
  for (const kind of ['ws', 'sse']) for (const type of ['aws', 'digest']) await startStream(locOf({ kind, url: 'https://x.test/a', auth: AUTHS[type] }), {});
  assert.deepEqual(calls.map(([k, o]) => [k, o.auth]), [['ws', AUTHS.aws], ['ws', AUTHS.digest], ['sse', AUTHS.aws], ['sse', AUTHS.digest]]);
  await assert.rejects(streamHeaders(calls[1][1]), /Digest auth only works for HTTP/);
  assert.match((await streamHeaders(calls[0][1])).headers.authorization, /^AWS4-HMAC-SHA256/);
  // GraphQL subscriptions: both transports, and the older subprotocol tried after a hang-up.
  calls.length = 0;
  let emit; api.onStreamEvent = (cb) => { emit = cb; };
  const { wireStreams } = await import('../renderer/app/protocols.js'), { S } = await import('../renderer/app/store.js');
  wireStreams(() => {});
  const sub = (over) => locOf({ kind: 'graphql', method: 'POST', url: 'https://x.test/graphql', auth: AUTHS.aws, graphql: { query: 'subscription { x }', variables: '', subscription: { over } } });
  const tab = { id: 't' }; S.tabs = [tab];
  await startStream(sub('ws'), tab);
  emit('ws', { id: tab.stream.connId, type: 'close', code: 1002, reason: '' });
  await startStream(sub('sse'), {});
  assert.deepEqual(calls.map(([k, o]) => [k, o.auth, o.protocols]), [['ws', AUTHS.aws, ['graphql-transport-ws', 'graphql-ws']], ['ws', AUTHS.aws, ['graphql-ws']], ['sse', AUTHS.aws, undefined]]);
  // The signature covers the POST and its body.
  const { auth, ...post } = calls[2][1], got = (await streamHeaders({ ...post, auth })).headers;
  const at = got['x-amz-date'], now = new Date(at.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z'));
  assert.equal(got.authorization, (await signAws(post, auth, now)).headers.authorization);
  assert.notEqual(got.authorization, (await signAws({ ...post, method: 'GET', body: '' }, auth, now)).headers.authorization);
});

test('gRPC says which auth it can\'t use', async () => {
  const of = (auth) => send(locOf({ kind: 'grpc', url: 'grpc://x.test', auth, grpc: {} }));
  for (const auth of [AUTHS.aws, AUTHS.digest, AUTHS.ntlm, AUTHS.apikey]) assert.match((await of(auth)).error, /gRPC calls can't use this auth/);
});
