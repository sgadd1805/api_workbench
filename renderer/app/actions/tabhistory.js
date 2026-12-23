// The tab history's list: opening it, typing, the keyboard, and going to a tab.
import { $ } from '../../shared/html.js';
import { S } from '../store.js';
import { currentKey, isFile, idOf } from '../groups.js';
import { tabHistory, clearTabHistory } from '../tabhistory.js';
import { tabHistoryHtml, tabHistoryListHtml, described, narrowed } from '../views/tabhistory.js';
import { renderAll } from '../views/index.js';
import { showTab } from './core.js';
import { openFile } from './files.js';

let all = [], shown = [], at = 0;

function draw() {
  const el = $('tab-history-list'); if (!el) return;
  el.innerHTML = tabHistoryListHtml(shown, at, all.length ? 'No tab matches.' : 'No other tabs yet. The ones you open are listed here.');
  el.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
function open() {
  S.search.open = false;
  all = shown = tabHistory(currentKey()).map(described).filter(Boolean); at = 0;
  $('search-root').innerHTML = tabHistoryHtml();
  $('tab-history-input').focus(); draw();
}
const close = () => { $('search-root').innerHTML = ''; };
function pick(i) {
  const key = shown[i]?.key; if (!key) return;
  close();
  if (isFile(key)) openFile(idOf(key)); else showTab(key);
}

export function onTabHistoryInput(el) {
  if (el.id !== 'tab-history-input') return false;
  shown = narrowed(all, el.value); at = 0; draw(); return true;
}
export function onTabHistoryKey(e) {
  const n = shown.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (n) at = (at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; draw(); return true; }
  if (e.key === 'Enter') { pick(at); return true; }
  if (e.key === 'Escape') { close(); return true; }
  return false;
}

export const tabHistoryActions = {
  'tab-history'() { open(); },
  'th-pick'(d) { pick(+d.idx); },
  'th-backdrop'(_d, el, e) { if (e.target === el) close(); },
  'th-clear'() { clearTabHistory(); close(); renderAll(); },
};
