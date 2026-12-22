// Arranging the left bar's icons (bar.js, views/activity.js): drag them, or right-click for a menu.
import { $ } from '../../shared/html.js';
import { DB, saveDB } from '../store.js';
import { placeBefore, step } from '../bar.js';
import { ICONS, barIcons, renderActivityBar } from '../views/activity.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';

const L = () => DB.settings.layout;
const keep = (change) => { Object.assign(L(), change); saveDB(); renderActivityBar(); };
const titleOf = (id) => ICONS.find((x) => x.id === id).title;

function iconMenu(id, at) {
  const all = barIcons(), seen = all.filter((x) => !L().barHidden.includes(x)), i = seen.indexOf(id);
  const move = (by) => keep({ barOrder: step(all, L().barHidden, id, by) });
  openMenu([...(id ? [{ head: titleOf(id) }, { label: 'Hide', run: () => keep({ barHidden: [...L().barHidden, id] }) },
    { label: 'Move up', disabled: !i, run: () => move(-1) }, { label: 'Move down', disabled: i === seen.length - 1, run: () => move(1) }, { sep: true }] : []),
  { label: 'Choose icons…', run: () => barActions['bar-icons']() },
  { label: 'Reset order and show all', disabled: !L().barOrder && !L().barHidden.length, run: () => keep({ barOrder: null, barHidden: [] }) }], at);
}

export const barActions = {
  'bar-icons'() {
    openModal({ title: 'Icons in the left bar', ok: 'Save', hint: 'Drag an icon in the bar to move it. A hidden one can still be opened with Ctrl/⌘+K.',
      fields: [{ key: 'show', label: 'Show', type: 'checklist', options: barIcons().map((id) => ({ value: id, label: titleOf(id), checked: !L().barHidden.includes(id) })) }],
      onOk: (v) => keep({ barHidden: barIcons().filter((id) => !v.show.includes(id)) }) });
  },
};

export function wireBar() {
  const bar = $('activity-bar'), iconAt = (e) => e.target.closest?.('[data-icon]');
  let dragged = null;
  const clear = () => { for (const el of bar.querySelectorAll('.drop-above, .drop-below')) el.classList.remove('drop-above', 'drop-below'); };
  // The icon the pointer is over, and whether it's past its middle.
  const target = (e) => { const el = iconAt(e); if (!el) return null; const r = el.getBoundingClientRect(); return { el, below: e.clientY > r.top + r.height / 2 }; };
  bar.addEventListener('contextmenu', (e) => { e.preventDefault(); iconMenu(iconAt(e)?.dataset.icon, { x: e.clientX, y: e.clientY }); });
  bar.addEventListener('dragstart', (e) => { dragged = iconAt(e)?.dataset.icon || null; if (dragged) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); } });
  bar.addEventListener('dragover', (e) => {
    const t = dragged && target(e); clear(); if (!t) return;
    e.preventDefault(); t.el.classList.add(t.below ? 'drop-below' : 'drop-above');
  });
  bar.addEventListener('dragleave', clear);
  bar.addEventListener('dragend', () => { dragged = null; clear(); });
  bar.addEventListener('drop', (e) => {
    const t = dragged && target(e), id = dragged; dragged = null; clear(); if (!t) return;
    e.preventDefault();
    const all = barIcons(), over = t.el.dataset.icon; if (over === id) return;
    keep({ barOrder: placeBefore(all, id, t.below ? all.filter((x) => x !== id)[all.filter((x) => x !== id).indexOf(over) + 1] : over) });
  });
}
