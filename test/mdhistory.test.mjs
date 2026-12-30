// Markdown history: main/mdhistory.js keeps it, renderer/app/mdhistory.js and its view list it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { createMdHistory, FILE } = createRequire(import.meta.url)('../main/mdhistory.js');
globalThis.window = { electronAPI: { storageSet() {} } };
const { mdHistory, matching, filesOf, daysOf, ROWS } = await import('../renderer/app/mdhistory.js');
const { mdHistoryPageHtml } = await import('../renderer/app/views/mdhistory.js');

function start(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-md-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = 1000; const data = path.join(dir, 'data');
  return { dir, file: path.join(data, FILE), h: createMdHistory({ dir: data, now: () => ++at }), at: (...p) => path.join(dir, ...p) };
}
const seen = async (h) => (await h.list()).entries.map((e) => [path.basename(e.path), e.at]);

test('every opening is kept, newest first, and only of Markdown files', async (t) => {
  const { h, file, at } = start(t);
  assert.deepEqual(await h.list(), { entries: [], gone: [] });
  for (const f of ['a.md', 'b.js', 'B.MARKDOWN', 'a.md']) h.note(at(f));
  assert.deepEqual(await seen(h), [['a.md', 1003], ['B.MARKDOWN', 1002], ['a.md', 1001]]);
  for (let i = 0; i < 300; i++) h.note(at(`${i}.md`));
  assert.equal((await h.list()).entries.length, 303, 'none drop off');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => h.note('rel.md'), /Not a file path/);
});

test('files from before come last without a date, once; a line cut short is left out', async (t) => {
  const { h, file, at } = start(t);
  h.note(at('a.md')); h.before([at('new.md'), at('a.md'), at('x.js'), at('old.md')]); h.before([at('new.md')]);
  fs.appendFileSync(file, '{"path":"/cut');
  assert.deepEqual(await seen(h), [['a.md', 1001], ['new.md', 0], ['old.md', 0]]);
});

test('renames are followed, deleted files are marked, and files can be taken off', async (t) => {
  const { h, at, file } = start(t);
  fs.mkdirSync(at('docs')); fs.writeFileSync(at('docs', 'a.md'), '');
  h.note(at('src', 'a.md')); h.note(at('src2', 'b.md')); h.note(at('c.md'));
  h.moved(at('src'), at('docs')); h.moved(at('c.md'), at('d.md')); h.moved(at('d.md'), at('d.txt'));
  const { entries, gone } = await h.list();
  assert.deepEqual(entries.map((e) => e.path), [at('d.md'), at('src2', 'b.md'), at('docs', 'a.md')]);
  assert.deepEqual(gone.sort(), [at('d.md'), at('src2', 'b.md')].sort());
  h.forget(at('d.md')); assert.deepEqual(await seen(h), [['b.md', 1002], ['a.md', 1001]]);
  h.clear(); h.clear(); assert.deepEqual([await seen(h), fs.existsSync(file)], [[], false]);
});

const now = new Date(2026, 5, 10, 18).getTime(), on = (day, hour) => new Date(2026, 5, day, hour).getTime();
const entries = [{ path: '/w/a.md', at: on(10, 9) }, { path: '/w/<b>.md', at: on(10, 8) }, { path: '/w/a.md', at: on(10, 7) }, { path: '/w/a.md', at: on(9, 7) }, { path: '/old/c.md', at: 0 }];

test('listed by day and by file', () => {
  assert.deepEqual(daysOf(entries, now).map((d) => [d.label, d.files.map((f) => [f.path, f.times.length])]),
    [['Today', [['/w/a.md', 2], ['/w/<b>.md', 1]]], ['Yesterday', [['/w/a.md', 1]]], ['', [['/old/c.md', 0]]]]);
  assert.deepEqual(filesOf(entries).map((f) => [f.path, f.times.length]), [['/w/a.md', 3], ['/w/<b>.md', 1], ['/old/c.md', 0]]);
  assert.deepEqual(matching(entries, ' OLD c').map((e) => e.path), ['/old/c.md']);
});

test('the page: empty, by day, by file, filtered, and long', () => {
  assert.match(mdHistoryPageHtml(), /Reading/);
  mdHistory.entries = []; assert.match(mdHistoryPageHtml(), /Nothing yet/);
  Object.assign(mdHistory, { entries, gone: new Set(['/old/c.md']) });
  assert.match(mdHistoryPageHtml(), /3 files[\s\S]*&lt;b&gt;\.md[\s\S]*Earlier[\s\S]*c\.md[\s\S]*no longer on disk/);
  mdHistory.by = 'file'; assert.match(mdHistoryPageHtml(), /a\.md[\s\S]*opened 3 times[\s\S]*date not known/);
  mdHistory.filter = 'nothing'; assert.match(mdHistoryPageHtml(), /No file matches/);
  Object.assign(mdHistory, { filter: '', entries: Array.from({ length: ROWS + 5 }, (_, i) => ({ path: `/w/${i}.md`, at: i + 1 })) });
  const html = mdHistoryPageHtml(); assert.equal(html.match(/mh-row/g).length, ROWS); assert.match(html, /Show 5 more/);
});

test('VS Code: a file counts when it gets a tab, not when one comes back, moves or is renamed', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const { followMarkdown } = createRequire(import.meta.url)('../main/vscode-link/mdwatch.js');
  const stored = new Map(), at = (p) => path.resolve(p), uri = (p, scheme = 'file') => ({ scheme, fsPath: at(p) });
  const run = (tabs) => {
    const said = [], on = {}, groups = [{ tabs: [] }], show = (...list) => { groups[0].tabs = list.map((x) => ({ input: typeof x === 'string' ? { uri: uri(x) } : x })); }; show(...tabs);
    const vscode = { window: { tabGroups: { all: groups, onDidChangeTabs: (f) => { on.tabs = f; return { dispose() {} }; }, onDidChangeTabGroups: () => ({ dispose() {} }) } }, workspace: { onWillRenameFiles: (f) => { on.rename = f; return { dispose() {} }; } } };
    followMarkdown({ vscode, state: { get: (k) => stored.get(k), update: (k, v) => stored.set(k, v) }, note: (p) => said.push(p), first: (all) => said.push(['first', ...all]) });
    return { said, on, show: (...list) => { show(...list); on.tabs(); } };
  };
  const a = run(['/w/a.md', '/w/x.js']); assert.deepEqual(a.said.splice(0), [['first', at('/w/a.md')]]);
  a.show('/w/a.md', '/w/B.MD', { uri: uri('/w/old.md', 'git') }, { original: {}, modified: {} }, undefined); a.show('/w/a.md', '/w/B.MD', '/w/B.MD'); assert.deepEqual(a.said.splice(0), [at('/w/B.MD')]);
  a.on.rename({ files: [{ oldUri: uri('/w'), newUri: uri('/v') }] }); a.show('/w/a.md', '/v/B.MD'); a.show('/v/a.md', '/v/B.MD'); assert.deepEqual(a.said, []);
  t.mock.timers.tick(6000);
  a.show('/v/a.md'); a.show('/v/a.md', '/v/B.MD'); assert.deepEqual(a.said, [at('/v/B.MD')], 'closed and opened again');
  assert.deepEqual(run(['/v/a.md', '/v/B.MD', '/v/c.md']).said, [at('/v/c.md')], 'after a restart only the new one');
});
