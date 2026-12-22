// All files as one page: where files are on it (renderer/app/allfiles.js), and which ones the index gives it (main/fileindex-worker.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { HEAD, LINE, GAP, CHUNK, layout, heightOf, fileAt, chunksIn, placeAt, topOf, pieces, linesOf, lineEnd } from '../renderer/app/allfiles.js';

const require = createRequire(import.meta.url);
const { createIndex } = require('../main/fileindex.js');
const { mayHoldSecrets, isSecretFile } = require('../main/secretfiles.js');
const f = (p, lines) => ({ path: p, size: 0, lines }), h = (n) => HEAD + n * LINE + GAP;

test('files follow each other, as many as a page can hold', () => {
  const files = [f('a', 1), f('b', 10), f('c', 2)], l = layout(files, 1e6);
  assert.deepEqual([[...l.tops], l.height, l.shown], [[0, h(1), h(1) + h(10)], h(1) + h(10) + h(2), 3]);
  assert.equal(layout(files, h(1) + h(10)).shown, 2); assert.equal(layout(files, 5).shown, 1, 'never none');
  assert.deepEqual([0, h(1) - 1, h(1), 1e9].map((y) => fileAt(l.tops, y)), [0, 0, 1, 2]);
  assert.equal(heightOf({ size: 3400 }), h(100), 'a guess until it is read'); assert.equal(heightOf({ size: 3400, why: 'binary' }), h(1));
});

test('the place stays when files above change length, come or go', () => {
  const files = [f('a', 5), f('b', 50), f('c', 5)], place = placeAt(files, layout(files, 1e6).tops, h(5) + 200);
  assert.equal(place.path, 'b'); assert.equal(place.off, 200);
  const longer = [f('a', 500), f('aa', 7), f('b', 50), f('c', 5)];
  assert.equal(topOf(longer, layout(longer, 1e6).tops, place), h(500) + h(7) + 200);
  const gone = [f('a', 5), f('c', 5)]; assert.equal(topOf(gone, layout(gone, 1e6).tops, place), h(5), 'what took its place');
  assert.equal(topOf([], new Float64Array(0), place), 0); assert.equal(placeAt([], new Float64Array(0), 0), null);
});

test('only chunks near the screen are drawn', () => {
  const px = CHUNK * LINE;
  assert.deepEqual(chunksIn(1000, CHUNK * 10, 1000 + HEAD + px * 3, 1000 + HEAD + px * 4 + 1), [3, 4]);
  assert.deepEqual(chunksIn(0, 5, -900, 900), [0, 0]); assert.equal(chunksIn(0, 5, 50000, 60000), null);
});

test('lines end where they do, and carry their colours', () => {
  const text = 'let a;\r\n\nb\n', starts = linesOf(text);
  assert.deepEqual(starts.map((s, i) => text.slice(s, lineEnd(text, starts, i))), ['let a;', '', 'b']);
  assert.deepEqual(linesOf(''), [0]); assert.equal(lineEnd('ab', [0], 0), 2);
  assert.deepEqual(pieces('let a = 1', 0, 9, [[0, 3, 'k'], [8, 20, 'n']]), [['let', 'k'], [' a = ', ''], ['1', 'n']]);
  assert.deepEqual(pieces('/* x\ny */', 5, 9, [[0, 9, 'c']]), [['y */', 'c']], 'a comment over several lines');
});

test('files that may hold secrets are told by their names', () => {
  for (const n of ['.env', 'a/.env.local', 'x.pem', 'conf/secrets.yml', 'credentials.json', 'prod.tfvars', '.aws/credentials']) assert.ok(mayHoldSecrets(n), n);
  for (const n of ['src/Credentials.java', 'secrets.js', 'environment.ts', 'keys.md', 'password-reset.html']) assert.ok(!mayHoldSecrets(n), n);
  assert.ok(!isSecretFile('secrets.yml'), 'local history still keeps it');
});

test('the index lists what can be read, folders first, and reads only that', async (t) => {
  const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'all-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d; };
  const dir = tmp(), index = createIndex(tmp()); t.after(() => index.close());
  fs.mkdirSync(path.join(dir, 'src/api'), { recursive: true });
  for (const [n, text] of [['README.md', '\ufeffhi'], ['src/file10.js', '10'], ['src/file2.js', '2'], ['src/api/z.js', 'z'], ['.env', 'KEY=1'], ['a.bin', 'x\0y'], ['p.png', 'x']]) fs.writeFileSync(path.join(dir, n), text);
  const ask = (op, more) => index.ask(op, { folder: dir, ...more });
  let r; for (let i = 0; i < 100; i++) { r = await ask('all'); if (r.left.binary === 2) break; await new Promise((ok) => setTimeout(ok, 50)); } // a.bin once it was looked at
  assert.deepEqual(r.files, [['src/api/z.js', 1], ['src/file2.js', 1], ['src/file10.js', 2], ['README.md', 5]]); assert.deepEqual(r.left, { secret: 1, binary: 2 });
  assert.deepEqual((await ask('all', { include: 'src', exclude: 'api' })).files.map((x) => x[0]), ['src/file2.js', 'src/file10.js']);
  assert.equal((await ask('read', { path: 'README.md' })).text, 'hi'); assert.ok((await ask('read', { path: 'a.bin' })).why);
  for (const p of ['.env', '../x', '/etc/hostname']) { const x = await ask('read', { path: p }); assert.ok(x.why && x.text === undefined, p); }
});
