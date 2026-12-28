// Claude's review of a comparison of two branches: what it is given, and where its notes go. Asking is actions/review.js, drawing
// views/review.js, and Claude's instructions are main/aijobs.js.
//
// Review: { key: which comparison, id, from, to (the commits `files` is from), state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', view: 'notes' | 'sent',
//           files: [{ path, text, patch, lines }] | null (what Claude is given, without secrets; null = not read yet), skipped: [{ path, why }], off: Set of paths left out,
//           summary, notes: [Note], read: { files, lines, from, to } | null (what the notes are about), dismissed, at: id of the note last gone to, problem: { text, kind } | null }
// Note: { id, file, side: 'new' | 'old', line, level: 'high' | 'medium' | 'low', title, text, was: the line's own text | null, fix: { from, to, before: [text], code: [text] } | null, open: the fix is shown }
import { sideKey } from './branches.js';
import { parsePatch } from './gitpatch.js';

export const AROUND = 12, EACH = 100 * 1024, ALL = 400 * 1024, MOST = 20;
const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|go\.sum|gradle\.lockfile)$|\.(min\.(js|css)|map|snap)$/;

export const reviewKey = (st) => [sideKey(st.a), sideKey(st.b), st.since, st.spaces].join('\n\n');
export const newReview = (st) => ({ key: reviewKey(st), id: '', from: '', to: '', state: 'idle', view: 'notes', files: null, skipped: [], off: new Set(), summary: '', notes: [], read: null, at: null, problem: null });
// The review of what is compared now
export function reviewOf(st) {
  const all = st.reviews ||= new Map(), key = reviewKey(st);
  if (!all.has(key)) all.set(key, newReview(st));
  return all.get(key);
}
export const working = (rv) => rv.state === 'reading' || rv.state === 'asking';
export const outdated = (rv, result) => !!result && rv.state === 'done' && (rv.read.from !== result.from || rv.read.to !== result.to);

// ---- what Claude is given
export const worthReading = (files) => files.filter((f) => !GENERATED.test(f.path));
const signs = { add: '+', del: '-', same: ' ' };
const HIDDEN = '(These lines hold a private key, so they were left out.)';
// patches: main/gitcompare.js comparePatches(), in the files' order. clean(texts) → the same without secrets. Each hunk is cleaned as it is in
// the file, before its lines get numbers: a secret can span several. → { files, skipped }
export async function reviewFiles(files, patches, clean) {
  const read = worthReading(files), skipped = files.filter((f) => !read.includes(f)).map((f) => ({ path: f.path, why: 'generated' })), out = [];
  read.forEach((f, i) => {
    const p = patches[i], patch = p && !p.left ? parsePatch(p.text) : null;
    if (!patch) skipped.push({ path: f.path, why: 'too much' }); else if (patch.binary) skipped.push({ path: f.path, why: 'not text' });
    else out.push({ path: f.path, from: f.from || '', patch, cut: p.truncated });
  });
  const hunks = out.flatMap((f) => f.patch.hunks), cleaned = hunks.length ? await clean(hunks.map((h) => h.lines.map((l) => l.text).join('\n'))) : [];
  const said = new Map(hunks.map((h, i) => {
    const lines = cleaned[i].split('\n');
    return [h, lines.length === h.lines.length ? h.lines.map((l, k) => `${l.type === 'del' ? l.a : l.b}${signs[l.type]} ${lines[k]}`).join('\n') : HIDDEN];
  }));
  return { skipped, files: out.map(({ path, from, patch, cut }) => ({ path, patch, lines: patch.hunks.reduce((n, h) => n + h.lines.filter((l) => l.type !== 'same').length, 0),
    text: `${patch.kind === 'new' ? 'A new file.\n' : patch.kind === 'deleted' ? 'This file was deleted.\n' : from ? `Moved from ${from}.\n` : ''}${patch.hunks.map((h) => said.get(h)).join('\n⋯\n') || '(no text changes)'}${cut ? '\n(the rest of this file is left out)' : ''}` })) };
}
const inside = (s) => String(s).replace(/<(\/?)(changes|file)\b/gi, '‹$1$2');
export const reviewText = (rv, { a, b }) => {
  const left = [...rv.skipped.map((f) => f.path), ...rv.off];
  return `The changes on ${inside(b)}, compared with ${inside(a)}.\n<changes>\n${given(rv).map((f) => `<file path="${inside(f.path).replaceAll('"', '&quot;')}">\n${inside(f.text)}\n</file>`).join('\n')}\n</changes>${left.length ? `\nAlso changed, but not shown to you: ${left.slice(0, 50).map(inside).join(', ')}${left.length > 50 ? ', and more' : ''}.` : ''}`;
};
export const given = (rv) => (rv.files || []).filter((f) => !rv.off.has(f.path));

// ---- what Claude answers
export const lineIn = (patch, side, n) => { for (const h of patch.hunks) for (const l of h.lines) if ((side === 'old' ? l.type === 'del' && l.a : l.type !== 'del' && l.b) === n) return l; return null; };
// The answer's notes about files it was given, in the order of the files → [Note]
export function readNotes(answer, files) {
  const order = new Map(files.map((f, i) => [f.path, i])), list = Array.isArray(answer?.notes) ? answer.notes : [];
  return list.filter((n) => order.has(n?.file) && String(n.title || n.text || '').trim()).slice(0, MOST).map((n, i) => {
    const { patch } = files[order.get(n.file)], side = n.side === 'old' ? 'old' : 'new', line = Number.isInteger(n.line) && n.line > 0 ? n.line : null, at = line && lineIn(patch, side, line);
    return { id: `n${i + 1}`, file: n.file, side, line, level: ['high', 'medium', 'low'].includes(n.level) ? n.level : 'medium', title: String(n.title || '').trim(), text: String(n.text || '').trim(), was: at ? at.text : null, fix: readFix(n.fix, patch), open: false };
  }).sort((x, y) => order.get(x.file) - order.get(y.file) || (x.line || 0) - (y.line || 0));
}
// Only a fix whose every line was shown to Claude: it can't know what others say.
function readFix(fix, patch) {
  if (!fix || typeof fix.code !== 'string' || !Number.isInteger(fix.from) || !Number.isInteger(fix.to) || fix.from > fix.to || fix.to - fix.from > 200) return null;
  const before = []; for (let n = fix.from; n <= fix.to; n++) { const l = lineIn(patch, 'new', n); if (!l) return null; before.push(l.text); }
  const code = fix.code.replace(/\n$/, '').split('\n');
  return code.join('\n') === before.join('\n') ? null : { from: fix.from, to: fix.to, before, code: fix.code === '' ? [] : code };
}
// Where a note goes in the patch on screen, which can be a later one: beside the nearest line with the same text → { hunk, line } | null
export function placeOf(note, patch) {
  if (note.was == null) return null;
  let best = null;
  patch?.hunks.forEach((h, hunk) => h.lines.forEach((l, line) => {
    const n = note.side === 'old' ? l.type === 'del' && l.a : l.type !== 'del' && l.b; if (!n || l.text !== note.was) return;
    const off = Math.abs(n - note.line); if (!best || off < best.off) best = { hunk, line, off };
  }));
  return best && { hunk: best.hunk, line: best.line };
}
export const notesIn = (rv, file) => rv.notes.filter((n) => n.file === file);
export const nextNote = (rv) => rv.notes[(rv.notes.findIndex((n) => n.id === rv.at) + 1) % rv.notes.length] || null;
