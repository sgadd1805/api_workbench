// Saved queries that come from a .sql file: their text is read again before it is used, so an edit of the file counts at once.
import { saveDB } from '../store.js';
import { sqlOf } from '../database.js';

// → the message when it can't be read, or ''
export async function readQueryFile(p, q) {
  if (!q?.file) return '';
  const file = q.file, r = await window.electronAPI.dbFile({ file, cwd: p.codeFolder || '' });
  if (!r.ok) return r.error;
  if (q.file === file && q.sql !== r.sql) { q.sql = r.sql; saveDB(); }
  return '';
}
// The text to run, as the file has it now. Throws when it can't be read: an old copy would be wrong without saying so.
export async function currentSql(p, q, databaseId) {
  const error = await readQueryFile(p, q); if (error) throw new Error(error);
  return sqlOf(p, q, databaseId);
}
// Those that a check or a snapshot set uses
export async function readFilesOf(p, ids) {
  for (const id of new Set(ids)) { const q = p.queries.find((x) => x.id === id), error = await readQueryFile(p, q); if (error) throw new Error(`${q.name}: ${error}`); }
}
