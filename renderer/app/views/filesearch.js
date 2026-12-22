// Searching the text of a project's files (the sidebar's Search view), and opening a file by name (Ctrl/⌘+P).
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { find, baseName, dirName } from '../files.js';
import { noFolderHtml } from './files.js';

const plural = (n, what) => `${n.toLocaleString()} ${what}${n === 1 ? '' : what.endsWith('h') ? 'es' : 's'}`;
const option = (key, label, title) => `<button class="fs-option${find[key] ? ' on' : ''}" data-action="fs-option" data-key="${key}" title="${title}" aria-label="${title}" aria-pressed="${find[key]}">${label}</button>`;

export function fileSearchHtml() {
  const none = noFolderHtml(); if (none) return none;
  return `<div class="fs-form"><div class="fs-query"><input type="text" id="fs-query" placeholder="Search in files" spellcheck="false" autocomplete="off" value="${esc(find.query)}"/>
      ${option('caseSensitive', 'Aa', 'Match case')}${option('word', '<u>ab</u>', 'Whole words')}${option('regex', '.*', 'Regular expression')}</div>
      ${find.replacing ? `<div class="fs-to"><input type="text" id="fs-to" placeholder="Replace with${find.regex ? ' ($1: the first group)' : ''}" spellcheck="false" autocomplete="off" value="${esc(find.to)}"/><button class="btn-ghost small" data-action="fs-replace-all" title="Replace in every file below">All</button></div>` : ''}
      <button class="fs-more" data-action="fs-replacing" aria-expanded="${!!find.replacing}">${icon(find.replacing ? 'chevron-down' : 'chevron-right', { size: 11 })} Replace</button>
      <input type="text" id="fs-include" placeholder="Only in: src, *.java" title="Folders and names to search, with commas between them. * stands for anything." spellcheck="false" value="${esc(find.include)}"/>
      <input type="text" id="fs-exclude" placeholder="Not in: test, *.min.js" title="Folders and names to leave out, with commas between them" spellcheck="false" value="${esc(find.exclude)}"/></div>
    <div id="fs-results" class="fs-results" data-scroll="found">${foundHtml()}</div>`;
}

function lineHtml(path, m) {
  // The sidebar is narrow: the match has to be near the start of what's shown.
  const end = m.at + m.length, from = m.at > 20 ? m.at - 14 : 0;
  return `<div class="fs-line" data-action="fs-open" data-path="${esc(path)}" data-line="${m.line}" data-col="${m.col + 1}" data-length="${m.length}" title="${esc(m.text.trim())}"><span class="fs-no">${m.line}</span><code>${from ? '…' : ''}${esc(m.text.slice(from, m.at))}<mark>${esc(m.text.slice(m.at, end))}</mark>${esc(m.text.slice(end))}</code></div>`;
}
export function foundHtml() {
  if (find.error) return `<p class="gp-pad error-text">${esc(find.error)}</p>`;
  if (!find.query) return '<p class="gp-pad hint">Searches every file git doesn\'t ignore, as you type.</p>';
  const r = find.result; if (!r) return '<p class="gp-pad hint">Searching…</p>';
  if (!r.matches) return '<p class="gp-pad hint">Nothing found.</p>';
  return `<div class="gp-pad hint fs-count">${r.more ? `The first ${r.matches.toLocaleString()} matches` : plural(r.matches, 'match')} in ${plural(r.found.length, 'file')}${r.more ? '. Narrow the search to see the rest.' : ''}</div>
    ${r.found.map(({ path, matches }) => {
      const open = !find.closed.has(path);
      return `<div class="fs-file" data-action="fs-fold" data-path="${esc(path)}" aria-expanded="${open}" title="${esc(path)}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 11 })}<b>${esc(baseName(path))}</b><span class="hint item-name">${esc(dirName(path))}</span>${find.replacing ? `<button class="btn-ghost small fs-one" data-action="fs-replace-file" data-path="${esc(path)}" title="Replace in this file">Replace</button>` : ''}<span class="fs-n">${matches.length}</span></div>${open ? matches.map((m) => lineHtml(path, m)).join('') : ''}`;
    }).join('')}`;
}
export function renderFound() {
  const el = $('fs-results'); if (!el) return;
  const top = el.scrollTop; el.innerHTML = foundHtml(); el.scrollTop = top;
}

// ---- by name. items: [{ path (from the folder), open }]
export function finderHtml(query) {
  return `<div class="overlay search-overlay" data-action="ff-backdrop"><div class="search-box">
      <input type="text" id="file-find-input" placeholder="File name, or part of its path  (name:42 goes to line 42, @ lists this file's symbols)" spellcheck="false" autocomplete="off" value="${esc(query)}"/>
      <div id="ff-results" class="search-results"></div></div></div>`;
}
export const finderListHtml = (items, at, empty) => items.map((x, i) => (x.symbol ? `<div class="search-result${i === at ? ' selected' : ''}" data-action="ff-pick" data-idx="${i}"><div class="search-line" style="padding-left:${x.symbol.level * 14}px"><span class="search-kind">${esc(x.symbol.kind)}</span><span class="search-title">${esc(x.symbol.name)}</span><span class="search-right hint">${x.symbol.line}</span></div></div>` : `<div class="search-result${i === at ? ' selected' : ''}" data-action="ff-pick" data-idx="${i}"><div class="search-line">${icon('file')}<span class="search-title">${esc(baseName(x.path))}</span><span class="hint search-path">${esc(dirName(x.path))}</span>${x.open ? '<span class="search-right hint">open</span>' : ''}</div></div>`)).join('')
  || `<div class="hint" style="padding:12px">${esc(empty)}</div>`;
