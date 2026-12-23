// Meeting recordings: the Ogg files, the recordings folder, and when a page may capture sound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { oggWriter, secondsOf } = require('../main/oggopus.js');
const { createMeetings } = require('../main/meetings.js');
const { capture, harden } = require('../main/security.js');
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'meetings-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, 'recordings'); };
// 20 ms of silence as an Opus packet (CELT, full band, mono), then packets long enough to need several pieces
const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);
const packets = (n) => Array(n).fill(SILENCE);

test('Ogg: pages are numbered, hold at most 255 pieces, and give the length', () => {
  const w = oggWriter({ serial: 7 }), big = Buffer.alloc(600, 1);
  const file = Buffer.concat([w.head(), w.add([...Array(100).fill(big), Buffer.alloc(255, 2)]), w.end()]);
  const pages = [];
  for (let at = 0; at < file.length;) {
    assert.equal(file.toString('latin1', at, at + 4), 'OggS');
    const n = file[at + 26], lacing = [...file.subarray(at + 27, at + 27 + n)];
    pages.push({ flags: file[at + 5], granule: Number(file.readBigInt64LE(at + 6)), serial: file.readUInt32LE(at + 14), seq: file.readUInt32LE(at + 18), packets: lacing.filter((x) => x < 255).length });
    at += 27 + n + lacing.reduce((a, b) => a + b, 0);
  }
  assert.deepEqual(pages.map((p) => p.seq), pages.map((_, i) => i));
  assert.deepEqual([pages[0].flags, pages.at(-1).flags, pages.at(-1).granule], [2, 4, 101 * 960]);
  assert.deepEqual(pages.slice(2).map((p) => p.packets), [85, 16, 0]);
  assert.ok(pages.every((p) => p.serial === 7));
  assert.equal(secondsOf(file), (101 * 960 - 312) / 48000);
  assert.equal(secondsOf(Buffer.from('nothing OggS')), 0);
});

test('Ogg: ffmpeg reads the file without complaint', { skip: spawnSync('ffprobe', ['-version']).error ? 'no ffprobe' : false }, (t) => {
  const m = createMeetings({ dir: temp(t) }), { id } = m.start({ tracks: ['me'] });
  for (let i = 0; i < 3; i++) m.write({ id, packets: { me: packets(50) } });
  m.finish();
  const r = spawnSync('ffmpeg', ['-v', 'warning', '-i', m.fileOf(id, 'me'), '-f', 'null', '-'], { encoding: 'utf8' });
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.equal(Math.round(Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', m.fileOf(id, 'me')], { encoding: 'utf8' }))), 3);
});

test('recordings: record, list, rename, read, delete', (t) => {
  const dir = temp(t), m = createMeetings({ dir, now: () => new Date(2026, 0, 2, 3, 4, 5) });
  assert.deepEqual(m.list(), []);
  const { id } = m.start({ title: 'Planning', tracks: ['others', 'mix', 'me', '../x'] });
  assert.match(id, /^20260102-030405-[0-9a-f]{6}$/);
  assert.deepEqual([m.recording(), m.list()], [id, []], 'not listed while it is recorded');
  assert.throws(() => m.remove({ id }), /Stop the recording first/);
  m.write({ id, packets: { mix: packets(100), me: packets(100), others: [] } });
  assert.equal(Math.round(m.finish().seconds), 2);
  assert.equal(m.finish(), null);
  assert.throws(() => m.write({ id, packets: {} }), /has ended/);
  const [x] = m.list();
  assert.deepEqual([x.id, x.title, x.tracks, x.cut], [id, 'Planning', ['mix', 'me', 'others'], false]);
  if (process.platform !== 'win32') assert.deepEqual(['', 'me.ogg', 'info.json'].map((f) => (fs.statSync(path.join(dir, id, f)).mode & 0o777).toString(8)), ['700', '600', '600'], 'only this user can read it');
  m.rename({ id, title: 'Sprint planning' });
  assert.equal(m.list()[0].title, 'Sprint planning');
  assert.equal(m.read({ id, track: 'me' }).bytes.toString('latin1', 0, 4), 'OggS');
  m.remove({ id });
  assert.deepEqual([m.list(), fs.readdirSync(dir)], [[], []]);
});

test('recordings: one the app never finished keeps what was written', (t) => {
  const dir = temp(t), first = createMeetings({ dir }), { id } = first.start({ tracks: ['me'] });
  first.write({ id, packets: { me: packets(150) } });
  const [x] = createMeetings({ dir }).list();
  assert.deepEqual([x.id, Math.round(x.seconds), x.cut], [id, 3, true]);
  first.finish();
});

test('recordings: only its own folders and tracks can be named', (t) => {
  const dir = temp(t), m = createMeetings({ dir });
  fs.mkdirSync(path.join(dir, 'mine'), { recursive: true });
  for (const id of ['..', '../x', 'mine', '', undefined, '20260102-030405-abcdef/..']) for (const f of [() => m.remove({ id }), () => m.rename({ id, title: 'x' }), () => m.read({ id, track: 'me' })]) assert.throws(f, /No such recording/);
  assert.throws(() => m.read({ id: '20260102-030405-abcdef', track: '../info' }), /No such track/);
  assert.throws(() => m.start({ tracks: ['info'] }), /Nothing to record/);
  assert.deepEqual(m.list(), []);
  assert.ok(fs.existsSync(path.join(dir, 'mine')));
});

test('capture: only for the page and the moment Record was pressed in, and never a camera', () => {
  let request; const ses = { setPermissionRequestHandler(f) { request = f; }, setPermissionCheckHandler() {}, setSpellCheckerLanguages() {}, setSpellCheckerEnabled() {} };
  harden({ on() {} }, { defaultSession: ses });
  const page = (id, url = new URL('../index.html', import.meta.url).href) => ({ id, getURL: () => url });
  const ask = (wc, permission, mediaTypes) => { let got; request(wc, permission, (x) => { got = x; }, { mediaTypes }); return got; };
  const all = (wc) => [ask(wc, 'media', ['audio']), ask(wc, 'media', ['audio', 'video']), ask(wc, 'media', ['video']), ask(wc, 'media', []), ask(wc, 'display-capture')];
  const none = [false, false, false, false, false], soon = Date.now() + 5000;
  assert.deepEqual(all(page(1)), none);
  capture.allow({ page: 1, mic: true, computer: true, until: soon });
  assert.deepEqual(all(page(1)), [true, false, false, false, true]);
  assert.deepEqual(all(page(2)), none, 'another window');
  assert.deepEqual(all(page(1, 'https://example.com/')), none, 'a site');
  capture.allow({ page: 1, mic: true, computer: false, until: soon });
  assert.deepEqual(all(page(1)), [true, false, false, false, false]);
  capture.allow({ page: 1, mic: true, computer: true, until: Date.now() - 1 });
  assert.deepEqual(all(page(1)), none, 'too late');
  capture.allow(null);
  assert.deepEqual(all(page(1)), none);
});

test('spellchecker: off where Chromium would download its dictionary from Google', () => {
  const calls = [], real = Object.getOwnPropertyDescriptor(process, 'platform');
  const ses = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setSpellCheckerLanguages: (l) => calls.push(l), setSpellCheckerEnabled: (on) => calls.push(on) };
  try {
    for (const platform of ['win32', 'linux', 'darwin']) { Object.defineProperty(process, 'platform', { ...real, value: platform }); harden({ on() {} }, { defaultSession: ses }); }
  } finally { Object.defineProperty(process, 'platform', real); }
  assert.deepEqual(calls, [[], false, [], false]);
});
