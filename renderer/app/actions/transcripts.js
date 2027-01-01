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
const change = (key, value) => { DB.settings.audio.whisper = { ...whisperSet(), [key]: value }; T.tested = null; T.finding = null; saveDB(); };
const works = (r) => ({ ok: true, text: `It works. Loading and listening took ${r.seconds.toFixed(1)} s.` });
const LONGEST = 120; // seconds, for one that was found: loading a model can take a minute
// Looks for the Whisper on this computer (main/whisperfind.js), and tries what there is until one works. Only that one is filled in. → does one
export async function findWhisper({ memory = false } = {}) {
  if (T.finding || T.testing) return false;
  const mine = T.finding = { step: 'Looking…' }; T.found = null; T.tested = null; drawSetup();
  const step = (text) => { mine.step = text; drawSetup(); }, api = window.electronAPI, others = [];
  let r, using = '';
  try {
    r = await api.whisperFind({ language: whisperSet().language.trim() || navigator.language || '' }); if (!r.ok) throw new Error(r.error);
    for (const x of r.ready) {
      if (T.finding !== mine) return false; // the settings were changed by hand meanwhile
      if (using) { others.push(x); continue; }
      step(`Testing ${x.name}. The first time can take a minute…`);
      const t = await api.dictateCheck({ settings: x.settings, memory, wait: LONGEST }); if (T.finding !== mine) return false;
      if (t.ok) { using = x.name; DB.settings.audio.whisper = { ...x.settings }; T.tested = works(t); saveDB(); } else others.push({ ...x, error: t.error });
    }
    if (T.finding !== mine) return false;
    T.found = { using, others, steps: r.steps, platform: r.platform, partly: r.partly };
  } catch (err) { notify(`Whisper could not be looked for. ${err.message}`, 'error', 10000); }
  if (T.finding === mine) T.finding = null;
  drawSetup();
  return !!using;
}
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
  if (!whisperReady()) { T.setup = true; renderMeetings(); $('whisper-setup')?.scrollIntoView({ block: 'center' }); findWhisper(); return; }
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
  'whisper-find'(d) { return findWhisper({ memory: !!d.memory }); },
  'whisper-use'(d) {
    const x = T.found?.others[+d.i]; if (!x || T.testing || T.finding) return null;
    DB.settings.audio.whisper = { ...x.settings }; T.found = null; saveDB();
    return transcriptActions['whisper-test'](d);
  },
  async 'whisper-test'(d) {
    if (T.testing || T.finding) return;
    T.testing = true; T.tested = null; drawSetup();
    const r = await window.electronAPI.dictateCheck({ settings: whisperSettings(), memory: !!d.memory });
    T.testing = false; T.tested = r.ok ? works(r) : { ok: false, text: r.error };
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
