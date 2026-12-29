// A single form dialog.
// spec: { title, ok?, hint?, html? (trusted markup from our own code), wide?, fields: [Field], onOk(values),
//         cancel? (show Cancel even without fields; a string is its label),
//         danger?: { label, run() } (a red button on the left, e.g. Delete; closes the dialog first) };
// values are keyed by field key.
// Field: { key, label, value?, type?: 'text' | 'password' | 'textarea' | 'secret' (several lines, hidden) | 'select' | 'radio' | 'checklist', options?, suggest?: [value] for a text field,
//          or 'time' | 'number' | 'note' (no value: a place for follow() to write in); hint? (a line below it); inline?: a radio or checklist in one row;
//          placeholder?, when?: [key, value] (only shown while that select or radio has that value) or (get) => bool, get(key) being a field's value }
// follow?(get, put): called at the start and at each change; put(key, trusted markup) fills a 'note', put.suggest(key, [value]) a text field's list
//   select options: strings or { value, label }
//   radio options: { value, label, hint? }
//   checklist options: [{ value, label, checked? }]; its value is the array of checked values
import { $, esc } from '../shared/html.js';
import { S } from './store.js';

export function openModal(spec) { S.modal = spec; renderModal(); }
export function closeModal() { S.modal = null; renderModal(); }

const opt = (o) => (typeof o === 'string' ? { value: o, label: o } : o);

function fieldHtml(f) {
  const id = `mf-${f.key}`;
  switch (f.type) {
    case 'textarea': return `<textarea id="${id}" rows="8">${esc(f.value || '')}</textarea>`;
    case 'secret': return `<textarea id="${id}" class="secret-text" rows="4" autocomplete="off" spellcheck="false">${esc(f.value || '')}</textarea>`;
    case 'select': return `<select id="${id}">${f.options.map(opt).map((o) =>
      `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    case 'radio': return `<div id="${id}" class="radio-list${f.inline ? ' inline' : ''}" role="radiogroup" aria-label="${esc(f.label)}">${f.options.map((o) =>
      `<label><input type="radio" name="${id}" value="${esc(o.value)}" ${o.value === f.value ? 'checked' : ''}/> <span class="grow">${esc(o.label)}</span>${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ''}</label>`).join('')}</div>`;
    case 'checklist': return `<div id="${id}" class="checklist${f.inline ? ' inline' : ''}">${f.options.length ? f.options.map((o) =>
      `<label><input type="checkbox" value="${esc(o.value)}" ${o.checked ? 'checked' : ''}/> <span>${esc(o.label)}</span></label>`).join('') : '<span class="hint">Nothing to choose from.</span>'}</div>`;
    case 'note': return `<div id="${id}" class="modal-note"></div>`;
    case 'time': case 'number': return `<input type="${f.type}" id="${id}" value="${esc(f.value ?? '')}" ${f.type === 'number' ? 'min="1"' : ''} class="modal-short"/>`;
    case 'password': return `<input type="password" id="${id}" autocomplete="new-password" placeholder="${esc(f.placeholder || '')}" value="${esc(f.value || '')}"/>`;
    default: return `<input type="text" id="${id}" placeholder="${esc(f.placeholder || '')}" value="${esc(f.value || '')}"${f.suggest ? ` list="${id}-list"/><datalist id="${id}-list">${f.suggest.map((x) => `<option value="${esc(x)}"></option>`).join('')}</datalist>` : '/>'}`;
  }
}

function fieldValue(f) {
  const el = $('mf-' + f.key);
  if (f.type === 'checklist') return [...el.querySelectorAll('input:checked')].map((i) => i.value);
  if (f.type === 'radio') return el.querySelector('input:checked')?.value ?? '';
  return el.value;
}

export function renderModal() {
  const root = $('modal-root');
  const m = S.modal;
  if (!m) { root.innerHTML = ''; return; }
  root.innerHTML = `<div class="overlay"><div class="modal${m.wide ? ' wide' : ''}"><h3>${esc(m.title)}</h3>
    ${m.hint ? `<p class="mb-8 hint">${esc(m.hint)}</p>` : ''}${m.html || ''}
    ${m.fields.map((f) => `<div class="field" data-field="${esc(f.key)}"><label class="hint">${esc(f.label)}</label>${fieldHtml(f)}${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`).join('')}
    <div class="modal-actions">${m.danger ? `<button class="btn-ghost danger-text" data-action="modal-danger" style="margin-right:auto">${esc(m.danger.label)}</button>` : ''}${m.fields.length || m.cancel ? '<button class="btn-ghost" data-action="modal-cancel">' + esc(typeof m.cancel === 'string' ? m.cancel : 'Cancel') + '</button>' : ''}
    <button class="btn-primary" data-action="modal-ok">${esc(m.ok || 'OK')}</button></div></div></div>`;
  const shows = m.fields.filter((f) => f.when);
  const get = (key) => fieldValue(m.fields.find((x) => x.key === key));
  const update = () => shows.forEach((f) => { root.querySelector(`[data-field="${f.key}"]`).hidden = typeof f.when === 'function' ? !f.when(get) : get(f.when[0]) !== f.when[1]; });
  if (shows.length) { update(); root.querySelector('.modal').addEventListener('change', update); }
  if (m.follow) {
    const put = (key, html) => { const el = $(`mf-${key}`); if (S.modal === m && el) el.innerHTML = html; };
    put.suggest = (key, list) => { const el = $(`mf-${key}-list`); if (S.modal === m && el) el.innerHTML = list.map((x) => `<option value="${esc(x)}"></option>`).join(''); };
    for (const ev of ['input', 'change']) root.querySelector('.modal').addEventListener(ev, () => m.follow(get, put));
    m.follow(get, put);
  }
  (root.querySelector('input:checked') || root.querySelector('input,textarea,select') || root.querySelector('[data-action=modal-ok]'))?.focus();
}

export function runModalDanger() { const m = S.modal; closeModal(); m?.danger?.run(); }

// Closes the dialog and runs its onOk with the entered values.
export function submitModal() {
  const m = S.modal; if (!m) return;
  const values = Object.fromEntries(m.fields.map((f) => [f.key, fieldValue(f)]));
  closeModal();
  m.onOk?.(values);
}
