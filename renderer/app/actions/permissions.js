// A permissions check on the Database page (views/permissions.js): run it, filter it, copy the GRANT for what is missing. Nothing here runs one.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace } from '../store.js';
import { newPermissionSide, permissionCheckDef } from '../database.js';
import { renderPage } from '../views/index.js';
import { selectedDb } from '../views/database.js';
import { permissionListHtml, openPermissionHtml } from '../views/permissions.js';

const st = () => S.database;
const selected = () => { const sel = selectedDb(); return sel?.kind === 'permission' ? sel.item : null; };
const changed = () => { st().result = null; saveDB(); renderPage('database'); };

// The list stays as it is, so it keeps its place.
export function showPermission() {
  const box = document.getElementById('pm-open'), r = st().result; if (!box || !r?.items) return;
  box.innerHTML = openPermissionHtml(r);
  for (const row of document.querySelectorAll('.pm-list .lb-row')) row.classList.toggle('active', +row.dataset.index === st().change);
  document.querySelector('.pm-list .lb-row.active')?.scrollIntoView({ block: 'nearest' }); // the list gets shorter
}

// execute: actions/database.js's, which runs one thing at a time and shows its result
export const permissionActions = (execute) => ({
  async 'pm-check'() {
    const c = selected(); if (!c) return;
    Object.assign(st(), { editing: false, change: null, status: '' });
    await execute(c, (id) => window.electronAPI.permissionsCheck({ id, ...permissionCheckDef(currentPlace(), c.id) }));
  },
  'pm-open'(d) { st().change = +d.index; showPermission(); },
  'pm-side-add'() { const c = selected(); if (c) { c.sides.push(newPermissionSide()); changed(); } },
  'pm-side-delete'(d) { const c = selected(); if (c) { c.sides.splice(+d.index, 1); changed(); } },
  async 'pm-copy'(d) {
    const r = st().result, side = +d.side; if (!r?.items) return;
    const grants = (d.all ? r.items : [r.items[st().change]]).map((x) => x?.cells[side]?.grant).filter(Boolean); if (!grants.length) return;
    try { await copyText(grants.join('\n')); notify(grants.length > 1 ? `Copied ${grants.length} statements` : 'Copied', 'info'); } catch (err) { notify(`Couldn't copy: ${err.message}`, 'error'); }
  },
});

// Typing in the filter redraws only the list, so the caret stays.
export function onPermissionFind(value) {
  st().find = value;
  const box = document.getElementById('pm-rows'); if (box && st().result?.items) box.innerHTML = permissionListHtml(st().result);
}
