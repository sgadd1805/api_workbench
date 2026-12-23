// The offer to import the api-client.json of a folder open in VS Code (renderer/app/actions/config.js), and failures
// nothing caught, shown as a notice (renderer/shared/failures.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const files = {}; let open = [];
const notice = { append(...x) { this.button = x.find((e) => e.click); }, setAttribute() {} };
globalThis.document = { getElementById: (id) => (id === 'notice' ? notice : null), querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  createElement: () => ({ addEventListener(_t, fn) { this.click = fn; } }) };
globalThis.window = { addEventListener() {}, electronAPI: { storageSet() {}, openFolders: async () => open,
  readTextFile: async (f) => (f in files ? { ok: true, exists: true, content: files[f] } : { ok: true, exists: false }) } };
const { DB, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { checkOpenFolders } = await import('../renderer/app/actions/config.js');
const { showFailures, failureText } = await import('../renderer/shared/failures.js');

test('a folder open in VS Code: its api-client.json is offered, unless a project has the folder', async () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  const offered = async () => { notice.textContent = ''; await checkOpenFolders(); return notice.textContent; };
  assert.equal(await offered(), '', 'no folder open');
  open = ['/work/docs', 'c:\\code\\pets'];
  assert.equal(await offered(), '', 'no such file in them');
  files['c:\\code\\pets/api-client.json'] = '{"version":1,"project":{"name":"Pets"}}';
  assert.equal(await offered(), 'api-client.json found in c:\\code\\pets');
  assert.equal(notice.button.textContent, 'Import');
  const p = addProject('Pets');
  assert.notEqual(await offered(), '', 'a project of that name, with no folder yet');
  p.codeFolder = 'C:\\Code\\pets\\';
  assert.equal(await offered(), '');
});

test('a failure nothing caught is shown once, without Electron\'s words around it', () => {
  let fail; const shown = [];
  showFailures({ addEventListener: (type, fn) => { assert.equal(type, 'unhandledrejection'); fail = fn; } }, (text, kind) => shown.push([text, kind]));
  const reason = new Error("Error invoking remote method 'open-text-file': TypeError: no extensions");
  fail({ reason }); fail({ reason });
  fail({ reason: Object.assign(new Error('stopped'), { name: 'AbortError' }) });
  assert.deepEqual(shown, [['Something went wrong: TypeError: no extensions', 'error']]);
  assert.equal(failureText(undefined), 'unknown error');
});
