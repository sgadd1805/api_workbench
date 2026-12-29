// Audio page backend (main/audio.js) with a fake Electron dialog / shell and fake ffmpeg, rec and players: finding
// the tool and its command line, a recording's start, stop and failure, playing and saving text as sound, and
// decoding (in the real worker thread).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAudio, findExecutable, findTool, recordArgs, parseDshowAudio } = require('../main/audio.js');
const am = require('../main/audiomodem.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aw-audio-'));
const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn()); };
const saveWav = (file, data, baud = 400) => fs.writeFileSync(file, am.writeWav(am.encodeMessage(Buffer.from(data), { baud })));

// Electron's dialog and shell: answers set per test, calls recorded.
function fakeElectron() {
  const calls = { save: [], open: [], box: [], openPath: [], reveal: [] };
  const answers = { save: null, open: null, box: 1 };
  const dialog = {
    async showSaveDialog(o) { calls.save.push(o); return answers.save ? { canceled: false, filePath: answers.save } : { canceled: true }; },
    async showOpenDialog(o) { calls.open.push(o); return answers.open ? { canceled: false, filePaths: [answers.open] } : { canceled: true, filePaths: [] }; },
    async showMessageBox(o) { calls.box.push(o); return { response: answers.box }; },
  };
  const shell = { async openPath(p) { calls.openPath.push(p); return ''; }, showItemInFolder(p) { calls.reveal.push(p); } };
  return { dialog, shell, calls, answers };
}

// A child process that does nothing until told how to end. A recorder's finish(bytes) writes its file and exits 0;
// a player keeps the WAV it was given (as it was while playing).
function fakeSpawn() {
  const spawned = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { written: [], end(d) { this.written.push(d); } });
    child.killed = [];
    child.kill = (sig) => { child.killed.push(sig || 'SIGTERM'); };
    Object.assign(child, { file, args, options, out: args[args.length - 1] });
    const wavArg = args.find((a) => /\.wav/.test(a));
    const wavPath = /'(.*)'/.exec(wavArg || '')?.[1]?.replace(/''/g, "'") || wavArg;
    child.wav = wavPath && fs.existsSync(wavPath) ? { path: wavPath, bytes: fs.readFileSync(wavPath) } : null;
    child.finish = (bytes = 1000, code = 0) => { if (bytes) fs.writeFileSync(child.out, Buffer.alloc(bytes)); child.emit('exit', code, null); };
    spawned.push(child);
    return child;
  };
  return { spawn, spawned };
}

const running = []; // recordings a test left going: ended after it
afterEach(async () => {
  for (const { audio, spawned } of running.splice(0)) {
    const done = audio.recording() ? audio.stopRecording() : null;
    for (const c of spawned) c.emit('exit', 0, null);
    await done;
  }
});

function setup({ platform = 'darwin', tool = { name: 'ffmpeg', file: '/opt/homebrew/bin/ffmpeg' }, players = ['afplay'], execFile } = {}) {
  const el = fakeElectron();
  const dir = tmp();
  el.answers.save = path.join(dir, 'take.wav');
  const { spawn, spawned } = fakeSpawn();
  const ended = [], levels = [];
  const audio = createAudio({ dialog: el.dialog, shell: el.shell, spawn, execFile, platform, env: { PATH: '/usr/bin' },
    findTool: () => tool, findExecutable: (name) => (players.includes(name) ? `/bin/${name}` : null), onEnded: (r) => ended.push(r), onLevel: (l) => levels.push(l) });
  running.push({ audio, spawned });
  return { ...el, dir, spawned, audio, ended, levels };
}

// ---- finding the tool and its command line

test('findExecutable looks on PATH, then where package managers install, and only at executable files', () => {
  const a = tmp(), b = tmp();
  fs.writeFileSync(path.join(a, 'ffmpeg'), '');
  fs.chmodSync(path.join(a, 'ffmpeg'), 0o644);
  fs.writeFileSync(path.join(b, 'ffmpeg'), '');
  fs.chmodSync(path.join(b, 'ffmpeg'), 0o755);
  if (process.platform !== 'win32') assert.equal(findExecutable('ffmpeg', { env: { PATH: `${a}:${b}` }, platform: 'linux' }), path.join(b, 'ffmpeg'), 'not the one that can\'t run');
  assert.equal(findExecutable('nope-not-a-program', { env: { PATH: `${a}:${b}` }, platform: 'linux' }), null);
  const seen = [];
  findExecutable('ffmpeg', { env: { PATH: '/x' }, platform: 'darwin', isFile: (f) => { seen.push(f); return false; } });
  assert.deepEqual(seen, ['/x/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/local/bin/ffmpeg']);
  const win = [];
  findExecutable('ffmpeg', { env: { Path: 'C:\\ff\\bin;C:\\Windows' }, platform: 'win32', isFile: (f) => { win.push(f); return false; } });
  assert.deepEqual(win, ['C:\\ff\\bin\\ffmpeg.exe', 'C:\\Windows\\ffmpeg.exe']);
});

test('findTool prefers ffmpeg, falls back to rec, and never uses rec on Windows', () => {
  const only = (...names) => (f) => names.includes(path.basename(f).replace(/\.exe$/, ''));
  assert.equal(findTool({ env: { PATH: '/bin' }, platform: 'linux', isFile: only('ffmpeg', 'rec') }).name, 'ffmpeg');
  assert.deepEqual(findTool({ env: { PATH: '/bin' }, platform: 'linux', isFile: only('rec') }), { name: 'rec', file: '/bin/rec' });
  assert.equal(findTool({ env: { Path: 'C:\\bin' }, platform: 'win32', isFile: only('rec') }), null);
  assert.equal(findTool({ env: { PATH: '/bin' }, platform: 'darwin', isFile: only() }), null);
});

test('recordArgs: the default microphone, or the one set, on each platform', () => {
  const ff = (platform, device) => recordArgs({ tool: 'ffmpeg', platform, device, out: 'o.wav' }).args;
  assert.deepEqual(ff('darwin'), ['-hide_banner', '-loglevel', 'error', '-nostats', '-y', '-f', 'avfoundation', '-i', ':default',
    '-ac', '1', '-ar', '16000', '-f', 's16le', '-flush_packets', '1', 'pipe:1', // the wave's
    '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', 'o.wav'], 'mono 48 kHz 16-bit: what Decode reads');
  assert.deepEqual(recordArgs({ tool: 'ffmpeg', platform: 'darwin', out: 'o.m4a' }).args.slice(18), ['-ac', '1', '-ar', '48000', 'o.m4a']);
  assert.deepEqual(ff('darwin', 'MacBook Air Microphone').slice(5, 9), ['-f', 'avfoundation', '-i', ':MacBook Air Microphone']);
  assert.deepEqual(ff('linux').slice(5, 9), ['-f', 'pulse', '-i', 'default']);
  assert.deepEqual(ff('win32', 'Microphone (USB)').slice(5, 9), ['-f', 'dshow', '-i', 'audio=Microphone (USB)']);
  const rec = recordArgs({ tool: 'rec', platform: 'linux', device: 'hw:1', out: 'o.wav', env: { PATH: '/bin' } });
  assert.deepEqual(rec, { args: ['-q', '-c', '1', '-r', '48000', '-b', '16', 'o.wav'], env: { PULSE_LATENCY_MSEC: '80', PATH: '/bin', AUDIODEV: 'hw:1' } });
});

test('parseDshowAudio reads the microphones from both of ffmpeg\'s listing formats', () => {
  const recent = '[dshow @ 0] "HD Webcam" (video)\n[dshow @ 0]   Alternative name "@device_pnp"\n[dshow @ 0] "Microphone (Realtek(R) Audio)" (audio)\n[dshow @ 0] "Headset (USB)" (audio)';
  assert.deepEqual(parseDshowAudio(recent), ['Microphone (Realtek(R) Audio)', 'Headset (USB)']);
  const older = '[dshow @ 0] DirectShow video devices\n[dshow @ 0]  "HD Webcam"\n[dshow @ 0] DirectShow audio devices\n[dshow @ 0]  "Microphone (Realtek(R) Audio)"';
  assert.deepEqual(parseDshowAudio(older), ['Microphone (Realtek(R) Audio)']);
  assert.deepEqual(parseDshowAudio('dummy: Immediate exit requested'), []);
});

// ---- recording

test('a recording: ffmpeg into the chosen file, stopped with q, then saved and reported to the page', async () => {
  const { calls, dir, spawned, audio, ended } = setup();
  const r = await audio.startRecording({ device: '', defaultDir: dir });
  assert.deepEqual([r.ok, r.file, r.tool], [true, path.join(dir, 'take.wav'), 'ffmpeg']);
  assert.match(calls.save[0].defaultPath, new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\\\/]recording-\\d{4}-\\d\\d-\\d\\d-\\d{6}\\.wav$`), 'in the folder given (the project\'s code folder)');
  assert.deepEqual(calls.save[0].filters, [{ name: 'WAV audio', extensions: ['wav'] }]);
  const child = spawned[0];
  assert.equal(child.file, '/opt/homebrew/bin/ffmpeg');
  assert.equal(child.out, path.join(dir, 'take.wav'));
  assert.deepEqual(child.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(audio.status().recording.file, path.join(dir, 'take.wav'));

  assert.deepEqual(await audio.startRecording({}), { ok: false, error: 'Already recording' });
  assert.equal(spawned.length, 1);

  const stopped = audio.stopRecording();
  assert.deepEqual(child.stdin.written, ['q'], 'ffmpeg is asked to finish its file');
  assert.equal(audio.status().recording.stopping, true);
  child.finish(5000);
  const done = await stopped;
  assert.deepEqual(done, { ok: true, file: path.join(dir, 'take.wav'), seconds: 0, wav: true });
  assert.deepEqual(ended, [done], 'the page hears of it');
  assert.equal(audio.status().recording, null);
  assert.deepEqual(await audio.stopRecording(), { ok: false, error: 'Not recording' });

  // The saved file can be opened and revealed; other files can't.
  assert.deepEqual(await audio.open(done.file), { ok: true });
  assert.deepEqual(audio.reveal(done.file), { ok: true });
  assert.deepEqual([calls.openPath, calls.reveal], [[done.file], [done.file]]);
  assert.equal((await audio.open('/etc/passwd')).ok, false);
  assert.equal(audio.reveal('/Applications/Calculator.app').ok, false);
  assert.equal(calls.openPath.length, 1);
});

test('a home folder when no folder is given, or the one given is gone', async () => {
  const { calls, audio } = setup();
  calls.save.length = 0;
  const el = audio;
  await el.startRecording({ defaultDir: '/no/such/folder' });
  assert.equal(path.dirname(calls.save[0].defaultPath), os.homedir());
});

test('a name without an extension is saved as .wav, asking before replacing one that exists', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'memo.wav'), 'keep me');
  const { answers, calls, spawned, audio } = setup();
  answers.save = path.join(dir, 'memo');
  answers.box = 1; // Cancel
  assert.deepEqual(await audio.startRecording({}), { canceled: true });
  assert.equal(spawned.length, 0, 'not recorded over without a yes');
  assert.match(calls.box[0].message, /^memo\.wav already exists\. Replace it\?$/);
  answers.box = 0; // Replace
  await audio.startRecording({});
  assert.equal(spawned[0].out, path.join(dir, 'memo.wav'));
});

test('cancelling the save dialog records nothing', async () => {
  const { answers, spawned, audio, ended } = setup();
  answers.save = null;
  assert.deepEqual(await audio.startRecording({}), { canceled: true });
  assert.equal(spawned.length, 0);
  assert.deepEqual(ended, []);
});

test('the microphone set is used', async () => {
  const { spawned, audio } = setup();
  await audio.startRecording({ device: '  1 ' });
  assert.ok(spawned[0].args.includes(':1'));
});

test('while it records, how loud it is: from ffmpeg\'s stdout, and from the WAV that sox is writing', async () => {
  const samples = (n, v) => { const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(i % 2 ? -v : v, i * 2); return b; };
  const ff = setup();
  assert.equal((await ff.audio.startRecording({})).wave, true);
  const sound = Buffer.concat([samples(1280, 16384), samples(1280, 0), samples(1280, 32767), samples(100, 5)]); // 80 ms each at 16 kHz
  for (let at = 0; at < sound.length; at += 333) ff.spawned[0].stdout.emit('data', sound.subarray(at, at + 333)); // pieces that cut samples in two
  assert.deepEqual(ff.levels.map((l) => l.toFixed(2)), ['0.50', '0.00', '1.00']);
  ff.audio.stopRecording();
  ff.spawned[0].stdout.emit('data', sound);
  assert.equal(ff.levels.length, 3, 'nothing after Stop');

  const sox = setup({ platform: 'linux', tool: { name: 'rec', file: '/usr/bin/rec' } });
  await sox.audio.startRecording({});
  const { out } = sox.spawned[0];
  fs.writeFileSync(out, Buffer.alloc(44, 255)); // the header isn't sound
  fs.appendFileSync(out, samples(3840, 8192)); // 80 ms at 48 kHz
  await until(() => sox.levels.length === 1);
  fs.appendFileSync(out, samples(3840, 16384));
  await until(() => sox.levels.length === 2);
  assert.deepEqual(sox.levels, [0.25, 0.5]);
});

test('sox\'s rec is stopped with SIGINT, and killed if it doesn\'t finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { spawned, audio } = setup({ platform: 'linux', tool: { name: 'rec', file: '/usr/bin/rec' } });
  await audio.startRecording({});
  assert.deepEqual(spawned[0].args.slice(0, 1), ['-q']);
  audio.stopRecording();
  assert.deepEqual(spawned[0].killed, ['SIGINT']);
  t.mock.timers.tick(5000);
  assert.deepEqual(spawned[0].killed, ['SIGINT', 'SIGKILL']);
});

test('a tool that fails at once: its error and where to allow the microphone, sent to the page', async () => {
  const { spawned, audio, ended } = setup();
  await audio.startRecording({});
  spawned[0].stderr.emit('data', Buffer.from('[AVFoundation indev @ 0x1] Failed to create AV capture input device\n:default: Input/output error\n'));
  spawned[0].finish(0, 1);
  assert.equal(ended.length, 1);
  assert.equal(ended[0].ok, false);
  assert.match(ended[0].error, /couldn't be saved: :default: Input\/output error\./);
  assert.match(ended[0].error, /Privacy & Security → Microphone/);
  assert.equal(audio.recording(), false);
});

test('a tool that can\'t be started says so, once', async () => {
  const { spawned, audio, ended } = setup({ platform: 'linux' });
  await audio.startRecording({});
  spawned[0].emit('error', new Error('spawn ffmpeg EACCES'));
  spawned[0].emit('exit', null, null);
  assert.deepEqual(ended.map((r) => r.error), ['The recording couldn\'t be saved: spawn ffmpeg EACCES.']);
});

test('a tool that throws as it starts: the start result says so, and the page is not told twice', async () => {
  const el = fakeElectron();
  el.answers.save = path.join(tmp(), 'take.wav');
  const ended = [];
  const audio = createAudio({ dialog: el.dialog, shell: el.shell, platform: 'linux', findTool: () => ({ name: 'ffmpeg', file: '/x/ffmpeg' }),
    spawn: () => { throw new Error('spawn EPERM'); }, onEnded: (r) => ended.push(r) });
  assert.deepEqual(await audio.startRecording({}), { ok: false, error: 'The recording couldn\'t be saved: spawn EPERM.' });
  assert.deepEqual(ended, []);
  assert.equal(audio.recording(), false);
  const played = createAudio({ dialog: el.dialog, shell: el.shell, platform: 'darwin', findExecutable: () => '/usr/bin/afplay',
    spawn: () => { throw new Error('spawn EPERM'); } });
  assert.deepEqual(await played.play({ text: 'hi', baud: 400 }), { ok: false, error: 'Couldn\'t play the message: spawn EPERM.' });
});

test('no ffmpeg or sox: says how to install it, with no save dialog', async () => {
  const mac = setup({ tool: null });
  const r = await mac.audio.startRecording({});
  assert.equal(r.ok, false);
  assert.match(r.error, /needs ffmpeg \(or sox\)/);
  assert.equal(r.install, 'brew install ffmpeg');
  assert.equal(mac.calls.save.length, 0);
  assert.deepEqual(mac.audio.status().recorder, null);
  const win = setup({ platform: 'win32', tool: null });
  const w = await win.audio.startRecording({});
  assert.match(w.error, /^Recording audio needs ffmpeg, which wasn't found/);
  assert.equal(w.install, 'winget install ffmpeg');
});

test('Windows: the first microphone ffmpeg lists, or an error when there is none', async () => {
  const listing = (text) => (_f, _a, _o, cb) => cb(null, '', text);
  const tool = { name: 'ffmpeg', file: 'C:\\ffmpeg\\bin\\ffmpeg.exe' };
  const found = setup({ platform: 'win32', tool, execFile: listing('[dshow @ 0] "Microphone (USB)" (audio)') });
  await found.audio.startRecording({});
  assert.ok(found.spawned[0].args.includes('audio=Microphone (USB)'));
  const none = setup({ platform: 'win32', tool, execFile: listing('') });
  assert.deepEqual(await none.audio.startRecording({}), { ok: false, error: 'ffmpeg found no microphone to record from.' });
});

test('quitting while recording finishes the file first', async () => {
  const { spawned, audio } = setup();
  await audio.startRecording({});
  const finishing = audio.shutdown();
  assert.ok(finishing, 'quitting waits for it');
  assert.deepEqual(spawned[0].stdin.written, ['q']);
  spawned[0].finish();
  assert.equal((await finishing).ok, true);
  assert.equal(audio.shutdown(), null, 'nothing to wait for');
});

// ---- text as sound

test('Save as WAV: the text, at the speed set, into a WAV that Decode reads back', async () => {
  const { answers, dir, audio, calls } = setup();
  answers.save = path.join(dir, 'msg');
  const r = await audio.saveAsAudio({ text: 'Hello from the desktop app', baud: 400, defaultDir: dir });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.file, path.join(dir, 'msg.wav'));
  assert.deepEqual([r.bytes, r.baud], [26, 400]);
  assert.equal(calls.save[0].defaultPath, path.join(dir, 'message.wav'));
  const back = await audio.decodeFile({ file: r.file, baud: 400 });
  assert.deepEqual([back.ok, back.text, back.bytes, back.baud], [true, 'Hello from the desktop app', 26, 400]);
  assert.deepEqual(await audio.open(r.file), { ok: true }, 'a saved WAV can be opened');
});

test('empty or oversized text is refused before any dialog', async () => {
  const { audio, calls } = setup();
  assert.deepEqual(await audio.saveAsAudio({ text: '' }), { ok: false, error: 'There\'s no text to send' });
  const big = await audio.saveAsAudio({ text: crypto.randomBytes(4_500_000).toString('base64') }); // over 65535 packets, compressed
  assert.deepEqual(big, { ok: false, error: 'The message is too large to send as sound' });
  assert.equal(calls.save.length, 0);
});

test('Play: the text plays as a message that decodes, from a private temp WAV deleted after', async () => {
  const { spawned, audio } = setup();
  const done = audio.play({ text: 'Play me', baud: 400 });
  await until(() => spawned.length === 1);
  const child = spawned[0];
  assert.equal(child.file, '/bin/afplay');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.dirname(child.wav.path)).mode & 0o777, 0o700, 'only this user can enter the folder');
    assert.equal(fs.statSync(child.wav.path).mode & 0o777, 0o600, 'only this user can read the WAV');
  }
  assert.equal(am.decodeMessage(am.readWav(child.wav.bytes), { baud: 400 }).data.toString(), 'Play me');
  assert.equal(audio.status().playing, true);
  assert.deepEqual(await audio.play({ text: 'again' }), { ok: false, error: 'A message is already playing' });
  child.emit('exit', 0, null);
  const r = await done;
  assert.deepEqual([r.ok, r.bytes], [true, 7]);
  assert.equal(fs.existsSync(path.dirname(child.wav.path)), false, 'the folder is deleted');
  assert.equal(audio.status().playing, false);
});

test('Play: Stop ends it with no error; a player that fails, and none found', async () => {
  const s = setup();
  const done = s.audio.play({ text: 'stop me' });
  await until(() => s.spawned.length === 1);
  assert.equal(s.audio.stopPlaying(), true);
  assert.deepEqual(s.spawned[0].killed, ['SIGTERM']);
  s.spawned[0].emit('exit', null, 'SIGTERM');
  assert.deepEqual(await done, { ok: true, stopped: true });

  const f = setup();
  const failing = f.audio.play({ text: 'hi' });
  await until(() => f.spawned.length === 1);
  f.spawned[0].stderr.emit('data', Buffer.from('Error: AudioQueueStart failed\n'));
  f.spawned[0].emit('exit', 1, null);
  assert.deepEqual(await failing, { ok: false, error: 'Couldn\'t play the message: Error: AudioQueueStart failed.' });

  const none = setup({ platform: 'linux', players: [] });
  assert.deepEqual(await none.audio.play({ text: 'hi' }), { ok: false, error: 'Playing sound needs one of paplay, pw-play, aplay, ffplay, and none was found.' });
  assert.equal(none.audio.status().player, null);

  const win = setup({ platform: 'win32', players: ['powershell'] });
  const w = win.audio.play({ text: 'hi' });
  await until(() => win.spawned.length === 1);
  assert.match(win.spawned[0].args.at(-1), /^\(New-Object Media\.SoundPlayer '.+api-workbench-message-\w+[\\/]message\.wav'\)\.PlaySync\(\)$/);
  win.spawned[0].emit('exit', 0, null);
  await w;
});

// ---- decoding

// Decodes `file` as the page does for one the user picks: through the open dialog.
const pick = (answers, audio, file, baud) => { answers.open = file; return audio.decodeFile({ baud }); };

test('Decode with no file asks for one; cancelling does nothing', async () => {
  const { answers, calls, dir, audio } = setup();
  answers.open = null;
  assert.deepEqual(await audio.decodeFile({}), { canceled: true });
  assert.deepEqual(calls.open[0].filters, [{ name: 'WAV audio', extensions: ['wav'] }]);
  const file = path.join(dir, 'm.wav');
  saveWav(file, 'picked');
  answers.open = file;
  assert.equal((await audio.decodeFile({ baud: 400 })).text, 'picked');
});

test('Decode: data that isn\'t text is saved where the user says', async () => {
  const { answers, calls, dir, audio } = setup();
  const file = path.join(dir, 'blob.wav');
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3]);
  saveWav(file, bytes);
  const r = await pick(answers, audio, file, 400);
  assert.deepEqual([r.ok, r.binary, r.bytes], [true, true, 5]);
  answers.save = path.join(dir, 'out.bin');
  assert.deepEqual(await audio.saveDecoded(), { ok: true, file: path.join(dir, 'out.bin') });
  assert.equal(calls.save.at(-1).defaultPath, path.join(dir, 'blob.bin'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'out.bin')), bytes);
});

test('Decode: no message, or not a WAV, says so; a speed it doesn\'t have is taken as 100', async () => {
  const { answers, dir, audio } = setup();
  const quiet = path.join(dir, 'quiet.wav');
  fs.writeFileSync(quiet, am.writeWav(new Float32Array(am.SR)));
  assert.deepEqual(await pick(answers, audio, quiet), { ok: false, file: quiet, error: 'No verified message in quiet.wav: No message start found.' });
  const notWav = path.join(dir, 'notes.wav');
  fs.writeFileSync(notWav, 'hello');
  assert.deepEqual(await pick(answers, audio, notWav), { ok: false, file: notWav, error: 'Couldn\'t decode notes.wav: Not a WAV file.' });
  const slow = path.join(dir, 'slow.wav');
  saveWav(slow, 'at 100', 100);
  const r = await pick(answers, audio, slow, 300);
  assert.deepEqual([r.text, r.baud], ['at 100', 100]);
});

test('Decode by path only takes a file the page saved, recorded or decoded', async () => {
  const { answers, spawned, dir, audio } = setup();
  const other = path.join(dir, 'elsewhere.wav');
  saveWav(other, 'not picked');
  assert.deepEqual(await audio.decodeFile({ file: other }), { ok: false, error: 'Not a file from the Audio page' });
  assert.equal((await pick(answers, audio, other, 400)).text, 'not picked');
  assert.equal((await audio.decodeFile({ file: other, baud: 400 })).text, 'not picked', 'once picked, it can be decoded again');
  const r = await audio.startRecording({});
  const stopped = audio.stopRecording();
  saveWav(r.file, 'recorded');
  spawned[0].emit('exit', 0, null);
  assert.equal((await stopped).ok, true);
  assert.equal((await audio.decodeFile({ file: r.file, baud: 400 })).text, 'recorded', 'a recording decodes from its Decode button');
});

test('Decode can be cancelled', async () => {
  let cancelled = false;
  const el = fakeElectron();
  let release;
  const audio = createAudio({ dialog: el.dialog, shell: el.shell, decode: () => ({ promise: new Promise((r) => { release = r; }), cancel: () => { cancelled = true; release(null); } }) });
  const file = path.join(tmp(), 'x.wav');
  fs.writeFileSync(file, 'x');
  el.answers.open = file;
  const done = audio.decodeFile({});
  await until(() => release);
  assert.deepEqual(await audio.decodeFile({}), { ok: false, error: 'Already decoding' });
  assert.equal(audio.cancelDecode(), true);
  assert.deepEqual(await done, { canceled: true });
  assert.equal(cancelled, true);
  assert.equal(audio.cancelDecode(), false);
});

// ---- wiring

test('every audio channel preload.js uses is registered by main/audio.js, and main.js loads it', () => {
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const used = new Set([...read('preload.js').matchAll(/inv\('(audio-[\w-]+)'/g)].map((m) => m[1]));
  const handled = new Set([...read('main/audio.js').matchAll(/ipcMain\.handle\('(audio-[\w-]+)'/g)].map((m) => m[1]));
  assert.ok(used.size >= 10);
  assert.deepEqual([...used].filter((c) => !handled.has(c)), []);
  assert.deepEqual([...handled].filter((c) => !used.has(c)), []);
  assert.match(read('main.js'), /require\('\.\/main\/audio'\)/);
  assert.match(read('preload.js'), /ipcRenderer\.on\('audio-record-ended'/);
  assert.match(read('main/audio.js'), /webContents\.send\('audio-record-ended'/);
});
