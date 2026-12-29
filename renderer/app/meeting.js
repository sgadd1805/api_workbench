// Records a meeting: the microphone and the computer's own sound, each as a track of its own and both mixed, encoded here as Opus and
// written by main/meetings.js about once a second. Starts only from record(), and says everything that changes through `on`.
const RATE = 48000, BITRATE = { me: 32000, others: 32000, mix: 48000 };
const api = () => window.electronAPI;
const loud = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

let live = null; // the recording under way

async function call(name, args) { const r = await api().meeting(name, args); if (!r.ok) throw new Error(r.error); return r; }

const MIC_ERRORS = { NotFoundError: 'No microphone was found.', NotAllowedError: 'The system doesn\'t let this app use the microphone.', NotReadableError: 'The microphone is in use by something that doesn\'t share it.' };

// The chosen microphone, once main/meetings.js has let the page have it ('arm'). raw: without the clean-up for speech
export function openMicrophone(micId = '', { raw = false } = {}) {
  const audio = { echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw, ...(micId && { deviceId: { exact: micId } }) };
  return navigator.mediaDevices.getUserMedia({ audio }).catch((err) => {
    if (err.name === 'OverconstrainedError') throw new Error('The chosen microphone isn\'t connected. Choose another.');
    throw new Error(MIC_ERRORS[err.name] || `The microphone could not be used: ${err.message}`);
  });
}

// { mic, micId, computer, title } → { id, started, tracks }. on: { level({ me, others }), lost(track, why), failed(error) }
export async function record({ mic = true, micId = '', computer = true, title = '' }, on) {
  if (live) throw new Error('Already recording');
  const m = live = { on, streams: {}, encoders: {}, packets: {}, pausedFor: 0, pausedAt: 0 };
  try {
    await call('arm', { mic, computer });
    if (mic) m.streams.me = await openMicrophone(micId);
    if (computer) {
      try {
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: loud });
        for (const t of s.getVideoTracks()) { t.stop(); s.removeTrack(t); }
        // macOS gives a track that has already ended when it isn't allowed.
        await new Promise((r) => setTimeout(r, 300));
        if (s.getAudioTracks()[0]?.readyState === 'live') m.streams.others = s;
      } catch { /* told below */ }
      if (!m.streams.others) { if (!mic) throw new Error('The computer\'s sound could not be recorded.'); on.lost('others', 'start'); }
    }
    if (live !== m) throw new Error('Stopped');
    // No output device: a clock of its own, and nothing is played.
    m.ctx = new AudioContext({ sampleRate: RATE, sinkId: { type: 'none' } });
    await m.ctx.audioWorklet.addModule(new URL('./meeting-worklet.js', import.meta.url));
    m.node = new AudioWorkletNode(m.ctx, 'meeting', { numberOfInputs: 2, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    m.node.connect(m.ctx.destination);
    for (const [i, name] of ['me', 'others'].entries()) if (m.streams[name]) {
      m.ctx.createMediaStreamSource(m.streams[name]).connect(m.node, 0, i);
      m.streams[name].getAudioTracks()[0].addEventListener('ended', () => { if (live === m && !m.ending) { delete m.streams[name]; on.lost(name, 'later'); } });
    }
    const tracks = Object.keys(m.streams).length > 1 ? ['mix', 'me', 'others'] : Object.keys(m.streams);
    const { id, started } = await call('start', { title, tracks });
    Object.assign(m, { id, started, tracks });
    for (const t of tracks) {
      m.packets[t] = [];
      m.encoders[t] = new AudioEncoder({ output: (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); m.packets[t].push(b); }, error: (err) => fail(m, err) });
      m.encoders[t].configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: BITRATE[t], opus: { application: t === 'mix' ? 'audio' : 'voip', frameDuration: 20000 } });
    }
    let at = 0;
    m.node.port.onmessage = ({ data }) => {
      if (live !== m || m.ending) return;
      for (const t of tracks) {
        const a = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: data[t].length, numberOfChannels: 1, timestamp: Math.round(at / RATE * 1e6), data: data[t] });
        m.encoders[t].encode(a); a.close();
      }
      at += data.me.length;
      on.level(data.level);
    };
    m.timer = setInterval(() => send(m), 1000);
    return { id, started, tracks };
  } catch (err) { release(m); if (live === m) live = null; if (m.id) call('finish').catch(() => {}); else call('disarm').catch(() => {}); throw err; }
}

function send(m) {
  const packets = m.packets; if (!Object.values(packets).some((l) => l.length)) return m.sent;
  m.packets = Object.fromEntries(Object.keys(packets).map((t) => [t, []]));
  m.sent = Promise.resolve(m.sent).then(() => call('write', { id: m.id, packets })).catch((err) => fail(m, err));
  return m.sent;
}
function fail(m, err) { if (live !== m || m.failed) return; m.failed = true; m.on.failed(err.message); }

function release(m) {
  clearInterval(m.timer);
  for (const s of Object.values(m.streams)) for (const t of s.getTracks()) t.stop();
  m.node?.disconnect(); m.ctx?.close().catch(() => {});
}

export function pause(on) {
  if (!live?.node || on === !!live.pausedAt) return;
  if (on) live.pausedAt = Date.now(); else { live.pausedFor += Date.now() - live.pausedAt; live.pausedAt = 0; }
  live.node.port.postMessage({ paused: on });
}
// Seconds recorded so far, without the pauses
export const elapsed = () => (live?.started ? Math.max(0, ((live.pausedAt || Date.now()) - live.started - live.pausedFor) / 1000) : 0);

// → the finished recording, or null
export async function stop() {
  const m = live; if (!m || m.ending) return null;
  m.ending = true;
  try { await Promise.all(Object.values(m.encoders).map((e) => (e.state === 'configured' ? e.flush() : null))); } catch { /* what was encoded is kept */ }
  release(m);
  await send(m);
  for (const e of Object.values(m.encoders)) if (e.state !== 'closed') e.close();
  if (live === m) live = null;
  return m.id ? (await call('finish')).meeting : null;
}
