// Dataview queries in a vault's notes: asked when a note first shows them and again when a file of the vault changes. They only read.
import { joinPath, relPath } from '../../shared/paths.js';
import { S } from '../store.js';
import { openFiles, onePath } from '../files.js';
import { vaultOf } from '../vault.js';
import { codeBlocks } from '../notequeries.js';
import { isDataview, answersOf, keyOf, showMonth } from '../dataview.js';
import { openFile } from './files.js';
import { setMode, openAt } from './markdown.js';

let redraw = () => {}; // markdown.js: the note's queries are drawn again
export const onAnswers = (fn) => { redraw = fn; };

async function ask(doc, some) {
  const v = vaultOf(doc.path), mine = answersOf(doc.path); if (!v || !some.length) return;
  const r = await window.electronAPI.fileIndex('dataview', { folder: v.path, vault: true, file: relPath(v.path, doc.path).replace(/\\/g, '/'), asked: some.map(({ text, inline }) => ({ text, inline })) });
  let changed = false;
  some.forEach((q, i) => { const a = r.ok ? r.answers[i] : { ok: false, error: r.error, stopped: !!r.stopped }; if (JSON.stringify(a) !== JSON.stringify(q.answer)) { q.answer = a; changed = true; } });
  if (changed && answersOf(doc.path) === mine) redraw(doc);
}
// What a query was answered, or null: then it's asked, with the others drawn at the same time.
const waiting = new Map(); // doc → the queries to ask
export function answerFor(doc, text, inline = false) {
  const all = answersOf(doc.path), key = keyOf(text, inline), known = all.get(key); if (known) return known.answer;
  const q = { text, inline, answer: null }; all.set(key, q);
  if (!waiting.has(doc)) { waiting.set(doc, []); setTimeout(() => { const some = waiting.get(doc); waiting.delete(doc); ask(doc, some); }); }
  waiting.get(doc).push(q);
  return null;
}
// The vault's files may have changed. Queries that are gone from the text are forgotten; one that took too long waits for "Try again".
export function askAgain(doc, { also = false } = {}) {
  const all = answersOf(doc.path); if (!all.size) return null;
  const text = doc.view.state.doc.toString();
  for (const [k, q] of all) if (q.answer && !text.includes(q.text)) all.delete(k);
  return ask(doc, [...all.values()].filter((q) => q.answer && (also || !q.answer.stopped)));
}

const docOf = (el) => openFiles.get(el.closest('.file-pane')?.dataset.file || S.file);
export const dataviewActions = {
  'dv-open'(d, el) {
    const doc = docOf(el), v = doc && vaultOf(doc.path); if (!v) return;
    const path = onePath(joinPath(v.path, d.path));
    if (d.heading) openAt(path, d.heading); else openFile(path, d.line ? { at: { line: +d.line } } : {});
  },
  'dv-month'(d, el) { const doc = docOf(el); showMonth(doc.path, el.closest('[data-query]').dataset.query, d.month); redraw(doc); },
  'dv-again'(_d, el) { askAgain(docOf(el), { also: true }); },
  // To the query's own text
  'dv-edit'(_d, el) {
    const doc = docOf(el), text = el.closest('[data-query]')?.dataset.query, b = codeBlocks(doc.view.state.doc.toString(), isDataview).find((x) => x.code === text); if (!b) return;
    if (doc.mode === 'read') setMode(doc, 'live', { remember: false });
    const { doc: t } = doc.view.state; doc.view.dispatch({ selection: { anchor: t.line(Math.min(t.lines, t.lineAt(b.from).number + 1)).from }, scrollIntoView: true }); doc.view.focus();
  },
};
