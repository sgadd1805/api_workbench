// Markdown tables as text and as cells. A change to one cell touches only that cell's text; adding, moving and removing
// rows or columns writes the table again with its columns lined up. No DOM.
const isDivider = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);
const shown = (s) => s.replace(/\\\|/g, '|'), written = (s) => s.replace(/\r?\n/g, '<br>').replace(/\\\|/g, '|').replace(/\|/g, '\\|').trim();

// One line's cells → [{ from, to }] in it, without the spaces around them.
function cellsOf(line) {
  const bars = [];
  for (let i = 0; i < line.length; i++) if (line[i] === '\\') i++; else if (line[i] === '|') bars.push(i);
  const start = /^\s*/.exec(line)[0].length, end = line.trimEnd().length, edges = bars.slice();
  if (edges[0] !== start) edges.unshift(start - 1);
  if (edges.at(-1) !== end - 1 || edges.length === 1) edges.push(end);
  return edges.slice(1).map((to, i) => {
    let from = edges[i] + 1, stop = to; const all = from;
    while (from < stop && /\s/.test(line[from])) from++;
    while (stop > from && /\s/.test(line[stop - 1])) stop--;
    if (from >= stop) from = stop = Math.min(all + 1, to);
    return { from, to: stop };
  });
}

// → { align: ['' | 'left' | 'center' | 'right'], rows: [[{ text, from, to } | { text: '' } where a row is short]] }, the first row the header; positions are in `text`
export function parseTable(text) {
  const lines = text.split('\n'); let at = 0;
  const all = lines.map((l) => { const line = l.replace(/\r$/, ''), cells = cellsOf(line).map((c) => ({ text: shown(line.slice(c.from, c.to)), from: at + c.from, to: at + c.to })); at += l.length + 1; return cells; });
  const wide = all[0].length, align = Array.from({ length: wide }, (_, i) => { const d = all[1]?.[i]?.text || ''; return d.endsWith(':') ? (d[0] === ':' ? 'center' : 'right') : d[0] === ':' ? 'left' : ''; });
  return { align, rows: all.filter((_, i) => i !== 1).map((r) => Array.from({ length: wide }, (_, i) => r[i] || { text: '' })) };
}
export const isTable = (text) => { const l = text.split('\n'); return l.length > 1 && isDivider(l[1]); };

export function writeTable({ align, rows }) {
  const cells = rows.map((r) => r.map((c) => written(typeof c === 'string' ? c : c.text))), size = (s) => [...s].length;
  const width = align.map((_, i) => Math.max(3, ...cells.map((r) => size(r[i]))));
  const pad = (s, i) => { const n = width[i] - size(s); return align[i] === 'right' ? ' '.repeat(n) + s : align[i] === 'center' ? ' '.repeat(n >> 1) + s + ' '.repeat(n - (n >> 1)) : s + ' '.repeat(n); };
  const line = (r) => `| ${r.map(pad).join(' | ')} |`;
  const rule = `| ${align.map((a, i) => (a === 'center' ? `:${'-'.repeat(width[i] - 2)}:` : a === 'right' ? `${'-'.repeat(width[i] - 1)}:` : a === 'left' ? `:${'-'.repeat(width[i] - 1)}` : '-'.repeat(width[i]))).join(' | ')} |`;
  return [line(cells[0]), rule, ...cells.slice(1).map(line)].join('\n');
}

// The change that gives one cell another text → { from, to, insert }, or null when it already has it.
export function cellChange(text, row, col, value) {
  const t = parseTable(text), c = t.rows[row]?.[col], next = written(value); if (!c || next === written(c.text)) return null;
  if (c.from !== undefined) {
    // An empty cell may have no room: "||" or "| |"
    const before = text[c.from - 1] === '|' ? ' ' : '', after = text[c.to] === '|' ? ' ' : '';
    return { from: c.from, to: c.to, insert: before + next + after };
  }
  // The row stops before this cell: write the row out.
  const starts = text.split('\n'), n = row ? row + 1 : 0, from = starts.slice(0, n).reduce((a, l) => a + l.length + 1, 0), cr = starts[n].endsWith('\r') ? 1 : 0;
  return { from, to: from + starts[n].length - cr, insert: `| ${t.rows[row].map((x, i) => (i === col ? next : written(x.text))).join(' | ')} |` };
}

// Whole-table changes. Rows count from the header, 0. → the new text
const moved = (list, from, to) => { const l = list.slice(), [x] = l.splice(from, 1); l.splice(to, 0, x); return l; };
export function changeTable(text, op, at, extra) {
  const { align, rows } = parseTable(text), cr = /\r\n/.test(text), blank = () => align.map(() => ({ text: '' }));
  const inAll = (fn) => rows.map((r) => fn(r.slice()));
  const done = (a, r) => { const s = writeTable({ align: a, rows: r }); return cr ? s.replace(/\n/g, '\r\n') + (text.endsWith('\r') ? '\r' : '') : s; };
  switch (op) {
    case 'add-row': { const r = rows.slice(); r.splice(Math.max(1, at), 0, blank()); return done(align, r); }
    case 'delete-row': return at && rows.length > 1 ? done(align, rows.filter((_, i) => i !== at)) : text;
    case 'move-row': return at > 0 && extra > 0 && extra < rows.length ? done(align, moved(rows, at, extra)) : text;
    case 'add-column': return done([...align.slice(0, at), '', ...align.slice(at)], inAll((r) => { r.splice(at, 0, { text: '' }); return r; }));
    case 'delete-column': return align.length > 1 ? done(align.filter((_, i) => i !== at), inAll((r) => r.filter((_, i) => i !== at))) : text;
    case 'move-column': return extra >= 0 && extra < align.length ? done(moved(align, at, extra), inAll((r) => moved(r, at, extra))) : text;
    case 'align': return done(align.map((a, i) => (i === at ? extra : a)), rows);
    case 'sort': { const by = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); return done(align, [rows[0], ...rows.slice(1).sort((a, b) => by.compare(a[at].text, b[at].text) * extra)]); }
    default: return text;
  }
}
