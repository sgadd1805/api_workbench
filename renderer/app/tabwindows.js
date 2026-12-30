// Tabs in windows of their own. Such a window has no code and no data: it is an empty page that the main window opened and
// draws in, so a tab that moves there takes its elements along, and everything behind it (the request being sent, the text
// that isn't saved, the task's log) goes on in the main window as if nothing had moved. main/windows.js makes the real window.
//
// The rest of the app says `document` and `window` and needn't know which window a tab is in: here those also look in, and
// listen to, the windows of tabs. That is done once, before the other modules add their listeners (main.js imports this first).
import { S } from './store.js';
import { remember, bringHome } from './groups.js';
import { frontWindow, setFrontWindow } from '../shared/front.js';

const wins = new Map(); // id → { id, win, doc, el: its .editor-group, ready, shown, later: [fn] run once its styles are there }
const api = () => window.electronAPI;
let can = false;
export const canPopOut = () => can;
export const windowOf = (id) => wins.get(id) || null;
export const tabWindows = () => [...wins.values()].map((w) => w.win);
export const newWindowId = () => Date.now().toString(36);

// ---- one document for the rest of the app
const main = globalThis.Document && globalThis.document instanceof Document ? document : null;
const docs = () => [document, ...[...wins.values()].map((w) => w.doc)];
const listeners = []; // { on: 'document' | 'window', type, fn, opts, run }
// Not shared: what is about the main window's own life, and the app's own events (shared/bus.js).
const SHARED = new Set(['focus', 'blur', 'resize', 'keydown', 'keyup', 'mousemove', 'mouseup', 'mousedown', 'pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'dragstart', 'dragend', 'drop']);
const captures = (o) => !!(typeof o === 'object' ? o?.capture : o);
const NATIVE = main && { add: main.addEventListener, remove: main.removeEventListener, winAdd: window.addEventListener, winRemove: window.removeEventListener };
const activeIn = main && ((doc) => Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement').get.call(doc));
const targetIn = (l, w) => (l.on === 'window' ? w.win : w.doc);

function share(target, on, add, remove) {
  const shares = (type) => on === 'document' || SHARED.has(type);
  const drop = (l) => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); remove.call(target, l.type, l.run, l.opts); for (const w of wins.values()) targetIn(l, w).removeEventListener(l.type, l.run, l.opts); };
  target.addEventListener = (type, fn, opts) => {
    if (!fn || !shares(type)) return add.call(target, type, fn, opts);
    if (listeners.some((l) => l.on === on && l.type === type && l.fn === fn && captures(l.opts) === captures(opts))) return undefined;
    const l = { on, type, fn, opts, run: fn };
    if (opts?.once) l.run = function (e) { drop(l); return typeof fn === 'function' ? fn.call(this, e) : fn.handleEvent(e); };
    listeners.push(l);
    add.call(target, type, l.run, opts);
    for (const w of wins.values()) targetIn(l, w).addEventListener(type, l.run, opts);
    return undefined;
  };
  target.removeEventListener = (type, fn, opts) => {
    const l = listeners.find((x) => x.on === on && x.type === type && x.fn === fn && captures(x.opts) === captures(opts));
    if (l) drop(l); else remove.call(target, type, fn, opts);
  };
}
function shareLookups() {
  const { getElementById, querySelector, querySelectorAll, execCommand, elementFromPoint, hasFocus } = document;
  const first = (fn) => (what) => { for (const d of docs()) { const el = fn.call(d, what); if (el) return el; } return null; };
  document.getElementById = first(getElementById);
  document.querySelector = first(querySelector);
  document.querySelectorAll = (what) => (wins.size ? docs().flatMap((d) => [...querySelectorAll.call(d, what)]) : querySelectorAll.call(document, what));
  document.execCommand = (...a) => execCommand.apply(frontWindow().document, a);
  document.elementFromPoint = (x, y) => elementFromPoint.call(frontWindow().document, x, y);
  document.hasFocus = () => docs().some((d) => hasFocus.call(d));
  const of = (name) => Object.getOwnPropertyDescriptor(Document.prototype, name).get;
  const hidden = of('hidden'), { getSelection } = window;
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => activeIn(frontWindow().document) });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => docs().every((d) => hidden.call(d)) });
  window.getSelection = () => { const w = frontWindow(); return w === window ? getSelection.call(window) : w.getSelection(); };
}
if (main) { share(document, 'document', NATIVE.add, NATIVE.remove); share(window, 'window', NATIVE.winAdd, NATIVE.winRemove); shareLookups(); }

const opened = []; // called with each new window: { win, doc, el }
export const onTabWindow = (fn) => opened.push(fn);

// ---- which window is in front
const OVER = ['menu-root', 'search-root', 'modal-root', 'var-complete', 'notice'];
let frontId = null, came = () => {}, quiet = true;
export const onFront = (fn) => { came = fn; }; // fn(its id, or null for the main window, the pointerdown event that told, if one did)
function toFront(id, e = null) {
  if (id && !wins.has(id)) return;
  const w = id && wins.get(id), changed = id !== frontId;
  frontId = id;
  if (changed) {
    setFrontWindow(w?.win);
    const doc = w?.doc || document;
    // A dialog or the search comes along, with the field that was being typed in.
    for (const name of OVER) {
      const el = document.getElementById(name); if (!el || el.ownerDocument === doc) continue;
      const field = activeIn(el.ownerDocument), had = el.contains(field);
      doc.body.append(el);
      if (had) field.focus();
    }
  }
  if (changed || (S.groups[S.focus]?.win || null) !== id) came(id, e);
}
// The window that has the tab in front comes to the front, when another one of the app's is.
export function raise() {
  const id = S.groups[S.focus]?.win || null;
  if (quiet || id === frontId || !document.hasFocus() || (id && !wins.get(id)?.shown)) return;
  api().tabWindow('focus', { id });
}
export const startRaising = () => { quiet = false; };

// ---- opening and closing
const STRIP = '<div class="tab-bar"><div class="tab-strip" role="tablist" aria-label="Open tabs"></div><button class="tab-bar-btn" data-action="tab-history"></button><button class="tab-bar-btn" data-action="tab-home"></button></div><div class="editor-body"></div>';

function mirrorLook(doc) {
  for (const a of ['data-theme', 'lang']) { const v = document.documentElement.getAttribute(a); if (v !== null) doc.documentElement.setAttribute(a, v); }
  // Styles that modules put in the page (the file editor's)
  for (const el of doc.head.querySelectorAll('style[data-copy]')) el.remove();
  doc.head.prepend(...[...document.head.querySelectorAll('style')].map((el) => { const copy = doc.importNode(el, true); copy.dataset.copy = ''; return copy; }));
}

function open(g) {
  const at = g.at || {}, features = ['popup', ...Object.entries({ left: at.x, top: at.y, width: at.width, height: at.height }).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => `${k}=${Math.round(v)}`)].join(',');
  const win = window.open('about:blank', `tabs:${g.win}`, features); if (!win) return null;
  const doc = win.document, el = doc.createElement('div');
  doc.title = 'API Workbench';
  const w = { id: g.win, win, doc, el, ready: false, shown: false, later: [] };
  mirrorLook(doc);
  const links = [...document.querySelectorAll('link[rel="stylesheet"]')].filter((l) => l.ownerDocument === document).map((l) => { const copy = doc.createElement('link'); copy.rel = 'stylesheet'; copy.href = l.href; doc.head.append(copy); return new Promise((done) => { copy.onload = copy.onerror = done; }); });
  doc.body.className = 'main-page tab-window';
  el.className = 'editor-group'; el.innerHTML = STRIP;
  doc.body.append(el);
  for (const l of listeners) targetIn(l, w).addEventListener(l.type, l.run, l.opts);
  win.addEventListener('focus', () => toFront(w.id));
  doc.addEventListener('pointerdown', (e) => toFront(w.id, e), true); // where the window's focus event didn't come
  wins.set(w.id, w);
  for (const fn of opened) fn(w);
  Promise.race([Promise.all(links), new Promise((r) => { setTimeout(r, 1500); })]).then(() => {
    if (!wins.has(w.id)) return;
    w.ready = true; for (const fn of w.later.splice(0)) fn();
    w.shown = true; api().tabWindow('show', { id: w.id, front: !quiet && S.groups[S.focus]?.win === w.id });
  });
  return w;
}
// The windows the groups want: opens the missing ones → those no group wants any more, for closeWindows() once their elements are out of them.
export function syncWindows() {
  if (!can) return [];
  for (const g of [...S.groups]) if (g.win && !wins.has(g.win) && !open(g)) bringHome(g.win);
  return [...wins.values()].filter((w) => !S.groups.some((g) => g.win === w.id));
}
export function closeWindows(list) {
  for (const w of list) {
    if (frontId === w.id) toFront(null);
    const editor = w.doc.getElementById('vscode-layer'); if (editor) document.body.append(editor); // actions/vscode.js
    wins.delete(w.id);
    api().tabWindow('close', { id: w.id });
  }
}

// home(id): the person closed this window. Before the tabs of the last start are opened (groups.js restoreGroups).
export async function initTabWindows(home) {
  can = !!main && !!api().tabWindow && await api().tabWindow('can').then((ok) => ok === true, () => false); // VS Code shows this page too, and has no windows for it
  if (!can) return;
  api().onTabWindow(({ id, what, at }) => {
    if (what === 'close') home(id);
    if (what === 'moved') { const g = S.groups.find((x) => x.win === id); if (g) { g.at = at; remember(); } }
  });
  NATIVE.winAdd.call(window, 'focus', () => toFront(null));
  NATIVE.add.call(document, 'pointerdown', (e) => toFront(null, e), true);
  const look = new MutationObserver(() => { for (const w of wins.values()) mirrorLook(w.doc); });
  look.observe(document.documentElement, { attributes: true }); look.observe(document.head, { childList: true, subtree: true, characterData: true });
}
// Is this place on the screen outside all of the app's windows?
export const outside = ({ screenX: x, screenY: y }) => !(x === 0 && y === 0) // some systems say this when they don't know
  && [window, ...[...wins.values()].map((w) => w.win)].every((w) => x < w.screenX || y < w.screenY || x > w.screenX + w.outerWidth || y > w.screenY + w.outerHeight);
