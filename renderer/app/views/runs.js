// Tasks page, Runs tab: a task's recorded runs, one of them with its settings, log and row changes, and a comparison
// with another run (actions/runs.js; main/runs.js keeps them).
import { esc } from '../../shared/html.js';
import { S } from '../store.js';
import { pinButton, limitsHint } from '../retention.js';
import { repeatHtml, repeatRowsHtml } from './repeat.js';
import { foundText } from '../../shared/jobtotals.js';
import { totalsFoundHtml } from './totals.js';
import { icon } from '../../shared/icons.js';
import { logEntriesHtml } from '../../shared/logview.js';
import { comparedSetHtml } from './database.js';
import { logScanHtml } from './logscan.js';

const R = () => S.runs;
export const runWhen = (at) => new Date(at).toLocaleString();
const STATE = { running: ['● running', 'starting'], finished: ['✓ exit 0', 'ready'], failed: ['✗ failed', 'failed'], stopped: ['○ stopped', 'stopped'], interrupted: ['✗ interrupted', 'failed'] };
const plural = (n, what) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;

export function duration(run) {
  if (!run.endedAt) return '';
  const s = Math.max(0, Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

export function runStateHtml(run) {
  const [label, cls] = STATE[run.state] || [run.state, ''];
  return `<span class="task-state ${cls}">${esc(run.problem ? '✗ totals' : run.state === 'failed' && run.exitCode !== null ? `✗ exit ${run.exitCode}` : label)}</span>`;
}

function facts(run) {
  return [duration(run), ...(run.totals || []).map(foundText), run.errors ? plural(run.errors, 'error line') : '', run.setId ? (run.pending ? (run.state === 'running' ? 'snapshot before it saved' : 'saving the snapshot after it…') : run.afterFailed ? '⚠ no snapshot after it' : 'snapshots') : '', run.logFailed ? '⚠ log incomplete' : ''].filter(Boolean).join(' · ');
}

const runRow = (run) => `<div class="rt-row"><div class="db-result run-row grow" data-action="job-run-open" data-id="${esc(run.id)}" data-task="${esc(run.taskId)}" role="button" tabindex="0"><span class="grow">${esc(runWhen(run.startedAt))} <span class="hint">${esc(facts(run))}</span></span>${runStateHtml(run)}</div>${pinButton('runs', run.id)}</div>`;

function settingsHtml(run) {
  const s = run.settings, g = s.git;
  const rows = [['Command', s.command], ['Folder', s.cwd], ['Spring profile', s.profile], ['JVM options', s.jvmOpts], ['JAVA_HOME', s.javaHome], ['Maven settings', s.mavenSettings], ['Local AWS', s.aws],
    ['Code', g && `${g.commit.slice(0, 10)}${g.branch !== 'HEAD' ? ` on ${g.branch}` : ''}${g.changes ? `, with ${plural(g.changes, 'uncommitted file')}` : ''}`], ['Preflight', s.preflight],
    ...Object.entries(s.env).map(([k, v]) => [k, v || '(empty)'])].filter(([, v]) => v);
  return `<details class="task-editor"><summary class="section-title" style="cursor:pointer">Started with</summary>
    ${rows.map(([k, v]) => `<div class="spec-row"><span class="hint net-label">${esc(k)}</span><span class="mono grow run-value">${esc(v)}</span></div>`).join('')}</details>`;
}

// For a snapshot set that pairs two queries: which run was the one the first query is for
const PAIRS = [['forward', 'first query after the first run, against the second query after the second run'], ['reverse', 'first query after the second run, against the second query after the first run'], ['', 'each query with itself']];

function comparisonHtml(c) {
  const name = (r) => `${r.task}, ${runWhen(r.startedAt)}`;
  const settings = c.settings.length ? `<div class="db-table"><table><thead><tr><th></th><th>first</th><th>second</th></tr></thead><tbody>
      ${c.settings.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.first ? esc(x.first) : '<span class="hint">(none)</span>'}</td><td>${x.second ? esc(x.second) : '<span class="hint">(none)</span>'}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="hint">Started the same way, with the same result.</p>';
  return `<div class="db-checked"><p><b>First:</b> ${esc(name(c.first))}<br/><b>Second:</b> ${esc(name(c.second))}</p>
    <h4>Settings and result</h4>${settings}<p class="hint">Hidden secrets aren't compared.</p>
    <h4>Rows after each run</h4>${c.pairs === null || c.pairs === undefined ? '' : `<div class="spec-row wrap"><label class="hint" for="run-pairs">Compare</label><select id="run-pairs">${PAIRS.map(([v, label]) => `<option value="${v}" ${v === c.pairs ? 'selected' : ''}>${label}</option>`).join('')}</select></div>`}${c.rows ? comparedSetHtml(c.rows, { before: 'first', after: 'second', added: 'Only in the second', removed: 'Only in the first' }) : `<p class="warn-text">${esc(c.rowsError)}</p>`}</div>`;
}

export function runLogHtml() {
  const l = R().log;
  if (!l) return '<div class="pad-8 hint">Reading…</div>';
  if (l.error) return `<div class="pad-8 assert-fail">${esc(l.error)}</div>`;
  return logEntriesHtml(l.lines); // already filtered by main/runs.js
}
export function runLogNote() {
  const l = R().log; if (!l || l.error) return '';
  const shown = Math.min(2000, l.matched);
  return `${l.matched < l.entries ? `${l.matched.toLocaleString()} of ` : ''}${l.entries.toLocaleString()} entries${shown < l.matched ? `, the last ${shown.toLocaleString()} shown: filter to see others` : ''}${l.damaged ? ` · ⚠ ${plural(l.damaged, 'part')} couldn't be read` : ''}`;
}

function runHtml(p, run) {
  const st = R(), sum = st.list?.find((x) => x.id === run.id) || run;
  const others = (st.list || []).filter((x) => x.id !== run.id && x.state !== 'running');
  const done = sum.state !== 'running' && !sum.pending;
  return `<div class="spec-row wrap"><button class="btn-ghost small" data-action="job-run-close">${icon('back')} ${st.repeat ? 'All options' : 'All runs'}</button><b>${esc(runWhen(run.startedAt))}</b> ${runStateHtml(sum)} <span class="hint">${esc(facts(sum))}</span><span class="grow"></span>
      ${pinButton('runs', run.id)}<button class="btn-ghost small" data-action="job-run-delete" ${done ? '' : 'disabled'}>Delete</button></div>
    ${run.notes.map((n) => `<p class="warn-text">⚠ ${esc(n)}</p>`).join('')}
    ${run.problem ? `<p class="assert-fail">✗ It ended with exit code 0, but ${esc(run.problem)}.</p>` : ''}${totalsFoundHtml(run.totals)}
    ${settingsHtml(run)}
    <div class="spec-row wrap"><button class="btn-ghost small" data-action="job-run-scan" ${S.scan.busy ? 'disabled' : ''} title="This log's errors, grouped by cause">Errors by cause</button>
      ${run.setId ? `<button class="btn-primary small" data-action="job-run-changes" ${done && sum.after && !st.busy ? '' : 'disabled'}>What changed in the database</button>` : ''}
      ${others.length ? `<label class="hint" for="run-other">Compare with</label><select id="run-other"><option value="">Choose a run…</option>${others.map((x) => `<option value="${esc(x.id)}" ${x.id === st.other ? 'selected' : ''}>${esc(`${x.task}, ${runWhen(x.startedAt)}`)}</option>`).join('')}</select>
        <button class="btn-ghost small" data-action="job-run-compare" ${st.other && done && !st.busy ? '' : 'disabled'}>Compare</button>` : ''}${st.busy ? `<span class="hint">${esc(st.busy)}</span>` : ''}</div>
    ${st.changes ? (st.changes.error ? `<p class="assert-fail">${esc(st.changes.error)}</p>` : comparedSetHtml(st.changes.rows)) : ''}
    ${st.compared ? (st.compared.error ? `<p class="assert-fail">${esc(st.compared.error)}</p>` : comparisonHtml(st.compared)) : ''}
    ${S.scan.for === `run:${run.id}` ? logScanHtml(p, { kind: 'run', id: run.id, taskId: run.taskId }) : ''}
    <div class="log-toolbar"><input type="text" id="run-filter" aria-label="Filter this run's log" placeholder="Filter lines…" value="${esc(st.filter)}" spellcheck="false"/>
      <select id="run-level" aria-label="Level">${['all', 'INFO', 'WARN', 'ERROR'].map((l) => `<option value="${l}" ${st.level === l ? 'selected' : ''}>${l === 'all' ? 'All levels' : l + '+'}</option>`).join('')}</select>
      <span class="hint" id="run-log-note">${esc(runLogNote())}</span></div>
    <div id="run-log" class="log-view">${runLogHtml()}</div>`;
}

export function runsHtml(p, task) {
  const st = R();
  if (st.for !== p.id || !st.list) return st.error ? `<p class="assert-fail">${esc(st.error)}</p>` : '<p class="hint">Reading…</p>';
  if (st.id) return st.run ? runHtml(p, st.run) : `<div class="spec-row"><button class="btn-ghost small" data-action="job-run-close">${icon('back')} All runs</button></div>${st.error ? `<p class="assert-fail">${esc(st.error)}</p>` : '<p class="hint">Reading…</p>'}`;
  if (st.repeat) return repeatHtml(p, task);
  // The runs of a repeat are in its table.
  const mine = st.list.filter((x) => x.taskId === task.id && !task.repeats.some((r) => r.id === x.repeat?.id)), repeats = repeatRowsHtml(task);
  return `<div class="spec-row"><button class="btn-ghost small" data-action="repeat-open" ${task.command ? '' : 'disabled'}>Repeat with different options…</button><span class="hint">Runs this task several times and compares the times, errors and totals.</span></div>
    ${repeats}${mine.length ? `<div class="db-results">${mine.map(runRow).join('')}</div>` : repeats ? '' : `<p class="hint">No recorded runs yet. ${task.record ? 'The next start is recorded.' : 'Turn on <b>Record each run</b> in Settings above, then start the task.'}</p>`}
    ${mine.length || repeats ? limitsHint('runs') : ''}
    <p class="hint">Runs stay on this computer and are left out of exports and backups. Known secrets are removed, but a log can still hold personal data.</p>`;
}
