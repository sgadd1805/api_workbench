'use strict';
// Meeting recordings (renderer/app/meeting.js captures and encodes them): a folder each in userData/recordings, with the
// microphone (me.ogg), the computer's sound (others.ogg), both together (mix.ogg) and info.json. They never leave the computer.
// The page can only reach the microphone or the computer's sound just after 'meeting-arm', which comes from pressing Record.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { oggWriter, secondsOf } = require('./oggopus');
const { replaceFile } = require('./fsutil');
const { createTranscripts } = require('./transcript');

const TRACKS = ['mix', 'me', 'others'], ARMED_MS = 90 * 1000; // long enough to answer the system's questions
const ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const pad = (n) => String(n).padStart(2, '0');

function createMeetings({ dir, now = () => new Date() }) {
  let current = null; // { id, folder, info, tracks: { name: { fd, ogg } } }
  const folderOf = (id) => { if (!ID.test(String(id))) throw new Error('No such recording'); return path.join(dir, id); };
  const infoFile = (folder) => path.join(folder, 'info.json');
  const save = (folder, info) => replaceFile(infoFile(folder), JSON.stringify(info, null, 1), { mode: 0o600 });
  function fileOf(id, track) {
    if (!TRACKS.includes(track)) throw new Error('No such track');
    const file = path.join(folderOf(id), `${track}.ogg`);
    if (!fs.existsSync(file)) throw new Error('This recording has no such track');
    return file;
  }
  function lengthOf(folder, tracks) {
    let most = 0;
    for (const t of tracks) try {
      const fd = fs.openSync(path.join(folder, `${t}.ogg`), 'r');
      try { const { size } = fs.fstatSync(fd), tail = Buffer.alloc(Math.min(size, 128 * 1024)); fs.readSync(fd, tail, 0, tail.length, size - tail.length); most = Math.max(most, secondsOf(tail)); } finally { fs.closeSync(fd); }
    } catch { /* that track is missing */ }
    return most;
  }

  function start({ title = '', tracks }) {
    if (current) finish();
    const list = TRACKS.filter((t) => tracks.includes(t)); if (!list.length) throw new Error('Nothing to record');
    const d = now(), id = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${crypto.randomBytes(3).toString('hex')}`;
    const folder = folderOf(id), info = { title: String(title).slice(0, 200), started: d.getTime(), tracks: list };
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    save(folder, info);
    current = { id, folder, info, tracks: {} };
    for (const t of list) {
      const ogg = oggWriter({ serial: crypto.randomBytes(4).readUInt32LE() }), fd = fs.openSync(path.join(folder, `${t}.ogg`), 'wx', 0o600);
      fs.writeSync(fd, ogg.head());
      current.tracks[t] = { fd, ogg };
    }
    return { id, started: info.started };
  }
  // packets: { mix: [Uint8Array], me: […], others: […] }, about a second of each
  function write({ id, packets }) {
    if (current?.id !== id) throw new Error('This recording has ended');
    for (const [t, list] of Object.entries(packets)) if (current.tracks[t] && list.length) fs.writeSync(current.tracks[t].fd, current.tracks[t].ogg.add(list.map((p) => Buffer.from(p))));
    return {};
  }
  function finish() {
    if (!current) return null;
    const c = current; current = null;
    for (const t of Object.values(c.tracks)) { try { fs.writeSync(t.fd, t.ogg.end()); } catch { /* full disk: what's there still plays */ } fs.closeSync(t.fd); }
    c.info.seconds = lengthOf(c.folder, c.info.tracks);
    try { save(c.folder, c.info); } catch { /* list() works it out again */ }
    return { id: c.id, ...c.info };
  }

  // Newest first. One that was cut short (the app stopped) gets its length here.
  function list() {
    let ids = []; try { ids = fs.readdirSync(dir).filter((n) => ID.test(n)); } catch { return []; }
    return ids.filter((id) => id !== current?.id).sort().reverse().flatMap((id) => {
      const folder = path.join(dir, id); let info;
      try { info = JSON.parse(fs.readFileSync(infoFile(folder), 'utf8')); } catch { info = { title: '', started: 0 }; }
      const tracks = TRACKS.filter((t) => fs.existsSync(path.join(folder, `${t}.ogg`))); if (!tracks.length) return [];
      if (info.seconds == null) { info.seconds = lengthOf(folder, tracks); info.cut = true; try { save(folder, { ...info, tracks }); } catch { /* read-only */ } }
      const bytes = fs.readdirSync(folder).reduce((n, f) => { try { return n + fs.statSync(path.join(folder, f)).size; } catch { return n; } }, 0);
      return [{ id, title: String(info.title || ''), started: info.started || 0, seconds: info.seconds, cut: !!info.cut, tracks, bytes, transcript: fs.existsSync(path.join(folder, 'transcript.md')) }];
    });
  }
  const infoOf = (id) => JSON.parse(fs.readFileSync(infoFile(folderOf(id)), 'utf8'));
  const tracksOf = (id) => { if (current?.id === id) throw new Error('Stop the recording first'); return TRACKS.filter((t) => fs.existsSync(path.join(folderOf(id), `${t}.ogg`))); };
  function rename({ id, title }) { save(folderOf(id), { ...infoOf(id), title: String(title).slice(0, 200) }); return {}; }
  function remove({ id }) { const folder = folderOf(id); if (current?.id === id) throw new Error('Stop the recording first'); fs.rmSync(folder, { recursive: true, force: true }); return {}; }
  // Not one being recorded, but also folders without sound
  function clear() { let ids = []; try { ids = fs.readdirSync(dir).filter((n) => ID.test(n) && n !== current?.id); } catch { /* none yet */ } for (const id of ids) remove({ id }); }
  const read = ({ id, track }) => ({ bytes: fs.readFileSync(fileOf(id, track)) });
  return { start, write, finish, list, rename, remove, clear, read, fileOf, folderOf, infoOf, tracksOf, recording: () => current?.id || null };
}

// Copies a track to where the person chose. Another kind of file than .ogg is made by ffmpeg, when it's there.
function convert(from, to, ffmpeg) {
  if (/\.(ogg|opus)$/i.test(to)) { fs.copyFileSync(from, to); return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    require('child_process').execFile(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', from, to], { windowsHide: true }, (err, _out, stderr) => (err ? reject(new Error(String(stderr).trim().split('\n').pop() || err.message)) : resolve()));
  });
}

let made = null;
const recordings = () => (made ||= createMeetings({ dir: path.join(require('electron').app.getPath('userData'), 'recordings') }));

function register(ipcMain) {
  const { app, dialog, shell, session, systemPreferences, powerSaveBlocker } = require('electron');
  const { capture, isAppPage } = require('./security');
  const { findExecutable } = require('./audio');
  const whisper = require('./whisper');
  let awake = null, texts = null, checking = null;
  const meetings = recordings;
  const transcripts = (e) => (texts ||= createTranscripts({ meetings: meetings(), whisper, progress: (p) => { if (!e.sender.isDestroyed()) e.sender.send('meeting-progress', p); } }));
  const rest = () => { if (awake != null) powerSaveBlocker.stop(awake); awake = null; };
  const handle = (name, fn) => ipcMain.handle(name, async (e, args = {}) => { try { return { ok: true, ...(await fn(args, e)) }; } catch (err) { return { ok: false, error: err.message }; } });

  handle('meeting-arm', async ({ mic, computer }, e) => {
    if (mic && process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone'))) throw new Error('macOS doesn\'t let this app use the microphone. Allow it in System Settings → Privacy & Security → Microphone.');
    capture.allow({ page: e.sender.id, mic: !!mic, computer: !!computer, until: Date.now() + ARMED_MS });
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      // The computer's sound only comes with a picture: the app's own window, which is dropped at once and needs no screen permission.
      if (capture.can('computer') && isAppPage(request.frame?.url)) callback({ video: request.frame, audio: 'loopback' }); else callback({});
    });
    return {};
  });
  handle('meeting-start', (args) => { capture.allow(null); const r = meetings().start(args); awake ??= powerSaveBlocker.start('prevent-app-suspension'); return r; });
  handle('meeting-disarm', () => { capture.allow(null); return {}; });
  handle('meeting-write', (args) => meetings().write(args));
  handle('meeting-finish', () => { rest(); return { meeting: meetings().finish() }; });
  handle('meeting-list', () => ({ meetings: meetings().list(), convert: !!findExecutable('ffmpeg'), platform: process.platform }));
  handle('meeting-rename', (args) => meetings().rename(args));
  handle('meeting-remove', (args) => { texts?.end(args.id); return meetings().remove(args); });
  handle('meeting-read', (args) => meetings().read(args));
  handle('meeting-reveal', ({ id }) => { shell.showItemInFolder(path.join(meetings().folderOf(id), 'info.json')); return {}; });
  // Speech to text: begin, then every part of every track as sound, then write.
  handle('meeting-textbegin', (args, e) => transcripts(e).begin(args));
  handle('meeting-textpart', (args, e) => transcripts(e).part(args));
  handle('meeting-textsound', (args, e) => transcripts(e).sound(args));
  handle('meeting-textwrite', (args, e) => transcripts(e).write(args));
  handle('meeting-textend', ({ id }) => (texts?.end(id || texts.running()), {}));
  handle('meeting-textread', (args, e) => transcripts(e).read(args));
  handle('meeting-whispercheck', async (settings) => { checking?.abort(); checking = new AbortController(); return whisper.check(settings, { signal: checking.signal }); });
  handle('meeting-export', async ({ id, track, name }) => {
    const from = meetings().fileOf(id, track), ffmpeg = findExecutable('ffmpeg');
    const { filePath, canceled } = await dialog.showSaveDialog({ title: 'Export recording', defaultPath: `${String(name).replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim() || 'recording'}.ogg`,
      filters: [{ name: 'Ogg audio', extensions: ['ogg'] }, ...(ffmpeg ? [{ name: 'MP3 audio', extensions: ['mp3'] }, { name: 'MPEG-4 audio', extensions: ['m4a'] }, { name: 'WAV audio', extensions: ['wav'] }] : [])] });
    if (canceled || !filePath) return { canceled: true };
    const to = path.extname(filePath) ? filePath : `${filePath}.ogg`;
    if (!/\.(ogg|opus)$/i.test(to) && !(ffmpeg && /\.(mp3|m4a|wav|flac)$/i.test(to))) throw new Error(ffmpeg ? 'Choose .ogg, .mp3, .m4a, .wav or .flac' : 'Without ffmpeg only .ogg can be written');
    await convert(from, to, ffmpeg);
    return { file: to };
  });
  app.on('before-quit', () => { if (made?.recording()) made.finish(); texts?.end(texts.running()); checking?.abort(); });
}

module.exports = { createMeetings, recordings, convert, register };
