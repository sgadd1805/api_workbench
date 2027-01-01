// "Why does it hang?": which program is looked at, what was seen, and what Claude is given of it. No DOM. threads.js reads the dumps,
// actions/hang.js does the work, views/hang.js draws it.
//
// Hang: { place: project id, list: { state: '' | 'reading' | 'done', error, kind, programs: [{ pid, main, name, tool, task }] }, tools: show Maven, Gradle and editors too, note: shown above the list,
//   target: { kind: 'pid' | 'actuator' | 'file' | 'paste', name, pid, base, task: id | '' } | null, run: {} of the looking under way | null, step: which dump is being taken, error,
//   raw: [text of each dump], hidden: why the virtual threads couldn't be listed, at: ms, look: threads.js Look | null, filter, idle: show the idle threads, ai: Ai }
// Ai: { id, state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', view: 'answer' | 'sent', problem, parts: [{ key, title, sub, text }] | null, files: [File of buildfix.js], off: Set, answer }
import { findingsText, frameText, shownStack } from './threads.js';

export const TIMES = 3, APART = 3000;
const hangs = new Map(); // place id → Hang, for this session
export const newAi = () => ({ id: '', state: 'idle', view: 'answer', problem: null, parts: null, files: [], off: new Set(), answer: null });
export const newTarget = (h, target) => Object.assign(h, { target, run: null, step: 0, error: '', raw: [], hidden: '', at: 0, look: null, filter: '', idle: false, ai: newAi() });
export function hangOf(place) {
  if (!hangs.has(place)) hangs.set(place, newTarget({ place, list: { state: '', error: '', kind: '', programs: [] }, tools: false, note: '', base: '' }, null));
  return hangs.get(place);
}
export const hangTitle = (place) => { const t = hangs.get(place)?.target; return t && t.kind !== 'paste' ? `Why ${t.name} hangs` : 'Why a service hangs'; };
export const working = (ai) => ai.state === 'reading' || ai.state === 'asking';

// A command that can start Java, so its task gets the button
export const isJava = (command) => /(^|[\s/\\"'])(java|mvnw?|mvnd|gradlew?|sbt|quarkus|spring)(\.exe|\.cmd|\.bat)?(?=["'\s]|$)|\.[jw]ar\b/i.test(command || '');
// The program a task's button means: the only one it started that isn't a build tool. Gradle starts it from a helper of its own that isn't below the task.
export function programOf(programs, taskId) { const own = programs.filter((p) => p.task === taskId && !p.tool); return own.length === 1 ? own[0] : null; }

// The groups that fit what was typed: in a thread's name, or anywhere in its stack
export function fitting(look, filter) {
  const q = filter.trim().toLowerCase(), fits = (t) => !q || t.name.toLowerCase().includes(q) || t.frames.some((f) => f.text.toLowerCase().includes(q));
  return { groups: look.groups.map((g) => ({ ...g, threads: g.threads.filter(fits) })).filter((g) => g.threads.length), idle: look.idle.filter(fits) };
}

// ---- what Claude is given
const MOST_STACKS = 14, MOST_FRAMES = 70, MOST_TEXT = 60_000;
// The threads that tell most: one of each group that the findings name, then one of each other group
export function telling(look) {
  const named = new Set(look.findings.flatMap((f) => f.names)), about = (g) => g.threads.some((t) => named.has(t.name));
  const circle = new Set(look.findings.filter((f) => f.kind === 'deadlock').flatMap((f) => f.names));
  const first = look.threads.filter((t) => circle.has(t.name)).map((t) => ({ threads: [t] }));
  return [...first, ...look.groups.filter((g) => about(g) && !g.threads.every((t) => circle.has(t.name))), ...look.groups.filter((g) => !about(g))].slice(0, MOST_STACKS);
}
export function partsOf(h, files) {
  const { look } = h, out = [], groups = telling(look); let left = MOST_TEXT;
  const more = [look.dumps > 1 ? `The app looked ${look.dumps} times within ${look.seconds} seconds.` : 'There is one thread dump, so it can\'t be seen whether anything moves.', `${look.total} threads${look.virtual ? `, ${look.virtual} of them virtual` : ''}, ${look.stuck} of them stuck, ${look.idle.length} waiting for work.`, look.unlisted ? 'The program also runs virtual threads, which the dump does not list.' : ''].filter(Boolean).join(' ');
  out.push({ key: 'found', title: 'What the app found', sub: `${look.findings.length} findings`, text: `${more}\n\n${findingsText(look)}` });
  const stacks = groups.flatMap(({ threads }) => { const t = shownStack(threads[0], MOST_FRAMES), s = threads.length > 1 ? `${t}\n  (${threads.length - 1} more threads are at the same place)` : t; left -= s.length; return left > 0 ? [s] : []; });
  if (stacks.length) out.push({ key: 'stacks', title: 'What these threads are doing', sub: `${stacks.length} stacks`, text: stacks.join('\n\n') });
  for (const f of files) out.push({ key: `file:${f.path}`, title: f.path, sub: 'the code around the lines the threads are in', text: f.text });
  return out;
}
export const stackLines = (look) => telling(look).flatMap(({ threads: [t] }) => (t.app ? [t.app, ...t.frames.filter((f) => f !== t.app && f.cls.split('.').slice(0, 2).join('.') === t.app.cls.split('.').slice(0, 2).join('.'))].slice(0, 4) : [])).map((f) => `at ${f.text}`);
export const given = (ai) => (ai.parts || []).filter((x) => !ai.off.has(x.key));
const inside = (s) => String(s ?? '').replace(/<(\/?)(found|stacks|file)\b/gi, '‹$1$2');
export const questionText = (ai) => `Why does this Java program hang?\n${given(ai).map((x) => (x.key.startsWith('file:') ? `<file path="${inside(x.title).replaceAll('"', '&quot;')}">\n${inside(x.text)}\n</file>` : `<${x.key}>\n${inside(x.text)}\n</${x.key}>`)).join('\n')}`;
export const RATES = { likely: 'Likely', possible: 'Possible', unclear: 'Not clear' };
// Only a place in a file that was shown to Claude is taken.
export function readAnswer(a, files) {
  const t = (k) => String(a?.[k] ?? '').trim(), f = files.find((x) => x.path === a?.place?.file), line = Number(a?.place?.line);
  return { title: t('title'), text: t('text'), sure: Object.hasOwn(RATES, a?.sure) ? a.sure : 'unclear', fix: t('fix'), other: t('other'), check: t('check'), place: f && Number.isInteger(line) && f.shown.some(([from, to]) => line >= from && line <= to) ? { path: f.path, full: f.full, line } : null };
}
export const answerText = (h, a) => [`${hangTitle(h.place)}: ${a.title}`, `${RATES[a.sure]}. ${a.text}`, a.fix && `To repair it: ${a.fix}`, a.other && `Separate from it: ${a.other}`, a.check && `To be sure: ${a.check}`, a.place && `Code: ${a.place.path}, line ${a.place.line}`].filter(Boolean).join('\n');
export const whereText = (f) => (f ? frameText(f) : '');
