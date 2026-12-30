'use strict';
// The menu bar: at the top of the screen on macOS, in the main window on Windows and Linux. The page says what is in it
// (renderer/app/menus.js) and runs what is chosen; here it's only built. The other windows have a small menu of their own.
const { app, dialog, Menu, BrowserWindow } = require('electron');
const { windows, alive } = require('./windows');

const mac = process.platform === 'darwin';
const ROLES = new Set(['cut', 'copy', 'paste']); // what the system has to do itself
const sep = { type: 'separator' };
let full = null, shape = '', small = null;

const appMenu = (preferences) => ({ label: app.name, submenu: [
  { label: `About ${app.name}`, click: about }, sep, ...(preferences ? [preferences, sep] : []),
  { role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }] });
const windowMenu = { role: 'windowMenu' };

// Tools, Notes, logs and the login window
const smallMenu = () => Menu.buildFromTemplate([...(mac ? [appMenu()] : []),
  { label: 'File', submenu: [{ role: 'close' }] }, { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, sep, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] }, windowMenu]);

function about() {
  const { electron, chrome, node } = process.versions;
  dialog.showMessageBox(alive(windows.main) || undefined, { type: 'info', title: `About ${app.name}`, message: `${app.name} ${app.getVersion()}`, detail: `Electron ${electron}\nChromium ${chrome}\nNode.js ${node}\n${process.platform} ${process.arch}`, buttons: ['Close'] });
}

// A window of tabs is a part of the main one: a command is about the tab in front there.
const inTabs = (w) => !!w && [...windows.tabs.values()].includes(w);
const choose = (id) => { const w = alive(windows.main); if (!w) return; if (!inTabs(BrowserWindow.getFocusedWindow())) w.focus(); w.webContents.send('menu-run', id); };
// item: { sep } | { label, items } | { id, label, key, enabled, checked (undefined: no tick), role }
function template(item) {
  if (item.sep) return sep;
  if (item.items) return { label: item.label, submenu: item.items.map(template) };
  // The page gets every key first and handles it; the menu only shows it. macOS asks the menu when the page didn't want the key.
  const key = item.key ? { accelerator: item.key, registerAccelerator: false } : {};
  if (ROLES.has(item.role)) return { role: item.role, label: item.label };
  return { id: item.id, label: item.label, enabled: item.enabled !== false, ...key, ...(item.checked === undefined ? {} : { type: 'checkbox', checked: item.checked }), click: () => choose(item.id) };
}
const leaves = (items) => items.flatMap((x) => (x.items ? leaves(x.items) : x.sep || x.role ? [] : [x]));

function show() {
  if (!mac) { for (const w of [windows.main, ...windows.tabs.values()]) alive(w)?.setMenu(full || small); return; }
  const front = BrowserWindow.getFocusedWindow();
  Menu.setApplicationMenu(full && (!front || front === windows.main || inTabs(front)) && alive(windows.main) ? full : small);
}
// Built again only when something else is in it, so an open menu isn't taken away.
function setMenus(menus) {
  const all = leaves(menus), now = JSON.stringify(menus, (k, v) => (k === 'enabled' || (k === 'checked' && v !== undefined) ? k : v));
  if (full && now === shape) for (const x of all) { const m = full.getMenuItemById(x.id); if (m) { m.enabled = x.enabled !== false; if (x.checked !== undefined) m.checked = x.checked; } }
  else {
    shape = now;
    const settings = all.find((x) => x.id === 'settings');
    full = Menu.buildFromTemplate([...(mac ? [appMenu(settings && template(settings))] : []), ...menus.map(template), ...(mac ? [windowMenu] : [])]);
    show();
  }
  return true;
}

const DO = {
  fullscreen: (w) => w.setFullScreen(!w.isFullScreen()),
  devtools: (w) => w.webContents.toggleDevTools(),
  close: (w) => w.close(),
  quit: () => app.quit(),
  about,
  // On or off, whatever it was: Zen mode.
  'fullscreen-on': (w) => w.setFullScreen(true), 'fullscreen-off': (w) => w.setFullScreen(false),
};

// Before the first window opens.
function start() {
  small = smallMenu(); Menu.setApplicationMenu(small);
  if (mac) { app.on('browser-window-focus', show); app.on('browser-window-blur', show); }
}
function register(ipcMain) {
  ipcMain.handle('menu-set', (_e, menus) => setMenus(menus));
  ipcMain.handle('window-do', (_e, what) => { const f = BrowserWindow.getFocusedWindow(), w = inTabs(f) ? f : alive(windows.main); if (w && Object.hasOwn(DO, what)) DO[what](w); return !!w?.isFullScreen(); });
  ipcMain.handle('app-root', () => app.getAppPath());
}

module.exports = { show, start, register, setMenus, leaves };
