// Where you were (Go → Back and Forward), the place of the last edit, and the tabs closed last. A place is { key, line }:
// a tab's key (groups.js) and, for a file, the line the caret was on. Kept for the session only.
const MOST = 60, NEAR = 10; // a jump of fewer lines isn't another place

export function makePlaces() {
  let list = [], at = -1;
  return {
    visit(key, line) {
      const now = list[at];
      if (now?.key === key) {
        if (line === undefined) return;
        if (now.line === undefined || Math.abs(now.line - line) < NEAR) { now.line = line; return; }
      }
      list = [...list.slice(0, at + 1), { key, line }].slice(-MOST); at = list.length - 1;
    },
    // The next place in that direction that can still be shown, or null.
    look(by, alive) { for (let i = at + by; list[i]; i += by) if (alive(list[i].key)) return i; return -1; },
    step(by, alive) { const i = this.look(by, alive); if (i < 0) return null; at = i; return list[i]; },
  };
}
export const places = makePlaces();
export const lastEdit = { path: '', line: 0, col: 0 };

export const closedTabs = [];
export function noteClosed(keys) { for (const k of keys) { const i = closedTabs.indexOf(k); if (i >= 0) closedTabs.splice(i, 1); closedTabs.push(k); } closedTabs.splice(0, closedTabs.length - 30); }
