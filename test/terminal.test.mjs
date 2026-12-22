// main/terminal.js: shells in a pseudo-terminal; renderer/app/terminal.js and xterm.js: which keys are the shell's, saved tabs, paths in the output.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const terminal = require('../main/terminal.js');
const skip = process.platform === 'win32' ? 'written for Unix shells' : (() => { try { require('node-pty'); return false; } catch { return 'node-pty was not built here'; } })();

const msgs = [], sender = { isDestroyed: () => false, once() {}, send: (ch, p) => msgs.push([ch, p]) };
const ipc = { on(ch, fn) { this[ch] = (args) => fn({ sender }, args); }, handle(ch, fn) { this[ch] = (args) => fn({ sender }, args); } };
terminal.register(ipc);
after(() => terminal.stopAll());
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'term-')));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const out = (id) => msgs.filter(([ch, p]) => ch === 'term-data' && p.id === id).map(([, p]) => p.data).join('');
const ended = (id) => msgs.find(([ch, p]) => ch === 'term-exit' && p.id === id)?.[1];
async function until(ok, what) { const t0 = Date.now(); for (;;) { const r = await ok(); if (r) return r; if (Date.now() - t0 > 8000) throw new Error(`Timed out: ${what}`); await new Promise((res) => setTimeout(res, 20)); } }
const type = (id, text) => ipc['term-input']({ id, text });

test('a shell has a real terminal: its size, variables, where it is and what it runs', { skip }, async () => {
  const r = await ipc['term-start']({ id: 'a', shell: 'sh', cwd: root, cols: 91, rows: 23, env: { GREETING: 'hello', PATH: 'ignored', 'not a name': 'x' } });
  assert.deepEqual([r.ok, r.cwd], [true, root]);
  type('a', 'test -t 0 && echo "tty $(stty size) $GREETING"\r');
  await until(() => out('a').includes('tty 23 91 hello'), 'size');
  ipc['term-size']({ id: 'a', cols: 60, rows: 10 }); type('a', 'stty size\r');
  await until(() => /\r\n10 60\r\n/.test(out('a')), 'new size');
  fs.mkdirSync(path.join(root, 'sub')); type('a', 'cd sub\r');
  if (process.platform === 'linux' || process.platform === 'darwin') await until(async () => (await ipc['term-state']({ id: 'a' })).cwd === path.join(root, 'sub'), 'folder');
  assert.equal((await ipc['term-state']({ id: 'a' })).program, '');
  type('a', 'sleep 30\r');
  await until(async () => (await ipc['term-state']({ id: 'a' })).program === 'sleep', 'program');
  type('a', '\x03'); // Ctrl+C stops the program, not the shell
  await until(async () => (await ipc['term-state']({ id: 'a' })).program === '', 'stopped');
  type('a', 'exit 3\r');
  assert.equal((await until(() => ended('a'), 'exit')).code, 3);
  assert.equal((await ipc['term-state']({ id: 'a' })).gone, true);
});

test('a program that writes faster than the page draws has to wait, and nothing is lost', { skip }, async () => {
  await ipc['term-start']({ id: 'b', shell: 'sh', cwd: root });
  type('b', 'i=0; while [ $i -lt 60000 ]; do echo "line $i of many"; i=$((i+1)); done; echo all-$((1+1))\r');
  await until(() => out('b').length > 400_000, 'output');
  await new Promise((r) => setTimeout(r, 300));
  const held = out('b').length; await new Promise((r) => setTimeout(r, 300));
  assert.equal(out('b').length, held); assert.ok(held < 700_000, String(held));
  let told = 0;
  await until(() => { const n = out('b').length; ipc['term-drawn']({ id: 'b', n: n - told }); told = n; return /all-2\r\n/.test(out('b')); }, 'the rest');
  assert.ok(out('b').includes('line 59999 of many'));
});

test('closing a shell, or opening the page again, stops what it runs', { skip }, async () => {
  for (const [id, stop] of [['c', () => ipc['term-kill']('c')], ['d', () => ipc['term-shells']()]]) {
    await ipc['term-start']({ id, shell: 'sh', cwd: root });
    type(id, "sh -c 'echo pid=$$; exec sleep 321'\r");
    const pid = Number((await until(() => /pid=(\d+)/.exec(out(id)), 'pid'))[1]);
    stop();
    await until(() => { try { process.kill(pid, 0); return fs.existsSync(`/proc/${pid}`) && /^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } }, `${id} stopped`);
  }
});

test('a folder that is gone falls back to the home folder, and an id is used once', { skip }, async () => {
  assert.equal((await ipc['term-start']({ id: 'e', shell: 'sh', cwd: path.join(root, 'gone') })).cwd, os.homedir());
  assert.match((await ipc['term-start']({ id: 'e', shell: 'sh' })).error, /already running/);
  ipc['term-kill']('e');
});

test('how each shell is started', () => {
  const win = (shell, env = {}) => terminal.interactiveShell(shell, { win: true, env });
  assert.deepEqual(win('cmd'), ['cmd.exe', [], { PROMPT: '$E]9;9;$P$E\\$P$G' }]);
  assert.equal(win('cmd', { PROMPT: '$T$G' })[2].PROMPT, '$E]9;9;$P$E\\$T$G');
  assert.equal(win('pwsh')[0], 'pwsh.exe'); assert.ok(win('powershell')[1].includes('-NoExit')); assert.ok(!win('powershell')[1].at(-1).includes('"'));
  if (process.platform !== 'win32') { assert.deepEqual(terminal.interactiveShell('sh', { win: false, mac: true })[1], []); assert.deepEqual(terminal.interactiveShell('bash', { win: false, mac: true })[1], ['-l']); assert.deepEqual(terminal.interactiveShell('bash', { win: false, mac: false })[1], []); }
  assert.ok(terminal.listShells().length >= 1);
});

const page = await import('../renderer/app/terminal.js');
test('saved tabs: with splits, and those from before splits', () => {
  assert.deepEqual(page.tabFrom({ name: 'old', shell: 'zsh', cwd: '/a' }), { name: 'old', panes: [{ shell: 'zsh', cwd: '/a', size: undefined }] });
  const t = { id: 'x', name: '', active: 'p', panes: [{ id: 'p', shell: 'sh', cwd: '/a', size: 2, state: 'on', screen: {} }, { id: 'q', shell: 'sh', cwd: '/b', size: 1 }] };
  assert.deepEqual(page.savedTab(t), { name: '', panes: [{ shell: 'sh', cwd: '/a', size: 2 }, { shell: 'sh', cwd: '/b', size: 1 }] });
  assert.equal(page.tabFrom({ panes: Array(9).fill({ shell: 'sh' }) }).panes.length, 4);
});
test('keys: the shell gets Ctrl with a letter, the app its own', { skip: process.platform === 'darwin' }, () => {
  const key = (k, mods = {}) => page.appKey({ key: k, code: '', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...mods });
  for (const k of ['c', 'd', 'r', 'w', 'k', 'p', 'z', 'l', 'a', 'b', 'e']) assert.equal(key(k), false, k);
  for (const k of ['`', 'Tab', 'PageUp', 'j', 'f']) assert.equal(key(k), true, k);
  assert.equal(key('C', { shiftKey: true }), true); assert.equal(key('x', { ctrlKey: false }), false); assert.equal(key('ArrowLeft', { ctrlKey: false }), false);
});
