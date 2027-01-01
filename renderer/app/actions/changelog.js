// A Liquibase changelog on the Database page (views/changelog.js): check it against its database, filter the changes, read one.
import { notify } from '../../shared/notify.js';
import { S, saveDB, currentPlace } from '../store.js';
import { changelogDef, connectionDef } from '../database.js';
import { renderPage } from '../views/index.js';
import { selectedDb } from '../views/database.js';
import { changesHtml, openHtml } from '../views/changelog.js';
import { openFile } from './files.js';
import { showDifference } from './schemadiff.js';
import { showPermission } from './permissions.js';

const st = () => S.database, api = () => window.electronAPI;
const rerender = () => renderPage('database');
const selected = () => { const sel = selectedDb(); return sel?.kind === 'changelog' ? sel.item : null; };

// The list stays as it is, so it keeps its place.
function showOpen() {
  const box = document.getElementById('lb-change'), r = st().result; if (!box || !r?.changes) return;
  const on = currentPlace().databases.find((d) => d.id === selected()?.databaseId);
  box.innerHTML = openHtml(r, on?.name || r.identity.database);
  for (const row of document.querySelectorAll('.lb-row')) row.classList.toggle('active', +row.dataset.index === st().change);
  document.querySelector('.lb-row.active')?.scrollIntoView({ block: 'nearest' }); // the list gets shorter
}

// execute: actions/database.js's, which runs one thing at a time and shows its result
export const changelogActions = (execute) => ({
  async 'lb-check'() {
    const c = selected(), p = currentPlace(); if (!c) return;
    const connection = connectionDef(p, c.databaseId);
    if (!connection) return notify('Choose a connection for this changelog', 'error');
    Object.assign(st(), { editing: false, change: null, source: null });
    await execute(c, (id) => api().liquibaseCheck({ id, connection, changelog: changelogDef(p, c.id) }));
  },
  async 'lb-browse'() {
    const c = selected(); if (!c) return;
    const file = await api().pickFile({ title: 'Main Liquibase changelog', from: currentPlace().codeFolder || '', filters: [{ name: 'Changelogs', extensions: ['xml', 'yaml', 'yml', 'json', 'sql', 'groovy'] }, { name: 'All files', extensions: ['*'] }] });
    if (!file || selected() !== c) return;
    c.file = file; st().result = null; saveDB(); rerender();
  },
  'lb-edit'() { st().editing = !st().editing; rerender(); },
  'lb-status'(d) { st().status = d.status; rerender(); },
  async 'lb-open'(d) {
    const s = st(), r = s.result, at = +d.index, c = r?.changes?.[at]; if (!c) return;
    Object.assign(s, { change: at, source: null });
    const source = c.index >= 0 ? await api().liquibaseSource({ id: r.for, index: c.index }) : null;
    if (s.result !== r || s.change !== at) return;
    s.source = source ?? 'Check again to read this change.'; showOpen();
  },
  'lb-close'() { Object.assign(st(), { change: null, source: null }); showOpen(); showDifference(); showPermission(); },
  'lb-file'() { const c = st().result?.changes?.[st().change]; if (c?.disk) openFile(c.disk, { at: { line: c.line, col: 1, length: 0 }, keep: true }); },
});

// Typing in the filter redraws only the list, so the caret stays.
export function onChangelogFind(value) {
  st().find = value;
  const box = document.getElementById('lb-changes'); if (box && st().result?.changes) box.innerHTML = changesHtml(st().result);
}
