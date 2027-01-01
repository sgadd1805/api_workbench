// The live view of a Markdown file: the editor shows headings, links, lists, images and tables as they will look, and the
// Markdown itself only where the caret is. The text is the file's text throughout; nothing here rewrites it by itself.
import { EditorView, Decoration, WidgetType, ViewPlugin, keymap } from '@codemirror/view';
import { StateField, StateEffect, Prec } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { undo, redo } from '@codemirror/commands';
import { propertiesEnd, propertiesHtml, calloutKind, CALLOUT, renderCell } from './mdrender.js';
import { sqlBlocks, codeBlocks } from './notequeries.js';
import { isDataview, inlineQuery } from './dataview.js';
import { readWiki, isImage } from './mdlinks.js';
import { parseTable, isTable, cellChange, changeTable } from './mdtable.js';

// hooks: { follow(link, wiki), image(src, wiki) → Promise<data URL or ''>, menu(items, { x, y }), missing(target), query(sql) → { above, below } HTML around a SQL block, or null for none,
// dataview(text, inline) → HTML in place of a Dataview query, or '' to leave it as it's written }

class Box extends WidgetType { // a task's checkbox
  constructor(on) { super(); this.on = on; }
  eq(o) { return o.on === this.on; }
  toDOM(view) {
    const el = document.createElement('input');
    el.type = 'checkbox'; el.className = 'md-box'; el.checked = this.on; el.disabled = view.state.readOnly; el.setAttribute('aria-label', 'Done');
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('click', (e) => { e.preventDefault(); toggleTask(view, view.posAtDOM(el)); });
    return el;
  }
  ignoreEvent() { return true; }
}
class Mark extends WidgetType { // a bullet, a rule, a callout's name
  constructor(cls, text) { super(); this.cls = cls; this.text = text; }
  eq(o) { return o.cls === this.cls && o.text === this.text; }
  toDOM() { const el = document.createElement('span'); el.className = this.cls; el.textContent = this.text; return el; }
  ignoreEvent() { return false; }
}
class Picture extends WidgetType {
  constructor(src, wiki, alt, hooks) { super(); Object.assign(this, { src, wiki, alt, hooks }); }
  eq(o) { return o.src === this.src && o.wiki === this.wiki && o.alt === this.alt; }
  toDOM(view) {
    const el = document.createElement('span'); el.className = 'md-picture'; el.textContent = this.alt || this.src;
    this.hooks.image(this.src, this.wiki).then((url) => {
      if (!url) { el.classList.add('md-missing'); el.title = 'This image was not found'; return; }
      const img = document.createElement('img'); img.className = 'md-img'; img.alt = this.alt; img.src = url;
      img.onload = () => view.requestMeasure();
      el.replaceChildren(img);
    });
    return el;
  }
  ignoreEvent() { return false; }
}

// pos: where "[ ]" starts
export function toggleTask(view, pos) {
  const c = view.state.sliceDoc(pos + 1, pos + 2); if (view.state.readOnly || !/[ xX]/.test(c)) return;
  view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: c === ' ' ? 'x' : ' ' } });
}

// ---- tables: always shown as a table, and edited cell by cell
const tableAt = (view, pos) => [...view.contentDOM.querySelectorAll('.md-table-edit')].find((el) => view.posAtDOM(el) === pos);
function focusCell(view, pos, row, col, end = true) {
  const cell = tableAt(view, pos)?.querySelector(`[data-r="${row}"][data-c="${col}"]`); if (!cell) return false;
  cell.focus(); caret(cell, end);
  cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}
function caret(el, end) { const s = getSelection(), r = document.createRange(); r.selectNodeContents(el); r.collapse(!end); s.removeAllRanges(); s.addRange(r); }
function atEdge(el, end) {
  const s = getSelection(); if (!s.isCollapsed || !el.contains(s.anchorNode)) return false;
  const r = document.createRange(); r.selectNodeContents(el);
  if (end) r.setStart(s.anchorNode, s.anchorOffset); else r.setEnd(s.anchorNode, s.anchorOffset);
  return !r.toString();
}

class TableBox extends WidgetType {
  constructor(text, readOnly, hooks) { super(); this.text = text; this.readOnly = readOnly; this.hooks = hooks; }
  eq(o) { return o.text === this.text && o.readOnly === this.readOnly; }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 34 * (this.text.split('\n').length - 1); }

  fill(cell, text) { // as it looks; while it's being typed in, as it's written
    cell.source = text;
    if (cell === document.activeElement) { if (cell.textContent !== text) { cell.textContent = text; caret(cell, true); } return; }
    cell.innerHTML = renderCell(text, { missing: this.hooks.missing });
  }
  toDOM(view) {
    const el = document.createElement('div'), t = parseTable(this.text);
    el.className = 'md-table md-table-edit'; el.box = this; el.shape = `${t.rows.length}x${t.align.length}`;
    const table = el.appendChild(document.createElement('div')).appendChild(document.createElement('table'));
    t.rows.forEach((r, row) => {
      const tr = (row ? table.tBodies[0] || table.createTBody() : table.createTHead()).insertRow();
      r.forEach((c, col) => {
        const td = tr.appendChild(document.createElement(row ? 'td' : 'th')), cell = td.appendChild(document.createElement('div'));
        cell.className = 'md-cell'; cell.dataset.r = row; cell.dataset.c = col; td.style.textAlign = t.align[col];
        if (!this.readOnly) cell.contentEditable = 'plaintext-only';
        cell.setAttribute('role', 'textbox'); cell.setAttribute('aria-label', `Row ${row + 1}, column ${col + 1}`);
        this.fill(cell, c.text);
      });
    });
    if (!this.readOnly) for (const [cls, title, op] of [['md-add-col', 'Add a column', 'add-column'], ['md-add-row', 'Add a row', 'add-row']]) {
      const b = el.firstChild.appendChild(document.createElement('button')); b.className = cls; b.title = title; b.textContent = '+'; b.tabIndex = -1; b.setAttribute('aria-label', title);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { const n = parseTable(el.box.text); if (op === 'add-row') change(view, el, op, n.rows.length, undefined, [n.rows.length, 0]); else change(view, el, op, n.align.length, undefined, [0, n.align.length]); });
    }
    wireTable(view, el);
    return el;
  }
  // The same table with other text keeps its cells, so typing in one goes on.
  updateDOM(el) {
    const t = parseTable(this.text); if (el.shape !== `${t.rows.length}x${t.align.length}` || el.box.readOnly !== this.readOnly) return false;
    el.box = this;
    for (const cell of el.querySelectorAll('.md-cell')) {
      const text = t.rows[cell.dataset.r][cell.dataset.c].text; cell.parentElement.style.textAlign = t.align[cell.dataset.c];
      if (cell.source !== text) this.fill(cell, text);
    }
    return true;
  }
}

function change(view, el, op, at, extra, then) {
  const pos = view.posAtDOM(el), old = el.box.text, text = changeTable(old, op, at, extra);
  if (text !== old) view.dispatch({ changes: { from: pos, to: pos + old.length, insert: view.state.toText(text) }, userEvent: 'input.table' });
  if (then) focusCell(view, pos, ...then);
}
function leave(view, el, below) {
  const pos = view.posAtDOM(el), end = pos + el.box.text.length, doc = view.state.doc;
  if (below && end >= doc.length) view.dispatch({ changes: { from: end, insert: '\n' } });
  view.dispatch({ selection: { anchor: below ? Math.min(end + 1, view.state.doc.length) : Math.max(0, pos - 1) }, scrollIntoView: true });
  view.focus();
}
function wireTable(view, el) {
  const cellOf = (e) => e.target.closest?.('.md-cell'), place = (c) => [+c.dataset.r, +c.dataset.c];
  el.addEventListener('mousedown', (e) => {
    const link = e.target.closest('[data-link], a[href]'); if (!link || e.button || cellOf(e) === document.activeElement) return;
    e.preventDefault(); el.box.hooks.follow(link.dataset.link || link.href, !!link.dataset.wiki);
  });
  el.addEventListener('click', (e) => { if (e.target.closest('a[href], [data-link]')) { e.preventDefault(); e.stopPropagation(); } });
  el.addEventListener('focusin', (e) => {
    const c = cellOf(e); if (!c || el.box.readOnly || c.textContent === c.source) return;
    c.textContent = c.source; caret(c, true);
    // A click puts its own caret after this, in text that is gone.
    requestAnimationFrame(() => { if (c === document.activeElement && !c.contains(getSelection().anchorNode)) caret(c, true); });
  });
  el.addEventListener('focusout', (e) => { const c = cellOf(e); if (c) c.innerHTML = renderCell(c.source, { missing: el.box.hooks.missing }); });
  el.addEventListener('input', (e) => {
    const c = cellOf(e); if (!c || e.isComposing) return;
    const e2 = cellChange(el.box.text, ...place(c), c.textContent), pos = view.posAtDOM(el);
    c.source = c.textContent.replace(/\\\|/g, '|').trim();
    if (e2) view.dispatch({ changes: { from: pos + e2.from, to: pos + e2.to, insert: e2.insert }, userEvent: 'input.type' });
  });
  el.addEventListener('compositionend', (e) => cellOf(e)?.dispatchEvent(new InputEvent('input', { bubbles: true })));
  el.addEventListener('paste', (e) => { if (!cellOf(e)) return; e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain').trim().replace(/\r?\n/g, '<br>')); });
  el.addEventListener('keydown', (e) => {
    const c = cellOf(e); if (!c || e.isComposing) return;
    const [row, col] = place(c), { rows, align } = parseTable(el.box.text), pos = view.posAtDOM(el), mod = e.ctrlKey || e.metaKey;
    const go = (r, k, end) => focusCell(view, pos, r, k, end), stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (mod && /^[zy]$/i.test(e.key)) { stop(); (e.shiftKey || /y/i.test(e.key) ? redo : undo)(view); go(row, col) || view.focus(); return; }
    if (mod || e.altKey) return;
    if (e.key === 'Tab') { stop(); const n = row * align.length + col + (e.shiftKey ? -1 : 1); if (n < 0) leave(view, el, false); else if (n >= rows.length * align.length) change(view, el, 'add-row', rows.length, undefined, [rows.length, 0]); else go(Math.floor(n / align.length), n % align.length); }
    else if (e.key === 'Enter' && e.shiftKey) { stop(); document.execCommand('insertText', false, '<br>'); }
    else if (e.key === 'Enter') { stop(); if (row === rows.length - 1) change(view, el, 'add-row', rows.length, undefined, [rows.length, col]); else go(row + 1, col); }
    else if (e.key === 'ArrowDown') { stop(); go(row + 1, col) || leave(view, el, true); }
    else if (e.key === 'ArrowUp') { stop(); if (row) go(row - 1, col); else leave(view, el, false); }
    else if (e.key === 'ArrowRight' && atEdge(c, true) && col < align.length - 1) { stop(); go(row, col + 1, false); }
    else if (e.key === 'ArrowLeft' && atEdge(c, false) && col) { stop(); go(row, col - 1); }
    else if (e.key === 'Escape') { stop(); leave(view, el, true); }
  });
  el.addEventListener('contextmenu', (e) => {
    const c = cellOf(e); if (!c || el.box.readOnly) return;
    e.preventDefault(); e.stopPropagation();
    const [row, col] = place(c), { rows, align } = parseTable(el.box.text), item = (label, op, at, extra, then, disabled = false) => ({ label, disabled, run: () => change(view, el, op, at, extra, then) });
    el.box.hooks.menu([
      item('Add row above', 'add-row', row, undefined, [Math.max(1, row), col], !row), item('Add row below', 'add-row', row + 1, undefined, [row + 1, col]),
      item('Move row up', 'move-row', row, row - 1, [row - 1, col], row < 2), item('Move row down', 'move-row', row, row + 1, [row + 1, col], !row || row === rows.length - 1), item('Delete row', 'delete-row', row, undefined, [row - 1, col], !row), { sep: true },
      item('Add column before', 'add-column', col, undefined, [row, col]), item('Add column after', 'add-column', col + 1, undefined, [row, col + 1]),
      item('Move column left', 'move-column', col, col - 1, [row, col - 1], !col), item('Move column right', 'move-column', col, col + 1, [row, col + 1], col === align.length - 1), item('Delete column', 'delete-column', col, undefined, [row, Math.max(0, col - 1)], align.length === 1), { sep: true },
      ...[['left', 'Align left'], ['center', 'Center'], ['right', 'Align right']].map(([a, label]) => item(`${align[col] === a ? '✓ ' : ''}${label}`, 'align', col, align[col] === a ? '' : a, [row, col])), { sep: true },
      item('Sort by this column', 'sort', col, 1, [row, col]), item('Sort the other way round', 'sort', col, -1, [row, col]),
    ], { x: e.clientX, y: e.clientY });
  });
}

// ---- the properties at the top, as a table until the caret goes into them
class Html extends WidgetType { // its buttons are data-action ones, which events.js handles
  constructor(cls, html, click = null) { super(); Object.assign(this, { cls, html, click }); }
  eq(o) { return o.cls === this.cls && o.html === this.html; }
  toDOM(view) {
    const el = document.createElement('div'); el.className = this.cls; el.innerHTML = this.html;
    if (this.click) el.addEventListener('click', (e) => { if (!e.target.closest('[data-action]')) this.click(view); });
    return el;
  }
  ignoreEvent() { return true; }
}
const intoProperties = (view) => { view.dispatch({ selection: { anchor: view.state.doc.line(2).from } }); view.focus(); };
function propertiesField(hooks) {
  const make = (state, open) => {
    const end = propertiesEnd(state.doc.sliceString(0, 20000)), html = end && !open && propertiesHtml(state.doc.sliceString(0, end), { missing: hooks.missing, tagged: !!hooks.query });
    return { open, end, shown: html ? Decoration.set([Decoration.replace({ widget: new Html('md-props-box', html, intoProperties), block: true }).range(0, state.doc.lineAt(Math.max(0, end - 1)).to)]) : Decoration.none };
  };
  return StateField.define({
    create: (state) => make(state, false),
    update(old, tr) {
      const end = tr.docChanged ? propertiesEnd(tr.state.doc.sliceString(0, 20000)) : old.end, inside = tr.state.selection.ranges.some((r) => r.from < end);
      const open = tr.selection || tr.docChanged ? inside && (old.open || !!tr.selection || !old.end) : old.open;
      return tr.docChanged || open !== old.open || tr.effects.some((e) => e.is(again)) ? make(tr.state, open) : old;
    },
    provide: (f) => [EditorView.decorations.from(f, (v) => v.shown), EditorView.atomicRanges.of((v) => v.state.field(f).shown)],
  });
}
// ---- SQL blocks that can be run: what goes above and below each
const again = StateEffect.define();
const queriesField = (hooks) => {
  const make = (state) => Decoration.set(sqlBlocks(state.doc.toString()).flatMap(({ sql, from, to }) => {
    const h = hooks.query(sql); if (!h) return [];
    return [Decoration.widget({ widget: new Html('nq nq-above', h.above), side: -1, block: true }).range(from), ...(h.below ? [Decoration.widget({ widget: new Html('nq nq-below', h.below), side: 1, block: true }).range(to)] : [])];
  }), true);
  return StateField.define({ create: make, update: (old, tr) => (tr.docChanged || tr.effects.some((e) => e.is(again)) ? make(tr.state) : old), provide: (f) => EditorView.decorations.from(f) });
};

// ---- Dataview queries: their results in place of the block, until the caret goes into it
class Results extends Html {
  constructor(html, hooks) { super('dv dv-live', html); this.hooks = hooks; }
  get estimatedHeight() { return 28 * Math.min(40, 1 + this.html.split(/<tr|<li/).length); }
  toDOM(view) { const el = super.toDOM(view); loadPictures(el, this.hooks, view); return el; }
}
class Value extends WidgetType {
  constructor(html, hooks) { super(); this.html = html; this.hooks = hooks; }
  eq(o) { return o.html === this.html; }
  toDOM(view) { const el = document.createElement('span'); el.className = 'dv-value'; el.innerHTML = this.html; loadPictures(el, this.hooks, view); return el; }
  ignoreEvent() { return true; }
}
function loadPictures(el, hooks, view) { for (const i of el.querySelectorAll('img[data-src]')) hooks.image(i.dataset.src, !!i.dataset.wiki).then((url) => { if (!url) { i.replaceWith(i.alt); return; } i.onload = () => view.requestMeasure(); i.src = url; }); }
const dataviewField = (hooks) => {
  const make = (state, isOpen) => {
    const open = [], out = [];
    for (const b of codeBlocks(state.doc.toString(), isDataview)) {
      if (isOpen(b)) { open.push(b.from); continue; }
      const html = hooks.dataview(b.code); if (html) out.push(Decoration.replace({ widget: new Results(html, hooks), block: true }).range(b.from, b.to));
    }
    return { open, shown: Decoration.set(out) };
  };
  return StateField.define({
    create: (state) => make(state, () => false),
    update(old, tr) {
      if (!tr.docChanged && !tr.selection && !tr.effects.some((e) => e.is(again))) return old;
      const { ranges } = tr.state.selection, was = old.open.map((p) => tr.changes.mapPos(p));
      return make(tr.state, (b) => (tr.docChanged || was.includes(b.from) ? ranges.some((r) => r.from <= b.to && r.to >= b.from) : ranges.some((r) => (r.empty ? r.from > b.from && r.from < b.to : r.from < b.to && r.to > b.from))) && (tr.docChanged || !!tr.selection || was.includes(b.from)));
    },
    provide: (f) => [EditorView.decorations.from(f, (v) => v.shown), EditorView.atomicRanges.of((v) => v.state.field(f).shown)],
  });
};

const tableField = (hooks) => StateField.define({
  create: (state) => findTables(state, hooks),
  update(old, tr) {
    if (!tr.docChanged && syntaxTree(tr.startState) === syntaxTree(tr.state)) return old;
    return findTables(tr.state, hooks, old.map(tr.changes));
  },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => v.state.field(f))],
});
// Top-level tables. before: those known already, for the part of a long file that isn't parsed (again) yet.
function findTables(state, hooks, before = null) {
  const tree = syntaxTree(state), out = [];
  const add = (from, to) => {
    const a = state.doc.lineAt(from).from, b = state.doc.lineAt(to).to, text = state.doc.sliceString(a, b);
    if (isTable(text)) out.push(Decoration.replace({ widget: new TableBox(text, state.readOnly, hooks), block: true }).range(a, b));
  };
  const skip = propertiesEnd(state.doc.sliceString(0, 20000));
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) if (n.name === 'Table' && n.from >= skip) add(n.from, n.to);
  if (before && tree.length < state.doc.length) before.between(tree.length, state.doc.length, (from, to) => { if (from >= tree.length && to > from) add(from, to); });
  return Decoration.set(out, true);
}
// Up and down from the text into a table.
const intoTable = (field, down) => (view) => {
  const { main } = view.state.selection; if (!main.empty) return false;
  const line = view.state.doc.lineAt(main.head); let hit = null;
  view.state.field(field).between(down ? line.to : Math.max(0, line.from - 1), down ? Math.min(view.state.doc.length, line.to + 1) : line.from, (from, to) => { if (down ? from === line.to + 1 : to === line.from - 1) hit = from; });
  if (hit === null) return false;
  const next = view.moveVertically(main, down); // still inside a wrapped line?
  if (next.head >= line.from && next.head <= line.to && next.head !== main.head && Math.abs((view.coordsAtPos(next.head)?.top ?? 0) - (view.coordsAtPos(main.head)?.top ?? 0)) > 4) return false;
  const rows = parseTable(tableAt(view, hit)?.box.text || '').rows.length;
  return focusCell(view, hit, down ? 0 : rows - 1, 0);
};

// ---- everything else, for the part on screen
const HIDE = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'SubscriptMark', 'SuperscriptMark']);
const STYLED = { InlineCode: 'md-code', Highlight: 'md-marked', Subscript: 'md-sub', Superscript: 'md-sup' };
const gone = Decoration.replace({}), styled = (cls) => Decoration.mark({ class: cls }), lineOf = (cls) => Decoration.line({ class: cls });

function draw(view, hooks) {
  const { state } = view, { doc } = state, out = [], tree = syntaxTree(state), chosen = view.hasFocus ? state.selection.ranges : [];
  const near = (from, to) => chosen.some((r) => r.from <= to && r.to >= from), onLine = (pos) => { const l = doc.lineAt(pos); return near(l.from, l.to); };
  const hide = (from, to) => { if (to > from && doc.lineAt(from).to >= to) out.push(gone.range(from, to)); };
  const swap = (from, to, widget) => { if (doc.lineAt(from).to >= to) out.push(Decoration.replace({ widget }).range(from, to)); };
  const link = (from, to, target, wiki, missing) => { if (to > from) out.push(Decoration.mark({ class: `md-link${missing ? ' md-missing' : ''}`, attributes: { 'data-link': target, ...(wiki && { 'data-wiki': '1' }), title: missing ? 'No such file yet: click to create it' : target } }).range(from, to)); };
  const lines = (from, to, cls) => { for (let pos = Math.max(from, view.viewport.from); pos <= Math.min(to, view.viewport.to);) { const l = doc.lineAt(pos); out.push(lineOf(typeof cls === 'string' ? cls : cls(l)).range(l.from)); pos = l.to + 1; } };
  const front = propertiesEnd(doc.sliceString(0, 20000));
  if (front) lines(0, front - 1, 'md-front');

  for (const { from, to } of view.visibleRanges) tree.iterate({ from, to, enter(n) {
    if (n.name === 'Document') return true;
    if (n.from < front) return n.to > front;
    const h = /^(ATX|Setext)Heading(\d)$/.exec(n.name);
    if (h) { lines(n.from, n.to, `md-h md-h${h[2]}`); return true; }
    if (n.name === 'InlineCode' && hooks.dataview && !near(n.from, n.to)) { const m = /^(`+)([\s\S]*)\1$/.exec(doc.sliceString(n.from, n.to)), q = m && inlineQuery(m[2]), html = q && hooks.dataview(q, true); if (html) { swap(n.from, n.to, new Value(html, hooks)); return false; } }
    if (STYLED[n.name]) out.push(styled(STYLED[n.name]).range(n.from, n.to));
    if (HIDE.has(n.name) || (n.name === 'CodeMark' && n.node.parent.name === 'InlineCode')) { const p = n.node.parent; if (!near(p.from, p.to)) hide(n.from, n.to); return false; }
    switch (n.name) {
      case 'Table': return n.node.parent.name !== 'Document';
      case 'HeaderMark': if (n.node.parent.name.startsWith('ATX') && !onLine(n.from)) { const line = doc.lineAt(n.from), start = n.from === n.node.parent.from; hide(start ? n.from : n.from - 1, start ? Math.min(line.to, n.to + /^\s*/.exec(doc.sliceString(n.to, line.to))[0].length) : n.to); } return false;
      case 'QuoteMark': if (!onLine(n.from)) hide(n.from, Math.min(doc.lineAt(n.from).to, n.to + (doc.sliceString(n.to, n.to + 1) === ' ' ? 1 : 0))); return false;
      case 'Blockquote': {
        if (n.node.parent.name === 'Blockquote') return true;
        const p = n.node.getChild('Paragraph'), first = p && doc.lineAt(p.from), m = first && CALLOUT.exec(doc.sliceString(p.from, first.to));
        lines(n.from, n.to, m ? (l) => `md-callout md-callout-${calloutKind(m[1])}${l.from === first.from ? ' md-callout-title' : ''}` : 'md-quote');
        if (m && !onLine(p.from)) { const length = m[0].length - m[2].length; if (m[2].trim()) hide(p.from, p.from + length); else swap(p.from, p.from + length, new Mark('', m[1][0].toUpperCase() + m[1].slice(1).toLowerCase())); }
        return true;
      }
      case 'FencedCode': case 'CodeBlock': {
        const a = doc.lineAt(n.from).from, b = doc.lineAt(n.to).to, active = near(a, b);
        lines(n.from, n.to, (l) => `md-codeline${l.from === a ? ' md-code-first' : ''}${l.to === b ? ' md-code-last' : ''}`);
        if (!active) for (const c of n.node.getChildren('CodeMark')) hide(c.from, c.to);
        return true;
      }
      case 'HorizontalRule': if (!onLine(n.from)) swap(n.from, n.to, new Mark('md-rule', '')); return false;
      case 'ListMark': {
        const task = n.node.parent.getChild('Task'), line = doc.lineAt(n.from), space = /^\s?/.exec(doc.sliceString(n.to, line.to))[0].length;
        if (task && doc.lineAt(task.from).number === line.number) { if (!near(n.from, n.to)) hide(n.from, n.to + space); } else if (/[-*+]/.test(doc.sliceString(n.from, n.to)) && !near(n.from, n.to)) swap(n.from, n.to, new Mark('md-bullet', '•'));
        return false;
      }
      case 'TaskMarker': { const done = /x/i.test(doc.sliceString(n.from, n.to)); if (!near(n.from, n.to - 1)) swap(n.from, n.to, new Box(done)); if (done) { const end = Math.min(n.node.parent.to, doc.lineAt(n.from).to); if (end > n.to + 1) out.push(styled('md-done').range(n.to + 1, end)); }; return false; }
      case 'WikiLink': {
        const text = doc.sliceString(n.from, n.to), embed = text[0] === '!', open = embed ? 3 : 2, w = readWiki(text.slice(open, -2)), active = near(n.from, n.to);
        if (embed && isImage(w.target)) { if (!active) swap(n.from, n.to, new Picture(w.target, true, w.target, hooks)); return false; }
        const bar = text.indexOf('|'), a = n.from + (bar > 0 ? bar + 1 : open), b = n.to - 2;
        link(a, b, text.slice(open, -2), true, !!w.target && hooks.missing(w.target));
        if (!active) { hide(n.from, a); hide(b, n.to); }
        return false;
      }
      case 'Image': {
        const url = n.node.getChild('URL'), marks = n.node.getChildren('LinkMark'); if (!url || near(n.from, n.to)) return false;
        const src = doc.sliceString(url.from, url.to).replace(/^<|>$/g, ''), alt = doc.sliceString(marks[0].to, marks[1].from);
        if (/^https?:/i.test(src)) { hide(n.from, marks[0].to); link(marks[0].to, marks[1].from, src); hide(marks[1].from, n.to); } else swap(n.from, n.to, new Picture(src, false, alt, hooks));
        return false;
      }
      case 'Link': {
        const url = n.node.getChild('URL'), marks = n.node.getChildren('LinkMark'); if (!url) return true;
        const target = doc.sliceString(url.from, url.to).replace(/^<|>$/g, '');
        link(marks[0].to, marks[1].from, target);
        if (!near(n.from, n.to) && marks[1].from > marks[0].to) { hide(n.from, marks[0].to); hide(marks[1].from, n.to); }
        return true;
      }
      case 'URL': if (!['Link', 'Image', 'LinkReference'].includes(n.node.parent.name)) { const u = doc.sliceString(n.from, n.to); link(n.from, n.to, /^www\./i.test(u) ? `https://${u}` : u); } return false;
      case 'Escape': if (!near(n.from, n.to)) hide(n.from, n.from + 1); return false;
      case 'HTMLBlock': case 'CommentBlock': lines(n.from, n.to, 'md-html'); return false;
      default: return true;
    }
  } });
  return Decoration.set(out, true);
}

export function liveView(hooks) {
  const tables = tableField(hooks);
  const rest = ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = draw(view, hooks); }
    update(u) { if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(again))) || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = draw(u.view, hooks); }
  }, { decorations: (p) => p.decorations });
  return [
    tables, propertiesField(hooks), hooks.query ? queriesField(hooks) : [], hooks.dataview ? dataviewField(hooks) : [], rest, EditorView.lineWrapping, EditorView.editorAttributes.of({ class: 'md-live' }),
    Prec.high(keymap.of([{ key: 'ArrowDown', run: intoTable(tables, true) }, { key: 'ArrowUp', run: intoTable(tables, false) }])),
    EditorView.domEventHandlers({ mousedown(e, view) {
      const el = e.target.closest?.('.cm-line [data-link]'); if (!el || e.button || e.shiftKey || e.altKey) return false;
      // With the caret in the link, a plain click only moves it.
      const pos = view.posAtDOM(el), inside = view.hasFocus && view.state.selection.ranges.some((r) => r.from >= pos - 2 && r.to <= pos + el.textContent.length + 2);
      if (inside && !e.ctrlKey && !e.metaKey) return false;
      e.preventDefault(); hooks.follow(el.dataset.link, !!el.dataset.wiki); return true;
    } }),
  ];
}

// A new table under the caret's line, with the caret in its first cell.
export function insertTable(view) {
  const { doc, selection } = view.state, line = doc.lineAt(selection.main.head), blank = !line.text.trim();
  const at = blank ? line.from : line.to, before = blank ? (line.number > 1 && doc.line(line.number - 1).text.trim() ? '\n' : '') : '\n\n';
  const table = '|     |     |\n| --- | --- |\n|     |     |', next = line.number < doc.lines && doc.line(line.number + 1).text.trim();
  const from = at + before.length;
  view.dispatch({ changes: { from: at, to: blank ? line.to : at, insert: `${before}${table}${next ? '\n' : ''}` }, selection: { anchor: from + 2 }, scrollIntoView: true, userEvent: 'input' });
  if (!focusCell(view, from, 0, 0)) view.focus();
}
// Draws again when what a link leads to is known, or has changed.
export const redrawLive = (view) => view.dispatch({ effects: again.of(null) });
