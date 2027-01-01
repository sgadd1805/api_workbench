// "Why <job> failed": reads the logs of a failed AWS Batch job, the rows its errors name and the commits that were new in it, and has Claude
// write up the cause when asked to (jobcause.js, views/jobcause.js, main/joblog.js, main/suspects.js). Nothing is changed anywhere.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { DB, currentPlace, saveDB, uid, GENERAL } from '../store.js';
import { awsState, logText } from '../aws.js';
import { activeVars } from '../vars.js';
import { connectionDef } from '../database.js';
import { RECORD_VAR } from '../logscan.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { endSettings, MOST_FAILING, MOST_OTHERS, answerText, causeOf, causeTitle, freshReading, given, imageOf, jobKey, moves, partsOf, questionText, readAnswer, saveFor, savedFor, scanFor, settingsFor, standouts, startCause, startSettings, throwsOf, traceOf, usable, working, JOB_FIELDS } from '../jobcause.js';
import { renderPage, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { pageKey, showing } from '../groups.js';
import { closeTabs, setPage } from './core.js';
import { ask, loadAws } from './aws.js';
import { buildsOf, openPipeline, readBuild, tryBuild } from './jobbuild.js';
import { openFile } from './files.js';
import { openSetup, topicAbout } from './chat.js';
import { compareSides } from './branches.js';
import { refreshGit } from './gitpage.js';
import { gitPage } from '../gitpage.js';
import { currentSql } from './queryfiles.js';

const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
const now = () => causeOf(currentPlace().id);
const ROUNDS = 8, MOST_LINES = 200_000, ROWS_EACH = 20;
function draw() { if (!showing('cause')) return; const el = pageEl('cause'), again = () => renderPage('cause'); if (el) keepingPlace(el, again); else again(); }

// What is still under way for a job that is read again, or left for another
function leave(c) { if (c.rows.state === 'reading' && c.rowsId) api().dbCancel(c.rowsId); if (working(c.ai)) call('stop', { id: c.ai.id }); }
// Reads everything there is. The parts don't wait for each other more than they have to, and each says for itself what went wrong.
async function read(p, c) {
  leave(c); Object.assign(c, freshReading()); const { run } = c, st = awsState(p.id), set = settingsFor(p, c.key), mine = () => c.run === run && causeOf(c.place) === c;
  // What one part ends with: { …found } or { skipped: why there is nothing }
  const part = async (key, work) => {
    let found; try { found = { state: 'done', error: '', ...await work() }; } catch (err) { found = { state: 'done', error: err.message }; }
    if (mine()) { c[key] = found; draw(); }
  };
  draw();
  const last = part('last', () => lastPassed(p, st, c, mine)), log = part('log', () => readLogs(p, st, c, set, mine));
  await log; if (!mine()) return;
  await Promise.all([part('rows', () => readRows(p, c, set)), last.then(() => (mine() ? part('commits', () => readCommits(p, c, set)) : null))]);
}
const must = (r) => { if (!r.ok) throw new Error(r.error); return r; };
export async function lastPassed(p, st, c, mine) {
  const { job } = c; let next = '';
  for (let i = 0; i < ROUNDS; i++) {
    const r = must(await ask(p, st, 'jobs', { queue: job.queue || p.aws.queue, name: c.key, show: 'week', next })); if (!mine()) return {};
    const [found] = r.jobs.filter((j) => j.status === 'SUCCEEDED' && j.id !== job.id && jobKey(j.name) === c.key && j.created < job.created).sort((a, b) => b.created - a.created);
    if (found) return { item: must(await ask(p, st, 'job', { job: found.id })).item };
    next = r.next; if (!next) return { item: null };
  }
  return { item: null };
}
async function readLogs(p, st, c, set, mine) {
  const logs = [];
  if (!c.job.logs.length) return { logs, skipped: c.job.driver ? `This job sends its log to ${c.job.driver}, not to CloudWatch.` : c.job.eks ? 'Jobs on Kubernetes (EKS) don\'t name their log, so it can\'t be read here.' : 'This job has no log: it never started a container.' };
  const problems = [];
  for (const { stream, group, region, label } of c.job.logs) {
    const where = { group, stream, logRegion: region }, r = await ask(p, st, 'log', where); if (!mine()) return {};
    if (!r.ok) { problems.push(`${label}: ${r.error}`); continue; }
    const l = { stream, group, region, lines: r.lines, older: r.older, newer: r.newer };
    while (l.older && l.lines.length < MOST_LINES) { const o = await ask(p, st, 'log', { ...where, older: l.older }); if (!mine()) return {}; if (!o.ok) { problems.push(`${label}: ${o.error}`); break; } l.lines = [...o.lines, ...l.lines]; l.older = o.older; }
    logs.push(l);
  }
  if (!logs.length) throw new Error(problems[0]);
  return { ...await scan(p, logs, set.idPattern), logs, problems, cut: logs.some((l) => l.older) };
}
async function scan(p, logs, idPattern) {
  const ask = (pattern) => api().jobLogScan({ logs: logs.map(({ lines }) => ({ lines })), options: scanFor(p, pattern) });
  const r = await ask(idPattern); if (r.ok || !idPattern.trim()) return must(r);
  return { ...must(await ask('')), patternError: r.error };
}
async function readRows(p, c, set) {
  const q = p.queries.find((x) => x.id === set.queryId), { log } = c;
  if (!set.idPattern) return { skipped: 'It isn\'t set how a record\'s id looks in the log.', setting: true };
  if (log.patternError) throw new Error(log.patternError);
  if (!q) return { skipped: 'No query is chosen that reads a record by its id.', setting: true };
  if (!usable(q)) return { skipped: `The query ${q.name} doesn't use {{${RECORD_VAR}}}, so it can't read one record.`, setting: true };
  const connection = connectionDef(p, q.databaseId); if (!connection) return { skipped: `The query ${q.name} has no connection.`, setting: true };
  if (log.error || log.skipped) return { skipped: 'Without the log it isn\'t known which records to read.' };
  const failing = log.failing.slice(0, MOST_FAILING), others = log.others.slice(0, MOST_OTHERS);
  if (!failing.length) return { skipped: log.otherCount ? 'The errors name no records.' : 'No record ids were found in the log.', setting: !log.otherCount };
  const sql = await currentSql(p, q), id = c.rowsId = uid(), r = must(await api().dbEach({ id, connection, sql, vars: activeVars(p), name: RECORD_VAR, values: [...failing, ...others], limit: ROWS_EACH }));
  const set1 = new Set(failing), records = r.results.map((x) => ({ id: x.value, rows: x.rows, failing: set1.has(x.value) }));
  return { source: connection.name, database: r.identity.database, query: q.name, columns: r.columns, records, stand: standouts(r.columns, records), changed: set.changed, asked: failing.length };
}
async function readCommits(p, c, set) {
  if (!set.folder) return { skipped: 'The folder of this job\'s code isn\'t set.', setting: true };
  const tag = (job) => { const i = job?.images[0]; return i && !moves(i) ? imageOf(i).tag : ''; }, { item } = c.last;
  let builds = null, lost = ''; if (set.findBy === 'build') try { builds = await buildsOf(p, set, c.job, item); } catch (err) { lost = err.message; }
  const r = await api().gitRepo('suspects', { folder: set.folder, by: set.findBy === 'build' && !builds ? 'time' : set.findBy, builds: builds ? [builds.was, builds.now] : [], tags: [tag(item), tag(c.job)], times: [item?.started || 0, c.job.started || c.job.created], throws: throwsOf(c.log), trace: [...traceOf(c.log), ...(c.log.groups?.length ? [] : c.log.tail || [])] });
  if (!r.ok && r.missing) return { error: r.error, missing: true, folder: set.folder };
  return { ...must(r), folder: set.folder, ...(builds && { builds }), ...(lost && { why: lost }) };
}

// ---- Claude
async function collect(p, c) {
  const { ai } = c; if (ai.parts) return;
  const parts = partsOf(c, p.timeline.databaseZone), r = await call('clean', { texts: parts.map((x) => x.text), secrets: cachedTokenValues() });
  if (!r.ok) throw Object.assign(new Error(r.error), { kind: 'clean' });
  ai.parts = parts.map((x, i) => ({ ...x, text: r.texts[i] }));
}
const fail = (ai, err) => Object.assign(ai, { state: 'failed', view: 'answer', problem: { text: err.message, kind: err.kind || '', unsent: err.unsent !== false } });
async function write() {
  if (!chatOn()) return openSetup();
  const p = currentPlace(), c = now(); if (!c || working(c.ai)) return null;
  const { ai } = c, id = `cause:${uid()}`, mine = () => ai.id === id && c.ai === ai; Object.assign(ai, { id, state: 'reading', view: 'answer', problem: null }); draw();
  try {
    await collect(p, c); if (!mine()) return null; ai.state = 'asking'; draw();
    const sent = given(ai).map((x) => x.key), r = await call('job', { id, settings: DB.settings.chat, job: 'cause', text: questionText(ai), secrets: cachedTokenValues() }); if (!mine()) return null;
    if (!r.ok) throw Object.assign(new Error(r.error), { kind: r.kind, unsent: !!r.unsent });
    Object.assign(ai, { state: 'done', answer: readAnswer(r.answer, c), sent });
  } catch (err) { if (!mine()) return null; fail(ai, err); }
  draw(); return null;
}

// ---- opening the log where it goes wrong
function showLine(l, line, times) {
  const pre = document.getElementById('aws-log-text'), node = pre?.lastChild; if (!node?.data) return;
  const all = logText(l.lines, times), before = line ? logText(l.lines.slice(0, line), times).length + 1 : 0, from = node.data.length - all.length + before, range = document.createRange();
  if (from < 0) return;
  range.setStart(node, from); range.setEnd(node, Math.min(node.data.length, from + logText([l.lines[line]], times).length));
  pre.scrollTop += range.getBoundingClientRect().top - pre.getBoundingClientRect().top - 40;
  const chosen = getSelection(); chosen.removeAllRanges(); chosen.addRange(range);
}
async function openLog(c) {
  const p = currentPlace(), st = awsState(p.id), { log, line } = c.log.first || { log: c.log.logs.length - 1, line: Math.max(0, c.log.logs.at(-1).lines.length - 1) }, l = c.log.logs[log], times = st.open?.times;
  st.open = { id: c.job.id, item: c.job, back: c.back, error: '', times, log: { stream: l.stream, group: l.group, region: l.region, lines: l.lines, older: l.older, newer: l.newer, error: '' } };
  setPage('aws'); showLine(l, line, times); if (!st.read.aws) { await loadAws(); showLine(l, line, times); }
}

// The comparison is drawn once the project's repository was read, which only the Git pages do.
export async function compare(folder, a, b) { if (!gitPage(folder).overview) await refreshGit(); return compareSides({ folder, ...a }, { folder, ...b }); }

// The settings were opened from the AWS Batch page: their tab goes, unless a cause was in it before.
function backToJob(c) { endSettings(c); if (!c.instead) closeTabs([pageKey('cause')]); setPage('aws'); }

const on = (fn) => (d, el) => { const c = now(); return c ? fn(c, d, el) : null; };
export const jobCauseActions = {
  // From the AWS Batch page, for the job that is open there. Without one: the last that was looked at.
  'open-cause'() { setPage('cause'); },
  'jc-find'() { const p = currentPlace(), o = awsState(p.id).open; if (!o?.item) return null; const was = now(); if (was) leave(was); const c = startCause(p.id, o.item, o.back); setPage('cause'); return read(p, c); },
  'jc-again': on((c) => { c.draft = null; return read(currentPlace(), c); }),
  'jc-all': on((c) => { c.all = !c.all; draw(); }),
  'jc-log': on((c) => (c.log.logs?.length ? openLog(c) : null)),
  'jc-file': on((c, d) => openFile(joinPath(c.commits.top, d.file), { at: { line: +d.line || 1, col: 1, length: 0 } })),
  'jc-compare': on((c) => { const { was, now: to, folder } = c.commits; if (was) compare(folder, { kind: was.kind, name: was.name }, { kind: to.kind, name: to.name }); }),
  'jc-commit': on((c, d) => { const x = c.commits.commits.find((y) => y.hash === d.id), { folder } = c.commits; if (x?.parent) compare(folder, { kind: 'commit', name: x.parent.slice(0, 10) }, { kind: 'commit', name: x.hash.slice(0, 10) }); }),
  // ---- What it reads
  'jc-settings': on((c) => { const p = currentPlace(), s = settingsFor(p, c.key); c.draft = c.draft ? null : { ...JOB_FIELDS, ...savedFor(p, c.key), idPattern: s.idPattern, queryId: s.queryId, folder: s.folder, found: c.log.found, count: (c.log.failingCount || 0) + (c.log.otherCount || 0), error: c.log.patternError || '' }; draw(); return c.draft && tryBuild(p, c, draw); }),
  // From the AWS Batch page: the settings of the job that is open there
  'jb-settings'() {
    const p = currentPlace(), o = awsState(p.id).open; if (!o?.item) return null;
    const c = startSettings(p.id, o.item, o.back), s = settingsFor(p, c.key), fresh = !savedFor(p, c.key);
    c.draft = { ...JOB_FIELDS, ...savedFor(p, c.key), idPattern: s.idPattern, queryId: s.queryId, folder: s.folder, ...(fresh && { findBy: 'build' }), found: [], count: 0, error: '' };
    setPage('cause'); draw(); return tryBuild(p, c, draw);
  },
  'jb-back': on(backToJob),
  async 'jc-fetch'() {
    const p = currentPlace(), c = now(), folder = c?.commits.folder; if (!folder || c.commits.fetching) return;
    Object.assign(c.commits, { fetching: true }); draw();
    const r = await api().gitRepo('fetch', { folder }); c.commits.fetching = false; if (now() !== c) return;
    if (!r.ok) { c.commits.error = r.error; draw(); return; }
    await read(p, c);
  },
  'jc-pipeline': on((c, d) => { const b = [c.commits.builds?.now, c.commits.builds?.was].find((x) => x && String(x.id) === d.id); return b ? openPipeline(currentPlace(), c.commits.folder, b) : null; }),
  'jc-settings-save': on((c) => {
    const p = currentPlace(); saveFor(p, c.key, c.draft); c.draft = null; saveDB(); if (!c.only) return read(p, c);
    backToJob(c); const st = awsState(p.id); return st.open?.item ? readBuild(p, st, st.open, { again: true }) : null;
  }),
  async 'jc-folder'() { const c = now(), f = await api().pickFolder(); if (f && c?.draft) { c.draft.folder = f; draw(); tryBuild(currentPlace(), c, draw); } },
  // ---- Claude
  'jc-write': write,
  'jc-write-again': on((c) => { Object.assign(c.ai, { state: 'idle', answer: null }); return write(); }),
  'jc-stop': on((c) => { const { id } = c.ai; Object.assign(c.ai, { id: '', state: 'idle' }); call('stop', { id }); draw(); }),
  'jc-sent': on(async (c) => { const { ai } = c; ai.view = ai.view === 'sent' ? 'answer' : 'sent'; draw(); if (ai.view !== 'sent' || ai.parts) return; try { await collect(currentPlace(), c); } catch (err) { fail(ai, err); } draw(); }),
  'jc-copy': on(async (c) => { await copyText(answerText(c, c.ai.answer)); notify('Copied'); }),
  'jc-ask': on((c) => topicAbout({ title: c.ai.answer?.title || causeTitle(c.place), placeId: c.place === GENERAL ? null : c.place, given: [...given(c.ai).map((x) => ({ key: x.key, text: `${x.title}\n${x.text}` })), { key: 'cause', text: answerText(c, c.ai.answer) }] })),
};

const DRAFT = { 'jc-idPattern': 'idPattern', 'jc-changed': 'changed', 'jc-folder-path': 'folder', 'jc-queryId': 'queryId', 'jc-findBy': 'findBy', 'jc-buildKind': 'buildKind', 'jc-buildPattern': 'buildPattern' };
export function onJobCauseInput(el) { const k = DRAFT[el.id], c = now(); if (!k || !c?.draft) return false; c.draft[k] = el.value; return true; }
export function onJobCauseChange(el) {
  const c = now(), key = el.dataset?.causePart; if (!c) return false;
  if (key !== undefined) { const { off } = c.ai; if (el.checked) off.delete(key); else off.add(key); draw(); return true; }
  if (!onJobCauseInput(el)) return false;
  if (el.id === 'jc-idPattern') tryPattern(c);
  if (['jc-findBy', 'jc-buildKind', 'jc-buildPattern', 'jc-folder-path'].includes(el.id)) tryBuild(currentPlace(), c, draw);
  return true;
}
// Shows what a pattern finds in the log that was read, before it is saved.
async function tryPattern(c) {
  const { draft, log } = c, pattern = draft.idPattern; if (!log.logs?.length) return;
  const r = await scan(currentPlace(), log.logs, pattern).catch((err) => ({ patternError: err.message })); if (c.draft !== draft || draft.idPattern !== pattern) return;
  Object.assign(draft, { found: r.found, count: (r.failingCount || 0) + (r.otherCount || 0), error: r.patternError || '' }); draw();
}
