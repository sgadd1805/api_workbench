'use strict';
// Text sent as sound quickly: what Play Text as Sound uses unless one of audiomodem.py's speeds is chosen (main/audiomodem.js). A sentence
// takes about two seconds, and it is made for a speaker and a microphone in a room, where echoes fill the next 10 ms bits of the older format.
//   - A message is deflated when that makes it smaller, and split into frames of up to 192 bytes.
//   - A frame is a chirp (marks its start), then symbols of 56 ms. Each symbol is 6 tones at once, one of 16 in each of 6 bands: 24 bits.
//     Odd symbols use the 6 bands between those of the even ones, so the echo of a symbol falls where the next one isn't looked for.
//   - Header (version and flags, seq, last seq, length, CRC-16) and body (id, data, CRC-32) each carry a convolutional code (rate 1/2,
//     constraint length 9), spread over the tones and read with soft decisions: bands that a room swallows are made up for by the others.
//   - The id is the start of the message's SHA-256. It proves the whole message, and what one playing lacks another can bring.
// Decoding works on 16 kHz sound, which is what the chat's microphone gives.
const crypto = require('crypto');
const zlib = require('zlib');

const RATE = 16000, OUT = 48000;
const SYMBOL = 896, GUARD = 240, WINDOW = 640; // samples at RATE: 56 ms, of which 40 are looked at, after the echoes' first 15
const LOW = 900, STEP = 25, TONES = 16, BANDS = 6; // Hz; one tone is a whole number of waves in WINDOW, so tones don't disturb each other
const BITS = BANDS * 4;
const CHIRP = 2400, GAP = 480; // 150 ms, 30 ms
const MOST = 192, FRAMES = 256, VERSION = 1;
const HEAD = 6, EXTRA = 8; // bytes: header with its CRC; the body's id and CRC
const LEAD = 0.3, TAIL = 0.25; // seconds of silence: players swallow the first and last moments

const toneHz = (symbol, band, tone) => LOW + STEP * (TONES * (2 * band + (symbol & 1)) + tone);
const codedBits = (bytes) => (bytes * 8 + 8) * 2; // 8 zero bits end the code
const symbolsFor = (bytes) => Math.ceil(codedBits(bytes) / BITS);

// ---------- checks ----------
function crc16(buf) { let c = 0xffff; for (const b of buf) { c ^= b << 8; for (let k = 0; k < 8; k++) c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff; } return c; }
const idOf = (data) => crypto.createHash('sha256').update(data).digest().subarray(0, 4);

// ---------- the convolutional code ----------
const parity = (x) => { x ^= x >> 8; x ^= x >> 4; x ^= x >> 2; x ^= x >> 1; return x & 1; };
const PAIR = Uint8Array.from({ length: 512 }, (_, r) => parity(r & 0o561) * 2 + parity(r & 0o753)); // the two bits sent for the last nine

function encode(bytes) {
  const out = new Uint8Array(codedBits(bytes.length)); let reg = 0;
  for (let i = 0; i < out.length / 2; i++) {
    reg = ((reg << 1) | (i < bytes.length * 8 ? (bytes[i >> 3] >> (7 - (i & 7))) & 1 : 0)) & 511;
    out[2 * i] = PAIR[reg] >> 1; out[2 * i + 1] = PAIR[reg] & 1;
  }
  return out;
}
// soft: for each bit sent, above 0 for a 1, below for a 0, further out the surer (Viterbi). → bytes
function decode(soft, length) {
  const n = length * 8 + 8, back = new Uint8Array(n * 256); let score = new Float64Array(256).fill(-Infinity), next = new Float64Array(256); score[0] = 0;
  for (let i = 0; i < n; i++) {
    const a = soft[2 * i], b = soft[2 * i + 1], gain = [-a - b, -a + b, a - b, a + b];
    for (let s = 0; s < 256; s++) {
      if (i >= length * 8 && (s & 1)) { next[s] = -Infinity; continue; }
      const x = score[s >> 1] + gain[PAIR[s]], y = score[(s >> 1) | 128] + gain[PAIR[s | 256]]; // the bit that left: 0 or 1
      if (y > x) { next[s] = y; back[i * 256 + s] = 1; } else next[s] = x;
    }
    [score, next] = [next, score];
  }
  const out = Buffer.alloc(length);
  for (let i = n - 1, s = 0; i >= 0; i--) { if (i < length * 8 && (s & 1)) out[i >> 3] |= 128 >> (i & 7); s = (s >> 1) | (back[i * 256 + s] << 7); }
  return out;
}
// Where each coded bit goes among the `n` places of the symbols: shuffled, the same on both sides.
const orders = new Map();
function order(n) {
  if (!orders.has(n)) {
    const o = Uint16Array.from({ length: n }, (_, i) => i); let seed = 12345;
    for (let i = n - 1; i > 0; i--) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; const k = (seed >>> 8) % (i + 1); [o[i], o[k]] = [o[k], o[i]]; }
    orders.set(n, o);
  }
  return orders.get(n);
}

// ---------- message → sound ----------
function framesOf(data) {
  data = Buffer.from(data); const packed = zlib.deflateRawSync(data, { level: 9 }), smaller = packed.length < data.length, body = smaller ? packed : data, id = idOf(data), count = Math.max(1, Math.ceil(body.length / MOST));
  if (count > FRAMES) throw new Error('The message is too large to send as sound');
  return Array.from({ length: count }, (_, seq) => {
    const part = body.subarray(seq * MOST, (seq + 1) * MOST), head = Buffer.alloc(HEAD); head.set([VERSION << 4 | (smaller ? 1 : 0), seq, count - 1, part.length]); head.writeUInt16BE(crc16(head.subarray(0, 4)), 4);
    const whole = Buffer.concat([id, part, Buffer.alloc(4)]); whole.writeUInt32BE(crc32(whole.subarray(0, -4)), whole.length - 4);
    return { head, body: whole };
  });
}
function crc32(buf) { let c = 0xffffffff; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; }

function chirpAt(rate) {
  const n = CHIRP * rate / RATE, x = new Float64Array(n), lo = LOW, hi = LOW + STEP * TONES * BANDS * 2, sec = n / rate, edge = Math.round(0.004 * rate);
  for (let k = 0; k < n; k++) { const t = k / rate; x[k] = Math.sin(2 * Math.PI * (lo * t + (hi - lo) * t * t / (2 * sec))) * Math.min(1, (k + 1) / edge, (n - k) / edge); }
  return x;
}
// → the message as sound, Float32Array at 48 kHz
function encodeFast(data) {
  const k = OUT / RATE, frames = framesOf(data), size = (f) => (CHIRP + GAP + (symbolsFor(f.head.length) + symbolsFor(f.body.length)) * SYMBOL + GAP * 4) * k;
  const out = new Float32Array(frames.reduce((n, f) => n + size(f), (LEAD + TAIL) * OUT)), chirp = chirpAt(OUT), edge = 0.004 * OUT, n = SYMBOL * k;
  let at = LEAD * OUT;
  for (const f of frames) {
    for (let i = 0; i < chirp.length; i++) out[at + i] = 0.7 * chirp[i];
    let t = at + (CHIRP + GAP) * k, symbol = 0;
    for (const block of [f.head, f.body]) {
      const bits = encode(block), count = symbolsFor(block.length), o = order(count * BITS), placed = new Uint8Array(count * BITS); for (let i = 0; i < bits.length; i++) placed[o[i]] = bits[i];
      for (let s = 0; s < count; s++, symbol++, t += n) for (let b = 0; b < BANDS; b++) {
        let tone = 0; for (let i = 0; i < 4; i++) tone = tone * 2 + placed[s * BITS + b * 4 + i];
        const w = 2 * Math.PI * toneHz(symbol, b, tone) / OUT, phase = Math.PI * b * b / BANDS; // phases that keep the tones from peaking together
        for (let i = 0; i < n; i++) out[t + i] += 0.2 * Math.min(1, (i + 1) / edge, (n - i) / edge) * Math.sin(w * i + phase);
      }
    }
    at += size(f);
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-0.95, Math.min(0.95, out[i]));
  return out;
}

// ---------- sound → message ----------
const WAVES = new Map(); // Hz → its waves over WINDOW
function wavesOf(hz) {
  if (!WAVES.has(hz)) { const c = new Float64Array(WINDOW), s = new Float64Array(WINDOW); for (let i = 0; i < WINDOW; i++) { c[i] = Math.cos(2 * Math.PI * hz * i / RATE); s[i] = Math.sin(2 * Math.PI * hz * i / RATE); } WAVES.set(hz, { c, s }); }
  return WAVES.get(hz);
}
// How strong each tone is in `count` symbols from sample `at`, the first being number `symbol` of its frame. → Float64Array [symbol][band][tone]
function strengths(x, at, symbol, count) {
  const out = new Float64Array(count * BANDS * TONES);
  for (let s = 0, k = 0; s < count; s++) for (let b = 0; b < BANDS; b++) for (let t = 0; t < TONES; t++, k++) {
    const { c, s: sn } = wavesOf(toneHz(symbol + s, b, t)), from = at + s * SYMBOL + GUARD; let re = 0, im = 0;
    for (let i = 0; i < WINDOW; i++) { const v = x[from + i] || 0; re += v * c[i]; im += v * sn[i]; }
    out[k] = Math.hypot(re, im);
  }
  return out;
}
const median = (list) => { const l = Float64Array.from(list).sort(); return l[l.length >> 1]; };
// → each coded bit, soft
function softBits(e, symbol, count, coded) {
  // What a tone has to stand out from, for each of the 12 bands: 15 of 16 tones are silent, so the middle one is noise.
  const noise = Array.from({ length: BANDS * 2 }, () => []);
  for (let s = 0, k = 0; s < count; s++) for (let b = 0; b < BANDS; b++) for (let t = 0; t < TONES; t++, k++) noise[2 * b + ((symbol + s) & 1)].push(e[k]);
  const level = noise.map((l) => (l.length ? median(l) + 1e-9 : 1)), places = new Float64Array(count * BITS);
  for (let s = 0; s < count; s++) for (let b = 0; b < BANDS; b++) for (let i = 0; i < 4; i++) {
    let one = 0, zero = 0;
    for (let t = 0; t < TONES; t++) { const v = e[(s * BANDS + b) * TONES + t]; if (t >> (3 - i) & 1) { if (v > one) one = v; } else if (v > zero) zero = v; }
    places[s * BITS + b * 4 + i] = Math.max(-8, Math.min(8, (one - zero) / level[2 * b + ((symbol + s) & 1)]));
  }
  const o = order(count * BITS); return Float64Array.from({ length: coded }, (_, i) => places[o[i]]);
}
function readBlock(x, at, symbol, bytes) { const count = symbolsFor(bytes); return decode(softBits(strengths(x, at, symbol, count), symbol, count, codedBits(bytes)), bytes); }


// ---------- finding the frames ----------
const CHUNK = 32768;
// Where a chirp may start, in time order: its echoes too, so more places than frames. The header's CRC tells which is one.
function chirps(x, fft) {
  const model = chirpAt(RATE), re0 = new Float64Array(CHUNK), im0 = new Float64Array(CHUNK), norm = Math.sqrt(model.reduce((n, v) => n + v * v, 0)), found = [];
  re0.set(model); fft(re0, im0, false);
  const sum = new Float64Array(x.length + 1); for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i] + x[i] * x[i];
  for (let from = 0; from + CHIRP <= x.length; from += CHUNK - CHIRP) {
    const re = new Float64Array(CHUNK), im = new Float64Array(CHUNK); re.set(x.subarray(from, from + CHUNK)); fft(re, im, false);
    for (let k = 0; k < CHUNK; k++) { const a = re[k], b = im[k]; re[k] = a * re0[k] + b * im0[k]; im[k] = b * re0[k] - a * im0[k]; }
    fft(re, im, true);
    const count = Math.min(CHUNK - CHIRP, x.length - from - CHIRP + 1), score = (k) => Math.abs(re[k]) / (norm * Math.sqrt(sum[from + k + CHIRP] - sum[from + k]) + 1e-6);
    for (let k = 0; k < count; k += NEAR) { // the best place of every 10 ms
      let best = k; for (let i = k; i < Math.min(k + NEAR, count); i++) if (score(i) > score(best)) best = i;
      if (score(best) > FAINT) found.push({ at: from + best, score: score(best) });
    }
  }
  return found;
}
const NEAR = 160, FAINT = 0.12;

// x: sound at 16 kHz. → { ok: true, data } or { ok: false, heard (something of a message was there), have, total }
function decodeFast(x, fft) {
  const messages = new Map(); let heard = null, past = 0, tried = 0;
  const found = chirps(x, fft);
  for (let i = 0; i < found.length; i++) {
    if (found[i].at < past) continue;
    // Of the places close together the clearest first: that is where the sound is strongest.
    let end = i; while (end + 1 < found.length && found[end + 1].at - found[i].at < CHIRP / 2) end++;
    let read = null;
    for (const { at } of found.slice(i, end + 1).sort((a, b) => b.score - a.score).slice(0, 4)) { tried++; if ((read = frameAt(x, at))) break; }
    if (!read) { i = end; continue; }
    const { flags, seq, total, body, next } = read; past = next;
    if (!body) { heard ||= { have: 0, total }; continue; }
    const key = `${body.subarray(0, 4).toString('hex')} ${total} ${flags}`, m = messages.get(key) || messages.set(key, new Map()).get(key); m.set(seq, body.subarray(4));
    if (!heard || m.size > heard.have) heard = { have: m.size, total };
    if (m.size < total) continue;
    const data = whole(m, total, flags, body.subarray(0, 4)); if (data) return { ok: true, data, tried };
  }
  return { ok: false, heard: !!heard, ...heard, tried };
}
function frameAt(x, at) {
  const start = at + CHIRP + GAP; if (start + symbolsFor(HEAD) * SYMBOL > x.length) return null;
  const head = readBlock(x, start, 0, HEAD); if (crc16(head.subarray(0, 4)) !== head.readUInt16BE(4) || head[0] >> 4 !== VERSION || head[1] > head[2] || head[3] > MOST) return null;
  const size = head[3] + EXTRA, first = symbolsFor(HEAD), from = start + first * SYMBOL, next = from + symbolsFor(size) * SYMBOL, body = readBlock(x, from, first, size);
  return { flags: head[0] & 15, seq: head[1], total: head[2] + 1, next: Math.min(next, x.length), body: crc32(body.subarray(0, -4)) === body.readUInt32BE(body.length - 4) ? body.subarray(0, -4) : null };
}
function whole(parts, total, flags, id) {
  let data = Buffer.concat(Array.from({ length: total }, (_, i) => parts.get(i)));
  if (flags & 1) try { data = zlib.inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 }); } catch { return null; }
  return idOf(data).equals(id) ? data : null;
}

// Is much of what is loud in the sound made of tones as a message has them? Then it is one that couldn't be read, not speech, and whoever
// writes down speech would make something up. Speech has most of its strength below 850 Hz; of its loud moments up to 1 in 4 look like tones.
function mostlyTones(x, fft) {
  const n = 1024, bin = (hz) => Math.round(hz * n / RATE), powers = [], sum = (l) => l.reduce((a, b) => a + b, 0);
  for (let at = 0; at + n <= x.length; at += n) {
    const re = new Float64Array(n), im = new Float64Array(n); for (let i = 0; i < n; i++) re[i] = x[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)); fft(re, im, false);
    powers.push(Float64Array.from({ length: n / 2 }, (_, k) => (k < bin(300) ? 0 : re[k] ** 2 + im[k] ** 2)));
  }
  if (!powers.length) return false;
  // Without the noise that is there all the time: about what each frequency has in the quietest tenth, which is less than its average.
  const noise = powers[0].map((_, k) => 3 * Float64Array.from(powers, (p) => p[k]).sort()[Math.floor(powers.length / 10)]);
  const parts = powers.map((p) => {
    const q = p.map((v, k) => Math.max(0, v - noise[k])), all = sum(q);
    const two = sum(q.subarray(bin(1550), bin(2850))) > all * 0.75, high = sum(q.subarray(0, bin(850))) < all * 0.1; // audiomodem.py's two tones; the fast format's six
    return { all, tones: two || (high && sum(q.sort().subarray(-40)) > all * 0.6) };
  });
  const top = parts.reduce((m, p) => Math.max(m, p.all), 0), loud = parts.filter((p) => p.all > top * 0.03), tones = loud.filter((p) => p.tones).length;
  return tones * n / RATE > 1 && tones > loud.length * 0.4;
}

module.exports = { RATE, framesOf, encodeFast, decodeFast, mostlyTones };
