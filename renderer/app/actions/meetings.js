// Meetings on the Audio page (views/meetings.js): recording (meeting.js does it), listening, and looking after the recordings.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB } from '../store.js';
import { record, pause, stop, elapsed } from '../meeting.js';
import { addToWave, clearWave } from '../wave.js';
import { renderActivityBar } from '../views/activity.js';
import { renderStatusBar } from '../views/layout.js';
import { renderMeetings, clock, titleOf, noSound, player, TRACK } from '../views/meetings.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { setPage } from './core.js';
import { askTranscribe, loadTranscript, onWhisperChange } from './transcripts.js';

const M = S.meetings, set = () => DB.settings.audio;
const call = async (name, args) => { const r = await window.electronAPI.meeting(name, args); if (!r.ok) notify(r.error, 'error', 9000); return r; };
const everywhere = () => { document.title = `${M.now ? (M.now.paused ? '❚❚ Paused – ' : '● Recording – ') : ''}API Workbench`; renderMeetings(); renderStatusBar(); renderActivityBar(); };

export async function loadMeetings() {
  const r = await call('list'); if (!r.ok) return;
  Object.assign(M, { list: r.meetings, convert: r.convert, platform: r.platform });
  if (M.open && !r.meetings.some((x) => x.id === M.open)) close();
  try { M.mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' })); } catch { M.mics = []; }
  renderMeetings();
}
// A window that was reloaded can't go on with its recording: it's finished where it stopped.
export function initMeetings() {
  window.electronAPI.meeting('finish');
  navigator.mediaDevices?.addEventListener('devicechange', () => { if (M.list) loadMeetings(); });
}

// ---- recording
let timer = null, peak = { me: 0, others: 0 }, half = null;
// The levels come every 40 ms; a bar of the wave is two of them.
function heard(l) {
  for (const k of ['me', 'others']) { peak[k] = Math.max(peak[k], l[k]); if (half) addToWave(k, Math.max(half[k], l[k])); }
  half = half ? null : l;
}
function tick() {
  const now = M.now; if (!now) return;
  const t = clock(elapsed());
  for (const id of ['meet-time', 'meet-status-time']) { const el = $(id); if (el) el.textContent = t; }
  for (const k of ['me', 'others']) {
    if (peak[k] > 0.002 && !now.heard[k]) { now.heard[k] = true; const h = $(`meet-heard-${k}`); if (h) h.textContent = ''; }
    peak[k] = 0;
  }
}
async function begin() {
  if (M.now || M.starting) return;
  M.starting = true; renderMeetings();
  half = null; clearWave('me'); clearWave('others');
  const lost = {}, mic = set().meetMic !== false, computer = set().meetComputer !== false;
  try {
    const r = await record({ mic, micId: set().micId || '', computer }, {
      level: heard,
      lost: (track, at) => {
        lost[track] = at === 'start' ? 'Not recorded' : 'Stopped: the device went away';
        notify(at === 'start' ? `Only your microphone is being recorded. ${noSound(M.platform)}` : `${TRACK[track]} stopped during the recording. The rest goes on.`, 'error', 20000);
        if (M.now) renderMeetings();
      },
      failed: (error) => { notify(`The recording stopped: ${error}`, 'error', 20000); end(); },
    });
    M.now = { ...r, paused: false, stopping: false, heard: {}, lost };
    clearInterval(timer); timer = setInterval(tick, 200);
  } catch (err) { notify(`Nothing is being recorded. ${err.message}`, 'error', 15000); } finally { M.starting = false; everywhere(); }
}
async function end() {
  if (!M.now || M.now.stopping) return;
  M.now.stopping = true; everywhere();
  let done = null;
  try { done = await stop(); } catch (err) { notify(`The recording may not be complete: ${err.message}`, 'error', 15000); }
  clearInterval(timer); M.now = null; everywhere();
  await loadMeetings();
  if (done) notify(`Saved the recording (${clock(done.seconds)})`, 'info', 6000, { label: 'Name it', run: () => rename(done.id) });
}

// ---- the list
let url = '';
function close() { player.pause(); player.removeAttribute('src'); player.load(); if (url) URL.revokeObjectURL(url); url = ''; M.open = null; S.transcripts.open = null; }
async function listen(id, track, { at = 0, play = true } = {}) {
  const x = M.list.find((m) => m.id === id), t = x.tracks.includes(track) ? track : x.tracks[0];
  const r = await call('read', { id, track: t }); if (!r.ok) return;
  close();
  Object.assign(M, { open: id, track: t });
  url = URL.createObjectURL(new Blob([r.bytes], { type: 'audio/ogg' }));
  player.src = url; renderMeetings();
  if (at) player.currentTime = at;
  if (play) player.play().catch(() => {});
  if (S.transcripts.open?.id !== id) loadTranscript(id);
}
// From another page: the recording, open on the Audio page and playing from there
export async function listenAt(id, at) { setPage('audio'); if (!M.list) await loadMeetings(); if (M.list?.some((x) => x.id === id)) await listen(id, 'mix', { at }); else notify('This recording is no longer there', 'error'); }
function rename(id) {
  const x = M.list?.find((m) => m.id === id); if (!x) return;
  openModal({ title: 'Rename recording', ok: 'Save', fields: [{ key: 'title', label: 'Name (empty: the date)', value: x.title }],
    onOk: async (v) => { if ((await call('rename', { id, title: v.title.trim() })).ok) loadMeetings(); } });
}
async function exportAs(x, track) { const r = await call('export', { id: x.id, track, name: titleOf(x) + (track === 'mix' || x.tracks.length === 1 ? '' : `, ${TRACK[track].toLowerCase()}`) }); if (r.ok && r.file) notify(`Exported to ${r.file}`); }

export const meetingActions = {
  'meet-start'() { return begin(); },
  'meet-stop'() { return end(); },
  'meet-pause'() { const now = M.now; if (!now) return; now.paused = !now.paused; pause(now.paused); everywhere(); },
  'meet-open'(d) { if (M.open === d.id) { close(); renderMeetings(); return; } return listen(d.id, 'mix'); },
  'meet-menu'(d, el) {
    const x = M.list.find((m) => m.id === d.id); if (!x) return;
    openMenu([{ label: 'Rename…', run: () => rename(x.id) },
      ...x.tracks.map((t) => ({ label: x.tracks.length > 1 ? `Export ${TRACK[t].toLowerCase()}…` : 'Export…', hint: M.convert ? 'ogg, mp3, m4a, wav' : 'ogg', run: () => exportAs(x, t) })),
      { label: x.transcript ? 'Transcribe again…' : 'Transcribe', disabled: !!S.transcripts.job, run: async () => { if (M.open !== x.id) await listen(x.id, 'mix', { play: false }); askTranscribe(x.id); } },
      { label: 'Show in its folder', run: () => call('reveal', { id: x.id }) }, { sep: true },
      { label: 'Delete…', danger: true, run: () => openModal({ title: `Delete ${titleOf(x)}?`, ok: 'Delete', cancel: true, fields: [], hint: 'The recording and its transcript are deleted from this computer. This cannot be undone.', onOk: async () => { if (M.open === x.id) close(); if ((await call('remove', { id: x.id })).ok) loadMeetings(); } }) }], el);
  },
};

export function onMeetingChange(el) {
  if (el.id === 'meet-mic' || el.id === 'meet-computer') { set()[el.id === 'meet-mic' ? 'meetMic' : 'meetComputer'] = el.checked; saveDB(); renderMeetings(); return true; }
  if (el.id === 'meet-mic-id') { set().micId = el.value; saveDB(); return true; }
  if (el.id === 'meet-track') { listen(M.open, el.value, { at: player.currentTime, play: !player.paused }); return true; }
  return onWhisperChange(el);
}
