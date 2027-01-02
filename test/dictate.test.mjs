// Speaking to the Claude chat: main/dictate.js listens, whisper.js's hear() writes it down without a file, and the text goes into the message box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const whisper = require('../main/whisper.js');
const { createDictation } = require('../main/dictate.js');
const { listenArgs } = require('../main/audio.js');
const { encodeMessage, SR } = require('../main/audiomodem.js');
const standIn = fileURLToPath(new URL('./fixtures/whisper-stand-in.py', import.meta.url));
const noPython = process.platform === 'win32' || spawnSync('python3', ['-V']).error ? 'no python3' : false;
const tone = (seconds, hz, loud = 8000) => Int16Array.from({ length: seconds * 16000 }, (_, i) => loud * Math.sin((2 * Math.PI * hz * i) / 16000 + 0.1));
const bytes = (pcm) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
const join = (...a) => Int16Array.from(a.flatMap((x) => [...x]));

test('hear: programs get the sound on stdin, and nothing is written', { skip: noPython }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dictate-')), tmp = process.env.TMPDIR, model = path.join(dir, 'm.bin'), work = path.join(dir, 'tmp'); fs.writeFileSync(model, ''); fs.mkdirSync(work);
  process.env.TMPDIR = work; t.after(() => { if (tmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = tmp; delete process.env.STAND_IN_FAIL; fs.rmSync(dir, { recursive: true, force: true }); });
  for (const name of ['writeFileSync', 'appendFileSync', 'createWriteStream', 'writeSync', 'writeFile']) t.mock.method(fs, name, () => { throw new Error('a file was written'); });
  const other = path.join(dir, 'whisper-ctranslate2'); fs.symlinkSync(standIn, other); // its writer fails with a traceback and an error code
  for (const s of [{ kind: 'cpp', program: standIn, model }, { kind: 'python', program: standIn }, { kind: 'python', program: other }]) {
    assert.deepEqual(await whisper.hear(s, bytes(tone(2, 440))), [{ start: 0, end: 1, text: '440 *Hz*' }, { start: 1, end: 2, text: '440 *Hz*' }], s.program);
    assert.ok((await whisper.check(s, { memory: true })).seconds > 0);
  }
  process.env.STAND_IN_FAIL = '1'; await assert.rejects(whisper.hear({ kind: 'cpp', program: standIn, model }, bytes(tone(1, 440))), /ended with code 1\. error: failed to load the model/);
  await assert.rejects(whisper.hear({ kind: 'python', program: standIn }, bytes(tone(1, 440))), /failed to load the model/);
  assert.deepEqual(fs.readdirSync(work), []);
});

test('hear: a server on this computer is posted the sound from memory', async (t) => {
  let got; const server = http.createServer((req, res) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { got = { body: Buffer.concat(parts), length: +req.headers['content-length'] }; res.end('{"text":" Hello there "}'); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const pcm = bytes(tone(1, 440));
  assert.equal((await whisper.hear({ kind: 'server', url: `127.0.0.1:${server.address().port}` }, pcm))[0].text, 'Hello there');
  assert.equal(got.body.length, got.length); assert.ok(got.body.includes(Buffer.concat([whisper.wavHeader(pcm.length), pcm])));
  await assert.rejects(whisper.hear({ kind: 'server', url: 'http://10.0.0.5:8080' }, pcm), /is not this computer/);
});

test('what the programs print, and how they are called', () => {
  assert.deepEqual(whisper.printedSegments('Detected language: English\r\n[00:00:01.000 --> 00:00:02.500]   Hello.\r\n[00:03.000 --> 01:04.500] there\n[00:05.000 --> 00:06.000] \n'), [{ start: 1, end: 2.5, text: 'Hello.' }, { start: 3, end: 64.5, text: 'there' }]);
  assert.deepEqual(whisper.pipedCommandOf({ kind: 'cpp', model: '/m.bin' }), { args: ['-m', '/m.bin', '-f', '-', '-of', 'out', '-l', 'auto', '-np'], block: null });
  assert.deepEqual(whisper.pipedCommandOf({ kind: 'python', program: '/x/python3', model: 'small' }).args, ['-m', 'whisper', '-', '--model', 'small', '--output_dir', '.', '--output_format', 'json']);
  assert.equal(whisper.pipedCommandOf({ kind: 'python', program: '/x/whisper-ctranslate2' }).block, 'pipe:.json');
  const args = (o) => listenArgs({ env: {}, ...o });
  assert.deepEqual(args({ tool: 'ffmpeg', platform: 'win32', device: 'Mic' }).args, ['-hide_banner', '-loglevel', 'error', '-nostats', '-f', 'dshow', '-i', 'audio=Mic', '-ac', '1', '-ar', '16000', '-f', 's16le', '-flush_packets', '1', 'pipe:1'], 'one output, and it is no file');
  assert.equal(args({ tool: 'rec', platform: 'darwin' }).args.at(-1), '-');
});

// ---- listening with a program
function setup({ tool = 'ffmpeg', answer = [{ start: 0, end: 1, text: 'Hello' }, { start: 2, end: 3, text: 'Thank you.' }] } = {}) {
  const out = { levels: [], lost: [], heard: [] };
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: [], kill(s) { this.killed.push(s); setImmediate(() => this.emit('close', null, s)); } });
  child.stdin.on('data', (d) => { if (String(d) === 'q') setImmediate(() => child.emit('close', 0, null)); });
  const d = createDictation({ platform: 'linux', find: async () => ({ tool: { name: tool, file: tool }, device: '' }), spawn: (...a) => { out.spawned = a; return child; }, onLevel: (l) => out.levels.push(l), onLost: (e) => out.lost.push(e),
    whisper: { hear: async (s, pcm, { signal }) => { out.heard.push(pcm); if (answer === 'wait') await new Promise((_r, no) => signal.addEventListener('abort', () => no(new Error('Stopped')))); return answer; } } });
  return { ...out, out, child, d };
}

test('listening: starts with the first sound, gives all of it to Whisper, leaves out what it made up in silence', async () => {
  const { d, child, out } = setup(), pcm = bytes(join(tone(1, 440), new Int16Array(32000)));
  const started = d.start({}); await new Promise((r) => setImmediate(r)); child.stdout.write(pcm.subarray(0, 1001)); await started;
  child.stdout.write(pcm.subarray(1001)); await new Promise((r) => setImmediate(r));
  assert.ok(out.levels.length > 10);
  await assert.rejects(d.start({}), /Already listening/);
  assert.deepEqual(await d.hear({ settings: {} }), { text: 'Hello' }); assert.ok(out.heard[0].equals(pcm)); assert.deepEqual(out.lost, []); assert.equal(d.busy(), false);
  await assert.rejects(d.hear({ settings: {} }), /Not listening/);
});

test('listening: the page\'s own sound; silence isn\'t given to Whisper', async () => {
  const { d, out } = setup();
  assert.deepEqual(await d.hear({ settings: {}, pcm: new Int16Array(16000) }), { text: '' }); assert.equal(out.heard.length, 0);
  assert.deepEqual(await d.hear({ settings: {}, pcm: tone(1, 440) }), { text: 'Hello' });
});

test('listening: cancelled, cut off, or without a microphone', async () => {
  let s = setup({ answer: 'wait' }); const hearing = s.d.hear({ settings: {}, pcm: tone(1, 440) }); await new Promise((r) => setImmediate(r)); s.d.cancel(); await assert.rejects(hearing, /Stopped/); assert.equal(s.d.busy(), false);
  s = setup({ tool: 'rec' }); let started = s.d.start({}); await new Promise((r) => setImmediate(r)); s.child.stdout.write(Buffer.alloc(10)); await started; s.d.cancel(); assert.deepEqual(s.child.killed, ['SIGKILL']); await new Promise((r) => setImmediate(r)); assert.deepEqual(s.out.lost, []);
  s = setup(); started = s.d.start({}); await new Promise((r) => setImmediate(r)); s.child.stdout.write(Buffer.alloc(10)); await started; s.child.stderr.write('device was unplugged'); await new Promise((r) => setImmediate(r)); s.child.emit('close', 1, null); await new Promise((r) => setImmediate(r)); assert.deepEqual(s.out.lost, ['The microphone could not be used: device was unplugged.']); assert.equal(s.d.busy(), false);
  s = setup(); started = s.d.start({}); await new Promise((r) => setImmediate(r)); s.child.stderr.write('no such device'); await new Promise((r) => setImmediate(r)); s.child.emit('close', 1, null); await assert.rejects(started, /no such device/); assert.deepEqual(s.out.lost, []);
});

test('an encoded message is decoded, at any speed, with or without a Whisper', async () => {
  const at16k = (text, baud) => { const x = encodeMessage(Buffer.from(text), { baud }), out = new Int16Array(Math.floor(x.length / 3) + 16000); for (let i = 0; i * 3 + 2 < x.length; i++) out[i + 8000] = ((x[i * 3] + x[i * 3 + 1] + x[i * 3 + 2]) / 3) * 12000; return out; };
  assert.equal(SR, 48000); const { d, out } = setup(), said = 'Why does GET /orders time out? Grüße', pcm = at16k(said, 200);
  assert.deepEqual(await d.hear({ pcm }), { text: said, encoded: true });
  assert.deepEqual(await d.hear({ settings: {}, pcm: new Int16Array(16000), raw: pcm }), { text: said, encoded: true }, 'the clean-up for speech took the tones out'); assert.equal(out.heard.length, 0);
  assert.deepEqual(await d.hear({ pcm: tone(1, 440) }), { text: '' });
  const long = at16k(Array.from({ length: 40 }, (_, i) => i * 7919).join(' '), 400); await assert.rejects(d.hear({ settings: {}, pcm: long.subarray(0, long.length * 0.7) }), /encoded message was heard, but not all of it\. Missing packets/);
  assert.deepEqual(await d.hear({ settings: {}, pcm: at16k(said, 'fast') }), { text: said, encoded: true }); const cut = at16k(said, 'fast'); await assert.rejects(d.hear({ settings: {}, pcm: cut.subarray(0, 8000 + 16000 * 1.6) }), /encoded message was heard, but not all of it\. It didn't arrive whole\. Play it again, louder/);
  const unreadable = at16k(said, 100).subarray(8000 + 16000 * 0.6); for (let i = 0; i < unreadable.length; i++) unreadable[i] = unreadable[i] * (i % 800 < 500); // no chirp is whole
  await assert.rejects(d.hear({ settings: {}, pcm: unreadable }), /sounded like an encoded message, but it could not be read/); assert.equal(out.heard.length, 0, 'Whisper would make up words');
  const stopping = d.hear({ pcm }); d.cancel(); await assert.rejects(stopping, /Stopped/); assert.equal(d.busy(), false);
});
