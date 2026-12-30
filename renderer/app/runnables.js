// What Claude can run by its name or tag: the tasks and pipelines of a project, and those of no project. No DOM.
// Both have tags: [string] (lower case, no '#', as notes have) and label: what it is for, in a few words. Running them is actions/runnables.js.
import { GENERAL, general } from './store.js';
import { taskInfo } from './tasks.js';
import { lastRun, stateWord, stepName, stepWhat, KINDS } from './pipelines.js';
import { allTags, parseTags } from '../shared/notesview.js';

// → [{ kind: 'task' | 'pipeline', p, item }]: the project's own first; tasks before pipelines, which may need them
export const runnablesOf = (p) => (p.id === GENERAL ? [p] : [p, general()]).flatMap((x) => [...x.tasks.map((item) => ({ kind: 'task', p: x, item })), ...x.pipelines.map((item) => ({ kind: 'pipeline', p: x, item }))]);
export const tagsIn = (p) => allTags([...p.tasks, ...p.pipelines]);

// What a call means: { name, kind? } or { tag } → { list, problem: why nothing can be run, or '' }. tell: may the problem name what there is
export function wantedOf(p, { name = '', kind = '', tag = '' } = {}, tell = true) {
  const all = runnablesOf(p), none = (why) => ({ list: [], problem: `${why}${tell ? ` ${listText(all) || 'There are no tasks or pipelines.'}` : ''}` });
  if (!name.trim() === !tag.trim()) return { list: [], problem: 'Give either a name or a tag' };
  if (tag.trim()) {
    const [t] = parseTags(tag), list = all.filter((x) => t && x.item.tags.includes(t));
    return list.length ? { list, problem: '' } : none(`Nothing has the tag "${tag.trim()}".`);
  }
  const of = all.filter((x) => !kind || x.kind === kind), want = name.trim(), exact = of.filter((x) => x.item.name.trim() === want), hits = exact.length ? exact : of.filter((x) => x.item.name.trim().toLowerCase() === want.toLowerCase());
  if (!hits.length) return none(`There is no ${kind || 'task or pipeline'} "${want}".`);
  const own = hits.filter((x) => x.p === hits[0].p); // the project's own goes before one of no project
  return own.length === 1 ? { list: own, problem: '' } : { list: [], problem: new Set(own.map((x) => x.kind)).size === own.length ? `A task and a pipeline are called "${want}": say which with kind` : `${own.length} are called "${want}", so the person has to rename one first` };
}

const about = (x) => `${x.item.name} (${x.kind}${x.item.tags.length ? `, tags: ${x.item.tags.join(', ')}` : ''})${x.item.label ? `: ${x.item.label}` : ''}`;
export const listText = (list) => (list.length ? `What there is:\n${list.map((x) => `- ${about(x)}`).join('\n')}` : '');

// What runs on this computer when it is started, for the person to look at → [text]
export function whatRuns({ kind, p, item }) {
  if (kind === 'task') return [`${item.command || '(it has no command yet)'}${item.cwd ? `   in ${item.cwd}` : ''}`];
  const steps = item.steps.filter((s) => !s.off);
  return steps.length ? steps.map((s, i) => `${i + 1}. ${KINDS[s.kind].label}: ${[stepName(p, s), stepWhat(p, s)].filter((t, k, l) => t && l.indexOf(t) === k).join(', ')}`) : ['(it has no steps yet)'];
}
// Two calls with the same text run the same
export const signature = (list) => JSON.stringify(list.map(({ kind, p, item }) => [kind, p.id, kind === 'task' ? { ...item, label: '', tags: [] } : item.steps, item.name, p.codeFolder]));

export const stateText = ({ kind, item }) => { if (kind === 'task') return taskInfo(item.id).state; const r = lastRun(item.id); return r ? stateWord(r) : 'not run since the app started'; };

// ---- the outcome, as Claude is told it
const ENDED = { ready: 'ready', running: 'still running', passed: 'passed', failed: 'failed', stopped: 'stopped by the person', skipped: 'not started' };
const MOST_LINES = { failed: 120, other: 40 }, MOST_CHARS = 15_000;
const tail = (lines, n) => { const t = lines.slice(-n).map((l) => l.text).join('\n'); return t.length > MOST_CHARS ? t.slice(-MOST_CHARS) : t; };
// results: [{ x: one of runnablesOf(), state, message, lines, run: a pipeline's }]
export function outcomeText(results) {
  return results.map(({ x, state, message, lines = [], run }) => {
    const most = MOST_LINES[state] || MOST_LINES.other, out = tail(lines, most);
    const steps = run ? run.steps.map((s, i) => `${i + 1}. ${s.name}: ${stateWord(s)}${s.message ? `. ${s.message}` : ''}`) : [];
    const bad = run ? run.steps.filter((s) => s.state === 'failed' && s.lines?.length).map((s) => `Last lines of "${s.name}":\n${tail(s.lines, most)}`) : [];
    return [`## ${x.item.name} (${x.kind}): ${ENDED[state]}${message ? `. ${message}` : ''}`, ...steps, ...bad, ...(out ? [`Its last lines:\n${out}`] : [])].join('\n');
  }).join('\n\n');
}
export const outcomeShort = (results) => results.map(({ x, state }) => `${results.length > 1 ? `${x.item.name} ` : ''}${ENDED[state]}`).join(', ');
