// The Setup as JSON page (S.page === 'setupjson'; actions/setupjson.js): on the left what can be set, next to it its text in an editor, and after Review
// changes… what the edits would do.
import { esc } from '../../shared/html.js';
import { DB, GENERAL, project } from '../store.js';
import { APP, scopeName } from '../setupjson.js';
import { setupItemHtml } from './setup.js';
import { btn } from './gitpage.js';

// One for each text that was opened: { shown, text, view, top, review: { plan, off, text } | null, issue: { line, text } | null, done: { text, undo } | null }
export const texts = new Map();
export const J = { id: null }; // which one is in front
const titleOf = (id) => (id === APP ? 'App settings' : id === GENERAL ? 'No project' : project(id)?.name || '');
export const dirty = (t) => !!t && t.text !== t.was;

function listHtml() {
  const one = (id) => `<button class="sj-scope${J.id === id ? ' on' : ''}" data-action="sj-scope" data-id="${esc(id)}" ${J.id === id ? 'aria-current="true"' : ''}>${esc(titleOf(id))}${dirty(texts.get(id)) ? '<span class="sj-dot" title="Edited, not made yet"></span>' : ''}</button>`;
  return `<nav class="sj-list" aria-label="What to set" data-scroll="sj-list">${one(APP)}<div class="side-list-title">Projects</div>${DB.projects.map((p) => one(p.id)).join('')}${one(GENERAL)}</nav>`;
}
export function footHtml(t) {
  const on = dirty(t), busy = !t.view;
  return `${btn('sj-review', 'Review changes…', '', { cls: 'btn-primary', off: busy || !on || !!t.issue })}${btn('sj-undo', 'Undo my edits', 'Back to what is set now', { off: !on })}
    ${t.issue ? `<button class="link-btn sj-issue error-text" data-action="sj-line" title="Go to this line">Line ${t.issue.line}: ${esc(t.issue.text)}</button>` : t.done && !on ? `<span class="assert-pass" role="status">${esc(t.done.text)}</span>${t.done.undo ? btn('sj-take-back', 'Undo') : ''}` : ''}
    <span class="grow"></span><span class="hint">Passwords and secret values stay out of the JSON</span>`;
}
function reviewHtml(t) {
  const { plan, off } = t.review, { items, problems, warnings } = plan, name = scopeName(J.id), n = items.filter((x) => !off.includes(x.key)).length, back = btn('sj-back', 'Back to the JSON');
  const count = (x) => `${x} change${x === 1 ? '' : 's'}`, head = (text) => `<div class="page-head"><h3>${esc(titleOf(J.id))}: ${text}</h3></div>`;
  if (problems.length) return `${head('this can\'t be done')}<p class="error-text">${esc(problems[0])}</p><div class="ai-row">${back}</div>`;
  const notes = warnings.length ? `<ul class="sj-notes warn-text">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
  if (!items.length) return `${head('nothing changes')}<p class="hint">The edited text means the same as what is set now.</p>${notes}<div class="ai-row">${back}</div>`;
  return `${head(count(items.length))}<section class="ai-ask su-ask" aria-label="What changes"><b>${items.length === 1 ? 'Make this change' : `Make these ${items.length} changes`} to ${esc(name)}?</b>
    ${items.map((x) => `<div class="su-item${off.includes(x.key) ? ' su-off' : ''}"><input type="checkbox" data-sj-item="${esc(x.key)}" aria-label="${esc(`${x.what} ${x.name}`)}" ${off.includes(x.key) ? '' : 'checked'}/><div>${setupItemHtml(x)}</div></div>`).join('')}
    ${notes}<div class="ai-row">${btn('sj-make', t.making ? 'Working…' : `Make ${count(n)}`, '', { cls: 'btn-primary', off: !n || t.making })}${back}</div></section>`;
}
export function setupJsonPageHtml() {
  const t = texts.get(J.id);
  const main = !t ? '' : t.review ? `<div class="sj-review" data-scroll="sj-review">${reviewHtml(t)}</div>`
    : `<div class="page-head"><h3>Setup as JSON: ${esc(titleOf(J.id))}</h3><span class="grow"></span>${btn('sj-load', 'Load a file…', 'Adds what an api-client.json holds to this text, to look at first')}${btn('sj-save', 'Save as a file…')}</div>
      <div class="sj-editor" id="sj-editor">${t.error ? `<p class="error-text">${esc(t.error)}</p>` : ''}</div><div class="sj-foot" id="sj-foot">${footHtml(t)}</div>`;
  return `<div class="sj-page">${listHtml()}<div class="sj-main">${main}</div></div>`;
}
// The editor is kept while the page around it is drawn again.
export function placeJsonEditor(el) {
  const box = el.querySelector('#sj-editor'), t = texts.get(J.id); if (!box || !t?.view) return;
  const { view, top, focused } = t; box.append(view.dom); view.setRoot(el.ownerDocument); view.requestMeasure();
  if (top) [view.scrollDOM.scrollTop, view.scrollDOM.scrollLeft] = top;
  if (focused) view.focus();
}
export function leaveJsonEditor(el) { const t = texts.get(J.id), v = t?.view; if (!v || !el.contains(v.dom)) return; t.top = [v.scrollDOM.scrollTop, v.scrollDOM.scrollLeft]; t.focused = v.hasFocus; }
