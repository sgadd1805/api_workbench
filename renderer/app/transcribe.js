// A meeting recording → text: each track is decoded here to what Whisper listens to (16 kHz, 16 bits), five minutes at a time so a
// long one doesn't fill the memory, and main/transcript.js has Whisper write it down.
const RATE = 16000;
const call = async (name, args) => { const r = await window.electronAPI.meeting(name, args); if (!r.ok) throw new Error(r.error); return r; };

// The last `samples` samples of a decoded part, as 16-bit numbers. The part starts a little early, for the decoder.
export function lastSamples(data, samples) {
  const out = new Int16Array(samples), from = data.length - samples;
  for (let i = Math.max(0, -from); i < samples; i++) out[i] = Math.max(-1, Math.min(1, data[from + i])) * 32767;
  return out;
}

// on(done 0–1, step). → { path } of the Markdown file
export async function transcribe(id, settings, on) {
  const { tracks } = await call('textbegin', { id });
  try {
    const ctx = new OfflineAudioContext(1, 1, RATE), all = Object.values(tracks).reduce((a, b) => a + b, 0);
    let n = 0;
    for (const [track, parts] of Object.entries(tracks)) for (let i = 0; i < parts; i++) {
      on(0, `Preparing the sound (${Math.round((n++ / all) * 100)}%)`);
      const { bytes, samples } = await call('textpart', { id, track, n: i });
      const sound = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      await call('textsound', { id, track, n: i, pcm: lastSamples(sound.getChannelData(0), samples) });
    }
    on(0, 'Whisper is loading its model');
    return await call('textwrite', { id, settings });
  } catch (err) { await window.electronAPI.meeting('textend', { id }); throw err; }
}
