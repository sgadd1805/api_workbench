// Audio page (S.page === 'audio'; views/audio.js): Record Audio, Play Text as Sound, Save Text as Audio and Decode
// Audio Message, done by main/audio.js. A recording keeps going when you leave the page: the status bar shows
// its time, and clicking it stops the recording.
import { notify } from '../../shared/notify.js';
import { copyText, flashDone } from '../../shared/html.js';
import { DB, S, currentProject, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { renderPage } from '../views/index.js';
import { renderStatusBar } from '../views/layout.js';
import { clock, speedName } from '../views/audio.js';
import { addToWave, clearWave } from '../wave.js';
import { setPage } from './core.js';
import { loadMeetings, onMeetingChange } from './meetings.js';
import { onWhisperInput } from './transcripts.js';

const A = () => S.audio;
const api = () => window.electronAPI;
const rerender = () => { renderPage('audio'); };
let wired = false, timer = null;

// The recording's time, on the page and in the status bar, without re-rendering either.
function tick() {
  const rec = A().recording;
  if (!rec) return;
  const t = clock((Date.now() - rec.started) / 1000);
  for (const id of ['audio-rec-time', 'audio-rec-status']) { const el = document.getElementById(id); if (el) el.textContent = t; }
}

function recordingEnded(r) {
  const a = A();
  clearInterval(timer); timer = null;
  a.recording = null;
  if (r.ok) {
    a.last = { file: r.file, seconds: r.seconds, wav: r.wav };
    notify(`Saved recording ${r.file.split(/[\\/]/).pop()} (${clock(r.seconds)})`, 'info', 6000,
      r.wav ? { label: 'Decode', run: () => audioActions['audio-decode']({ file: r.file }) } : null);
  } else notify(r.error, 'error', 10000);
  renderStatusBar();
  rerender();
}

async function refreshStatus() {
  try { A().status = await api().audioStatus(); } catch (err) { A().error = err.message; }
}

function wire() {
  if (wired) return;
  wired = true;
  api().onAudioRecordEnded(recordingEnded);
  api().onAudioRecordLevel((level) => addToWave('file', level));
}

// Every call's result: { canceled } does nothing; { ok: false, error, install? } is shown.
function failed(r) {
  if (!r || r.canceled) return true;
  if (r.ok === false) { if (r.install) A().install = r.install; notify(r.error, 'error', 10000); return true; }
  return false;
}

const defaultDir = () => currentProject()?.codeFolder || '';
const baud = () => DB.settings.audio.baud;

export const audioActions = {
  async 'open-audio'() {
    wire();
    A().error = '';
    setPage('audio');
    await Promise.all([refreshStatus(), loadMeetings()]);
    rerender();
  },
  async 'audio-refresh'() { await refreshStatus(); rerender(); },
  'audio-copy-install'(_d, el) { copyText(A().status?.install || A().install); flashDone(el); },

  async 'audio-record'() {
    wire();
    const a = A();
    if (a.recording) return;
    clearWave('file');
    const r = await api().audioRecordStart({ device: DB.settings.audio.device, defaultDir: defaultDir() });
    if (failed(r)) { await refreshStatus(); rerender(); return; }
    a.recording = { file: r.file, started: r.started, stopping: false, wave: r.wave };
    a.last = null;
    clearInterval(timer);
    timer = setInterval(tick, 1000);
    renderStatusBar();
    rerender();
  },
  // The result arrives as 'audio-record-ended' (recordingEnded), as it does for a recording that fails by itself.
  'audio-record-stop'() {
    const rec = A().recording;
    if (!rec || rec.stopping) return;
    rec.stopping = true;
    renderStatusBar();
    rerender();
    api().audioRecordStop();
  },

  async 'audio-play'() {
    const a = A();
    if (a.playing || !a.text) return;
    a.playing = true; rerender();
    try {
      const r = await api().audioPlay({ text: a.text, baud: baud() });
      if (!failed(r) && !r.stopped) notify(`Played ${r.bytes} bytes as sound (${clock(r.seconds)} at ${speedName(baud())})`);
    } finally { a.playing = false; rerender(); }
  },
  'audio-play-stop'() { api().audioPlayStop(); },
  async 'audio-save'() {
    const a = A();
    if (a.saving || !a.text) return;
    a.saving = true; rerender();
    try {
      const r = await api().audioSave({ text: a.text, baud: baud(), defaultDir: defaultDir() });
      if (!failed(r)) {
        notify(`Saved ${r.file.split(/[\\/]/).pop()}: ${r.bytes} bytes in ${r.packets} packet${r.packets === 1 ? '' : 's'}, ${clock(r.seconds)} of sound at ${speedName(r.baud)}`, 'info', 6000,
          { label: 'Decode', run: () => audioActions['audio-decode']({ file: r.file }) });
      }
    } finally { a.saving = false; rerender(); }
  },

  async 'audio-decode'(d) {
    const a = A();
    if (a.decoding) return;
    if (!showing('audio')) { wire(); setPage('audio'); if (!a.status) await refreshStatus(); }
    a.decoding = true; rerender();
    try {
      const r = await api().audioDecode({ file: d?.file || undefined, baud: baud() });
      if (r?.ok) a.decoded = r;
      else if (r && !r.canceled) { a.decoded = null; failed(r); }
    } finally { a.decoding = false; rerender(); }
  },
  'audio-decode-cancel'() { api().audioDecodeCancel(); },
  'audio-copy-text'(_d, el) { copyText(A().decoded?.text); flashDone(el); },
  async 'audio-save-decoded'() { const r = await api().audioSaveDecoded(); if (!failed(r)) notify(`Saved ${r.file}`); },
  async 'audio-open'(d) { failed(await api().audioOpen(d.file)); },
  async 'audio-reveal'(d) { failed(await api().audioReveal(d.file)); },
};

export function onAudioInput(el) {
  if (onWhisperInput(el)) return true;
  if (el.id === 'audio-text') {
    const had = !!A().text;
    A().text = el.value;
    // Play / Save are enabled by there being text: re-render only when that changes, keeping the caret.
    if (had !== !!el.value) for (const action of ['audio-play', 'audio-save']) { const b = document.querySelector(`[data-action="${action}"]`); if (b && !A().playing && !A().saving) b.disabled = !el.value || (action === 'audio-play' && A().status && !A().status.player); }
    return true;
  }
  if (el.id === 'audio-device') { DB.settings.audio.device = el.value.trim(); saveDB(); return true; }
  return false;
}
export function onAudioChange(el) {
  if (onMeetingChange(el)) return true;
  if (el.id === 'audio-baud') { Object.assign(DB.settings.audio, { baud: Number(el.value) || 'fast', baudSet: true }); saveDB(); return true; }
  return false;
}
