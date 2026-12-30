// Tab history (Go → Tab History…): the tabs that were in front, newest first, and which of them were closed, for Reopen Closed Tab.
// Kept in DB.settings.tabHistory: [{ key: a tab's key (groups.js), at: when it last came forward or was closed, closed?: true }].
import { DB, saveDB, findReq } from './store.js';
import { isReq, isFile, isChat, isOpen, idOf, fileTabs } from './groups.js';
import { chatExists } from './chats.js';
import { isUntitled } from './files.js';

const MOST = 100;
const list = () => (Array.isArray(DB.settings.tabHistory) ? DB.settings.tabHistory : []);
// Which entry the page of a history entry showed isn't kept, and neither is a text without a name once it's closed.
const kept = (key) => (isFile(key) ? !isUntitled(idOf(key)) : key !== 'p:history' && key !== 'p:cause');

// Can this tab be brought forward? A request or a Claude topic may have been deleted.
export const canShow = (key) => (isReq(key) ? !!findReq(idOf(key)) : isFile(key) ? kept(key) || fileTabs().includes(idOf(key)) : isChat(key) ? chatExists(idOf(key)) : kept(key));

function put(entries) {
  const keys = new Set(entries.map((e) => e.key));
  DB.settings.tabHistory = [...entries, ...list().filter((e) => !keys.has(e.key))].slice(0, MOST);
  saveDB();
}
export function noteVisit(key, now = Date.now()) {
  const first = list()[0];
  if (kept(key) && (first?.key !== key || first.closed)) put([{ key, at: now }]);
}
// Closed together: the last one is the first to be reopened.
export function noteClosed(keys, now = Date.now()) {
  const gone = keys.filter(kept); if (gone.length) put(gone.map((key) => ({ key, at: now, closed: true })).reverse());
}
// A file has another name now.
export function noteMoved(from, to) {
  const was = list().find((e) => e.key === from); if (!was) return;
  DB.settings.tabHistory = list().filter((e) => e.key !== to).map((e) => (e === was ? { ...e, key: to } : e)); saveDB();
}
export const lastClosed = () => list().find((e) => e.closed && !isOpen(e.key) && canShow(e.key))?.key || null;
export function clearTabHistory() { DB.settings.tabHistory = []; saveDB(); }

// What can be gone to: [{ key, at, open }], without the tab in front (except).
export const tabHistory = (except = null) => list().filter((e) => e.key !== except && canShow(e.key)).map(({ key, at }) => ({ key, at, open: isOpen(key) }));
