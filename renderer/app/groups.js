// The editor area's layout: up to six groups (sides) side by side, then one for each window of tabs (win: its id, at: where it is on the
// screen; tabwindows.js), each with its own strip of tabs. A tab is a request, a page,
// a file or a Claude topic; every tab is open once, in one group. S.page, S.req, S.file (with S.page 'file') and S.chat (with 'chat') stay the source of truth for what the focused group shows:
// the rest of the app sets those, and syncGroups() (called by renderAll) finds or adds the tab and brings its group forward.
import { DB, S, saveDB, tabFor, activateTab, closeTab } from './store.js';

export const MAX_GROUPS = 6;
export const reqKey = (id) => 'r:' + id;
export const pageKey = (name) => 'p:' + name;
export const fileKey = (path) => 'f:' + path;
export const chatKey = (id) => 'c:' + id;
export const isFile = (key) => !!key?.startsWith('f:');
export const isChat = (key) => !!key?.startsWith('c:');
export const isReq = (key) => !!key?.startsWith('r:');
export const idOf = (key) => key.slice(2);

// size: how wide a side is beside the others, once one was resized
const group = (more) => ({ tabs: [], active: null, ...more });
export const sizeOf = (g) => (g?.size > 0 ? g.size : 1);
// The groups in the main window. They come first in S.groups.
export const sides = () => S.groups.filter((g) => !g.win);
let lastSide = 0; // the side of the main window that was in front last
export const mainSide = () => Math.max(0, Math.min(lastSide, sides().length - 1));
function front(i) { S.focus = i; if (!S.groups[i]?.win) lastSide = i; }
export const currentKey = () => (S.page === 'file' ? fileKey(S.file) : S.page === 'chat' ? chatKey(S.chat) : S.page !== 'request' ? pageKey(S.page) : S.req ? reqKey(S.req.id) : null);
const groupWith = (key) => S.groups.findIndex((g) => g.tabs.includes(key));

// Is this page ('request' = any request, 'file' = any file, 'chat' = any topic in a tab of its own) on screen, in any group?
export const showing = (page) => (S.groups.length ? S.groups.some((g) => (page === 'request' ? isReq(g.active) : page === 'file' ? isFile(g.active) : page === 'chat' ? isChat(g.active) : g.active === pageKey(page))) : S.page === page);
// The group the live request editor is in (S.req's), or -1. The others show a still copy if they're on a request too.
export const liveGroup = () => (S.req ? S.groups.findIndex((g) => g.active === reqKey(S.req.id)) : -1);

function insert(g, key, at = g.active ? g.tabs.indexOf(g.active) + 1 : g.tabs.length) { g.tabs.splice(Math.max(0, Math.min(at, g.tabs.length)), 0, key); }

// Makes a tab the current one.
function adopt(key) {
  if (!key) { S.page = 'request'; S.req = null; return; } // the tabs that are left are in windows of their own
  if (isReq(key)) { activateTab(idOf(key)); S.page = 'request'; } else if (isFile(key)) { S.file = idOf(key); S.page = 'file'; } else if (isChat(key)) { S.chat = idOf(key); S.page = 'chat'; } else S.page = idOf(key);
}

export function syncGroups() {
  if (!S.groups.length) S.groups = [group()];
  for (const g of S.groups) g.tabs = g.tabs.filter((k) => !isReq(k) || tabFor(idOf(k)));
  let focused = S.groups[S.focus] || S.groups[0];
  const now = currentKey();
  for (const t of S.tabs) if (groupWith(reqKey(t.id)) < 0) insert(focused, reqKey(t.id), reqKey(t.id) === now ? undefined : focused.tabs.length);
  if (now) {
    if (groupWith(now) < 0) insert(focused, now);
    focused = S.groups[groupWith(now)];
    focused.active = now;
  }
  for (const g of S.groups) if (!g.tabs.includes(g.active)) g.active = g.tabs.at(-1) || null;
  // A group without tabs closes, unless it's the main window's only one.
  const main = sides(), last = main[mainSide()], kept = main.filter((g) => g.tabs.length);
  S.groups = [...(kept.length ? kept : [main.includes(focused) ? focused : main[0] || group()]), ...S.groups.filter((g) => g.win && g.tabs.length)];
  if (!S.groups.includes(focused)) focused = S.groups[0];
  if (S.groups.includes(last)) lastSide = S.groups.indexOf(last); // one before it closed
  front(S.groups.indexOf(focused));
  // The last request closed or was deleted, but other tabs are open.
  if (currentKey() !== focused.active) adopt(focused.active);
  // With a page in front, S.req is still the request on screen beside it.
  if (S.page !== 'request') {
    const shown = S.groups.map((g) => g.active).filter(isReq);
    if (shown.length && !shown.includes(reqKey(S.req?.id))) activateTab(idOf(shown[0]));
  }
  remember();
}

// Another group comes forward. → true when what it shows has to be drawn (it was a still copy)
export function focusGroup(i) {
  const g = S.groups[i]; if (!g || i === S.focus) return false;
  const before = S.req;
  front(i); adopt(g.active);
  return S.req !== before;
}

// The tab to the right (else left) takes the closed one's place. → the request's Tab object, for a request
export function closeKey(key) {
  const i = groupWith(key), g = S.groups[i]; if (!g) return null;
  const at = g.tabs.indexOf(key);
  g.tabs.splice(at, 1);
  if (g.active === key) g.active = g.tabs[Math.min(at, g.tabs.length - 1)] || null;
  const tab = isReq(key) ? closeTab(idOf(key)) : null;
  const near = sides(); // a side that closes leaves the one beside it in front
  if (i === S.focus) adopt(g.active || (g.win ? near[mainSide()] : near[i - 1] || near[i + 1])?.active || null);
  if (!S.tabs.length) S.req = null;
  return tab;
}
// Another file takes a tab's place, or the same one under a new name.
export function replaceKey(old, key) {
  const g = S.groups[groupWith(old)]; if (!g || groupWith(key) >= 0) return;
  g.tabs[g.tabs.indexOf(old)] = key;
  if (g.active === old) g.active = key;
  if (currentKey() === old) adopt(key);
}
export const isOpen = (key) => S.groups.some((g) => g.tabs.includes(key));
export const chatTabs = () => S.groups.flatMap((g) => g.tabs).filter(isChat).map(idOf);
export const fileTabs = () => S.groups.flatMap((g) => g.tabs).filter(isFile).map(idOf);
export function closePage(name) { closeKey(pageKey(name)); if (S.page === name) S.page = 'request'; }

// Where a new side for this tab would go (`to` as in moveKey), or -1 if it can't have one: there are six, or it would only
// take the place of the side it has to itself.
export function newSide(key, to = 'side') {
  const i = groupWith(key), from = S.groups[i], n = sides().length; if (!from) return -1;
  const place = Math.min(n, to?.side ?? (from.win ? n : i + 1)), closes = !from.win && from.tabs.length < 2;
  return n - closes >= MAX_GROUPS || (closes && (place === i || place === i + 1)) ? -1 : place;
}
// Moves a tab within its strip or to another group: `to` is its place in S.groups, 'side' for a new side after the
// tab's own, { side } for a new one at that place, or { win, at } for a window of its own.
export function moveKey(key, to, index) {
  const from = S.groups[groupWith(key)]; if (!from) return false;
  let target = S.groups[to];
  if (!target) {
    if (to?.win) {
      if (from.win && from.tabs.length < 2) return false;
      S.groups.push(target = group({ win: to.win, at: to.at }));
    } else {
      const place = newSide(key, to); if (place < 0) return false;
      const sizes = sides().map((g) => g.size).filter(Boolean);
      S.groups.splice(place, 0, target = group(sizes.length ? { size: sizes.reduce((a, b) => a + b) / sizes.length } : {}));
    }
  }
  const at = from.tabs.indexOf(key);
  from.tabs.splice(at, 1);
  if (from !== target && from.active === key) from.active = from.tabs[Math.min(at, from.tabs.length - 1)] || null;
  insert(target, key, index ?? target.tabs.length);
  target.active = key;
  front(S.groups.indexOf(target)); adopt(key);
  return true;
}
// A window's tabs go to the main window, the one in front there too.
export function bringHome(win) {
  const g = S.groups.find((x) => x.win === win); if (!g) return;
  const to = S.groups[mainSide()];
  S.groups = S.groups.filter((x) => x !== g);
  to.tabs.push(...g.tabs);
  to.active = g.active;
  front(S.groups.indexOf(to)); adopt(to.active);
}
export const nextSide = (i) => (i + 1) % sides().length;

// Open tabs survive restarts. A history entry's page and why a job failed don't: which one they showed isn't kept.
export function remember() {
  const L = DB.settings.layout; if (!L) return;
  const groups = S.groups.map((g) => ({ ...g, tabs: g.tabs.filter((k) => k !== 'p:history' && k !== 'p:cause') })).filter((g) => g.tabs.length);
  if (JSON.stringify([groups, S.focus]) === JSON.stringify([L.groups, L.focus])) return;
  L.groups = groups; L.focus = S.focus; saveDB();
}

// After restoreTabs(). pages: the page names this version knows. windows: whether tabs can have windows of their own here.
export function restoreGroups(pages, { windows = false } = {}) {
  const seen = new Set(), saved = (Array.isArray(DB.settings.layout.groups) ? DB.settings.layout.groups : []).filter((g) => Array.isArray(g?.tabs));
  const known = (k) => typeof k === 'string' && !seen.has(k) && (isReq(k) ? !!tabFor(idOf(k)) : isFile(k) || isChat(k) ? k.length > 2 : pages.includes(idOf(k))) && !!seen.add(k);
  const side = (list, more) => list.map((g) => ({ tabs: g.tabs.filter(known), active: g.active, ...more?.(g) })).filter((g) => g.tabs.length);
  const main = side(saved.filter((g) => !g.win).slice(0, MAX_GROUPS), (g) => (g.size > 0 ? { size: +g.size } : {})), own = side(saved.filter((g) => g.win), (g) => ({ win: String(g.win), at: g.at }));
  // How wide the two sides were, as it was kept before there could be more
  const old = DB.settings.layout.groupRatio; delete DB.settings.layout.groupRatio;
  if (main.length === 2 && old > 0 && old < 1 && old !== 0.5 && !main.some((g) => g.size)) { main[0].size = old; main[1].size = 1 - old; }
  if (!windows && own.length) { main[0] ||= group(); main[0].tabs.push(...own.splice(0).flatMap((g) => g.tabs)); }
  if (own.length && !main.length) main.push(group());
  S.groups = [...main, ...own];
  for (const g of S.groups) if (!g.tabs.includes(g.active)) g.active = g.tabs[0] || null;
  const { focus } = DB.settings.layout; // the app starts in the main window
  front(main[focus] ? focus : 0);
  if (S.groups.length) adopt(S.groups[S.focus].active);
  syncGroups();
}
