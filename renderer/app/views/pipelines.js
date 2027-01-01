// A pipeline on the Tasks page: its steps with their settings, the last run, and earlier ones (actions/pipelines.js).
import { pinButton, limitsHint } from '../retention.js';
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S, currentPlace, GENERAL } from '../store.js';
import { OPS, needsValue } from '../database.js';
import { awsState } from '../aws.js';
import { showing } from '../groups.js';
import { checkHtml } from './preflight.js';
import { closeHtml } from './jobschedules.js';
import { DOES, KINDS, STATE_WORDS, stateWord, stepName, stepWhat, stepProblem, isWatch, duration, lastRun, selectedPipeline } from '../pipelines.js';
import { logEntriesHtml } from '../../shared/logview.js';
import { reachButton, runNetHtml } from './reach.js';
import { lookIn } from '../reach.js';
import { totalsFieldsHtml } from './totals.js';
import { keepingPlace } from './keep.js';
import { GROUPS, summaryOf } from '../pipelinecompare.js';
import { shownTag, tagBarHtml, tagFieldsHtml, tagsHtml } from './runnables.js';

const P = () => S.pipelines;
const MARK = { waiting: '○', running: '●', watching: '●', passed: '✓', failed: '✗', stopped: '■', skipped: '–', interrupted: '■' };
const CLASS = { running: 'going', watching: 'going', passed: 'ready', failed: 'failed' };
const chip = (state, text, warn = false) => `<span class="task-state ${warn ? 'starting' : CLASS[state] || 'stopped'}">${warn ? '⚠' : MARK[state]} ${esc(text)}</span>`;
const warned = (r) => r.state === 'passed' && !!(r.warn || r.warnings);

// ---- in the list
const listChip = (pl) => {
  const r = lastRun(pl.id); if (!r) return chip('waiting', 'not run');
  const at = r.steps.findIndex((s) => s.state === 'running');
  return r.state === 'running' ? chip('running', at < 0 ? 'running' : `step ${at + 1} of ${r.steps.length}`) : chip(r.state, stateWord(r), warned(r));
};
const rowButton = (pl) => { const on = lastRun(pl.id)?.state === 'running'; return `<button class="row-btn" data-action="${on ? 'pipeline-stop' : 'pipeline-run'}" data-id="${esc(pl.id)}" title="${on ? 'Stop' : 'Run'}">${icon(on ? 'stop' : 'play', { size: 12 })}</button>`; };
const rowEnd = (pl) => `<span class="pl-chip" data-pl-chip="${esc(pl.id)}">${listChip(pl)}${rowButton(pl)}</span>`;
const rowsHtml = (p) => p.pipelines.filter((pl) => !shownTag(p) || pl.tags.includes(shownTag(p))).map((pl) => `<div class="sidebar-item tagged-item${S.tasks.id === pl.id ? ' active' : ''}" data-action="pipeline-select" data-id="${esc(pl.id)}"><span class="item-name" data-pl-name="${esc(pl.id)}" title="${esc(pl.label || pl.name)}">${esc(pl.name)}</span>${rowEnd(pl)}${tagsHtml(pl)}</div>`).join('');
export const pipelineListHtml = (p) => { const rows = rowsHtml(p); return rows && `<h4 class="section-title pl-list-title">Pipelines</h4>${rows}`; };
// The sidebar's Pipelines view (activity.js)
export const pipelinesSideHtml = () => `${tagBarHtml(currentPlace())}${rowsHtml(currentPlace()) || (shownTag(currentPlace()) && '<p class="hint pad-8">No pipeline has this tag.</p>') || '<p class="hint pad-8">No pipelines yet. A pipeline runs scripts, tests, queries and log checks one after another.</p>'}
  <div class="list-buttons"><button class="btn-ghost small" data-action="pipeline-new">+ Pipeline</button><button class="btn-ghost small" data-action="pipeline-import" title="Make a pipeline from .sh files you have">Import scripts…</button></div>`;
// Only the words of the rows that are on screen: a run says something often, and a redraw would take a click with it.
export function refreshChips() {
  for (const el of document.querySelectorAll('[data-pl-chip]')) {
    const pl = currentPlace().pipelines.find((x) => x.id === el.dataset.plChip), html = pl && rowEnd(pl).replace(/^<span[^>]*>|<\/span>$/g, '');
    if (html && el.dataset.now !== html) { el.dataset.now = html; el.innerHTML = html; }
  }
}

// ---- its steps
// What a script takes, from its text (main/pipelines.js scanScript)
export function takesText(scan) {
  if (!scan) return '';
  const some = (l) => (l.length > 12 ? `${l.slice(0, 12).join(', ')} and ${l.length - 12} more` : l.join(', '));
  const does = (scan.does || []).map((d) => DOES[d]).join(' and ');
  return [does && `It ${does}.`, scan.real && `Going by its name, ${scan.real} is what makes it run for real.`, !scan.real && scan.dry && `Going by its name, ${scan.dry} makes it a dry run.`, scan.choices.length && `First word: ${scan.choices.join(' or ')}.`, scan.options.length && `Arguments it knows: ${some(scan.options.map((o) => o.name))}.`, scan.env.length && `Variables it reads: ${some(scan.env)}.`, scan.writes?.length && `It has SQL that changes data (${scan.writes.join(', ')}).`].filter(Boolean).join(' ');
}
function settings(p, s, steps) {
  const id = (key) => `pls-${esc(s.id)}-${key}`;
  const row = (key, label, html) => `<div class="spec-row"><label class="hint net-label" ${key ? `for="${id(key)}"` : ''}>${label}</label>${html}</div>`;
  const input = (key, ph, cls = 'grow') => `<input type="text" id="${id(key)}" value="${esc(s[key])}" placeholder="${esc(ph)}" spellcheck="false" class="${cls}"/>`;
  const field = (key, label, ph, more = '', cls) => row(key, label, input(key, ph, cls) + more);
  const options = (list, now) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const select = (key, list, cls = '') => `<select id="${id(key)}" class="${cls}">${options(list, s[key])}</select>`;
  // A list to choose from: with a first line while nothing is chosen, or when what was chosen is gone
  const choose = (key, list, none) => select(key, [...(s[key] && !list.some((x) => x.id === s[key]) ? [[s[key], '(deleted: choose another)']] : []), ['', none], ...list.map((x) => [x.id, x.name])]);
  const button = (action, label, title = '') => `<button class="btn-ghost small" data-action="${action}" data-id="${esc(s.id)}" ${title ? `title="${esc(title)}"` : ''}>${label}</button>`;
  const radio = (key, v, label) => `<label class="mr-10"><input type="radio" name="${id(key)}" data-field="${id(key)}" value="${v}" ${s[key] === v ? 'checked' : ''}/> ${label}</label>`;
  const check = (key, label) => `<label class="mr-10"><input type="checkbox" id="${id(key)}" ${s[key] ? 'checked' : ''}/> ${label}</label>`;
  const cwd = () => field('cwd', 'Folder', p.id === GENERAL && !p.codeFolder ? 'full path (empty = your home folder)' : 'relative to the code folder, or absolute (empty = code folder)');
  const listed = () => row('', '', check('onlyListed', 'Can reach only the addresses on the list'));
  const later = steps.slice(steps.indexOf(s) + 1);
  const body = {
    script: () => {
      const shells = P().shells;
      return `${field('file', 'Script', p.codeFolder ? 'scripts/load-data.sh  (relative to the code folder, or a full path)' : 'full path of a .sh file', button('pl-browse', 'Browse…'), 'grow mono')}
        ${field('args', 'Arguments', '--count 50 {{orderDate}}', '', 'grow mono')}
        <p class="hint pl-note" id="pl-takes-${esc(s.id)}">${esc(takesText(P().scans.get(`${p.codeFolder}|${s.file}`)))}</p>
        ${row('databaseId', 'Database', choose('databaseId', p.databases, 'None'))}
        ${s.databaseId ? '<p class="hint pl-note">The script gets it as DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD and the PG… variables of psql, which starts read-only. A script that tries to change data is ended there.</p>' : ''}
        ${row('env', 'Variables', `<textarea id="${id('env')}" rows="${Math.min(8, Math.max(2, s.env.split('\n').length))}" placeholder="API_URL={{baseUrl}}&#10;REPORT_DIR=reports" spellcheck="false" class="grow mono">${esc(s.env)}</textarea>`)}
        ${field('ask', 'Ask for', 'DB_PASSWORD  (variables you type each time it runs; never saved)', '', 'grow mono')}${cwd()}
        ${row('shell', 'Run with', shells && !shells.length ? '<span class="warn-text">Git Bash wasn\'t found. It runs .sh files on Windows and comes with Git for Windows.</span>' : select('shell', [['', shells ? `${shells[0].label} (found on this computer)` : 'bash'], ...(shells || []).slice(1).map((x) => [x.id, x.label])]))}${listed()}
        <div class="spec-row"><span class="hint net-label">Before it runs</span>${check('confirm', 'Ask me first')}</div>
        <div class="spec-row"><span class="hint net-label">Dry run</span><label class="hint" for="${id('realArg')}">without</label>${input('realArg', '--yes', 'grow mono')}</div>
        <div class="spec-row"><span class="net-label"></span><label class="hint" for="${id('dryArg')}">or with</label>${input('dryArg', '--dry-run', 'grow mono')}</div>
        <p class="hint pl-note">When it asks, its dry run comes first and shows what it would do, if the script knows that argument. A script that starts or stops work in AWS always asks, and schedules and Claude can't run one that asks.</p>
        ${P().more.has(s.id) || s.warnCodes || s.failOn || s.mustSay || s.totals.length ? `${row('warnCodes', 'Exit codes', `${input('warnCodes', '1', 'pl-short')}<span class="hint">pass with a warning, besides 0</span>`)}
        ${field('failOn', 'Fails if it says', 'OutOfMemoryError, /timed? out/i', '', 'grow mono')}${field('mustSay', 'Has to say', 'Import finished', '', 'grow mono')}${totalsFieldsHtml(s, lastRun(S.tasks.id)?.steps.find((x) => x.id === s.id)?.lines)}` : `<p class="pl-note">${button('pl-more', 'More checks…', 'Exit codes that are warnings, what its output must or must not have, and limits for its totals')}</p>`}
        <p class="hint pl-note">Passes with exit code 0. Lines such as "PASS: …", "WARN: …" and "FAIL: …" are counted, and warnings show in the result.</p>`;
    },
    tests: () => `${field('command', 'Command', './mvnw test', button('pl-detect', 'Detect…', 'Suggest a command from the folder'), 'grow mono')}${cwd()}${listed()}<p class="hint pl-note">Passes when the command ends with exit code 0.</p>`,
    requests: () => `${row('folder', 'Requests', choose('folder', p.folders, 'All requests of the project'))}<p class="hint pl-note">Sent in order with the active environment. Passes when every request passes its own tests, or answers below 400 when it has none.</p>`,
    db: () => `${row('queryId', 'Query', choose('queryId', p.queries, 'Choose a saved query') + (p.queries.some((q) => q.id === s.queryId) ? `<button class="btn-ghost small" data-action="db-select" data-kind="query" data-id="${esc(s.queryId)}">Open query</button>` : `<button class="btn-ghost small" data-action="db-new" data-kind="query">New query</button>`))}
      ${row('databaseId', 'Database', choose('databaseId', p.databases, `The query's own${(() => { const d = p.databases.find((x) => x.id === p.queries.find((q) => q.id === s.queryId)?.databaseId); return d ? `: ${d.name}` : ''; })()}`))}
      ${row('op', 'Passes when', `${select('op', OPS.map(([v, l]) => [v, v === 'show' ? 'it runs (show its rows)' : v === 'noRows' ? 'it finds no rows' : `the value ${l}`]), 'pl-short')}${needsValue(s.op) ? `${input('value', s.op === 'oneOf' ? 'A, B' : '0', 'pl-short')}<label class="hint" for="${id('column')}">in column</label>${input('column', 'the first one', 'grow')}` : ''}`)}
      <p class="hint pl-note">The database is only read, never changed.</p>`,
    compare: () => { const queries = s.of === 'queries'; return `<div class="spec-row wrap"><span class="hint net-label">Compare</span>${radio('of', 'tables', 'Two tables')}${radio('of', 'queries', 'Two saved queries')}</div>
      ${row('databaseId', 'Database', choose('databaseId', p.databases, queries ? 'The first query\'s own' : 'Choose a connection'))}
      ${queries ? row('queryId', 'Queries', `${choose('queryId', p.queries, 'Choose a query')}<label class="hint" for="${id('otherId')}">with</label>${choose('otherId', p.queries, 'Choose a query')}`)
        : row('left', 'Tables', `${input('left', 'orders', 'grow mono')}<label class="hint" for="${id('right')}">with</label>${input('right', 'new_orders, or schema.table', 'grow mono')}`)}
      ${field('keys', 'Match rows by', 'order_id  (columns that tell rows apart, with commas between)', '', 'grow mono')}
      ${queries ? '' : field('where', 'Only rows where', 'order_id in ({{orderIds}})', '', 'grow mono')}
      ${field('ignore', 'Leave out', 'updated_at, updated_by  (columns that may differ)', '', 'grow mono')}
      ${row('rows', 'Rows expected', `${input('rows', 'any', 'pl-short')}<span class="hint">in each (empty = any number, but not none)</span>`)}
      <p class="hint pl-note">Passes when both have the same rows and values. The database is only read, never changed.</p>`; },
    logs: () => `${row('sourceId', 'Log', choose('sourceId', [...p.tasks.map((t) => ({ id: t.id, name: `${t.name} (task)` })), ...p.logSources], 'Choose a task or a log source'))}
      <div class="spec-row wrap"><span class="hint net-label">What to do</span>${radio('mode', 'watch', 'Fail if a line has an error while later steps run')}${radio('mode', 'wait', 'Wait for a line, then go on')}</div>
      ${s.mode === 'watch' ? `<div class="spec-row"><span class="hint net-label">Lines</span>${check('levels', 'ERROR and FATAL')}<label class="hint" for="${id('patterns')}">and lines with</label>${input('patterns', 'Timeout, /payment .* failed/i', 'grow mono')}</div>
        ${row('until', 'Until', select('until', [['', 'The end of the pipeline'], ...later.map((x) => [x.id, `Step ${steps.indexOf(x) + 1}, ${stepName(p, x)}, is over`])]))}`
        : `${field('text', 'Line with', 'Export finished, or /Export \\w+ finished/', '', 'grow mono')}${row('since', 'Look at', select('since', [['run', 'Lines since the pipeline started'], ['step', 'Only lines since this step started']]))}`}`,
    task: () => `${row('taskId', 'Task', choose('taskId', p.tasks, 'Choose a task'))}
      ${row('wait', 'Go on when', select('wait', [['ready', 'it is ready (a service)'], ['end', 'it has ended with exit code 0 (a job)']]))}
      ${s.wait === 'ready' ? `<div class="spec-row"><span class="net-label"></span>${check('stopAfter', 'Stop it when the pipeline ends, if this step started it')}</div>` : ''}`,
    batch: () => `${row('queue', 'Job queue', `<input type="text" id="${id('queue')}" list="${id('queues')}" value="${esc(s.queue)}" placeholder="${esc(p.aws.queue ? `${p.aws.queue}  (the AWS Batch page's)` : 'nightly-jobs')}" spellcheck="false" class="grow mono"/><datalist id="${id('queues')}">${(awsState(p.id).queues || []).map((q) => `<option value="${esc(q.name)}"></option>`).join('')}</datalist>`)}
      ${field('jobName', 'Job name', 'orders-export  (what it begins with)', button('open-aws', 'AWS Batch…', 'Sign in, and see the jobs'), 'grow mono')}
      <p class="hint pl-note">You start the job in AWS: the app only reads. This step waits for one started since the pipeline began, follows its log, and passes when it has succeeded. When this is the first step to run, a job that is already going counts too.</p>`,
    preflight: () => `${row('preflightId', 'Check', choose('preflightId', p.preflights, 'Choose a preflight check') + (p.preflights.some((f) => f.id === s.preflightId) ? `<button class="btn-ghost small" data-action="db-select" data-kind="preflight" data-id="${esc(s.preflightId)}">Open the check</button>` : '<button class="btn-ghost small" data-action="db-new" data-kind="preflight">New check</button>'))}
      <p class="hint pl-note">Put it before the step that starts the job. A rule that blocks fails the step, and nobody is asked to override it here; a warning is shown and the pipeline goes on. The database and AWS are only read.</p>`,
  }[s.kind]();
  return `<div class="pl-settings">${field('name', 'Name', stepName(p, s))}${body}
    ${row('onFail', 'If it fails', select('onFail', [['stop', 'Stop the pipeline'], ['go', 'Go on, and count the run as failed']]))}
    ${isWatch(s) ? '' : `<div class="spec-row"><label class="hint net-label" for="${id('timeoutSec')}">Time limit</label><input type="number" min="0" id="${id('timeoutSec')}" value="${esc(s.timeoutSec)}" class="pl-short"/><span class="hint">seconds (0 = none)</span></div>`}</div>`;
}

function stepsHtml(p, pl) {
  const live = (s) => pl.steps.filter((x) => !x.off || x === s || x.id === s.until);
  return `<div class="pl-steps">${pl.steps.map((s, i) => {
    const open = P().open.has(s.id), problem = s.off ? '' : stepProblem(p, s, live(s));
    return `<section class="pl-step${open ? ' open' : ''}${s.off ? ' off' : ''}" data-step="${esc(s.id)}"><div class="pl-head">
      <span class="pl-grip" draggable="true" data-id="${esc(s.id)}" title="Drag to change the order" aria-hidden="true">⋮⋮</span><button class="pl-toggle" data-action="pl-open" data-id="${esc(s.id)}" aria-expanded="${open}">
      <span class="pl-n">${i + 1}</span>${icon(KINDS[s.kind].icon, { size: 15 })}<span class="pl-kind">${KINDS[s.kind].label}</span><b class="pl-step-name">${esc(stepName(p, s))}</b><span class="pl-what">${esc(stepWhat(p, s))}</span></button>
      ${problem ? `<span class="warn-text pl-problem" title="${esc(problem)}">⚠ ${esc(problem)}</span>` : ''}<span class="pl-pill">${s.off ? 'off' : `if it fails: ${s.onFail === 'go' ? 'go on' : 'stop'}`}</span>
      <button class="row-btn" data-action="pl-menu" data-id="${esc(s.id)}" title="More" aria-label="More for step ${i + 1}">${icon('more', { size: 14 })}</button></div>${open ? settings(p, s, pl.steps) : ''}</section>`;
  }).join('')}</div>
    <div class="spec-row mt-8"><button class="btn-ghost small" data-action="pl-add">+ Step</button><span class="hint">${pl.steps.length > 1 ? 'Drag steps to change their order.' : pl.steps.length ? '' : 'Steps run one after another. Each can stop the pipeline when it fails.'}</span></div>`;
}

// ---- a run
export const runShown = () => P().earlier || lastRun(S.tasks.id);
// The step whose output shows: the one picked, else the one that failed, else the one running or the last that did something
function pickOf(r) {
  if (P().pick != null && r.steps[P().pick]) return P().pick;
  const failed = r.steps.findIndex((s) => s.state === 'failed'), now = r.steps.findIndex((s) => s.state === 'running');
  return now >= 0 ? now : failed >= 0 ? failed : Math.max(0, r.steps.findLastIndex((s) => s.state !== 'skipped' && s.state !== 'waiting'));
}
function resultText(s) {
  if (s.state === 'running') { const sec = Math.floor((Date.now() - s.startedAt) / 1000); return s.ask ? s.now : `${s.now || 'running'}, ${sec < 60 ? `${sec} s` : duration(sec * 1000)}`; }
  if (s.state === 'watching') return 'watching, no errors';
  return ['passed', 'failed'].includes(s.state) && s.message ? s.message : stateWord(s);
}
const runStepsHtml = (r) => `<div class="pl-steps">${r.steps.map((s, i) => `<button class="pl-step pl-ran${i === pickOf(r) ? ' picked' : ''}" data-action="pipeline-pick" data-i="${i}" aria-pressed="${i === pickOf(r)}">
  <span class="pl-n">${i + 1}</span>${icon(KINDS[s.kind].icon, { size: 15 })}<span class="pl-kind">${KINDS[s.kind].label}</span><b class="pl-step-name">${esc(s.name)}</b><span class="pl-what">${esc(s.what || '')}</span>${s.net ? '<span class="pl-pill">only the list</span>' : ''}
  ${s.ms != null && s.state !== 'skipped' ? `<span class="hint pl-ms">${duration(s.ms)}</span>` : ''}<span class="pl-result" title="${esc(resultText(s))}">${chip(s.state, resultText(s), warned(s))}</span></button>`).join('')}</div>`;

// The question of a step that runs only after a yes, above what its dry run said
function askHtml(s) {
  const a = s.ask; if (!a) return '';
  return `<div class="pl-ask"><p><b>Run it for real?</b> ${esc(a.why)}.</p><pre class="log-view small">${esc(a.command)}</pre>
    ${a.job ? `<p class="warn-text">The run before this one submitted the AWS Batch job ${esc(a.job)}. Check that it is over, or two may run at once. <button class="link-btn" data-action="pipeline-job" data-id="${esc(a.job)}">Open the job</button></p>` : ''}
    ${a.close === undefined ? '' : closeHtml(a.close)}
    <p class="hint">${a.dry ? `Below is what its dry run said${a.code ? `, ending with exit code ${esc(a.code)}, which is usual for some` : ''}.` : 'It isn\'t sure to have a dry run, so nothing was run yet and only its command is shown.'}</p>
    <div class="spec-row"><button class="btn-primary small" data-action="pipeline-yes">Run it for real</button><button class="btn-ghost small" data-action="pipeline-stop">Stop the pipeline</button></div></div>`;
}
// Where a step of a run looks for its settings, as far as it is still known
function folderOf(s) {
  const p = currentPlace(), cwd = selectedPipeline()?.steps.find((x) => x.id === s.id)?.cwd || '';
  return lookIn(p, /^([/\\]|[A-Za-z]:)/.test(cwd) ? cwd : '');
}
function outHtml(r) {
  const s = r.steps[pickOf(r)]; if (!s) return '';
  const t = s.table, cell = (v) => (v === null ? '<span class="hint">NULL</span>' : esc(v));
  const said = !s.check && s.message && s.state !== 'skipped' && s.message !== STATE_WORDS[s.state] ? `<div class="pl-said${s.state === 'failed' ? ' failed' : ''}">${esc(s.message)}</div>` : '';
  const rows = t?.columns ? `<div class="pl-table"><table class="run-table"><thead><tr>${t.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((x) => `<tr>${x.map((v) => `<td class="mono">${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>${t.more ? '<p class="hint">Only the first rows are shown.</p>' : ''}</div>` : '';
  const log = s.check ? checkHtml(s.check) : t ? `<pre class="log-view small">${esc(t.sql)}</pre>${rows}` : s.lines?.length || ['running', 'watching'].includes(s.state) ? `<div class="log-view" data-scroll="pl-log">${logEntriesHtml(s.lines || [])}</div>` : '<p class="hint">This step has no output.</p>';
  const p = currentPlace(), set = selectedPipeline()?.steps.find((x) => x.id === s.id), own = set && (set.kind === 'logs' ? set.sourceId : set.kind === 'task' && set.taskId);
  const open = own && [...p.tasks, ...p.logSources].some((x) => x.id === own) ? `<span class="grow"></span><button class="btn-ghost small" data-action="task-select" data-id="${esc(own)}" title="The whole log">Open its log</button>`
    : set?.kind === 'preflight' && p.preflights.some((x) => x.id === set.preflightId) ? `<span class="grow"></span><button class="btn-ghost small" data-action="db-select" data-kind="preflight" data-id="${esc(set.preflightId)}">Open the check</button>` : s.job ? `<span class="grow"></span><button class="btn-ghost small" data-action="pipeline-job" data-id="${esc(s.job)}" title="On the AWS Batch page">Open the job</button>` : '';
  return `${runNetHtml(p, r, folderOf)}<div class="spec-row"><b>${esc(s.name)}</b><span class="hint">${esc(t ? `${t.connection}, read only` : s.what || '')}</span>${open}</div>${said}${askHtml(s)}${log}`;
}
const runInfo = (r) => `started ${new Date(r.startedAt).toLocaleString()}, ${r.endedAt ? `took ${duration(r.endedAt - r.startedAt)}` : r.state === 'running' ? duration(Date.now() - r.startedAt) : 'and was cut short'}`;

// What a running pipeline changes on screen, a few times a second. The log keeps its place, or follows when it is at its end.
export function refreshRun() {
  const box = document.getElementById('pl-run'), r = runShown(); if (!box || !r || !showing('tasks')) return;
  const end = (el) => !el || el.scrollHeight - el.scrollTop - el.clientHeight < 30, was = end(box.querySelector('[data-scroll]'));
  const put = (id, html) => { const el = document.getElementById(id); if (el && el.dataset.now !== html) { el.dataset.now = html; el.innerHTML = html; } };
  put('pl-info', esc(runInfo(r)));
  keepingPlace(box, () => { put('pl-run-steps', runStepsHtml(r)); put('pl-out', outHtml(r)); });
  const log = box.querySelector('[data-scroll]'); if (log && was) log.scrollTop = log.scrollHeight;
}
// ---- against an earlier run
const when = (r) => new Date(r.startedAt).toLocaleString();
const cmpOf = (r) => (r && P().cmp?.for === r.id ? P().cmp : null);
function compareLineHtml(r) {
  const c = cmpOf(r); if (!c || (!c.result && !c.error)) return '';
  if (c.error) return `<p class="hint">It couldn't be compared with the run before: ${esc(c.error)}</p>`;
  return `<div class="spec-row pl-since"><span class="grow">Since ${esc(when(c.result.before))}: ${summaryOf(c.result).parts.map((x) => (x.state ? `<span class="task-state ${x.state === 'failed' ? 'failed' : 'starting'}">${esc(x.text)}</span>` : esc(x.text))).join(', ')}</span><button class="btn-ghost small" data-action="pipeline-compare">Compare…</button></div>`;
}
const SHOWN_ROWS = 200;
function compareHtml(r) {
  const c = cmpOf(r), back = `<button class="btn-ghost small" data-action="pipeline-compare">${icon('back')} This run</button>`;
  const pick = `<label class="hint" for="pl-compare">Compared with</label><select id="pl-compare">${c.runs.map((x) => `<option value="${esc(x.id)}" ${x.id === c.other ? 'selected' : ''}>${esc(`${when(x)}, ${stateWord(x)}`)}${x === c.runs[0] ? ' (the run before)' : ''}</option>`).join('')}</select>`;
  const head = `<div class="spec-row wrap">${back}${pick}</div>`;
  if (!c.result) return `${head}<p class="hint pad-8">${c.error ? esc(c.error) : 'Reading…'}</p>`;
  const side = (state, word, text) => `<td><span class="task-state ${{ passed: 'ready', warned: 'starting', failed: 'failed' }[state] || 'stopped'}">${esc(word)}</span>${text ? `<div class="hint pl-cmp-text">${esc(text)}</div>` : ''}</td>`;
  const step = (x) => `<td>${x.n ? `<span class="pl-n">${x.n}</span> ` : ''}${esc(x.step)}</td>`;
  const group = ([g, title]) => {
    const l = c.result.rows.filter((x) => x.group === g); if (!l.length) return '';
    return `<h4 class="section-title mt-8">${title} (${l.length})</h4><table class="run-table pl-cmp"><thead><tr><th>Step</th><th>Check</th><th>Before</th><th>Now</th></tr></thead><tbody>${l.slice(0, SHOWN_ROWS).map((x) => `<tr>${step(x)}<td>${x.check ? esc(x.check) : '<span class="hint">the step itself</span>'}</td>${side(x.was, x.wasWord, x.wasText)}${side(x.is, x.isWord, x.isText)}</tr>`).join('')}</tbody></table>${l.length > SHOWN_ROWS ? `<p class="hint">${l.length - SHOWN_ROWS} more are in the report.</p>` : ''}`;
  };
  const s = summaryOf(c.result);
  return `${head}<div class="pl-cmp-all" data-scroll="pl-cmp"><p>${esc(s.text[0].toUpperCase() + s.text.slice(1))}.</p>${c.result.notes.map((n) => `<p class="warn-text">${esc(n)}</p>`).join('')}${GROUPS.map(group).join('')}
    <h4 class="section-title mt-8">All steps</h4><table class="run-table pl-cmp"><thead><tr><th>Step</th><th></th><th>Before</th><th>Now</th></tr></thead><tbody>${c.result.steps.map((x) => `<tr>${step(x)}<td class="hint">${KINDS[x.kind].label}</td>${side(x.was, x.wasWord, duration(x.wasMs))}${side(x.is, x.isWord, duration(x.isMs))}</tr>`).join('')}</tbody></table></div>`;
}

const runHtml = (r, note) => (!r ? `<p class="hint pad-8">${note}</p>` : cmpOf(r)?.open ? compareHtml(r) : `${compareLineHtml(r)}<div id="pl-run"><div id="pl-run-steps">${runStepsHtml(r)}</div><div id="pl-out">${outHtml(r)}</div></div>`);

function earlierHtml(pl) {
  const l = P().list; if (l?.for !== pl.id) return '<p class="hint pad-8">Reading…</p>';
  if (!l.runs.length) return '<p class="hint pad-8">No runs yet.</p>';
  return `<table class="run-table"><thead><tr><th>Started</th><th>Took</th><th>Result</th><th></th></tr></thead><tbody>${l.runs.map((r) => `<tr><td><button class="link-btn" data-action="pipeline-earlier-open" data-id="${esc(r.id)}">${esc(new Date(r.startedAt).toLocaleString())}</button></td>
    <td>${r.endedAt ? duration(r.endedAt - r.startedAt) : ''}</td><td>${chip(r.state, r.state === 'failed' && r.failed ? `failed at step ${r.failed} of ${r.count}` : stateWord(r), warned(r))}</td><td>${pinButton('pipelines', r.id)}</td></tr>`).join('')}</tbody></table>
    ${limitsHint('pipelines', 30)}<p class="hint">Runs are kept on this computer, without the rows of database steps. Known secrets are removed.</p>`;
}

export function pipelineHtml(p) {
  const pl = selectedPipeline(), r = lastRun(pl.id), on = r?.state === 'running', { tab, earlier } = P(), shown = tab === 'run' ? r : tab === 'earlier' ? earlier : null;
  const button = (action, label, cls = 'btn-ghost', more = '') => `<button class="${cls} small" data-action="${action}" ${more}>${label}</button>`;
  const failedAt = !on && tab === 'run' && r ? r.steps.findIndex((s) => s.state === 'failed') : -1, still = failedAt >= 0 && pl.steps[failedAt]?.id === r.steps[failedAt].id;
  const buttons = on ? button('pipeline-stop', `${icon('stop')} Stop`) : `${button('pipeline-run', `${icon('play')} ${tab === 'run' && r ? 'Run again' : 'Run'}`, 'btn-primary', pl.steps.length ? '' : 'disabled')}
    ${still && failedAt > 0 ? button('pipeline-run', `Run from step ${failedAt + 1}`, 'btn-ghost', `data-from="${failedAt}"`) : button('pipeline-run-from', 'Run from step…', 'btn-ghost', pl.steps.length ? '' : 'disabled')}`;
  const right = tab === 'steps' ? `${button('pipeline-duplicate', 'Duplicate')}${button('pipeline-delete', 'Delete')}` : shown ? `<span class="hint" id="pl-info">${esc(runInfo(shown))}</span>${shown.state === 'running' ? '' : button('pipeline-report', 'Save report…')}` : '';
  const body = tab === 'steps' ? `<div class="spec-row"><label class="hint net-label" for="pl-name">Name</label><input type="text" id="pl-name" value="${esc(pl.name)}" class="grow" spellcheck="false"/></div>${tagFieldsHtml('pl', pl)}${stepsHtml(p, pl)}`
    : tab === 'run' ? runHtml(r, 'It hasn\'t run since the app started. Earlier runs has the ones before.') : earlier ? `<div class="spec-row">${button('pipeline-earlier-close', '← All runs')}${chip(earlier.state, stateWord(earlier), warned(earlier))}</div>${runHtml(earlier)}` : earlierHtml(pl);
  return `<div class="spec-row wrap"><b data-pl-name="${esc(pl.id)}">${esc(pl.name)}</b> ${buttons}<span class="grow"></span>${reachButton()}${right}</div>
    <div class="tabs log-view-tabs">${[['steps', 'Steps'], ['run', 'Last run'], ['earlier', 'Earlier runs']].map(([k, l]) => `<button class="tab${tab === k ? ' active' : ''}" data-action="pipeline-tab" data-tab="${k}">${l}</button>`).join('')}</div>${body}`;
}
