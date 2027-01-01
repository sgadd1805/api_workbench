// Knowledge (S.page === 'knowledge'): a kept copy of what was said in Claude Code's sessions, and a search in it. main/knowledge.js
// keeps it; views/knowledge.js draws it, actions/knowledge.js asks for it.
export const ROWS = 30; // sessions shown at first, and with each "Show more"
export const DAYS = [['', 'Any time'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']];
export const knowledge = {
  state: null,        // as main/knowledge-worker.js gives it: { source, sessions, gone, folders, updatedAt, failed }
  error: '', busy: null, // busy: { done, total } while it's updating
  query: '', folder: '', days: '', rows: ROWS,
  found: null,        // the answer: { query, hits, more, partial }
  open: null,         // the session that is read: { id, message, words, session, items, before, after }
};
// The words that were found in a message, as they stand in it.
export function wordsIn(found, id, message) {
  const text = found?.hits.find((h) => h.id === id)?.parts.find((p) => p.message === message)?.text || '';
  return [...new Set([...text.matchAll(/\x01([^\x02]+)\x02/g)].map((m) => m[1].toLowerCase()))];
}
export const sinceOf = (days, now = Date.now()) => (+days ? now - days * 86400e3 : 0);
