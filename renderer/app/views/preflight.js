// A preflight check: its rules, about the database and about AWS Batch, and what a run of it found. On the Database page
// (views/database.js) and, for its result, in a pipeline's run (views/pipelines.js). main/preflight.js judges the rules.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S } from '../store.js';
import { OPS, AWS_RULES, VERSION_OPS, WORDS, needsValue, preflightProblem, awsPlace } from '../database.js';
import { awsState } from '../aws.js';
import { options, pick, row, text, busy, identityLine, errorLine, rowsTable } from './database.js';

const id = (i, k) => `dbr-${i}-${k}`;
const LEVELS = [['block', 'block the start'], ['warn', 'warn']];
const head = (r, i) => `<div class="spec-row"><input type="text" id="${id(i, 'name')}" aria-label="Rule name" value="${esc(r.name)}" placeholder="What this checks" class="grow"/>
      <button class="btn-ghost small" data-action="db-rule-delete" data-index="${i}" title="Delete rule" aria-label="Delete rule">✕</button></div>`;
const levelHtml = (r, i, name) => `<div class="spec-row"><label class="hint" for="${id(i, 'level')}">If not</label><select id="${id(i, 'level')}" class="db-short">${options(LEVELS, r.level)}</select>
      ${r.level === 'block' ? `<label class="hint"><input type="checkbox" id="${id(i, 'allowOverride')}" ${r.allowOverride ? 'checked' : ''}/> can be overridden by typing the ${name}'s name</label>` : ''}</div>`;

function ruleHtml(p, r, i) {
  return `<div class="db-rule">${head(r, i)}
    <div class="spec-row wrap"><select id="${id(i, 'queryId')}" aria-label="Query">${pick(p.queries, r.queryId, 'Choose a query…')}</select>
      <input type="text" id="${id(i, 'column')}" aria-label="Column" value="${esc(r.column)}" placeholder="column (empty = first)" class="db-column"/>
      <select id="${id(i, 'op')}" aria-label="Test" class="db-short">${options(OPS, r.op)}</select>
      ${needsValue(r.op) ? `<input type="text" id="${id(i, 'value')}" aria-label="Value" value="${esc(r.value)}" placeholder="value or {{variable}}" class="db-column"/>` : ''}</div>
    ${r.op === 'show' ? '' : levelHtml(r, i, 'connection')}</div>`;
}

// Whose name is typed to start anyway, for a rule about AWS (main/preflight.js confirmOf)
export const typedFor = (f) => (f.queue.trim() || f.rules.some((r) => ['queue', 'compute'].includes(r.aws)) ? 'queue' : 'job definition');
const unknown = (list, v) => (v && !list.some(([x]) => x === v) ? [[v, `(unknown: ${v})`], ...list] : list);
function awsRuleHtml(f, r, i) {
  const what = `<select id="${id(i, 'aws')}" aria-label="What to check">${options(unknown(AWS_RULES, r.aws), r.aws)}</select>`;
  if (r.aws === 'compute') return `<div class="db-rule">${head(r, i)}<div class="spec-row">${what}</div>
    <div class="spec-row wrap"><label class="hint" for="${id(i, 'level')}">If none can</label><select id="${id(i, 'level')}" class="db-short">${options(LEVELS, r.level)}</select>
      <label class="hint" for="${id(i, 'some')}">If only some can</label><select id="${id(i, 'some')}" class="db-short">${options([...LEVELS, ['pass', 'go on']], r.some)}</select></div></div>`;
  return `<div class="db-rule">${head(r, i)}<div class="spec-row wrap">${what}
      ${r.aws === 'schedule' ? `<input type="text" id="${id(i, 'value')}" aria-label="Minutes" value="${esc(r.value)}" placeholder="60" class="js-minutes"/><span class="hint">minutes, or before this run would usually end</span>` : ''}
      ${r.aws === 'version' ? `<select id="${id(i, 'op')}" aria-label="Test" class="db-short">${options(unknown(VERSION_OPS, r.op), r.op)}</select><input type="text" id="${id(i, 'value')}" aria-label="Version" value="${esc(r.value)}" placeholder="${r.op === 'image' ? '1.9.0' : '42'} or {{variable}}" class="db-column"/>` : ''}</div>
    ${levelHtml(r, i, `<span class="db-typed">${typedFor(f)}</span>`)}</div>`;
}

function awsHtml(p, f) {
  const a = p.aws, me = awsState(p.id), region = a.region || me.me?.region || '', used = f.rules.some((r) => r.aws);
  const how = { profile: `Profile <b>${esc(a.profile)}</b>`, pasted: 'Pasted credentials', env: 'The app\'s environment variables' }[a.source];
  const rules = f.rules.map((r, i) => (r.aws ? awsRuleHtml(f, r, i) : '')).join('');
  return `<h4 class="section-title db-part-title">AWS</h4>${used ? `${row('Sign-in', 'db-aws-sign-in', `<span>${how ? `${how}${region ? `, ${esc(region)}` : ''}` : 'Not signed in'}</span><button class="btn-ghost small" id="db-aws-sign-in" data-action="aws-sign-in">${how ? 'Change…' : 'Sign in…'}</button>`)}
      ${row('Job queue', 'db-queue', `<input type="text" id="db-queue" value="${esc(f.queue)}" list="db-queues" placeholder="nightly-jobs or {{variable}}" spellcheck="false" autocomplete="off" class="grow mono"/><datalist id="db-queues">${(me.queues || []).map((q) => `<option value="${esc(q.name)}"></option>`).join('')}</datalist>`)}
      ${f.rules.some((r) => ['version', 'schedule'].includes(r.aws)) ? text('definition', 'Job definition', f.definition, 'its name, without a version') : ''}` : ''}
    ${rules}<div class="spec-row"><button class="btn-ghost small" data-action="db-rule-add-aws">+ AWS rule</button></div>`;
}

const STATUS = { pass: 'assert-pass', show: 'hint', warn: 'warn-text', block: 'assert-fail', error: 'assert-fail' };
const HEAD = { pass: ['assert-pass', '✓ All rules passed'], confirm: ['warn-text', '⚠ Not all rules passed'], refused: ['assert-fail', '✕ Blocked'] };
const ruleResult = (x) => `<div class="db-result"><b class="db-status ${STATUS[x.status]}">${WORDS[x.status]}</b><span class="grow">${esc(x.name)}${x.note ? `<span class="hint db-why">${esc(x.note)}</span>` : ''}</span><span class="mono db-found">${esc(x.found)}</span></div>
      ${x.rows ? `<details ${x.status === 'pass' ? '' : 'open'}><summary class="hint">Rows${x.more ? ` (first ${x.rows.length})` : ''}</summary>${rowsTable(x)}</details>` : ''}`;
const results = (rules) => `<div class="db-results">${rules.map(ruleResult).join('')}</div>`;

// What a check found. start: what follows its rules, and copy: with a button to copy it, on the Database page
export function checkHtml(r, { start = '', copy = false } = {}) {
  const cloud = r.rules.filter((x) => x.aws), data = r.rules.filter((x) => !x.aws), both = cloud.length && data.length, who = r.aws?.identity;
  const title = (t) => (both ? `<h4 class="section-title db-part-title">${t}</h4>` : '');
  return `<div class="db-checked"><h4 class="${HEAD[r.outcome][0]}">${HEAD[r.outcome][1]}</h4>${r.error ? errorLine(r.error) : ''}
    ${r.identity ? title('Database') + identityLine(r.identity) : ''}${data.length ? results(data) : ''}
    ${cloud.length ? `${title('AWS')}${who ? `<p class="db-identity"><b>${esc(who.profile || who.name || 'AWS')}</b> · ${esc(awsPlace({ ...who, profile: '' }))} · only read</p>` : ''}${results(cloud)}
    <div class="spec-row">${r.aws.signIn ? '<button class="btn-primary small" data-action="aws-sign-in">Sign in to AWS…</button>' : ''}<button class="btn-ghost small" data-action="open-aws">Open AWS Batch</button>${copy ? '<button class="btn-ghost small" data-action="db-check-copy">Copy as text</button>' : ''}</div>` : ''}${start}</div>`;
}

function startHtml(r, task) {
  if (!task) return '';
  const label = S.database.restart ? 'Restart' : 'Start', name = esc(task.name);
  if (r.used) return '<p class="hint">Started. Run the check again for another start.</p>';
  if (r.expired) return '<p class="hint">This check is more than two minutes old: run it again to start.</p>';
  if (r.outcome === 'pass') return `<div class="spec-row"><button class="btn-primary small" data-action="db-start">${icon('play')} ${label} ${name}</button></div>`;
  if (r.outcome === 'confirm') return `<div class="spec-row wrap"><label class="hint" for="db-confirm">To ${label.toLowerCase()} ${name} anyway, type <b>${esc(r.confirm)}</b></label>
      <input type="text" id="db-confirm" value="${esc(S.database.confirm)}" autocomplete="off" spellcheck="false" class="db-column"/>
      <button class="btn-primary danger small" data-action="db-start" ${S.database.confirm.trim() === r.confirm ? '' : 'disabled'}>${label} anyway</button></div>`;
  return `<p class="hint">${name} can't start until this passes.</p>`;
}

export function preflightHtml(p, f) {
  const st = S.database, r = st.result, problem = preflightProblem(f);
  const guarded = p.tasks.filter((t) => t.preflight === f.id);
  const task = guarded.find((t) => t.id === st.taskId) || null;
  const chooser = guarded.length ? `<label class="hint" for="db-taskId">for</label><select id="db-taskId">${pick(guarded, task?.id || '', 'no task: only check')}</select>`
    : '<span class="hint">No task uses this check yet: choose it under Preflight in a task\'s settings, or add a Preflight step to a pipeline.</span>';
  return `<div class="spec-row wrap">${st.runId ? busy('Checking…') : `<button class="btn-primary small" data-action="db-check" ${problem ? `disabled title="${esc(problem)}"` : ''}>${icon('play')} Run check</button>${chooser}`}</div>
    ${r?.for === f.id ? checkHtml(r, { start: startHtml(r, task), copy: true }) : ''}
    <details class="task-editor" ${r?.for === f.id || st.taskId ? '' : 'open'}><summary class="section-title" style="cursor:pointer">Rules (${f.rules.length})</summary>
      ${text('name', 'Name', f.name)}
      <h4 class="section-title db-part-title">Database</h4>
      ${row('Connection', 'db-databaseId', `<select id="db-databaseId">${pick(p.databases, f.databaseId, 'Choose…')}</select>`)}
      ${f.rules.map((x, i) => (x.aws ? '' : ruleHtml(p, x, i))).join('')}
      <div class="spec-row"><button class="btn-ghost small" data-action="db-rule-add">+ Database rule</button></div>
      ${awsHtml(p, f)}
      <div class="spec-row"><span class="grow"></span><button class="btn-ghost small" data-action="db-delete">Delete check</button></div>
      <p class="hint">A check can have database rules, AWS rules or both, and only reads. What can't be judged always blocks: a query that fails or finds nothing, AWS that doesn't answer, a sign-in that has expired. Make sure the connection and the sign-in are for the place the job uses.</p></details>`;
}
