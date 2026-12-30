// The editor area's layout: one or two groups side by side, each with its own strip of tabs. A tab is a request, a page,
// a file or a Claude topic; every tab is open once, in one group. S.page, S.req, S.file (with S.page 'file') and S.chat (with 'chat') stay the source of truth for what the focused group shows:
// the rest of the app sets those, and syncGroups() (called by renderAll) finds or adds the tab and brings its group forward.
import { DB, S, saveDB, tabFor, activateTab, closeTab } from './store.js';

export const MAX_GROUPS = 2;
export const reqKey = (id) => 'r:' + id;
export const pageKey = (name) => 'p:' + name;
export const fileKey = (path) => 'f:' + path;
export const chatKey = (id) => 'c:' + id;
export const isFile = (key) => !!key?.startsWith('f:');
export const isChat = (key) => !!key?.startsWith('c:');
export const isReq = (key) => !!key?.startsWith('r:');
export const idOf = (key) => key.slice(2);

const group = () => ({ tabs: [], active: null });
export const currentKey = () => (S.page === 'file' ? fileKey(S.file) : S.page === 'chat' ? chatKey(S.chat) : S.page !== 'request' ? pageKey(S.page) : S.req ? reqKey(S.req.id) : null);
const groupWith = (key) => S.groups.findIndex((g) => g.tabs.includes(key));

// Is this page ('request' = any request, 'file' = any file, 'chat' = any topic in a tab of its own) on screen, in either group?
export const showing = (page) => (S.groups.length ? S.groups.some((g) => (page === 'request' ? isReq(g.active) : page === 'file' ? isFile(g.active) : page === 'chat' ? isChat(g.active) : g.active === pageKey(page))) : S.page === page);
// The group the live request editor is in (S.req's), or -1. The other group shows a still copy if it's on a request too.
export const liveGroup = () => (S.req ? S.groups.findIndex((g) => g.active === reqKey(S.req.id)) : -1);

function insert(g, key, at = g.active ? g.tabs.indexOf(g.active) + 1 : g.tabs.length) { g.tabs.splice(Math.max(0, Math.min(at, g.tabs.length)), 0, key); }

// Makes a tab the current one.
function adopt(key) {
  if (!key) { S.page = 'request'; return; }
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
  // A group without tabs closes, unless it's the only one.
  const kept = S.groups.filter((g) => g.tabs.length);
  S.groups = kept.length ? kept : [focused];
  if (!S.groups.includes(focused)) focused = S.groups[0];
  S.focus = S.groups.indexOf(focused);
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
  S.focus = i; adopt(g.active);
  return S.req !== before;
}

// The tab to the right (else left) takes the closed one's place. → the request's Tab object, for a request
export function closeKey(key) {
  const i = groupWith(key), g = S.groups[i]; if (!g) return null;
  const at = g.tabs.indexOf(key);
  g.tabs.splice(at, 1);
  if (g.active === key) g.active = g.tabs[Math.min(at, g.tabs.length - 1)] || null;
  const tab = isReq(key) ? closeTab(idOf(key)) : null;
  if (i === S.focus) adopt(g.active || S.groups.find((x) => x !== g)?.active || null);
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

// Moves a tab within its strip or to another group; to one past the last group opens a new one.
export function moveKey(key, to, index) {
  const from = S.groups[groupWith(key)]; if (!from || to >= MAX_GROUPS) return false;
  if (to >= S.groups.length) { if (from.tabs.length < 2) return false; S.groups.push(group()); }
  const target = S.groups[to], at = from.tabs.indexOf(key);
  from.tabs.splice(at, 1);
  if (from !== target && from.active === key) from.active = from.tabs[Math.min(at, from.tabs.length - 1)] || null;
  insert(target, key, index ?? target.tabs.length);
  target.active = key;
  S.focus = to; adopt(key);
  return true;
}
export const otherGroup = (i) => (i === 0 ? 1 : 0);

// Open tabs survive restarts. A history entry's page and why a job failed don't: which one they showed isn't kept.
function remember() {
  const L = DB.settings.layout; if (!L) return;
  const groups = S.groups.map((g) => ({ tabs: g.tabs.filter((k) => k !== 'p:history' && k !== 'p:cause'), active: g.active })).filter((g) => g.tabs.length);
  if (JSON.stringify([groups, S.focus]) === JSON.stringify([L.groups, L.focus])) return;
  L.groups = groups; L.focus = S.focus; saveDB();
}

// After restoreTabs(). pages: the page names this version knows.
export function restoreGroups(pages) {
  const { groups, focus } = DB.settings.layout, seen = new Set();
  const known = (k) => typeof k === 'string' && !seen.has(k) && (isReq(k) ? !!tabFor(idOf(k)) : isFile(k) || isChat(k) ? k.length > 2 : pages.includes(idOf(k))) && !!seen.add(k);
  S.groups = (Array.isArray(groups) ? groups : []).slice(0, MAX_GROUPS).map((g) => ({ tabs: (g?.tabs || []).filter(known), active: g?.active })).filter((g) => g.tabs.length);
  for (const g of S.groups) if (!g.tabs.includes(g.active)) g.active = g.tabs[0];
  S.focus = S.groups[focus] ? focus : 0;
  if (S.groups.length) adopt(S.groups[S.focus].active);
  syncGroups();
}
