'use strict';
// Window lifecycle. The main and Tools windows load bundled pages with the preload (electronAPI);
// the login window (main/login.js) loads arbitrary sites without it.
const { app, BrowserWindow, dialog, screen, shell } = require('electron');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { webPreferences, isAppPage, drawnByApp } = require('./security');
// The app icon (assets/logo.svg rendered at 512 px): window and taskbar icon on Windows / Linux, dock icon on macOS.
const ICON = path.join(ROOT, 'assets', 'icon.png');
const windows = { main: null, tools: null, notes: null, login: null, signIn: null, logs: new Map(), tabs: new Map() }; // logs: source id → window; tabs: windows with tabs of the main one in them, by id
const alive = (w) => (w && !w.isDestroyed() ? w : null);

// App windows get the full electronAPI through the preload, so they must never
// navigate away from the bundled pages (e.g. a link or URL dropped on the window).
// mayOpen(details): the options of a window the page may open itself, or null.
function lockDown(win, mayOpen = () => null) {
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler((details) => {
    const { url } = details, options = mayOpen(details);
    if (options) return { action: 'allow', overrideBrowserWindowOptions: options };
    if (/^https?:/i.test(url) && !require('./vscode').isEditorUrl(url)) shell.openExternal(url); // the editor's address is this app's alone
    return { action: 'deny' };
  });
}

function appWindow(file, options, mayOpen) {
  const win = new BrowserWindow({
    icon: ICON, ...options,
    webPreferences: webPreferences({ preload: path.join(ROOT, 'preload.js') }),
  });
  lockDown(win, mayOpen);
  win.loadFile(path.join(ROOT, file));
  return win;
}

// Set while the terminal has the keyboard (main/terminal.js): Ctrl+W deletes a word there.
let inTerminal = false;
const typingInTerminal = (on) => { inTerminal = on; };

// Whether the VS Code page has the keyboard (main/vscode.js): Ctrl+W closes a file there.
const inEditor = (win) => { try { const f = win.webContents.focusedFrame; return !!f && f !== win.webContents.mainFrame && [f, f.parent, f.parent?.parent].some((x) => x && require('./vscode').isEditorUrl(x.url)); } catch { return false; } };

// ⌘W / Ctrl+W closes the tab in front rather than the window; the page closes the main window itself when no tabs are open.
// preventDefault here also stops the menu accelerator.
function closesTabs(win) {
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.meta || input.control) && !input.shift && !input.alt && input.key.toLowerCase() === 'w' && (input.meta || !inTerminal) && !inEditor(win)) {
      e.preventDefault();
      alive(windows.main)?.webContents.send('shortcut', 'close-tab');
    }
  });
}

// Windows with tabs of the main window in them. The main page opens each one itself, as an empty page that it draws in
// (renderer/app/tabwindows.js), so all of them are one page with one copy of the data. Only its own frame may, not the VS Code
// editor's in it: that is checked once the window is there, since the request to open it doesn't say who asks.
const TABS = /^tabs:([a-z0-9]{1,20})$/;
const numbers = (features) => Object.fromEntries([...String(features).matchAll(/(left|top|width|height)=(-?\d{1,5})(?=,|$)/g)].map((m) => [m[1], +m[2]]));
// Kept inside a screen: the one it was on may not be connected any more.
function onScreen({ left: x, top: y, width = 900, height = 700 }) {
  if (x === undefined || y === undefined) return { width, height };
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea, w = Math.min(width, area.width), h = Math.min(height, area.height);
  return { width: w, height: h, x: Math.min(Math.max(x, area.x), area.x + area.width - w), y: Math.min(Math.max(y, area.y), area.y + area.height - h) };
}
function tabWindowOptions({ url, frameName, features }) {
  const id = url === 'about:blank' && TABS.exec(frameName)?.[1];
  if (!id || alive(windows.tabs.get(id))) return null;
  return { icon: ICON, ...onScreen(numbers(features)), minWidth: 360, minHeight: 240, show: false, autoHideMenuBar: true, webPreferences: webPreferences() };
}
function tookTabs(win, { frameName }) {
  const id = TABS.exec(frameName)?.[1], main = windows.main, tell = (msg) => alive(main)?.webContents.send('tab-window', { id, ...msg });
  if (!id || win.webContents.opener !== main.webContents.mainFrame) { win.destroy(); return; }
  windows.tabs.set(id, win); drawnByApp.add(win.webContents);
  main.webContents.setBackgroundThrottling(false); // it draws these windows, also while it is minimized itself
  lockDown(win); closesTabs(win); require('./menu').show();
  // The page takes its elements out before the window goes, and then asks for that ('close' below).
  win.on('close', (e) => { if (!quitting && alive(main)) { e.preventDefault(); tell({ what: 'close' }); } });
  let timer = 0;
  const moved = () => { clearTimeout(timer); timer = setTimeout(() => { if (alive(win) && win.isVisible() && !win.isMinimized() && !win.isMaximized() && !win.isFullScreen()) tell({ what: 'moved', at: win.getBounds() }); }, 400); };
  win.on('move', moved); win.on('resize', moved);
  win.on('closed', () => {
    if (windows.tabs.get(id) === win) windows.tabs.delete(id);
    // Unless the page asked for it, its tabs have no window now.
    const say = () => tell({ what: 'close' });
    if (quitting) gone.push(say); else say();
    if (!windows.tabs.size) alive(main)?.webContents.setBackgroundThrottling(true);
  });
}
const TAB_WINDOW = {
  can: () => true,
  // A window opened at start stays behind the main one.
  show: ({ id, front }) => { const w = alive(windows.tabs.get(id)); if (!w) return; w.webContents.setZoomFactor(windows.main.webContents.getZoomFactor()); if (front) w.show(); else w.showInactive(); },
  focus: ({ id }) => { const w = alive(id ? windows.tabs.get(id) : windows.main); if (w?.isMinimized()) w.restore(); w?.focus(); },
  close: ({ id }) => { alive(windows.tabs.get(id))?.destroy(); },
  zoom: ({ factor }) => { for (const w of windows.tabs.values()) alive(w)?.webContents.setZoomFactor(Math.min(2, Math.max(0.5, Number(factor) || 1))); },
};

function openMainWindow() {
  windows.main = appWindow('index.html', { width: 1320, height: 880 }, tabWindowOptions);
  windows.main.webContents.on('did-create-window', tookTabs);
  // Loaded again, the page knows nothing of the windows it had: it opens them anew.
  windows.main.webContents.on('did-navigate', () => { for (const w of windows.tabs.values()) alive(w)?.destroy(); });
  closesTabs(windows.main);
  // Only the VS Code page objects to closing, while text there isn't saved or set aside yet.
  windows.main.webContents.on('will-prevent-unload', (e) => {
    if (dialog.showMessageBoxSync(windows.main, { type: 'warning', message: 'The VS Code page has changes that aren\'t saved.', detail: 'Closing now loses them.', buttons: ['Keep open', 'Close anyway'], defaultId: 0, cancelId: 0 }) === 1) { e.preventDefault(); return; }
    quitting = false;
    for (const tell of gone.splice(0)) tell();
  });
  // The main window is the app: closing it takes the (possibly hidden) login, tools and notes windows with it.
  windows.main.on('closed', () => {
    windows.main = null;
    for (const w of [windows.login, windows.signIn, windows.tools, windows.notes, ...windows.logs.values(), ...windows.tabs.values()]) alive(w)?.destroy();
  });
}

// The app was started again while it runs: its window comes to the front instead of a second copy opening.
function showMainWindow() {
  const win = alive(windows.main);
  if (!win) return openMainWindow();
  if (win.isMinimized?.()) win.restore(); // (a VS Code tab has no such thing)
  win.show(); win.focus();
}

function openToolsWindow() {
  if (alive(windows.tools)) return windows.tools.focus();
  windows.tools = appWindow('tools.html', { width: 860, height: 700, title: 'Tools' });
  windows.tools.on('closed', () => { windows.tools = null; });
}

// Popped-out Notes. The notes stay in the main window's DB; this window reads and edits them through
// messages relayed by notes-to-main / notes-to-window (renderer/notes/main.js, actions/notes.js).
const gone = []; // windows of tabs closed while quitting, for when that is called off
let quitting = false; // closing every window on quit isn't the user closing Notes (it reopens next time)
function openNotesWindow() {
  if (alive(windows.notes)) return windows.notes.focus();
  windows.notes = appWindow('notes.html', { width: 820, height: 640, title: 'Notes' });
  windows.notes.on('closed', () => {
    windows.notes = null;
    if (!quitting) alive(windows.main)?.webContents.send('notes-msg', { type: 'window-closed' });
  });
}

// Log lines and task state go to the main window and every popped-out log window.
function broadcast(channel, payload) {
  for (const w of [windows.main, ...windows.logs.values()]) alive(w)?.webContents.send(channel, payload);
}

// Popped-out logs: one window per task / log source (logs.html?id=…). Like Notes, its settings live in
// the main window's DB, so the window asks the main window (logs-to-main / logs-to-window relay);
// lines and searches come straight from main/logs.js and main/serverlogs.js.
function openLogsWindow(id, title = 'Logs') {
  const open = alive(windows.logs.get(id));
  if (open) return open.focus();
  const win = new BrowserWindow({
    width: 1000, height: 720, title, icon: ICON,
    webPreferences: webPreferences({ preload: path.join(ROOT, 'preload.js') }),
  });
  lockDown(win);
  win.loadFile(path.join(ROOT, 'logs.html'), { query: { id } });
  windows.logs.set(id, win);
  win.on('closed', () => {
    if (windows.logs.get(id) === win) windows.logs.delete(id);
    if (!quitting) alive(windows.main)?.webContents.send('logs-msg', { type: 'window-closed', id });
  });
}

function register(ipcMain) {
  ipcMain.handle('tab-window', (_e, { op, ...args }) => (Object.hasOwn(TAB_WINDOW, op) ? TAB_WINDOW[op](args) : false));
  app.on('before-quit', () => { quitting = true; });
  ipcMain.handle('open-logs-window', (_e, { id, title }) => { openLogsWindow(id, title); return true; });
  ipcMain.handle('logs-to-main', (_e, msg) => { alive(windows.main)?.webContents.send('logs-msg', msg); return true; });
  ipcMain.handle('logs-to-window', (_e, { id, msg }) => { alive(windows.logs.get(id))?.webContents.send('logs-msg', msg); return !!alive(windows.logs.get(id)); });
  ipcMain.handle('logs-dock', (_e, id) => {
    alive(windows.main)?.webContents.send('logs-msg', { type: 'dock', id });
    alive(windows.logs.get(id))?.close();
    alive(windows.main)?.focus();
    return true;
  });
  ipcMain.handle('open-notes-window', () => { openNotesWindow(); return true; });
  ipcMain.handle('notes-to-main', (_e, msg) => { alive(windows.main)?.webContents.send('notes-msg', msg); return true; });
  ipcMain.handle('notes-to-window', (_e, msg) => { alive(windows.notes)?.webContents.send('notes-msg', msg); return !!alive(windows.notes); });
  // "Dock" in the Notes window: close it and show Notes in the main window's side panel.
  ipcMain.handle('notes-dock', () => {
    alive(windows.main)?.webContents.send('notes-msg', { type: 'dock' });
    alive(windows.notes)?.close();
    alive(windows.main)?.focus();
    return true;
  });
  ipcMain.handle('open-tools-window', () => { openToolsWindow(); return true; });
  // Hand a value to a tool: to the popped-out Tools window if it's open, else tell the caller to use
  // the side panel instead.
  ipcMain.handle('tools-send', (_e, payload) => {
    if (!alive(windows.tools)) return { target: 'panel' };
    windows.tools.webContents.send('tools-send', payload);
    windows.tools.focus();
    return { target: 'window' };
  });
  // "Dock" in the Tools window: close it and show Tools in the main window's side panel.
  ipcMain.handle('tools-dock', () => {
    alive(windows.tools)?.close();
    alive(windows.main)?.webContents.send('shortcut', 'dock-tools');
    alive(windows.main)?.focus();
    return true;
  });
}

module.exports = { typingInTerminal, windows, alive, broadcast, openMainWindow, showMainWindow, register, ICON };
