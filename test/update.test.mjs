// Updates of the installed app (main/update.js) and what goes into the package (electron-builder.yml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';

const require = createRequire(import.meta.url);
const { howToUpdate, startAfter, createUpdates } = require('../main/update.js');

test('which installations can replace themselves', async () => {
  const signed = (said, err = null) => (_cmd, _args, done) => done(err, '', said);
  assert.equal(await howToUpdate({ packaged: false }), 'source');
  assert.equal(await howToUpdate({ packaged: true, platform: 'win32' }), 'auto');
  assert.equal(await howToUpdate({ packaged: true, platform: 'linux', env: {} }), 'manual', 'a .deb');
  assert.equal(await howToUpdate({ packaged: true, platform: 'linux', env: { APPIMAGE: path.join(os.tmpdir(), 'x.AppImage') } }), 'auto');
  assert.equal(await howToUpdate({ packaged: true, platform: 'linux', env: { APPIMAGE: '/no/such/folder/x.AppImage' } }), 'manual');
  const macApp = { packaged: true, platform: 'darwin', exe: '/Applications/API Workbench.app/Contents/MacOS/API Workbench' };
  assert.equal(await howToUpdate({ ...macApp, run: signed('Signature=adhoc\n') }), 'manual');
  assert.equal(await howToUpdate({ ...macApp, run: signed('Identifier=x\nAuthority=Developer ID Application: A (B)\n') }), 'auto');
  assert.equal(await howToUpdate({ ...macApp, run: signed('not signed at all', new Error('1')) }), 'manual');
});

function setup({ how = 'auto', platform = 'linux', found } = {}) {
  const did = [], app = Object.assign(new EventEmitter(), { getVersion: () => '1.0.0', quit() { did.push('quit'); app.emit('quit', {}, 0); } });
  const updater = Object.assign(new EventEmitter(), {
    install: (...a) => { did.push(['install', ...a]); return true; }, quitAndInstall: () => did.push('quitAndInstall'),
    checkForUpdates: async () => found?.(updater),
  });
  const updates = createUpdates({ app, updater, how, platform, env: { APPIMAGE: '/a/old.AppImage' }, relaunch: (_pid, file) => did.push(['start', file]) });
  return { did, app, updater, updates };
}
const available = (u) => { u.emit('update-available', { version: '1.1.0' }); };
const downloaded = (u) => { available(u); u.emit('update-downloaded', { version: '1.1.0' }); };

test('a downloaded version is installed once the app has quit, and started only when asked for', async () => {
  let t = setup({ found: downloaded });
  assert.equal((await t.updates.check()).phase, 'ready');
  assert.deepEqual(t.did, []);
  t.app.quit();
  assert.deepEqual(t.did, ['quit', ['install', true, false]]);

  t = setup({ found: downloaded }); await t.updates.check();
  assert.equal(t.updates.restart(), true);
  assert.deepEqual(t.did, ['quit', ['install', true, false], ['start', '/a/old.AppImage']]);

  t = setup({ found: downloaded, platform: 'win32' }); await t.updates.check(); t.updates.restart();
  assert.deepEqual(t.did, ['quit', ['install', true, true]], 'the Windows installer starts it');

  t = setup({ found: downloaded, platform: 'darwin' }); await t.updates.check(); t.updates.restart();
  assert.deepEqual(t.did, ['quitAndInstall']);
});

test('nothing is installed without a download, after a crash, or where the app can\'t', async () => {
  let t = setup(); assert.equal((await t.updates.check()).phase, 'idle'); assert.equal(t.updates.restart(), false); t.app.quit(); assert.deepEqual(t.did, ['quit']);
  t = setup({ found: downloaded }); await t.updates.check(); t.app.emit('quit', {}, 1); assert.deepEqual(t.did, []);
  t = setup({ how: 'manual', found: available }); const s = await t.updates.check();
  assert.equal(s.phase, 'available'); assert.equal(t.updater.autoDownload, false); t.app.quit(); assert.deepEqual(t.did, ['quit']);
  assert.equal(createUpdates({ app: t.app, updater: null, how: 'source' }).state().how, 'source');
});

test('a failed check says why, and the next one may succeed', async () => {
  let fail = true;
  const t = setup({ found: (u) => { if (fail) throw new Error('net::ERR_INTERNET_DISCONNECTED\n  at x'); downloaded(u); } });
  const s = await t.updates.check(); assert.equal(s.phase, 'idle'); assert.equal(s.error, 'net::ERR_INTERNET_DISCONNECTED');
  fail = false; const again = await t.updates.check(); assert.equal(again.phase, 'ready'); assert.equal(again.error, '');
});

test('the new version starts when the old process is gone, with the same arguments', { skip: process.platform === 'win32' || !fs.existsSync('/proc/self/fd') }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-update-')), out = path.join(dir, 'out'), file = path.join(dir, 'app');
  fs.writeFileSync(file, `#!/bin/sh\necho "$#|$2|$APPIMAGE" > '${out}.tmp' && mv '${out}.tmp' '${out}'\n`, { mode: 0o755 });
  const { spawn } = await import('node:child_process'), old = spawn('sleep', ['30']);
  startAfter(old.pid, file, { args: ['--user-data-dir', '/a b'], env: { ...process.env, APPIMAGE: '/old' } });
  await new Promise((r) => { setTimeout(r, 500); }); assert.ok(!fs.existsSync(out), 'it waits');
  old.kill();
  for (let i = 0; i < 50 && !fs.existsSync(out); i++) await new Promise((r) => { setTimeout(r, 100); });
  assert.equal(fs.readFileSync(out, 'utf8'), '2|/a b|\n');
  fs.rmSync(dir, { recursive: true });
});

test('everything the pages load is in the package', () => {
  const root = path.resolve(import.meta.dirname, '..'), { files } = yaml.load(fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'));
  for (const page of fs.readdirSync(root).filter((f) => f.endsWith('.html')))
    for (const [, url] of fs.readFileSync(path.join(root, page), 'utf8').matchAll(/(?:src|href)="(?!https?:|#|data:)(?:\.\/)?([^"]+)"/g)) {
      const top = url.split('/')[0]; if (top === 'node_modules') continue; // packages in "dependencies" are always in it
      assert.ok(files.includes(`${top}/**`) || files.includes(url), `${page} loads ${url}`);
    }
});

test('pages shown by the VS Code extension, which has no updater, say who updates it', async () => {
  globalThis.window = { electronAPI: { updateState: async () => null, updateCheck: async () => null } };
  globalThis.document ??= { getElementById: () => null };
  const { initUpdates, updateStatusItem, updateSettingsHtml } = await import('../renderer/app/update.js');
  await initUpdates(() => assert.fail('nothing to redraw'));
  assert.deepEqual([updateStatusItem(), updateSettingsHtml()], ['', '']);
});

test('GitHub is asked for updates only once that is turned on', async () => {
  const asked = [];
  globalThis.window = { electronAPI: { updateState: async () => ({ how: 'auto', phase: 'idle', current: '1.0.0', version: null }), onUpdateState() {}, updateAutomatic: (on) => asked.push(on) } };
  const { initUpdates, setAutoUpdate, updateSettingsHtml } = await import('../renderer/app/update.js');
  const { DB } = await import('../renderer/app/store.js');
  delete DB.settings.autoUpdate;
  await initUpdates(() => {});
  assert.doesNotMatch(updateSettingsHtml(), /id="set-auto-update" checked/);
  setAutoUpdate(true);
  await initUpdates(() => {});
  assert.match(updateSettingsHtml(), /id="set-auto-update" checked/);
  assert.deepEqual(asked, [false, true, true]);
});
