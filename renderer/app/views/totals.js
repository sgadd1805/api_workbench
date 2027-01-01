// "Job result": the totals of a task, or of a pipeline's script step, and their limits (shared/jobtotals.js; actions/totals.js edits them).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { TOTAL_OPS, MAX_TOTALS, filled, totalProblem, totalsJudge, lastRunLines, limitText, numberText } from '../../shared/jobtotals.js';

// What a total would say of the lines there are now: the last run's
export function totalSays(t, lines) {
  const why = totalProblem(t); if (why) return `<span class="warn-text">⚠ ${esc(why)}</span>`;
  const last = lastRunLines(lines || []); if (!filled([t]).length || !last.length) return '';
  const judge = totalsJudge([t]); last.forEach(judge.add);
  const [x] = judge.result().totals;
  return `<span class="${x.ok ? 'hint' : 'assert-fail'}">Last run: ${x.value === null ? 'not in its log' : numberText(x.value)} ${x.ok ? '✓' : '✗'}</span>`;
}

// owner: the task or step; lines: its log as it is now
export function totalsFieldsHtml(owner, lines, labelClass = 'hint net-label') {
  const list = owner.totals || [], id = (t, key) => `total-${esc(owner.id)}-${esc(t.id)}-${key}`;
  const select = (t, key, options, label) => `<select id="${id(t, key)}" aria-label="${label}">${options.map(([v, l]) => `<option value="${v}" ${v === String(t[key]) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const button = (action, label, title = '') => `<button class="btn-ghost small" data-action="${action}" data-id="${esc(owner.id)}" title="${title}">${label}</button>`;
  return `<div class="job-totals spec-row"><span class="${labelClass}">Job result</span><div class="grow"><div class="job-total">${list.length < MAX_TOTALS ? button('total-add', '+ Check a total', 'Fail the run when a number in its log is over a limit') : ''}${list.length < MAX_TOTALS ? button('total-pick', 'Pick from the log…', 'Numbers that the log of the last run has') : ''}
      ${list.length ? '' : '<span class="hint">Exit code 0 is enough. Add a total, such as "failed is at most 0", to check more.</span>'}</div>
    ${list.map((t) => `<div class="job-total"><input type="text" id="${id(t, 'find')}" value="${esc(t.find)}" placeholder="failed, or {n} records failed" aria-label="Text in the log" spellcheck="false" class="grow mono"/>
      ${select(t, 'op', TOTAL_OPS, 'Compare')}<input type="text" id="${id(t, 'limit')}" value="${esc(t.limit)}" aria-label="Limit" inputmode="decimal" class="job-limit mono"/>
      ${select(t, 'take', [['last', 'last one in the log'], ['sum', 'all added up']], 'Which number')}
      ${select(t, 'need', [['true', 'must be there'], ['false', 'may be missing']], 'If the log doesn\'t have it')}
      <button class="row-btn" data-action="total-delete" data-id="${esc(owner.id)}" data-total="${esc(t.id)}" title="Remove" aria-label="Remove this total">${icon('close', { size: 12 })}</button>
      <span class="job-says" id="${id(t, 'says')}" data-total="${esc(t.id)}">${totalSays(t, lines)}</span></div>`).join('')}
    ${list.length ? `<span class="hint">Checked when the job ends by itself. A number right after the text is read, as in <code>failed=13</code>; otherwise write <code>{n}</code> where it stands, or a <code>/regex (\\d+)/</code>.</span>` : ''}</div></div>`;
}

// Once a run's last lines are here, which is a moment after the page was drawn for its end
export function refreshTotalSays(owner, lines) {
  for (const el of document.querySelectorAll('.job-says')) { const t = owner.totals?.find((x) => x.id === el.dataset.total); if (t) el.innerHTML = totalSays(t, lines); }
}

// What a run's totals were
export function totalsFoundHtml(totals) {
  if (!totals?.length) return '';
  return `<div class="job-found"><table class="run-table"><thead><tr><th>Total</th><th>In the log</th><th>Should be</th><th></th></tr></thead><tbody>${totals.map((t) => `<tr><td>${esc(t.name)}</td><td class="mono">${t.value === null ? '<span class="hint">not found</span>' : numberText(t.value)}</td><td>${esc(limitText(t))}</td><td><span class="task-state ${t.ok ? 'ready' : 'failed'}">${t.ok ? '✓' : '✗'}</span></td></tr>`).join('')}</tbody></table></div>`;
}
