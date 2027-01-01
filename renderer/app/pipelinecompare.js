// Two kept runs of a pipeline: which steps and checks newly fail or warn in the later one. No DOM: tests run it in plain Node.
//
// A check is a PASS, WARN or FAIL line of a script, a request of a Requests step, or a test that failed (tests that pass aren't known by name).
// Row: { step: its name, n: its number, kind, check: its text ('' = the step itself), was, is: 'passed' | 'warned' | 'failed', or '' when it wasn't there, in
//   the run or in its output, wasText, isText, group }
import { KINDS, checkOf, duration, stateWord } from './pipelines.js';
import { failedTests } from './storypath.js';

export const GROUPS = [['fails', 'Newly fails'], ['warns', 'Newly warns'], ['gone', 'Checks not reported this time'], ['notrun', 'Not run this time'], ['still', 'Still fails or warns'], ['better', 'Better than before']];
const LINES = 1000; // as many as a kept run has of a step (main/pipelines.js)

const stepState = (s) => (!s ? '' : s.state === 'failed' ? 'failed' : s.state === 'passed' ? (s.warn ? 'warned' : 'passed') : '');

// → { checks: [{ state, name, text }], known: checks that aren't in it weren't reported, cut: some are missing }
export function checksOf(s) {
  const lines = s?.lines || [], ended = !!stepState(s), full = lines.length >= LINES;
  if (s?.kind === 'script') return { checks: s.checks || lines.map((l) => checkOf(l.text)).filter((c) => c?.state), known: ended, cut: s.checks ? !!s.checksCut : full };
  if (s?.kind === 'requests') {
    const checks = lines.flatMap((l) => { const m = !l.cont && /^([✓✗]) (.+?)  (\S.*?)  \d+ ms$/.exec(l.text); return m ? [{ state: m[1] === '✓' ? 'passed' : 'failed', name: m[2], text: m[2], more: m[3] }] : []; });
    return { checks, known: ended, cut: full };
  }
  if (s?.kind === 'tests') {
    const checks = s.state === 'failed' ? failedTests(lines).map((t) => ({ state: 'failed', name: t.name, text: t.name, more: t.why })) : [];
    return { checks, known: s.state === 'passed' || checks.length > 0, cut: false, onlyFailed: true };
  }
  return { checks: [], known: ended, cut: false };
}

const masked = (t) => t.toLowerCase().replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g, '#').replace(/\d+(?:[.,:/T-]\d+)*/gi, '#').replace(/\s+/g, ' ').trim();
// What a check is about, without what it found: "orders: 3 missing" and "orders: all there" are the same one
const about = (c) => (c.name ? masked(c.name) : (/^(.+?)(?::\s|\s[-–—]\s|\s\(|\s?=)/.exec(masked(c.text))?.[1] || ''));

// Which check of one run is which of the other → [[was | null, is | null]]. The same text first, then the same text with other numbers and the same
// subject, those two only when no other check could be meant.
function pairUp(was, is) {
  const left = new Set(was), found = new Map();
  const by = (list, key) => { const m = new Map(); for (const c of list) { const k = key(c); if (k) m.set(k, [...(m.get(k) || []), c]); } return m; };
  const round = (key, alone) => {
    const a = by([...left], key), b = by(is.filter((c) => !found.has(c)), key);
    for (const [k, now] of b) {
      let then = a.get(k) || []; if (!then.length || (alone && (then.length > 1 || now.length > 1))) continue;
      const take = (x, y) => { found.set(y, x); left.delete(x); then = then.filter((c) => c !== x); };
      if (then.length !== now.length) for (const y of now) { const x = then.find((c) => c.state === y.state); if (x) take(x, y); }
      for (const y of now) if (!found.has(y) && then.length) take(then[0], y);
    }
  };
  round((c) => c.text.trim()); round((c) => masked(c.text), true); round(about, true);
  return [...is.map((c) => [found.get(c) || null, c]), ...[...left].map((c) => [c, null])];
}

const RANK = { passed: 0, warned: 1, failed: 2 };
function groupOf(was, is) {
  if (!is) return 'gone';
  if (is === 'passed') return was && was !== 'passed' ? 'better' : 'same';
  if (was === is) return 'still';
  if (was && RANK[was] > RANK[is]) return 'better';
  return is === 'failed' ? 'fails' : 'warns';
}

// before, now: runs as main/pipelines.js open() gives them, the earlier one first
// → { before, now, rows: [Row] without those that are the same and fine, steps: [Row & { wasMs, isMs }], notes: [text] }
export function compareRuns(before, now) {
  const rows = [], steps = [], notes = [], left = new Set(before.steps), old = new Map();
  for (const s of now.steps) { const x = before.steps.find((y) => y.id === s.id); if (x) { old.set(s, x); left.delete(x); } }
  // One that was deleted and made again has another id
  for (const s of now.steps) if (!old.has(s)) { const x = [...left].find((y) => y.kind === s.kind && y.name === s.name); if (x) { old.set(s, x); left.delete(x); } }
  now.steps.forEach((s, i) => {
    const o = old.get(s), was = stepState(o), is = stepState(s), base = { step: s.name, n: i + 1, kind: s.kind };
    const row = { ...base, check: '', was, is, wasWord: o ? stateWord(o) : 'not in it', isWord: stateWord(s), wasText: o?.message || '', isText: s.message || '', group: is ? groupOf(was, is) : was ? 'notrun' : 'same' };
    steps.push({ ...row, wasMs: was ? o.ms : null, isMs: is ? s.ms : null });
    if (row.group !== 'same') rows.push(row);
    const a = checksOf(o), b = checksOf(s);
    for (const [x, y] of pairUp(a.checks, b.checks)) {
      const onlyFailed = b.onlyFailed && a.known && b.known; // a test that isn't among the failed ones doesn't fail
      if (!y && !b.known) continue; // it was cut short, so nothing is known of the checks that would have followed
      const wasNow = x?.state || '', isNow = y?.state || '', group = !y && onlyFailed ? 'better' : groupOf(wasNow, isNow);
      if (group === 'same' || (group === 'gone' && b.cut)) continue;
      rows.push({ ...base, check: (y || x).text, was: wasNow, is: isNow, wasWord: x ? WORD[x.state] : onlyFailed ? 'didn\'t fail' : was ? 'not reported' : 'not run', isWord: y ? WORD[y.state] : onlyFailed ? 'doesn\'t fail' : 'not reported',
        wasText: x && x.text !== (y || x).text ? x.text : x?.more || '', isText: y?.more || '', group });
    }
    if ((a.cut || b.cut) && (a.checks.length || b.checks.length)) notes.push(`${s.name} wrote more than is kept, so some of its checks may be missing here.`);
  });
  for (const s of left) if (stepState(s)) steps.push({ step: s.name, n: 0, kind: s.kind, check: '', was: stepState(s), is: '', wasWord: stateWord(s), isWord: 'not in it', wasText: s.message || '', isText: '', group: 'removed', wasMs: s.ms, isMs: null });
  return { before, now, rows, steps, notes };
}
const WORD = { passed: 'passed', warned: 'warning', failed: 'failed' };

const some = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
// → { parts: [{ text, state: 'failed' | 'warned' for what is newly so, else '' }], text: all of them }
export function summaryOf(c) {
  const count = (group) => { const l = c.rows.filter((r) => r.group === group), k = l.filter((r) => r.check).length, s = l.length - k; return { n: l.length, text: [s && some(s, 'step'), k && some(k, 'check')].filter(Boolean).join(' and ') }; };
  const [fails, warns, gone, notrun, still, better] = GROUPS.map(([g]) => count(g)), s = (x) => (x.n === 1 ? 's' : '');
  const parts = [fails.n && { state: 'failed', text: `${fails.text} newly fail${s(fails)}` }, warns.n && { state: 'warned', text: `${warns.text} newly warn${s(warns)}` }, ...[!fails.n && !warns.n && 'nothing newly fails or warns', gone.n && `${gone.text} not reported`, notrun.n && `${notrun.text} not run`, still.n && `${still.text} still fail${s(still)} or warn${s(still)}`, better.n && `${better.text} better`].map((x) => x && { state: '', text: x })].filter(Boolean);
  return { parts, text: parts.map((x) => x.text).join(', ') };
}

// The comparison as Markdown, to go after the run's own report
export function compareReport(c) {
  const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' '), at = (r) => new Date(r.startedAt).toLocaleString(), side = (word, text) => cell([word, text].filter(Boolean).join(': '));
  return `\n## Compared with the run of ${at(c.before)}\n\n${summaryOf(c).text}\n`
    + GROUPS.map(([g, title]) => { const l = c.rows.filter((r) => r.group === g); return l.length ? `\n### ${title} (${l.length})\n\n| Step | Check | Before | Now |\n|---|---|---|---|\n${l.map((r) => `| ${r.n}. ${cell(r.step)} | ${cell(r.check)} | ${side(r.wasWord, r.wasText)} | ${side(r.isWord, r.isText)} |`).join('\n')}\n` : ''; }).join('')
    + `\n### All steps\n\n| Step | Kind | Before | Now | Took before | Took now |\n|---|---|---|---|---|---|\n${c.steps.map((r) => `| ${r.n ? `${r.n}. ` : ''}${cell(r.step)} | ${KINDS[r.kind].label} | ${r.wasWord} | ${r.isWord} | ${duration(r.wasMs)} | ${duration(r.isMs)} |`).join('\n')}\n`
    + c.notes.map((n) => `\n${n}\n`).join('');
}
