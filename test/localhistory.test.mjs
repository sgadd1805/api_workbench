// Local history: which versions are kept, for how long, restoring them, and what is never kept (main/localhistory.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { createLocalHistory } = createRequire(import.meta.url)('../main/localhistory.js');
const { patchOf, firstShown, olderThan } = await import('../renderer/app/localhistory.js');

function setup(t, settings = { on: true, days: 30 }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'versions-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const clock = { at: Date.parse('2026-03-01T10:00:00Z') }, code = path.join(root, 'code'), dir = path.join(root, 'kept'); fs.mkdirSync(code);
  const h = createLocalHistory({ dir, now: () => clock.at }); h.set(settings);
  const file = (n) => path.join(code, n);
  const put = async (n, text, why = 'saved', later = 60000) => { clock.at += later; fs.mkdirSync(path.dirname(file(n)), { recursive: true }); fs.writeFileSync(file(n), text); await h.note(file(n), why); };
  const texts = async (n) => Promise.all((await h.list({ path: file(n) })).versions.map(async (v) => (await h.get({ path: file(n), id: v.id })).text));
  return { h, clock, code, dir, file, put, texts };
}

test('each save is a version, the same text twice is not, quick saves are one', async (t) => {
  const { h, file, put, texts } = setup(t);
  await put('a.txt', 'one', 'opened'); await put('a.txt', 'two'); await put('a.txt', 'two'); await put('a.txt', 'three'); await put('a.txt', 'threes', 'saved', 3000);
  assert.deepEqual(await texts('a.txt'), ['threes', 'two', 'one']);
  assert.deepEqual((await h.list({ path: file('a.txt') })).versions.map((v) => v.why), ['saved', 'saved', 'opened']);
  await put('a.txt', 'two');
  const { versions } = await h.list({ path: file('a.txt') });
  assert.equal(versions[0].id, versions[2].id, 'a text that comes back is kept once');
  assert.equal(new Set(versions.map((v) => v.at)).size, 4);
});

test('the text before the first save is kept, also after a quick first save', async (t) => {
  const { put, texts } = setup(t);
  await put('a.txt', 'old', 'opened'); await put('a.txt', 'new', 'saved', 500); await put('a.txt', 'newer', 'saved', 500);
  assert.deepEqual(await texts('a.txt'), ['newer', 'old']);
});

test('changes on disk; too many at once are left alone', async (t) => {
  const { h, code, texts, put } = setup(t);
  fs.writeFileSync(path.join(code, 'x'), 'x'); h.changed(code, ['x', 'gone.txt']); await h.done();
  assert.deepEqual(await texts('x'), ['x']);
  fs.writeFileSync(path.join(code, 'x'), 'y'); h.changed(code, Array.from({ length: 300 }, () => 'x')); await h.done();
  assert.deepEqual(await texts('x'), ['x']);
  await put('x', 'y', 'opened');
  assert.equal((await h.list({ path: path.join(code, 'x') })).versions[0].why, 'disk');
});

test('never kept: secrets, binary and large files, or anything while it is off', async (t) => {
  const { h, dir, put } = setup(t);
  for (const n of ['.env', '.env.local', 'server.key', 'cert.pem', 'id_ed25519', '.npmrc']) await put(n, 'secret');
  await put('a.png', Buffer.from([1, 0, 2])); await put('big.txt', 'x'.repeat(2 * 1024 * 1024 + 1));
  h.set({ on: false }); await put('off.txt', 'x');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
});

test('restore: what was there becomes a version, a deleted file comes back', async (t) => {
  const { h, file, put, texts, clock } = setup(t);
  await put('d/a.txt', 'one\r\n\ufeffü'); await put('d/a.txt', 'two');
  const first = (await h.list({ path: file('d/a.txt') })).versions[1].id;
  fs.writeFileSync(file('d/a.txt'), 'not seen'); clock.at += 60000;
  await h.restore({ path: file('d/a.txt'), id: first });
  assert.equal(fs.readFileSync(file('d/a.txt'), 'utf8'), 'one\r\n\ufeffü');
  assert.deepEqual(await texts('d/a.txt'), ['one\r\n\ufeffü', 'not seen', 'two', 'one\r\n\ufeffü']);
  await h.note(file('d/a.txt'), 'deleted'); fs.rmSync(file('d'), { recursive: true });
  const [f] = (await h.recent({ folder: file('') })).files;
  assert.deepEqual([f.path, f.gone, f.why, f.count], ['d/a.txt', true, 'deleted', 4]);
  await h.restore({ path: file('d/a.txt'), id: first });
  assert.equal(fs.readFileSync(file('d/a.txt'), 'utf8'), 'one\r\n\ufeffü');
});

test('old and many versions go, the newest never, and unused texts with them', async (t) => {
  const { h, dir, file, put, texts, clock } = setup(t);
  for (let i = 0; i < 105; i++) await put('a.txt', `v${i}`);
  assert.equal((await texts('a.txt')).length, 100);
  const kept = path.join(dir, fs.readdirSync(dir)[0]);
  assert.equal(fs.readdirSync(kept).length, 101);
  clock.at += 40 * 864e5; await put('a.txt', 'late');
  assert.deepEqual(await texts('a.txt'), ['late']);
  assert.equal(fs.readdirSync(kept).length, 2);
  clock.at += 40 * 864e5; h.set({ on: true, days: 30 }); await h.done();
  assert.deepEqual(await texts('a.txt'), ['late'], 'the file is still there');
  fs.rmSync(file('a.txt')); h.set({ on: true, days: 30 }); await h.done();
  assert.deepEqual(fs.readdirSync(dir), []);
  if (process.platform !== 'win32') assert.equal((fs.statSync(dir).mode & 0o777).toString(8), '700');
});

test('a renamed file and a moved folder keep their versions', async (t) => {
  const { h, code, file, put, texts } = setup(t);
  await put('a.txt', 'a1'); await put('a.txt', 'a2'); await put('src/b.txt', 'b1');
  fs.renameSync(file('a.txt'), file('c.txt')); await h.moved(file('a.txt'), file('c.txt'));
  assert.deepEqual([await texts('c.txt'), await texts('a.txt')], [['a2', 'a1'], []]);
  fs.renameSync(file('src'), file('lib')); await h.moved(file('src'), file('lib'));
  assert.deepEqual(await texts('lib/b.txt'), ['b1']);
  assert.deepEqual((await h.recent({ folder: code })).files.map((f) => f.path), ['lib/b.txt', 'c.txt']);
  assert.deepEqual((await h.recent({ folder: file('lib') })).files.map((f) => f.path), ['b.txt']);
  await h.remove({ path: file('c.txt') });
  assert.deepEqual(await texts('c.txt'), []);
});

test('only its own versions can be named', async (t) => {
  const { h, file, put } = setup(t);
  await put('a.txt', 'x');
  for (const id of ['../index', '', undefined, 'x']) await assert.rejects(h.get({ path: file('a.txt'), id }), /No such version/);
  await assert.rejects(h.list({ path: 'relative' }), /Not a file path/);
});

test('page: which version comes first, and the diff', () => {
  const list = [{ at: 3 }, { at: 2 }, { at: 1 }];
  assert.deepEqual([firstShown(list, true), firstShown(list, false), firstShown([{ at: 9 }], true), firstShown([], false)], [2, 3, 9, 0]);
  assert.deepEqual([olderThan(list, 3).at, olderThan(list, 1)], [2, null]);
  assert.deepEqual(patchOf('a\nb\n', 'a\nc\n').hunks[0].lines.map((l) => l.type + l.text), ['samea', 'delb', 'addc', 'same']);
  assert.equal(patchOf('a\n', 'a\n').hunks.length, 0);
});
