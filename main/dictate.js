'use strict';
// Speaking to the Claude chat (renderer/app/actions/voice.js): what is said is kept in memory, written down by the Whisper on this computer
// (whisper.js, hear) and forgotten. Neither the sound nor its text is written to the disk here, nor sent anywhere else.
// In the desktop app the page has the microphone and hands over the sound. Where a page can't have it (the VS Code extension), ffmpeg or
// sox listens instead, and its sound comes in on a pipe.
const { spawn: nodeSpawn } = require('child_process');
const { levelReader } = require('./soundlevel');
const { findMicrophone, listenArgs, lastLine, sentence, LEVEL_RATE, MIC_HINT } = require('./audio');
const { heard, levelsOf, QUIET } = require('./transcript');

const STOP_GRACE_MS = 3000;
const MOST = LEVEL_RATE * 2 * 60 * 10; // bytes: ten minutes, when the page stops listening too

// options: { whisper: { hear }, onLevel(0 … 1), onLost(error): listening ended by itself } and, for tests, { spawn, platform, find (findMicrophone) }
function createDictation({ whisper, onLevel = () => {}, onLost = () => {}, spawn = nodeSpawn, platform = process.platform, find = findMicrophone }) {
  let job = null; // { stop: AbortController, child, tool, chunks, bytes, ended: Promise, ending }

  async function start({ device = '' } = {}) {
    if (job) throw new Error('Already listening');
    const j = job = { stop: new AbortController(), chunks: [], bytes: 0 };
    try {
      const found = await find({ device, platform }); if (job !== j) throw new Error('Stopped');
      if (found.error) throw new Error(`${found.error}${found.install ? ` ${found.install}` : ''}`);
      const { args, env } = listenArgs({ tool: found.tool.name, platform, device: found.device }), level = levelReader(LEVEL_RATE, (l) => { if (!j.ending) onLevel(l); });
      j.tool = found.tool.name;
      const child = j.child = spawn(found.tool.file, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let err = '', first; const begun = new Promise((r) => { first = r; });
      child.stdin.on('error', () => {});
      child.stdout.on('data', (d) => { first(); if (j.bytes < MOST) { j.chunks.push(d); j.bytes += d.length; } level(d); });
      child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      j.ended = new Promise((resolve) => {
        const end = (why) => { if (j.why !== undefined) return; j.why = why; first(); resolve(); if (!j.ending && j.begun && job === j) { job = null; onLost(why); } };
        const told = (why) => `The microphone could not be used: ${sentence(why)}${MIC_HINT[platform] || ''}`;
        child.on('error', (e) => end(told(e.message)));
        child.on('close', (code, sig) => end(told(lastLine(err) || (sig ? `${j.tool} was stopped (${sig})` : `${j.tool} exited with code ${code}`))));
      });
      await begun; // the first sound, so that the first word isn't lost
      if (job !== j) throw new Error('Stopped');
      if (j.why) throw new Error(j.why);
      j.begun = true;
      return {};
    } catch (err) { if (job === j) job = null; j.child?.kill('SIGKILL'); throw err; }
  }

  // ffmpeg: q on stdin, sox: SIGINT, so that what it still holds comes too
  async function soundOf(j) {
    j.ending = true;
    if (j.tool === 'ffmpeg') { try { j.child.stdin.end('q'); } catch { /* exited already */ } } else j.child.kill('SIGINT');
    const timer = setTimeout(() => j.child.kill('SIGKILL'), STOP_GRACE_MS);
    await j.ended; clearTimeout(timer);
    const all = Buffer.concat(j.chunks); j.chunks = []; return all.subarray(0, all.length - (all.length % 2));
  }

  // Ends listening. pcm: the sound when the page listened (Int16Array). → { text }, '' when nobody spoke
  async function hear({ settings, pcm = null }) {
    if (pcm && job) throw new Error('Already listening');
    const j = job ||= pcm ? { stop: new AbortController() } : null; if (!j || j.ending) throw new Error('Not listening');
    j.ending = true;
    try {
      const sound = pcm ? Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength) : await soundOf(j);
      if (j.stop.signal.aborted) throw new Error('Stopped');
      const levels = levelsOf(new Int16Array(new Uint8Array(sound).buffer)); if (!levels.some((x) => x > QUIET)) return { text: '' };
      const segments = await whisper.hear(settings, sound, { signal: j.stop.signal });
      return { text: segments.filter((s) => heard(levels, s)).map((s) => s.text).join(' ').trim() };
    } finally { if (job === j) job = null; }
  }

  function cancel() { const j = job; if (!j) return; job = null; j.stop.abort(); j.ending = true; j.chunks = []; j.child?.kill('SIGKILL'); }
  return { start, hear, cancel, busy: () => !!job };
}

function register(ipcMain) {
  const { app } = require('electron');
  const { windows, alive } = require('./windows');
  const whisper = require('./whisper');
  const tell = (x) => alive(windows.main)?.webContents.send('dictate', x);
  const dictation = createDictation({ whisper, onLevel: (level) => tell({ level }), onLost: (lost) => tell({ lost }) });
  let checking = null, watched = null;
  // The microphone isn't left on by a window that was closed.
  const watch = () => { if (windows.main && watched !== windows.main) { watched = windows.main; watched.once('closed', dictation.cancel); } };
  const handle = (name, fn) => ipcMain.handle(name, async (_e, args) => { try { return { ok: true, ...(await fn(args || {})) }; } catch (err) { return { ok: false, error: err.message }; } });
  handle('dictate-start', () => { watch(); return { page: true }; }); // the page listens itself; host/desktoponly.js of the extension has 'dictate-listen' answer
  handle('dictate-listen', (args) => { watch(); return dictation.start(args); });
  handle('dictate-hear', (args) => dictation.hear(args));
  handle('dictate-cancel', () => { dictation.cancel(); return {}; });
  handle('dictate-check', ({ settings, memory }) => { checking?.abort(); checking = new AbortController(); return whisper.check(settings, { signal: checking.signal, memory }); });
  app.on('before-quit', () => { dictation.cancel(); checking?.abort(); });
}

module.exports = { createDictation, register };
