// The Audio page and its status bar item render (no DOM needed): missing tools, a recording under way and saved,
// text as sound, and decode results. Values are escaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { bars } = await import('../renderer/app/wave.js');
const { audioPageHtml, audioStatusItem, clock } = await import('../renderer/app/views/audio.js');

Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } });
normalizeDB(DB);
const status = (o = {}) => ({ platform: 'darwin', recorder: 'ffmpeg', player: 'afplay', install: 'brew install ffmpeg', players: ['afplay', 'ffplay'], bauds: ['fast', 50, 100, 200, 400], recording: null, playing: false, ...o });
const reset = () => Object.assign(S.audio, { status: status(), recording: null, last: null, text: '', playing: false, saving: false, decoding: false, decoded: null, error: '' });

test('settings get defaults: the default microphone at the Fast speed', () => {
  assert.deepEqual(DB.settings.audio, { device: '', baud: 'fast' });
  const older = { projects: [], settings: { audio: { baud: 100 } } }; normalizeDB(older); assert.equal(older.settings.audio.baud, 'fast', 'what every one had before');
  const chosen = { projects: [], settings: { audio: { baud: 100, baudSet: true } } }; normalizeDB(chosen); assert.equal(chosen.settings.audio.baud, 100);
  const db = { projects: [], settings: { audio: { baud: 400 } } };
  normalizeDB(db);
  assert.deepEqual(db.settings.audio, { device: '', baud: 400 }, 'what was set is kept');
});

test('ready: Record, the microphone field, Play / Save disabled until there is text, Decode', () => {
  reset();
  const html = audioPageHtml();
  assert.match(html, /data-action="audio-record"(?![^>]*disabled)/);
  assert.match(html, /id="audio-device"[^>]*placeholder="System default"/);
  assert.match(html, /avfoundation -list_devices/, 'how to name a microphone on macOS');
  assert.match(html, /data-action="audio-play" disabled/);
  assert.match(html, /data-action="audio-save" disabled/);
  assert.match(html, /<option value="fast" selected>Fast</);
  assert.match(html, /data-action="audio-decode">Decode a WAV…/);
  S.audio.text = 'hi <b>';
  const typed = audioPageHtml();
  assert.match(typed, /data-action="audio-play" >/);
  assert.match(typed, />hi &lt;b&gt;<\/textarea>/);
});

test('no ffmpeg or sox, and no player: says what to install, and Record is off', () => {
  reset();
  S.audio.status = status({ recorder: null, player: null });
  S.audio.text = 'x';
  const html = audioPageHtml();
  assert.match(html, /Recording needs ffmpeg \(or sox\)/);
  assert.match(html, /<code>brew install ffmpeg<\/code> <button class="link-btn" data-action="audio-copy-install">/);
  assert.match(html, /data-action="audio-record" disabled/);
  assert.match(html, /Playing sound needs one of afplay, ffplay/);
  assert.match(html, /data-action="audio-play" disabled/);
  assert.match(html, /data-action="audio-save" >/, 'saving a WAV needs no player');
  S.audio.status = status({ recorder: null, platform: 'win32', install: 'winget install ffmpeg' });
  assert.match(audioPageHtml(), /Recording needs ffmpeg, which/);
});

test('recording: Stop, the time, the file; then the saved file with Open, Show in Finder and Decode', () => {
  reset();
  S.audio.recording = { file: '/tmp/a<b>.wav', started: Date.now() - 65000, stopping: false };
  const html = audioPageHtml();
  assert.match(html, /data-action="audio-record-stop" >/);
  assert.match(html, /id="audio-rec-time">1:05</);
  assert.match(html, /Recording to \/tmp\/a&lt;b&gt;\.wav/);
  assert.match(html, /id="audio-device"[^>]*disabled/, 'the microphone can\'t change mid-recording');
  assert.match(audioStatusItem(), /data-action="audio-record-stop"[^>]*Click to stop\.">● REC <span id="audio-rec-status">1:05</);
  S.audio.recording.stopping = true;
  assert.match(audioPageHtml(), /data-action="audio-record-stop" disabled[^]*Saving…/);
  assert.equal(audioStatusItem(), '<span class="status-item">Saving recording…</span>', 'not clickable while it saves');

  S.audio.recording = null;
  S.audio.last = { file: '/tmp/take.wav', seconds: 12, wav: true };
  const saved = audioPageHtml();
  assert.match(saved, /Saved <code>take\.wav<\/code> \(0:12\)/);
  assert.match(saved, /data-action="audio-open" data-file="\/tmp\/take\.wav"/);
  assert.match(saved, /data-action="audio-reveal" data-file="\/tmp\/take\.wav">Show in Finder/);
  assert.match(saved, /data-action="audio-decode" data-file="\/tmp\/take\.wav">Decode message/);
  S.audio.last = { file: '/tmp/take.m4a', seconds: 3, wav: false };
  assert.doesNotMatch(audioPageHtml(), /Decode message/, 'only WAVs decode');
  assert.equal(audioStatusItem(), '', 'nothing in the status bar when not recording');
});

test('playing, saving and decoding show their progress; decode results: text with Copy, or bytes with Save', () => {
  reset();
  Object.assign(S.audio, { text: 'x', playing: true, saving: true, decoding: true });
  const busy = audioPageHtml();
  assert.match(busy, /data-action="audio-play-stop"/);
  assert.match(busy, /data-action="audio-save" disabled>Saving…/);
  assert.match(busy, /data-action="audio-decode-cancel"/);

  reset();
  S.audio.decoded = { ok: true, file: '/x/m.wav', text: 'Hello <world>', bytes: 13, baud: 100 };
  const text = audioPageHtml();
  assert.match(text, /<code>m\.wav<\/code>: 13 bytes at 100 baud, SHA-256 verified/);
  assert.match(text, /<pre class="resp-body audio-decoded">Hello &lt;world&gt;<\/pre>/);
  assert.match(text, /data-action="audio-copy-text"/);
  S.audio.decoded = { ok: true, file: 'C:\\x\\b.wav', binary: true, bytes: 5, baud: 400 };
  const bin = audioPageHtml();
  assert.match(bin, /<code>b\.wav<\/code> holds 5 bytes that aren't text/);
  assert.match(bin, /data-action="audio-save-decoded"/);
});

test('clock: minutes and seconds', () => {
  assert.deepEqual([clock(0), clock(9.6), clock(65), clock(-3)], ['0:00', '0:10', '1:05', '0:00']);
});

test('a wave of the sound while recording, for the file and for each track of a meeting', () => {
  reset();
  assert.doesNotMatch(audioPageHtml(), /<sound-wave/);
  S.audio.recording = { file: '/tmp/a.wav', started: Date.now(), stopping: false, wave: true };
  assert.match(audioPageHtml(), /<sound-wave name="file" role="img" aria-label="Sound wave: the microphone">/);
  S.audio.recording = null;
  S.meetings.now = { tracks: ['mix', 'me', 'others'], paused: false, stopping: false, heard: {}, lost: {} };
  const html = audioPageHtml();
  S.meetings.now = null;
  assert.match(html, /<sound-wave name="me"[^>]*My microphone/);
  assert.match(html, /<sound-wave name="others"/);
});

test('the wave: the newest level at the right, louder is taller, silence is a line, and no more than fits', () => {
  assert.deepEqual(bars([0, 0.25, 1], 11, 40), [{ x: 8, y: 0, height: 40 }, { x: 4, y: 10, height: 20 }, { x: 0, y: 19.5, height: 1 }]);
  assert.equal(bars(Array(500).fill(0.5), 100, 40).length, 25);
  assert.deepEqual(bars([], 100, 40), []);
});
