// "Why <job> failed" (S.page === 'cause'): Claude's write-up on top, then the errors, the rows and the commits it rests on (actions/jobcause.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, currentPlace, currentProject } from '../store.js';
import { RECORD_VAR } from '../logscan.js';
import { chatOn, modelName, offlineHint, wayName } from '../chats.js';
import { BUILD_KINDS, FIND_BY, RATES, ROWS_SHOWN, busy, causeOf, causeTitle, changedSince, codeAt, imageName, rated, sameImage, shortType, standoutText, usable, working } from '../jobcause.js';
import { btn, plural, when } from './gitpage.js';
import { sentBoxHtml } from './review.js';

const clock = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '');
const hour = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const base = (path) => path.split('/').pop();
const ended = (t) => (!t || /[.!?…]$/.test(t) ? t : `${t}.`);
const reading = (what) => `<p class="hint" role="status">${what}</p>`;
const section = (name, title, body, buttons = '') => `<section class="jc-part" aria-label="${title}"><div class="jc-head">${icon(name, { size: 16 })}<h4 class="grow">${title}</h4>${buttons}</div>${body}</section>`;
const skipped = (x) => `<p class="hint">${esc(ended(x.skipped))}${x.setting ? ' <button class="link-btn" data-action="jc-settings">Set what it reads</button>' : ''}</p>`;
const wrong = (x) => `<p class="error-text">${esc(ended(x.error))}</p>`;

// The card on the AWS Batch page, on a job that failed
export const findCauseHtml = (j) => (j.status !== 'FAILED' || j.kind ? '' : `<div class="jc-start"><span class="grow"><b>Why did this fail?</b><span class="hint">Brings together the errors in its log, the database rows they name and the commits that were new in this run. It only reads.</span></span>${btn('jc-find', 'Find the cause', '', { cls: 'btn-primary' })}</div>`);

function headHtml(c) {
  const { job, last, log } = c, code = job.exitCode == null ? '' : `, exit code ${job.exitCode}`, count = (log.failingCount || 0) + (log.otherCount || 0);
  const passed = last.state === 'reading' ? '' : last.item ? ` Last passed ${esc(when(last.item.started || last.item.created))}.` : last.error ? ` The last run that passed couldn't be looked up: ${esc(ended(last.error))}` : ' AWS knows of no earlier run that passed: it keeps finished jobs for about a week.';
  const def = last.item && last.item.definition !== job.definition ? ` The job definition changed since, from ${esc(last.item.definition)} to ${esc(job.definition)}.` : '';
  return `<div class="page-head jc-title"><h3>${esc(causeTitle(c.place))}</h3><span class="gl-chip gl-failed">✕ failed${code}</span><span class="grow"></span>${btn('jc-again', busy(c) ? 'Reading…' : 'Read again', '', { off: busy(c) })}${btn('jc-settings', 'What it reads', 'Where the errors, rows and commits of this job come from')}</div>
    <p class="hint">${job.started ? `Ran ${esc(when(job.started))}${job.stopped ? ` to ${esc(hour(job.stopped))}` : ''}.` : 'It never started.'}${passed}${def}${count ? ` Its log names ${count === 1 ? `1 record, ${log.failingCount ? 'in an error' : 'in no error'}` : `${plural(count, 'record')}, ${log.failingCount || 'none'} of them in errors`}.` : ''}</p>${job.why || job.reason ? `<p class="hint">AWS says: ${esc(ended([job.why, job.reason].filter((x, i, a) => x && a.indexOf(x) === i).join('. ')))}</p>` : ''}`;
}

// ---- Claude
function sentHtml(ai) {
  const box = (x) => sentBoxHtml({ title: x.title, sub: x.sub, text: x.text, on: !ai.off.has(x.key), off: working(ai) || x.key === 'run', attr: `data-cause-part="${x.key}"` });
  return `<h4>What Claude is sent</h4><p class="hint">Passwords, keys and tokens are taken out first. Untick what to leave out. The rows' values are only sent when you tick them.</p>${ai.parts ? ai.parts.map(box).join('') : '<p class="hint" role="status">Collecting…</p>'}`;
}
function answerHtml(c) {
  const a = c.ai.answer, line = (k, v) => (v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : ''), x = a.commit && c.commits.commits.find((y) => y.hash === a.commit);
  return `<div class="ai-row jc-answer">${icon('chat', { size: 16 })}<b class="grow">${esc(a.title) || 'Claude looked at it'}</b><span class="jc-rate jc-${a.sure}">${RATES[a.sure]}</span></div><div>${esc(a.text)}</div>
    <dl class="jc-points">${line('Fits', a.fits)}${line('Not known', a.unknown)}${line('To be sure', a.check)}${x ? line('Commit', `${x.hash.slice(0, 7)} ${x.subject}`) : ''}</dl>
    <div class="ai-row">${a.place ? btn('jc-file', `Open ${base(a.place.path)}, line ${a.place.line}`, a.place.path, { cls: 'btn-primary', data: `data-file="${esc(a.place.path)}" data-line="${a.place.line}"` }) : ''}${btn('jc-ask', 'Ask a follow-up', 'Opens a topic in Claude chat')}${btn('jc-copy', 'Copy as text')}${btn('jc-write-again', 'Write it again')}</div>`;
}
function claudeHtml(c) {
  if (!chatOn()) return `<p class="hint jc-off">Claude can write up the cause from what is below, once <button class="link-btn" data-action="chat-setup">Claude chat is set up</button>.</p>`;
  const { ai } = c, none = !c.log.groups && !c.commits.commits; if (busy(c) || (none && ai.state === 'idle')) return '';
  const body = () => {
    if (ai.view === 'sent') return sentHtml(ai);
    if (working(ai)) return `<div class="ai-row" role="status">${icon('chat', { size: 16 })}<b>${ai.state === 'reading' ? 'Collecting what was found…' : 'Claude is writing up the cause…'}</b></div><div class="ai-row"><span class="hint">This can take a minute or two.</span>${btn('jc-stop', 'Stop')}</div>`;
    if (ai.state === 'failed') return `<div class="ai-row">${icon('warning', { size: 16 })}<b>Claude couldn't write it up</b></div><div>${esc(ended(ai.problem.text))}${offlineHint(ai.problem.kind)}${ai.problem.unsent ? ' Nothing was sent.' : ''}</div><div class="ai-row">${btn('jc-write', 'Try again', '', { cls: 'btn-primary' })}${btn('chat-setup', 'Chat settings')}</div>`;
    if (ai.state === 'done') return answerHtml(c);
    return `<div class="ai-row">${icon('chat', { size: 16 })}<b class="grow">Have Claude write up the cause</b>${btn('jc-write', 'Write it up', '', { cls: 'btn-primary' })}</div><div class="hint">It is sent the errors, the code they name, the commits below and the names of the columns that stand out. Row values stay here unless you tick them. Passwords, keys and tokens are taken out first.</div>`;
  };
  const foot = ai.state === 'done' ? ` ${ai.sent.includes('rows') ? 'Row values were sent.' : 'Row values were left out.'}` : '';
  return `<section class="ai-card jc-card" aria-label="Claude on the cause"><div class="ai-log">${body()}</div><div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}.${foot}</span><span class="grow"></span><button class="link-btn" data-action="jc-sent">${ai.view === 'sent' ? 'Back' : ai.state === 'done' ? 'See what was sent' : 'See what\'s sent'}</button></div></div></section>`;
}

// ---- errors
function errorHtml(c, g) {
  const at = codeAt(c.commits, g.source), src = !g.source ? esc(g.where) : at ? `<button class="link-btn mono" data-action="jc-file" data-file="${esc(at.path)}" data-line="${at.line}" title="${esc(at.path)}">${esc(g.source)}</button>` : `<span class="mono">${esc(g.source)}</span>`;
  const said = (g.type && /^(?:Caused by:\s*)?[\w.$]+:\s*(.*)$/.exec(g.example.findLast((l) => l.trim().replace(/^Caused by:\s*/, '').startsWith(g.type)) || '')?.[1]) || g.messages[0] || '';
  const times = [g.count > 1 ? `first at ${clock(g.first.at)}, last at ${clock(g.last.at)}` : `at ${clock(g.first.at)}`];
  return `<div class="jc-row"><b class="jc-count">${g.count.toLocaleString()}×</b><div class="grow"><div class="mono jc-said">${g.type ? `<span class="error-text" title="${esc(g.type)}">${esc(shortType(g.type))}</span>${said ? ': ' : ''}` : ''}${esc(said.slice(0, 400))}</div><div class="hint">${[src, ...times.map(esc)].filter(Boolean).join(', ')}</div><details><summary class="hint">The log's own lines</summary><pre class="jc-lines">${esc(g.example.join('\n'))}${g.more ? `\n… ${g.more} more lines` : ''}</pre></details></div></div>`;
}
function errorsHtml(c) {
  const { log } = c, open = log.logs?.length ? btn('jc-log', log.first ? 'Open the log at the first error' : 'Open the log') : '';
  const body = log.state === 'reading' ? reading(`Reading ${c.job.logs.length > 1 ? 'the logs of every attempt' : 'its log'}…`) : log.skipped ? skipped(log) : log.error ? wrong(log)
    : `${log.problems.map((x) => `<p class="warn-text">${esc(ended(x))}</p>`).join('')}${log.cut ? '<p class="warn-text">The log is very long: only its last part was read.</p>' : ''}${log.groups.length ? `<div class="jc-box">${log.groups.slice(0, 10).map((g) => errorHtml(c, g)).join('')}</div>${log.total > 10 ? `<p class="hint">And ${plural(log.total - 10, 'other kind')} of error.</p>` : ''}`
      : `<p class="hint">No line of it is marked as an error. These are its last lines:</p><pre class="jc-lines jc-box">${esc(log.tail.join('\n')) || '(empty)'}</pre>`}`;
  return section('cloudlogs', 'Errors in its log', body, open);
}

// ---- rows
const cell = (v, on) => `<td class="${on ? 'jc-out' : ''}${v === null || v === '' ? ' hint' : ''}" ${v ? `title="${esc(v.slice(0, 1000))}"` : ''}>${v === null ? 'NULL' : v === '' ? '(empty)' : esc(v.length > 120 ? `${v.slice(0, 120)}…` : v)}</td>`;
function rowsHtml(c, p) {
  const { rows, log, last, job } = c;
  if (rows.state === 'reading') return section('database', 'Rows the errors name', reading(log.state === 'reading' ? 'Waiting for the log…' : 'Reading the rows…'));
  if (rows.skipped || rows.error) return section('database', 'Rows the errors name', rows.skipped ? skipped(rows) : wrong(rows));
  const failing = rows.records.filter((r) => r.failing), found = failing.filter((r) => r.rows.length), others = rows.records.filter((r) => !r.failing && r.rows.length), out = new Set(rows.stand.map((x) => x.column)), zone = p.timeline.databaseZone;
  const shown = c.all ? found : found.slice(0, ROWS_SHOWN), ch = rows.changed && changedSince(rows, rows.changed, job.started, zone), since = rows.changed && last.item && changedSince(rows, rows.changed, last.item.started, zone);
  const buttons = `${found.length > ROWS_SHOWN ? btn('jc-all', c.all ? `Show ${ROWS_SHOWN}` : `Show all ${found.length}`) : ''}${btn('open-timeline', failing.length === 1 ? 'Timeline of this record' : 'Timeline of the first', 'Its rows and log entries in time order', { data: `data-id="${esc(failing[0].id)}"` })}`;
  const stands = rows.stand.map((x) => { const [a, b] = standoutText(x); return `<p><b class="jc-stand">${esc(a)}</b>${esc(b)}.</p>`; }).join('') || (found.length ? `<p class="hint">${others.length < 2 ? 'The log names too few other records to compare these with.' : `No column tells these from the ${others.length} others in the log.`}</p>` : '');
  const late = since && since.after ? `<p><b class="jc-stand">${since.known === 1 ? 'This row changed' : since.after === since.known ? `All ${since.known} of these changed` : `${since.after} of these ${since.known} changed`} after the job last passed</b>, by ${esc(rows.changed)}${since.known === 1 ? `, on ${esc(when(since.latest))}` : ''}.</p>` : '';
  const table = shown.length ? `<div class="db-table"><table><thead><tr>${rows.columns.map((x) => `<th class="${out.has(x) ? 'jc-out' : ''}">${esc(x)}</th>`).join('')}</tr></thead><tbody>${shown.flatMap((r) => r.rows.map((row) => `<tr>${row.map((v, i) => cell(v, out.has(rows.columns[i]))).join('')}</tr>`)).join('')}</tbody></table></div>` : '';
  const notes = [`Read from ${rows.source}, read only.`, found.length < failing.length ? `${found.length ? `${failing.length - found.length} of the ${failing.length}` : 'None of the'} records in the errors ${found.length ? 'have no row' : 'has a row'} there.` : '', log.failingCount > failing.length ? `Only the first ${failing.length} of ${log.failingCount} were read.` : '', log.otherCount > rows.records.length - failing.length ? `Compared with ${rows.records.length - failing.length} of the ${log.otherCount} others.` : '',
    'These are the records whose ids are in the log. AWS doesn\'t record which rows a job changed' + (ch ? `, but by ${rows.changed} ${ch.after ? `${ch.after} of ${ch.known}` : ch.known === 1 ? 'this one did not change' : `none of these ${ch.known}`}${ch.known === 1 && !ch.after ? '' : ' changed'} after it started.` : '.'), rows.changed && !ch ? `There is no column ${rows.changed}.` : ''].filter(Boolean);
  return section('database', 'Rows the errors name', `${stands}${late}${table}<p class="hint">${esc(notes.join(' '))}</p>`, buttons);
}

// ---- commits
const day = (d) => esc(when(d));
export const fetchBtn = (action, going) => btn(action, going ? 'Fetching…' : 'Fetch and read again', 'Gets the newest commits from the repository\'s remotes. Nothing that is checked out changes.', { off: going });
const pipeline = (b) => `<button class="link-btn" data-action="jc-pipeline" data-id="${esc(b.id)}" title="Open its pipeline in GitLab">build ${esc(b.number)}</button> on ${esc(b.ref)}`;
function commitHtml(x, link) {
  const id = esc(x.hash.slice(0, 7));
  return `<div class="jc-row"><b class="jc-rate jc-${x.rate}">${RATES[x.rate]}</b><div class="grow"><div>${link && x.parent ? `<button class="link-btn mono" data-action="jc-commit" data-id="${esc(x.hash)}" title="See what it changed">${id}</button>` : `<span class="mono">${id}</span>`} ${esc(x.subject)} <span class="hint">${day(x.date)}</span></div><div class="hint">${esc(x.reason)}</div></div></div>`;
}
function commitsHtml(c) {
  const { commits: g, last, job } = c, title = 'Commits that were new in this run', img = (i) => `<span class="mono">${esc(imageName(i))}</span>`;
  if (g.state === 'reading') return section('git', title, reading('Looking for the commits…'));
  const now = job.images[0], was = last.item?.images[0];
  if (sameImage(c)) return section('git', title, `<p><b>None, so this is probably not a commit.</b></p><p class="hint">This run used image ${img(now)}, the same one that passed before. Look at the data first, then at what the job calls.</p>`);
  if (g.skipped || g.error) return section('git', title, g.skipped ? skipped(g) : wrong(g), g.missing ? fetchBtn('jc-fetch', g.fetching) : '');
  const link = !!currentProject() && currentProject().codeFolder === g.folder, list = rated(g), near = list.filter((x) => x.rate !== 'unlikely'), far = list.filter((x) => x.rate === 'unlikely'), n = `${plural(list.length, 'commit')}${g.more ? ' or more' : ''}`;
  const rest = !far.length ? '' : far.length === 1 || (!near.length && far.length <= 5) ? far.map((x) => commitHtml(x, link)).join('') : `<details class="jc-far"><summary class="jc-row"><b class="jc-rate jc-unlikely">Unlikely</b><span class="grow"><span class="link-btn">${far.length}${near.length ? ' more' : ''}</span> ${esc(far.slice(0, 4).map((x) => x.subject).join(', ').slice(0, 160))}<span class="hint jc-why">Changed no file that the errors name.</span></span></summary>${far.map((x) => commitHtml(x, link)).join('')}</details>`;
  const how = g.by === 'time'
    ? `${g.why === 'no tag' ? (was && now ? `The images ${img(was)} and ${img(now)} don't say which commit they were built from.` : last.item ? 'AWS doesn\'t say which image was used.' : 'No earlier run that passed is known.') : esc(ended(g.why))} So these are the ${n} on ${g.branch ? `<span class="mono">${esc(g.branch)}</span>` : 'what is checked out'} ${last.item ? 'between the two runs' : 'in the week before this run'}. That is a guess, since it can't be seen what was deployed, so none is called likely.`
    : g.builds ? (g.week ? `This run used ${pipeline(g.builds.now)}. ${g.builds.wasError ? `The build of the last run that passed isn't known: ${esc(ended(g.builds.wasError))}` : 'No earlier run that passed is known.'} So these are its ${n} from the week before this run, and none is called likely.` : `This run used ${pipeline(g.builds.now)} and the last one that passed used ${pipeline(g.builds.was)}, by the numbers in their images' tags. ${list.length === 1 ? '1 commit is' : `${n} are`} between them.`)
    : `This run used image ${img(now)} and the last one that passed used ${img(was)}. Both ${g.by === 'tag' ? 'are tags in your repository' : 'hold a commit id'}, with ${n} between them.`;
  const back = g.back ? `<p class="warn-text">This run is ${plural(g.back, 'commit')} behind the last one that passed on another line of work: something may have been taken back.</p>` : '';
  const means = list.length ? ` <b>Likely</b> means the commit changed a line the error comes from, <b>possible</b> a file in the stack trace, <b>unlikely</b> neither.` : '';
  return section('git', title, `${list.length ? `<div class="jc-box">${near.map((x) => commitHtml(x, link)).join('')}${rest}</div>` : '<p><b>None.</b></p>'}${back}<p class="hint">${how}${means}</p>`, link && g.was && list.length ? btn('jc-compare', `Compare ${esc(g.builds?.was ? g.builds.was.number : g.was.name)} with ${esc(g.builds ? g.builds.now.number : g.now.name)}`) : '');
}

// ---- What it reads
function settingsHtml(c, p) {
  const d = c.draft, groups = [...new Set(c.job.logs.map((l) => l.group))], pick = (id, list, value) => `<select id="${id}">${list.map(([v, t, off]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''} ${off ? 'disabled' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const on = (q) => p.databases.find((x) => x.id === q.databaseId)?.name || 'no connection', input = (id, v, hint) => `<input type="text" id="${id}" value="${esc(v)}" placeholder="${esc(hint)}" spellcheck="false"/>`;
  const found = !c.job.logs.length || c.log.state === 'reading' ? 'A regular expression. Its first group is the id.' : d.error ? `<span class="error-text">${esc(d.error)}</span>` : !d.idPattern.trim() ? 'A regular expression. Its first group is the id.' : d.count ? `Found in the last log: ${d.found.map((x) => `<span class="mono">${esc(x)}</span>`).join(', ')}${d.count > d.found.length ? ` and ${plural(d.count - d.found.length, 'other')}` : ''}.` : 'Nothing in the last log fits this.';
  const row = (label, id, field, hint = '') => `<div class="jc-field"><label for="${id}">${label}</label><div>${field}${hint ? `<p class="hint">${hint}</p>` : ''}</div></div>`;
  const t = d.build, asBuild = d.findBy === 'build', made = t?.build;
  const tried = !t ? '' : t.state === 'reading' ? '<p class="jc-box jc-row hint" role="status">Asking GitLab…</p>' : t.error ? `<p class="jc-box jc-row error-text">${esc(ended(t.error))}</p>`
    : `<p class="jc-box jc-row"><span><b class="gl-success">✓ Found</b> <span class="mono">${esc(imageName(c.job.images[0]))}</span> is build ${esc(made.number)} of ${esc(when(made.created))}, commit <span class="mono">${esc(made.sha.slice(0, 7))}</span> on ${esc(made.ref)}.</span></p>`;
  const remote = asBuild && t?.path ? `Its remote is ${esc(t.path)} on ${esc(t.url.replace(/^https?:\/\//, ''))}, which you are connected to.` : '';
  const numbers = !asBuild ? '' : row('Which number', 'jc-buildKind', pick('jc-buildKind', BUILD_KINDS, d.buildKind), 'A small number that goes up by one is usually the pipeline number in the project.') + row('Where it is in the tag', 'jc-buildPattern', input('jc-buildPattern', d.buildPattern, 'e.g. build-(\\d+)'), 'A regular expression whose first group is the number. Leave it empty to take the last number in the tag.') + tried;
  return `<div class="page-head jc-title"><h3>What it reads for ${esc(c.key)}</h3></div><p class="hint">Kept for this job name. Anything left empty is skipped, and the page says so. Works without a project too.</p>
    ${row('Log', '', groups.length ? `${esc(groups.join(', '))}, every attempt` : 'None', 'Comes from the job itself.')}
    ${row('Record ids in the log', 'jc-idPattern', input('jc-idPattern', d.idPattern, 'e.g. order=(\\d+)'), found)}
    ${row('Query for the rows', 'jc-queryId', pick('jc-queryId', [['', 'None'], ...p.queries.map((q) => [q.id, usable(q) ? `${q.name}, on ${on(q)}` : `${q.name} (doesn't use {{${RECORD_VAR}}})`, !usable(q)])], d.queryId), `One of your saved queries that finds a record by <span class="mono">{{${RECORD_VAR}}}</span>. The connection is read only.${p.queries.some(usable) ? '' : ' <button class="link-btn" data-action="open-database">Make one on the Database page</button>'}`)}
    ${row('When a row changed', 'jc-changed', input('jc-changed', d.changed, 'e.g. updated_at'), 'The column of that query that says so.')}
    ${row('Code folder', 'jc-folder-path', `<div class="ai-row jc-pick">${input('jc-folder-path', d.folder, 'A git repository on this computer')}${btn('jc-folder', 'Choose…')}</div>`, remote)}
    ${row('Find the commit by', 'jc-findBy', pick('jc-findBy', FIND_BY, d.findBy), 'By time is a guess, because it can\'t see what was deployed, so nothing is then called likely. AWS keeps finished jobs for about a week: if none passed in that time, it goes by time too.')}
    ${numbers}
    <div class="ai-row">${btn('jc-settings-save', 'Save and read again', '', { cls: 'btn-primary' })}${btn(c.only ? 'jb-back' : 'jc-settings', 'Cancel')}</div>`;
}

export function jobCausePageHtml() {
  const p = currentPlace(), c = causeOf(p.id);
  if (!c) return `<div class="page-head"><h3>Why a job failed</h3></div><p class="hint">Open a failed job on the AWS Batch page and press Find the cause.</p><p>${btn('open-aws', 'AWS Batch', '', { cls: 'btn-primary' })}</p>`;
  if (c.draft) return `<div class="jc-page jc-settings">${settingsHtml(c, p)}</div>`;
  const parts = [errorsHtml(c), rowsHtml(c, p), commitsHtml(c)];
  if (sameImage(c)) parts.reverse(); // the code can be ruled out, so the data comes before the errors
  return `<div class="jc-page">${headHtml(c)}${claudeHtml(c)}${parts.join('')}</div>`;
}
