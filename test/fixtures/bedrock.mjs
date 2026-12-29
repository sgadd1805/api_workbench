// A small Claude on Bedrock: both endpoints, over TLS, with answers from a list. calls: every request that came in.
import https from 'node:https';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const forge = createRequire(import.meta.url)('node-forge');

export const HOST = 'vpce-0made0up.bedrock-runtime.eu-west-1.vpce.amazonaws.com', MANTLE = 'bedrock-mantle.eu-west-1.api.aws', OPEN = 'bedrock-runtime.eu-west-1.amazonaws.com';

function certificate(names) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const c = forge.pki.createCertificate(), name = [{ name: 'commonName', value: 'made up' }];
  Object.assign(c, { publicKey: forge.pki.publicKeyFromPem(publicKey), serialNumber: '01' }); c.validity.notBefore = new Date(Date.now() - 864e5); c.validity.notAfter = new Date(Date.now() + 864e5);
  c.setSubject(name); c.setIssuer(name); c.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'subjectAltName', altNames: names.map((value) => ({ type: 2, value })) }]);
  c.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(c), key: privateKey };
}

// One message of Amazon's event stream encoding.
function frame(event) {
  const head = (k, v) => Buffer.concat([Buffer.from([k.length]), Buffer.from(k), Buffer.from([7, v.length >> 8, v.length & 255]), Buffer.from(v)]);
  const headers = Buffer.concat([head(':event-type', 'chunk'), head(':content-type', 'application/json'), head(':message-type', 'event')]);
  const body = Buffer.from(JSON.stringify({ bytes: Buffer.from(JSON.stringify(event)).toString('base64') })), u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
  const start = Buffer.concat([u32(headers.length + body.length + 16), u32(headers.length)]), whole = Buffer.concat([start, u32(zlib.crc32(start)), headers, body]);
  return Buffer.concat([whole, u32(zlib.crc32(whole))]);
}

export const say = (text, stop_reason = 'end_turn') => ({ content: [{ type: 'text', text }], stop_reason });
export const askFor = (name, input, text = 'Let me look.') => ({ content: [{ type: 'thinking', thinking: '', signature: 'c2lnbmVk' }, { type: 'text', text }, { type: 'tool_use', id: `toolu_${crypto.randomBytes(4).toString('hex')}`, name, input }], stop_reason: 'tool_use' });

function eventsOf({ content, stop_reason }, model) {
  const out = [{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } }];
  content.forEach((b, index) => {
    const put = (content_block, deltas) => out.push({ type: 'content_block_start', index, content_block }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index });
    if (b.type === 'text') put({ type: 'text', text: '' }, b.text.match(/[\s\S]{1,12}/g).map((text) => ({ type: 'text_delta', text })));
    else if (b.type === 'tool_use') put({ ...b, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(b.input) }]);
    else put({ type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: b.signature }]);
  });
  return [...out, { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } }, { type: 'message_stop' }];
}

// answers: what comes next, in order: say(…), askFor(…), { status, message }, or a function of the request → one of these. slow: ms between the parts.
export async function startBedrock({ port = 0, slow = 0 } = {}) {
  const pair = certificate([HOST, MANTLE, OPEN]), calls = [], answers = [], state = { slow };
  const server = https.createServer(pair, (req, res) => {
    const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(parts).toString() || '{}'), runtime = req.url.startsWith('/model/');
      calls.push({ host: req.headers.host, path: req.url, headers: req.headers, body });
      const streams = runtime ? req.url.endsWith('invoke-with-response-stream') : body.stream;
      if (body.max_tokens === 16) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', ...say('OK'), usage: {} })); }
      let a = answers.shift() ?? say('Nothing more to say.'); if (typeof a === 'function') a = a(body);
      if (a.status) { res.writeHead(a.status, { 'content-type': 'application/json', ...a.headers }); return res.end(JSON.stringify({ message: a.message })); }
      if (!streams) throw new Error('expected a stream');
      res.writeHead(200, { 'content-type': runtime ? 'application/vnd.amazon.eventstream' : 'text/event-stream' });
      for (const e of eventsOf(a, 'made-up')) { if (state.slow) await new Promise((r) => setTimeout(r, state.slow)); if (res.destroyed) return null; res.write(runtime ? frame(e) : `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); }
      return res.end();
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { port: server.address().port, ca: pair.cert, calls, answers, state, stop: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
