// A schema comparison on the Database page (views/schemadiff.js): compare two databases, filter what differs, read the change behind it.
import { notify } from '../../shared/notify.js';
import { S, currentPlace } from '../store.js';
import { schemaComparisonDef } from '../database.js';
import { selectedDb } from '../views/database.js';
import { differencesHtml, openDifferenceHtml } from '../views/schemadiff.js';
import { openFile } from './files.js';

const st = () => S.database, api = () => window.electronAPI;

// The list stays as it is, so it keeps its place.
export function showDifference() {
  const box = document.getElementById('sd-open'), r = st().result; if (!box || !r?.differences) return;
  box.innerHTML = openDifferenceHtml(r);
  for (const row of document.querySelectorAll('.sd-list .lb-row')) row.classList.toggle('active', +row.dataset.index === st().change);
  document.querySelector('.sd-list .lb-row.active')?.scrollIntoView({ block: 'nearest' }); // the list gets shorter
}

// execute: actions/database.js's, which runs one thing at a time and shows its result
export const schemaDiffActions = (execute) => ({
  async 'sd-compare'() {
    const sel = selectedDb(); if (sel?.kind !== 'schema') return;
    const def = schemaComparisonDef(currentPlace(), sel.item.id);
    if (!def.first || !def.second) return notify('Choose two connections to compare', 'error');
    Object.assign(st(), { editing: false, change: null, source: null, status: '' });
    await execute(sel.item, (id) => api().schemaCompare({ id, ...def }));
  },
  async 'sd-open'(d) {
    const s = st(), r = s.result, at = +d.index, x = r?.differences?.[at]; if (!x) return;
    Object.assign(s, { change: at, source: null });
    const texts = await Promise.all(x.why.changes.map(async (index) => [index, await api().schemaChangeSource({ id: r.changelogId, index }) ?? 'Compare again to read this change.']));
    if (s.result !== r || s.change !== at) return;
    s.source = Object.fromEntries(texts); showDifference();
  },
  'sd-file'(d) { const c = st().result?.changes?.[d.index]; if (c?.disk) openFile(c.disk, { at: { line: c.line, col: 1, length: 0 }, keep: true }); },
});

// Typing in the filter redraws only the list, so the caret stays.
export function onSchemaFind(value) {
  st().find = value;
  const box = document.getElementById('sd-differences'); if (box && st().result?.differences) box.innerHTML = differencesHtml(st().result);
}
