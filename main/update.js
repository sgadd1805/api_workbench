'use strict';
// Updates of the installed app, from the project's GitHub releases (electron-updater). A new version is downloaded in the
// background and installed when the app quits, or at once with "Restart to update". GitHub is asked only on "Check now", or
// by itself once that is turned on in Settings (off by default: renderer/app/update.js).
//
// It's installed after the app has quit ('quit' comes last, once every save is on disk), and only then is the new version
// started. Started any sooner it would find this copy still open and show that one's window instead.
//
// Where the app can't replace itself, it says a new version is out and links to the download: Linux packages (.deb), which
// need an administrator, a folder this user can't write to, and a Mac app without a Developer ID signature, whose updates
// macOS refuses. Run from source there is nothing to update.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const RELEASES = 'https://github.com/sgadd1805/api_workbench/releases';
const FIRST_MS = 15_000, EVERY_MS = 6 * 3600_000;

// → 'auto' | 'manual' | 'source'
async function howToUpdate({ packaged, platform = process.platform, env = process.env, exe = process.execPath, run = execFile }) {
  if (!packaged) return 'source';
  if (platform === 'win32') return 'auto';
  if (platform === 'linux') {
    if (!env.APPIMAGE) return 'manual';
    try { fs.accessSync(path.dirname(env.APPIMAGE), fs.constants.W_OK); return 'auto'; } catch { return 'manual'; }
  }
  // codesign names the certificate an app was signed with; without one there is no Authority line.
  return new Promise((resolve) => run('/usr/bin/codesign', ['-dv', '--verbose=2', path.resolve(exe, '../../..')], (err, _out, said) => resolve(!err && /^Authority=Developer ID Application/m.test(String(said)) ? 'auto' : 'manual')));
}

// Starts an AppImage once process `pid` is gone, as this one was started (another --user-data-dir stays that one). The
// files Chromium has open are passed on to what it starts: closed first, or the old version stays mounted. An AppImage
// needs bash anyway, and sh can't close files numbered above 9.
const WAIT = 'for f in /proc/self/fd/*; do n=${f##*/}; [ "$n" -gt 2 ] && eval "exec $n>&-"; done; while kill -0 "$1" 2>/dev/null; do sleep 0.1; done; shift; exec "$@"';
function startAfter(pid, file, { args = process.argv.slice(1), env = process.env, run = spawn } = {}) {
  const { APPIMAGE, APPDIR, ARGV0, OWD, ...rest } = env; // the old file's
  run('/usr/bin/env', ['bash', '-c', WAIT, 'bash', String(pid), file, ...args], { detached: true, stdio: 'ignore', env: rest }).unref();
}

// state: { how, phase, current, version, percent, error, at }
//   phase: 'idle' | 'checking' | 'available' (manual: to download) | 'downloading' | 'ready' (installed when the app quits)
function createUpdates({ app, updater, how, platform = process.platform, env = process.env, changed = () => {}, relaunch = startAfter }) {
  const state = { how, phase: 'idle', current: app.getVersion(), version: null, percent: 0, error: '', at: 0 };
  const set = (part) => { Object.assign(state, part); changed({ ...state }); };
  let on = false, first = null, every = null, restarting = false;
  if (how === 'source') return { state: () => ({ ...state }), automatic() {}, check: async () => ({ ...state }), restart: () => false };

  updater.autoDownload = how === 'auto';
  // macOS prepares the update itself and swaps it in on quit. Elsewhere it's done below.
  updater.autoInstallOnAppQuit = how === 'auto' && platform === 'darwin';
  updater.on('update-available', (info) => set({ phase: how === 'auto' ? 'downloading' : 'available', version: info.version, percent: 0 }));
  updater.on('update-not-available', () => set({ phase: 'idle', version: null }));
  updater.on('download-progress', (p) => { const percent = Math.floor(p.percent); if (percent !== state.percent) set({ percent }); });
  updater.on('update-downloaded', (info) => set({ phase: 'ready', version: info.version, percent: 100 }));
  updater.on('error', (err) => { restarting = false; set({ phase: state.phase === 'ready' ? 'ready' : 'idle', error: String(err?.message || err).split('\n')[0] }); });

  let file = env.APPIMAGE;
  updater.on('appimage-filename-updated', (now) => { file = now; });
  app.on('quit', (_e, code) => {
    if (state.phase !== 'ready' || code || platform === 'darwin') return;
    if (platform === 'win32') { updater.install(true, restarting); return; } // the installer waits for this process, then starts the app
    updater.install(true, false);
    if (restarting) relaunch(process.pid, file); // the old version, if the new one couldn't be put in its place
  });

  async function check() {
    if (['checking', 'downloading', 'ready'].includes(state.phase)) return { ...state };
    set({ phase: 'checking', error: '' });
    try {
      const found = await updater.checkForUpdates();
      found?.downloadPromise?.catch(() => {}); // reported by 'error'
      set({ at: Date.now(), ...(state.phase === 'checking' && { phase: 'idle' }) });
    } catch (err) { set({ phase: 'idle', error: String(err?.message || err).split('\n')[0] }); }
    return { ...state };
  }
  return {
    state: () => ({ ...state }),
    check,
    // Looking by itself, soon after the start and every few hours
    automatic(want) {
      if (want === on) return;
      on = want;
      clearTimeout(first); clearInterval(every);
      if (on) { first = setTimeout(check, FIRST_MS); every = setInterval(check, EVERY_MS); }
    },
    restart() {
      if (state.phase !== 'ready') return false;
      restarting = true;
      if (platform === 'darwin') updater.quitAndInstall(); else app.quit();
      return true;
    },
  };
}

let updates = null;
function register(ipcMain) {
  const { app, shell } = require('electron');
  const { windows, alive } = require('./windows');
  const ready = () => (updates ||= howToUpdate({ packaged: app.isPackaged }).then((how) => createUpdates({
    app, how, updater: how === 'source' ? null : require('electron-updater').autoUpdater,
    changed: (state) => alive(windows.main)?.webContents.send('update-state', state),
  })));
  ipcMain.handle('update-state', async () => (await ready()).state());
  ipcMain.handle('update-check', async () => (await ready()).check());
  ipcMain.handle('update-automatic', async (_e, on) => { (await ready()).automatic(!!on); return true; });
  ipcMain.handle('update-restart', async () => (await ready()).restart());
  ipcMain.handle('update-releases', () => shell.openExternal(RELEASES));
}

module.exports = { howToUpdate, startAfter, createUpdates, register };
