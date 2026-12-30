// Obsidian vaults that are connected: DB.settings.vaults [{ path, name }], and DB.settings.vault, the path of the one the
// sidebar shows. Their notes are files like any others (files.js); this says which vault a file is in, and works out a daily
// note's name. No DOM.
import { DB, saveDB } from './store.js';
import { baseName, onePath } from './files.js';
import { relPath, samePath } from '../shared/paths.js';

export const vaults = () => (Array.isArray(DB.settings.vaults) ? DB.settings.vaults : []);
export const vaultNow = () => vaults().find((v) => v.path === DB.settings.vault) || vaults()[0] || null;
const inside = (folder, path) => relPath(onePath(folder), path) !== path;
// The vault a file is in: the innermost, should one be inside another.
export const vaultOf = (path) => vaults().filter((v) => inside(v.path, path)).sort((a, b) => b.path.length - a.path.length)[0] || null;

// Where a note is, for its head: the vault, its folders, its name
export const vaultTitle = (v, path) => [v.name, ...relPath(v.path, path).split('/').slice(0, -1), baseName(path).replace(/\.md$/i, '')];

export function connectVault(path, name = '') {
  const at = onePath(path.replace(/(?<=[^\\/:])[\\/]+$/, ''));
  if (!vaults().some((v) => samePath(v.path, at))) DB.settings.vaults = [...vaults(), { path: at, name: name || baseName(at) }];
  DB.settings.vault = vaults().find((v) => samePath(v.path, at)).path; saveDB();
}
// Only forgets it: its files stay as they are.
export function disconnectVault(path) {
  DB.settings.vaults = vaults().filter((v) => v.path !== path);
  if (DB.settings.vault === path) DB.settings.vault = vaults()[0]?.path || '';
  saveDB();
}

// What the sidebar's vault view shows, for the session. found: { names: [path], texts: [{ path, matches }] } for what's typed
export const V = { query: '', found: null, error: '', tags: null, tagsFor: '', known: null };

// ---- a daily note's name: Obsidian writes its format the way moment.js does. → null when it holds something not known here,
// so that no note is made under a name Obsidian wouldn't use.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n) => String(n).padStart(2, '0');
const th = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return { year: t.getUTCFullYear(), week: Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7) };
}
const PART = {
  YYYY: (d) => String(d.getFullYear()), YY: (d) => two(d.getFullYear() % 100), Q: (d) => String(Math.floor(d.getMonth() / 3) + 1),
  M: (d) => String(d.getMonth() + 1), MM: (d) => two(d.getMonth() + 1), MMM: (d) => MONTHS[d.getMonth()].slice(0, 3), MMMM: (d) => MONTHS[d.getMonth()],
  D: (d) => String(d.getDate()), DD: (d) => two(d.getDate()), Do: (d) => th(d.getDate()), ddd: (d) => DAYS[d.getDay()].slice(0, 3), dddd: (d) => DAYS[d.getDay()],
  GGGG: (d) => String(isoWeek(d).year), W: (d) => String(isoWeek(d).week), WW: (d) => two(isoWeek(d).week),
  H: (d) => String(d.getHours()), HH: (d) => two(d.getHours()), h: (d) => String(d.getHours() % 12 || 12), hh: (d) => two(d.getHours() % 12 || 12), mm: (d) => two(d.getMinutes()), ss: (d) => two(d.getSeconds()), A: (d) => (d.getHours() < 12 ? 'AM' : 'PM'), a: (d) => (d.getHours() < 12 ? 'am' : 'pm'),
};
export function formatDate(format, date) {
  let ok = true;
  const out = format.replace(/\[([^\]]*)\]|Do|([A-Za-z])\2*/g, (m, literal) => { if (literal !== undefined) return literal; if (Object.hasOwn(PART, m)) return PART[m](date); ok = false; return m; });
  return ok ? out : null;
}
// settings.daily (main/obsidian.js) → the note's path from the vault, or null
export function dailyPath({ folder, format }, date) {
  const name = formatDate(format, date); if (!name || name.split(/[\\/]/).some((x) => !x || x === '..')) return null;
  return `${folder ? `${folder}/` : ''}${name}.md`;
}
// A template's {{date}}, {{time}} and {{title}}, with their own formats ({{date:YYYY}}) or Obsidian's usual ones
export const fillTemplate = (text, date, title) => text.replace(/\{\{\s*(date|time|title)\s*(?::([^}]*))?\}\}/gi, (m, what, format) => (/title/i.test(what) ? title : formatDate(format?.trim() || (/date/i.test(what) ? 'YYYY-MM-DD' : 'HH:mm'), date) ?? m));

// Where a new note goes that a link names without a folder, from the vault. file: the note with the link
export const newNoteIn = (settings, file) => (settings?.newIn === 'current' ? file.slice(0, Math.max(0, file.lastIndexOf('/'))) : settings?.newIn === 'folder' ? settings.newFolder : '');
