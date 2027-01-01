// The Settings check page (views/settingscheck.js): its setup, running the check (main/settingscheck.js), and what is done with a setting.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { currentPlace, saveDB, uid } from '../store.js';
import { asText, checkDef, checkOf, folderOf, hideValues, newEnvironment, problemOf, settingsSetup, wordsOf } from '../settingscheck.js';
import { renderPage, pageEl } from '../views/index.js';
import { openSettingHtml, settingsRowsHtml } from '../views/settingscheck.js';
import { keepingPlace } from '../views/keep.js';
import { showing } from '../groups.js';
import { setPage } from './core.js';
import { openFile } from './files.js';

const api = () => window.electronAPI, now = () => checkOf(currentPlace().id);
function draw() { if (!showing('settingscheck')) return; const el = pageEl('settingscheck'); if (el) keepingPlace(el, () => renderPage('settingscheck')); else renderPage('settingscheck'); }

// What is in the code folder. A new setup starts with an environment for each profile that is found there.
async function look(p, c) {
  const s = c.draft, root = folderOf(p, s), mine = c.looked = { state: 'reading' }; if (!root) { c.looked = null; draw(); return; }
  draw(); const r = await api().settingsCheck('look', { root, service: s.service }); if (c.looked !== mine) return;
  c.looked = r; if (r.ok && !p.settingsCheck && !s.environments.length) s.environments = r.profiles.filter((x) => !/^(default|local)$/i.test(x)).slice(0, 4).map((x) => newEnvironment({ name: x.charAt(0).toUpperCase() + x.slice(1), profiles: x }));
  draw();
}
async function run(p) {
  const c = checkOf(p.id); if (c.run || !p.settingsCheck) return;
  const id = c.run = uid(); c.result = null; draw();
  let r; try { r = await api().settingsCheck('check', { id, ...checkDef(p, settingsSetup(p.settingsCheck)) }); } catch (err) { r = { ok: false, error: err.message }; }
  if (c.run !== id) return; // stopped, or its tab was closed
  c.run = ''; c.result = r; if (r.ok && !r.rows.some((x) => x.name === c.open)) c.open = '';
  if (r.kind === 'services') edit(p, c);
  draw();
}
function edit(p, c) { c.draft = settingsSetup(p.settingsCheck); look(p, c); }
function move(d, by) { const { order } = now().draft, i = +d.index, [x] = order.splice(i, 1); order.splice(i + by, 0, x); draw(); }
// One setting was clicked: the list keeps its place.
function showOpen() {
  const p = currentPlace(), c = now(), box = document.getElementById('sc-open'); if (!box) return;
  box.innerHTML = openSettingHtml(p); for (const row of document.querySelectorAll('.sc-table .lb-row')) row.classList.toggle('active', row.dataset.name === c.open);
}

export const settingsCheckActions = {
  'open-settingscheck'() { const p = currentPlace(), c = now(); if (!p.settingsCheck && !c.draft) c.draft = settingsSetup(null); setPage('settingscheck'); return c.draft && !c.looked ? look(p, c) : null; },
  'sc-check': () => run(currentPlace()),
  'sc-stop'() { const c = now(), id = c.run; c.run = ''; api().settingsCheck('cancel', { id }); draw(); },
  'sc-edit'() { edit(currentPlace(), now()); },
  'sc-cancel'() { const c = now(); c.draft = null; c.looked = null; draw(); },
  'sc-save'() {
    const p = currentPlace(), c = now(), problem = problemOf(p, c.draft); if (problem) return notify(problem, 'error');
    p.settingsCheck = c.draft; c.draft = null; c.looked = null; saveDB(); return run(p);
  },
  async 'sc-folder'() { const p = currentPlace(), c = now(), f = await api().pickFolder(); if (!f || !c.draft) return; Object.assign(c.draft, { codeFolder: f, service: '' }); await look(p, c); },
  'sc-env-new'() { const { environments } = now().draft; environments.push(newEnvironment()); draw(); document.getElementById(`sc-name-${environments.length - 1}`)?.focus(); },
  'sc-env-delete'(d) { now().draft.environments.splice(+d.index, 1); draw(); },
  'sc-up': (d) => move(d, -1),
  'sc-down': (d) => move(d, 1),
  'sc-status'(d) { now().status = d.status; draw(); },
  'sc-open'(d) { const c = now(); c.open = d.name; showOpen(); document.getElementById('sc-open')?.scrollIntoView({ block: 'nearest' }); },
  'sc-close'() { now().open = ''; showOpen(); },
  'sc-expected'() { const p = currentPlace(), { open } = now(), s = p.settingsCheck; s.expected = s.expected.includes(open) ? s.expected.filter((x) => x !== open) : [...s.expected, open]; saveDB(); draw(); },
  'sc-hide'() { const p = currentPlace(), c = now(), r = c.result.rows.find((x) => x.name === c.open); if (!r) return; p.settingsCheck.hide = [...wordsOf(p.settingsCheck.hide), r.name].join(', '); hideValues(r); saveDB(); draw(); },
  async 'sc-copy'() { await copyText(asText(now(), currentPlace().settingsCheck.expected)); notify('Copied'); },
  'sc-place': (d) => openFile(d.path, { at: { line: +d.line || 1, col: 1, length: 0 }, keep: true }),
};

export function onSettingsCheckInput(el) {
  const c = now();
  if (el.id === 'sc-find') { c.find = el.value; const box = document.getElementById('sc-rows'); if (box) box.innerHTML = settingsRowsHtml(currentPlace()); return true; }
  if (el.tagName === 'SELECT' || !c.draft) return false;
  if (el.dataset?.sc) c.draft[el.dataset.sc] = el.value;
  else if (el.dataset?.scEnv) c.draft.environments[+el.dataset.index][el.dataset.scEnv] = el.value;
  else return false;
  // Save is there as soon as nothing keeps it from working.
  const save = document.querySelector('[data-action="sc-save"]'), problem = problemOf(currentPlace(), c.draft); if (save) { save.disabled = !!problem; save.title = problem; }
  return true;
}
export function onSettingsCheckChange(el) {
  const p = currentPlace(), c = now(); if (!c.draft) return false;
  if (el.dataset?.sc === 'codeFolder') { c.draft.service = ''; look(p, c); return true; }
  if (el.dataset?.sc === 'service') { c.draft.service = el.value; look(p, c); return true; }
  if (el.dataset?.scEnv === 'databaseId') { c.draft.environments[+el.dataset.index].databaseId = el.value; return true; }
  return !!(el.dataset?.sc || el.dataset?.scEnv);
}
