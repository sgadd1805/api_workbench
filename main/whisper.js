'use strict';
// Speech to text with the Whisper that is installed on this computer: whisper.cpp's whisper-cli, the Python command (or one that
// takes the same options), or a server that is running here. The sound never leaves the computer: an address that isn't this
// computer's own is refused, before and while connecting.
// run() takes a WAV on the disk (a meeting recording); hear() takes sound that is only in memory, and writes nothing to the disk.
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { killTree } = require('./logs');
const { findExecutable } = require('./audio');
const { downloaded, isFaster } = require('./whisperfind');

const RATE = 16000; // what Whisper listens to
const loopback = new net.BlockList(); loopback.addSubnet('127.0.0.0', 8); loopback.addAddress('::1', 'ipv6');
const isLoopback = (ip) => { const v = net.isIP(ip); return !!v && loopback.check(ip, v === 6 ? 'ipv6' : 'ipv4'); };

// A server's address → URL. A bare one gets whisper.cpp's path.
function localUrl(text) {
  let url; try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`); } catch { throw new Error('This is not an address. Example: http://127.0.0.1:8080'); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('The address has to start with http://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host !== 'localhost' && !isLoopback(host)) throw new Error(`${host} is not this computer. Recordings only go to a server on this computer: localhost or 127.0.0.1.`);
  if (url.pathname === '/') url.pathname = '/inference';
  return url;
}
// Names are looked up while connecting, so "localhost" can't be made to mean another computer either.
const localLookup = (name, options, done) => require('dns').lookup(name, { ...options, all: true }, (err, found) => {
  const here = (found || []).filter((x) => isLoopback(x.address));
  if (err || !here.length) { done(err || new Error(`${name} is not this computer`)); return; }
  if (options.all) done(null, here); else done(null, here[0].address, here[0].family);
});

// 16-bit mono sound → a WAV's header for `bytes` of it
function wavHeader(bytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(bytes, 40);
  return h;
}

// What any of them answers → [{ start, end, text }], in seconds
function segmentsOf(json) {
  const list = Array.isArray(json?.transcription) ? json.transcription.map((s) => ({ start: (s.offsets?.from ?? 0) / 1000, end: (s.offsets?.to ?? 0) / 1000, text: s.text }))
    : Array.isArray(json?.segments) ? json.segments.map((s) => ({ start: +s.start || 0, end: +s.end || 0, text: s.text }))
      : typeof json?.text === 'string' ? [{ start: 0, end: 0, text: json.text }] : null;
  if (!list) throw new Error(json?.error ? `Whisper: ${typeof json.error === 'string' ? json.error : json.error.message || JSON.stringify(json.error)}` : 'Whisper answered with something other than a transcript');
  return list.map((s) => ({ ...s, text: String(s.text ?? '').replace(/\s+/g, ' ').trim() })).filter((s) => s.text);
}

function commandOf({ kind, program, model, language }, wav, dir) {
  if (kind === 'python') {
    const module = /^(python[\d.]*|py)(\.exe)?$/i.test(path.basename(program)) ? ['-m', 'whisper'] : [];
    return { args: [...module, wav, ...(model ? ['--model', model] : []), '--output_dir', dir, '--output_format', 'json', ...(language ? ['--language', language] : [])], out: path.join(dir, `${path.parse(wav).name}.json`) };
  }
  const out = path.join(dir, 'out');
  return { args: ['-m', model, '-f', wav, '-l', language || 'auto', '-oj', '-of', out, '-np'], out: `${out}.json` };
}

// The same for sound that comes in on stdin, with the text read from what is printed. Python's always writes the text to a file too,
// after printing it: `block` is where, and hear() makes sure that it can't.
function pipedCommandOf({ kind, program, model, language }) {
  // -of names a file that isn't written without -oj and the like. Left out, its name would be "-" as well, and then nothing is printed.
  if (kind !== 'python') return { args: ['-m', model, '-f', '-', '-of', 'out', '-l', language || 'auto', '-np'], block: null };
  // OpenAI's hands the name to ffmpeg's command line; the others open it with ffmpeg's library, which has no "-".
  const input = isFaster(program) ? 'pipe:' : '-', { args } = commandOf({ kind, program: program || '', model, language }, input, '.');
  return { args, block: `${input}.json` };
}

const TIME = String.raw`(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)`, PRINTED = new RegExp(String.raw`^\[${TIME} --> ${TIME}\]\s*(.*)$`);
const secondsOf = (h, m, s) => (+h || 0) * 3600 + +m * 60 + +s.replace(',', '.');
// "[00:00:01.000 --> 00:00:02.500]  Hello" → [{ start, end, text }].
function printedSegments(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = PRINTED.exec(line.trim());
    if (m) out.push({ start: secondsOf(m[1], m[2], m[3]), end: secondsOf(m[4], m[5], m[6]), text: m[7].trim() });
  }
  return out.filter((s) => s.text);
}

const lastTime = (text) => { const m = [...text.matchAll(/-->\s*(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\]/g)].at(-1); return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : null; };

function programOf({ kind, program, model }) {
  const name = String(program || '').trim() || (kind === 'python' ? 'whisper' : 'whisper-cli');
  const file = path.isAbsolute(name) ? (fs.existsSync(name) ? name : null) : /[\\/]/.test(name) ? null : findExecutable(name);
  if (!file) throw new Error(`${name} was not found. Choose the program.`);
  if (kind !== 'python') {
    if (!model) throw new Error('Choose a model file (ggml-….bin).');
    if (!fs.existsSync(model)) throw new Error(`The model file is not there: ${model}`);
  }
  return file;
}

// One WAV → segments. on(seconds) as they are recognized. signal stops it.
async function run(settings, wav, { signal, on = () => {} } = {}) {
  if (settings.kind === 'server') return ask(settings, wav, signal);
  const file = programOf(settings), dir = path.dirname(wav), { args, out } = commandOf(settings, wav, dir);
  fs.rmSync(out, { force: true });
  let tail = '';
  const end = await runProgram(file, args, { cwd: dir, signal, offline: offlineFor(file, settings), onText: (d) => { tail = (tail + d).slice(-4000); const t = lastTime(tail); if (t !== null) on(t); } });
  if (end.code || end.sig || !fs.existsSync(out)) throw new Error(whyEnded(file, end, tail));
  return segmentsOf(JSON.parse(fs.readFileSync(out, 'utf8')));
}
const whyEnded = (file, { code, sig, err }, printed) => `${path.basename(file)} ${sig ? `was stopped (${sig})` : code ? `ended with code ${code}` : 'wrote no transcript'}. ${(err || printed).trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(-500)}`.trim();

// whisper-ctranslate2 asks huggingface.co about its model each time, also for one it has.
const offlineFor = (file, { kind, model }) => kind === 'python' && isFaster(file) && downloaded({ faster: true }).includes(model);
// input: what the program gets on stdin. offline: with offlineFor(). → { code, sig, err } once it has ended
function runProgram(file, args, { cwd, signal, input = null, offline = false, onText }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Stopped')); return; }
    const env = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...(offline && { HF_HUB_OFFLINE: '1' }) };
    // The Python command runs ffmpeg by name, which an app started from the Dock doesn't have in its path.
    const ffmpeg = findExecutable('ffmpeg'), key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = [env[key], path.dirname(file), ffmpeg && path.dirname(ffmpeg)].filter(Boolean).join(path.delimiter);
    const child = spawn(file, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let err = '';
    const stop = () => killTree(child, 'SIGKILL');
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8').on('data', onText);
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (e) => reject(new Error(`${path.basename(file)} could not be started: ${e.message}`)));
    child.on('close', (code, sig) => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) reject(new Error('Stopped')); else resolve({ code, sig, err });
    });
    if (input) { child.stdin.on('error', () => {}); child.stdin.end(input); } // it may end without reading all of it: its exit says why
  });
}

// 16-bit mono sound at RATE, in memory → segments. Neither the sound nor the text is written to the disk by this.
async function hear(settings, pcm, { signal } = {}) {
  const wav = Buffer.concat([wavHeader(pcm.length), pcm]);
  if (settings.kind === 'server') return ask(settings, wav, signal);
  const file = programOf(settings), { args, block } = pipedCommandOf({ ...settings, program: file }), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-workbench-whisper-'));
  // On Windows "pipe:.json" would be a stream of a file called "pipe", which a read-only one doesn't take.
  const stream = block && process.platform === 'win32' && block.includes(':') ? path.join(dir, block.split(':')[0]) : '';
  try {
    if (stream) fs.writeFileSync(stream, '', { mode: 0o444 }); else if (block) fs.mkdirSync(path.join(dir, block));
    let printed = '';
    const end = await runProgram(file, args, { cwd: dir, signal, input: wav, offline: offlineFor(file, settings), onText: (d) => { printed += d; } });
    // Python's ends by failing to write its file, some with an error code: then everything has been printed.
    const said = `${printed}\n${end.err}`, done = !!block && /\b(IsADirectory|Permission|FileExists)Error\b/.test(said) && said.includes(block);
    if (end.sig || (!done && (end.code || /^Skipping .* due to /m.test(printed)))) throw new Error(whyEnded(file, end, printed));
    return printedSegments(printed);
  } finally { if (stream) try { fs.chmodSync(stream, 0o666); } catch { /* not made */ } fs.rmSync(dir, { recursive: true, force: true }); }
}

// wav: a file's path, or the WAV itself
function ask({ url: address, model, language }, wav, signal) {
  const url = localUrl(address), edge = `----${crypto.randomBytes(16).toString('hex')}`;
  const field = (name, value) => `--${edge}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const head = Buffer.from([field('response_format', 'verbose_json'), field('temperature', '0'), model ? field('model', model) : '', language || url.pathname.endsWith('/inference') ? field('language', language || 'auto') : '',
    `--${edge}\r\nContent-Disposition: form-data; name="file"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n`].join(''));
  const foot = Buffer.from(`\r\n--${edge}--\r\n`), lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    // An agent of its own: no proxy. A redirect isn't followed.
    const req = lib.request(url, { method: 'POST', agent: new lib.Agent(), lookup: localLookup, signal, headers: { 'content-type': `multipart/form-data; boundary=${edge}`, 'content-length': head.length + (Buffer.isBuffer(wav) ? wav.length : fs.statSync(wav).size) + foot.length } }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d)); res.on('error', reject);
      res.on('end', () => {
        const body = Buffer.concat(parts).toString('utf8');
        try {
          let json = null; try { json = JSON.parse(body); } catch { /* told below */ }
          if (res.statusCode !== 200) throw new Error(`The Whisper server answered ${res.statusCode}${json?.error ? `: ${json.error.message || json.error}` : ''}`);
          resolve(segmentsOf(json));
        } catch (err) { reject(err); }
      });
    });
    req.on('error', (err) => reject(new Error(signal?.aborted ? 'Stopped' : err.code === 'ECONNREFUSED' ? `No server answers at ${url.origin}. Start it first.` : err.message || err.code)));
    req.write(head);
    if (Buffer.isBuffer(wav)) { req.write(wav); req.end(foot); return; }
    const file = fs.createReadStream(wav); file.on('error', (err) => req.destroy(err)); file.on('end', () => req.end(foot)); file.pipe(req, { end: false });
  });
}

// Two seconds of a quiet tone: the model is loaded and an answer comes back, whatever it says.
// memory: as hear() does it, which not every program can.
async function check(settings, { signal, memory = false } = {}) {
  const pcm = Buffer.alloc(RATE * 4), began = Date.now();
  for (let i = 0; i < RATE * 2; i++) pcm.writeInt16LE(Math.round(600 * Math.sin(i * 0.1)), i * 2);
  const took = () => ({ seconds: (Date.now() - began) / 1000 });
  if (memory) { await hear(settings, pcm, { signal }); return took(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-workbench-whisper-')), wav = path.join(dir, 'test.wav');
  try { fs.writeFileSync(wav, Buffer.concat([wavHeader(pcm.length), pcm])); await run(settings, wav, { signal }); return took(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { run, hear, check, pipedCommandOf, printedSegments, localUrl, localLookup, isLoopback, segmentsOf, commandOf, lastTime, wavHeader, RATE };
