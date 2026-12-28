'use strict';
// Claude on Amazon Bedrock, reached only through a private address: an interface endpoint (AWS PrivateLink) that the company
// network or its VPN leads to. Every request looks the address up again, is refused unless all it resolves to is private, and
// goes to exactly the address that was checked. Nothing here uses a proxy, follows a redirect or has another address to fall back on.
// Must not require Electron at load time (tests run it in plain Node).
const dns = require('dns');
const http = require('http');
const net = require('net');
const tls = require('tls');
const { Readable } = require('stream');

const CONNECT_MS = 8000;
const fail = (kind, message, more = {}) => Object.assign(new Error(message), { kind, ...more });

// ---- the address

// The two endpoints that serve Claude, as AWS names them: an interface endpoint's own name, or the usual name, which private DNS
// answers with a private address. → { host, api: 'runtime' | 'mantle', region }
const NAME = /^(?:vpce-[0-9a-z-]+\.)?bedrock-(runtime|mantle)(?:-fips)?\.([a-z]{2}(?:-[a-z]+){1,3}-\d{1,2})\.(?:vpce\.amazonaws\.com(?:\.cn)?|amazonaws\.com(?:\.cn)?|api\.aws)$/;
function parseAddress(text) {
  const typed = String(text || '').trim(); if (!typed) throw fail('address', 'Fill in the private Bedrock address');
  let url; try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { throw fail('address', 'This is not an address'); }
  if (url.protocol !== 'https:') throw fail('address', 'The address has to begin with https://');
  const m = NAME.exec(url.hostname);
  if (!m || url.port || url.username || url.password) throw fail('address', 'This is not a Bedrock address. It looks like vpce-….bedrock-runtime.eu-west-1.vpce.amazonaws.com');
  return { host: url.hostname, api: m[1], region: m[2] };
}

// Private networks, and the shared range that some VPNs hand out. Loopback isn't among them: what listens there could send it on anywhere.
const PRIVATE = new net.BlockList();
for (const [at, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]]) PRIVATE.addSubnet(at, bits, 'ipv4');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
function isPrivate(address) {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] || address, family = net.isIP(v4);
  return !!family && PRIVATE.check(v4, family === 6 ? 'ipv6' : 'ipv4');
}

// ---- models

// Those that Bedrock runs without keeping prompts and answers. areas: where bedrock-runtime takes a prefix that keeps the request in one part of the world.
const MODELS = [
  { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', areas: ['us', 'eu', 'jp', 'au'] },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', areas: ['us', 'eu', 'jp', 'au'] },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', areas: ['us', 'eu', 'au'] },
];
const areaOf = (region) => (/^(us|ca)-/.test(region) ? 'us' : region.startsWith('eu-') ? 'eu' : /^ap-northeast-[13]$/.test(region) ? 'jp' : /^ap-southeast-[24]$/.test(region) ? 'au' : '');
// The id to ask Bedrock for. Another one than those above is used as typed (a full id, an inference profile or its ARN).
function modelId(model, { api, region }) {
  const known = MODELS.find((m) => m.id === model); if (!known) { if (!/^[\w.:/-]{3,300}$/.test(model || '')) throw fail('model', 'Choose a model'); return model; }
  if (api === 'mantle') return `anthropic.${known.id}`;
  const area = areaOf(region); return `${known.areas.includes(area) ? area : 'global'}.anthropic.${known.id}`;
}

// ---- the connection

// lookup, allow, port and ca are for tests, which have no private network.
function createBedrock({ lookup = dns.promises.lookup, allow = isPrivate, port = 443, ca, connectMs = CONNECT_MS } = {}) {
  // → { address, family }, once every address the name has is known to be private
  async function resolve(host) {
    let all; try { all = await lookup(host, { all: true }); } catch { throw fail('unreachable', `There is no address for ${host} on this network`); }
    if (!all.length) throw fail('unreachable', `There is no address for ${host} on this network`);
    const open = all.find((a) => !allow(a.address));
    if (open) throw fail('public', `${host} leads to ${open.address}, which is not on a private network`, { address: open.address });
    return all[0];
  }

  // An encrypted connection to the host at one of its private addresses, and to nowhere else → { socket, address }. It is made here, not by
  // https.request(): in VS Code that one is replaced, and goes through whatever proxy is set.
  async function open(host) {
    const at = await resolve(host);
    const socket = await new Promise((done, stop) => {
      const s = tls.connect({ host: at.address, port, servername: host, ca, rejectUnauthorized: true, ALPNProtocols: ['http/1.1'] });
      const end = (err) => { clearTimeout(timer); s.off('error', failed).on('error', () => {}); if (err) { s.destroy(); stop(err); } else done(s); };
      const failed = (err) => end(/CERT|SELF_SIGNED|ALTNAME|UNABLE_TO/.test(err.code || '') ? fail('certificate', `${at.address} answered, but not with Amazon's certificate (${err.code})`) : fail('unreachable', `${at.address} didn't answer`));
      const timer = setTimeout(() => end(fail('unreachable', `${at.address} didn't answer`)), connectMs);
      s.once('secureConnect', () => end()); s.on('error', failed);
    });
    return { socket, address: at.address };
  }

  // Connects without asking anything, so that a VPN that is off is known before there is something to send. → the address
  async function reach(host) { const { socket, address } = await open(host); socket.destroy(); return address; }

  // fetch() for the SDK, for this one host.
  const fetchFrom = (host) => async (input, init = {}) => {
    const url = new URL(input); if (url.protocol !== 'https:' || url.hostname !== host || url.port) throw fail('public', `Refused to connect to ${url.host}`);
    init.signal?.throwIfAborted();
    const { socket } = await open(host);
    return new Promise((done, stop) => {
      const req = new http.ClientRequest({
        createConnection: () => socket, path: url.pathname + url.search, method: init.method || 'GET', headers: { ...Object.fromEntries(new Headers(init.headers)), host, connection: 'close' }, signal: init.signal || undefined,
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400) { res.destroy(); return stop(fail('public', `${host} tried to send the request elsewhere`)); }
        const headers = new Headers(); for (const [k, v] of Object.entries(res.headers)) headers.set(k, [v].flat().join(', '));
        return done(new Response(Readable.toWeb(res), { status: res.statusCode, statusText: res.statusMessage, headers }));
      });
      req.once('error', stop);
      req.end(init.body || undefined);
    });
  };

  // creds: { key, secret, token }. All of them are given, so the SDK looks for none itself, in the environment or elsewhere.
  function client({ host, api, region }, creds) {
    const { AnthropicBedrock, AnthropicBedrockMantle } = require('@anthropic-ai/bedrock-sdk');
    const shared = { awsRegion: region, awsAccessKey: creds.key, awsSessionToken: creds.token || null, apiKey: null, fetch: fetchFrom(host), maxRetries: 2 };
    return api === 'mantle' ? new AnthropicBedrockMantle({ ...shared, awsSecretAccessKey: creds.secret, baseURL: `https://${host}/anthropic` })
      : new AnthropicBedrock({ ...shared, awsSecretKey: creds.secret, baseURL: `https://${host}` });
  }
  return { resolve, reach, client };
}

// What went wrong, in words → an Error with .kind. Errors of the connection above come wrapped in the SDK's.
function explain(err, { model, api }) {
  for (let e = err; e; e = e.cause) if (e.kind) return e;
  const said = String(err.error?.error?.message || err.error?.message || err.error?.Message || err.message || err).replace(/^\d{3} /, '').slice(0, 500), type = err.constructor?.name || '';
  if (type === 'APIUserAbortError' || err.name === 'AbortError') return fail('stopped', 'Stopped');
  if (/expired/i.test(said) && [400, 401, 403].includes(err.status)) return fail('signIn', 'The AWS sign-in has expired', { expired: true });
  if (/security token|signature|access key/i.test(said) && [401, 403].includes(err.status)) return fail('signIn', `AWS doesn't accept this sign-in: ${said}`);
  if (err.status === 401 || err.status === 403) return fail('denied', `Your AWS role isn't allowed to use this model. It needs ${api === 'mantle' ? 'bedrock-mantle:CreateInference' : 'bedrock:InvokeModel and bedrock:InvokeModelWithResponseStream'}. AWS says: ${said}`);
  if (err.status === 404 || (err.status === 400 && /model/i.test(said) && /identifier|not supported|isn.t supported|invalid|access/i.test(said))) return fail('model', `Bedrock doesn't offer ${model} here. AWS says: ${said}`);
  if (err.status === 400 && /too long|too many tokens|context/i.test(said)) return fail('long', 'This chat has become too long for the model. Start a new one.');
  if (err.status === 429 || err.status === 529) return fail('busy', 'Bedrock is busy or your account\'s limit is reached. Try again in a moment.');
  if (err.status) return fail('aws', `Bedrock answered ${err.status}: ${said}`);
  return fail('dropped', 'The private connection was lost before the answer was complete');
}

module.exports = { createBedrock, parseAddress, isPrivate, modelId, explain, fail, MODELS };
