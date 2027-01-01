// Runs tab: choosing the options a task is repeated with, and the table of what came of it (repeat.js, actions/repeat.js).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { numberText } from '../../shared/jobtotals.js';
import { S } from '../store.js';
import { varyName, optionName, optionWhat, repeatProblem, repeatTable } from '../repeat.js';
import { duration } from '../pipelines.js';
import { runWhen, runStateHtml } from './runs.js';
import { comparedSetHtml } from './database.js';

export const going = { taskId: null, id: null, stop: null }; // the repeat that is going on, one at a time: with option, n, resetting and stopping
export const changedRows = new Map(); // id of a repeat → the starting rows that stopped it, until the app closes
const plural = (n, what) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;
const ran = (r) => Date.parse(r.endedAt) - Date.parse(r.startedAt);
const back = `<button class="btn-ghost small" data-action="repeat-close">${icon('back')} All runs</button>`;

// ---- choosing them

const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
const pick = (list, value, none, label, gone) => `${options([['', none]], value)}${value && !list.some((x) => x.id === value) ? options([[value, gone]], value) : ''}${options(list.map((x) => [x.id, label(x)]), value)}`;
const asInTask = (t, v) => { const now = v.kind === 'env' ? t.env.find((e) => e.on && e.k === v.name)?.v : v.kind === 'profile' ? t.profile : ''; return `as in the task${now ? ` (${now})` : ''}`; };

function setupHtml(p, t) {
  const r = t.repeat, line = (label, id, body) => `<div class="spec-row wrap"><label class="hint rep-label" for="${id}">${label}</label>${body}</div>`;
  const box = (o, v, i) => `<input type="text" id="rep-${esc(o.id)}-${v ? esc(v.id) : 'name'}" data-option="${esc(o.id)}" ${v ? `data-vary="${esc(v.id)}"` : ''} value="${esc(v ? o.values[v.id] || '' : o.name)}" placeholder="${v ? 'as in the task' : esc(optionWhat(r, i) || `Option ${i + 1}`)}" aria-label="${esc(v ? `${varyName(v)}, ${optionName(r, i)}` : `Name of option ${i + 1}`)}" spellcheck="false"${v ? ' class="mono"' : ''}/>`;
  const head = (v) => `<th><span class="rep-vary">${v.kind === 'env' ? `Variable <input type="text" id="rep-name-${esc(v.id)}" data-vary="${esc(v.id)}" value="${esc(v.name)}" placeholder="NAME" aria-label="Name of the variable" class="mono" spellcheck="false"/>` : esc(varyName(v))}
      <button class="row-btn" data-action="repeat-vary-delete" data-id="${esc(v.id)}" title="Don't vary this" aria-label="Don't vary ${esc(varyName(v))}">${icon('close', { size: 12 })}</button></span></th>`;
  return `<div class="spec-row">${back}<b>Repeat with different options</b></div>
    <div class="rep-scroll"><table class="rep-set"><thead><tr><th>Option</th>${r.vary.map(head).join('')}<th></th></tr></thead><tbody>
      ${r.options.map((o, i) => `<tr><td class="rep-name">${box(o, null, i)}</td>${r.vary.map((v) => `<td>${i ? box(o, v, i) : `<span class="hint">${esc(asInTask(t, v))}</span>`}</td>`).join('')}
        <td>${i ? `<button class="row-btn" data-action="repeat-option-delete" data-id="${esc(o.id)}" title="Remove" aria-label="Remove ${esc(optionName(r, i))}">${icon('close', { size: 12 })}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="spec-row wrap"><button class="btn-ghost small" data-action="repeat-option-add">+ Option</button><button class="btn-ghost small" data-action="repeat-vary-add">+ Setting to vary ▾</button><span class="hint">An empty box stays as it is in the task.</span></div>
    <h4 class="section-title rep-head">How to run them</h4>
    ${line('Runs of each', 'rep-times', `<input type="text" id="rep-times" class="rep-number" inputmode="numeric" value="${Number.isNaN(r.times) || r.times === null ? '' : r.times}"/><select id="rep-order" aria-label="Order">${options([['turns', 'Take turns: each option once, then again'], ['blocks', 'All runs of one option, then the next']], r.order)}</select>`)}
    ${line('Before each run', 'rep-reset', `<select id="rep-reset">${pick(p.tasks.filter((x) => x.id !== t.id), r.resetId, 'Nothing', (x) => `Run the task "${x.name}"`, '(deleted task: it can\'t start)')}</select><span class="hint">${r.resetId ? 'must end with exit code 0' : 'if the job changes the rows it reads, choose a task that puts them back'}</span>`)}
    ${line('Starting data', 'rep-snapshots', `<select id="rep-snapshots">${pick(p.dbSnapshots, r.snapshots, 'Not checked', (x) => `Compare with snapshot set "${x.name}"`, '(deleted set: it can\'t start)')}</select><span class="hint">${r.snapshots ? 'stops if the rows aren\'t the same as before the first run' : p.dbSnapshots.length ? 'choose a set to stop when the rows a run starts from have changed' : 'add a snapshot set on the Database page to have it checked'}</span>`)}
    ${line('When a run fails', 'rep-onFail', `<select id="rep-onFail">${options([['go', 'Go on with the next'], ['stop', 'Stop']], r.onFail)}</select><label class="hint" for="rep-limit">stop a run after</label><input type="text" id="rep-limit" class="rep-number" inputmode="numeric" value="${Number.isNaN(r.limitMin) || r.limitMin === null ? '' : r.limitMin}"/><span class="hint">min (0 = no limit)</span>`)}
    <div id="rep-start">${startHtml(p, t)}</div>`;
}

// The button and what is still missing; redrawn while someone types
export function startHtml(p, t) {
  const r = t.repeat, why = repeatProblem(p, t, r), n = r.options.length * r.times;
  const last = (S.runs.list || []).find((x) => x.taskId === t.id && x.state === 'finished' && !x.repeat?.option);
  return `<div class="spec-row wrap"><button class="btn-primary small" data-action="repeat-start" ${why ? 'disabled' : ''}>${icon('play')} ${why ? 'Start' : `Start ${n} runs`}</button>
    <span class="${why ? 'warn-text' : 'hint'}">${esc(why || `one after another${last ? `, about ${duration(ran(last) * n)} going by the last run (${duration(ran(last))})` : ''}`)}</span></div>`;
}

// ---- what came of it

const clock = (ms) => { const s = Math.round(ms / 1000); return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const range = ({ min, max }) => (max >= 60000 ? `${clock(min)} to ${clock(max)}` : `${(min / 1000).toFixed(1)} to ${(max / 1000).toFixed(1)} s`);
const between = (x, f = numberText) => (x.min === x.max ? f(x.min) : `${f(x.min)} to ${f(x.max)}`);
const againstText = (a) => (!a ? '' : a === 'few' ? 'too few runs' : a === 'close' ? 'too close to tell' : a.percent ? `${a.percent}% ${a.faster ? 'faster' : 'slower'}` : 'about the same');
const resultText = (r, times) => (!r.done ? 'not run' : r.failed ? `✗ ${r.failed} of ${times} failed` : `✓ ${r.done} of ${times}`);
const totalText = (x) => (!x ? '' : `${x.min === undefined ? 'not found' : `${between(x)}${x.missing ? ', or not found' : ''}`}${x.ok ? '' : ' ✗'}`);
const runsOf = (rec) => (S.runs.list || []).filter((x) => x.repeat?.id === rec.id);
const titleOf = (rec) => `${rec.options.length} options, ${plural(rec.times, 'run')} each`;
const isGoing = (rec) => going.id === rec.id;
const progress = (rec) => `Run ${going.n} of ${rec.options.length * rec.times}`;

function tableHtml(rec, runs) {
  const { totals, rows } = repeatTable(rec, runs);
  return `<div class="rep-scroll"><table class="run-table rep-table"><thead><tr><th>Option</th><th>Runs</th><th class="n">Middle time</th><th class="n">Against the first</th><th class="n">Error lines</th>${totals.map((x) => `<th class="n">${esc(x)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td><b>${esc(r.name)}</b><small class="mono">${i ? esc(r.what) : 'no changes'}</small></td><td class="${!r.done ? 'hint' : r.failed ? 'assert-fail' : 'assert-pass'}">${resultText(r, rec.times)}</td>
      <td class="n">${r.time ? `<b>${duration(r.time.middle)}</b><small>${r.timed > 1 ? range(r.time) : 'one run'}</small>` : ''}</td><td class="n ${r.against?.percent && !r.failed ? (r.against.faster ? 'assert-pass' : 'warn-text') : 'hint'}">${againstText(r.against)}</td>
      <td class="n">${r.errors ? between(r.errors) : ''}</td>${r.totals.map((x) => `<td class="n${x && !x.ok ? ' assert-fail' : ''}">${esc(totalText(x))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="hint">${rows.some((r) => r.against === 'close') ? '"Too close to tell" means that its times overlap with the first option\'s. ' : ''}${rows.some((r) => r.failed && r.timed && r.timed < r.done) ? 'Times are of the runs that went well. ' : ''}${totals.length ? 'Totals come from <b>Job result</b> in the task\'s settings.' : 'To see a job\'s totals here, add them under <b>Job result</b> in the task\'s settings.'}</p>`;
}

function stopHtml(rec) {
  const s = rec.stop, rows = changedRows.get(rec.id), box = (title, body, buttons = '') => `<div class="rep-stop"><b class="assert-fail">${esc(title)}</b>${body ? `<p>${esc(body)}</p>` : ''}${buttons}</div>`;
  const over = '<button class="btn-ghost small" data-action="repeat-open">Start over…</button>';
  if (!s) return rec.ended || isGoing(rec) ? '' : box('Cut short: the app closed before all runs were done', '', over);
  if (s.kind === 'user') return `<p class="hint">You stopped it at run ${s.n}.</p>`;
  if (s.kind === 'failed') return box(`Stopped after run ${s.n}, as it failed`, '', over);
  if (s.kind === 'error') return box(`Stopped before run ${s.n}`, s.text, over);
  const what = (q) => [[q.counts.added, 'added'], [q.counts.removed, 'removed'], [q.counts.changed, 'changed']].filter(([n]) => n).map(([n, w]) => `${plural(n, 'row')} ${w}`).join(', ');
  const said = rows ? [...rows.warnings, ...rows.queries.filter((q) => q.status === 'different').map((q) => `${q.name}: ${what(q)} since before the first run`)].join('. ') : '';
  return box(`Stopped before run ${s.n}: the starting data changed`, `${said ? `${said}. ` : ''}Later times and totals couldn't be compared with the earlier ones, so it wasn't started.`,
    `${rows ? `<button class="btn-ghost small" data-action="repeat-rows">${S.runs.changedShown ? 'Hide' : 'Show'} the changed rows</button> ` : ''}${over}`)
    + (rows && S.runs.changedShown ? comparedSetHtml(rows, { before: 'first run', after: `run ${s.n}`, added: 'Added', removed: 'Removed' }) : '');
}

const totalsOfRun = (r) => (r.totals || []).filter((x) => !x.ok).map((x) => `${x.name} is ${x.value === null ? 'not in its log' : numberText(x.value)}`).join(', ');
function resultHtml(t, rec) {
  const now = isGoing(rec), runs = runsOf(rec).sort((a, b) => a.repeat.n - b.repeat.n), done = runs.filter((r) => r.state !== 'running'), all = rec.options.length * rec.times;
  return `<div class="spec-row wrap">${back}<b>${titleOf(rec)}</b><span class="hint">${esc(runWhen(rec.at))}${rec.ended ? ` · ${rec.stop ? `${done.length} of ${all} runs` : `took ${duration(rec.ended - rec.at)}`}` : ''}</span><span class="grow"></span>
      ${now ? `<button class="btn-ghost small" data-action="repeat-stop" ${going.stopping ? 'disabled' : ''}>${icon('stop')} ${going.stopping ? 'Stopping…' : 'Stop all'}</button>` : `<button class="btn-ghost small" data-action="repeat-copy" title="As a Markdown table">Copy table</button><button class="btn-ghost small" data-action="repeat-open">Run again…</button><button class="btn-ghost small" data-action="repeat-delete">Delete</button>`}</div>
    ${now ? `<p class="task-state going rep-now">● ${esc(`${progress(rec)}: ${rec.options[going.option].name}${going.resetting ? ', putting the data back first' : ''}`)}</p>` : ''}${stopHtml(rec)}
    ${!rec.set ? '<p class="hint">The starting data wasn\'t checked, so a difference may also come from changed rows.</p>' : rec.ended && !rec.stop ? `<p class="assert-pass">✓ All ${all} runs started from the same rows (${esc(rec.set)}${rec.rows === undefined ? '' : `, ${plural(rec.rows, 'row')}`})</p>` : ''}
    ${rec.set && rec.rows === 0 ? '<p class="warn-text">⚠ The snapshot set had no rows before the first run, so this says little.</p>' : ''}
    ${rec.ended && !runs.length ? '<p class="hint">It has no recorded runs.</p>' : tableHtml(rec, runs)}
    ${runs.length ? `<h4 class="section-title rep-head">Every run, in the order they ran</h4><table class="run-table rep-runs"><thead><tr><th></th><th>Option</th><th class="n">Time</th><th class="n">Error lines</th><th>Result</th></tr></thead><tbody>
      ${runs.map((r) => `<tr class="run-row" data-action="job-run-open" data-id="${esc(r.id)}" tabindex="0" title="Its settings, log and database changes"><td class="hint">${r.repeat.n}</td><td>${esc(rec.options[r.repeat.option]?.name)}</td><td class="n">${r.endedAt ? duration(ran(r)) : ''}</td><td class="n">${r.errors}</td>
        <td>${rec.late.includes(r.id) ? '<span class="task-state failed">✗ over the time limit</span>' : runStateHtml(r)} <span class="hint">${esc(totalsOfRun(r))}</span></td></tr>`).join('')}</tbody></table>` : ''}`;
}

// In the list of runs: one line for each time
export function repeatRowsHtml(t) {
  if (!t.repeats.length) return '';
  const state = (r) => (isGoing(r) ? ['starting', `● ${progress(r)}`] : !r.ended ? ['failed', '✗ cut short'] : !r.stop ? ['ready', '✓ done'] : r.stop.kind === 'user' ? ['stopped', '○ stopped'] : ['failed', `✗ stopped at run ${r.stop.n}`]);
  return `<div class="db-results">${t.repeats.map((r) => { const [cls, label] = state(r); return `<div class="db-result run-row" data-action="repeat-open" data-id="${esc(r.id)}" role="button" tabindex="0"><span class="grow"><b>${titleOf(r)}</b> <span class="hint">${esc(runWhen(r.at))} · ${esc(r.options.map((o) => o.name).join(', '))}</span></span><span class="task-state ${cls}">${esc(label)}</span></div>`; }).join('')}</div>`;
}

export function repeatHtml(p, t) {
  if (S.runs.repeat === 'setup') return t.repeat ? setupHtml(p, t) : '';
  const rec = t.repeats.find((x) => x.id === S.runs.repeat);
  return rec ? resultHtml(t, rec) : `<div class="spec-row">${back}</div><p class="hint">That table was deleted.</p>`;
}

export function tableMarkdown(t, rec) {
  const { totals, rows } = repeatTable(rec, runsOf(rec)), cell = (x) => String(x ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' '), line = (list) => `| ${list.map(cell).join(' | ')} |`;
  return [`**${cell(t.name)}**: ${titleOf(rec)}, ${new Date(rec.at).toLocaleString()}${rec.stop ? ' (stopped early)' : ''}`, '', line(['Option', 'Changes', 'Runs', 'Middle time', 'Range', 'Against the first', 'Error lines', ...totals]), `|${'---|'.repeat(7 + totals.length)}`,
    ...rows.map((r) => line([r.name, r.what, resultText(r, rec.times), r.time ? duration(r.time.middle) : '', r.timed > 1 ? range(r.time) : '', againstText(r.against), r.errors ? between(r.errors) : '', ...r.totals.map(totalText)]))].join('\n');
}
