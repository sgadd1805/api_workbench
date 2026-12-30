// Customizing the Rally ticket's page: each change is kept at once (rallypage.js) and the page behind the panel follows.
import { $ } from '../../shared/html.js';
import { DB, saveDB } from '../store.js';
import { rally } from '../rally.js';
import { added, layoutOf, listWith, placed, removed, stepped, toggled } from '../rallypage.js';
import { moreFieldsHtml } from '../views/rallycustomize.js';

let page = null; // { rerender, reread }: actions/rally.js
export const bindCustomize = (x) => { page = x; };
const layout = () => layoutOf(DB.settings.rally?.page);
function keep(next) { DB.settings.rally.page = next; saveDB(); page.rerender(); }
const drawMore = () => { const el = $('rc-more'); if (el) el.innerHTML = moreFieldsHtml(layout()); };

// The fields stories and defects have in this workspace, read once for each
async function readFields() {
  const workspace = DB.settings.rally.workspace.id, m = rally.more; if (m.workspace === workspace && (m.fields || m.reading)) return;
  Object.assign(m, { workspace, fields: null, error: '', reading: true }); drawMore();
  const r = await window.electronAPI.rally('fields', { server: rally.server.id, workspace });
  if (rally.more !== m || m.workspace !== workspace) return;
  Object.assign(m, r.ok ? { fields: r.fields } : { error: `The workspace's fields could not be read: ${r.error}` }, { reading: false }); drawMore();
}

export const customizeActions = {
  'rally-customize'() { rally.customizing = !rally.customizing; page.rerender(); if (rally.customizing) { document.querySelector('.rl-main')?.scrollTo(0, 0); return readFields(); } return null; },
  'rc-close'() { rally.customizing = false; page.rerender(); },
  'rc-reset'() { delete DB.settings.rally.page; saveDB(); page.rerender(); },
  'rc-fields'() { return readFields(); },
  'rc-toggle'(d) { keep(toggled(layout(), d.id)); },
  'rc-step'(d) { keep(stepped(layout(), d.id, Number(d.by))); },
  'rc-across'(d) { const l = layout(); keep(placed(l, d.id, listWith(l, d.id) === 'left' ? 'right' : 'left')); },
  'rc-remove'(d) { keep(removed(layout(), d.id)); },
  'rc-add'(d) { const f = rally.more.fields?.find((x) => x.id === d.id); if (!f) return null; keep(added(layout(), f)); $('rc-filter')?.focus({ preventScroll: true }); return page.reread(); },
};
export function onCustomizeInput(el) {
  if (el.id !== 'rc-filter') return false;
  rally.more.filter = el.value; drawMore(); return true;
}

export function wireRallyCustomize() {
  let dragged = null;
  const clear = () => { for (const x of document.querySelectorAll('.rc-row.drop-before, .rc-row.drop-after')) x.classList.remove('drop-before', 'drop-after'); };
  // The row the pointer is over, and whether it's past its middle; none when it can't go there
  const over = (e) => {
    const row = dragged && e.target.closest?.('.rc-row'); if (!row) return null;
    const where = row.closest('[data-rc-list]').dataset.rcList; if ((listWith(layout(), dragged) === 'fields') !== (where === 'fields')) return null;
    const r = row.getBoundingClientRect(); return { row, where, below: e.clientY > r.top + r.height / 2 };
  };
  document.addEventListener('dragstart', (e) => { const row = e.target.closest?.('.pl-grip')?.closest('.rc-row'); if (!row) return; dragged = row.dataset.rc; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); });
  document.addEventListener('dragover', (e) => { if (!dragged) return; clear(); const t = over(e); if (!t) return; e.preventDefault(); t.row.classList.add(t.below ? 'drop-after' : 'drop-before'); });
  document.addEventListener('dragend', () => { dragged = null; clear(); });
  document.addEventListener('drop', (e) => {
    const t = over(e), id = dragged; dragged = null; clear(); if (!t) return;
    e.preventDefault(); if (t.row.dataset.rc === id) return;
    keep(placed(layout(), id, t.where, t.below ? t.row.nextElementSibling?.dataset.rc || null : t.row.dataset.rc));
  });
}
