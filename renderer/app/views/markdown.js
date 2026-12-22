// Around a Markdown file: the switch between its views, and the list of files that link to it.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { baseName, dirName } from '../files.js';
import { isMarkdown } from '../mdlinks.js';

const VIEWS = [['live', 'Live', 'Edit it as it will look'], ['source', 'Source', 'Edit the plain Markdown'], ['read', 'Reading', 'Read it, without editing (Ctrl/⌘+E goes there and back)']];
export const modeButtons = (doc) => (doc.view && isMarkdown(doc.path) ? `<span class="md-modes" role="group" aria-label="View">${VIEWS.map(([id, label, title]) => `<button data-action="md-mode" data-mode="${id}" class="${doc.mode === id ? 'on' : ''}" aria-pressed="${doc.mode === id}" title="${title}">${label}</button>`).join('')}</span>` : '');

export function drawBacklinks(doc) {
  if (!doc.el) return;
  let el = doc.el.querySelector('.md-backlinks'); const found = doc.linked || [];
  if (!found.length) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.className = 'md-backlinks'; doc.el.append(el); }
  const open = !!DB.settings.mdLinksOpen;
  el.innerHTML = `<button class="md-links-head" data-action="md-links" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 11 })}Linked from ${found.length} file${found.length === 1 ? '' : 's'}</button>
    ${open ? `<div class="md-links-list">${found.map((f) => `<div class="md-links-file"><b>${esc(baseName(f.path))}</b> <span class="hint">${esc(dirName(f.path))}</span></div>${f.lines.map((l) => {
      const from = l.link.at > 60 ? l.link.at - 50 : 0, s = l.text;
      return `<div class="fs-line" data-action="md-links-open" data-path="${esc(f.path)}" data-line="${l.line}" title="${esc(s.trim().slice(0, 500))}"><span class="fs-no">${l.line}</span><span>${from ? '…' : ''}${esc(s.slice(from, l.link.at)).trimStart()}<mark>${esc(s.slice(l.link.at, l.link.at + l.link.length))}</mark>${esc(s.slice(l.link.at + l.link.length, l.link.at + l.link.length + 160))}</span></div>`;
    }).join('')}`).join('')}</div>` : ''}`;
}
