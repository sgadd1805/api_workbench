// Audio page (S.page === 'audio'; actions/audio.js): record from the microphone, play or save text as sound, and
// decode a message from a WAV. The work is done by main/audio.js.
import { esc } from '../../shared/html.js';
import { DB, S } from '../store.js';
import { icon } from '../../shared/icons.js';
import { waveHtml } from '../wave.js';
import { meetingsHtml } from './meetings.js';

const BAUDS = ['fast', 400, 200, 100, 50];
export const speedName = (baud) => (baud === 'fast' ? 'the Fast speed' : `${baud} baud`);
export const clock = (seconds) => { const s = Math.max(0, Math.round(seconds)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const base = (file) => String(file || '').split(/[\\/]/).pop();
export const revealLabel = (platform) => (platform === 'darwin' ? 'Show in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Open folder');

function recordHtml(a, st) {
  const set = DB.settings.audio;
  const missing = st && !st.recorder
    ? `<p class="warn-text mb-8">⚠ Recording needs ${st.platform === 'win32' ? 'ffmpeg' : 'ffmpeg (or sox)'}, which wasn't found. Install it:
        <code>${esc(st.install)}</code> <button class="link-btn" data-action="audio-copy-install">Copy</button>, then
        <button class="link-btn" data-action="audio-refresh">check again</button>.</p>` : '';
  const rec = a.recording;
  const control = rec
    ? `<button class="btn-primary danger small" data-action="audio-record-stop" ${rec.stopping ? 'disabled' : ''}>${icon('stop')} Stop</button>
       <span class="status-err">●</span> <span id="audio-rec-time">${clock((Date.now() - rec.started) / 1000)}</span>
       <span class="hint">${rec.stopping ? 'Saving…' : `Recording to ${esc(rec.file)}`}</span>`
    : `<button class="btn-primary small" data-action="audio-record" ${st && !st.recorder ? 'disabled' : ''}>${icon('play')} Record…</button>
       <span class="hint">Asks where to save, then records the microphone until you stop it (also from the status bar), using ffmpeg or sox.</span>`;
  const last = a.last && !rec
    ? `<div class="spec-row"><span class="net-label"></span><span>Saved <code>${esc(base(a.last.file))}</code> (${clock(a.last.seconds)})</span>
        <button class="btn-ghost small" data-action="audio-open" data-file="${esc(a.last.file)}">Open</button>
        <button class="btn-ghost small" data-action="audio-reveal" data-file="${esc(a.last.file)}">${revealLabel(st?.platform)}</button>
        ${a.last.wav ? `<button class="btn-ghost small" data-action="audio-decode" data-file="${esc(a.last.file)}">Decode message</button>` : ''}</div>` : '';
  return `<h4 class="section-title">Record to a file</h4>${missing}
    <div class="runner-form audio-controls">
      <div class="spec-row"><label class="hint net-label" for="audio-device">Microphone</label>
        <input type="text" id="audio-device" class="grow" value="${esc(set.device)}" placeholder="System default" ${rec ? 'disabled' : ''}/></div>
      <div class="spec-row"><span class="net-label"></span><span class="hint">${deviceHint(st?.platform, st?.recorder)}</span></div>
      <div class="spec-row"><span class="net-label"></span>${control}</div>
      ${rec?.wave ? `<div class="spec-row"><span class="net-label"></span>${waveHtml('file', 'the microphone')}</div>` : ''}
      ${last}
    </div>`;
}

function deviceHint(platform, tool) {
  if (tool === 'rec') return 'A device name for sox (AUDIODEV). Empty: the default microphone.';
  if (platform === 'darwin') return 'A name or number from <code>ffmpeg -f avfoundation -list_devices true -i ""</code>. Empty: the default microphone.';
  if (platform === 'win32') return 'A name from <code>ffmpeg -list_devices true -f dshow -i dummy</code>. Empty: the first microphone.';
  return 'A PulseAudio source. Empty: the default microphone.';
}

function soundHtml(a, st) {
  const set = DB.settings.audio;
  const noPlayer = st && !st.player ? `<p class="warn-text mb-8">⚠ Playing sound needs one of ${esc(st.players.join(', '))}, and none was found. Save as WAV still works.</p>` : '';
  return `<h4 class="section-title">Text as sound</h4>${noPlayer}
    <div class="runner-form audio-controls">
      <textarea id="audio-text" class="audio-text" rows="5" placeholder="The text to send as sound">${esc(a.text)}</textarea>
      <div class="spec-row"><label class="hint" for="audio-baud">Speed</label>
        <select id="audio-baud">${BAUDS.map((b) => `<option value="${b}" ${b === set.baud ? 'selected' : ''}>${b === 'fast' ? 'Fast' : `${b} baud, as audiomodem.py`}</option>`).join('')}</select>
        ${a.playing ? `<button class="btn-primary danger small" data-action="audio-play-stop">${icon('stop')} Stop</button><span class="hint">Playing…</span>`
    : `<button class="btn-primary small" data-action="audio-play" ${a.text && (!st || st.player) ? '' : 'disabled'}>${icon('play')} Play</button>`}
        <button class="btn-ghost small" data-action="audio-save" ${a.text && !a.saving ? '' : 'disabled'}>${a.saving ? 'Saving…' : 'Save as WAV…'}</button></div>
      <p class="hint">Plays on the speakers now, for a computer that is recording to decode, or saves a WAV that Decode reads.
        Fast takes about 2 seconds for a sentence and carries across a room. The others are for <code>audiomodem.py</code>, or an API Workbench from before Fast; they take 4 to 25 seconds, and echoes easily spoil them. Decode reads all of them.</p>
    </div>`;
}

function decodeHtml(a, st) {
  const d = a.decoded;
  let result = '';
  if (d?.text != null) {
    result = `<div class="spec-row"><span class="assert-pass">✓</span><span><code>${esc(base(d.file))}</code>: ${d.bytes} bytes at ${speedName(d.baud)}, SHA-256 verified</span>
        <button class="btn-ghost small" data-action="audio-copy-text">Copy</button></div>
      <pre class="resp-body audio-decoded">${esc(d.text)}</pre>`;
  } else if (d?.binary) {
    result = `<div class="spec-row"><span class="assert-pass">✓</span><span><code>${esc(base(d.file))}</code> holds ${d.bytes} bytes that aren't text (SHA-256 verified).</span>
        <button class="btn-ghost small" data-action="audio-save-decoded">Save…</button></div>`;
  }
  return `<h4 class="section-title">Decode</h4>
    <div class="runner-form audio-controls">
      <div class="spec-row">${a.decoding ? `<button class="btn-ghost small" data-action="audio-decode-cancel">${icon('stop')} Cancel</button><span class="hint">Decoding…</span>`
    : `<button class="btn-primary small" data-action="audio-decode">Decode a WAV…</button><span class="hint">Reads a message sent as sound out of a WAV: a recording, or one saved here.</span>`}</div>
      ${result}
    </div>`;
}

export function audioPageHtml() {
  const a = S.audio, st = a.status;
  return `<div class="page-head"><h3>Audio</h3></div>
    <p class="hint mb-8">Record a meeting, or record from the microphone to a file. Send text as sound: played on the speakers or saved as a WAV, then decoded
      from a recording. No sound is sent anywhere.</p>
    ${a.error ? `<p class="assert-fail mb-8">${esc(a.error)}</p>` : ''}
    ${meetingsHtml()}
    ${recordHtml(a, st)}${soundHtml(a, st)}${decodeHtml(a, st)}`;
}

// Status bar, on every page while recording.
export function audioStatusItem() {
  const rec = S.audio.recording;
  if (!rec) return '';
  if (rec.stopping) return '<span class="status-item">Saving recording…</span>';
  // Clicking stops it, as the extension's status bar item does.
  return `<button class="status-item status-err" data-action="audio-record-stop" title="Recording to ${esc(rec.file)}. Click to stop.">● REC <span id="audio-rec-status">${clock((Date.now() - rec.started) / 1000)}</span></button>`;
}
