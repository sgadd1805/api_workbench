// Performance: the page (S.page === 'performance'), the readings in the status bar and what opens above them.
import { esc } from '../../shared/html.js';
import { DB, currentProject } from '../store.js';
import { shellInfo, placeLabel } from '../terminal.js';
import { taskInfo } from '../tasks.js';
import { perf, perfInBar, RANGES, VALUE, runsOf, topOf, percent, bytes, ram, speed, lasting, inRowOrder, processesBy, fullness } from '../perf.js';

const NAMES = { cpu: 'Processor', mem: 'Memory', disk: 'Disk', net: 'Network' };
const SHOW = { cpu: percent, mem: ram, disk: speed, net: speed };
export const samplesNow = () => perf.frozen?.samples || perf.samples;
const newest = () => samplesNow().at(-1);
const rowsNow = () => perf.frozen?.rows || perf.rows;
const processesNow = () => perf.frozen?.processes || perf.processes;

const W = 270, H = 64;
// kind's line over the last minutes. It fills its box, so nothing in it is text; what a point is shows on hover (actions/perf.js).
function chartHtml(kind, minutes, { live = false } = {}) {
  const samples = live ? perf.samples : samplesNow(), s = samples.at(-1); if (!s) return '<div class="perf-chart"></div>';
  const runs = runsOf(samples, VALUE[kind], minutes, s.at), all = runs.flat(), high = Math.max(0, ...all.map((p) => p.v));
  const top = kind === 'cpu' ? 100 : kind === 'mem' ? perf.total : topOf(high), x = (at) => (W * (1 - (s.at - at) / (minutes * 60_000))).toFixed(1), y = (v) => (H - 1 - (H - 3) * Math.min(1, v / top)).toFixed(1);
  const say = all.length ? `${NAMES[kind]} over the last ${minutes} minutes: now ${SHOW[kind](VALUE[kind](s))}, highest ${SHOW[kind](high)}` : `${NAMES[kind]}: no readings`;
  return `<div class="perf-chart" data-kind="${kind}" data-minutes="${minutes}" data-top="${top}"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(say)}">${runs.map((r) => {
    const line = r.map((p) => `${x(p.at)},${y(p.v)}`).join(' ');
    return `<polygon points="${x(r[0].at)},${H} ${line} ${x(r.at(-1).at)},${H}"/><polyline points="${line}"/>`;
  }).join('')}</svg>${(kind === 'disk' || kind === 'net') && all.length ? `<span class="perf-top" title="The top edge of this chart">${speed(top)}</span>` : ''}<i class="perf-cross"></i><span class="perf-tip"></span></div>`;
}

const both = (s, a, b) => (s[a] == null && s[b] == null ? null : [s[a] || 0, s[b] || 0]);
function under(kind, s) {
  if (kind === 'cpu') return `${perf.cores} cores`;
  if (kind === 'mem') return `of ${ram(perf.total)}`;
  const two = kind === 'disk' ? both(s, 'read', 'write') : both(s, 'down', 'up');
  if (!two) return 'This computer doesn\'t say';
  return kind === 'disk' ? `read ${speed(two[0])}, write ${speed(two[1])}${perf.room == null ? '' : ` · ${bytes(perf.room)} free`}` : `↓ ${speed(two[0])}, ↑ ${speed(two[1])}`;
}
export function perfCardsHtml() {
  const s = newest(); if (!s) return '<p class="hint">Reading…</p>';
  return Object.keys(NAMES).map((k) => `<div class="perf-card"><div class="hint">${NAMES[k]}</div><div class="perf-value">${VALUE[k](s) == null ? '–' : SHOW[k](VALUE[k](s))}</div><div class="hint perf-under">${under(k, s)}</div>${chartHtml(k, perf.range)}</div>`).join('');
}

// → { name, kind, cwd } of a row
export function whatIs(row) {
  const [kind, id] = row.key.split(/:(.*)/s);
  if (kind === 'app') return { name: 'API Workbench', kind: 'This app' };
  if (kind === 'else') return { name: 'Everything else', kind: 'Computer' };
  if (kind === 'terminal') { const t = shellInfo(id); return { name: t?.name || 'Shell', kind: 'Terminal', cwd: t?.cwd, id }; }
  const at = DB.projects.flatMap((p) => p.tasks.map((t) => ({ p, t }))).find((x) => x.t.id === id);
  return { name: at?.t.name || 'Task', kind: 'Task', cwd: taskInfo(id).cwd || at?.t.cwd || at?.p.codeFolder, id };
}
export function perfRowsHtml() {
  const rows = rowsNow(), s = newest(); if (!rows.length || !s) return '<p class="hint">Reading…</p>';
  const head = (id, label, cls = '') => `<th class="${cls}" ${perf.sort === id ? 'aria-sort="descending"' : ''}><button class="link-btn" data-action="perf-sort" data-by="${id}">${label}${perf.sort === id ? ' ▾' : ''}</button></th>`;
  const top = Math.max(10, ...rows.map((r) => r.cpu || 0));
  return `<table class="perf-table"><thead><tr>${head('name', 'Name')}<th>Kind</th><th>Copy and branch</th>${head('cpu', 'Processor')}${head('mem', 'Memory', 'num')}<th class="num">Processes</th><th class="num">Running for</th><th></th></tr></thead><tbody>${inRowOrder(rows, perf.sort, (r) => whatIs(r).name).map((r) => {
    const w = whatIs(r);
    return `<tr><td class="perf-name" title="${esc(w.name)}">${esc(w.name)}</td><td class="hint">${w.kind}</td><td class="hint" title="${esc(w.cwd || '')}">${w.cwd ? esc(placeLabel(w.cwd)) : ''}</td>
      <td><span class="perf-bar"><i style="width:${Math.min(100, ((r.cpu || 0) / top) * 100).toFixed(1)}%"></i></span>${r.cpu == null ? '…' : `${r.cpu.toFixed(1)}%`}</td><td class="num">${ram(r.mem)}</td><td class="num">${r.count}</td><td class="num">${r.since ? lasting(s.at - r.since) : ''}</td>
      <td class="num">${w.id ? `<button class="btn-ghost small" data-action="perf-stop" data-key="${esc(r.key)}" title="${w.kind === 'Task' ? 'Stop this task' : 'Close this terminal and stop what it runs'}">${w.kind === 'Task' ? 'Stop' : 'Close'}</button>` : ''}</td></tr>`;
  }).join('')}</tbody></table>`;
}
export function perfDrivesHtml() {
  if (!perf.drives) return `<p class="hint">${newest() ? 'This computer doesn\'t say.' : 'Reading…'}</p>`;
  return `<table class="perf-table"><tbody>${perf.drives.map((d) => {
    const full = fullness(d), name = d.name || d.at;
    return `<tr><td class="perf-name" title="${esc(d.at)}">${esc(name)}${name === d.at ? '' : ` <span class="hint">${esc(d.at)}</span>`}</td>
      <td class="perf-wide"><span class="perf-bar${full >= 90 ? ' nearly-full' : ''}" role="img" aria-label="${Math.round(full)}% full"><i style="width:${full.toFixed(1)}%"></i></span></td>
      <td class="num">${Math.round(full)}% full</td><td class="num">${bytes(d.total - d.free)} of ${bytes(d.total)} used</td><td class="num"><b>${bytes(d.free)} free</b></td></tr>`;
  }).join('')}</tbody></table>`;
}
export function perfProcessesHtml() {
  const s = newest(), all = processesNow(); if (!all.length || !s) return '<p class="hint">Reading…</p>';
  const sort = perf.processSort, list = processesBy(all, sort, perf.everyone);
  const head = (id, label) => `<th class="num" ${sort === id ? `aria-sort="${id === 'since' ? 'ascending' : 'descending'}"` : ''}><button class="link-btn" data-action="perf-process-sort" data-by="${id}">${label}${sort === id ? ' ▾' : ''}</button></th>`;
  const copy = (cmd, label, title) => `<button class="btn-ghost small" data-action="perf-copy-kill" data-cmd="${esc(cmd)}" title="${title}">${label}</button>`;
  return `<table class="perf-table perf-processes"><thead><tr><th>Process</th><th>To end it</th>${head('cpu', 'Processor')}${head('used', 'Processor time')}${head('since', 'Running for')}${head('mem', 'Memory')}</tr></thead><tbody>${list.map((p) => {
    const part = p.owner ? whatIs({ key: p.owner }) : null, [ask, force] = p.kill;
    return `<tr><td class="perf-process"><div>${esc(p.name || `Process ${p.pid}`)} <span class="hint">${p.pid}${part ? ` · ${part.id ? `${part.kind.toLowerCase()} ` : ''}${esc(part.name)}` : ''}</span></div>${p.command && p.command !== p.name ? `<div class="hint perf-command" title="${esc(p.command)}">${esc(p.command)}</div>` : ''}</td>
      <td>${ask ? `<code>${esc(ask)}</code> ${copy(ask, 'Copy', 'Copy this command, to paste in a terminal')}${force ? ` ${copy(force, 'Copy -9', 'For one that doesn\'t react: it is ended without a chance to save anything')}` : ''}` : '<span class="hint" title="Ending it would stop or restart the computer, or sign you out">Part of the system</span>'}</td>
      <td class="num">${p.cpu == null ? '…' : `${p.cpu.toFixed(1)}%`}</td><td class="num">${lasting(p.used * 1000)}</td><td class="num">${p.since ? lasting(s.at - p.since) : ''}</td><td class="num">${ram(p.mem)}</td></tr>`;
  }).join('')}</tbody></table>`;
}
export const perfPageHtml = () => `<div class="page-head gp-head-bar"><h3>Performance</h3><span class="hint">${perf.paused ? 'Paused' : 'Every 2 seconds while this is open'}</span><span class="grow"></span>
    ${RANGES.map(([m, label]) => `<button class="btn-ghost small${perf.range === m ? ' compare-active' : ''}" data-action="perf-range" data-minutes="${m}" aria-pressed="${perf.range === m}">${label}</button>`).join('')}<button class="btn-ghost small" data-action="perf-pause">${perf.paused ? 'Go on' : 'Pause'}</button></div>
  <div id="perf-cards" class="perf-cards">${perfCardsHtml()}</div>
  <h4 class="section-title">Storage</h4><div id="perf-drives" class="perf-scroll">${perfDrivesHtml()}</div>
  <h4 class="section-title mt-14">What uses it</h4><div id="perf-rows">${perfRowsHtml()}</div>
  <p class="hint">Processor is the share of the whole computer. A service that puts itself in the background counts under "Everything else".</p>
  <div class="row gap-6 mt-14"><h4 class="section-title">Longest and busiest processes</h4><span class="grow"></span>${[[false, 'Yours'], [true, 'All']].map(([v, label]) => `<button class="btn-ghost small${perf.everyone === v ? ' compare-active' : ''}" data-action="perf-everyone" data-on="${v ? 1 : ''}" aria-pressed="${perf.everyone === v}">${label}</button>`).join('')}</div>
  <div id="perf-processes" class="perf-scroll">${perfProcessesHtml()}</div>
  <p class="hint">Click a heading to sort. The list holds still while the pointer is on it. Copy a command and run it in a terminal to end that process; what it hasn't saved is lost.</p>`;

// ---- status bar
export function perfBarHtml() {
  const s = perf.samples.at(-1); if (!s) return '';
  const item = (k, text, more = '') => (VALUE[k](s) == null ? '' : `<button class="status-item perf-item perf-${k}" data-action="perf-pop" data-kind="${k}" title="${NAMES[k]}: click for more">${text}${more}</button>`);
  const points = runsOf(perf.samples, VALUE.cpu, 2, s.at, 34).map((r) => `<polyline points="${r.map((p) => `${(34 * (1 - (s.at - p.at) / 120_000)).toFixed(1)},${(11 - p.v / 10).toFixed(1)}`).join(' ')}"/>`).join('');
  return item('cpu', `CPU ${Math.round(s.cpu)}%`, `<svg class="perf-spark" width="34" height="12" viewBox="0 0 34 12" aria-hidden="true">${points}</svg>`) + item('mem', `Mem ${ram(s.mem)}`)
    + item('disk', `Disk ${speed(VALUE.disk(s))}`) + item('net', `↓ ${speed(s.down)} ↑ ${speed(s.up)}`);
}
export const perfStatusItem = () => (perfInBar() ? `<span id="perf-status" class="perf-status">${perfBarHtml()}</span>` : '');

export function perfPopHtml() {
  const k = perf.pop, s = perf.samples.at(-1); if (!s) return '';
  const col = k === 'mem' ? 'mem' : 'cpu', rows = inRowOrder(perf.rows, col, (r) => whatIs(r).name), few = [...rows.filter((r) => /:/.test(r.key)).slice(0, 4), ...rows.filter((r) => !/:/.test(r.key))];
  const list = k === 'cpu' || k === 'mem' ? (few.length ? few.map((r) => { const w = whatIs(r); return `<div class="perf-line"><span class="item-name">${esc(w.name)}</span><span class="hint">${w.id ? w.kind.toLowerCase() : ''}</span><span class="num">${col === 'mem' ? ram(r.mem) : r.cpu == null ? '…' : `${r.cpu.toFixed(1)}%`}</span></div>`; }).join('') : '<p class="hint">Reading…</p>') : `<p class="hint">${under(k, s)}</p>`;
  return `<div class="perf-line"><b>${NAMES[k]} ${SHOW[k](VALUE[k](s))}</b><span class="hint">last 2 min</span></div>${chartHtml(k, 2, { live: true })}${list}
    <div class="row gap-6 mt-8"><button class="btn-ghost small" data-action="open-performance">Open Performance</button><button class="btn-ghost small" data-action="perf-hide">Hide from the status bar</button></div>`;
}
export const projectFolder = () => currentProject()?.codeFolder || '';
export { NAMES, SHOW };
