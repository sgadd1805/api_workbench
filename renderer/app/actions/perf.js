// Performance: asking for readings only while they are shown, and what the page, the status bar and its popover do (views/perf.js).
import { $, copyText, flashDone } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { renderPage, renderStatusBar } from '../views/index.js';
import { shellInfo } from '../terminal.js';
import { perf, perfInBar, take, VALUE } from '../perf.js';
import { perfCardsHtml, perfRowsHtml, perfDrivesHtml, perfProcessesHtml, perfBarHtml, perfPopHtml, projectFolder, samplesNow, SHOW } from '../views/perf.js';
import { setPage } from './core.js';

let level = -1, folder = null;
// 2: with processes, for the page and the popover; 1: the status bar; 0: nobody is looking.
export async function followPerf() {
  const want = !document.hidden && (showing('performance') || perf.pop) ? 2 : perfInBar() ? 1 : 0, f = projectFolder();
  if (want === level && f === folder) return;
  level = want; folder = f;
  const r = await window.electronAPI.perfWatch(want, f);
  Object.assign(perf, { samples: perf.samples.length > r.samples.length ? perf.samples : r.samples, cores: r.cores, total: r.total });
}
// Not while it's being clicked: the click would be lost.
const fill = (id, html) => { const el = $(id); if (el && !el.matches(':active')) el.innerHTML = html(); };

export function initPerf() {
  window.electronAPI.onPerfSample((s) => {
    take(s);
    fill('perf-status', perfBarHtml);
    if (perf.pop) { fill('perf-pop', perfPopHtml); drawTip(); }
    if (!perf.paused && showing('performance')) { fill('perf-cards', perfCardsHtml); fill('perf-rows', perfRowsHtml); fill('perf-drives', perfDrivesHtml); if (!$('perf-processes')?.matches(':hover, :has(:focus-visible)')) fill('perf-processes', perfProcessesHtml); drawTip(); }
  });
  document.addEventListener('visibilitychange', followPerf); followPerf();
  document.addEventListener('pointermove', (e) => { const el = e.target.closest?.('.perf-chart[data-kind]'); if (!el && !tip) return; tip = el && { kind: el.dataset.kind, pop: !!el.closest('#perf-pop'), x: (e.clientX - el.getBoundingClientRect().left) / el.offsetWidth }; drawTip(); });
  document.addEventListener('pointerdown', (e) => { if (perf.pop && !e.target.closest('#perf-pop, .perf-item')) closePop(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && perf.pop) closePop(); });
}

// ---- the reading under the pointer
let tip = null;
function drawTip() {
  for (const el of document.querySelectorAll('.perf-chart.on')) el.classList.remove('on');
  const el = tip && document.querySelector(`${tip.pop ? '#perf-pop' : '#perf-cards'} .perf-chart[data-kind="${tip.kind}"]`); if (!el) return;
  const samples = tip.pop ? perf.samples : samplesNow(), end = samples.at(-1)?.at, span = el.dataset.minutes * 60_000, want = end - span * (1 - tip.x), value = VALUE[tip.kind];
  let near = null; for (const s of samples) if (value(s) != null && (!near || Math.abs(s.at - want) < Math.abs(near.at - want))) near = s;
  if (!near || Math.abs(near.at - want) > Math.max(6000, span / 60)) return;
  const x = 100 * (1 - (end - near.at) / span), cross = el.querySelector('.perf-cross'), text = el.querySelector('.perf-tip');
  el.classList.add('on'); cross.style.left = `${x}%`;
  text.textContent = `${SHOW[tip.kind](value(near))} at ${new Date(near.at).toLocaleTimeString()}`;
  text.style.left = x < 50 ? `calc(${x}% + 6px)` : ''; text.style.right = x < 50 ? '' : `calc(${100 - x}% + 6px)`;
}

// ---- above the status bar
function closePop() { perf.pop = ''; $('perf-pop')?.remove(); followPerf(); }
function openPop(kind, button) {
  if (perf.pop === kind) return closePop();
  perf.pop = kind; followPerf();
  let el = $('perf-pop');
  if (!el) { el = Object.assign(document.createElement('div'), { id: 'perf-pop', className: 'perf-pop' }); el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Performance'); document.body.append(el); }
  el.innerHTML = perfPopHtml();
  el.style.left = `${Math.max(8, Math.min(button.getBoundingClientRect().left, innerWidth - 348))}px`;
}

export function onPerfSetting(el) {
  if (el.id !== 'set-perf') return false;
  DB.settings.perf = { ...DB.settings.perf, bar: el.checked }; saveDB(); renderStatusBar(); followPerf();
  return true;
}
export const perfActions = {
  'open-performance'() { closePop(); setPage('performance'); followPerf(); },
  'perf-pop'(d, el) { openPop(d.kind, el); },
  'perf-hide'() { closePop(); DB.settings.perf = { ...DB.settings.perf, bar: false }; saveDB(); renderStatusBar(); renderPage('settings'); followPerf(); notify('Hidden. Settings can show it again, and the left bar\'s Performance icon still opens the page.', 'info', 7000); },
  'perf-range'(d) { perf.range = +d.minutes; renderPage('performance'); },
  'perf-pause'() { perf.paused = !perf.paused; perf.frozen = perf.paused ? { samples: [...perf.samples], rows: perf.rows, processes: perf.processes } : null; renderPage('performance'); },
  'perf-sort'(d) { perf.sort = d.by; renderPage('performance'); },
  'perf-process-sort'(d) { perf.processSort = d.by; renderPage('performance'); },
  'perf-everyone'(d) { perf.everyone = !!d.on; renderPage('performance'); },
  async 'perf-copy-kill'(d, el) { await copyText(d.cmd); flashDone(el); notify(`Copied: ${d.cmd}`, 'info', 4000); },
  async 'perf-stop'(d) { const [kind, id] = d.key.split(/:(.*)/s); if (kind === 'task') await window.electronAPI.taskStop(id); else shellInfo(id)?.close(); },
};
