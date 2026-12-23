'use strict';
// Sign-in that depends on the finished request or on the server's answer, for main/http.js: AWS signatures, Digest and
// NTLM. (Bearer, basic and API keys are plain headers or URL parameters, added by renderer/app/http.js buildRequest.)
// auth: { type: 'aws', user: access key id, pass: secret access key, token: session token, region, service }
//     | { type: 'digest', user, pass } | { type: 'ntlm', user, pass, domain }
//     | { type: 'apikey', in, name }: already in the request; its name says which header to keep from other sites.
const { newAgent } = require('./network');
const { sign, enc } = require('./awssign');
const { parseChallenges, digestChallenge, answer } = require('./digest');
const ntlm = require('./ntlm');

const drop = (headers, test) => Object.fromEntries(Object.entries(headers).filter(([k]) => !test(k.toLowerCase())));
const withAuthorization = (headers, value) => ({ ...drop(headers, (k) => k === 'authorization'), Authorization: value });

// Headers an AWS signature covers, besides the host: the rest may be changed by proxies on the way.
const SIGNED = /^(host|content-type|content-md5|x-amz-.*)$/;
const REPLACED = /^(authorization|host|x-amz-(date|security-token|content-sha256))$/;

// Encoded the one way AWS signs, whichever way it was typed: a "+" in the query becomes %20, for example.
const encode = (s) => { let text = s; try { text = decodeURIComponent(s); } catch { /* a lone % */ } return enc(text); };

// → { url, headers } signed. The address goes out just as it was signed, so the server can't read it differently.
async function signAws({ url, method = 'GET', headers = {}, body }, auth, now = new Date()) {
  const { awsTarget } = await import('../renderer/shared/awshost.js');
  const u = new URL(url), { region, service } = awsTarget(u.href, auth);
  if (!auth.user || !auth.pass) throw new Error('AWS auth needs an access key ID and a secret access key (Auth tab)');
  if (!region || !service) throw new Error(`AWS auth needs the ${[!region && 'region', !service && 'service'].filter(Boolean).join(' and ')} (Auth tab): ${u.host} doesn't say which`);
  if (u.search) u.search = u.search.slice(1).split('&').map((x) => x.split(/=(.*)/s).slice(0, 2).map((y) => encode(y.replace(/\+/g, ' '))).join('=')).join('&');
  if (service.startsWith('s3')) u.pathname = u.pathname.split('/').map(encode).join('/');
  const covered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]).filter(([k]) => SIGNED.test(k) && !/^x-amz-(date|security-token)$/.test(k)));
  const signed = sign({ method, url: u.href, headers: covered, body: body || '', service, region, creds: { key: auth.user.trim(), secret: auth.pass.trim(), token: (auth.token || '').trim() }, now });
  return { url: u, headers: { ...drop(headers, (k) => REPLACED.test(k)), ...Object.fromEntries(Object.entries(signed).filter(([k]) => REPLACED.test(k))) } };
}

// DOMAIN\user in the user field works too.
function ntlmUser({ user = '', domain = '' }) {
  const m = !domain && /^([^\\]+)\\(.+)$/.exec(user);
  return m ? { domain: m[1], user: m[2] } : { domain, user };
}

// NTLM signs in a connection, not a request: the same one has to carry all the messages.
async function overNtlm(exchange, url, given, auth) {
  const network = { ...given.network, http2: false }, agent = newAgent(url.protocol, network, { maxSockets: 1 });
  const opts = { ...given, network, agent }, steps = [];
  const send = async (more) => { const r = await exchange(url, { ...opts, ...more }); steps.push(r); return r; };
  try {
    const first = await send({});
    const offered = first.res.statusCode === 401 ? parseChallenges(first.res.headers['www-authenticate']).map((c) => c.scheme) : [];
    const scheme = offered.includes('ntlm') ? 'NTLM' : offered.includes('negotiate') ? 'Negotiate' : '';
    if (!scheme) return steps;
    const negotiate = ntlm.negotiateMessage();
    // The body waits for the last message, once the server is ready to read it.
    const asked = await send({ body: undefined, headers: withAuthorization(opts.headers, `${scheme} ${negotiate.toString('base64')}`) });
    const token = asked.res.statusCode === 401 && parseChallenges(asked.res.headers['www-authenticate']).find((c) => c.scheme === scheme.toLowerCase())?.token;
    if (!token) return steps;
    const message = ntlm.authenticateMessage({ negotiate, challenge: Buffer.from(token, 'base64'), ...ntlmUser(auth), pass: auth.pass || '', host: url.hostname, certificate: asked.certificate });
    const last = await send({ headers: withAuthorization(opts.headers, `${scheme} ${message.toString('base64')}`) });
    if (last.res.statusCode === 401 && !last.timing.reused) throw new Error('The NTLM sign-in failed: the server or a proxy closed the connection halfway, and NTLM needs one connection throughout');
    return steps;
  } finally { agent.destroy(); }
}

async function overDigest(exchange, url, opts, auth) {
  const steps = [await exchange(url, opts)];
  // Once more when the server says only its nonce was too old.
  for (let i = 0; i < 2; i++) {
    const { res } = steps.at(-1), challenge = res.statusCode === 401 && digestChallenge(res.headers['www-authenticate']);
    if (!challenge || (i && !/^true$/i.test(challenge.params.stale || ''))) break;
    const value = answer({ params: challenge.params, method: opts.method, uri: url.pathname + url.search, body: opts.body || '', user: auth.user || '', pass: auth.pass || '' });
    steps.push(await exchange(url, { ...opts, headers: withAuthorization(opts.headers, value) }));
  }
  return steps;
}

// Sends one request, signed in. exchange: main/http.js's. → every exchange it took; the last one is the answer
async function signedExchange(exchange, url, opts, auth) {
  if (auth?.type === 'aws') { const s = await signAws({ ...opts, url }, auth); return [await exchange(s.url, { ...opts, headers: s.headers })]; }
  if (auth?.type === 'digest') return overDigest(exchange, url, opts, auth);
  if (auth?.type === 'ntlm') return overNtlm(exchange, url, opts, auth);
  return [await exchange(url, opts)];
}

// The headers to open a WebSocket or event stream with. Digest and NTLM take several requests, which those can't do.
async function streamHeaders({ url, method, headers, body, auth }) {
  if (['digest', 'ntlm'].includes(auth?.type)) throw new Error(`${auth.type === 'ntlm' ? 'NTLM' : 'Digest'} auth only works for HTTP requests and GraphQL queries`);
  if (auth?.type !== 'aws') return { url, headers };
  const signed = await signAws({ url: url.replace(/^ws/i, 'http'), method, headers, body }, auth);
  return { url: /^ws/i.test(url) ? signed.url.href.replace(/^http/, 'ws') : signed.url.href, headers: signed.headers };
}

module.exports = { signedExchange, signAws, streamHeaders, ntlmUser };
