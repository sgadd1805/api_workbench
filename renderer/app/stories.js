// Story changes: its state for the session, and epics (reading: main/stories.js; drawing: views/stories.js; doing: actions/stories.js).
// Epic: { id, name, rally: the Rally item it was made from ('F210') | '', stories: [key], createdAt }, in DB.epics. A key is a ticket, or for a
// branch that names none "repository\nbranch". A story is in one epic at a time. Epics are kept in db.json and nowhere else.
import { DB, uid } from './store.js';
import { ticketsIn } from './todos.js';

export const stories = {
  folder: '', folders: [],         // whose code: the project's, or one of these
  repo: '', main: '', list: null, older: 0, error: '', // main/stories.js list()
  edits: null,                     // what Claude Code edited: [{ path, branch, at, title }]
  open: null,                      // on the page: { branch, kind } | { epic: id } | null
  detail: null, problem: '',       // main/stories.js open() of that branch
  diff: null, whole: false,        // the open file: { file, from, area, patch, text, id, since, truncated, error }; whole: all its changes, not only what's new
  split: false, picked: new Set(),
  shut: new Set(['merged']), unfolded: new Set(), // lists: epics that are folded; kinds of files that aren't
  parents: new Map(),              // ticket → what Rally says it's part of: { id, name } | null
};

// ---- stories
const localName = (s) => (s.kind === 'remote' ? s.branch.slice(s.branch.indexOf('/') + 1) : s.branch);
export const ticketOf = (s) => ticketsIn(s.branch.replace(/[-_/.]/g, ' '))[0] || '';
export const keyOf = (s, repo = stories.repo) => ticketOf(s) || `${repo}\n${localName(s)}`;
export const isTicketKey = (key) => !key.includes('\n');
// What to call it while Rally doesn't say: 'feature/US1042-refund-reasons' → 'Refund reasons'
export function nameFrom(s) {
  const id = ticketOf(s); if (!id) return s.branch;
  const words = localName(s).split('/').at(-1).replace(new RegExp(id, 'i'), '').replace(/[-_.]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}
export const sameBranch = (a, b) => !!a && !!b && a.branch === b.branch && a.kind === b.kind;
export const storyNow = () => (stories.open?.branch && stories.list?.find((s) => sameBranch(s, stories.open))) || null;

// ---- epics
export const epic = (id) => DB.epics.find((e) => e.id === id) || null;
export const epicOf = (key) => DB.epics.find((e) => e.stories.includes(key)) || null;
export function addEpic(name, rally = '') {
  const e = { id: uid(), name: name.trim(), rally, stories: [], createdAt: Date.now() };
  DB.epics.push(e); return e;
}
// into: an epic, or null for none
export function tagStory(key, into) {
  for (const e of DB.epics) if (e !== into) e.stories = e.stories.filter((k) => k !== key);
  if (into && !into.stories.includes(key)) into.stories.push(key);
}
// → a function that puts it back
export function removeEpic(e) {
  const at = DB.epics.indexOf(e); DB.epics.splice(at, 1);
  return () => { for (const k of e.stories) tagStory(k, null); DB.epics.splice(at, 0, e); };
}
// What main/stories.js has to look for beside the local branches
export const taggedHere = () => DB.epics.flatMap((e) => e.stories).flatMap((k) => { if (isTicketKey(k)) return [k]; const [repo, name] = k.split('\n'); return !stories.repo || repo === stories.repo ? [name] : []; });

// The list as it's shown → { epics: [{ epic, rows }], rest: rows, merged: rows }. Row: { key, story | null (no branch here) }
export function grouped() {
  const list = stories.list || [], row = (s) => ({ key: keyOf(s), story: s }), own = list.filter((s) => !s.main), taken = new Set();
  const epics = DB.epics.map((e) => ({ epic: e, rows: e.stories.filter((k) => epicOf(k) === e).flatMap((key) => {
    const mine = own.filter((s) => keyOf(s) === key); mine.forEach((s) => taken.add(s));
    return mine.length ? mine.map(row) : isTicketKey(key) ? [{ key, story: null }] : [];
  }) }));
  const left = list.filter((s) => !taken.has(s));
  return { epics, rest: left.filter((s) => !s.merged || s.top).map(row), merged: left.filter((s) => s.merged && !s.top).map(row) };
}

// Files that more than one of these stories still changes → [{ path, keys }]
export function overlaps(rows) {
  const by = new Map();
  for (const { key, story: s } of rows) if (s && !s.merged) for (const p of s.paths || []) by.set(p, (by.get(p) || new Set()).add(isTicketKey(key) ? key : s.branch));
  return [...by].filter(([, k]) => k.size > 1).map(([path, k]) => ({ path, keys: [...k] })).sort((a, b) => (a.path < b.path ? -1 : 1));
}

// The last edit Claude Code made to each file of a story → Map path → { at, title }. One made on another story's branch isn't this one's;
// one made on main, before the branch was there, is, when it's from after the branch's start.
export function claudeIn(s) {
  const out = new Map(); if (!stories.edits || !s) return out;
  const name = localName(s), others = new Set((stories.list || []).filter((x) => !x.main && !sameBranch(x, s)).map(localName));
  for (const e of stories.edits) if (e.branch === name || (!others.has(e.branch) && e.at >= s.since)) out.set(e.path, e);
  return out;
}

// ---- files
export const counted = (d) => (d?.files || []).filter((f) => !f.fold);
export const FOLDS = [['tests', 'Tests'], ['spaces', 'Only spaces or formatting'], ['generated', 'Generated']];
// In the order they're listed
export const filesListed = (d) => [...counted(d), ...FOLDS.filter(([k]) => stories.unfolded.has(k)).flatMap(([k]) => d.files.filter((f) => f.fold === k))];
export const fileOpen = () => stories.detail?.files.find((f) => f.path === stories.diff?.file) || null;
// The next one that isn't read, after the open one and then from the top
export function nextUnread(d, path) {
  const list = counted(d), at = list.findIndex((f) => f.path === path);
  return [...list.slice(at + 1), ...list.slice(0, at + 1)].find((f) => !f.read) || null;
}
