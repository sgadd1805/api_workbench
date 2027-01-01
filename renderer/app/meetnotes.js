// Meeting notes: a transcript → a summary, decisions and to-dos that Claude writes when asked, to check and save to the Obsidian vault.
// Doing is actions/meetnotes.js, drawing views/meetnotes.js, Claude's instructions are JOBS.meeting in main/aijobs.js. No DOM.
//
// Doc: { key, kind: 'recording' | 'file' | 'paste', id (of a recording), title, started: ms | 0, seconds, lines: [{ at, seconds, who, text }], raw: the text they were read from,
//        off: Set of line numbers (from 1) left out, sent: { for: which lines, text } | null (as Claude is given it, without secrets),
//        view: 'notes' | 'sent', state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', job, problem: { text, kind, unsent } | null, at: line number shown | 0,
//        notes: { title, summary, decisions: [{ text, lines, on }], todos: [{ text, who, due, lines, on }] } | null,
//        vault, folder, name: where it is saved, whole: the transcript goes into the note too, saved: { path, name, text } | null, added: how many went to the to-do list | null }
import { clock } from '../shared/time.js';

export const N = { list: null, without: 0, error: '', paste: '', pasting: false, key: '' };
const docs = new Map(); // for the session
export const docNow = () => docs.get(N.key) || null;
export const docFor = (key) => docs.get(key) || null;
export const working = (d) => d.state === 'reading' || d.state === 'asking';
const LONGEST = 600_000; // characters: about ten hours of talk

// The same text again goes on where it was; another one starts over.
export function openDoc({ key, raw, ...of }) {
  const was = docs.get(key);
  if (was?.raw === raw) { Object.assign(was, { title: of.title ?? was.title }); N.key = key; return was; }
  const lines = readTranscript(raw), said = lines.reduce((n, l) => n + l.text.length, 0);
  if (!lines.length) throw new Error('There is no text in it');
  if (said > LONGEST) throw new Error('This is too long for one meeting. Split it and take a part at a time.');
  const d = { id: '', title: '', started: 0, seconds: lines.at(-1).seconds, ...of, key, raw, lines, off: new Set(), sent: null, view: 'notes', state: 'idle', job: '', problem: null, at: 0, notes: null, vault: '', folder: '', name: '', whole: false, saved: null, added: null };
  docs.set(key, d); N.key = key; return d;
}

// ---- reading a transcript
const toSeconds = (at) => at.split(':').reduce((n, x) => n * 60 + parseFloat(x), 0);
const unescape = (t) => t.replace(/\\([\\`*_[\]<>|~$])/g, '$1');
const ENTITY = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"' };
const line = (seconds, who, text) => ({ at: seconds === null ? '' : clock(seconds), seconds: seconds || 0, who, text });
const CUE = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s+-->\s+/;
// Subtitles as Teams, Zoom and Whisper write them: WebVTT, SRT
function cues(rows) {
  const out = []; let at = null;
  for (const [i, row] of rows.entries()) {
    const m = CUE.exec(row); if (m) { at = toSeconds(m[1].replace(',', '.')); continue; }
    if (!row) { at = null; continue; }
    if (at === null || (/^\d+$/.test(row) && CUE.test(rows[i + 1] || ''))) continue;
    const voice = /<v(?:\.[^\s<>]*)?\s([^<>]+)>/.exec(row), text = row.replace(/<[^<>]*>/g, '').replace(/&(\w+);/g, (x, k) => ENTITY[k] ?? x).trim(); if (!text) continue;
    const named = !voice && /^([^\s:][^:]{0,40}):\s+(\S.*)$/.exec(text), who = (voice?.[1] || named?.[1] || '').trim(), last = out.at(-1);
    // One person's subtitles together, up to half a minute, so that a line holds a sentence
    if (last && last.who === who && at - last.seconds < 30) last.text += ` ${named ? named[2] : text}`; else out.push(line(at, who, named ? named[2] : text));
  }
  return out;
}
// This app's own transcript.md ("**Me** (0:05) What was said"), subtitles, or any text a line at a time → [{ at, seconds, who, text }]
export function readTranscript(raw) {
  const rows = raw.replace(/^\uFEFF/, '').split(/\r\n?|\n/).map((x) => x.trim());
  if (rows.some((x) => CUE.test(x))) return cues(rows);
  const own = rows.map((x) => /^(?:\*\*(.+?)\*\* )?\((\d+(?::\d\d){1,2})\) (.*)$/.exec(x)).filter(Boolean);
  if (own.length) return own.map((m) => line(toSeconds(m[2]), m[1] || '', unescape(m[3])));
  return rows.filter(Boolean).map((x) => line(null, '', x));
}
export const speakers = (d) => [...new Set(d.lines.map((l) => l.who).filter(Boolean))];
export const wordCount = (d) => d.lines.reduce((n, l, i) => (d.off.has(i + 1) ? n : n + (l.text.match(/\S+/g)?.length || 0)), 0);

// ---- what Claude is given
export const givenText = (d) => d.lines.flatMap((l, i) => (d.off.has(i + 1) ? [] : [`${i + 1}| ${l.at ? `(${l.at}) ` : ''}${l.who ? `${l.who}: ` : ''}${l.text}`])).join('\n');
const inside = (s) => String(s).replace(/<(\/?)(meeting|transcript)\b/gi, '‹$1$2');
const DAY = new Intl.DateTimeFormat('en', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
export const isoDay = (ms) => { const d = new Date(ms), two = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const headText = (d) => [d.title && `Name: ${d.title}`, d.started ? `Date: ${DAY.format(d.started)} (${isoDay(d.started)})` : 'Date: not known'].filter(Boolean).join('\n');
export const questionText = (sent) => `<meeting>\n${inside(sent.head)}\n</meeting>\n<transcript>\n${inside(sent.text)}\n</transcript>`;

// ---- what Claude answers
const str = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
export function readNotes(answer, d) {
  const lines = (list) => [...new Set((Array.isArray(list) ? list : []).filter((n) => Number.isInteger(n) && n > 0 && n <= d.lines.length && !d.off.has(n)))].slice(0, 3);
  const all = (list, more = () => ({})) => (Array.isArray(list) ? list : []).filter((x) => str(x?.text)).slice(0, 60).map((x) => ({ text: str(x.text), ...more(x), lines: lines(x.lines), on: true }));
  return { title: str(answer?.title) || d.title || 'Meeting', summary: String(answer?.summary || '').trim(), decisions: all(answer?.decisions), todos: all(answer?.todos, (x) => ({ who: str(x.who), due: str(x.due) })) };
}
export const kept = (list) => list.filter((x) => x.on && str(x.text));
export const isMine = (t) => /^(me|i|myself)$/i.test(t.who.trim());

// ---- the note
const plain = (t) => t.replace(/[\\`*_[\]<>|~$]/g, '\\$&');
const from = (d, x) => { const at = x.lines.map((n) => d.lines[n - 1].at).filter(Boolean); return at.length ? ` (${at.join(', ')})` : ''; };
export const noteTitle = (d) => `${d.started ? `${isoDay(d.started)} ` : ''}${d.notes.title}`;
export function noteText(d) {
  const n = d.notes, decisions = kept(n.decisions), todos = kept(n.todos);
  const when = d.started ? new Date(d.started).toLocaleString([], { dateStyle: 'long', timeStyle: 'short' }) : '';
  const todo = (t) => `- [ ] ${t.who.trim() ? `**${str(t.who)}:** ` : ''}${str(t.text)}${t.due.trim() ? `, by ${str(t.due)}` : ''}${from(d, t)}`;
  return `${[`---\n${d.started ? `date: ${isoDay(d.started)}\n` : ''}tags:\n  - meeting\n---`, `# ${str(n.title)}`,
    [when, d.seconds ? `${clock(d.seconds)} long` : ''].filter(Boolean).join(', ').concat(when || d.seconds ? '. ' : '', 'Written by Claude from the transcript.'),
    ...(n.summary.trim() ? ['## Summary', n.summary.trim()] : []),
    ...(decisions.length ? ['## Decisions', decisions.map((x) => `- ${str(x.text)}${from(d, x)}`).join('\n')] : []),
    ...(todos.length ? ['## To-dos', todos.map(todo).join('\n')] : []),
    ...(d.whole ? ['## Transcript', d.lines.filter((l, i) => !d.off.has(i + 1)).map((l) => `${l.who ? `**${plain(l.who)}** ` : ''}${l.at ? `(${l.at}) ` : ''}${plain(l.text)}`).join('\n\n')] : [])].join('\n\n')}\n`;
}
