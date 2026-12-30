'use strict';
// App-wide Electron hardening:
//   - IPC handlers only answer the app's own pages (file:// pages inside the app folder); anything else,
//     e.g. a site in the login window, is refused even if it somehow reached ipcRenderer;
//   - permission requests (camera, microphone, location, notifications, MIDI, USB …) are denied, except
//     the clipboard for the app's own pages (Copy buttons); sites in the login window get none;
//     (the Audio page's WAV recording runs ffmpeg / sox from the main process instead: main/audio.js); a meeting recording gets
//     the microphone and the computer's sound, and speaking to the Claude chat the microphone, for the page and the moment the button was
//     pressed in (capture; main/meetings.js);
//   - <webview> can't be attached;
//   - webPreferences for app windows: sandboxed, isolated, no Node, and no spellchecker off macOS
//     (Chromium's would download dictionaries from Google; macOS uses the system's, offline). A session fetches one as soon
//     as it's made, whatever its windows say, so its spellchecker is turned off as well.
const path = require('path');
const { fileURLToPath } = require('url');

const ROOT = path.resolve(__dirname, '..');

function isAppPage(url) {
  try {
    if (!url || !url.startsWith('file:')) return false;
    const file = path.resolve(fileURLToPath(url.split(/[?#]/)[0]));
    return file === ROOT || file.startsWith(ROOT + path.sep);
  } catch { return false; }
}

// Wraps ipcMain so every handler first checks who's calling.
function trustedIpc(ipcMain) {
  const check = (e, channel) => {
    const url = e.senderFrame?.url || e.sender?.getURL?.();
    if (!isAppPage(url)) throw new Error(`Refused ${channel}: not an app page (${String(url).slice(0, 80)})`);
  };
  return {
    handle: (channel, fn) => ipcMain.handle(channel, (e, ...args) => { check(e, channel); return fn(e, ...args); }),
    on: (channel, fn) => ipcMain.on(channel, (e, ...args) => { try { check(e, channel); } catch { return; } fn(e, ...args); }),
    removeHandler: (channel) => ipcMain.removeHandler(channel),
  };
}

const webPreferences = (extra = {}) => ({
  contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
  spellcheck: process.platform === 'darwin', ...extra,
});

// Copy buttons: Electron checks writeText as 'clipboard-read' (and requests 'clipboard-sanitized-write').
const CLIPBOARD = new Set(['clipboard-read', 'clipboard-sanitized-write']);

// What a page may capture now: { page: webContents id, mic, computer, until } | null
let allowed = null;
const capture = { allow(what) { allowed = what; }, can: (what, page = allowed?.page) => !!allowed?.[what] && allowed.page === page && Date.now() < allowed.until };
// 'media' is only ever sound: a request that wants the camera too is refused.
const captures = (wc, permission, details) => (permission === 'media' ? (details?.mediaTypes || []).join() === 'audio' && capture.can('mic', wc?.id) : permission === 'display-capture' && capture.can('computer', wc?.id));

// The empty pages that the main window draws tabs in (main/windows.js), whose own address says nothing.
const drawnByApp = new WeakSet();

function harden(app, session) {
  // Checks only pass an origin ("file:///"), so the page's own URL decides whether it's an app page.
  const allow = (wc, permission, url) => CLIPBOARD.has(permission) && (isAppPage(wc?.getURL?.()) || isAppPage(url) || drawnByApp.has(wc));
  const setup = (ses) => {
    if (process.platform !== 'darwin') { ses.setSpellCheckerLanguages([]); ses.setSpellCheckerEnabled(false); }
    ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(allow(wc, permission, details?.requestingUrl) || (isAppPage(wc?.getURL?.()) && captures(wc, permission, details))));
    // The check also decides whether microphones are listed by name, to choose one. Using one still takes a request.
    ses.setPermissionCheckHandler((wc, permission, origin, details) => allow(wc, permission, origin) || (permission === 'media' && details?.mediaType !== 'video' && isAppPage(wc?.getURL?.())));
  };
  setup(session.defaultSession);
  app.on('session-created', setup);
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (ev) => ev.preventDefault());
  });
}

module.exports = { drawnByApp, capture, isAppPage, trustedIpc, webPreferences, harden, ROOT };
