// The app's data files when another program (the VS Code extension) saves them too: main/storage.js, history.js,
// timings.js and accounts.js, with a stand-in for Electron.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-'));
const seal = { during: null };
const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s) => { const run = seal.during; seal.during = null; run?.(); return Buffer.from('ENC:' + s); },
  decryptStringAsync: async (b) => { if (!b.toString().startsWith('ENC:')) throw new Error('cannot decrypt'); return { result: b.toString().slice(4), shouldReEncrypt: false }; },
};
const life = {}, app = { getPath: () => dir, on(name, fn) { (life[name] ||= []).push(fn); }, quit() { app.quits = (app.quits || 0) + 1; } };
require.cache[require.resolve('electron')] = { id: 'electron', filename: 'electron', loaded: true, exports: { app, safeStorage, BrowserWindow: class {}, shell: {}, dialog: {} } };
const { windows } = require('../main/windows.js');
const { createHistoryStore } = require('../main/history.js');
const { createTimingsStore } = require('../main/timings.js');
const fsutil = require('../main/fsutil.js');
const handlers = {}, ipc = { handle: (name, fn) => { handlers[name] = fn; } };
require('../main/storage.js').register(ipc);
require('../main/accounts.js').register(ipc);
// As over IPC: copies.
const call = async (name, arg) => structuredClone(await handlers[name](null, structuredClone(arg)));

const file = path.join(dir, 'db.json');
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8')).db;
const write = (db) => { fs.writeFileSync(file + '.x', JSON.stringify({ db })); fs.renameSync(file + '.x', file); };
const outside = (fn) => { const db = onDisk(); fn(db.projects[0]); write(db); };
let page;
beforeEach(async () => {
  write({ settings: {}, projects: [{ id: 'p', name: 'P', auth: { type: 'bearer', token: { $secret: Buffer.from('ENC:tok').toString('base64') } }, requests: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }] }] });
  page = (await call('storage-get')).db;
});
const names = (db) => db.projects[0].requests.map((r) => r.name);

test('a save after somebody else\'s keeps both, and gives the page the result; its own saves in a row just save', async () => {
  page.projects[0].requests[0].name = 'mine';
  assert.equal(await call('storage-set', { db: page, rev: 0 }), true);
  outside((p) => { p.requests[1].name = 'theirs'; });
  page.projects[0].requests[0].name = 'mine 2';
  const r = await call('storage-set', { db: page, rev: 0 });
  assert.deepEqual([names(onDisk()), names(r.db), names(r.base), r.conflicts], [['mine 2', 'theirs'], ['mine 2', 'theirs'], ['mine 2', 'b'], []]);
  assert.equal(r.db.projects[0].auth.token, 'tok');
  assert.equal(typeof onDisk().projects[0].auth.token.$secret, 'string', 'still sealed on disk');
});

test('saves sent before the page took the merge in don\'t undo it', async () => {
  outside((p) => { p.requests[1].name = 'theirs'; p.requests.push({ id: 'c', name: 'c' }); });
  const first = call('storage-set', { db: page, rev: 0 });
  page.projects[0].requests[0].name = 'mine';
  const second = call('storage-set', { db: page, rev: 0 });
  await first; const r = await second;
  assert.deepEqual(names(onDisk()), ['mine', 'theirs', 'c']);
  // Taken in: now leaving c out does mean deleting it.
  r.db.projects[0].requests.pop();
  await call('storage-set', { db: r.db, rev: r.rev });
  assert.deepEqual(names(onDisk()), ['mine', 'theirs']);
});

test('somebody saving while the secrets are being sealed is noticed too', async () => {
  page.projects[0].requests[0].name = 'mine';
  seal.during = () => outside((p) => { p.requests[1].name = 'theirs'; });
  await call('storage-set', { db: page, rev: 0 });
  assert.deepEqual(names(onDisk()), ['mine', 'theirs']);
});

test('a save that fails after finding a change leaves the change to the next one', async () => {
  outside((p) => { p.requests[1].name = 'theirs'; });
  fs.mkdirSync(file + '.tmp'); // writing the temp file fails
  await assert.rejects(call('storage-set', { db: page, rev: 0 }));
  fs.rmdirSync(file + '.tmp');
  page.projects[0].requests[0].name = 'mine';
  await call('storage-set', { db: page, rev: 0 });
  assert.deepEqual(names(onDisk()), ['mine', 'theirs']);
});

test('the page is told of a change, takes it without writing the file, and is not told of its own saves', async () => {
  const told = []; windows.main = { isDestroyed: () => false, webContents: { send: (name) => told.push(name) } };
  await call('storage-set', { db: page, rev: 0 }); await wait(600);
  assert.deepEqual(told, []);
  outside((p) => { p.requests[1].name = 'theirs'; }); await wait(600);
  assert.deepEqual(told, ['storage-changed']);
  const before = fs.statSync(file).ino;
  const r = await call('storage-sync', { db: page, rev: 0 });
  assert.deepEqual([names(r.db), fs.statSync(file).ino === before], [['a', 'theirs'], true]);
  assert.equal(await call('storage-sync', { db: r.db, rev: r.rev }), true);
  windows.main = null;
});

test('a secret of theirs that doesn\'t open here doesn\'t clear this one', async () => {
  outside((p) => { p.auth.token = { $secret: Buffer.from('other').toString('base64') }; p.name = 'Renamed'; });
  const r = await call('storage-set', { db: page, rev: 0 });
  assert.deepEqual([r.db.projects[0].name, r.db.projects[0].auth.token], ['Renamed', 'tok']);
});

test('a first start, with nothing saved yet, opens empty and saves', async () => {
  fs.rmSync(file);
  assert.deepEqual(await call('storage-get'), {});
  assert.equal(await call('storage-set', { db: page, rev: 0 }), true);
  assert.deepEqual(names(onDisk()), ['a', 'b']);
  // Somebody else's first save, before this one's.
  fs.rmSync(file); await call('storage-get');
  write({ settings: {}, projects: [{ id: 'q', name: 'Theirs', requests: [] }] });
  await call('storage-set', { db: page, rev: 0 });
  assert.deepEqual(onDisk().projects.map((p) => p.id).sort(), ['p', 'q']);
});

test('quitting waits for a save under way', async () => {
  const quit = () => { let held = false; for (const fn of life['will-quit']) fn({ preventDefault() { held = true; } }); return held; };
  const saving = call('storage-set', { db: page, rev: 0 });
  assert.equal(quit(), true);
  await saving; await wait(10);
  assert.equal(app.quits, 1);
  assert.equal(quit(), false);
});

test('history and response times: what both programs recorded is kept, deletes hold', () => {
  const h = path.join(dir, 'h.json'), e = (id) => ({ id, request: { headers: {}, body: '' }, response: null });
  const one = createHistoryStore(h), two = createHistoryStore(h);
  one.append(e('1')); one.append(e('2')); one.flush();
  two.list();
  one.append(e('3')); one.flush();
  two.append(e('4')); two.remove('1'); two.flush();
  assert.deepEqual(createHistoryStore(h).list().map((x) => x.id), ['4', '3', '2']);
  one.clear(); one.flush();
  assert.deepEqual(createHistoryStore(h).list(), []);

  const t = path.join(dir, 't.json'), a = createTimingsStore(t), b = createTimingsStore(t);
  a.append('r', [1, 10, 200, null]); a.flush(); b.all();
  a.append('r', [2, 20, 200, null]); a.flush();
  b.append('r', [3, 30, 200, null]); b.append('q', [3, 5, 200, null]); b.flush();
  assert.deepEqual(createTimingsStore(t).all(), { r: [[1, 10, 200, null], [2, 20, 200, null], [3, 30, 200, null]], q: [[3, 5, 200, null]] });
});

test('test accounts added elsewhere while the Accounts page is open aren\'t deleted by saving it', async () => {
  const { accounts } = await call('accounts-save', [{ label: 'one', user: 'u' }, { label: 'two', user: 'u' }]);
  const f = path.join(dir, 'accounts.json'), data = JSON.parse(fs.readFileSync(f, 'utf8'));
  data.accounts.push({ id: 'theirs', label: 'theirs', user: 'x', pass: '', totp: '' });
  fsutil.replaceFile(f, JSON.stringify(data));
  const saved = await call('accounts-save', accounts.slice(0, 1));
  assert.deepEqual(saved.accounts.map((a) => a.label), ['one', 'theirs']);
});
