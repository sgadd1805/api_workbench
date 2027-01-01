// Automatic cleanup of runs and snapshots (main/retention.js), as the pages see it: its settings, what is pinned, and the words for both.
import { esc } from '../shared/html.js';
import { icon } from '../shared/icons.js';
import { DB, places } from './store.js';

// settings: main/retention.js settings(); pins: kind → Set of ids; editing: the limits as they are on the Stored data page, not yet agreed to
export const kept = { settings: null, pins: { runs: new Set(), pipelines: new Set(), snapshots: new Set() }, editing: null, busy: '' };
export const KINDS = [['runs', 'Recorded runs', 'of each task'], ['pipelines', 'Pipeline runs', 'of each pipeline'], ['snapshots', 'Database snapshots', 'of each set']];
export const LAST = [5, 10, 20, 30, 50, 100, 200, null], DAYS = [7, 14, 30, 60, 90, 180, 365, null];

// Limits set as JSON (api-client.json, Setup as JSON) wait in DB.settings.cleanup until the list of what they would delete was seen and agreed to.
const sameLimits = (a, b) => KINDS.every(([k]) => ['last', 'days'].every((x) => a[k]?.[x] === b[k]?.[x]));
export const wantedLimits = (s = DB.settings) => ({ ...kept.settings?.limits, ...s.cleanup });
export const waiting = () => !!DB.settings.cleanup && !!kept.settings && !sameLimits(wantedLimits(), kept.settings.limits);
// Nothing waits when it is what already counts, or nothing is left of it
export function settleLimits(s) { if (!s.cleanup || !Object.keys(s.cleanup).length || (kept.settings && sameLimits(wantedLimits(s), kept.settings.limits))) delete s.cleanup; }

const api = () => window.electronAPI;
export async function loadKept() {
  const r = await api().retention('state');
  if (r.ok) { kept.settings = r.settings; kept.pins = Object.fromEntries(KINDS.map(([k]) => [k, new Set(r.pins[k])])); }
  return r;
}
export async function setPin(kind, id, on) {
  const r = await api().retention('pin', { kind, id, on });
  if (r.ok) kept.pins[kind][on ? 'add' : 'delete'](id);
  return r;
}
export const isPinned = (kind, id) => kept.pins[kind].has(id);

export function pinButton(kind, id) {
  const on = isPinned(kind, id);
  return `<button class="btn-ghost small pin-btn${on ? ' on' : ''}" data-action="retention-pin" data-kind="${kind}" data-id="${esc(id)}" aria-pressed="${on}" title="${on ? 'Automatic cleanup never deletes it. Click to unpin' : 'Keep it: automatic cleanup never deletes what is pinned'}">${on ? `${icon('pin')} Pinned` : 'Pin'}</button>`;
}

const daysText = (d) => (d === 365 ? '1 year' : `${d} days`);
// '' while nothing is ever deleted by itself. usual: what is kept while the cleanup is off
export function limitsText(kind, usual = null) {
  const s = kept.settings, l = s?.on ? s.limits[kind] : { last: usual, days: null };
  if (!l.last && !l.days) return '';
  const what = kind === 'snapshots' ? 'snapshots' : 'runs';
  return `${s?.on ? 'Automatic cleanup keeps' : 'The app keeps'} ${l.last ? `the last ${l.last}` : 'all'}${l.days ? `${l.last ? ', and none' : ' but those'} older than ${daysText(l.days)}` : ''}. Pinned ${what} stay.`;
}
export const limitsHint = (kind, usual) => { const t = limitsText(kind, usual); return t ? `<p class="hint mt-8">${esc(t)} <button class="link-btn" data-action="open-space">Change</button></p>` : ''; };

// ---- the list of what would be deleted

const LISTS = { runs: 'tasks', pipelines: 'pipelines', snapshots: 'dbSnapshots' }, OWNER = { runs: 'task', pipelines: 'pipeline', snapshots: 'set' }, NOUN = { runs: 'recorded runs', pipelines: 'pipeline runs', snapshots: 'snapshots' };
export function groupName(g) {
  const item = places().flatMap((p) => p[LISTS[g.kind]] || []).find((x) => x.id === g.folder);
  return { name: item?.name || g.name || `Deleted ${OWNER[g.kind]}`, what: `${NOUN[g.kind]}${item ? '' : `, ${OWNER[g.kind]} deleted`}` };
}
export function whyText(g, limits) {
  const l = limits[g.kind], why = new Set(g.gone.map((x) => x.why));
  return [why.has('last') && `beyond the last ${l.last}`, why.has('days') && `older than ${daysText(l.days)}`].filter(Boolean).join(', or ');
}
const ended = (kind, x) => (kind === 'snapshots' ? x.label : x.state === 'finished' ? '✓ exit 0' : x.state === 'passed' ? '✓ passed' : x.state === 'failed' ? `✗ ${!x.exitCode ? 'failed' : `exit ${x.exitCode}`}` : x.state === 'running' ? 'interrupted' : x.state);

export function planHtml(plan, limits, size) {
  const going = plan.groups.filter((g) => g.gone.length), stay = plan.groups.filter((g) => g.pinned);
  const row = (g) => {
    const { name, what } = groupName(g);
    return `<details><summary><span class="grow"><b>${esc(name)}</b> <span class="hint">${esc(what)}</span></span><span class="rt-n">${g.gone.length} of ${g.total}</span><span class="rt-n">${size(g.bytes)}</span><span class="rt-why">${esc(whyText(g, limits))}</span></summary>
      ${g.gone.map((x) => `<div class="rt-item hint"><span class="grow">${esc([new Date(x.at).toLocaleString(), ended(g.kind, x)].filter(Boolean).join(' · '))}</span><span class="rt-n">${size(x.bytes)}</span></div>`).join('')}</details>`;
  };
  return `${going.length ? `<div class="rt-list"><div class="rt-head hint"><span class="grow"></span><span class="rt-n">Deleted</span><span class="rt-n">Size</span><span class="rt-why">Why</span></div>${going.map(row).join('')}</div>` : ''}
    ${stay.length ? `<p class="hint mt-8">Kept although past a limit, because pinned: ${esc(stay.map((g) => `${g.pinned} of ${groupName(g).name}`).join(', '))}.</p>` : ''}
    ${plan.notes.map((n) => `<p class="warn-text mt-8">⚠ ${esc(n)}</p>`).join('')}`;
}

// ---- the part of the Stored data page

const pick = (kind, part, values, value, words, label) => `<select id="rt-${kind}-${part}" aria-label="${esc(label)}">${[...new Set([...values, value])].sort((a, b) => (a ?? Infinity) - (b ?? Infinity)).map((v) => `<option value="${v ?? ''}" ${v === value ? 'selected' : ''}>${esc(words(v))}</option>`).join('')}</select>`;
export function retentionHtml(size) {
  const s = kept.settings; if (!s) return '';
  const form = kept.editing || (waiting() ? wantedLimits() : s.on ? null : s.limits), off = kept.busy ? 'disabled' : '', last = s.lastRun;
  const button = (action, label, cls = 'btn-ghost') => `<button class="${cls} small" data-action="${action}" ${off}>${label}</button>`;
  const buttons = s.on && !form ? `${button('retention-edit', 'Change limits…')}${button('retention-off', 'Turn off')}`
    : `${s.on ? button('retention-cancel', 'Cancel') : ''}${button('retention-plan', kept.busy || 'See what would be deleted…', 'btn-primary')}`;
  const rows = form ? `${waiting() && !kept.editing ? '<p class="warn-text">These limits come from the JSON setup. They count once you have seen what they would delete.</p>' : ''}<div class="rt-form"><span></span><span class="hint">Keep the last</span><span class="hint">And delete when older than</span>
      ${KINDS.map(([k, name, each]) => `<span><b>${name}</b>, ${each}</span>${pick(k, 'last', LAST, form[k].last, (v) => (v === null ? 'All' : String(v)), `${name}: keep the last`)}${pick(k, 'days', DAYS, form[k].days, (v) => (v === null ? 'Never' : daysText(v)), `${name}: delete when older than`)}`).join('')}</div>
      <p class="hint">Always kept: what you pin, the latest run of each task and pipeline, its latest run that worked, and a run that is still going. The snapshots of a recorded run stay and go with that run.</p>
      <p class="hint">${s.on ? 'The limits change once you have seen the list and agreed.' : 'Nothing here is deleted until you have seen the list and turned it on. Until then the app keeps the last 30 runs of each pipeline, as before.'}</p>`
    : `<ul class="rt-limits hint">${KINDS.map(([k, name]) => { const l = s.limits[k]; return `<li>${name}: ${l.last ? `the last ${l.last}` : 'all'}${l.days ? `${l.last ? ', none' : ' but those'} older than ${daysText(l.days)}` : ''}</li>`; }).join('')}</ul>
      <p class="hint">It runs when the app or the VS Code extension opens and after each run. New limits show their list before they count.</p>`;
  return `<section class="rt-card"><div class="rt-top"><h4>Automatic cleanup</h4><span class="task-state ${s.on ? 'ready' : 'stopped'}">${s.on ? '● on' : '○ off'}</span>${s.on && last ? `<span class="hint">Last deleted ${esc(new Date(last.at).toLocaleString())}: ${last.count} ${last.count === 1 ? 'item' : 'items'}, ${size(last.bytes)}</span>` : ''}<span class="grow"></span>${buttons}</div>${rows}</section>`;
}
