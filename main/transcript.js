'use strict';
// A meeting recording's text (whisper.js recognizes it): the page decodes the Opus tracks part by part, they're put together as WAVs
// for Whisper here, and the result is transcript.md next to the recording. The WAVs are deleted at the end.
const fs = require('fs');
const path = require('path');
const { oggWriter, packetsOf } = require('./oggopus');
const { wavHeader, RATE } = require('./whisper');
const { replaceFile } = require('./fsutil');

const PER_PACKET = RATE / 50, PART = 50 * 60 * 5, BEFORE = 4; // a packet is 20 ms; five minutes at a time, and a little before each so the decoder is settled
const QUIET = 100; // of 32768: below this nobody speaks
const WINDOW = RATE / 10;
const WHO = { me: 'Me', others: 'Others', mix: '' };

const stamp = (s) => { const n = Math.floor(s), h = Math.floor(n / 3600); return `${h ? `${h}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}` : Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
const plain = (t) => t.replace(/[\\`*_[\]<>|~$]/g, '\\$&');

// Whisper invents text in silence ("Thank you."), so what it hears where there's nothing is left out.
const heard = (levels, s) => { const to = Math.max(s.end, s.start + 0.1); for (let i = Math.floor(s.start * 10); i < Math.ceil(to * 10); i++) if (levels[i] > QUIET) return true; return s.end === 0; };

// How loud each tenth of a second of 16-bit sound is
function levelsOf(pcm) {
  const out = [];
  for (let i = 0; i < pcm.length; i += WINDOW) { let sum = 0; const to = Math.min(pcm.length, i + WINDOW); for (let k = i; k < to; k++) sum += pcm[k] * pcm[k]; out.push(Math.sqrt(sum / (to - i))); }
  return out;
}

// tracks: { me: [segments], others: […] } → what was said, in order; one person's sentences together, up to a minute
function turns(tracks) {
  const all = Object.entries(tracks).flatMap(([who, list]) => list.map((s) => ({ who, ...s }))).sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of all) {
    const last = out.at(-1);
    if (last && last.who === s.who && s.start - last.end < 2 && s.end - last.start < 60) { last.text += ` ${s.text}`; last.end = Math.max(last.end, s.end); } else out.push({ ...s });
  }
  return out;
}
function markdown({ title, started, seconds, tracks, by }) {
  const when = new Date(started).toLocaleString([], { dateStyle: 'long', timeStyle: 'short' }), said = turns(tracks);
  return [`# ${plain(title || `Meeting, ${when}`)}`, `${when}, ${stamp(seconds)} long. Written down on this computer by Whisper${by ? ` (${plain(by)})` : ''}, so check anything important against the recording.`,
    ...(said.length ? said.map((t) => `${WHO[t.who] ? `**${WHO[t.who]}** ` : ''}(${stamp(t.start)}) ${plain(t.text)}`) : ['Nothing was said that Whisper could make out.'])].join('\n\n') + '\n';
}

// meetings: createMeetings(); whisper: { run }. One at a time.
function createTranscripts({ meetings, whisper, progress = () => {} }) {
  let job = null; // { id, stop, tracks: { name: { packets, samples, levels, wav } } }
  const fileOf = (id) => path.join(meetings.folderOf(id), 'transcript.md');
  const work = (id) => path.join(meetings.folderOf(id), 'work');
  const clean = (id) => fs.rmSync(work(id), { recursive: true, force: true });
  const mine = (id) => { if (job?.id !== id) throw new Error('Stopped'); return job; };

  // Both people's own tracks when there are, else the mix. → { tracks: { name: parts } }
  function begin({ id }) {
    if (job) throw new Error('Another recording is being transcribed');
    const all = meetings.tracksOf(id), tracks = all.filter((t) => t !== 'mix').length ? all.filter((t) => t !== 'mix') : all;
    clean(id); fs.mkdirSync(work(id), { mode: 0o700 });
    job = { id, stop: new AbortController(), tracks: {} };
    try {
      for (const t of tracks) {
        const wav = path.join(work(id), `${t}.wav`), packets = packetsOf(fs.readFileSync(meetings.fileOf(id, t)));
        fs.writeFileSync(wav, wavHeader(packets.length * PER_PACKET * 2), { mode: 0o600 });
        job.tracks[t] = { packets, wav, levels: [], next: 0 };
      }
    } catch (err) { end(id); throw err; }
    return { tracks: Object.fromEntries(Object.entries(job.tracks).map(([t, x]) => [t, Math.ceil(x.packets.length / PART)])) };
  }
  // A part as an Ogg file of its own, and how many samples at its end are wanted
  function part({ id, track, n }) {
    const { packets } = mine(id).tracks[track], from = n * PART, some = packets.slice(Math.max(0, from - BEFORE), from + PART), w = oggWriter({ serial: 1 });
    return { bytes: Buffer.concat([w.head(), w.add(some), w.end()]), samples: Math.min(PART, packets.length - from) * PER_PACKET };
  }
  function sound({ id, track, n, pcm }) { // Int16Array
    const t = mine(id).tracks[track]; if (n !== t.next) throw new Error('A part is missing'); t.next++;
    for (const l of levelsOf(pcm)) t.levels.push(l);
    fs.appendFileSync(t.wav, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    return {};
  }
  async function write({ id, settings }) {
    const j = mine(id), info = meetings.infoOf(id), names = Object.keys(j.tracks), found = {};
    try {
      for (const [i, name] of names.entries()) {
        const t = j.tracks[name], length = t.packets.length / 50; t.packets = null;
        progress({ id, done: i / names.length });
        found[name] = t.levels.some((x) => x > QUIET) ? (await whisper.run(settings, t.wav, { signal: j.stop.signal, on: (s) => progress({ id, done: (i + Math.min(1, s / length)) / names.length }) })).filter((s) => heard(t.levels, s)) : [];
      }
      replaceFile(fileOf(id), markdown({ ...info, tracks: found, by: settings.model ? path.basename(settings.model).replace(/\.(bin|gguf|pt)$/i, '') : '' }), { mode: 0o600 });
      return { path: fileOf(id) };
    } finally { end(id); }
  }
  function end(id) { if (job?.id !== id) return {}; job.stop.abort(); job = null; clean(id); return {}; }
  const read = ({ id }) => ({ path: fileOf(id), text: fs.readFileSync(fileOf(id), 'utf8') });
  return { begin, part, sound, write, end, read, running: () => job?.id || null };
}

module.exports = { createTranscripts, markdown, turns, stamp, heard, levelsOf, QUIET };
