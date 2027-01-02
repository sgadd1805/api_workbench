// The Fast speed of text as sound (main/fasttones.js): through a made-up room, as a microphone in it would record it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const am = require('../main/audiomodem.js'), { decodeFast, encodeFast, mostlyTones, RATE } = require('../main/fasttones.js');

function rng(seed) { const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; return Object.assign(next, { normal: () => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next()) }); }
function convolve(x, h) {
  let n = 1; while (n < x.length + h.length) n *= 2; const [a, b, c, d] = Array.from({ length: 4 }, () => new Float64Array(n)); a.set(x); c.set(h); am.fft(a, b, false); am.fft(c, d, false);
  for (let k = 0; k < n; k++) { const re = a[k] * c[k] - b[k] * d[k]; b[k] = a[k] * d[k] + b[k] * c[k]; a[k] = re; } am.fft(a, b, true); return a.slice(0, x.length + h.length);
}
// echo: seconds until the echoes are 60 dB down; over: dB of the echoes over the direct sound; snr: dB; ppm: how much the two clocks differ
function room(x, { echo = 0.4, over = 0, snr = 15, ppm = 80, gain = 0.06 }, r) {
  const h = new Float64Array(echo * am.SR); let energy = 0; for (let i = 150; i < h.length; i++) { h[i] = r.normal() * 10 ** (-3 * i / h.length); energy += h[i] ** 2; }
  for (let i = 0; i < h.length; i++) h[i] *= Math.sqrt(10 ** (over / 10) / energy); h[0] = 1;
  const y = convolve(x, h), step = am.SR / RATE * (1 + ppm * 1e-6), out = new Float64Array(Math.floor((y.length - 4) / step) + RATE), at = Math.floor(RATE * (0.3 + 0.4 * r())); let e = 0;
  for (let i = 0; i * step < y.length - 4; i++) { const k = Math.floor(i * step); out[at + i] = (y[k] + y[k + 1] + y[k + 2]) / 3; e += out[at + i] ** 2; }
  const level = Math.sqrt(e / out.length), noise = level * 10 ** (-snr / 20); return out.map((v) => Math.round((v + noise * r.normal()) * gain / level * 32768) / 32768);
}
const said = Buffer.from('Why does GET /orders time out? Grüße');

test('a sentence takes about two and a half seconds, a quarter of what 100 baud takes at most', () => {
  const x = encodeFast(said); assert.ok(x.length / am.SR < 3, `${x.length / am.SR} s`); assert.ok(x.length * 4 < am.encodeMessage(said, { baud: 100 }).length); assert.ok(x.every((v) => Math.abs(v) <= 0.95));
});

test('it is read in rooms where audiomodem.py\'s format isn\'t: echoes, noise, clocks that differ, too quiet, too loud', () => {
  const r = rng(5), x = encodeFast(said);
  for (const how of [{}, { over: 3, echo: 0.5, snr: 10 }, { over: 6, echo: 0.8, snr: 5 }, { snr: 0 }, { ppm: 300 }, { ppm: -300 }, { gain: 0.001 }, { gain: 0.5 }]) for (let i = 0; i < 3; i++) {
    const got = decodeFast(room(x, how, r), am.fft); assert.ok(got.ok && got.data.equals(said), JSON.stringify(how));
  }
  const old = am.encodeMessage(said, { baud: 200 }), sound = room(old, { over: 3, echo: 0.5, snr: 10 }, r);
  assert.equal(decodeFast(sound, am.fft).ok, false); assert.equal(mostlyTones(sound, am.fft), true, 'known for a message all the same');
});

test('several parts; what one playing lacks, the next brings; nothing else is taken for a message', () => {
  const r = rng(6), long = Buffer.from(Array.from({ length: 400 }, () => Math.floor(r() * 256))), x = encodeFast(long), sound = room(x, {}, r);
  assert.deepEqual(decodeFast(sound, am.fft).data, long);
  const without = (from, to) => { const y = sound.slice(); y.fill(0, from * y.length, to * y.length); return y; }, a = without(0.05, 0.3), b = without(0.6, 0.95);
  const one = decodeFast(a, am.fft); assert.deepEqual([one.ok, one.heard, one.have, one.total], [false, true, 2, 3]);
  const both = new Float64Array(a.length + b.length); both.set(a); both.set(b, a.length); assert.deepEqual(decodeFast(both, am.fft).data, long);
  const hiss = Float64Array.from({ length: RATE * 10 }, () => 0.1 * r.normal()); assert.equal(decodeFast(hiss, am.fft).heard, false); assert.equal(mostlyTones(hiss, am.fft), false); assert.equal(decodeFast(new Float64Array(10), am.fft).ok, false); assert.equal(mostlyTones(new Float64Array(10), am.fft), false);
  // like a voice: 140 Hz and its overtones, in syllables
  const voice = Float64Array.from({ length: RATE * 5 }, (_, i) => (Math.sin(i / 1600) > -0.3 ? 1 : 0.01) * Array.from({ length: 20 }, (_v, k) => Math.sin(2 * Math.PI * 140 * (k + 1) * i / RATE) / (k + 1)).reduce((p, q) => p + q, 0) * 0.1); assert.equal(mostlyTones(voice, am.fft), false);
});

test('WAVs at other rates, and a message too large', () => {
  const x = encodeFast(said); assert.deepEqual({ ...am.decodeWav(am.writeWav(x)) }, { ok: true, data: said, baud: 'fast' });
  const at441 = Float64Array.from({ length: Math.floor(x.length * 0.91875) - 1 }, (_, i) => { const t = i / 0.91875, k = Math.floor(t); return x[k] * (1 - t + k) + x[k + 1] * (t - k); }), wav = Buffer.from(am.writeWav(at441)); wav.writeUInt32LE(44100, 24);
  assert.ok(am.decodeWav(wav).data.equals(said));
  const r = rng(7); assert.throws(() => am.packetCount(Buffer.from(Array.from({ length: 60000 }, () => Math.floor(r() * 256))), 'fast'), /too large to send/);
  assert.deepEqual(am.encodeMessage(Buffer.from('a'), { baud: 'fast' }), encodeFast(Buffer.from('a')));
});
