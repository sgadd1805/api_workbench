// "Why <job> failed": what is brought together about a failed AWS Batch job, and what Claude is given of it. No DOM. Reading is
// actions/jobcause.js, drawing views/jobcause.js; main/joblog.js groups the errors, main/suspects.js finds the commits.
//
// Project.jobCauses: [{ job: the name it is kept for (jobKey), idPattern, queryId, changed: the column that says when a row changed, folder, findBy: 'tag' | 'id' | 'build' | 'time',
//   buildKind: which of GitLab's numbers the image's tag holds, buildPattern: where it is in the tag }]
//   What is left empty comes from the project where it has the same thing: its log scan's id pattern and query, its code folder.
//
// Cause: { key, place: project id, job: main/aws.js detailOf, back, run: {} of the reading under way, last: { state, item, error }: the last run that passed,
//   log: { state, error, logs: [{ stream, group, region, lines, older, newer }], ...main/joblog.js }, rows: { state, error, skipped, source, columns, records, ... },
//   commits: { state, error, skipped, folder, builds: { now, was }, ...main/suspects.js }, all: show every row, draft: the settings being edited | null, ai: Ai,
//   only: opened from the AWS Batch page just for its settings, instead: the cause that was here before }
// Ai: { id, state: 'idle' | 'reading' | 'asking' | 'done' | 'failed', view: 'answer' | 'sent', problem, parts: [{ key, title, sub, text }] | null, off: Set of keys left out, answer, sent: the keys that were sent }
import { usesRecordId, scanOptions } from './logscan.js';
import { parseTime } from './timeline.js';
import { isCredentialName } from '../shared/redact.js';

export const FIND_BY = [['tag', 'The image\'s tag is a git tag'], ['id', 'The image\'s tag holds a commit id'], ['build', 'The image\'s tag holds a GitLab build number'], ['time', 'By time']];
export const BUILD_KINDS = [['iid', 'Pipeline number in the project (CI_PIPELINE_IID)'], ['id', 'The pipeline\'s ID (CI_PIPELINE_ID)'], ['job', 'ID of the job that built it (CI_JOB_ID)']];
export const JOB_FIELDS = { idPattern: '', queryId: '', changed: '', folder: '', findBy: 'tag', buildKind: 'iid', buildPattern: '' };
export const ROWS_SHOWN = 5, MOST_FAILING = 50, MOST_OTHERS = 120;

// Runs of the same job often differ in a date or an id at the end of their name.
const ENDS = [/[-_.]\d{4}-\d\d(-\d\d)?([T_-]?\d\d[:-]?\d\d([:-]?\d\d)?Z?)?$/, /[-_.][0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, /[-_.]\d{4,}(T\d+)?Z?$/, /[-_.](?=[a-f]*\d)[0-9a-f]{8,}$/i];
export function jobKey(name) {
  let left = String(name || '');
  for (let was = ''; was !== left;) { was = left; for (const end of ENDS) left = left.replace(end, '') || left; }
  return left;
}
// 'host/team/orders:2.15.0@sha256:…' → { name: 'orders', tag: '2.15.0', digest: 'sha256:…' }
export function imageOf(image) {
  const [rest, digest = ''] = String(image || '').split('@'), last = rest.slice(rest.lastIndexOf('/') + 1), i = last.indexOf(':');
  return { name: i < 0 ? last : last.slice(0, i), tag: i < 0 ? '' : last.slice(i + 1), digest };
}
export const imageName = (image) => { const { name, tag, digest } = imageOf(image); return tag ? `${name}:${tag}` : digest ? `${name}@${digest.slice(0, 19)}…` : name; };
// A tag that is moved from build to build says nothing about which build ran.
export const moves = (image) => { const { tag, digest } = imageOf(image); return !digest && (!tag || /^(latest|main|master|develop|dev|staging|stage|prod|production|release|stable|current|test|qa)$/i.test(tag)); };
// The build number in an image's tag → 0: there is none. pattern: a regular expression whose first group is the number. Without one it is the
// last number that stands by itself or after a word, so 'main-4821' and 'b4821' have one and the commit id 'a1b2c3d' has none.
export function numberIn(tag, pattern = '') {
  let found = ''; const own = pattern.trim();
  if (own) { let re; try { re = new RegExp(own); } catch { throw new Error(`"${own}" isn't a valid regular expression`); } const m = re.exec(tag); found = m ? m[1] ?? m[0] : ''; } else found = [...String(tag).matchAll(/(?<![a-z0-9])[a-z]*(\d+)(?![a-z0-9])/gi)].at(-1)?.[1] || '';
  const n = /^\d+$/.test(found) ? Number(found) : 0; return Number.isSafeInteger(n) ? n : 0;
}
// Whether a tag looks as if it held a build number, and not only a version or a date
export const mayHoldBuild = (image) => { const { tag } = imageOf(image); return !!tag && !/^v?\d+(\.\d+)+$|^\d{4}-?\d\d-?\d\d/.test(tag) && numberIn(tag) > 0; };

const same = (a, b) => (typeof a === 'string' ? a.trim() : a) || b || '';
export const savedFor = (p, key) => p.jobCauses.find((x) => x.job === key) || null;
export function settingsFor(p, key) {
  const s = { ...JOB_FIELDS, ...savedFor(p, key) };
  return { idPattern: same(s.idPattern, p.logScan?.idPattern), queryId: same(s.queryId, p.logScan?.queryId), changed: s.changed.trim(), folder: same(s.folder, p.codeFolder), findBy: s.findBy, buildKind: s.buildKind, buildPattern: s.buildPattern };
}
export function saveFor(p, key, draft) {
  const clean = Object.fromEntries(Object.keys(JOB_FIELDS).map((k) => [k, String(draft[k] ?? '').trim()]));
  const at = p.jobCauses.findIndex((x) => x.job === key), next = { job: key, ...clean };
  if (at < 0) p.jobCauses.push(next); else p.jobCauses[at] = { ...p.jobCauses[at], ...next };
}
export const scanFor = (p, idPattern) => ({ ...scanOptions(p), idPattern: idPattern.trim() });

const causes = new Map(); // place id → Cause, for this session
const waiting = () => ({ state: 'reading', error: '' });
const newAi = () => ({ id: '', state: 'idle', view: 'answer', problem: null, parts: null, off: new Set(['rows']), answer: null, sent: [] });
export function startCause(place, job, back = '') {
  const c = { place, key: jobKey(job.name), job, back, all: false, draft: null, ...freshReading() }; causes.set(place, c); return c;
}
// Only the settings of a job, for the AWS Batch page; what was found about another job comes back afterwards.
export function startSettings(place, job, back = '') { const instead = causes.get(place) || null, c = startCause(place, job, back); return Object.assign(c, { only: true, instead: instead?.only ? instead.instead : instead }); }
export function endSettings(c) { if (c.instead) causes.set(c.place, c.instead); else causes.delete(c.place); }
export const freshReading = () => ({ run: {}, last: waiting(), log: waiting(), rows: waiting(), commits: waiting(), ai: newAi() });
export const causeOf = (place) => causes.get(place) || null;
export const nameOf = (job) => `${job.name}${job.index == null ? '' : ` #${job.index}`}`;
export const causeTitle = (place) => { const c = causeOf(place); return c?.only ? `What it reads for ${c.key}` : c ? `Why ${nameOf(c.job)} failed` : 'Why a job failed'; };
export const busy = (c) => [c.last, c.log, c.rows, c.commits].some((x) => x.state === 'reading');
export const working = (ai) => ai.state === 'reading' || ai.state === 'asking';

// ---- errors
export const shortType = (t) => String(t || '').split('.').at(-1);
const frame = (g) => (g.source ? `at ${g.where}(${g.source})` : '');
export const throwsOf = (log) => (log.groups || []).map(frame).filter(Boolean);
export const traceOf = (log) => (log.groups || []).slice(0, 20).flatMap((g) => g.example);
// The file of this code that a source such as 'OrderExporter.java:58' is → { path, line } | null
export function codeAt(commits, source) {
  const m = /^(.+):(\d+)$/.exec(source || ''), fits = m ? (commits.code || []).filter((f) => f.path.split('/').pop() === m[1] && f.lines.includes(+m[2])) : [];
  return fits.length === 1 ? { path: fits[0].path, line: +m[2] } : null;
}

// ---- rows
// records: [{ id, rows, failing }] that were found. What nearly all records in the errors have and nearly no others do
// → [{ column, empty, value, failing: [with it, all], others: [with it, all], exact }], the clearest first
export function standouts(columns, records) {
  const has = (r, i, v) => r.rows.length > 0 && r.rows.every((row) => (v === null ? row[i] === null || row[i] === '' : row[i] === v));
  const failing = records.filter((r) => r.failing && r.rows.length), others = records.filter((r) => !r.failing && r.rows.length), out = [];
  if (!failing.length || others.length < 2) return out;
  columns.forEach((column, i) => {
    const count = new Map(); for (const r of failing) { const v = r.rows[0][i], k = v === '' ? null : v; count.set(k, (count.get(k) || 0) + 1); }
    const [value] = [...count].sort((a, b) => b[1] - a[1])[0], n = failing.filter((r) => has(r, i, value)).length, m = others.filter((r) => has(r, i, value)).length;
    if (value !== null && failing.length < 2) return; // any value of a single record is its own
    if (n / failing.length < 0.8 || m / others.length > 0.1) return;
    out.push({ column, empty: value === null, value, failing: [n, failing.length], others: [m, others.length], exact: n === failing.length && !m });
  });
  const clear = (x) => x.failing[0] / x.failing[1] - x.others[0] / x.others[1];
  return out.sort((a, b) => clear(b) - clear(a) || b.empty - a.empty).slice(0, 4);
}
const part = ([n, all]) => (n === all ? `all ${all}` : n ? `${n} of ${all}` : `none of the ${all}`);
// values: whether the value itself may be named → [what stands out, the rest of the sentence]
export function standoutText(x, values = true) {
  const what = x.empty ? 'is empty' : values ? `is ${x.value}` : 'has the same value';
  const others = part(x.others).replace(/^(\d+ of) /, '$1 the ');
  return x.failing[1] === 1 ? [`${x.column} ${what}`, ` in the record the errors name, and in ${others} others in the log`]
    : [`${x.column} ${what} in ${part(x.failing)}`, ` records in the errors, and in ${others} others in the log`];
}
// How many of the records in the errors changed after a moment → { column, after: records that did, known: records with a time } | null
export function changedSince({ columns = [], records = [] }, column, t, zone) {
  const i = columns.findIndex((c) => c.toLowerCase() === column.toLowerCase()); if (i < 0 || !t) return null;
  const at = records.filter((r) => r.failing).map((r) => Math.max(...r.rows.map((row) => parseTime(row[i], zone)?.t ?? -Infinity))).filter(Number.isFinite);
  return { after: at.filter((x) => x > t).length, known: at.length, latest: at.length ? Math.max(...at) : 0 };
}
export const usable = (q) => usesRecordId(q?.sql);

// ---- commits
// How likely a commit is the cause. Going by time it isn't known what was deployed, and without an earlier build not what was new, so nothing is called likely.
const unsure = (found) => (found.by === 'time' ? ' It isn\'t known whether it was deployed.' : found.week ? ' It isn\'t known whether it was new in this run.' : '');
export function rateOf(commit, found) {
  if (!found.named) return ['unknown', 'The errors name no file of this code, so nothing ties it to them.'];
  const n = (p) => p.split('/').pop();
  if (commit.line) return unsure(found) ? ['possible', `Changed line ${commit.line.line} of ${n(commit.line.path)}, where the error comes from.${unsure(found)}`] : ['likely', `Changed line ${commit.line.line} of ${n(commit.line.path)}, where the error comes from.`];
  if (commit.files.length) return ['possible', `Changed ${commit.files.map(n).join(' and ')}, which ${commit.files.length > 1 ? 'are' : 'is'} in the stack trace, but not the line the error comes from.`];
  return ['unlikely', 'Changed no file that the errors name.'];
}
const ORDER = ['likely', 'possible', 'unknown', 'unlikely'];
export const RATES = { likely: 'Likely', possible: 'Possible', unknown: 'Can\'t tell', unlikely: 'Unlikely', unclear: 'Not clear' };
export const rated = (found) => (found.commits || []).map((c) => { const [rate, reason] = rateOf(c, found); return { ...c, rate, reason }; }).sort((a, b) => ORDER.indexOf(a.rate) - ORDER.indexOf(b.rate));
// The image that ran is the one that passed before, so the code can't be what changed.
export const sameImage = (c) => { const a = c.job.images[0], b = c.last.item?.images[0]; return !!a && a === b && !moves(a); };

// ---- what Claude is given
const inside = (s) => String(s ?? '').replace(/<(\/?)(errors|code|commits|rows|run|values)\b/gi, '‹$1$2');
const iso = (ms) => (ms ? new Date(ms).toISOString() : 'not known');
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n(cut off here)` : s);
export function partsOf(c, zone) {
  const { job, last, log, rows, commits } = c, out = [], add = (key, title, sub, text) => { if (text.trim()) out.push({ key, title, sub, text }); };
  add('run', 'The run', 'job, times and images', [`Job: ${nameOf(job)}`, `Exit code: ${job.exitCode ?? 'none'}`, `Reason AWS gives: ${[job.why, job.reason].filter(Boolean).join('. ') || 'none'}`, `Attempts: ${job.attempts || 1}`,
    `Started: ${iso(job.started)}, ended: ${iso(job.stopped)}`, `Image: ${job.images.map(imageName).join(', ') || 'not known'}`,
    ...(commits.builds ? [`GitLab build: ${commits.builds.now.number}, from ${commits.builds.now.ref}${commits.builds.was ? `. The last run that passed used build ${commits.builds.was.number}, from ${commits.builds.was.ref}` : ''}`] : []),
    last.item ? `Last run that passed started: ${iso(last.item.started)}, image: ${last.item.images.map(imageName).join(', ')}${last.item.definition !== job.definition ? `. The job definition changed from ${last.item.definition} to ${job.definition}` : ''}` : 'No earlier run that passed is known.'].join('\n'));
  const groups = (log.groups || []).slice(0, 10), named = log.failingCount !== undefined && (log.failingCount || log.otherCount) ? `\nThe log names ${log.failingCount + log.otherCount} records, ${log.failingCount} of them in errors.` : '';
  add('errors', 'Errors in its log', `${log.total || 0} kinds of error`, `${groups.length ? groups.map((g) => `${g.count} times, first at ${iso(g.first.at)}, last at ${iso(g.last.at)}:\n${cut(g.example.slice(0, 40).join('\n'), 6000)}`).join('\n\n') : `No errors were recognised. The last lines of the log:\n${cut((log.tail || []).join('\n'), 8000)}`}${named}`);
  add('code', 'The code the errors name', (commits.code || []).map((f) => f.path.split('/').pop()).join(', '), (commits.code || []).map((f) => `${f.path}, as it was in this run:\n${cut(f.text.split('\n').map((l, i) => `${f.from + i}| ${l}`).join('\n'), 12000)}`).join('\n\n'));
  const list = commits.commits ? rated(commits) : [], how = commits.state !== 'done' ? '' : sameImage(c) ? 'This run used the same image as the last one that passed, so the code did not change.'
    : `${commits.by === 'time' ? `It is not known what was deployed. These are the commits on ${commits.branch || 'the checked-out branch'} between the two runs.` : commits.week ? 'The build of this run is known, but not that of an earlier one that passed. These commits are in this run and from the week before it.' : 'These commits were in this run and not in the last one that passed.'}`;
  if (how) add('commits', 'Commits that were new', `${sameImage(c) ? 0 : list.length} commits`, sameImage(c) ? how : [how, ...list.slice(0, 30).map((x) => { const p = commits.patches.find((y) => y.hash === x.hash); return `${x.hash.slice(0, 7)} ${x.date} ${x.subject}\nRated ${x.rate}: ${x.reason}${p ? `\n${p.text}` : ''}`; }), ...(list.length > 30 ? [`and ${list.length - 30} more`] : []), ...(list.length ? [] : ['There are none.'])].join('\n\n'));
  if (rows.state === 'done' && !rows.skipped && !rows.error) {
    const found = rows.records.filter((r) => r.failing && r.rows.length), ch = rows.changed ? changedSince(rows, rows.changed, job.started, zone) : null, since = rows.changed && last.item ? changedSince(rows, rows.changed, last.item.started, zone) : null;
    add('columns', 'What the rows have in common', 'column names, no values', [`Columns: ${rows.columns.join(', ')}`, `Rows were found for ${found.length} of ${rows.records.filter((r) => r.failing).length} records in the errors.`, ...(rows.stand.length ? rows.stand.map((x) => `${standoutText(x, false).join('')}.`) : ['No column tells the records in the errors from the others.']),
      ...(ch ? [`By ${rows.changed}, ${ch.after} of ${ch.known} changed after this run started.`] : []), ...(since ? [`By ${rows.changed}, ${since.after} of ${since.known} changed after the last run that passed had started.`] : [])].join('\n'));
    add('rows', 'The rows\' values', `${found.length} records`, cut([rows.columns.join(' | '), ...found.slice(0, 20).flatMap((r) => r.rows.slice(0, 5)).map((r) => r.map((v, i) => (v === null ? 'NULL' : isCredentialName(rows.columns[i] || '') ? '[REDACTED]' : v.slice(0, 200))).join(' | ')), ...rows.stand.filter((x) => !x.empty && !isCredentialName(x.column)).map((x) => `${standoutText(x).join('')}.`)].join('\n'), 12000));
  }
  return out;
}
const TAGS = { run: 'run', errors: 'errors', code: 'code', commits: 'commits', columns: 'rows', rows: 'values' };
export const given = (ai) => (ai.parts || []).filter((x) => !ai.off.has(x.key));
export const questionText = (ai) => `Why did this job fail?\n${given(ai).map((x) => `<${TAGS[x.key]}>\n${inside(x.text)}\n</${TAGS[x.key]}>`).join('\n')}`;
// Only a commit and a place that were shown to Claude are taken, and it is never surer of a commit than the page is.
export function readAnswer(a, c) {
  const t = (k) => String(a?.[k] ?? '').trim(), hash = t('commit').toLowerCase(), blamed = sameImage(c) || hash.length < 7 ? null : rated(c.commits).find((x) => x.hash.startsWith(hash)) || null;
  let sure = ['likely', 'possible', 'unclear'].includes(a?.sure) ? a.sure : 'unclear';
  if (sure === 'likely' && (blamed ? blamed.rate !== 'likely' : hash)) sure = 'possible';
  const f = (c.commits.code || []).find((x) => x.path === a?.place?.file), line = Number(a?.place?.line), place = f && Number.isInteger(line) && line >= f.from && line < f.from + f.text.split('\n').length ? { path: f.path, line } : null;
  return { title: t('title'), text: t('text'), sure, fits: t('fits'), unknown: t('unknown'), check: t('check'), commit: blamed ? blamed.hash : '', place };
}
export function answerText(c, a) {
  const x = a.commit && c.commits.commits.find((y) => y.hash === a.commit);
  return [`${causeTitle(c.place)}: ${a.title}`, `${RATES[a.sure]}. ${a.text}`, a.fits && `Fits: ${a.fits}`, a.unknown && `Not known: ${a.unknown}`, a.check && `To be sure: ${a.check}`,
    x && `Commit: ${x.hash.slice(0, 7)} ${x.subject}`, a.place && `Code: ${a.place.path}, line ${a.place.line}`, c.job.started ? `Run: ${iso(c.job.started)}, job ${c.job.id}` : ''].filter(Boolean).join('\n');
}
