// Saving a text that Claude wrote as a note in an Obsidian vault: a test plan, a meeting's notes. The notes are ordinary files
// (main/projectfiles.js), and one that is there is never written over unless that was asked for.
import { joinPath } from '../../shared/paths.js';
import { onePath } from '../files.js';
import { refreshTree } from './files.js';

const files = (op, opts) => window.electronAPI.projectFile(op, opts);

// A name that a file can have on every system, and that Obsidian can link to; '' when nothing is left of it
export function noteName(text) {
  const name = String(text ?? '').replace(/\.md$/i, '').replace(/[\u0000-\u001f\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120).replace(/[. ]+$/, '').trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name) ? `${name} note` : name;
}
// A folder as it was typed → from the vault, with "/", or null when it leads out of the vault
export function noteFolder(text) {
  const parts = String(text ?? '').split(/[\\/]+/).map((x) => x.trim()).filter((x) => x && x !== '.');
  return parts.some((x) => x === '..' || /[\u0000-\u001f:*?"<>|]/.test(x)) ? null : parts.join('/');
}
export const notePath = ({ vault, folder, name }) => { const at = noteFolder(folder), called = noteName(name); return at === null || !called ? null : onePath(joinPath(vault, `${at ? `${at}/` : ''}${called}.md`)); };

// vault: its path, folder: from the vault, name: without .md. was: the text it has if nobody else changed it, replace: whatever it has.
// → { ok, path } | { there: path } when another note has that name | { error }
export async function saveNote({ vault, folder = '', name, text, was = null, replace = false }) {
  if (noteFolder(folder) === null) return { error: 'The folder has to be one in the vault, such as Work/QA' };
  const path = notePath({ vault, folder, name }); if (!path) return { error: 'The note needs a name' };
  const root = await files('check', { paths: [vault] }); if (!root.ok || !root.now[0]) return { error: root.error || 'The vault\'s folder is no longer there' };
  const now = await files('read', { path }); if (!now.ok) return { error: now.error };
  let seen = null, bom = false, body = text;
  if (!now.gone) {
    if (now.draft) return { error: 'That note is open with changes that aren\'t saved. Save or close it first' };
    if (!replace && (was === null || now.text === undefined || now.text.replace(/\r\n/g, '\n') !== was)) return { there: path };
    if (now.text === undefined || now.readOnly) return { error: now.cannot || now.readOnly };
    seen = { mtimeMs: now.mtimeMs, size: now.size }; bom = now.bom; if (now.eol === '\r\n') body = text.replace(/\r?\n/g, '\r\n');
  } else {
    const made = await files('create', { path }); if (!made.ok) return /already there/.test(made.error) ? { there: path } : { error: made.error };
    seen = (await files('check', { paths: [path] })).now?.[0] || null;
  }
  const w = seen ? await files('write', { path, text: body, bom, seen }) : { ok: false, error: 'The note could not be made' };
  if (!w.ok) return { error: w.error };
  if (w.changed) return { there: path };
  refreshTree(); return { ok: true, path };
}
