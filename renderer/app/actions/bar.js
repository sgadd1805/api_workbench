// The left bar (bar.js, views/activity.js): opening its groups and pages, and arranging them: a page can be pinned, hidden,
// moved in its group (dragged, or from a right-click menu), and pinned icons dragged among themselves.
import { $ } from '../../shared/html.js';
import { on } from '../../shared/bus.js';
import { DB, saveDB, viewOpen } from '../store.js';
import { GROUPS, groupOf, placeBefore, step } from '../bar.js';
import { ICONS, barIcons, barGroups, barPins, isView, pageOn, pageToOpen, renderActivityBar } from '../views/activity.js';
import { renderSidebar, renderPage, renderTopbar } from '../views/index.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { showView } from './panel.js';

const L = () => DB.settings.layout;
const keep = (change) => { Object.assign(L(), change); saveDB(); renderActivityBar(); renderSidebar(); renderPage(); renderTopbar(); };
const iconOf = (id) => ICONS.find((x) => x.id === id);

let actions = {};
export const bindBar = (all) => { actions = all; };

// ---- opening
function openPage(id) {
  const x = iconOf(id), run = () => actions[x.action]({ view: id });
  if (id === 'notes') return run();
  if (!isView(id)) { // a tab without a list: the sidebar shows its group's pages, if it has others
    if (barGroups().find((g) => g.id === groupOf(id).id)?.pages.length > 1) showView(id);
    return run();
  }
  if (!viewOpen(id)) return run();
  if (x.action === 'show-view') return null;
  L().barOpen = false; // its action opens the list and brings its page to the front, unless the list is open
  return run();
}
const closeBar = () => keep({ barOpen: false });
const openOrClose = (id) => (id !== 'notes' && viewOpen(id) ? closeBar() : openPage(id));

// ---- arranging
const togglePin = (id) => { const pins = L().barPins || []; keep({ barPins: pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id] }); };
const near = (id) => barGroups().find((g) => g.id === groupOf(id).id)?.pages.map((x) => x.id) || [];
const commonItems = () => [{ label: 'Choose pages…', run: () => barActions['bar-icons']() },
  { label: 'Reset order, pins and hidden pages', disabled: !L().barOrder && !L().barHidden.length && !L().barPins?.length, run: () => keep({ barOrder: null, barHidden: [], barPins: [] }) }];

// pinned: on the page's own icon, which moves among the pinned ones.
function pageMenu(id, at, pinned) {
  if (!id) return openMenu(commonItems(), at);
  const seen = pinned ? barPins() : near(id), i = seen.indexOf(id);
  const move = (by) => keep(pinned ? { barPins: step(L().barPins, seen, id, by) } : { barOrder: step(barIcons(), seen, id, by) });
  return openMenu([{ head: iconOf(id).title }, { label: L().barPins?.includes(id) ? 'Unpin from the left bar' : 'Pin to the left bar', run: () => togglePin(id) },
    { label: 'Hide', run: () => keep({ barHidden: [...L().barHidden, id] }) },
    { label: 'Move up', disabled: i <= 0, run: () => move(-1) }, { label: 'Move down', disabled: i < 0 || i === seen.length - 1, run: () => move(1) }, { sep: true }, ...commonItems()], at);
}

export const barActions = {
  'bar-group'(d) {
    const g = barGroups().find((x) => x.id === d.group); if (!g) return null;
    return L().barOpen && groupOf(L().view).id === g.id ? closeBar() : openPage(pageToOpen(g));
  },
  'bar-page'(d) { return openPage(d.id); },
  'bar-pin'(d) { return openOrClose(d.icon); },
  'bar-pin-toggle'(d) { togglePin(d.id); },
  'bar-icons'() {
    const options = GROUPS.flatMap((g) => barIcons().filter((id) => groupOf(id) === g).map((id) => ({ value: id, label: g.pages.length > 1 ? `${g.title}: ${iconOf(id).title}` : iconOf(id).title, checked: !L().barHidden.includes(id) })));
    openModal({ title: 'Pages in the left bar', ok: 'Save', hint: 'A hidden page can still be opened with Ctrl/⌘+K.', fields: [{ key: 'show', label: 'Show', type: 'checklist', options }],
      onOk: (v) => keep({ barHidden: barIcons().filter((id) => !v.show.includes(id)) }) });
  },
};

// box: what holds the [data-icon] elements that can be dragged; drop(id, before): put it there (null: at the end).
function wireDrag(box, drop) {
  const iconAt = (e) => e.target.closest?.('[data-icon]');
  let dragged = null;
  const clear = () => { for (const el of box.querySelectorAll('.drop-above, .drop-below')) el.classList.remove('drop-above', 'drop-below'); };
  // The one the pointer is over, and whether it's past its middle.
  const target = (e) => { const el = iconAt(e); if (!el) return null; const r = el.getBoundingClientRect(); return { el, below: e.clientY > r.top + r.height / 2 }; };
  box.addEventListener('contextmenu', (e) => { e.preventDefault(); pageMenu(iconAt(e)?.dataset.icon, { x: e.clientX, y: e.clientY }, box.id === 'activity-bar'); });
  box.addEventListener('dragstart', (e) => { dragged = iconAt(e)?.dataset.icon || null; if (dragged) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); } });
  box.addEventListener('dragover', (e) => {
    const t = dragged && target(e); clear(); if (!t) return;
    e.preventDefault(); t.el.classList.add(t.below ? 'drop-below' : 'drop-above');
  });
  box.addEventListener('dragleave', clear);
  box.addEventListener('dragend', () => { dragged = null; clear(); });
  box.addEventListener('drop', (e) => {
    const t = dragged && target(e), id = dragged; dragged = null; clear(); if (!t) return;
    e.preventDefault();
    const over = t.el.dataset.icon; if (over === id) return;
    const seen = [...box.querySelectorAll('[data-icon]')].map((el) => el.dataset.icon).filter((x) => x !== id);
    drop(id, over, t.below ? seen[seen.indexOf(over) + 1] || null : over);
  });
}

export function wireBar() {
  wireDrag($('activity-bar'), (id, _over, before) => keep({ barPins: placeBefore(L().barPins, id, before) }));
  wireDrag($('page-list'), (id, over, before) => {
    const rest = barIcons().filter((x) => x !== id);
    keep({ barOrder: placeBefore(barIcons(), id, before || rest[rest.indexOf(over) + 1]) });
  });
  // A page picked in the VS Code extension's side panel. toggle: the page was in sight, so picking the open one closes it.
  on('open-page', ({ id, toggle }) => {
    if (id === 'settings') return actions['open-settings']();
    if (!iconOf(id) || (!toggle && pageOn(id))) return null;
    return openOrClose(id);
  });
}
