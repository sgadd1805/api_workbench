// Why a task failed, and a change that repairs it: what Claude is given and what may be done with its answer. Doing is actions/buildfix.js,
// drawing views/buildfix.js; main/buildfix.js finds the files, and Claude's instructions are in main/aijobs.js.
//
// Fix: { taskId, run: startedAt of the run it is about, id, state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', view: 'fix' | 'sent', problem: { text, kind, unsent } | null,
//        command, output: text | null (without secrets; null = not read yet), files: [File], off: Set of paths left out,
//        title, text, edits: [{ file, from, to, before: [text], code: [text] }], unusable: Claude's change can't be applied, test: { command, type, method, file } | null,
//        applied: [{ full, bom, was, text, seen }] | null (what Apply wrote, for Undo), after: startedAt of the run that tries it | NEXT: it hasn't started | 0, tries: 'test' | 'all' }
// File: { path, full, raw (its text on disk), bom, seen, text (what Claude is shown), shown: [[from, to]], hidden: Set of line numbers that hold a secret }
export const AROUND = 60, WHOLE = 400, MOST_OUTPUT = 60 * 1024, MOST_FILE = 60 * 1024, MOST_EDITS = 12;
export const HIDDEN = '[REDACTED]';

export const NEXT = -1;
const fixes = new Map(); // task id → Fix, for this session
const newFix = (taskId, run) => ({ taskId, run, id: '', state: 'idle', view: 'fix', problem: null, command: '', output: null, files: [], off: new Set(), title: '', text: '', edits: [], unusable: false, test: null, applied: null, after: 0, tries: '' });
export function startOver(taskId, info) { const fx = newFix(taskId, info.startedAt || 0); fixes.set(taskId, fx); return fx; }
// What there is for the task's latest run. The run after a change was applied belongs to the same Fix: it shows whether that helped.
export function fixOf(taskId, info) {
  const fx = fixes.get(taskId), run = info.startedAt || fx?.run || 0;
  if (fx && fx.after === NEXT && run !== fx.run) fx.after = run;
  return fx && (fx.run === run || fx.after === run) ? fx : startOver(taskId, info);
}
export const working = (fx) => fx.state === 'reading' || fx.state === 'asking';

// ---- the output
// The last run's lines, from the one that says what was started
export function lastRun(lines) { const i = lines.findLastIndex((l) => l.text.startsWith('▶ ')); return i < 0 ? lines : lines.slice(i); }
const TELLS = /\b(ERROR|FATAL|SEVERE|FAILED|FAILURE|FAIL)\b|Exception|\berror(\[\w+\])?:|Error:|Caused by:|expected|✖|✗/;
// Short output goes whole. Of a long one: what tells about errors with a few lines around it, the start and the end.
export function excerpt(lines, most = MOST_OUTPUT) {
  const texts = lines.map((l) => (l.text.length > 2000 ? `${l.text.slice(0, 2000)}…` : l.text)), size = (list) => list.reduce((n, t) => n + t.length + 1, 0);
  if (size(texts) <= most) return texts.join('\n');
  const keep = new Set(); let left = most;
  const take = (from, to) => { for (let i = Math.max(0, from); i < Math.min(texts.length, to); i++) if (!keep.has(i) && left > texts[i].length) { keep.add(i); left -= texts[i].length + 1; } };
  take(0, 5); take(texts.length - 80, texts.length);
  for (let i = 0; i < texts.length && left > 200; i++) if (TELLS.test(texts[i])) take(i - 3, i + 12);
  const out = []; let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) { if (i > last + 1) out.push('⋯'); out.push(texts[i]); last = i; }
  return out.join('\n');
}

// ---- the files
export const linesOf = (raw) => raw.match(/[^\n]*\n|[^\n]+$/g) || []; // each with its own line end
const bare = (l) => l.replace(/\r?\n$/, '');
// The parts of a file Claude is shown: all of a short one, or what is around the lines the output names → [[from, to]]
export function partsOf(count, named) {
  if (count <= WHOLE) return count ? [[1, count]] : [];
  const out = [];
  for (const n of (named.length ? named : [1]).filter((x) => x <= count)) {
    const from = Math.max(1, n - AROUND), to = Math.min(count, n + AROUND), last = out.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to); else out.push([from, to]);
  }
  return out;
}
// raw: the file on disk; clean: the same text without its secrets. When a secret took lines with it, what is left can't be numbered.
export function showFile({ path, full, lines }, { text: raw, bom, mtimeMs, size }, clean) {
  const a = linesOf(raw).map(bare), b = clean.split('\n').map((l) => l.replace(/\r$/, '')); if (b.at(-1) === '' && /\n$/.test(raw)) b.pop();
  if (a.length !== b.length) return null;
  const shown = [], rows = []; let left = MOST_FILE;
  for (const [from, to] of partsOf(a.length, lines)) {
    let n = from; for (; n <= to && left > b[n - 1].length + 8; n++) { rows.push(`${n}| ${b[n - 1]}`); left -= b[n - 1].length + 8; }
    if (n > from) shown.push([from, n - 1]); if (n <= to) break;
    rows.push('⋯');
  }
  if (rows.at(-1) === '⋯') rows.pop();
  return { path, full, raw, bom, seen: { mtimeMs, size }, shown, hidden: new Set(a.flatMap((l, i) => (l === b[i] ? [] : [i + 1]))), text: rows.join('\n') };
}
export const given = (fx) => fx.files.filter((f) => !fx.off.has(f.path));
const inside = (s) => String(s).replace(/<(\/?)(output|file)\b/gi, '‹$1$2');
export const questionText = (fx) => `This failed: ${inside(fx.command)}\n<output>\n${inside(fx.output)}\n</output>\n${given(fx).map((f) => `<file path="${inside(f.path).replaceAll('"', '&quot;')}">\n${inside(f.text)}\n</file>`).join('\n') || 'No source files of the project were found in the output.'}`;

// ---- what Claude answers
// Only a change that fits what it was shown can be applied, and only as a whole.
export function readEdits(list, files) {
  const edits = [];
  for (const e of Array.isArray(list) ? list : []) {
    const f = files.find((x) => x.path === e?.file); if (!f || typeof e.code !== 'string' || !Number.isInteger(e.from) || !Number.isInteger(e.to) || e.from > e.to) return null;
    if (!f.shown.some(([a, b]) => e.from >= a && e.to <= b) || e.code.includes(HIDDEN)) return null;
    const all = linesOf(f.raw), before = all.slice(e.from - 1, e.to).map(bare), code = e.code === '' ? [] : e.code.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    for (let n = e.from; n <= e.to; n++) if (f.hidden.has(n)) return null;
    if (edits.some((x) => x.file === e.file && e.from <= x.to && x.from <= e.to)) return null;
    if (code.join('\n') !== before.join('\n')) edits.push({ file: e.file, from: e.from, to: e.to, before, code });
  }
  return edits.length > MOST_EDITS ? null : edits.sort((x, y) => files.findIndex((f) => f.path === x.file) - files.findIndex((f) => f.path === y.file) || x.from - y.from);
}
// The file's text with its edits in, and its own line ends
export function applyEdits(raw, edits) {
  const all = linesOf(raw), eol = /\r\n/.test(raw) ? '\r\n' : '\n';
  for (const e of [...edits].sort((a, b) => b.from - a.from)) {
    const end = /\r?\n$/.exec(all[e.to - 1])?.[0] ?? '', put = e.code.map((l, i) => l + (i < e.code.length - 1 ? end || eol : end));
    all.splice(e.from - 1, e.to - e.from + 1, ...put);
  }
  return all.join('');
}
export const changedFiles = (fx) => [...new Set(fx.edits.map((e) => e.file))].map((p) => fx.files.find((f) => f.path === p));
