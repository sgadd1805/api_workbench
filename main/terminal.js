'use strict';
// The Terminal panel's shells: each runs in a pseudo-terminal (node-pty), so prompts, colours, line editing and full-screen programs
// work as in any terminal. The page (renderer/app/terminal.js) draws them with xterm.js. Also: which shells there are, and running one
// command line in a shell without a terminal (shellCommand; tasks and logs use it).
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const WIN = process.platform === 'win32';
const open = new Map(); // id → { pty, shell, sender, waiting: text not sent yet, unread: characters the page hasn't drawn, timer }

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const onPath = (exe) => (process.env.PATH || '').split(path.delimiter).some((d) => exists(path.join(d, exe)));

// Shells available on this machine: [{ id, label }]; the first is the default.
function listShells() {
  if (WIN) {
    const shells = [{ id: 'cmd', label: 'Command Prompt (cmd)' }, { id: 'powershell', label: 'Windows PowerShell' }];
    if (onPath('pwsh.exe')) shells.push({ id: 'pwsh', label: 'PowerShell 7 (pwsh)' });
    // For everyone, for one user (no administrator needed), or wherever the git on PATH is (…\\Git\\cmd\\git.exe)
    const besideGit = (process.env.PATH || '').split(path.delimiter).filter((d) => exists(path.join(d, 'git.exe'))).map((d) => path.join(d, '..', 'bin', 'bash.exe'));
    const gitBash = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe', path.join(process.env.LOCALAPPDATA || 'C:\\', 'Programs', 'Git', 'bin', 'bash.exe'), ...besideGit].find(exists);
    if (gitBash) shells.push({ id: 'gitbash', label: 'Git Bash', path: gitBash });
    return shells;
  }
  const user = path.basename(process.env.SHELL || '');
  const unix = ['zsh', 'bash', 'sh'].filter((s) => exists(`/bin/${s}`) || exists(`/usr/bin/${s}`));
  if (user && unix.includes(user)) unix.splice(unix.indexOf(user), 1), unix.unshift(user);
  return unix.map((s) => ({ id: s, label: s }));
}

// A command written for macOS / Linux, as cmd or PowerShell need it: ./mvnw and ./gradlew (shared task
// commands, api-client.json) run the Windows wrappers, and another leading ./program becomes .\program.
// Only the start of the line changes; anything else is left as written.
function forWindowsShell(shell, command) {
  const ps = shell === 'powershell' || shell === 'pwsh';
  return command.replace(/^(\s*)\.[\\/](mvnw|gradlew)(?=\s|$)/, (_m, lead, tool) => `${lead}${ps ? '.\\' : ''}${tool === 'mvnw' ? 'mvnw.cmd' : 'gradlew.bat'}`)
    .replace(/^(\s*)\.\/(?=[\w.-])/, '$1.\\');
}

// [executable, args, extra spawn options] for running one command line in a shell.
function shellCommand(shell, command) {
  if (shell === 'cmd' || shell === 'powershell' || shell === 'pwsh') command = forWindowsShell(shell, command);
  switch (shell) {
    case 'cmd': return ['cmd.exe', ['/d', '/s', '/c', `"${command}"`], { windowsVerbatimArguments: true }];
    case 'powershell': return ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {}];
    case 'pwsh': return ['pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {}];
    case 'gitbash': return [listShells().find((s) => s.id === 'gitbash')?.path || 'bash.exe', ['-lc', command], {}];
    default: {
      const exe = ['zsh', 'bash', 'sh'].includes(shell) ? (exists(`/bin/${shell}`) ? `/bin/${shell}` : `/usr/bin/${shell}`) : '/bin/sh';
      // -l: a login shell, so PATH from the user's profile (Homebrew, nvm, …) applies even when the app wasn't started from a terminal.
      return [exe, shell === 'sh' ? ['-c', command] : ['-lc', command], {}];
    }
  }
}

// ---- shells in a pseudo-terminal

// PowerShell and cmd don't tell where they are otherwise: their prompt does, in a sequence the terminal doesn't show (OSC 9;9).
const PS_PROMPT = "$global:awPrompt = $function:prompt; function global:prompt { $e = [string][char]27; $e + ']9;9;' + $PWD.ProviderPath + $e + '\\' + (& $global:awPrompt) }";
// → [executable, args, extra environment] of a shell to type in
function interactiveShell(shell, { win = WIN, mac = process.platform === 'darwin', env = process.env } = {}) {
  if (win) {
    if (shell === 'powershell' || shell === 'pwsh') return [`${shell}.exe`, ['-NoLogo', '-NoExit', '-Command', PS_PROMPT], {}];
    if (shell === 'gitbash') return [listShells().find((s) => s.id === 'gitbash')?.path || 'bash.exe', ['--login', '-i'], { PROMPT_COMMAND: 'printf "\\033]9;9;%s\\033\\\\" "$(cygpath -w "$PWD")"' }];
    return ['cmd.exe', [], { PROMPT: `$E]9;9;$P$E\\${env.PROMPT || '$P$G'}` }];
  }
  const name = ['zsh', 'bash', 'sh'].includes(shell) ? shell : 'sh', exe = exists(`/bin/${name}`) ? `/bin/${name}` : `/usr/bin/${name}`;
  // macOS starts apps without the PATH of the user's profile, which a login shell reads. Linux gets it from the session.
  return [exe, mac && name !== 'sh' ? ['-l'] : [], {}];
}

// The active environment's variables are added, never replacing one that's there, such as PATH.
function shellEnv(env = {}, extra = {}) {
  const all = { ...Object.fromEntries(Object.entries(env).filter(([k]) => /^[A-Za-z_]\w*$/.test(k)).map(([k, v]) => [k, String(v)])), ...process.env, ...extra, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'api-workbench' };
  if (process.platform === 'darwin' && !all.LANG && !all.LC_ALL) all.LANG = 'en_US.UTF-8'; // started from the Finder there is none, and then only ASCII works
  delete all.ELECTRON_RUN_AS_NODE;
  return all;
}

let lib = null;
function nodePty() {
  if (lib) return lib;
  if (process.platform === 'darwin') { // the published package has lost this file's permission to run
    const helper = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds', `darwin-${process.arch}`, 'spawn-helper');
    try { fs.accessSync(helper, fs.constants.X_OK); } catch { try { fs.chmodSync(helper, 0o755); } catch { /* built here instead */ } }
  }
  try { lib = require('node-pty'); } catch (err) { throw new Error(`The terminal's package (node-pty) isn't installed: run npm install in the app's folder, then start the app again. On Linux it is compiled then, which needs Python, make and a C++ compiler. (${String(err.message).split('\n')[0]})`); }
  return lib;
}

const SEND_MS = 8, STOP_AT = 400_000, GO_AT = 100_000; // how much the page may be behind before a program has to wait

function start(sender, { id, shell, cwd, cols = 80, rows = 24, env }) {
  if (open.has(id)) throw new Error('This terminal is already running');
  const dir = cwd && exists(cwd) && fs.statSync(cwd).isDirectory() ? cwd : os.homedir(), [exe, args, extra] = interactiveShell(shell);
  const pty = nodePty().spawn(exe, args, { name: 'xterm-256color', cwd: dir, cols: size(cols, 80), rows: size(rows, 24), env: shellEnv(env, extra) });
  const s = { pty, shell: path.basename(exe).replace(/\.exe$/i, ''), sender, waiting: '', unread: 0, timer: null, held: false };
  open.set(id, s);
  const send = (channel, msg) => { if (!sender.isDestroyed()) sender.send(channel, { id, ...msg }); };
  const flush = () => { clearTimeout(s.timer); s.timer = null; if (!s.waiting) return; const data = s.waiting; s.waiting = ''; send('term-data', { data }); };
  pty.onData((data) => {
    s.waiting += data; s.unread += data.length;
    if (!s.held && s.unread > STOP_AT) { s.held = true; pty.pause(); }
    s.timer ||= setTimeout(flush, SEND_MS);
  });
  pty.onExit(({ exitCode, signal }) => { flush(); if (open.get(id) === s) open.delete(id); send('term-exit', { code: exitCode, signal: signal || 0 }); });
  return { cwd: dir, pid: pty.pid };
}
const size = (n, or) => (Number.isInteger(n) && n > 0 ? Math.min(n, 1000) : or);

// The page has drawn this much.
function drawn({ id, n }) {
  const s = open.get(id); if (!s) return;
  s.unread = Math.max(0, s.unread - n);
  if (s.held && s.unread < GO_AT) { s.held = false; s.pty.resume(); }
}

const folderOf = (pid) => {
  if (process.platform === 'linux') return fs.promises.readlink(`/proc/${pid}/cwd`).catch(() => '');
  if (process.platform === 'darwin') return new Promise((resolve) => { execFile('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], { timeout: 3000 }, (_err, out) => resolve(/^n(.+)$/m.exec(String(out || ''))?.[1] || '')); });
  return Promise.resolve(''); // Windows: the prompt says it
};
// Where the shell is and which program it's running ('' = none). program is null where the system doesn't say (Windows).
async function stateOf({ id }) {
  const s = open.get(id); if (!s) return { gone: true };
  const cwd = await folderOf(s.pty.pid); if (WIN) return { cwd, program: null };
  const name = path.basename(String(s.pty.process || '')).replace(/^-/, '');
  const itself = name === s.shell || (process.platform === 'darwin' && s.shell === 'sh' && name === 'bash'); // macOS runs its sh as bash
  return { cwd, program: itself ? '' : name };
}

function stop(id) {
  const s = open.get(id); if (!s) return;
  open.delete(id);
  try { s.pty.kill(); } catch { /* it ended by itself */ }
}
const processes = () => [...open].map(([id, s]) => ({ id, pid: s.pty.pid })); // for main/perf.js
function stopAll(sender) { for (const [id, s] of open) if (!sender || s.sender === sender) stop(id); }

function openExternal(cwd) {
  const dir = cwd && exists(cwd) ? cwd : os.homedir();
  // The folder is passed as the working directory, never written into a command line.
  const child = WIN ? spawn('cmd.exe', ['/c', 'start', '', 'cmd.exe'], { cwd: dir, detached: true, stdio: 'ignore' })
    : process.platform === 'darwin' ? spawn('open', ['-a', 'Terminal', dir], { detached: true, stdio: 'ignore' })
      : spawn('x-terminal-emulator', [], { cwd: dir, detached: true, stdio: 'ignore' });
  return new Promise((resolve) => {
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('spawn', () => { child.unref(); resolve({ ok: true }); });
  });
}

function register(ipcMain) {
  const guard = (fn) => async (e, args) => { try { return { ok: true, ...await fn(args || {}, e) }; } catch (err) { return { ok: false, error: err.message }; } };
  // Asked once by each page that opens: shells of the page that was there before it (a reload) have nobody to draw them.
  ipcMain.handle('term-shells', (e) => { stopAll(e.sender); e.sender.once?.('destroyed', () => stopAll(e.sender)); return { shells: listShells(), home: os.homedir(), platform: process.platform }; });
  ipcMain.handle('term-start', guard((args, e) => start(e.sender, args)));
  ipcMain.handle('term-state', guard(stateOf));
  ipcMain.on('term-input', (_e, { id, text }) => { open.get(id)?.pty.write(text); });
  ipcMain.on('term-size', (_e, { id, cols, rows }) => { try { open.get(id)?.pty.resize(size(cols, 80), size(rows, 24)); } catch { /* just ended */ } });
  ipcMain.on('term-drawn', (_e, args) => drawn(args));
  ipcMain.on('term-kill', (_e, id) => stop(id));
  // While a terminal has the keyboard, Ctrl+W, Ctrl+R and the like are the shell's, not the window's (macOS uses the Command key for those).
  ipcMain.on('term-focus', (e, on) => { if (process.platform !== 'darwin') { e.sender.setIgnoreMenuShortcuts(!!on); require('./windows').typingInTerminal(!!on); } });
  ipcMain.handle('term-open-external', (_e, cwd) => openExternal(cwd));
}

module.exports = { listShells, shellCommand, forWindowsShell, interactiveShell, shellEnv, stopAll, processes, register };
