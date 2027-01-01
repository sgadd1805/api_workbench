'use strict';
// Audio page (renderer/app/actions/audio.js): Record Audio, Play Text as Sound, Save Text as Audio and Decode
// Audio Message, as in the VS Code extension.
//   - Recording runs ffmpeg (or sox's rec, on macOS and Linux) from the main process into a file the user picks;
//     the app's pages never get the microphone (main/security.js denies it). Stopping asks the tool to finish
//     the file (ffmpeg: q on stdin, rec: SIGINT), so its header is complete; one that doesn't exit within
//     STOP_GRACE_MS is killed. On macOS the first recording makes the system ask whether the app may use the
//     microphone.
//   - Text as sound is main/audiomodem.js (audiomodem.py's format), played by the system's player or saved as a
//     WAV; decoding a WAV runs in a worker thread (main/audio-decode-worker.js).
// When a recording ends (stopped, or failed on its own) the main window gets 'audio-record-ended'; while one is made,
// 'audio-record-level' with how loud it is (main/soundlevel.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: nodeSpawn, execFile: nodeExecFile } = require('child_process');
const { Worker } = require('worker_threads');
const { levelReader, tailLevels } = require('./soundlevel');
const { encodeMessage, writeWav, buildMessage, SR, BAUDS } = require('./audiomodem');

const STOP_GRACE_MS = 5000;
const MAX_WAV_BYTES = 200 * 1024 * 1024;

// Where package managers install, for an app started without them on its PATH (from the Dock, Finder …).
const EXTRA_DIRS = { darwin: ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'], linux: ['/usr/local/bin', '/usr/bin', '/snap/bin'] };
const INSTALL = { darwin: 'brew install ffmpeg', linux: 'sudo apt install ffmpeg', win32: 'winget install ffmpeg' };

function isExecutable(file, platform) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

// → the full path of a program on PATH (or in EXTRA_DIRS), or null.
function findExecutable(name, { env = process.env, platform = process.platform, isFile = isExecutable } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  // Where winget puts what it installs: a running app's PATH doesn't have it yet.
  const winget = platform === 'win32' && env.LOCALAPPDATA ? [p.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : [];
  const dirs = [...(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':'), ...(EXTRA_DIRS[platform] || []), ...winget].filter(Boolean);
  const names = platform === 'win32' ? [`${name}.exe`] : [name];
  for (const dir of dirs) for (const n of names) { const file = p.join(dir, n); if (isFile(file, platform)) return file; }
  return null;
}

// → { name: 'ffmpeg' | 'rec', file } or null. sox's rec only on macOS and Linux: on Windows it can't be asked
// to finish its file (no SIGINT there), and killing it would leave the WAV header wrong.
function findTool({ env = process.env, platform = process.platform, isFile } = {}) {
  const ffmpeg = findExecutable('ffmpeg', { env, platform, isFile });
  if (ffmpeg) return { name: 'ffmpeg', file: ffmpeg };
  const rec = platform === 'win32' ? null : findExecutable('rec', { env, platform, isFile });
  return rec ? { name: 'rec', file: rec } : null;
}

// ffmpeg's second output, for the wave: the same sound as plain samples on stdout, sent on as soon as they are there
const LEVEL_RATE = 16000;
const LEVELS = ['-ac', '1', '-ar', String(LEVEL_RATE), '-f', 's16le', '-flush_packets', '1', 'pipe:1'];

// The microphone, as ffmpeg's input
const inputOf = (platform, device) => ({
  darwin: ['-f', 'avfoundation', '-i', `:${device || 'default'}`],
  win32: ['-f', 'dshow', '-i', `audio=${device}`],
}[platform] || ['-f', 'pulse', '-i', device || 'default']);

// The command line that listens to `device` without a file: 16-bit mono at LEVEL_RATE on stdout (main/dictate.js). → { args, env }
function listenArgs({ tool, platform, device = '', env = process.env }) {
  if (tool === 'rec') return { args: ['-q', '-t', 'raw', '-e', 'signed-integer', '-b', '16', '-L', '-c', '1', '-r', String(LEVEL_RATE), '-'], env: { PULSE_LATENCY_MSEC: '80', ...env, ...(device && { AUDIODEV: device }) } };
  return { args: ['-hide_banner', '-loglevel', 'error', '-nostats', ...inputOf(platform, device), ...LEVELS], env };
}

// The command line that records from `device` (empty: the system default) into `out`. → { args, env }
// Mono at 48 kHz, and a WAV as 16-bit PCM: what Decode Audio Message reads (main/audiomodem.js).
function recordArgs({ tool, platform, device = '', out, env = process.env }) {
  const wav = /\.wav$/i.test(out);
  // PulseAudio would otherwise hand sox its sound two seconds at a time, and the wave would stand still between.
  if (tool === 'rec') return { args: ['-q', '-c', '1', '-r', '48000', ...(wav ? ['-b', '16'] : []), out], env: { PULSE_LATENCY_MSEC: '80', ...env, ...(device && { AUDIODEV: device }) } };
  return { args: ['-hide_banner', '-loglevel', 'error', '-nostats', '-y', ...inputOf(platform, device), ...LEVELS, '-ac', '1', '-ar', '48000', ...(wav ? ['-c:a', 'pcm_s16le'] : []), out], env };
}

// The audio devices in `ffmpeg -list_devices true -f dshow -i dummy`'s output, in either of its formats:
//   [dshow @ …] "Microphone (Realtek(R) Audio)" (audio)        (ffmpeg 5 and later)
//   [dshow @ …] DirectShow audio devices  …  [dshow @ …]  "Microphone (Realtek(R) Audio)"   (older)
function parseDshowAudio(text) {
  const names = [];
  let section = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue; }
    if (/DirectShow video devices/i.test(line)) { section = 'video'; continue; }
    if (/Alternative name/i.test(line)) continue;
    const m = /"([^"]+)"(?:\s*\(([^)]*)\))?/.exec(line);
    if (!m) continue;
    const audio = m[2] !== undefined ? /audio/.test(m[2]) : section === 'audio';
    if (audio && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

// What records here, and from which microphone. → { tool: { name, file }, device } | { error, install? }
async function findMicrophone({ device = '', platform = process.platform, env = process.env, findTool: find = findTool, execFile = nodeExecFile } = {}) {
  const tool = find({ env, platform });
  if (!tool) {
    const tools = platform === 'win32' ? 'ffmpeg' : 'ffmpeg (or sox)'; // rec isn't used on Windows (findTool)
    return { error: `Recording audio needs ${tools}, which wasn't found on your PATH. Install it, then try again.`, install: INSTALL[platform] || INSTALL.linux };
  }
  const named = String(device || '').trim(); if (tool.name !== 'ffmpeg' || platform !== 'win32' || named) return { tool, device: named };
  // Windows: dshow has no "default" device, so the first microphone ffmpeg lists.
  const first = await new Promise((resolve) => {
    execFile(tool.file, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { windowsHide: true, timeout: 10000 },
      (_err, stdout, stderr) => resolve(parseDshowAudio(`${stdout || ''}\n${stderr || ''}`)[0] || ''));
  });
  return first ? { tool, device: first } : { error: 'ffmpeg found no microphone to record from.' };
}

// Programs that play a WAV and exit when it ends, in the order tried. → [name, args(file)]
const ffplay = ['ffplay', (f) => ['-nodisp', '-autoexit', '-loglevel', 'error', f]];
const PLAYERS = {
  darwin: [['afplay', (f) => [f]], ffplay],
  linux: [['paplay', (f) => [f]], ['pw-play', (f) => [f]], ['aplay', (f) => ['-q', f]], ffplay],
  win32: [['powershell', (f) => ['-NoProfile', '-NonInteractive', '-Command', `(New-Object Media.SoundPlayer '${f.replace(/'/g, "''")}').PlaySync()`]], ffplay],
};

const stamp = (d = new Date()) => d.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
const fileSize = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };
const sentence = (text) => { const t = String(text).trim(); return /[.!?]$/.test(t) ? t : `${t}.`; };
const lastLine = (text) => String(text).trim().split(/\r?\n/).filter(Boolean).pop() || '';
const utf8 = (bytes) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; } };
const speed = (b) => (BAUDS.includes(Number(b)) ? Number(b) : 100);
const dirOr = (dir) => { try { return dir && fs.statSync(dir).isDirectory() ? dir : os.homedir(); } catch { return os.homedir(); } };
// Where to let the app use the microphone, for a recording that failed at once.
const MIC_HINT = {
  darwin: ' If macOS didn\'t let API Workbench use the microphone, allow it in System Settings → Privacy & Security → Microphone.',
  win32: ' If Windows keeps desktop apps from the microphone, turn on Settings → Privacy & security → Microphone → Let desktop apps access your microphone.',
};

// The text as a message's bytes. → Buffer; throws when empty or too large for one message.
function messageBytes(text) {
  const data = Buffer.from(String(text ?? ''), 'utf8');
  if (!data.length) throw new Error('There\'s no text to send');
  buildMessage(data); // throws if it's too large
  return data;
}

// Decodes WAV bytes in a worker thread. → { promise (decodeMessage's result, or null if cancelled), cancel() }
function decodeInWorker(wav, baud) {
  const worker = new Worker(path.join(__dirname, 'audio-decode-worker.js'), { workerData: { wav, baud } });
  let settled = false, cancel;
  const promise = new Promise((resolve, reject) => {
    const settle = (fn, value) => { if (!settled) { settled = true; fn(value); } worker.terminate(); };
    cancel = () => settle(resolve, null);
    worker.once('message', (m) => (m.error ? settle(reject, new Error(m.error)) : settle(resolve, m.result)));
    worker.once('error', (err) => settle(reject, err));
    worker.once('exit', (code) => settle(reject, new Error(`The decoder stopped (exit code ${code})`)));
  });
  return { promise, cancel };
}

// options: { dialog, shell (Electron's), onEnded(result) (a recording ended), onLevel(0 … 1) (how loud it is) } and, for tests,
//          { spawn, execFile, platform, env, findTool, findExecutable, decode(wav, baud) }
function createAudio({ dialog, shell, spawn = nodeSpawn, execFile = nodeExecFile, platform = process.platform, env = process.env,
  findTool: find = findTool, findExecutable: findExe = findExecutable, decode = decodeInWorker, onEnded = () => {}, onLevel = () => {} }) {
  let current = null; // the recording under way
  let playing = null; // { child, folder } while a message plays: one at a time, as two at once decode as neither
  let decoding = null; // { cancel }
  let decoded = null; // { data (Buffer), file }: the last decode that wasn't text, for Save decoded data
  const known = new Set(); // files this module wrote or decoded: the only ones open / reveal accept

  // A name typed without an extension gets .wav; the dialog only asked about replacing it as typed. → file | null
  async function withWav(file) {
    if (path.extname(file)) return file;
    const out = `${file}.wav`;
    if (!fs.existsSync(out)) return out;
    const { response } = await dialog.showMessageBox({ type: 'warning', message: `${path.basename(out)} already exists. Replace it?`, buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1 });
    return response === 0 ? out : null;
  }

  const player = () => (PLAYERS[platform] || PLAYERS.linux).map(([name, args]) => ({ name, args, file: findExe(name, { env, platform }) })).find((p) => p.file) || null;

  function status() {
    const tool = find({ env, platform });
    return {
      platform, recorder: tool?.name || null, player: player()?.name || null, install: INSTALL[platform] || INSTALL.linux,
      players: (PLAYERS[platform] || PLAYERS.linux).map(([n]) => n), bauds: BAUDS,
      recording: current && !current.finished ? { file: current.file, started: current.started, stopping: current.stopping } : null,
      playing: !!playing,
    };
  }

  // { device, defaultDir } → { ok, file, started } | { canceled } | { ok: false, error, install? }
  async function startRecording({ device = '', defaultDir = '' } = {}) {
    if (current) return { ok: false, error: 'Already recording' };
    const found = await findMicrophone({ device, platform, env, findTool: find, execFile });
    if (found.error) return { ok: false, ...found };
    const { tool, device: dev } = found;
    const { filePath, canceled } = await dialog.showSaveDialog({ title: 'Record Audio', buttonLabel: 'Record',
      defaultPath: path.join(dirOr(defaultDir), `recording-${stamp()}.wav`), filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
    if (canceled || !filePath) return { canceled: true };
    // No extension: WAV (ffmpeg picks the format from it; with ffmpeg, .m4a, .mp3 or .flac work too).
    const out = await withWav(filePath);
    if (!out) return { canceled: true };
    if (current) return { ok: false, error: 'Already recording' };

    const { args, env: childEnv } = recordArgs({ tool: tool.name, platform, device: dev, out, env });
    const rec = { tool: tool.name, file: out, started: Date.now(), stoppedAt: 0, stopping: false, finished: false, stderr: '' };
    rec.done = new Promise((resolve) => { rec.resolve = resolve; });
    current = rec;
    try {
      rec.child = spawn(tool.file, args, { env: childEnv, stdio: ['pipe', tool.name === 'ffmpeg' ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
    } catch (err) { rec.quiet = true; finish(rec, err); return { ok: false, error: (await rec.done).error }; } // the result says it: no 'audio-record-ended' too
    rec.child.stderr?.on('data', (d) => { rec.stderr = (rec.stderr + d).slice(-4000); });
    const wave = tool.name === 'ffmpeg' || /\.wav$/i.test(out), level = (l) => { if (!rec.stopping) onLevel(l); };
    if (tool.name === 'ffmpeg') rec.child.stdout?.on('data', levelReader(LEVEL_RATE, level));
    else if (wave) rec.untail = tailLevels(out, 48000, level);
    rec.child.stdin?.on('error', () => {}); // the tool may already have gone when q is written
    rec.child.on('error', (err) => finish(rec, err));
    rec.child.on('exit', (code, signal) => finish(rec, null, code, signal));
    return { ok: true, file: out, started: rec.started, tool: tool.name, wave };
  }

  // → the finished recording: { ok, file, seconds } | { ok: false, error }; { ok: false } when none is under way.
  function stopRecording() {
    const rec = current;
    if (!rec) return Promise.resolve({ ok: false, error: 'Not recording' });
    if (!rec.stopping) {
      rec.stopping = true;
      rec.stoppedAt = Date.now();
      if (rec.tool === 'ffmpeg') { try { rec.child?.stdin?.end('q'); } catch { /* exited already */ } } else rec.child?.kill('SIGINT');
      rec.killTimer = setTimeout(() => rec.child?.kill('SIGKILL'), STOP_GRACE_MS);
    }
    return rec.done;
  }

  function finish(rec, err, code, signal) {
    if (rec.finished) return;
    rec.finished = true;
    clearTimeout(rec.killTimer);
    rec.untail?.();
    if (current === rec) current = null;
    let result;
    if (rec.stopping && !err && fileSize(rec.file) > 44) { // more than a WAV header
      known.add(rec.file);
      result = { ok: true, file: rec.file, seconds: Math.round((rec.stoppedAt - rec.started) / 1000), wav: /\.wav$/i.test(rec.file) };
    } else {
      const why = err?.message || lastLine(rec.stderr) || (signal ? `${rec.tool} was stopped (${signal})` : `${rec.tool} exited with code ${code}`);
      result = { ok: false, file: rec.file, error: `The recording couldn't be saved: ${sentence(why)}${rec.stopping ? '' : MIC_HINT[platform] || ''}` };
    }
    if (!rec.quiet) onEnded(result);
    rec.resolve(result);
  }

  // Plays the text as sound now: a WAV in a private temp folder, played by the system's player, then deleted.
  // { text, baud } → { ok, bytes, seconds } when it has finished | { ok: false, error } | { ok: true, stopped: true }
  async function play({ text, baud } = {}) {
    if (playing) return { ok: false, error: 'A message is already playing' };
    let data;
    try { data = messageBytes(text); } catch (err) { return { ok: false, error: err.message }; }
    const p = player();
    if (!p) return { ok: false, error: `Playing sound needs one of ${(PLAYERS[platform] || PLAYERS.linux).map(([n]) => n).join(', ')}, and none was found.` };
    const samples = encodeMessage(data, { baud: speed(baud) });
    // In a folder of its own (random name, only this user can enter it), so no one else on the machine can
    // plant a file or link at the path first; 'wx' refuses to write through anything already there.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'api-workbench-message-'));
    const file = path.join(folder, 'message.wav');
    fs.writeFileSync(file, writeWav(samples), { flag: 'wx', mode: 0o600 });
    const run = { child: null, folder, stopped: false };
    playing = run;
    try {
      return await new Promise((resolve) => {
        let stderr = '';
        try { run.child = spawn(p.file, p.args(file), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); } catch (err) { resolve({ ok: false, error: `Couldn't play the message: ${sentence(err.message)}` }); return; }
        run.child.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
        run.child.on('error', (err) => resolve({ ok: false, error: `Couldn't play the message: ${sentence(err.message)}` }));
        run.child.on('exit', (exitCode) => resolve(run.stopped ? { ok: true, stopped: true }
          : exitCode === 0 ? { ok: true, bytes: data.length, seconds: Math.round(samples.length / SR) }
            : { ok: false, error: `Couldn't play the message: ${sentence(lastLine(stderr) || `${p.name} exited with code ${exitCode}`)}` }));
      });
    } finally {
      playing = null;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }
  function stopPlaying() { if (!playing) return false; playing.stopped = true; playing.child?.kill(); return true; }

  // { text, baud, defaultDir } → { ok, file, bytes, packets, seconds, baud } | { canceled } | { ok: false, error }
  async function saveAsAudio({ text, baud, defaultDir = '' } = {}) {
    let data;
    try { data = messageBytes(text); } catch (err) { return { ok: false, error: err.message }; }
    const { filePath, canceled } = await dialog.showSaveDialog({ title: 'Save Text as Audio', buttonLabel: 'Save',
      defaultPath: path.join(dirOr(defaultDir), 'message.wav'), filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
    if (canceled || !filePath) return { canceled: true };
    const file = await withWav(filePath);
    if (!file) return { canceled: true };
    const b = speed(baud);
    try {
      const samples = encodeMessage(data, { baud: b });
      fs.writeFileSync(file, writeWav(samples));
      known.add(file);
      return { ok: true, file, bytes: data.length, packets: buildMessage(data).packets.length, seconds: Math.round(samples.length / SR), baud: b };
    } catch (err) { return { ok: false, error: `Couldn't save ${path.basename(file)}: ${sentence(err.message)}` }; }
  }

  // { file?, baud } (no file: an open dialog; a file given must be one this module saved or decoded, as for open) → { ok, file, text, bytes, baud } | { ok, file, binary: true, bytes, baud }
  //   | { canceled } | { ok: false, error }
  async function decodeFile({ file, baud } = {}) {
    if (decoding) return { ok: false, error: 'Already decoding' };
    if (!file) {
      const { filePaths, canceled } = await dialog.showOpenDialog({ title: 'Decode Audio Message', buttonLabel: 'Decode', properties: ['openFile'], filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
      if (canceled || !filePaths?.[0]) return { canceled: true };
      file = filePaths[0];
    } else if (!known.has(file)) return { ok: false, error: 'Not a file from the Audio page' };
    const name = path.basename(file);
    let result;
    try {
      if (fileSize(file) > MAX_WAV_BYTES) throw new Error('it is larger than 200 MB');
      const job = decode(fs.readFileSync(file), speed(baud));
      decoding = job;
      result = await job.promise;
    } catch (err) {
      return { ok: false, file, error: `Couldn't decode ${name}: ${sentence(err.message)}` };
    } finally { decoding = null; }
    if (!result) return { canceled: true };
    if (!result.ok) return { ok: false, file, error: `No verified message in ${name}: ${sentence(result.error)}` };
    known.add(file);
    const data = Buffer.from(result.data); // a Uint8Array once it has come from the worker
    const text = utf8(data);
    if (text !== null) return { ok: true, file, text, bytes: data.length, baud: result.baud };
    decoded = { data, file }; // not text (sent from a file): saved as bytes with Save decoded data
    return { ok: true, file, binary: true, bytes: data.length, baud: result.baud };
  }
  function cancelDecode() { if (!decoding) return false; decoding.cancel(); return true; }

  async function saveDecoded() {
    if (!decoded) return { ok: false, error: 'Nothing decoded to save' };
    const { filePath, canceled } = await dialog.showSaveDialog({ title: 'Save Decoded Data', defaultPath: path.join(path.dirname(decoded.file), `${path.parse(decoded.file).name}.bin`) });
    if (canceled || !filePath) return { canceled: true };
    try { fs.writeFileSync(filePath, decoded.data); return { ok: true, file: filePath }; } catch (err) { return { ok: false, error: err.message }; }
  }

  // Only files this module saved or decoded: a page can't open or reveal anything else this way.
  async function open(file) {
    if (!known.has(file)) return { ok: false, error: 'Not a file from the Audio page' };
    const error = await shell.openPath(file);
    return error ? { ok: false, error } : { ok: true };
  }
  function reveal(file) {
    if (!known.has(file)) return { ok: false, error: 'Not a file from the Audio page' };
    shell.showItemInFolder(file);
    return { ok: true };
  }

  // Quitting: a recording is finished properly (its file would be cut short otherwise); playing stops.
  function shutdown() { stopPlaying(); cancelDecode(); return current ? stopRecording() : null; }

  return { status, startRecording, stopRecording, play, stopPlaying, saveAsAudio, decodeFile, cancelDecode, saveDecoded, open, reveal, shutdown, recording: () => !!current };
}

function register(ipcMain) {
  const { app, dialog, shell } = require('electron');
  const { windows, alive } = require('./windows');
  const audio = createAudio({ dialog, shell, onEnded: (r) => alive(windows.main)?.webContents.send('audio-record-ended', r),
    onLevel: (l) => alive(windows.main)?.webContents.send('audio-record-level', l) });
  ipcMain.handle('audio-status', () => audio.status());
  ipcMain.handle('audio-record-start', (_e, opts) => audio.startRecording(opts));
  ipcMain.handle('audio-record-stop', () => audio.stopRecording());
  ipcMain.handle('audio-play', (_e, opts) => audio.play(opts));
  ipcMain.handle('audio-play-stop', () => audio.stopPlaying());
  ipcMain.handle('audio-save', (_e, opts) => audio.saveAsAudio(opts));
  ipcMain.handle('audio-decode', (_e, opts) => audio.decodeFile(opts));
  ipcMain.handle('audio-decode-cancel', () => audio.cancelDecode());
  ipcMain.handle('audio-save-decoded', () => audio.saveDecoded());
  ipcMain.handle('audio-open', (_e, file) => audio.open(file));
  ipcMain.handle('audio-reveal', (_e, file) => audio.reveal(file));
  // Quitting while recording waits (up to STOP_GRACE_MS) for the file to be finished, then quits.
  app.on('before-quit', (e) => {
    const finishing = audio.shutdown();
    if (!finishing) return;
    e.preventDefault();
    finishing.then(() => app.quit());
  });
}

module.exports = { createAudio, decodeInWorker, utf8, findExecutable, findTool, findMicrophone, recordArgs, listenArgs, parseDshowAudio, LEVEL_RATE, MIC_HINT, lastLine, sentence, PLAYERS, INSTALL, register };
