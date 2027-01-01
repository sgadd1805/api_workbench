// Obsidian vaults: finding them and their settings (main/obsidian.js), tags (main/notetags.js), the index of a vault
// (main/fileindex.js), daily notes (renderer/app/vault.js) and the SQL blocks in notes (renderer/app/notequeries.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DB, GENERAL, emptyGeneral } from '../renderer/app/store.js';
import { dailyPath, disconnectVault, fillTemplate, formatDate, newNoteIn, connectVault, vaultNow, vaultOf, vaults, vaultTitle } from '../renderer/app/vault.js';
import { asMarkdown, asTabs, connectionOf, isSql, resultOf, setResult, sqlBlocks } from '../renderer/app/notequeries.js';
import { queryBarHtml, queryResultHtml } from '../renderer/app/views/notequeries.js';
import { vaultPageHtml } from '../renderer/app/views/vault.js';
import { renderMarkdown } from '../renderer/app/mdrender.js';

const require = createRequire(import.meta.url);
const obsidian = require('../main/obsidian.js'), { tagsIn, hasTag } = require('../main/notetags.js'), { createIndex } = require('../main/fileindex.js');
globalThis.window ??= { electronAPI: { storageSet: async () => ({ ok: true }) } };

const temp = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awb-vault-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };

test('the vaults Obsidian knows: the last opened first, without those that are gone', async (t) => {
  const d = temp(t), a = path.join(d, 'Shop'), b = path.join(d, 'Home'); fs.mkdirSync(a); fs.mkdirSync(b);
  put(d, { 'o/obsidian.json': JSON.stringify({ vaults: { x: { path: a, ts: 1 }, y: { path: b, ts: 5 }, z: { path: path.join(d, 'gone'), ts: 9 }, w: { path: 'relative' }, v: null } }), 'bad/obsidian.json': '{' });
  assert.deepEqual(await obsidian.known({ dirs: ['o', 'bad', 'none'].map((x) => path.join(d, x)) }), { vaults: [{ path: b, name: 'Home' }, { path: a, name: 'Shop' }] });
  assert.ok(obsidian.listsAt('darwin', {}, '/h')[0].endsWith('obsidian'));
  assert.equal(obsidian.listsAt('linux', { XDG_CONFIG_HOME: '/c' }, '/h')[0], path.join('/c', 'obsidian'));
});

test('a vault\'s own settings for new and daily notes', async (t) => {
  const d = temp(t);
  assert.deepEqual(await obsidian.settings({ folder: d }), { there: true, isVault: false, newIn: 'root', newFolder: '', daily: { folder: '', format: 'YYYY-MM-DD', template: '' } });
  put(d, { '.obsidian/app.json': '{"newFileLocation":"folder","newFileFolderPath":"/Inbox/"}', '.obsidian/daily-notes.json': '{"folder":"Daily","format":"","template":"Templates/Day"}' });
  assert.deepEqual(await obsidian.settings({ folder: d }), { there: true, isVault: true, newIn: 'folder', newFolder: 'Inbox', daily: { folder: 'Daily', format: 'YYYY-MM-DD', template: 'Templates/Day' } });
  assert.deepEqual(await obsidian.settings({ folder: path.join(d, 'no') }), { there: false });
  await assert.rejects(obsidian.settings({ folder: 'relative' }));
  assert.equal(obsidian.linkTo('/v/a b&c#d.md'), process.platform === 'win32' ? `obsidian://open?path=${encodeURIComponent(path.resolve('/v/a b&c#d.md'))}` : 'obsidian://open?path=%2Fv%2Fa%20b%26c%23d.md');
});

test('tags of a note', () => {
  assert.deepEqual(tagsIn('---\ntags: [work, "home"]\nother: x\n---\n# Head\n#Work #a/b, (#c) `#code` x#no #2026 [[N#h]] [l](u#z)\n```\n#fenced\n```\n#ünï'), ['work', 'home', 'a/b', 'c', 'ünï']);
  assert.deepEqual(tagsIn('---\ntags:\n  - one\n  - "#two"\nby: me\n---\n'), ['one', 'two']);
  assert.ok(hasTag(['Work/urgent'], '#work')); assert.ok(!hasTag(['workshop'], '#work'));
});

test('the index of a vault: every note whatever Git ignores, nothing hidden, and its tags', async (t) => {
  let index; t.after(() => index?.close()); const d = temp(t), v = path.join(d, 'v'); index = createIndex(path.join(d, 'cache'));
  put(v, { 'A.md': '#work', 'build/B.md': 'text #work/late', 'C.md': '#home', '.obsidian/app.json': '{}', '.trash/D.md': '#work', 'x.pdf': '%PDF' });
  const ask = async (op, o) => { const r = await index.ask(op, { folder: v, vault: true, ...o }); assert.ok(r.ok, r.error); return r; };
  assert.deepEqual((await ask('names')).paths.sort(), ['A.md', 'C.md', 'build/B.md', 'x.pdf']);
  assert.deepEqual((await ask('children', { dir: '' })).entries.map((e) => e.name), ['build', 'A.md', 'C.md', 'x.pdf']);
  assert.deepEqual((await ask('tagged', { tag: '#work' })).paths, ['A.md', 'build/B.md']);
  assert.deepEqual((await ask('tags')).tags.map(([x, n]) => `${x} ${n}`).sort(), ['home 1', 'work 1', 'work/late 1']);
  put(v, { 'A.md': 'now nothing' });
  assert.deepEqual((await ask('tagged', { tag: 'work' })).paths, ['build/B.md']);
});

test('daily notes: names as Obsidian writes them, or none at all', () => {
  const d = new Date(2026, 11, 30, 9, 5);
  for (const [f, is] of [['YYYY-MM-DD', '2026-12-30'], ['dddd, MMMM Do YYYY', 'Wednesday, December 30th 2026'], ['GGGG-[W]WW', '2026-W53'], ['YYYY/MM/D ddd', '2026/12/30 Wed'], ['gggg', null], ['x', null]]) assert.equal(formatDate(f, d), is, f);
  assert.equal(dailyPath({ folder: 'Daily', format: 'YYYY-MM-DD' }, d), 'Daily/2026-12-30.md');
  assert.equal(dailyPath({ folder: '', format: '[..]/YYYY' }, d), null);
  assert.equal(fillTemplate('# {{title}}\n{{date}} {{time}} {{date:YYYY}} {{date:zz}} {{else}}', d, 'T'), '# T\n2026-12-30 09:05 2026 {{date:zz}} {{else}}');
  assert.equal(newNoteIn({ newIn: 'current' }, 'a/b/C.md'), 'a/b'); assert.equal(newNoteIn({ newIn: 'folder', newFolder: 'In' }, 'a/C.md'), 'In'); assert.equal(newNoteIn({ newIn: 'root' }, 'a/C.md'), '');
});

test('connecting, switching and disconnecting; which vault a file is in', () => {
  DB.settings.vaults = []; DB.settings.vault = '';
  connectVault('/n/Shop/'); connectVault('/n/Shop'); connectVault('/n/Shop/inner');
  assert.deepEqual(vaults(), [{ path: '/n/Shop', name: 'Shop' }, { path: '/n/Shop/inner', name: 'inner' }]);
  assert.equal(vaultNow().name, 'inner');
  assert.equal(vaultOf('/n/Shop/a.md').name, 'Shop'); assert.equal(vaultOf('/n/Shop/inner/a.md').name, 'inner'); assert.equal(vaultOf('/n/Shopping/a.md'), null);
  assert.deepEqual(vaultTitle(vaults()[0], '/n/Shop/Daily/2026.md'), ['Shop', 'Daily', '2026']);
  disconnectVault('/n/Shop/inner'); assert.equal(vaultNow().name, 'Shop');
  DB.settings.vaults = [{ path: '/n/<b>', name: '<b>' }]; assert.ok(!vaultPageHtml().includes('<b><b>'));
  disconnectVault('/n/<b>'); assert.equal(vaultNow(), null);
});

test('SQL blocks: where they are, and only real ones', () => {
  const text = '---\na: 1\n---\n```sql\nselect 1\n```\n\n````md\n```sql\nselect 2\n```\n````\n~~~PostgreSQL title\r\nselect 3\r\n~~~\r\n```sql\n\n```\n```js\n1\n```\n```sql\nselect open';
  const b = sqlBlocks(text);
  assert.deepEqual(b.map((x) => x.sql), ['select 1', 'select 3']);
  assert.equal(text.slice(b[0].from, b[0].to), '```sql\nselect 1\n```'); assert.equal(text.slice(b[1].from, b[1].to), '~~~PostgreSQL title\r\nselect 3\r\n~~~');
  assert.ok(isSql('sql') && isSql('SQL {x}') && !isSql('sqlite') && !isSql('js'));
});

test('the connection: the only one, the chosen one, and none guessed among several', () => {
  const before = DB.general, d = (id) => ({ id, name: `N${id}`, database: id });
  const place = DB.general = emptyGeneral(); place.databases = [d('a')];
  try {
    assert.equal(connectionOf('/n.md').database.id, 'a');
    place.databases = [d('a'), d('b')]; assert.equal(connectionOf('/n.md'), null);
    assert.ok(/data-action="nq-run" disabled/.test(queryBarHtml('/n.md', 'select 1')));
    DB.settings.noteDatabases = { '/n.md': [GENERAL, 'b'] }; assert.equal(connectionOf('/n.md').database.id, 'b');
    place.databases = [d('a')]; assert.equal(connectionOf('/n.md'), null, 'the chosen one is gone: no other takes its place');
  } finally { delete DB.settings.noteDatabases; DB.general = before; }
});

test('results: as a table for the note, as text to copy, and never as markup', () => {
  const r = { ok: true, columns: ['a|b', 'c'], rows: [['x|y\nz', null], ['1', '<img src=x>']], ms: 3, on: '<i>' };
  assert.equal(asMarkdown(r), '| a\\|b | c |\n| --- | --- |\n| x\\|y<br>z | NULL |\n| 1 | <img src=x> |');
  assert.equal(asTabs(r), 'a|b\tc\n"x|y\nz"\t\n1\t<img src=x>');
  setResult('/n.md', 'q"', r); assert.equal(resultOf('/n.md', 'other'), null);
  const h = queryResultHtml('/n.md', 'q"'); assert.ok(!h.includes('<img') && !h.includes('<i>') && h.includes('data-sql="q&quot;"'), h);
  setResult('/n.md', 'q"', { ok: false, error: '<u>' }); assert.ok(!queryResultHtml('/n.md', 'q"').includes('<u>'));
});

test('a vault\'s note: tags that can be pressed, links in properties, and Run around SQL only', () => {
  const s = '---\ntags: [a, "<x>"]\nup: "[[It\'s <b>|T]]"\n---\n```sql\nselect 1\n```\n> ```sql\n> select 2\n> ```\n', h = renderMarkdown(s, { tagged: true, around: (info, code) => (isSql(info) ? { above: `[${code}]`, below: '!' } : null) });
  assert.ok(h.includes('data-tag="a">#a</button>') && !h.includes('<x>') && !h.includes('<b>'), h);
  assert.ok(h.includes('data-link="It&#39;s &lt;b&gt;|T" data-wiki="1">T</span>'), h);
  assert.equal(h.match(/class="nq"/g).length, 1); assert.ok(h.includes('[select 1]<pre'), h);
});
