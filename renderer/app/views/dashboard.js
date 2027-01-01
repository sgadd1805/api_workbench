// Dashboard page (S.page === 'dashboard'; actions/dashboard.js): what runs by itself, pipelines, and panels of data.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S, currentPlace, allRequests, folder } from '../store.js';
import { BUILT_IN, WIDTHS, shaped, ticks, numberText, labelText, pastLimit } from '../dashboard.js';
import { whenText, timeText, nextTime } from '../schedules.js';
import { watchName, watchWhat, watchState } from '../watches.js';
import { lastRun, duration, STATE_WORDS, stateWord } from '../pipelines.js';
import { taskInfo } from '../tasks.js';
import { hitsFor } from '../logwatch.js';
import { historyEntries } from '../history.js';
import { stateChip } from '../../shared/logview.js';

const D = () => S.dashboard;
const MARK = { passed: ['check', 'ok'], failed: ['close', 'bad'], running: ['play', 'going'], stopped: ['stop', 'hint'], interrupted: ['stop', 'hint'], skipped: ['', 'hint'], missed: ['', 'hint'] };
const mark = (state, text) => `<span class="ds-${MARK[state]?.[1] || 'hint'}">${MARK[state]?.[0] ? icon(MARK[state][0], { size: 11 }) : ''} ${esc(text)}</span>`;
const button = (action, id, name, title) => `<button class="row-btn" data-action="${action}" data-id="${esc(id)}" title="${esc(title)}" aria-label="${esc(title)}">${icon(name, { size: 13 })}</button>`;

// ---- the schedule
export const targetOf = (p, s) => (s.kind === 'task' ? p.tasks : p.pipelines).find((x) => x.id === s.targetId);
function ranText(r) {
  if (!r) return '<span class="hint">not yet</span>';
  const when = timeText(r.startedAt || r.due, Date.now(), { soon: false });
  const said = r.state === 'passed' ? (r.endedAt ? duration(r.endedAt - r.startedAt) : '') : r.state === 'failed' ? r.message || 'failed' : r.state === 'skipped' ? 'skipped' : r.state === 'missed' ? 'missed' : STATE_WORDS[r.state];
  return `<span title="${esc([STATE_WORDS[r.state] || r.state, r.message].filter(Boolean).join(': '))}">${mark(r.state, [when, said].filter(Boolean).join(', '))}</span>`;
}
function scheduleHtml(p) {
  const now = Date.now(), row = (s) => {
    const t = targetOf(p, s), env = s.envId && p.envs.find((e) => e.id === s.envId), next = s.on && t ? nextTime(s, now) : null;
    return `<tr class="${s.on ? '' : 'off'}"><td class="ds-tight"><button class="ds-switch" role="switch" aria-checked="${s.on}" data-action="schedule-toggle" data-id="${esc(s.id)}" title="${s.on ? 'Turn off' : 'Turn on'}" aria-label="${esc(`${t?.name || 'Schedule'}: ${s.on ? 'on' : 'off'}`)}"></button></td>
      <td><button class="ds-name" data-action="schedule-edit" data-id="${esc(s.id)}" title="Change this schedule">${esc(t?.name || '(deleted)')}</button> <span class="hint">${s.kind}${env ? `, ${esc(env.name)}` : ''}</span></td>
      <td>${esc(whenText(s))}</td><td class="ds-next">${s.on ? (next === null ? '' : esc(timeText(next, now))) : 'off'}</td><td class="ds-ran">${ranText(D().ran[s.id])}</td>
      <td class="ds-tight">${t ? button('schedule-run', s.id, 'play', 'Run now') : ''}${button('schedule-menu', s.id, 'more', 'More')}</td></tr>`;
  };
  const body = p.schedules.length ? `<table class="ds-table"><thead><tr><th></th><th>What runs</th><th>When</th><th>Next</th><th>Last run</th><th></th></tr></thead><tbody>${p.schedules.map(row).join('')}</tbody></table>`
    : '<p class="hint">Nothing is scheduled yet. A schedule runs a task or a pipeline at the times you choose.</p>';
  return { sub: p.schedules.length ? `${p.schedules.filter((s) => s.on).length} on, ${p.schedules.filter((s) => !s.on).length} off` : '', body,
    foot: '<button class="btn-ghost small" data-action="schedule-new">+ Schedule</button><span class="hint">Schedules run while the app or VS Code is open and the computer is awake.</span>' };
}

// ---- alerts
const SHOWN_FAILURES = 8;
function alertsHtml(p) {
  const now = Date.now(), at = (t) => timeText(t, now, { soon: false }), has = D().alerts;
  const toggle = (action, id, on, name) => `<td class="ds-tight"><button class="ds-switch" role="switch" aria-checked="${on}" data-action="${action}" data-id="${esc(id)}" title="${on ? 'Turn off' : 'Turn on'}" aria-label="${esc(`${name}: ${on ? 'on' : 'off'}`)}"></button></td>`;
  const row = (w) => {
    const s = watchState(w, has[w.id], now, at), fix = w.on && w.kind === 'batch' && has[w.id]?.problem?.signIn;
    return `<tr class="${w.on ? '' : 'off'}">${toggle('watch-toggle', w.id, w.on, watchName(w))}<td><button class="ds-name" data-action="watch-edit" data-id="${esc(w.id)}" title="Change this alert">${esc(watchName(w))}</button> <span class="hint">${esc(watchWhat(w))}</span></td>
      <td class="ds-watch ${s.level === 'bad' ? 'ds-bad' : 'hint'}">${s.level === 'bad' ? `${icon('warning', { size: 12 })} ` : ''}${esc(s.text)}${fix ? ` <button class="link-btn" data-action="watch-sign-in" data-id="${esc(w.id)}">Sign in</button>` : ''}</td><td class="ds-tight">${button('watch-menu', w.id, 'more', 'More')}</td></tr>`;
  };
  const planned = (s) => { const name = targetOf(p, s)?.name || '(deleted)'; return `<tr class="${s.on ? '' : 'off'}">${toggle('watch-schedule', s.id, s.notify !== 'never', name)}<td><button class="ds-name" data-action="schedule-edit" data-id="${esc(s.id)}" title="Change this schedule">${esc(name)}</button> <span class="hint">schedule</span></td><td class="hint">${s.on ? 'when a run fails' : 'the schedule is off'}</td><td></td></tr>`; };
  const failed = p.watches.flatMap((w) => (has[w.id]?.failures || []).map((f) => ({ w, f }))).sort((a, b) => b.f.at - a.f.at).slice(0, SHOWN_FAILURES);
  const list = failed.length ? `<h4 class="section-title">Failed lately</h4><table class="ds-table"><tbody>${failed.map(({ w, f }) => `<tr><td><span class="ds-bad">${icon('close', { size: 11 })}</span> <button class="ds-name" data-action="watch-open" data-id="${esc(w.id)}" data-item="${esc(f.id)}">${esc(f.name)}</button></td><td class="hint ds-watch">${esc(f.why)}</td><td class="ds-next">${esc(f.at ? at(f.at) : '')}</td></tr>`).join('')}</tbody></table>` : '';
  const rows = p.watches.map(row).join('') + p.schedules.map(planned).join('');
  return { sub: 'when something fails', body: (rows ? `<table class="ds-table"><tbody>${rows}</tbody></table>` : '<p class="hint">Nothing is watched yet. An alert tells you when an AWS Batch job or a GitLab pipeline fails.</p>') + list,
    foot: '<button class="btn-ghost small" data-action="watch-new">+ Alert</button><span class="hint">Checked every minute while the app or VS Code is open.</span>' };
}

// ---- pipelines
const SHOWN_RUNS = 10;
function pipelinesHtml(p) {
  const row = (pl) => {
    const now = lastRun(pl.id), kept = D().runs.get(pl.id) || [], last = now || kept[0], on = now?.state === 'running', at = on ? now.steps.findIndex((s) => s.state === 'running') : -1;
    const done = kept.filter((r) => r.state !== 'running').slice(0, SHOWN_RUNS).reverse(), word = (r) => stateWord(r) || r.state;
    const strip = `<span class="ds-strip" role="img" aria-label="${esc(done.length ? `Last runs, oldest first: ${done.map(word).join(', ')}` : 'No runs yet')}">${Array.from({ length: SHOWN_RUNS - done.length }, () => '<i class="none"></i>').join('')}${done.map((r) => `<i class="${r.state}" title="${esc(`${new Date(r.startedAt).toLocaleString()}: ${word(r)}`)}"></i>`).join('')}</span>`;
    return `<div class="ds-pipe"><button class="ds-name" data-action="dash-pipeline" data-id="${esc(pl.id)}">${esc(pl.name)}</button><span class="grow"></span>${on ? mark('running', at < 0 ? 'running' : `step ${at + 1} of ${now.steps.length}`) : last ? mark(last.state === 'running' ? 'interrupted' : last.state, last.state === 'running' ? 'interrupted' : word(last)) : '<span class="hint">not run</span>'}${strip}${button(on ? 'pipeline-stop' : 'dash-pipeline-run', pl.id, on ? 'stop' : 'play', on ? 'Stop' : 'Run')}</div>`;
  };
  return { sub: p.pipelines.length ? `last ${SHOWN_RUNS} runs, newest right` : '', body: p.pipelines.map(row).join('') || '<p class="hint">No pipelines yet. A pipeline runs scripts, tests, queries and log checks one after another.</p>',
    foot: `<button class="btn-ghost small" data-action="${p.pipelines.length ? 'open-tasks' : 'pipeline-new'}">${p.pipelines.length ? 'Open Tasks & logs' : '+ Pipeline'}</button>` };
}

// ---- charts
export function chartHtml(panel, { points, x, y }, w = 6) {
  if (!points.length) return '<p class="hint">The query found no rows.</p>';
  const W = { 3: 300, 4: 380, 8: 780, 12: 1160 }[w] || 570, H = 190, B = 20, T = 16, values = points.map((p) => p.value), limit = panel.limitOp && String(panel.limit).trim() && Number.isFinite(+panel.limit) ? +panel.limit : null;
  const low = Math.min(...values, ...(limit === null ? [] : [limit])), high = Math.max(...values, ...(limit === null ? [] : [limit])), axis = panel.as === 'bar' ? ticks(Math.min(0, low), Math.max(0, high)) : ticks(low, high);
  const L = Math.max(...axis.map((v) => numberText(v).length)) * 6.6 + 10, slot = (W - L - 4) / points.length, bar = Math.max(1, Math.min(24, slot - 2));
  const Y = (v) => T + (H - T - B) * (1 - (v - axis[0]) / (axis.at(-1) - axis[0])), X = (i) => L + slot * (i + 0.5), n = (v) => v.toFixed(1);
  const labels = points.map((p) => labelText(p.label)), every = Math.max(1, Math.ceil((Math.min(18, Math.max(...labels.map((l) => l.length))) * 6.2 + 10) / slot));
  const names = labels.map((l, i) => ((points.length - 1 - i) % every || X(i) < L + 14 ? '' : `<text x="${n(Math.min(X(i), W - Math.min(18, l.length) * 3.1))}" y="${H - 5}" text-anchor="middle">${esc(l.length > 18 ? `${l.slice(0, 17)}…` : l)}</text>`)).join('');
  const zero = Y(Math.min(Math.max(0, axis[0]), axis.at(-1)));
  const shape = panel.as === 'bar' ? points.map((p, i) => { const top = Y(p.value), up = top <= zero, h = Math.abs(zero - top), r = Math.min(4, bar / 2, h), s = up ? 1 : -1;
    return h ? `<path class="ds-mark${p.past ? ' past' : ''}" d="M${n(X(i) - bar / 2)} ${n(zero)}V${n(top + s * r)}q0 ${n(-s * r)} ${n(r)} ${n(-s * r)}h${n(bar - 2 * r)}q${n(r)} 0 ${n(r)} ${n(s * r)}V${n(zero)}z"/>` : ''; }).join('')
    : `<polyline class="ds-line" points="${points.map((p, i) => `${n(X(i))},${n(Y(p.value))}`).join(' ')}"/>${points.map((p, i) => (p.past || i === points.length - 1 ? `<circle class="ds-mark${p.past ? ' past' : ''}" cx="${n(X(i))}" cy="${n(Y(p.value))}" r="4"/>` : '')).join('')}`;
  const end = points.at(-1), last = `<text class="ds-last" x="${W - 4}" y="${n(Math.max(11, Y(Math.max(end.value, panel.as === 'bar' ? 0 : end.value)) - 7))}" text-anchor="end">${esc(numberText(end.value))}</text>`;
  const line = limit === null ? '' : `<path class="ds-limit" d="M${n(L)} ${n(Y(limit))}H${W}"/>`;
  // Wider than the marks, so they are easy to point at
  const hover = points.map((p, i) => `<g class="ds-hit"><rect x="${n(L + slot * i)}" y="${T}" width="${n(slot)}" height="${H - T - B}"/><title>${esc(`${labels[i]}: ${numberText(p.value)}`)}</title></g>`).join('');
  return `<svg class="ds-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${y} by ${x}, ${points.length} values, the last is ${numberText(end.value)}`)}">${axis.map((v) => `<path class="ds-grid" d="M${n(L)} ${n(Y(v))}H${W}"/><text x="${n(L - 6)}" y="${n(Y(v) + 4)}" text-anchor="end">${esc(numberText(v))}</text>`).join('')}${shape}${line}${names}${last}${hover}</svg>`;
}
const cell = (v) => (v === null ? '<span class="hint">NULL</span>' : esc(v));
export function tableHtml(panel, { columns, rows, y }) {
  if (!rows.length) return '<p class="hint">The query found no rows.</p>';
  return `<div class="ds-scroll" ${panel.id ? `data-scroll="dash-${esc(panel.id)}"` : ''}><table class="ds-table"><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td class="mono${i === y && pastLimit(panel, v) ? ' ds-bad' : ''}">${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const LIMIT_WORDS = (panel) => (panel.limitOp && String(panel.limit).trim() ? { above: 'above', below: 'below' }[panel.limitOp] : '');
// A query's result as the panel shows it, also in the preview of its dialog
export function resultHtml(panel, res, { rows = false } = {}) {
  try {
    if (rows) return tableHtml(panel, shaped({ ...panel, as: 'table' }, res));
    const s = shaped(panel, res);
    if (panel.as === 'table') return tableHtml(panel, s);
    if (panel.as !== 'number') return chartHtml(panel, s, panel.w);
    if (s.value === undefined) return '<div class="ds-value hint">no rows</div>';
    const side = LIMIT_WORDS(panel);
    return `<div class="ds-value${s.past ? ' ds-bad' : ''}">${s.value === null ? 'NULL' : esc(numberText(s.value))}</div>${side ? (s.past ? `<div class="ds-bad">${icon('warning', { size: 12 })} ${side} your limit of ${esc(panel.limit)}</div>` : `<div class="hint">limit ${esc(panel.limit)}</div>`) : ''}`;
  } catch (err) { return `<p class="warn-text">${esc(err.message)}</p>`; }
}

// ---- panels of data
const value = (text, below, cls = '') => `<div class="ds-value ${cls}">${text}</div><div>${below}</div>`;
const today = (t) => timeText(t, Date.now(), { soon: false });
const PANELS = {
  query(p, x) {
    const q = p.queries.find((k) => k.id === x.queryId), db = q && p.databases.find((d) => d.id === q.databaseId), d = D().data.get(x.id), chart = x.as === 'bar' || x.as === 'line', rows = D().rows.has(x.id);
    if (!q || !db) return { sub: 'query', body: `<p class="warn-text">${q ? 'Its query has no connection. Choose one on the Database page.' : 'Its query was deleted. Choose another with Change.'}</p>` };
    const body = d?.error ? `<p class="warn-text">${esc(d.error)}</p>` : d?.result ? resultHtml(x, d.result, { rows }) : `<p class="hint">${d?.busy ? 'Reading…' : 'Press Refresh to read it.'}</p>`;
    const n = d?.result?.rows.length, some = d?.result?.truncated ? `, the first ${n} rows` : x.as === 'table' && n !== undefined ? `, ${n} row${n === 1 ? '' : 's'}` : '';
    return { sub: 'query', body, foot: `<span class="hint">${esc(db.name)}, read only${some}${d?.at ? `. ${d.busy ? 'Reading again…' : `Read ${today(d.at)}`}` : ''}</span><span class="grow"></span>${chart && d?.result ? `<button class="link-btn" data-action="dash-rows" data-id="${esc(x.id)}">${rows ? 'Show chart' : 'Show rows'}</button>` : ''}` };
  },
  logs(p, x) {
    const src = [...p.tasks, ...p.logSources].find((s) => s.id === x.sourceId), hits = hitsFor(p.id).filter((h) => !x.sourceId || h.sourceId === x.sourceId);
    if (x.sourceId && !src) return { sub: 'log', body: '<p class="warn-text">Its task or log source was deleted. Choose another with Change.</p>' };
    return { sub: 'flagged lines', body: value(hits.length, `<span class="hint">${hits.length ? `last at ${esc(today(hits.at(-1).at))}` : 'none flagged'}</span>`, hits.length ? 'ds-bad' : ''),
      foot: `<span class="hint">${esc(src?.name || 'all tasks and logs')}, since the app opened</span><span class="grow"></span><button class="link-btn" data-action="open-log-watch">Show lines</button>` };
  },
  requests(p, x) {
    const f = x.folder && folder(p, x.folder), all = x.folder ? f?.requests : allRequests(p);
    if (!all) return { sub: 'requests', body: '<p class="warn-text">Its folder was deleted. Choose another with Change.</p>' };
    const last = all.map((r) => historyEntries().find((e) => e.reqId === r.id && !e.replayOf)).filter(Boolean), good = last.filter((e) => e.response && e.response.status < 400).length, newest = Math.max(...last.map((e) => e.at));
    return { sub: 'last answers', body: last.length ? value(`${good} of ${last.length}`, good === last.length ? mark('passed', 'all answered below 400') : mark('failed', `${last.length - good} failed or answered 400 or above`), good === last.length ? '' : 'ds-bad') : '<div class="ds-value hint">not sent</div>',
      foot: `<span class="hint">${esc(f ? `folder ${f.name}` : 'the whole project')}${last.length ? `, ${esc(today(newest))}` : ''}${last.length && last.length < all.length ? `, ${all.length - last.length} not sent` : ''}</span>` };
  },
  task(p, x) {
    const t = p.tasks.find((k) => k.id === x.taskId); if (!t) return { sub: 'task', body: '<p class="warn-text">Its task was deleted. Choose another with Change.</p>' };
    const i = taskInfo(t.id), on = ['starting', 'ready'].includes(i.state);
    return { sub: 'task', body: `<div class="ds-value ds-task">${stateChip(i.state)}</div><div class="hint">${on && i.startedAt ? `since ${esc(today(i.startedAt))}${i.port ? `, port ${esc(i.port)}` : ''}` : i.state === 'failed' && (i.problem || i.exitCode != null) ? esc(i.problem || `exit code ${i.exitCode}`) : '&nbsp;'}</div>`,
      foot: `<span class="hint">${esc(t.name)}</span><span class="grow"></span><button class="link-btn" data-action="task-select" data-id="${esc(t.id)}">Open</button>` };
  },
  schedule: scheduleHtml, pipelines: pipelinesHtml, alerts: alertsHtml,
};
export function panelName(p, x) {
  return BUILT_IN[x.source] || x.name || { query: () => p.queries.find((q) => q.id === x.queryId)?.name, logs: () => `Errors${x.sourceId ? ` in ${[...p.tasks, ...p.logSources].find((s) => s.id === x.sourceId)?.name || ''}` : ''}`,
    requests: () => folder(p, x.folder)?.name || 'Requests', task: () => p.tasks.find((t) => t.id === x.taskId)?.name }[x.source]?.() || 'Panel';
}
const inner = (p, x) => {
  const { sub, body, foot } = (PANELS[x.source] || (() => ({ sub: '', body: '<p class="hint">This panel was made by a newer version.</p>' })))(p, x), name = panelName(p, x);
  return `<header>${D().arrange ? `<span class="pl-grip" title="Drag to move">⋮⋮</span>` : ''}<b title="${esc(name)}">${esc(name)}</b>${sub && !D().arrange ? `<span class="hint">${sub}</span>` : ''}<span class="grow"></span>
    ${D().arrange ? `<select data-dash-width="${esc(x.id)}" aria-label="Width of ${esc(name)}">${WIDTHS.map(([w, l]) => `<option value="${w}" ${w === x.w ? 'selected' : ''}>${l}</option>`).join('')}</select>` : button('dash-menu', x.id, 'more', `More for ${name}`)}</header><div class="ds-body">${body}</div>${foot ? `<footer>${foot}</footer>` : ''}`;
};

export function dashboardPageHtml() {
  const p = currentPlace(), on = D().arrange;
  return `<div class="ds-head"><h2>Dashboard${p.name ? `: ${esc(p.name)}` : ''}</h2><span class="grow"></span>
      ${p.dashboard.some((x) => x.source === 'query') ? '<button class="btn-ghost small" data-action="dash-refresh">Refresh all</button>' : ''}
      <button class="btn-ghost small${on ? ' compare-active' : ''}" data-action="dash-arrange" aria-pressed="${on}">${on ? 'Done' : 'Arrange'}</button><button class="btn-primary small" data-action="dash-add">+ Panel</button></div>
    ${on ? '<p class="hint mb-8">Drag panels to move them, and choose how wide each is.</p>' : ''}
    <div class="ds-panels">${p.dashboard.map((x) => `<section class="ds-panel" style="--w:${+x.w || 6}" data-panel="${esc(x.id)}" ${on ? 'draggable="true"' : ''}>${inner(p, x)}</section>`).join('')}</div>`;
}
// Only what changed, so that a click under way isn't lost to a redraw
export function refreshPanels() {
  const p = currentPlace();
  for (const el of document.querySelectorAll('.ds-panel')) {
    const x = p.dashboard.find((k) => k.id === el.dataset.panel); if (!x) continue;
    const html = inner(p, x); if (el.dataset.now === html || el.contains(document.activeElement) && document.activeElement.matches('select')) continue;
    const top = el.querySelector('[data-scroll]')?.scrollTop, focus = el.contains(document.activeElement) ? [document.activeElement.dataset.action, document.activeElement.dataset.id] : null;
    el.dataset.now = html; el.innerHTML = html;
    if (top) { const s = el.querySelector('[data-scroll]'); if (s) s.scrollTop = top; }
    if (focus) [...el.querySelectorAll('button')].find((b) => b.dataset.action === focus[0] && b.dataset.id === focus[1])?.focus();
  }
}
