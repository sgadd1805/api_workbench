'use strict';
// NTLM messages (MS-NLMP), NTLMv2 only: what the client says to sign in to a server over HTTP (main/signin.js).
//   type 1, negotiate → type 2, the server's challenge → type 3, the answer computed from the password.
const crypto = require('crypto');

const hmac = (key, ...data) => data.reduce((h, d) => h.update(d), crypto.createHmac('md5', key)).digest();
const utf16 = (s) => Buffer.from(s, 'utf16le');

// MD4 (RFC 1320), which password hashes are made with. Written out because OpenSSL 3 no longer offers it.
function md4(input) {
  const length = input.length, data = Buffer.alloc((Math.floor((length + 8) / 64) + 1) * 64);
  input.copy(data); data[length] = 0x80; data.writeBigUInt64LE(BigInt(length) * 8n, data.length - 8);
  const rol = (x, n) => (x << n) | (x >>> (32 - n));
  const ROUNDS = [
    { f: (x, y, z) => (x & y) | (~x & z), add: 0, shifts: [3, 7, 11, 19], order: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
    { f: (x, y, z) => (x & y) | (x & z) | (y & z), add: 0x5a827999, shifts: [3, 5, 9, 13], order: [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15] },
    { f: (x, y, z) => x ^ y ^ z, add: 0x6ed9eba1, shifts: [3, 9, 11, 15], order: [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15] },
  ];
  let state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let at = 0; at < data.length; at += 64) {
    let [a, b, c, d] = state;
    for (const { f, add, shifts, order } of ROUNDS) order.forEach((word, i) => {
      const next = rol((a + f(b, c, d) + data.readUInt32LE(at + word * 4) + add) | 0, shifts[i % 4]);
      [a, b, c, d] = [d, next, b, c];
    });
    state = [a, b, c, d].map((x, i) => (x + state[i]) | 0);
  }
  const out = Buffer.alloc(16);
  state.forEach((x, i) => out.writeInt32LE(x, i * 4));
  return out;
}

const SIGNATURE = Buffer.from('NTLMSSP\0', 'latin1');
// Unicode, request target, NTLM, always sign, extended session security, target info, 128 and 56 bit keys.
const FLAGS = 0x00000001 | 0x00000004 | 0x00000200 | 0x00008000 | 0x00080000 | 0x00800000 | 0x20000000 | 0x80000000;
const AV = { END: 0, FLAGS: 6, TIMESTAMP: 7, TARGET_NAME: 9, CHANNEL_BINDINGS: 10 };

function negotiateMessage() {
  const m = Buffer.alloc(32); // the domain and workstation fields stay empty
  SIGNATURE.copy(m); m.writeUInt32LE(1, 8); m.writeUInt32LE(FLAGS >>> 0, 12);
  return m;
}

// → { flags, challenge, info: [[id, value]] } of a type 2 message
function readChallenge(m) {
  if (m.length < 48 || !m.subarray(0, 8).equals(SIGNATURE) || m.readUInt32LE(8) !== 2) throw new Error('The server\'s NTLM challenge isn\'t valid');
  const length = m.readUInt16LE(40), start = m.readUInt32LE(44), info = [];
  if (start + length > m.length) throw new Error('The server\'s NTLM challenge isn\'t complete');
  for (let at = start; at + 4 <= start + length;) {
    const id = m.readUInt16LE(at), size = m.readUInt16LE(at + 2);
    if (id === AV.END) break;
    info.push([id, m.subarray(at + 4, at + 4 + size)]); at += 4 + size;
  }
  return { flags: m.readUInt32LE(20), challenge: m.subarray(24, 32), info };
}

const avPairs = (list) => Buffer.concat([...list, [AV.END, Buffer.alloc(0)]].map(([id, value]) => {
  const head = Buffer.alloc(4); head.writeUInt16LE(id, 0); head.writeUInt16LE(value.length, 2); return Buffer.concat([head, value]);
}));

// Ties the sign-in to the TLS connection (Extended Protection, RFC 5929 tls-server-end-point): the certificate's hash, by
// the hash it's signed with, or SHA-256 when that is an older one.
const SIGNED_WITH = { sha384: ['2a864886f70d01010c', '2a8648ce3d040303'], sha512: ['2a864886f70d01010d', '2a8648ce3d040304'] };
function channelBinding(certificate) {
  const alg = Object.keys(SIGNED_WITH).find((k) => SIGNED_WITH[k].some((oid) => certificate.includes(Buffer.from(oid, 'hex')))) || 'sha256';
  const data = Buffer.concat([Buffer.from('tls-server-end-point:'), crypto.createHash(alg).update(certificate).digest()]);
  const head = Buffer.alloc(20); head.writeUInt32LE(data.length, 16); // no initiator or acceptor address
  return crypto.createHash('md5').update(head).update(data).digest();
}

const fileTime = (ms) => { const b = Buffer.alloc(8); b.writeBigUInt64LE((BigInt(ms) + 11644473600000n) * 10000n); return b; };

// negotiate, challenge: the two messages before this one. host: the server's name; certificate: its DER bytes, over https.
// random, now: for tests.
function authenticateMessage({ negotiate, challenge: message, user, pass, domain = '', host = '', certificate = null, random = crypto.randomBytes(8), now = Date.now() }) {
  const { flags, challenge, info } = readChallenge(message);
  const given = info.find(([id]) => id === AV.TIMESTAMP)?.[1], withMic = !!given;
  const micFlag = Buffer.alloc(4); micFlag.writeUInt32LE(2);
  const target = avPairs([...info.filter(([id]) => ![AV.FLAGS, AV.TARGET_NAME, AV.CHANNEL_BINDINGS].includes(id)),
    ...(withMic ? [[AV.FLAGS, micFlag]] : []), ...(certificate ? [[AV.CHANNEL_BINDINGS, channelBinding(certificate)]] : []), ...(host ? [[AV.TARGET_NAME, utf16(`HTTP/${host}`)]] : [])]);
  const key = hmac(md4(utf16(pass)), utf16(user.toUpperCase() + domain));
  const blob = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), given || fileTime(now), random, Buffer.alloc(4), target, Buffer.alloc(4)]);
  const proof = hmac(key, challenge, blob);
  const lm = withMic ? Buffer.alloc(24) : Buffer.concat([hmac(key, challenge, random), random]);

  const fields = [lm, Buffer.concat([proof, blob]), utf16(domain), utf16(user), Buffer.alloc(0) /* workstation */, Buffer.alloc(0) /* session key */];
  const head = Buffer.alloc(88); // 64, then an empty version and the integrity code
  SIGNATURE.copy(head); head.writeUInt32LE(3, 8);
  let at = head.length;
  fields.forEach((f, i) => { head.writeUInt16LE(f.length, 12 + i * 8); head.writeUInt16LE(f.length, 14 + i * 8); head.writeUInt32LE(at, 16 + i * 8); at += f.length; });
  head.writeUInt32LE((flags & FLAGS) >>> 0, 60);
  const out = Buffer.concat([head, ...fields]);
  if (withMic) hmac(hmac(key, proof), negotiate, message, out).copy(out, 72);
  return out;
}

module.exports = { md4, negotiateMessage, readChallenge, authenticateMessage, channelBinding };
