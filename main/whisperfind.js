'use strict';
// Which Whisper is on this computer: whisper.cpp's program and its model files, the Python command (or a python that has it) and the
// models it has downloaded. It only looks: nothing is downloaded or changed. When something is missing, guide() has the commands for it,
// which the person runs themselves.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { findExecutable } = require('./audio');

// `*` stands for any part of one folder's name. ~ is the home folder. For what isn't on the PATH, or not yet on that of a running app.
const PYTHONS = {
  darwin: ['~/.local/bin', '~/Library/Python/*/bin', '/Library/Frameworks/Python.framework/Versions/*/bin'],
  linux: ['~/.local/bin'],
  win32: ['~/.local/bin', '~/AppData/Roaming/Python/Python*/Scripts', '~/AppData/Local/Programs/Python/Python*/Scripts', '~/AppData/Local/Python/*/Scripts',
    '~/AppData/Local/Packages/PythonSoftwareFoundation.Python.*/LocalCache/local-packages/Python*/Scripts', 'C:/Python*/Scripts'],
};
const envs = (bin) => ['~/.venv', '~/venv', ...['anaconda3', 'miniconda3', 'miniforge3'].flatMap((c) => [`~/${c}`, `~/${c}/envs/*`]), '~/.pyenv/versions/*'].map((d) => `${d}/${bin}`);
const CPP = ['~/whisper.cpp', '~/whisper.cpp/Release', '~/whisper.cpp/build/bin', '~/whisper.cpp/build/bin/Release', '~/scoop/shims'];
const CPP_MODELS = ['~', '~/whisper.cpp', '~/whisper.cpp/models', '~/.cache/whisper.cpp', '~/models', '~/whisper', '~/whisper/models', '~/Documents', '~/Downloads'];

const listOf = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
function expand(pattern, home) {
  const parts = pattern.replace(/^~(?=\/|$)/, () => home.replace(/\\/g, '/')).split('/');
  let dirs = [parts[0] ? `${parts[0]}${path.sep}` : path.sep];
  for (const part of parts.slice(1)) {
    if (!part) continue;
    if (!part.includes('*')) { dirs = dirs.map((d) => path.join(d, part)); continue; }
    const fits = new RegExp(`^${part.split('*').map((s) => s.replace(/[.\\+?^${}()|[\]]/g, '\\$&')).join('.*')}$`, 'i');
    dirs = dirs.flatMap((d) => listOf(d).filter((n) => fits.test(n)).sort().reverse().map((n) => path.join(d, n)));
  }
  return dirs;
}

// The size that suits speaking best first: quick, and good enough. One for English only is better at English, and no use for anything else.
const SIZES = [/base/, /small/, /turbo/, /medium/, /large/, /tiny/];
const nameOf = (model) => path.basename(model).replace(/^ggml-|\.(bin|pt)$/g, '');
const isEnglish = (model) => /\.en\b/.test(nameOf(model));
function sorted(models, english) {
  const rank = (m) => { const n = SIZES.findIndex((s) => s.test(nameOf(m))); return (n < 0 ? SIZES.length : n) * 2 + (isEnglish(m) === english ? 0 : 1) + (!english && isEnglish(m) ? 100 : 0); };
  return [...models].sort((a, b) => rank(a) - rank(b));
}

const isFaster = (program) => /ctranslate2|faster/i.test(path.basename(program || ''));
const cacheOf = (home, env) => env.XDG_CACHE_HOME || path.join(home, '.cache');
// The names of the models that Python's Whisper has downloaded. faster: whisper-ctranslate2's, which are kept elsewhere.
function downloaded({ faster = false, home = os.homedir(), env = process.env } = {}) {
  if (!faster) return listOf(path.join(cacheOf(home, env), 'whisper')).filter((n) => n.endsWith('.pt')).map((n) => n.slice(0, -3));
  const hub = env.HF_HUB_CACHE || path.join(env.HF_HOME || path.join(cacheOf(home, env), 'huggingface'), 'hub');
  return listOf(hub).flatMap((n) => { const m = /^models--.+--faster-whisper-(.+)$/.exec(n); return m && listOf(path.join(hub, n, 'snapshots')).some((s) => listOf(path.join(hub, n, 'snapshots', s)).includes('model.bin')) ? [m[1]] : []; });
}

// OpenAI's is a folder; another package called whisper, which has nothing to do with speech, is one file.
const HAS_WHISPER = 'import importlib.util as u; s = u.find_spec("whisper"); print("yes" if s and s.submodule_search_locations else "no")';
const pythonHasWhisper = (file) => new Promise((done) => { execFile(file, ['-c', HAS_WHISPER], { timeout: 10000, windowsHide: true, cwd: os.homedir() }, (err, out) => done(!err && /^yes/.test(out))); });

const LANGUAGES = 'en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue'.split(' ');
const codeOf = (language) => { const c = language.split(/[-_]/)[0].toLowerCase(), code = { nb: 'no', fil: 'tl' }[c] || c; return LANGUAGES.includes(code) ? code : ''; };

// language: the one spoken, as a code. → { platform, ready: [{ settings, name }], steps: [{ text, command }] }: ready to be tried, best first;
// steps are what is missing, only when none is ready. home, env, platform and hasWhisper are for tests.
async function find({ language = '' } = {}, { home = os.homedir(), env = process.env, platform = process.platform, hasWhisper = pythonHasWhisper } = {}) {
  const code = codeOf(language), english = !code || code === 'en';
  // Every place that has it: a second one may work where the first doesn't.
  const programs = (names, dirs, links = false) => { // links: a python in an environment is often a link to one outside, which has less
    const all = new Map(), add = (file) => { if (!file) return; let real = file; try { if (!links) real = fs.realpathSync(file); } catch { /* as it is */ } if (!all.has(real)) all.set(real, file); };
    for (const n of names) add(findExecutable(n, { env, platform }));
    for (const d of dirs.flatMap((x) => expand(x, home))) for (const n of names) add(findExecutable(n, { env: { PATH: d }, platform }));
    return [...all.values()];
  };
  const bins = [...(PYTHONS[platform] || PYTHONS.linux), ...envs(platform === 'win32' ? 'Scripts' : 'bin')];
  const cpp = programs(['whisper-cli', 'whisper-cpp'], CPP), python = programs(['whisper', 'whisper-ctranslate2'], bins);
  if (!python.some((f) => !isFaster(f))) {
    // macOS's own python3 is left out: without Apple's developer tools it opens a window that offers to install them.
    const homes = platform === 'win32' ? bins.map((d) => d.replace(/\/Scripts$/, '')) : bins;
    for (const f of programs(platform === 'win32' ? ['py', 'python'] : ['python3', 'python'], homes, true)) if (!(platform === 'darwin' && f.startsWith('/usr/bin/')) && await hasWhisper(f)) { python.push(f); break; }
  }
  const models = sorted(CPP_MODELS.flatMap((d) => expand(d, home)).flatMap((d) => listOf(d).filter((n) => /^ggml-.+\.bin$/.test(n) && !/silero|encoder/.test(n)).map((n) => path.join(d, n))), english);
  const ffmpeg = findExecutable('ffmpeg', { env, platform }), ready = [], lacking = [];
  const settings = (kind, program, model) => ({ kind, program, model, url: '', language: isEnglish(model) ? 'en' : code });
  for (const program of cpp) { if (models.length) ready.push({ name: `${path.basename(program)} with ${path.basename(models[0])}`, settings: settings('cpp', program, models[0]) }); else lacking.push({ kind: 'cpp', program }); }
  for (const program of python) {
    const faster = isFaster(program), [model] = sorted(downloaded({ faster, home, env }), english);
    if (model && (faster || ffmpeg)) ready.push({ name: `${path.basename(program)} with its model ${model}`, settings: settings('python', program, model) }); else if (!faster) lacking.push({ kind: 'python', program, model, ffmpeg });
  }
  if (!ready.length && models.length && !cpp.length) lacking.length = 0; // a model for whisper.cpp is there: the program for it is the shorter way
  return { platform, ready, partly: !!(cpp.length || python.length), steps: ready.length ? [] : guide({ platform, english, has: lacking[0], model: models[0], brew: !!findExecutable('brew', { env, platform }) }) };
}

// ---- getting one
const CPP_ZIP = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.1/whisper-bin-x64.zip'; // later releases may come without programs
const GGML = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
const PT = { base: 'ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e', 'base.en': '25a8566e1d0c1e2231d1c762132cd20e0f96a85d16145c3a00adf5d1ac670ead' }; // as in OpenAI's whisper/__init__.py
const FFMPEG = { darwin: 'brew install ffmpeg', win32: 'winget install Gyan.FFmpeg', linux: 'sudo apt install ffmpeg' };

// has: a program that is there but lacks something, { kind, model, ffmpeg }. The commands are for PowerShell on Windows, any shell elsewhere.
function guide({ platform, english, has = null, model = null, brew = true }) {
  const win = platform === 'win32', size = english ? 'base.en' : 'base', steps = [];
  const get = (url, to) => `${win ? 'curl.exe' : 'curl'} -fL --create-dirs -o "$HOME${win ? to.replace(/\//g, '\\') : to}" ${url}`;
  const needBrew = () => { if (platform === 'darwin' && !brew) steps.push({ text: 'Install Homebrew first, as its page says:', link: 'https://brew.sh' }); };
  const ggml = () => { if (!model) steps.push({ text: 'Download its model (about 150 MB):', command: get(`${GGML}ggml-${size}.bin`, `/.cache/whisper.cpp/ggml-${size}.bin`) }); };
  const pt = () => steps.push({ text: 'Download its model (about 150 MB):', command: get(`https://openaipublic.azureedge.net/main/whisper/models/${PT[size]}/${size}.pt`, `/.cache/whisper/${size}.pt`) });
  if (has?.kind === 'cpp') ggml();
  else if (has) {
    if (!has.ffmpeg) { needBrew(); steps.push({ text: 'Install ffmpeg, which the Python Whisper reads sound with:', command: FFMPEG[platform] || FFMPEG.linux }); }
    if (!has.model) pt();
  } else if (win) {
    steps.push({ text: 'Download whisper.cpp from its page on GitHub:', command: get(CPP_ZIP, '/whisper.cpp/whisper.zip') },
      { text: 'Unpack it into the same folder:', command: 'Expand-Archive -Force "$HOME\\whisper.cpp\\whisper.zip" "$HOME\\whisper.cpp"' }); ggml();
  } else if (platform === 'darwin') { needBrew(); steps.push({ text: 'Install whisper.cpp:', command: 'brew install whisper-cpp' }); ggml(); } else {
    steps.push({ text: 'Install what it needs:', command: 'sudo apt install pipx ffmpeg' }, { text: 'Install Whisper (a few GB):', command: 'pipx install openai-whisper' }); pt();
  }
  return steps;
}

module.exports = { find, guide, downloaded, isFaster };
