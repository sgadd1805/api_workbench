// Finding the Whisper on this computer (main/whisperfind.js), and the page trying what was found until one works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { find, guide, downloaded } = require('../main/whisperfind.js');
const windows = process.platform === 'win32' && 'the stand-ins are for macOS and Linux';
function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'find-whisper-')), bin = path.join(dir, 'bin'); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); fs.mkdirSync(bin);
  const put = (file) => { const f = path.join(dir, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '', { mode: 0o755 }); return f; };
  // platform: one without folders of its own, so that what this computer has isn't found
  return { put, look: (language = '', hasWhisper = async () => false) => find({ language }, { home: dir, env: { PATH: bin }, platform: 'test', hasWhisper }) };
}

test('whisper.cpp: the program and the model that suits the language', { skip: windows }, async (t) => {
  const { put, look } = home(t);
  assert.deepEqual((await look()).ready, []);
  const program = put('whisper.cpp/build/bin/whisper-cli'); assert.match((await look()).steps.map((s) => s.command).join(), /^curl [^,]*ggml-base\.en\.bin$/, 'only the model is missing');
  for (const m of ['ggml-large-v3.bin', 'ggml-base.bin', 'ggml-base.en.bin', 'ggml-tiny.en.bin', 'ggml-silero-v5.bin']) put(`Downloads/${m}`);
  const of = async (l) => { const r = await look(l); assert.deepEqual(r.steps, []); const { settings: s } = r.ready[0]; assert.equal(s.program, program); return [path.basename(s.model), s.language]; };
  assert.deepEqual(await of('en-GB'), ['ggml-base.en.bin', 'en']); assert.deepEqual(await of('nb-NO'), ['ggml-base.bin', 'no']); assert.deepEqual(await of('xx'), ['ggml-base.en.bin', 'en']);
});

test('Python: only with a model that it has, and with ffmpeg; nothing would be downloaded by trying it', { skip: windows }, async (t) => {
  const { put, look } = home(t), program = put('.local/bin/whisper');
  let r = await look('en'); assert.deepEqual([r.ready.length, r.partly, r.steps.length], [0, true, 2]); assert.match(r.steps[0].command, /ffmpeg/); assert.match(r.steps[1].command, /\/base\.en\.pt$/);
  put('.cache/whisper/base.pt'); r = await look('en'); assert.deepEqual([r.ready.length, r.steps.length], [0, 1]);
  put('bin/ffmpeg'); r = await look('en');
  assert.deepEqual(r.ready[0].settings, { kind: 'python', program, model: 'base', url: '', language: 'en' });
  put('.local/bin/whisper-ctranslate2'); assert.equal((await look()).ready.length, 1);
  put('.cache/huggingface/hub/models--Systran--faster-whisper-small/snapshots/abc/model.bin'); assert.deepEqual((await look()).ready.map((x) => x.settings.model), ['base', 'small']);
});

test('Python: a python that has it, also one in an environment', { skip: windows }, async (t) => {
  const { put, look } = home(t); put('bin/ffmpeg'); put('.cache/whisper/small.pt'); const outside = put('bin/python3'), inside = put('venv/bin/python3'); fs.rmSync(inside); fs.symlinkSync(outside, inside);
  assert.deepEqual((await look()).ready, []);
  assert.equal((await look('', async (f) => f === inside)).ready[0].settings.program, inside);
});

test('what to run when there is none', () => {
  const all = (o) => guide({ english: true, ...o }).map((s) => s.command || s.link);
  const win = all({ platform: 'win32' }); assert.equal(win.length, 3); assert.match(win[0], /^curl\.exe .*"\$HOME\\whisper\.cpp\\whisper\.zip" https:/); assert.match(win[2], /ggml-base\.en\.bin$/);
  assert.deepEqual(all({ platform: 'darwin', brew: false }).slice(0, 2), ['https://brew.sh', 'brew install whisper-cpp']);
  assert.equal(all({ platform: 'darwin', model: '/m.bin' }).length, 1); assert.match(all({ platform: 'linux', english: false }).at(-1), /\/base\.pt$/);
  assert.deepEqual(downloaded({ home: '/nowhere', env: {} }), []);
});

test('the page tries them in turn, fills in only the one that works, and says what is missing', async () => {
  let ready = [], steps = [], broken = ['a']; const asked = [];
  globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: { append() {} }, createElement: () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, append() {}, addEventListener() {}, querySelector: () => null, remove() {} }) };
  globalThis.window = { addEventListener() {}, electronAPI: { storageSet() {}, whisperFind: async (q) => { asked.push(q.language); return { ok: true, platform: 'win32', ready, steps, partly: false }; }, dictateCheck: async (x) => { asked.push(x); return broken.includes(x.settings.program) ? { ok: false, error: 'no <model>' } : { ok: true, seconds: 1.5 }; } } };
  const { DB, S, normalizeDB } = await import('../renderer/app/store.js'), { whisperHtml, whisperSet } = await import('../renderer/app/views/transcripts.js');
  const { findWhisper, transcriptActions, onWhisperInput } = await import('../renderer/app/actions/transcripts.js');
  const one = (program) => ({ name: `${program} <b>`, settings: { kind: 'python', program, model: 'base', url: '', language: 'en' } });
  Object.assign(DB, normalizeDB({ projects: [] })); DB.settings.audio.whisper = { kind: 'cpp', program: 'mine', model: '', url: '', language: 'de' };
  steps = [{ text: 'Get it:', command: 'curl.exe "x<y"' }]; assert.equal(await findWhisper(), false);
  assert.equal(asked[0], 'de'); assert.equal(whisperSet().program, 'mine', 'nothing found changes nothing');
  assert.match(whisperHtml(), /No Whisper was found[\s\S]*in PowerShell[\s\S]*curl\.exe &quot;x&lt;y&quot;[\s\S]*data-action="copy-text"/); assert.match(whisperHtml(), />Look again</);
  steps = []; ready = [one('a')]; assert.equal(await findWhisper(), false); assert.equal(whisperSet().program, 'mine'); assert.match(whisperHtml(), /its test failed[\s\S]*no &lt;model&gt;/);
  ready = [one('a'), one('b'), one('c')]; asked.length = 0; assert.equal(await findWhisper({ memory: true }), true);
  assert.deepEqual(asked.slice(1).map((x) => [x.settings.program, x.memory, x.wait]), [['a', true, 120], ['b', true, 120]]); assert.equal(whisperSet().program, 'b');
  assert.match(whisperHtml(), /Found b &lt;b&gt;\. It works[\s\S]*Also on this computer/); assert.doesNotMatch(whisperHtml(), /b <b>/);
  await transcriptActions['whisper-use']({ i: '1' }); assert.equal(whisperSet().program, 'c'); assert.equal(S.transcripts.tested.ok, true);
  const run = findWhisper(); onWhisperInput({ id: 'whisper-program', value: 'typed' }); assert.equal(await run, false); assert.equal(whisperSet().program, 'typed', 'what is typed meanwhile stays');
});
