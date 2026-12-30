// The Rally page's Customize panel, above the ticket, which follows each change at once: its fields and sections with a tick, their order,
// and the workspace's other fields to add (rallypage.js).
import { esc } from '../../shared/html.js';
import { rally } from '../rally.js';
import { MOST_EXTRA, isLong, nameIn } from '../rallypage.js';
import { btn } from './gitpage.js';

const TITLES = { fields: 'Fields at the top', top: 'Across the page', left: 'Sections on the left', right: 'Sections on the right' };
// empty: the ids that have nothing to show on this ticket
function rowHtml(layout, where, id, i, empty) {
  const name = esc(nameIn(layout, id)), extra = layout.extra.some((x) => x.id === id), last = i === layout[where].length - 1, on = !layout.hidden.includes(id);
  const step = (by, sign, word, off) => `<button class="btn-ghost small" id="rc-${by < 0 ? 'up' : 'down'}-${esc(id)}" data-action="rc-step" data-id="${esc(id)}" data-by="${by}" aria-disabled="${off}" aria-label="Move ${name} ${word}" title="Move ${word}">${sign}</button>`;
  const across = where === 'fields' || where === 'top' ? '' : `<button class="btn-ghost small" id="rc-across-${esc(id)}" data-action="rc-across" data-id="${esc(id)}" aria-label="Move ${name} to the other column" title="To the other column">${where === 'left' ? '→' : '←'}</button>`;
  return `<li class="rc-row" data-rc="${esc(id)}">${where !== 'top' ? '<span class="pl-grip" draggable="true" title="Drag to change the order" aria-hidden="true">⋮⋮</span>' : ''}<label class="grow"><input type="checkbox" id="rc-on-${esc(id)}" data-action="rc-toggle" data-id="${esc(id)}" ${on ? 'checked' : ''}/> <span>${name}${on && empty.has(id) ? ' <span class="hint">empty here</span>' : ''}</span></label>
    ${extra ? `<button class="btn-ghost small" data-action="rc-remove" data-id="${esc(id)}" aria-label="Remove ${name}" title="Take this field off the page">×</button>` : ''}${across}${layout[where].length > 1 ? step(-1, '↑', 'up', !i) + step(1, '↓', 'down', last) : ''}</li>`;
}
export function moreFieldsHtml(layout) {
  const m = rally.more; if (m.error) return `<p class="error-text">${esc(m.error)}</p>${btn('rc-fields', 'Try again')}`;
  if (!m.fields) return '<p class="hint" role="status">Reading the workspace\'s fields…</p>';
  const q = m.filter.trim().toLowerCase(), have = new Set(layout.extra.map((x) => x.id)), left = m.fields.filter((f) => !have.has(f.id)), hits = left.filter((f) => !q || `${f.name} ${f.id}`.toLowerCase().includes(q));
  if (have.size >= MOST_EXTRA) return `<p class="hint">${MOST_EXTRA} added fields are the most there can be.</p>`;
  const tag = (f) => [f.custom && 'custom', f.on.length === 1 && (f.on[0] === 'story' ? 'stories only' : 'defects only')].filter(Boolean).join(', ');
  return hits.length ? hits.map((f) => `<button class="rl-line" data-action="rc-add" data-id="${esc(f.id)}" title="Add ${esc(f.name)}${isLong(f) ? ', as a section' : ''}"><span class="grow">+ ${esc(f.name)}</span><span class="hint">${tag(f)}</span></button>`).join('') : `<p class="hint">${left.length ? 'No field has that name.' : 'There are no other fields.'}</p>`;
}
export function customizeHtml(layout, empty) {
  const list = (where) => `<div><h4>${TITLES[where]}</h4><ul class="rc-list" data-rc-list="${where}">${layout[where].map((id, i) => rowHtml(layout, where, id, i, empty)).join('')}</ul></div>`;
  return `<section class="rl-card rc-panel" aria-label="Customize this page"><h3><span class="grow">Customize this page</span>${btn('rc-reset', 'Reset', 'Back to how the page comes')}${btn('rc-close', 'Done', '', { cls: 'btn-primary' })}</h3><div class="rl-card-body">
    <p class="hint">For every story, defect and task, on this computer. <i>Empty here</i>: this ticket has nothing to show there. Nothing changes in Rally.</p>
    <div class="rc-cols">${list('fields')}<div>${list('top')}${list('left')}${list('right')}</div>
      <div><h4>Add a field from Rally</h4><input type="text" id="rc-filter" value="${esc(rally.more.filter)}" placeholder="Find a field by name" aria-label="Find a field by name" spellcheck="false" autocomplete="off"/><div class="rc-more" id="rc-more" data-scroll="rc-more">${moreFieldsHtml(layout)}</div></div></div></div></section>`;
}
