// The list of tabs that were in front (tabhistory.js), drawn over the app in #search-root.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { findReq, methodLabel } from '../store.js';
import { isReq, isFile, isChat, idOf } from '../groups.js';
import { chatTitle } from '../chats.js';
import { baseName, dirName } from '../files.js';
import { PAGE_INFO } from './editors.js';

const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : new Date(t).toLocaleDateString(); };

// { key, at, open } → the same with what it's called and where it is, or null for a page this version doesn't have.
export function described(entry) {
  const id = idOf(entry.key);
  if (isReq(entry.key)) {
    const { p, f, r } = findReq(id);
    return { ...entry, method: methodLabel(r), title: r.name, detail: r.url, where: [p.name, f?.name].filter(Boolean).join(' / ') };
  }
  if (isFile(entry.key)) return { ...entry, icon: 'file', title: baseName(id), detail: dirName(id), where: '' };
  if (isChat(entry.key)) return { ...entry, icon: 'chat', title: chatTitle(id), detail: 'Claude chat', where: '' };
  const page = Object.hasOwn(PAGE_INFO, id) && PAGE_INFO[id];
  return page ? { ...entry, icon: page[1], title: page[0], detail: '', where: '' } : null;
}
// Every word typed has to be in it somewhere.
export function narrowed(items, typed) {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((x) => { const text = [x.method, x.title, x.detail, x.where].join(' ').toLowerCase(); return words.every((w) => text.includes(w)); });
}

export const tabHistoryHtml = () => `<div class="overlay search-overlay" data-action="th-backdrop"><div class="search-box tab-history" role="dialog" aria-label="Tab history">
      <input type="text" id="tab-history-input" placeholder="Tab history: type to narrow it  (↑↓ · Enter · Esc)" aria-label="Narrow the tab history" spellcheck="false" autocomplete="off"/>
      <div id="tab-history-list" class="search-results"></div>
      <div class="tab-history-foot"><span class="hint">Newest first. A time means the tab is closed.</span><button class="btn-ghost small" data-action="th-clear">Clear</button></div></div></div>`;

export const tabHistoryListHtml = (items, at, empty) => items.map((x, i) => `<div class="search-result${i === at ? ' selected' : ''}" data-action="th-pick" data-idx="${i}" title="${esc([x.where, x.detail].filter(Boolean).join('\n') || x.title)}"><div class="search-line">
    ${x.method ? `<span class="method-tag m-${esc(x.method)}">${esc(x.method)}</span>` : icon(x.icon)}<span class="search-title">${esc(x.title)}</span><span class="hint search-path">${esc(x.where || x.detail)}</span>
    <span class="search-right hint">${x.open ? 'open' : esc(ago(x.at))}</span></div></div>`).join('')
  || `<div class="hint" style="padding:12px">${esc(empty)}</div>`;
