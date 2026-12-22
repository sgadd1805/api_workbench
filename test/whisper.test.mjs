// Speech to text: only this computer's own addresses, how Whisper is called, and the transcript it gives.
// A stand-in takes the place of Whisper itself (fixtures/whisper-stand-in.py).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const whisper = require('../main/whisper.js');
const { createTranscripts, markdown, turns } = require('../main/transcript.js');
const { createMeetings } = require('../main/meetings.js');
const { oggWriter, packetsOf } = require('../main/oggopus.js');
globalThis.window = { electronAPI: { storageSet() {} } };
const { linesOf } = await import('../renderer/app/views/transcripts.js');
const { lastSamples } = await import('../renderer/app/transcribe.js');
const standIn = fileURLToPath(new URL('./fixtures/whisper-stand-in.py', import.meta.url));
const noPython = process.platform === 'win32' || spawnSync('python3', ['-V']).error ? 'no python3' : false;
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const tone = (seconds, hz, loud = 8000) => Int16Array.from({ length: seconds * 16000 }, (_, i) => loud * Math.sin((2 * Math.PI * hz * i) / 16000 + 0.1));
const wavOf = (dir, pcm) => { const f = path.join(dir, 'a.wav'), b = Buffer.from(pcm.buffer); fs.writeFileSync(f, Buffer.concat([whisper.wavHeader(b.length), b])); return f; };

test('server: only this computer\'s own addresses', () => {
  for (const [a, b] of [['127.0.0.1:8080', 'http://127.0.0.1:8080/inference'], ['http://localhost:9000/v1/audio/transcriptions', 'http://localhost:9000/v1/audio/transcriptions'], ['http://[::1]:8080', 'http://[::1]:8080/inference'], ['http://127.9.9.9/', 'http://127.9.9.9/inference']]) assert.equal(whisper.localUrl(a).href, b);
  for (const bad of ['http://192.168.1.4:8080', 'https://api.openai.com/v1/audio/transcriptions', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://localhost@example.com', 'http://0.0.0.0:80', 'http://[::ffff:8.8.8.8]', 'http://my-pc:8080']) assert.throws(() => whisper.localUrl(bad), /is not this computer/, bad);
  for (const bad of ['', 'ftp://127.0.0.1', 'file:///etc/passwd']) assert.throws(() => whisper.localUrl(bad));
});

test('server: a name that leads elsewhere is refused while connecting', async (t) => {
  const dns = require('dns'), real = dns.lookup; t.after(() => { dns.lookup = real; });
  const ask = (found, all) => new Promise((r) => { dns.lookup = (_n, _o, cb) => cb(null, found); whisper.localLookup('localhost', { all }, (err, a) => r(err ? err.message : a)); });
  assert.equal(await ask([{ address: '10.0.0.5', family: 4 }], true), 'localhost is not this computer');
  assert.deepEqual(await ask([{ address: '10.0.0.5', family: 4 }, { address: '127.0.0.1', family: 4 }], true), [{ address: '127.0.0.1', family: 4 }]);
  assert.equal(await ask([{ address: '::1', family: 6 }], false), '::1');
});

test('server: the WAV is posted, a redirect isn\'t followed, errors are told', async (t) => {
  let got = null, answer = (res) => res.end(JSON.stringify({ segments: [{ start: 0, end: 1.5, text: ' Hello\n there ' }, { start: 2, end: 3, text: ' ' }] }));
  const server = http.createServer((req, res) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { got = { url: req.url, body: Buffer.concat(parts), length: +req.headers['content-length'] }; answer(res); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const wav = wavOf(temp(t), tone(1, 440)), url = `http://localhost:${server.address().port}`;
  assert.deepEqual(await whisper.run({ kind: 'server', url }, wav), [{ start: 0, end: 1.5, text: 'Hello there' }]);
  assert.equal(got.url, '/inference');
  assert.equal(got.body.length, got.length);
  assert.ok(got.body.includes(fs.readFileSync(wav)));
  assert.match(got.body.toString('latin1'), /name="response_format"\r\n\r\nverbose_json\r\n[^]*name="language"\r\n\r\nauto\r\n/);
  await whisper.run({ kind: 'server', url: `${url}/v1/audio/transcriptions`, model: 'small' }, wav);
  assert.match(got.body.toString('latin1'), /name="model"\r\n\r\nsmall\r\n/);
  assert.doesNotMatch(got.body.toString('latin1'), /name="language"/);
  answer = (res) => { res.writeHead(307, { location: 'http://example.com/' }); res.end(); };
  await assert.rejects(whisper.run({ kind: 'server', url }, wav), /answered 307/);
  answer = (res) => { res.statusCode = 400; res.end('{"error":"no model"}'); };
  await assert.rejects(whisper.run({ kind: 'server', url }, wav), /answered 400: no model/);
  await assert.rejects(whisper.run({ kind: 'server', url: 'http://127.0.0.1:1' }, wav), /No server answers/);
});

test('program: how whisper.cpp and the Python command are called', () => {
  assert.deepEqual(whisper.commandOf({ kind: 'cpp', program: '/x/whisper-cli', model: '/m.bin' }, '/w/me.wav', '/w').args, ['-m', '/m.bin', '-f', '/w/me.wav', '-l', 'auto', '-oj', '-of', path.join('/w', 'out'), '-np']);
  assert.deepEqual(whisper.commandOf({ kind: 'python', program: '/x/whisper', model: 'small', language: 'en' }, '/w/me.wav', '/w'), { args: ['/w/me.wav', '--model', 'small', '--output_dir', '/w', '--output_format', 'json', '--language', 'en'], out: path.join('/w', 'me.json') });
  for (const p of ['/usr/bin/python3', '/usr/bin/python3.12', 'py']) assert.deepEqual(whisper.commandOf({ kind: 'python', program: p }, '/w/a.wav', '/w').args.slice(0, 3), ['-m', 'whisper', '/w/a.wav']);
  assert.equal(whisper.lastTime('[00:00:00.000 --> 00:00:04.500]  a\n[01:02:03.000 --> 01:02:05.250]  b'), 3725.25);
  assert.equal(whisper.lastTime('[00:00.000 --> 01:04.500] a'), 64.5);
  assert.throws(() => whisper.segmentsOf({ error: { message: 'bad file' } }), /bad file/);
});

test('program: runs, reports how far it is, says what went wrong, stops', { skip: noPython }, async (t) => {
  const dir = temp(t), wav = wavOf(dir, tone(3, 440)), model = path.join(dir, 'm.bin'), seen = []; fs.writeFileSync(model, '');
  const cpp = { kind: 'cpp', program: standIn, model };
  assert.deepEqual((await whisper.run(cpp, wav, { on: (s) => seen.push(s) })).map((s) => s.text), ['440 *Hz*', '440 *Hz*', '440 *Hz*']);
  assert.equal(seen.at(-1), 3);
  assert.equal((await whisper.run({ kind: 'python', program: standIn }, wav)).length, 3);
  assert.ok((await whisper.check(cpp)).seconds > 0);
  await assert.rejects(whisper.run({ ...cpp, model: '' }, wav), /Choose a model file/);
  await assert.rejects(whisper.run({ ...cpp, model: '/nowhere.bin' }, wav), /model file is not there/);
  await assert.rejects(whisper.run({ ...cpp, program: '/nowhere/whisper-cli' }, wav), /was not found/);
  t.after(() => { delete process.env.STAND_IN_FAIL; delete process.env.STAND_IN_SLOW; });
  process.env.STAND_IN_FAIL = '1'; await assert.rejects(whisper.run(cpp, wav), /ended with code 1\. error: failed to load the model/); delete process.env.STAND_IN_FAIL;
  process.env.STAND_IN_SLOW = '20';
  const stop = new AbortController(), began = Date.now(); setTimeout(() => stop.abort(), 400);
  await assert.rejects(whisper.run(cpp, wav, { signal: stop.signal }), /^Error: Stopped$/);
  assert.ok(Date.now() - began < 5000);
});

test('Ogg: packets come back as they went in, also from a file that was cut off', () => {
  const list = [3, 254, 255, 256, 700, 0, 12].map((n, i) => Buffer.alloc(n, i + 1)), w = oggWriter({ serial: 3 });
  const whole = Buffer.concat([w.head(), w.add(list.slice(0, 4)), w.add(list.slice(4)), w.end()]);
  assert.deepEqual(packetsOf(whole), list);
  assert.deepEqual(packetsOf(whole.subarray(0, whole.length - 35)), list.slice(0, 6));
  assert.deepEqual(packetsOf(Buffer.alloc(0)), []);
});

test('parts: the wanted samples are the last ones, whatever the decoder adds or drops', () => {
  assert.deepEqual([...lastSamples(Float32Array.of(9, 0, 0.5, -1), 3)], [0, 16383, -32767]);
  assert.deepEqual([...lastSamples(Float32Array.of(1), 3)], [0, 0, 32767]);
});

test('transcript: both tracks, in order, without what was made up in silence', { skip: noPython }, async (t) => {
  const meetings = createMeetings({ dir: path.join(temp(t), 'recordings') }), { id } = meetings.start({ title: 'Plan *B*', tracks: ['mix', 'me', 'others'] });
  const silence = Array(200).fill(Buffer.from([0xf8, 0xff, 0xfe])); // 4 s
  meetings.write({ id, packets: { mix: silence, me: silence, others: silence } });
  assert.throws(() => createTranscripts({ meetings, whisper }).begin({ id }), /Stop the recording first/);
  meetings.finish();
  const steps = [], texts = createTranscripts({ meetings, whisper, progress: (p) => steps.push(p.done) }), model = path.join(meetings.folderOf(id), '..', 'ggml-small.bin'); fs.writeFileSync(model, '');
  assert.deepEqual(texts.begin({ id }), { tracks: { me: 1, others: 1 } });
  assert.throws(() => texts.begin({ id }), /Another recording/);
  assert.equal(texts.part({ id, track: 'me', n: 0 }).samples, 4 * 16000);
  const join = (...a) => Int16Array.from(a.flatMap((x) => [...x]));
  texts.sound({ id, track: 'me', n: 0, pcm: join(tone(1, 440), new Int16Array(3 * 16000)) });
  assert.throws(() => texts.sound({ id, track: 'others', n: 1, pcm: new Int16Array(1) }), /part is missing/);
  texts.sound({ id, track: 'others', n: 0, pcm: join(new Int16Array(2 * 16000), tone(2, 200)) });
  const { path: file } = await texts.write({ id, settings: { kind: 'cpp', program: standIn, model } });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^# Plan \\\*B\\\*\n\n.*0:03 long\. Written down on this computer by Whisper \(ggml-small\)/);
  assert.deepEqual(linesOf(text), [{ who: 'Me', at: '0:00', seconds: 0, text: '440 *Hz*' }, { who: 'Others', at: '0:02', seconds: 2, text: '200 *Hz* 200 *Hz*' }]);
  assert.deepEqual(fs.readdirSync(meetings.folderOf(id)).sort(), ['info.json', 'me.ogg', 'mix.ogg', 'others.ogg', 'transcript.md'], 'the WAVs are gone');
  assert.equal(steps.at(-1), 1);
  assert.equal(meetings.list()[0].transcript, true);
  texts.begin({ id }); texts.end(id);
  assert.throws(() => texts.part({ id, track: 'me', n: 0 }), /Stopped/);
  assert.equal(fs.existsSync(path.join(meetings.folderOf(id), 'work')), false);
});

test('transcript: one person\'s sentences together, up to a minute', () => {
  const s = (start, end, text) => ({ start, end, text });
  assert.deepEqual(turns({ me: [s(0, 2, 'a'), s(3, 4, 'b'), s(10, 11, 'd')], others: [s(5, 6, 'c')] }).map((x) => `${x.who} ${x.text}`), ['me a b', 'others c', 'me d']);
  assert.equal(turns({ mix: Array.from({ length: 30 }, (_, i) => s(i * 5, i * 5 + 5, 'x')) }).length, 3);
  assert.deepEqual(linesOf(markdown({ title: '', started: 0, seconds: 4000, tracks: { mix: [s(3725, 3726, '# not a heading [x](y)')] } })), [{ who: '', at: '1:02:05', seconds: 3725, text: '# not a heading [x](y)' }]);
  assert.match(markdown({ title: 'x', started: 0, seconds: 1, tracks: { me: [] } }), /Nothing was said/);
});
