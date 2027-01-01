// Saving a text as a note in a vault (renderer/app/actions/vaultnotes.js), on real files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const files = createRequire(import.meta.url)('../main/projectfiles.js'); let draft = null;
const ops = { ...files, read: async (o) => { try { return { ...await files.read(o), draft }; } catch (err) { if (err.code === 'ENOENT') return { gone: true, draft }; throw err; } } };
const api = { projectFile: async (op, o) => { try { return { ok: true, ...await ops[op](o) }; } catch (err) { return { ok: false, error: err.message }; } } };
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { noteFolder, noteName, saveNote } = await import('../renderer/app/actions/vaultnotes.js');

test('names and folders', () => {
  for (const [a, b] of [['US1: a/b [x] #1?', 'US1 a b x 1'], ['Plan.md', 'Plan'], ['..hidden. ', 'hidden'], ['con', 'con note'], [' : ', ''], [null, '']]) assert.equal(noteName(a), b);
  for (const [a, b] of [['/Work\\QA/', 'Work/QA'], ['', ''], ['a/../..', null], ['C:\\x', null], ['./a', 'a']]) assert.equal(noteFolder(a), b);
});
test('makes a note and its folders, and writes over one only when nobody changed it or when asked', async (t) => {
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-notes-'))), at = path.join(vault, 'QA', 'x', 'Plan.md'), has = () => fs.readFileSync(at, 'utf8'), save = (x) => saveNote({ vault, folder: 'QA/x', name: 'Plan', ...x });
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  assert.deepEqual(await save({ text: 'one\n' }), { ok: true, path: at }); assert.equal(has(), 'one\n');
  assert.deepEqual(await save({ text: 'two\n' }), { there: at }); assert.deepEqual(await save({ text: 'two\n', was: 'other' }), { there: at }); assert.equal(has(), 'one\n');
  assert.ok((await save({ text: 'two\n', was: 'one\n' })).ok); assert.equal(has(), 'two\n');
  fs.writeFileSync(at, 'a\r\nb\r\n'); assert.ok((await save({ text: 'c\nd\n', was: 'a\nb\n' })).ok); assert.equal(has(), 'c\r\nd\r\n');
  draft = { text: 'x' }; assert.match((await save({ text: 'e', replace: true })).error, /aren't saved/); draft = null;
  assert.ok((await save({ text: 'e', replace: true })).ok); assert.equal(has(), 'e');
  assert.match((await save({ folder: '../out', text: 'x' })).error, /in the vault/); assert.match((await save({ name: '?', text: 'x' })).error, /needs a name/);
  assert.match((await saveNote({ vault: path.join(vault, 'gone'), name: 'a', text: 'x' })).error, /no longer there/); assert.ok(!fs.existsSync(path.join(vault, 'gone')));
});
