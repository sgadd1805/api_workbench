// The Local AWS page (views/localaws.js): its setup, what is created, starting and stopping (main/localaws.js), and the names found in the code.
import { copyText, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { notify } from '../../shared/notify.js';
import { DB, currentPlace, saveDB } from '../store.js';
import { KEY_TYPES, KINDS, RELEASES, fieldsOf, itemProblem, localAwsDef, localAwsSetup, localAwsView, newDraft, newItem, programs, runningPlaces, setupProblem } from '../localaws.js';
import { showsLocal } from '../aws.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { renderPage, renderStatusBar, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { showing } from '../groups.js';
import { setPage } from './core.js';
import { openFile } from './files.js';
import { awsActions, localChanged, useLocal } from './aws.js';
import { s3Actions } from './s3.js';
import { sqsActions } from './sqs.js';
import { dynamoActions } from './dynamo.js';

const api = () => window.electronAPI, now = () => localAwsView(currentPlace().id);
function draw() { renderStatusBar(); if (!showing('localaws')) return; const el = pageEl('localaws'); if (el) keepingPlace(el, () => renderPage('localaws')); else renderPage('localaws'); }

let wired = null;
// Which ones run: also after the window was reloaded, and when a task started one.
const wire = () => (wired ||= (async () => {
  const take = (s) => { const v = localAwsView(s.id), was = v.state.state; if (s.state === 'starting' || (s.state === 'stopped' && was !== 'stopped')) v.changed.clear(); if (s.state !== 'stopped') v.error = null; v.state = s; if (was !== s.state && showsLocal(s.id)) localChanged(s.id); };
  api().onLocalAwsState((s) => { take(s); draw(); });
  const r = await api().localAws('states'); if (r.ok) for (const s of r.all) take(s);
  draw();
})());
export const initLocalAws = () => { wire(); };

async function look(p, v) {
  if (!p.codeFolder) { v.looked = null; return; }
  const mine = v.looked = { state: 'reading' }; draw();
  const r = await api().localAws('look', { root: p.codeFolder, tasks: p.tasks.map(({ id, cwd }) => ({ id, cwd })) }); if (v.looked !== mine) return;
  v.looked = r; draw();
}
function edit(p, v) { v.draft = newDraft(p); v.checked = null; }
// Another project came to the front.
export function followLocalAws() { if (!showing('localaws')) return; const p = currentPlace(), v = now(); if (!v.looked && p.codeFolder) look(p, v); }
async function run(op, p, v) {
  if (v.busy) return; v.busy = op; v.error = null; draw();
  try { const r = await api().localAws(op, op === 'stop' ? { id: p.id } : localAwsDef(p)); if (!r.ok) v.error = r; } finally { v.busy = ''; draw(); }
}
// What was added while it runs is created right away.
async function create(p, v, items) { if (v.state.state !== 'running') return; const r = await api().localAws('add', { id: p.id, root: p.codeFolder || '', items }); if (!r.ok) notify(r.error, 'error'); }

const FIELD = {
  deadLetter: { label: 'Queue for messages that fail too often (empty: none)' }, tries: { label: 'After how many tries', type: 'number' }, queues: { label: 'Queues that get its messages, separated by commas' },
  key: { label: 'Key (partition key)', placeholder: 'e.g. customerId' }, keyType: { label: 'Type of the key', type: 'select' }, sort: { label: 'Sort key (empty: none)' }, sortType: { label: 'Type of the sort key', type: 'select' },
  folder: { label: 'Folder with files to put in it (empty: none)', placeholder: 'e.g. test-data/invoices' }, secure: { label: 'Kind', type: 'select' },
  value: { label: 'Value (empty: a made-up one)', hint: 'Use a made-up value. It\'s saved with the project, and left out of project files.' },
};
const FILE = { queue: 'File with messages: a JSON list, or one JSON value a line (empty: none)', table: 'File with items: a JSON list (empty: none)' };
function itemModal(p, v, it, { fresh = false, typed = {} } = {}) {
  const { items } = p.localAws, was = { ...it, ...typed }, queues = items.filter((x) => x.kind === 'queue' && x.id !== it.id).map((x) => x.name);
  const fields = fieldsOf(it.kind).map((key) => {
    const f = { key, value: String(was[key] ?? ''), ...FIELD[key], ...(key === 'file' && { label: FILE[it.kind], placeholder: 'e.g. test-data/orders.json' }) };
    if (key === 'keyType' || key === 'sortType') f.options = KEY_TYPES.map(([value, label]) => ({ value, label }));
    if (key === 'secure') { f.options = [{ value: '', label: 'Plain text' }, { value: '1', label: 'Secure string, hidden' }]; f.value = was.secure ? '1' : ''; }
    if (key === 'deadLetter') f.suggest = queues;
    if (key === 'value' && it.kind === 'secret') f.type = 'secret';
    return f;
  });
  const clean = (f) => { const out = { ...it }; for (const [k, x] of Object.entries(f)) out[k] = k === 'value' ? x : k === 'secure' ? !!x : k === 'tries' ? Math.min(1000, Math.max(1, Math.round(+x) || 3)) : x.trim(); return out; };
  openModal({ title: fresh ? `Add a ${KINDS[it.kind].toLowerCase().replace('dynamodb', 'DynamoDB').replace('s3', 'S3')}` : `${KINDS[it.kind]} ${it.name}`, ok: fresh ? 'Add' : 'Save',
    hint: ['queue', 'table', 'bucket'].includes(it.kind) ? 'Files are looked for in the project\'s code folder, or give their whole path. They are read at each start.' : '',
    fields: [{ key: 'name', label: 'Name', value: was.name }, ...fields],
    ...(!fresh && { danger: { label: 'Delete', run() { undoable(`${it.name} is off the list`, () => { const a = p.localAws; a.items = a.items.filter((x) => x.id !== it.id); }); } } }),
    onOk(f) {
      const next = clean(f), problem = itemProblem(next, p.localAws.items); if (problem) { notify(problem, 'error'); itemModal(p, v, it, { fresh, typed: next }); return; }
      const list = p.localAws.items, i = list.findIndex((x) => x.id === it.id), same = i >= 0 && JSON.stringify(list[i]) === JSON.stringify(next);
      if (i >= 0) list[i] = next; else list.push(next);
      saveDB(); if (fresh || (!same && v.state.results?.find((x) => x.id === next.id)?.state === 'failed')) create(p, v, [next]); else if (!same) v.changed.add(next.id);
      draw();
    } });
}

export const localAwsActions = {
  'open-localaws'() { const p = currentPlace(), v = now(); wire(); if (!p.localAws && !v.draft) edit(p, v); setPage('localaws'); return v.looked ? null : look(p, v); },
  'la-start': () => run('start', currentPlace(), now()),
  'la-stop': () => run('stop', currentPlace(), now()),
  'la-renew': () => run('renew', currentPlace(), now()),
  'la-setup'() { edit(currentPlace(), now()); draw(); },
  'la-cancel'() { now().draft = null; draw(); },
  'la-save'() {
    const p = currentPlace(), v = now(), { setup: s, programs: mine, tasks } = v.draft, problem = setupProblem(s, mine); if (problem) return notify(problem, 'error');
    p.localAws = { ...s, port: Number(s.port) || 4566, region: s.region.trim(), address: s.address.trim(), items: p.localAws?.items || [] };
    DB.settings.localAws = { floci: mine.floci.trim(), python: mine.python.trim() };
    for (const t of p.tasks) t.localAws = tasks.includes(t.id);
    v.draft = null; v.error = null; saveDB(); draw();
    return v.state.state === 'stopped' ? null : notify('Saved. The program, port and region count from the next start');
  },
  async 'la-choose'(d) {
    const p = currentPlace(), v = now(), f = await api().pickFile({ title: d.key === 'floci' ? 'The Floci program' : 'The Python program' }); if (!f || !v.draft) return;
    v.draft.programs[d.key] = f; v.checked = null; if (p === currentPlace()) draw();
  },
  async 'la-check'() {
    const v = now(), { setup: s, programs: mine } = v.draft, asked = v.checked = { busy: true }; draw();
    const r = await api().localAws('check', { kind: s.kind, program: s.kind === 'floci' ? mine.floci.trim() : mine.python.trim(), address: s.address }); if (v.checked === asked) { v.checked = r; draw(); }
  },
  async 'la-copy-link'() { await copyText(RELEASES); notify('Copied'); },
  async 'la-copy'() { await copyText(now().state.url || ''); notify('Copied'); },
  'la-port'(d) { const p = currentPlace(), v = now(); p.localAws.port = +d.port; saveDB(); return run('start', p, v); },
  async 'la-log'() {
    const r = await api().localAws('log', { id: currentPlace().id }); if (!r.ok) return notify(r.error, 'error');
    return openModal({ title: 'The stand-in\'s log', wide: true, fields: [], ok: 'Close', html: r.lines.length ? `<pre class="jc-lines">${esc(r.lines.join('\n'))}</pre>` : '<p class="hint">It has written nothing.</p>' });
  },
  'la-add'() {
    const p = currentPlace(), v = now();
    openModal({ title: 'What to create', ok: 'Next…', fields: [{ key: 'kind', label: 'Kind', type: 'radio', value: 'queue', options: Object.entries(KINDS).map(([value, label]) => ({ value, label })) }], onOk: ({ kind }) => itemModal(p, v, newItem(kind), { fresh: true }) });
  },
  'la-edit'(d) { const p = currentPlace(), it = p.localAws.items.find((x) => x.id === d.id); if (it) itemModal(p, now(), it); },
  // A table needs the name of its key; the others can be created by their name alone.
  'la-take'(d) {
    const p = currentPlace(), v = now(), it = newItem(d.kind, { name: d.name }); if (d.kind === 'table') return itemModal(p, v, it, { fresh: true });
    const problem = itemProblem(it, p.localAws.items); if (problem) return notify(problem, 'error');
    p.localAws.items.push(it); saveDB(); draw(); return create(p, v, [it]);
  },
  'la-look': () => look(currentPlace(), now()),
  'la-place': (d) => openFile(d.path, { at: { line: +d.line || 1, col: 1, length: 0 }, keep: true }),
  'la-inside'(d) { useLocal(currentPlace(), true); return { ...s3Actions, ...sqsActions, ...dynamoActions, ...awsActions }[d.page]?.(); },
};

const saveState = () => { const v = now(), b = document.querySelector('[data-action="la-save"]'), problem = setupProblem(v.draft.setup, v.draft.programs); if (b) { b.disabled = !!problem; b.title = problem; } };
export function onLocalAwsInput(el) {
  const v = now(); if (!v.draft || el.type === 'radio' || el.type === 'checkbox' || el.tagName === 'SELECT') return false;
  if (el.dataset?.la) v.draft.setup[el.dataset.la] = el.value; else if (el.dataset?.laProgram) { v.draft.programs[el.dataset.laProgram] = el.value; v.checked = null; } else return false;
  saveState(); return true;
}
export function onLocalAwsChange(el) {
  const v = now(); if (!v.draft) return false; const { setup, tasks } = v.draft;
  if (el.dataset?.laTask) { const id = el.dataset.laTask; v.draft.tasks = el.checked ? [...tasks, id] : tasks.filter((x) => x !== id); return true; }
  if (el.dataset?.la === 'kind') { setup.kind = el.value; v.checked = null; draw(); return true; }
  if (el.dataset?.la === 'keep') { setup.keep = !!el.value; return true; }
  return !!(el.dataset?.la || el.dataset?.laProgram);
}
// Status bar, so one that is still running isn't forgotten.
export function localAwsStatusItem() {
  const n = runningPlaces().length; return n ? `<button class="status-item" data-action="open-localaws" title="Local AWS: a stand-in for AWS on this computer">${icon('localcloud')} Local AWS${n > 1 ? ` (${n})` : ''}</button>` : '';
}
