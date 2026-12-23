// The menu bar (renderer/app/menus.js), Back and Forward (renderer/app/places.js) and replacing in files (main/filesearch.js, main/projectfiles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { replaceText } = require('../main/filesearch.js');
const { replace } = require('../main/projectfiles.js');
const calls = [];
globalThis.window = { electronAPI: new Proxy({}, { get: (_t, name) => (...a) => { calls.push([name, ...a]); return Promise.resolve({ ok: true }); } }) };
const fakeEl = () => new Proxy({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  { get: (t, k) => (k in t ? t[k] : k === 'querySelectorAll' ? () => [] : /^(querySelector|closest)$/.test(String(k)) ? () => null : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { getElementById: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: null };
const { menus, commandsOf, keyOf, keyLabel, forSystem, commandFor, pressed, canRun, runLine } = await import('../renderer/app/menus.js');
const { makePlaces } = await import('../renderer/app/places.js');
const { VIEWS, ICONS } = await import('../renderer/app/views/activity.js');
const { ACTIONS } = await import('../renderer/app/actions/index.js');
const { menuState } = await import('../renderer/app/actions/menubar.js');
const { DB, S, addProject, normalizeDB, viewOpen } = await import('../renderer/app/store.js');
const { showing } = await import('../renderer/app/groups.js');

const full = () => menus({ views: VIEWS, projects: [{ id: 'p', name: 'A & B', codeFolder: '/a' }], recent: ['/a/x.js'], tasks: [{ id: 't', name: 'API', running: true }] });
const all = () => commandsOf(full());

test('every menu entry does something, and no two share an id or a key', () => {
  assert.deepEqual(full().map((m) => m.label), ['File', 'Edit', 'Selection', 'View', 'Go', 'Run', 'Terminal', 'Help']);
  for (const x of all()) assert.ok(x.role || typeof ACTIONS[[].concat(x.run)[0]] === 'function', `${x.label} runs nothing`);
  const ids = all().map((x) => x.id); assert.equal(new Set(ids).size, ids.length);
  for (const mac of [false, true]) { // Find in Files is in Edit and in View
    const keys = all().filter((x) => x.id !== 'view-search').map((x) => keyOf(x, mac)).filter(Boolean).map((k) => (mac ? k : k.replace('Mod', 'Ctrl')));
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], mac ? 'macOS' : 'Windows');
  }
});

test('what an entry depends on is something the app reports', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { theme: 'dark', zoom: 1 } }); normalizeDB(DB);
  const state = menuState();
  for (const x of all()) for (const k of [x.when, x.on]) if (k && !/^(theme-|task:)/.test(k)) assert.ok(k in state, `${x.label}: ${k}`);
});

test('the Tasks and logs icon opens its page with its list, and closes only the list', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { theme: 'dark', zoom: 1 } }); normalizeDB(DB);
  S.projectId = addProject('Shop').id; S.groups = []; S.page = 'request';
  const icon = ICONS.find((x) => x.id === 'run'), now = () => [viewOpen('run'), showing('tasks')];
  Object.assign(document, { activeElement: document.body, createElement: fakeEl }); window.dispatchEvent = () => true; // enough of a page to draw in
  assert.deepEqual(now(), [false, false]);
  ACTIONS[icon.action]({ view: icon.id }); assert.deepEqual(now(), [true, true]);
  ACTIONS[icon.action]({ view: icon.id }); assert.deepEqual(now(), [false, true]);
});

test('the system gets plain entries: keys, what is off, ticks', () => {
  const win = forSystem(full(), { sidebar: true }, false), mac = forSystem(full(), {}, true), of = (l, id) => commandsOf(l).find((x) => x.id === id);
  assert.deepEqual(JSON.parse(JSON.stringify(win)), win);
  assert.deepEqual(of(win, 'save-as'), { id: 'save-as', label: 'Save As…', key: 'CommandOrControl+Shift+S', enabled: false });
  assert.equal(of(win, 'sidebar').checked, true); assert.equal(of(mac, 'sidebar').checked, false);
  assert.equal(of(win, 'folder:p').label, 'A && B  (/a)'); assert.equal(of(mac, 'folder:p').label, 'A & B  (/a)');
  assert.ok(of(win, 'quit')); assert.equal(of(mac, 'quit'), undefined); assert.equal(of(win, 'save-all').key, undefined);
  assert.equal(keyLabel('Alt+Mod+Up', true), '⌥⌘↑'); assert.equal(keyLabel('Mod+Shift+S', false), 'Ctrl+Shift+S');
});

const press = (key, more = {}) => ({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
test('keys are matched as they are pressed on each system', () => {
  assert.ok(pressed('Mod+Shift+O', press('O', { ctrlKey: true, shiftKey: true }), false)); assert.ok(!pressed('Mod+Shift+O', press('O', { ctrlKey: true, shiftKey: true }), true));
  assert.ok(pressed('Alt+Z', press('Ω', { altKey: true, code: 'KeyZ' }), true), 'Option gives another letter');
  assert.ok(pressed('Ctrl+Shift+`', press('~', { ctrlKey: true, shiftKey: true, code: 'Backquote' }), false));
  assert.ok(!pressed('Ctrl+Alt+Up', press('ArrowUp', { ctrlKey: true, altKey: true, getModifierState: () => true }), false), 'AltGr types');
  const at = (e, more) => commandFor(full(), e, { mac: false, state: { editor: true, writable: true }, inEditor: true, ...more })?.id;
  assert.equal(at(press('/', { ctrlKey: true })), 'comment'); assert.equal(at(press('/', { ctrlKey: true }), { inEditor: false }), undefined);
  assert.equal(at(press('/', { ctrlKey: true }), { state: {} }), undefined); assert.equal(at(press('s', { ctrlKey: true })), undefined, 'has its own handler');
});

test('a file runs by its kind, quoted for the shell', () => {
  assert.equal(runLine("/a b/it's.py", { shell: 'zsh' }), "python3 '/a b/it'\\''s.py'");
  assert.equal(runLine("C:\\it's $x.js", { shell: 'powershell', windows: true }), "node 'C:\\it''s $x.js'");
  assert.equal(runLine('C:\\a b.py', { shell: 'cmd', windows: true }), 'python "C:\\a b.py"');
  assert.deepEqual(['a.js', 'a.txt', 'Makefile', 'constructor', 'x.constructor'].map(canRun), [true, false, false, false, false]);
});

test('Back and Forward go between tabs and far lines, past what is gone', () => {
  const p = makePlaces(), yes = () => true;
  p.visit('f:a'); p.visit('f:a', 3); p.visit('f:a', 8); p.visit('f:a', 90); p.visit('f:b'); p.visit('r:1');
  assert.equal(p.step(1, yes), null);
  assert.equal(p.step(-1, yes).key, 'f:b'); p.visit('f:b');
  assert.deepEqual(p.step(-1, yes), { key: 'f:a', line: 90 }); assert.deepEqual(p.step(-1, yes), { key: 'f:a', line: 8 }); assert.equal(p.step(-1, yes), null);
  assert.equal(p.step(1, (k) => k === 'r:1').key, 'r:1');
  p.step(-1, yes); p.visit('p:git'); assert.equal(p.step(1, yes), null, 'going elsewhere ends Forward');
});

test('replacing finds what the search finds, and keeps line ends', () => {
  const r = (text, query, to, more = {}) => { const x = replaceText(text, { query, ...more }, to); return [x.text, x.count]; };
  assert.deepEqual(r('Foo foo\r\nfood', 'foo', '$1&'), ['$1& $1&\r\n$1&d', 3]);
  assert.deepEqual(r('Foo foo food', 'foo', 'x', { word: true, caseSensitive: true }), ['Foo x food', 1]);
  assert.deepEqual(r('a=1\r\nb=2', '^(\\w)=(?<n>\\d)$', '$<n>:$1 $$ $& $9\\n', { regex: true }), ['1:a $ a=1 $9\n\r\n2:b $ b=2 $9\n', 2]);
  assert.deepEqual(r('abc', 'x*', '-', { regex: true }), ['abc', 0]);
  assert.deepEqual(r('aXb', 'x', ''), ['ab', 1]);
});

test('a file is replaced in place, unless it can\'t be written back as it was', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menus-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (n) => path.join(dir, n), what = { query: 'old' };
  fs.writeFileSync(at('a'), '\ufeffold\r\nold'); fs.writeFileSync(at('latin'), Buffer.from([0x6f, 0x6c, 0x64, 0xe9]));
  assert.deepEqual(await replace({ path: at('a'), what, to: 'new' }), { count: 2 }); assert.equal(fs.readFileSync(at('a'), 'utf8'), '\ufeffnew\r\nnew');
  const no = await replace({ path: at('latin'), what, to: 'new' }); assert.equal(no.count, 0); assert.ok(no.why); assert.equal(fs.readFileSync(at('latin'))[3], 0xe9);
  assert.equal((await replace({ path: at('a'), what: { query: 'new' }, to: 'x', save: async () => ({ changed: 'edited' }) })).count, 0);
});
