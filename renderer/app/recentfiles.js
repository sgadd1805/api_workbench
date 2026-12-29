// Recently opened files: the ones that were in front, newest first, whichever project they belong to.
// Kept in DB.settings.recentFiles: [path]. The Files view lists them (views/files.js), and File → Open Recent the first few.
import { DB, saveDB } from './store.js';
import { onePath } from './files.js';
import { joinPath, relPath } from '../shared/paths.js';

const MOST = 50;
export const recentFiles = () => (Array.isArray(DB.settings.recentFiles) ? DB.settings.recentFiles : []);
const keep = (list) => { DB.settings.recentFiles = list; saveDB(); };

export function noteRecent(path) {
  if (recentFiles()[0] !== path) keep([path, ...recentFiles().filter((p) => p !== path)].slice(0, MOST));
}
// The path from a folder that was there → where it is now, for the file itself or any inside a folder; null when it's neither.
const under = (from, path, to) => { const rel = path === from ? '' : relPath(from, path); return rel === path ? null : rel ? onePath(joinPath(to, rel)) : to; };
export function recentMoved(from, to) {
  if (recentFiles().some((p) => under(from, p, to))) keep([...new Set(recentFiles().map((p) => under(from, p, to) || p))]);
}
// A file, or a folder with every file in it.
export function forgetRecent(path) {
  const left = recentFiles().filter((p) => !under(path, p, path)); if (left.length < recentFiles().length) keep(left);
}
export const clearRecent = () => keep([]);
