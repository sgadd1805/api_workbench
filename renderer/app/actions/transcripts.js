// Speech to text for meeting recordings (views/transcripts.js; transcribe.js does the work).
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { scrollable, stopScroll } from '../autoscroll.js';
import { openModal } from '../modal.js';
import { claudePage } from '../chats.js';
import { showing } from '../groups.js';
import { DB, S, saveDB } from '../store.js';
import { transcribe } from '../transcribe.js';
import { renderMeetings, player, titleOf } from '../views/meetings.js';
import { linesOf, markLine, whisperReady, whisperSet } from '../views/transcripts.js';
import { renderPage } from '../views/index.js';
import { openFile } from './files.js';

const T = S.transcripts;
export const whisperSettings = () => { const w = whisperSet(); return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, String(v).trim()])); };
const change = (key, value) => { DB.settings.audio.whisper = { ...whisperSet(), [key]: value }; T.tested = null; saveDB(); };
const recording = (id) => S.meetings.list?.find((x) => x.id === id);

// The setup is on the Audio page and in the Claude chat's.
const drawSetup = () => { renderMeetings(); if (showing('claude') && claudePage.setup) renderPage('claude'); };

export function initTranscripts() {
  scrollable('transcript', { find: () => $('transcript') });
  document.addEventListener('toggle', (e) => { if (e.target.id === 'whisper-setup') T.setup = e.target.open; }, true);
  player.addEventListener('timeupdate', () => markLine(player.currentTime));
  window.electronAPI.onMeetingProgress(({ id, done }) => { if (T.job?.id === id) progress(done, `Whisper is listening (${Math.round(done * 100)}%)`); });
}
function progress(done, step) {
  if (!T.job) return;
  Object.assign(T.job, { done, step });
  const bar = $('transcript-progress'); if (bar) { bar.value = done; $('transcript-step').textContent = step; }
}

export async function loadTranscript(id) {
  if (!recording(id)?.transcript) return;
  const r = await window.electronAPI.meeting('textread', { id });
  if (S.meetings.open !== id) return;
  T.open = r.ok ? { id, path: r.path, lines: linesOf(r.text) } : { id, path: '', lines: [] };
  if (!r.ok) notify(r.error, 'error');
  renderMeetings();
}
export function askTranscribe(id) {
  const x = recording(id); if (!x) return;
  if (T.job) { notify('Another recording is being transcribed.'); return; }
  if (!whisperReady()) { T.setup = true; renderMeetings(); $('whisper-kind')?.focus(); notify('First choose the Whisper to use.', 'info', 6000); return; }
  if (!x.transcript) { make(x); return; }
  openModal({ title: `Transcribe ${titleOf(x)} again?`, ok: 'Transcribe again', cancel: true, fields: [], hint: 'This replaces its transcript, with any changes you made to it.', onOk: () => make(x) });
}
async function make(x) {
  const job = T.job = { id: x.id, done: 0, step: 'Preparing the sound' }; renderMeetings();
  try {
    await transcribe(x.id, whisperSettings(), progress);
    const now = recording(x.id); if (now) now.transcript = true; // the list may have been read again
    T.open = null;
    notify(`Transcribed ${titleOf(x)}`, 'info', 6000, { label: 'Open', run: () => edit(x.id) });
  } catch (err) { if (!job.stopped) notify(`${titleOf(x)} was not transcribed. ${err.message}`, 'error', 20000); }
  T.job = null; renderMeetings();
  if (S.meetings.open === x.id) loadTranscript(x.id);
}
async function edit(id) { const r = await window.electronAPI.meeting('textread', { id }); if (r.ok) openFile(r.path, { keep: true }); else notify(r.error, 'error'); }

export const transcriptActions = {
  'transcript-make'(d) { askTranscribe(d.id); },
  'transcript-stop'() { if (!T.job) return; T.job.stopped = true; window.electronAPI.meeting('textend', { id: T.job.id }); },
  'transcript-edit'() { return edit(S.meetings.open); },
  'transcript-go'(d) { stopScroll(); player.currentTime = +d.at; player.play().catch(() => {}); },
  async 'whisper-pick'(d) {
    const file = await window.electronAPI.pickFile({ title: d.key === 'model' ? 'Choose the model file' : 'Choose the Whisper program' });
    if (file) { change(d.key, file); drawSetup(); }
  },
  async 'whisper-test'(d) {
    if (T.testing) return;
    T.testing = true; T.tested = null; drawSetup();
    const r = await window.electronAPI.dictateCheck({ settings: whisperSettings(), memory: !!d.memory });
    T.testing = false; T.tested = r.ok ? { ok: true, text: `It works. Loading and listening took ${r.seconds.toFixed(1)} s.` } : { ok: false, text: r.error };
    drawSetup();
  },
};
export function onWhisperInput(el) {
  const key = /^whisper-(program|model|url|language)$/.exec(el.id)?.[1]; if (!key) return false;
  change(key, el.value); return true;
}
export function onWhisperChange(el) {
  if (el.id !== 'whisper-kind') return onWhisperInput(el);
  change('kind', el.value); DB.settings.audio.whisper.program = ''; DB.settings.audio.whisper.model = ''; drawSetup(); return true;
}
