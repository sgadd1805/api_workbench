// Project files: reading and writing them unchanged (main/projectfiles.js), the index's names and text search
// (main/filesearch.js, main/fileindex.js), and the pure parts of the editor and the tree (renderer/app/files.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const files = require('../main/projectfiles.js');
const { filterOf, piecesOf, mayHold, literalsIn, compile, search, globs, rank } = require('../main/filesearch.js');
const { createIndex } = require('../main/fileindex.js');
globalThis.window = { electronAPI: { storageSet() {} } };
const { editBetween, indentOf, placeIn, rowsOf, gitMarks, onePath } = await import('../renderer/app/files.js');

const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
function tmp(t) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'files-'))); t.after(() => fs.promises.rm(d, { recursive: true, force: true, maxRetries: 10 })); return d; }
const until = async (ok, ms = 8000) => { const end = Date.now() + ms; for (;;) { const r = await ok(); if (r) return r; if (Date.now() > end) throw new Error('timed out'); await new Promise((r2) => setTimeout(r2, 50)); } };

test('a file is read with its line ends and mark, and written back the same', async (t) => {
  const dir = tmp(t), at = (n) => path.join(dir, n);
  for (const [name, raw, eol, bom] of [['lf', 'a\nb\n', '\n', false], ['crlf', '\ufeffa\r\nb', '\r\n', true], ['mixed', 'a\r\nb\nc\rd', 'mixed', false], ['empty', '', '\n', false], ['twice', '\ufeff\ufeffa', '\n', true]]) {
    fs.writeFileSync(at(name), raw);
    const r = await files.read({ path: at(name) });
    assert.deepEqual([r.eol, r.bom, r.readOnly], [eol, bom, ''], name);
    await files.write({ path: at(name), text: r.text, bom: r.bom, seen: r });
    assert.deepEqual(fs.readFileSync(at(name)), Buffer.from(raw), name);
  }
});

test('what can\'t be kept as it is opens read-only or not at all', async (t) => {
  const dir = tmp(t), at = (n) => path.join(dir, n);
  fs.writeFileSync(at('latin.txt'), Buffer.from([0x63, 0xe9])); fs.writeFileSync(at('wide.txt'), Buffer.from('\ufeffhi', 'utf16le'));
  fs.writeFileSync(at('b.bin'), Buffer.from([1, 0, 2])); fs.writeFileSync(at('p.png'), Buffer.from([137, 80])); fs.writeFileSync(at('big'), Buffer.alloc(5 * 1024 * 1024 + 1, 97));
  const latin = await files.read({ path: at('latin.txt') }), wide = await files.read({ path: at('wide.txt') });
  assert.ok(latin.readOnly && latin.text === 'cé'); assert.ok(wide.readOnly && wide.text === 'hi');
  assert.match((await files.read({ path: at('b.bin') })).cannot, /binary/); assert.match((await files.read({ path: at('big') })).cannot, /too large/); assert.match((await files.read({ path: dir })).cannot, /not a file/);
  assert.match((await files.read({ path: at('p.png') })).image, /^data:image\/png;base64,/);
  await assert.rejects(files.read({ path: 'relative.txt' }), /Not a file path/);
});

test('saving stops when the file changed or went since it was read', async (t) => {
  const dir = tmp(t), file = path.join(dir, 'sub', 'a.txt');
  await files.create({ path: file });
  const seen = await files.read({ path: file });
  fs.writeFileSync(file, 'theirs');
  assert.deepEqual(await files.write({ path: file, text: 'mine', seen }), { changed: 'edited' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'theirs');
  fs.rmSync(path.join(dir, 'sub'), { recursive: true });
  assert.deepEqual(await files.write({ path: file, text: 'mine', seen }), { changed: 'gone' });
  await files.write({ path: file, text: 'mine', seen: null });
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
  assert.deepEqual((await files.check({ paths: [file, `${file}x`] })).now.map((x) => x && x.size), [4, null]);
});

test('creating and renaming never write over another file', async (t) => {
  const dir = tmp(t), at = (n) => path.join(dir, n);
  fs.writeFileSync(at('a'), 'a'); fs.writeFileSync(at('b'), 'b');
  await assert.rejects(files.create({ path: at('a') }), /already there/); await assert.rejects(files.create({ path: at('a'), dir: true }), /already there/);
  await assert.rejects(files.rename({ from: at('a'), to: at('b') }), /already there/);
  await files.create({ path: at('d'), dir: true });
  await assert.rejects(files.rename({ from: at('d'), to: at('d/e') }), /inside itself/);
  await files.rename({ from: at('a'), to: at('new/A') });
  assert.equal(fs.readFileSync(at('new/A'), 'utf8'), 'a'); assert.equal(fs.readFileSync(at('b'), 'utf8'), 'b');
});

test('unsaved text is kept, the latest wins, and it can be dropped', async (t) => {
  const d = files.draftsIn(path.join(tmp(t), 'drafts')), p = '/x/a.txt';
  assert.equal(await d.get(p), null);
  d.keep({ path: p, text: 'one', seen: { mtimeMs: 1, size: 2 } }); d.keep({ path: p, text: 'two', seen: null });
  assert.deepEqual(await d.get(p), { text: 'two', seen: null });
  assert.deepEqual(await d.list(), { paths: [p] });
  await d.drop({ path: p });
  assert.deepEqual([await d.get(p), await d.list()], [null, { paths: [] }]);
});

test('the filter never rules out a file that holds the text', () => {
  const words = Array.from({ length: 3000 }, (_, i) => `name${i * 7919 % 10007}Value`), bits = filterOf(words.join(' '));
  for (const w of words) assert.ok(mayHold(bits, piecesOf([w])), w);
  const wrong = Array.from({ length: 1000 }, (_, i) => `zq${i}xjk`).filter((w) => mayHold(bits, piecesOf([w]))).length;
  assert.ok(wrong < 100, `${wrong} of 1000 looked at for nothing`);
  assert.ok(mayHold(bits, piecesOf(['ab'])), 'too short to tell');
});

test('what an expression must hold is only used where it is certain', () => {
  assert.deepEqual(literalsIn('foobar\\s+quux'), ['foobar', 'quux']);
  assert.deepEqual(literalsIn('foobars?x'), ['foobar']);
  for (const re of ['foo|bar', '(foobar)?x', '[foobar]+', '\\bfo+']) assert.ok(!literalsIn(re).includes('foobar') && !literalsIn(re).includes('foo'), re);
});

test('search finds matches by line, with the options', () => {
  const text = 'Total = 1\r\n  subtotal = 2\nTOTAL\n', find = (o) => search(text, compile(o).re, 100).map((m) => [m.line, m.col, m.text.slice(m.at, m.at + m.length)]);
  assert.deepEqual(find({ query: 'total' }), [[1, 0, 'Total'], [2, 5, 'total'], [3, 0, 'TOTAL']]);
  assert.deepEqual(find({ query: 'total', word: true }).map((m) => m[0]), [1, 3]);
  assert.deepEqual(find({ query: 'total', caseSensitive: true }).map((m) => m[0]), [2]);
  assert.deepEqual(find({ query: '= \\d$', regex: true }).map((m) => m[0]), [1, 2]);
  assert.deepEqual(find({ query: '= \\d' }), [], 'taken literally');
  assert.throws(() => compile({ query: '(', regex: true }));
});

test('folders and names to search in', () => {
  const src = globs('src, *.java'); assert.ok(src('src/a.js') && src('x/Y.java') && src('app/src/b') && !src('lib/a.js'));
  const deep = globs('app/**/test'); assert.ok(deep('app/x/y/test/a') && !deep('test/a'));
  assert.equal(globs(' '), null);
});

test('file names: the better fit comes first', () => {
  const list = ['src/main/OrderService.java', 'docs/order.md', 'src/other/BorderStyle.css', 'src/OrderServiceTest.java'];
  const best = (q) => list.map((p) => [rank(p, p.toLowerCase(), q), p]).filter(([s]) => s >= 0).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  assert.equal(best('order')[0], 'docs/order.md'); assert.equal(best('ordser')[0], 'src/OrderServiceTest.java');
  assert.deepEqual(best('main/ord'), ['src/main/OrderService.java']); assert.deepEqual(best('zzz'), []);
});

test('the index lists what git does, follows changes and keeps its filters on disk', { skip: !hasGit && 'git not installed' }, async (t) => {
  let index; t.after(() => index?.close()); // before the folders go: Windows keeps a file that is open
  const dir = tmp(t), cache = tmp(t), events = [];
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'src')); fs.mkdirSync(path.join(dir, 'out'));
  fs.writeFileSync(path.join(dir, '.gitignore'), 'out/\n'); fs.writeFileSync(path.join(dir, 'src/a.txt'), 'hello zebra\n'); fs.writeFileSync(path.join(dir, 'out/b.txt'), 'zebra\n');
  index = createIndex(cache, (m) => events.push(m));
  const found = async (query) => (await index.ask('search', { folder: dir, query })).found.map((f) => f.path);
  assert.equal((await index.ask('open', { folder: dir })).files, 2);
  assert.deepEqual(await found('ZEBRA'), ['src/a.txt'], 'not the ignored one');
  assert.deepEqual((await index.ask('find', { folder: dir, query: 'at' })).paths, ['src/a.txt']);
  assert.deepEqual((await index.ask('children', { folder: dir })).entries, [{ name: 'out', dir: true, ignored: true }, { name: 'src', dir: true, ignored: false }, { name: '.gitignore', dir: false, ignored: false }]);
  await until(async () => events.some((m) => m.event === 'state' && !m.building));
  fs.writeFileSync(path.join(dir, 'src/new.txt'), 'a quagga\n');
  await until(async () => (await found('quagga')).length);
  assert.ok(events.some((m) => m.event === 'changed' && m.list && m.paths.includes('src/new.txt')));
  fs.writeFileSync(path.join(dir, 'src/a.txt'), 'hello okapi\n');
  await until(async () => (await found('okapi')).length && !(await found('zebra')).length);
  fs.rmSync(path.join(dir, 'src/new.txt'));
  await until(async () => !(await index.ask('find', { folder: dir, query: 'new' })).paths.length);
  assert.match((await index.ask('search', { folder: dir, query: '(', regex: true })).error, /Unterminated|Invalid/);
  assert.equal((await index.ask('open', { folder: path.join(dir, 'nowhere') })).ok, false);
  await index.close();
  await until(() => fs.readdirSync(cache).some((f) => f.endsWith('.idx')));
  index = createIndex(cache);
  assert.deepEqual(await found('okapi'), ['src/a.txt']);
});

test('the parts of the editor that need no page', () => {
  assert.deepEqual(editBetween('one two three', 'one 2 three'), { from: 4, to: 7, insert: '2' });
  assert.deepEqual(editBetween('aa', 'aaa'), { from: 2, to: 2, insert: 'a' }); assert.equal(editBetween('x', 'x'), null);
  assert.equal(indentOf('a {\n    b\n    c {\n        d\n'), '    '); assert.equal(indentOf('a\n\tb\n\t\tc'), '\t'); assert.equal(indentOf('a:\n  b:\n    c'), '  '); assert.equal(indentOf(''), '  ');
  assert.deepEqual(placeIn('Order.java:42'), { query: 'Order.java', line: 42, col: 1 }); assert.deepEqual(placeIn('a.js:3:7'), { query: 'a.js', line: 3, col: 7 });
  assert.deepEqual(placeIn(':9'), { query: '', line: 9, col: 1 }); assert.deepEqual(placeIn('C:\\x\\a.js:5'), { query: 'C:\\x\\a.js', line: 5, col: 1 }); assert.equal(placeIn('plain').line, 0);
  assert.equal(onePath('c:/code/a.js'), 'C:\\code\\a.js'); assert.equal(onePath('/a//b'), '/a/b');
});

test('the tree\'s rows and git\'s marks', () => {
  const tree = { open: new Set(['', 'src']), kids: new Map([['', [{ name: 'src', dir: true }, { name: 'a', dir: false }]], ['src', [{ name: 'b', dir: false }]]]) };
  assert.deepEqual(rowsOf(tree).map((r) => [r.path, r.level]), [['src', 1], ['src/b', 2], ['a', 1]]);
  const marks = gitMarks('/r/app', { repo: '/r', files: [{ path: 'app/src/b', unstaged: true, y: 'M', x: ' ' }, { path: 'app/n', untracked: true }, { path: 'other', staged: true, x: 'A' }] });
  assert.deepEqual([...marks], [['src/b', 'M'], ['src', '.'], ['n', '?']]);
});

test('the index knows Markdown files and images, and the lines that link', async (t) => {
  let index; t.after(() => index?.close()); const dir = tmp(t); index = createIndex(tmp(t));
  fs.mkdirSync(path.join(dir, 'docs'));
  for (const [f, text] of [['a.md', '# A\nsee [[Limits]]\n```\n[[Limits]]\n```\nLimits, unlinked\r\n'], ['docs/b.md', '[x](my%20limits.md)\n'], ['docs/Limits.md', 'q\n'], ['c.txt', '[[Limits]]\n'], ['p.PNG', 'x']]) fs.writeFileSync(path.join(dir, f), text);
  assert.deepEqual((await index.ask('names', { folder: dir })).paths.sort(), ['a.md', 'docs/Limits.md', 'docs/b.md', 'p.PNG']);
  assert.deepEqual((await index.ask('linking', { folder: dir, texts: ['Limits', 'nothing'] })).found, [{ path: 'a.md', lines: [{ line: 2, text: 'see [[Limits]]' }] }, { path: 'docs/b.md', lines: [{ line: 1, text: '[x](my%20limits.md)' }] }]);
});
