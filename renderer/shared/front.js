// The window in front, of those that show this page's elements: its own, or one with tabs in it (renderer/app/tabwindows.js).
// What is laid over a page (menus, notices, suggestions) goes there, and the clipboard only answers the one with the focus.
let front = globalThis.window;
export const frontWindow = () => front;
export function setFrontWindow(win) { front = win || globalThis.window; }
