// A Rally ticket's acceptance criteria against a branch: what Claude is given, and what it found. Asking is actions/storycheck.js,
// drawing views/storycheck.js, Claude's instructions are JOBS.story and JOBS.merge in main/aijobs.js.
//
// Check: { id, state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', view: 'points' | 'sent', branch: "kind\nname" chosen, '' = the likely one,
//          key: what `files` and `story` were read from, files, skipped, off: as in review.js, story: the ticket's text; both without secrets,
//          points: [{ title, state: one of STATES, text, todo, places: [{ file, line | null }] }], read: { branch, main, from, to, files, ticket, asked: the question's text } | null,
//          added: how many went to the to-do list (null = not yet), merge: { state: 'asking' | 'done', title, text } | null, problem: { text, kind, unsent } | null }
import { lineIn, reviewText } from './review.js';
import { firstSides } from './branches.js';
import { plainText } from './richtext.js';
import { names } from './rally.js';

export const STATES = ['done', 'risk', 'missing', 'unclear'];
const LONGEST = 30_000;

const all = new Map(); // one for each ticket and folder, for the session
export function checkOf(folder, id) {
  const key = `${folder}\n${id}`;
  if (!all.has(key)) all.set(key, { id: '', state: 'idle', view: 'points', branch: '', key: '', files: null, skipped: [], off: new Set(), story: '', points: [], read: null, added: null, merge: null, problem: null });
  return all.get(key);
}
export const working = (ch) => ch.state === 'reading' || ch.state === 'asking' || ch.merge?.state === 'asking';

// ---- the branch
export const branchKey = (s) => `${s.kind}\n${s.name}`;
// refs: { local, remote } of the repository → { main, branches: [side], likely: side | null }. A side is { kind, name, hash, current }.
export function sidesFor(refs, id) {
  const side = (kind) => (b) => ({ kind, name: b.name, hash: b.hash, current: !!b.current }), local = refs.local.map(side('local'));
  const { a } = firstSides([{ folder: '', local: refs.local, remote: refs.remote }]), away = refs.remote.filter((b) => names(b.name, id) && !refs.local.some((l) => l.upstream === b.name)).map(side('remote'));
  const main = a && [...local, ...refs.remote.map(side('remote'))].find((s) => branchKey(s) === branchKey(a)), branches = [...local, ...away].filter((s) => !main || branchKey(s) !== branchKey(main));
  const here = branches.find((b) => b.current), named = branches.filter((b) => names(b.name, id));
  return { main: main || null, branches, likely: (here && names(here.name, id) ? here : named[0]) || here || null };
}
export const chosen = (ch, sides) => sides.branches.find((b) => branchKey(b) === ch.branch) || sides.likely;

// ---- what Claude is given
export function ticketText(x) {
  const part = (title, html) => { const t = plainText(html); return t ? `\n\n${title}:\n${t}` : ''; };
  const text = `${x.id} ${x.name}${part('Description', x.text)}${part('Acceptance criteria', x.criteria)}${part('Notes', x.notes)}`;
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}\n(the rest is left out)` : text;
}
export const hasWords = (x) => !!(plainText(x.criteria) || plainText(x.text));
const inside = (s) => String(s).replace(/<(\/?)(ticket|changes|file|found|tests)\b/gi, '‹$1$2');
export const questionFor = (ch, { branch, main }) => `<ticket>\n${inside(ch.story)}\n</ticket>\n\n${reviewText(ch, { a: main, b: branch })}`;
const WORDS = { done: 'done', risk: 'done, but', missing: 'not found', unclear: 'unclear' };
export const mergeQuestion = (ch, tests = '') => `${ch.read.asked}\n\n<found>\n${ch.points.map((p) => inside(`- ${p.title} (${WORDS[p.state]}) ${p.text}`)).join('\n')}\n</found>${tests ? `\n\n<tests>\n${inside(tests)}\n</tests>` : ''}`;

// ---- what Claude answers
export function readPoints(answer, files) {
  const known = new Map(files.map((f) => [f.path, f]));
  return (Array.isArray(answer?.points) ? answer.points : []).filter((p) => String(p?.title || '').trim()).slice(0, 30).map((p) => {
    const state = STATES.includes(p.state) ? p.state : 'unclear', seen = new Set();
    const places = (Array.isArray(p.places) ? p.places : []).filter((x) => known.has(x?.file)).map((x) => ({ file: x.file, line: Number.isInteger(x.line) && lineIn(known.get(x.file).patch, 'new', x.line) ? x.line : null }))
      .filter((x) => { const k = `${x.file}:${x.line}`; return !seen.has(k) && seen.add(k); }).slice(0, 4);
    return { title: p.title.trim(), state, text: String(p.text || '').trim(), todo: String(p.todo || '').trim(), places };
  });
}
export const isDone = (p) => p.state === 'done' || p.state === 'risk';
export const openPoints = (ch) => ch.points.filter((p) => !isDone(p));
// Why what it says may no longer hold: 'branch' | 'ticket' | ''
export function staleBy(ch, sides, x) {
  if (!ch.read) return '';
  const b = sides?.branches.find((s) => branchKey(s) === branchKey(ch.read.branch));
  return !b || b.hash !== ch.read.to ? 'branch' : ticketText(x) !== ch.read.ticket ? 'ticket' : '';
}
