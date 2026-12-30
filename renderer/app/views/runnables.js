// Labels and tags of tasks and pipelines: in the lists, and their fields.
import { esc } from '../../shared/html.js';
import { S } from '../store.js';
import { tagsIn } from '../runnables.js';

// The tag the lists are narrowed to, while something here has it
export const shownTag = (p) => (S.tasks.tag && [...p.tasks, ...p.pipelines].some((x) => x.tags.includes(S.tasks.tag)) ? S.tasks.tag : '');
export function tagBarHtml(p) {
  const tags = tagsIn(p), now = shownTag(p); if (!tags.length) return '';
  return `<div class="note-tagbar task-tagbar" role="group" aria-label="Show only one tag">${tags.map(({ tag, count }) => `<button class="note-tag-btn${tag === now ? ' active' : ''}" data-action="task-tag" data-tag="${esc(tag)}" aria-pressed="${tag === now}">#${esc(tag)} <span class="hint">${count}</span></button>`).join('')}</div>`;
}
export const tagsHtml = (x) => (x.tags?.length ? `<div class="note-tags">${x.tags.map((t) => `<span class="note-tag">#${esc(t)}</span>`).join('')}</div>` : '');
export const tagFieldsHtml = (id, x) => `<div class="spec-row"><label class="hint net-label" for="${id}-label">Label</label><input type="text" id="${id}-label" value="${esc(x.label)}" placeholder="what it is for, e.g. Fills the test database with orders" class="grow"/></div>
    <div class="spec-row"><label class="hint net-label" for="${id}-tags">Tags</label><input type="text" id="${id}-tags" value="${esc(x.tags.join(', '))}" placeholder="smoke, orders  (with commas between; Claude can run all with one tag)" spellcheck="false" class="grow"/></div>`;
