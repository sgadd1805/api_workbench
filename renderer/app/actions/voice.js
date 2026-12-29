// Speaking to the Claude chat instead of typing: the microphone listens until Done, the Whisper on this computer writes down what was said
// (main/dictate.js), and the text goes into the message box to look at before it is sent. The sound is only ever in memory.
// A message played as tones (Play Text as Sound) is decoded the same way, also without a Whisper.
import { notify } from '../../shared/notify.js';
import { spotOf, voice } from '../chats.js';
import { lastSamples } from '../transcribe.js';
import { openMicrophone } from '../meeting.js';
import { DB, S } from '../store.js';
import { clock } from '../views/meetings.js';
import { whisperReady } from '../views/transcripts.js';
import { addToWave, clearWave } from '../wave.js';
import { openMenu } from '../views/menu.js';
import { cardsOf, fit, focusBox, openSetup, redrawCards } from './chat.js';
import { whisperSettings } from './transcripts.js';

const RATE = 16000, LONGEST = 10 * 60; // seconds
const api = () => window.electronAPI;
const must = async (answer) => { const r = await answer; if (!r.ok) throw new Error(r.error); return r; };
let turn = 0, timer = null, mic = null; // turn: a new number for each time, so that what a cancelled one still gets is dropped

// ---- the microphone in the page (the desktop app)
async function openHere() {
  const m = { parts: [], raw: [], streams: [] };
  try {
    await must(api().meeting('arm', { mic: true }));
    try { for (const raw of [false, true]) m.streams.push(await openMicrophone(DB.settings.audio.micId || '', { raw })); } finally { api().meeting('disarm', {}); }
    m.ctx = new AudioContext({ sampleRate: RATE, sinkId: { type: 'none' } });
    await m.ctx.audioWorklet.addModule(new URL('../meeting-worklet.js', import.meta.url));
    m.node = new AudioWorkletNode(m.ctx, 'meeting', { numberOfInputs: 2, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    m.node.port.onmessage = ({ data }) => { m.parts.push(lastSamples(data.me, data.me.length)); m.raw.push(lastSamples(data.others, data.others.length)); addToWave('voice', Math.max(data.level.me, data.level.others)); };
    m.node.connect(m.ctx.destination); for (const [i, s] of m.streams.entries()) m.ctx.createMediaStreamSource(s).connect(m.node, 0, i);
    return m;
  } catch (err) { close(m); throw err; }
}
function close(m) { for (const s of m?.streams || []) for (const t of s.getTracks()) t.stop(); m?.node?.disconnect(); m?.ctx?.close().catch(() => {}); }
export function joined(parts) { const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; }

// ---- one time of speaking
function set(state, chat = voice.chat) {
  const s = spotOf(voice.chat || chat); Object.assign(voice, { state, chat: state ? chat : null });
  if (s) { redrawCards(s); for (const c of cardsOf(s)) { const el = c.querySelector('textarea'); if (el) fit(el); } }
  return s;
}
function over() { turn++; clearInterval(timer); timer = null; close(mic); mic = null; return set(''); }
function failed(err) { over(); notify(err.message, 'error', 10000); }

async function setUp() { S.transcripts.setup = true; notify('First choose the Whisper that writes down what you say.', 'info', 6000); await openSetup(); document.getElementById('whisper-setup')?.scrollIntoView({ block: 'center' }); }
function start(d, el) {
  if (voice.chat || !spotOf(d.chat)) return null;
  if (whisperReady()) return listen(d);
  return openMenu([{ label: 'Set up Whisper, to speak…', run: setUp }, { label: 'Listen for an encoded message', run: () => listen(d) }], el);
}
async function listen(d) {
  const me = ++turn; clearWave('voice'); set('starting', d.chat);
  try {
    const { page } = await must(api().dictateStart({}));
    const m = page ? await openHere() : null; if (turn !== me) { close(m); return null; }
    mic = m; if (m) m.streams[0].getAudioTracks()[0].addEventListener('ended', () => { if (mic === m && voice.state === 'listening') done(); });
    voice.since = Date.now(); set('listening'); focusBox(spotOf(d.chat));
    timer = setInterval(tick, 250);
  } catch (err) { if (turn === me) failed(err); }
  return null;
}
// It only listens where that can be seen: once its chat is left or covered, what was said so far is written down.
const seen = () => !document.hidden && [...document.querySelectorAll('.ai-voice')].some((el) => el.offsetParent);
function tick() {
  const t = (Date.now() - voice.since) / 1000;
  for (const el of document.querySelectorAll('.ai-voice-time')) el.textContent = clock(t);
  if (t >= LONGEST) { notify('Stopped listening after 10 minutes.'); done(); } else if (!seen()) done();
}
async function done() {
  if (voice.state !== 'listening') return;
  const me = turn, s = spotOf(voice.chat), m = mic; clearInterval(timer); timer = null; mic = null; close(m); set('writing');
  try {
    const spoken = whisperReady(), { text, encoded } = await must(api().dictateHear({ settings: spoken ? whisperSettings() : null, baud: DB.settings.audio.baud || 100, ...(m && { pcm: joined(m.parts), raw: joined(m.raw) }) })); if (turn !== me) return;
    if (text && s) s.draft = `${s.draft}${s.draft && !/\s$/.test(s.draft) ? ' ' : ''}${text}`;
    over(); if (!text) notify(spoken ? 'Nothing was heard.' : 'No encoded message was heard.'); else { if (encoded) notify('Decoded the message. Look at it before you send it.'); if (s) focusBox(s); }
  } catch (err) { if (turn === me) failed(err); }
}
export const voiceActions = {
  'voice-start': start,
  'voice-done': () => done(),
  'voice-cancel'() { const s = over(); api().dictateCancel(); if (s) focusBox(s); },
};
export function initVoice() {
  api().dictateCancel(); // of the page before a reload
  api().onDictate(({ level, lost }) => { if (lost) { if (voice.state === 'listening') failed(new Error(lost)); } else if (voice.state === 'listening') addToWave('voice', level); });
}
