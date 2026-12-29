// Recently opened files (renderer/app/recentfiles.js) and their list in the Files view (renderer/app/views/files.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {} } };
const { DB, S, LAYOUT_DEFAULTS, addProject } = await import('../renderer/app/store.js');
const { noteRecent, recentFiles, recentMoved, forgetRecent, clearRecent } = await import('../renderer/app/recentfiles.js');
const { filesViewHtml } = await import('../renderer/app/views/files.js');

beforeEach(() => { DB.projects = []; DB.settings = { layout: { ...LAYOUT_DEFAULTS } }; Object.assign(S, { page: 'request', file: null, projectId: null }); });

test('files are listed once each, newest first, and the oldest go', () => {
  for (const f of ['/a', '/b', '/a']) noteRecent(f);
  assert.deepEqual(recentFiles(), ['/a', '/b']);
  for (let i = 0; i < 60; i++) noteRecent(`/f${i}`);
  assert.deepEqual([recentFiles().length, recentFiles()[0], recentFiles().at(-1)], [50, '/f59', '/f10']);
  clearRecent(); assert.deepEqual(recentFiles(), []);
});

test('they follow a renamed file or folder, and go with a deleted one', () => {
  for (const f of ['/w/src/a.js', '/w/src2/b.js', '/w/c.js']) noteRecent(f);
  recentMoved('/w/src', '/w/lib'); recentMoved('/w/c.js', '/w/d.js');
  assert.deepEqual(recentFiles(), ['/w/d.js', '/w/src2/b.js', '/w/lib/a.js']);
  forgetRecent('/w/lib'); forgetRecent('/w/d.js');
  assert.deepEqual(recentFiles(), ['/w/src2/b.js']);
  DB.settings.recentFiles = ['C:\\w\\src\\a.js'];
  recentMoved('C:\\w\\src', 'C:\\w\\lib'); assert.deepEqual(recentFiles(), ['C:\\w\\lib\\a.js']);
});

test('the Files view lists them, without a project too, and folds away', () => {
  assert.match(filesViewHtml(), /Files you open are listed here/);
  noteRecent('/w/src/<a>.js');
  assert.match(filesViewHtml(), /Create a project first[\s\S]*Recent files[\s\S]*&lt;a&gt;\.js<\/span><span class="hint rf-dir">\/w\/src</);
  const p = addProject('Shop'); p.codeFolder = '/w'; S.projectId = p.id;
  Object.assign(S, { page: 'file', file: '/w/src/<a>.js' });
  assert.match(filesViewHtml(), /rf-row active[\s\S]*rf-dir">src</, 'from the project\'s folder');
  DB.settings.layout.recentOpen = false;
  assert.doesNotMatch(filesViewHtml(), /rf-row/);
});
