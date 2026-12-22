// The Audio page's meetings (actions/meetings.js): recording one, and the list of what was recorded.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S } from '../store.js';
import { elapsed } from '../meeting.js';
import { transcriptHtml, whisperHtml } from './transcripts.js';

export const clock = (seconds) => { const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600); return `${h ? `${h}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const size = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`);
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const titleOf = (m) => m.title || `Meeting, ${when(m.started)}`;
export const TRACK = { mix: 'Everyone', me: 'My microphone', others: 'Computer\'s sound' };

// Why the computer's sound isn't there, by system.
export const noSound = (platform) => ({
  darwin: 'macOS did not give the computer\'s sound. It needs macOS 14.2 or later, and System Settings → Privacy & Security → Screen & System Audio Recording → System Audio Recording Only has to allow this app. When the app is started from a terminal, that is the terminal app.',
  win32: 'Windows did not give the computer\'s sound. Check that a speaker or headset is chosen as the output device.',
})[platform] || 'The computer\'s sound could not be recorded. On Linux this needs PulseAudio, or PipeWire with its PulseAudio part.';

function recordHtml() {
  const m = S.meetings, now = m.now, set = DB.settings.audio;
  if (now) {
    const row = (track, label) => (now.tracks.includes(track) || now.lost?.[track] ? `<div class="meet-level"><span class="net-label hint">${label}</span>${now.lost?.[track] ? `<span class="warn-text">${esc(now.lost[track])}</span>` : `<span class="meet-meter"><i id="meet-level-${track}"></i></span><span class="hint" id="meet-heard-${track}">${now.heard[track] ? '' : 'Nothing heard yet'}</span>`}</div>` : '');
    return `<div class="meet-now${now.paused ? ' paused' : ''}" role="status"><div class="row gap-6 wrap"><span class="meet-dot"></span><b>${now.stopping ? 'Saving…' : now.paused ? 'Paused' : 'Recording'}</b> <span id="meet-time">${clock(elapsed())}</span><span class="grow"></span>
        <button class="btn-ghost small" data-action="meet-pause" ${now.stopping ? 'disabled' : ''}>${icon(now.paused ? 'play' : 'pause')} ${now.paused ? 'Go on' : 'Pause'}</button>
        <button class="btn-primary danger small" data-action="meet-stop" ${now.stopping ? 'disabled' : ''}>${icon('stop')} Stop</button></div>
      ${row('me', 'My microphone')}${row('others', 'Computer\'s sound')}</div>`;
  }
  const mics = m.mics.map((d) => `<option value="${esc(d.id)}" ${d.id === set.micId ? 'selected' : ''}>${esc(d.label)}</option>`).join('');
  return `<div class="runner-form audio-controls">
      <div class="spec-row"><label class="mr-12"><input type="checkbox" id="meet-mic" ${set.meetMic !== false ? 'checked' : ''}/> My microphone</label>
        <select id="meet-mic-id" aria-label="Microphone" ${set.meetMic !== false ? '' : 'disabled'}><option value="">System default</option>${mics}</select></div>
      <div class="spec-row"><label><input type="checkbox" id="meet-computer" ${set.meetComputer !== false ? 'checked' : ''}/> The computer's sound (the other people)</label></div>
      <div class="spec-row"><button class="btn-primary small" id="meet-start" data-action="meet-start" ${m.starting || (set.meetMic === false && set.meetComputer === false) ? 'disabled' : ''}><span class="meet-dot"></span> ${m.starting ? 'Starting…' : 'Record meeting'}</button>
        <span class="hint">Let people know you are recording. With speakers, the microphone hears the others too: a headset keeps the two apart.</span></div></div>`;
}

function listHtml() {
  const m = S.meetings;
  if (!m.list) return '<p class="hint">Reading the recordings…</p>';
  if (!m.list.length) return '<p class="hint">No recordings yet.</p>';
  return m.list.map((x) => `<div class="meet-item${m.open === x.id ? ' open' : ''}" data-id="${esc(x.id)}"><div class="meet-row">
      <button class="row-btn" data-action="meet-open" data-id="${esc(x.id)}" aria-expanded="${m.open === x.id}" title="${m.open === x.id ? 'Close' : 'Listen'}" aria-label="${m.open === x.id ? 'Close' : 'Listen to'} ${esc(titleOf(x))}">${icon(m.open === x.id ? 'chevron-down' : 'play')}</button>
      <span class="item-name" title="${esc(titleOf(x))}">${esc(titleOf(x))}</span>${x.transcript ? '<span class="hint" title="It has a transcript">text</span>' : ''}${x.cut ? '<span class="hint" title="The app stopped while this was being recorded. What was written until then is here.">cut short</span>' : ''}
      <span class="hint">${x.title ? `${esc(when(x.started))} · ` : ''}${clock(x.seconds)} · ${size(x.bytes)}</span>
      <button class="row-btn" data-action="meet-menu" data-id="${esc(x.id)}" title="More" aria-label="More">${icon('more')}</button></div>
    ${m.open === x.id ? `<div class="meet-play">${x.tracks.length > 1 ? `<select id="meet-track" aria-label="What to hear">${x.tracks.map((t) => `<option value="${t}" ${t === m.track ? 'selected' : ''}>${TRACK[t]}</option>`).join('')}</select>` : `<span class="hint">${TRACK[x.tracks[0]]}</span>`}<meeting-player></meeting-player></div>${transcriptHtml(x)}` : ''}</div>`).join('');
}

export const meetingsHtml = () => `<section id="meetings">${meetingsInner()}</section>`;
const meetingsInner = () => `<h4 class="section-title">Meetings</h4>${recordHtml()}<div class="meet-list">${listHtml()}</div>
  <p class="hint">Recordings stay in this app's own folder on this computer and are not sent anywhere. They are not part of a backup.</p>${whisperHtml()}`;
export function renderMeetings() {
  const el = $('meetings'); if (!el) return;
  const top = $('transcript')?.scrollTop, on = document.activeElement?.closest?.('#meetings') ? document.activeElement.id : '';
  el.innerHTML = meetingsInner();
  if (top && $('transcript')) $('transcript').scrollTop = top;
  if (on) $(on)?.focus();
}

// Status bar, on every page while recording. Clicking goes to the page: stopping by accident would be worse.
export function meetingStatusItem() {
  const now = S.meetings.now; if (!now) return '';
  return `<button class="status-item status-err meet-status" data-action="open-audio" title="A meeting is being recorded. Click to go to it."><span class="meet-dot"></span> ${now.paused ? 'Paused' : 'Recording'} <span id="meet-status-time">${clock(elapsed())}</span></button>`;
}

// The one player, kept while the page is drawn again: it goes on from where it was.
export const player = globalThis.customElements ? Object.assign(document.createElement('audio'), { controls: true, preload: 'auto' }) : null;
if (player) {
  let on = false;
  player.addEventListener('play', () => { on = true; });
  player.addEventListener('pause', () => { if (player.isConnected) on = false; });
  customElements.define('meeting-player', class extends HTMLElement { connectedCallback() { this.append(player); if (on && player.paused) player.play().catch(() => {}); } });
}
