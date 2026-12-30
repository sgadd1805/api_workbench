'use strict';
// What Claude's meeting notes (renderer/app/meetnotes.js) can be made from: the recordings that have a transcript, and a transcript file
// that another program saved. Only reads, and never touches a recording: the desktop app may be recording while VS Code lists them.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const path = require('path');

const ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/, MOST = 5 * 1024 * 1024;
const text = (x) => (typeof x === 'string' ? x : '');

// dir: userData/recordings (main/meetings.js) → { recordings: [{ id, title, started, seconds }], without: how many have no transcript }, newest first
function list(dir) {
  let ids = []; try { ids = fs.readdirSync(dir).filter((n) => ID.test(n)).sort().reverse(); } catch { /* none yet */ }
  const recordings = []; let without = 0;
  for (const id of ids) {
    let info = {}; try { info = JSON.parse(fs.readFileSync(path.join(dir, id, 'info.json'), 'utf8')) || {}; } catch { /* its name still says when */ }
    if (!fs.existsSync(path.join(dir, id, 'transcript.md'))) { without++; continue; }
    recordings.push({ id, title: text(info.title), started: Number(info.started) || 0, seconds: Number(info.seconds) || 0 });
  }
  return { recordings, without };
}
function transcript(dir, id) {
  if (!ID.test(String(id))) throw new Error('No such recording');
  try { return { text: fs.readFileSync(path.join(dir, id, 'transcript.md'), 'utf8') }; } catch { throw new Error('This recording has no transcript any more'); }
}
// → { text, changed: when it was last saved }
function file(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('Not a file path');
  if (/\.(docx?|pdf|rtf|odt)$/i.test(p)) throw new Error('This kind of file can\'t be read here. Open it, copy its text and paste that instead.');
  const st = fs.statSync(p); if (!st.isFile()) throw new Error('This is not a file');
  if (st.size > MOST) throw new Error('This file is too large to be a transcript');
  const raw = fs.readFileSync(p), wide = raw[0] === 0xff && raw[1] === 0xfe ? 'utf-16le' : raw[0] === 0xfe && raw[1] === 0xff ? 'utf-16be' : '';
  if (!wide && raw.subarray(0, 8000).includes(0)) throw new Error('This is not a text file');
  return { text: new TextDecoder(wide || 'utf-8').decode(raw), changed: st.mtimeMs };
}

function register(ipcMain) {
  const dir = () => path.join(require('electron').app.getPath('userData'), 'recordings');
  const ops = { list: () => list(dir()), transcript: ({ id }) => transcript(dir(), id), file: ({ path: p }) => file(p) };
  ipcMain.handle('meeting-notes', async (_e, { op, ...args } = {}) => {
    try { if (!Object.hasOwn(ops, op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...ops[op](args) }; } catch (err) { return { ok: false, error: err.code === 'ENOENT' ? 'This file is no longer there' : err.message }; }
  });
}

module.exports = { list, transcript, file, register };
