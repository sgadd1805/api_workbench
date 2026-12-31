// A query's rows as a report: rows that only have a name become headings, rows with nothing in them gaps, and the values of
// rows that the person chose are marked when they aren't what they should be. Whatever the columns are called. No DOM.
import { esc } from '../shared/html.js';

const blank = (v) => v === null || v === undefined || String(v).trim() === '';
const NUMBER = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?(e[-+]?\d+)?\s*%?$/i;
export const isNumber = (v) => !blank(v) && /\d/.test(v) && NUMBER.test(String(v).trim());
const plainNumber = (v) => Number(String(v).replace(/[,%\s]/g, ''));
const same = (a, b) => (isNumber(a) && isNumber(b) ? plainNumber(a) === plainNumber(b) : String(a).trim() === String(b).trim());

// mark: { rows: 'text' (names that start with it, upper or lower case), value: what they should be }
// → { columns: [name, value …], rows: [{ kind: 'row' | 'heading' | 'gap', name, values, checked, off: [index of a value that isn't as it should be] }], checked, off: [rows], shaped }
// shaped: it has headings and gaps, so it was meant to be read like this. null: too few columns for a report
export function asReport({ columns = [], rows = [] }, mark = {}) {
  // A first column that only counts the rows isn't their name.
  const from = columns.length > 2 && rows.length > 1 && rows.every((r, i) => r[0] === String(i + 1)) ? 1 : 0;
  if (columns.length - from < 2) return null;
  const start = String(mark.rows || '').trim().toLowerCase(), want = String(mark.value ?? '').trim() || '0';
  const list = rows.map((r) => {
    const name = r[from] ?? '', values = r.slice(from + 1), empty = values.every(blank);
    const kind = !empty ? 'row' : blank(name) ? 'gap' : 'heading', checked = kind === 'row' && !!start && String(name).trim().toLowerCase().startsWith(start);
    return { kind, name, values, checked, off: checked ? values.flatMap((v, i) => (blank(v) || same(v, want) ? [] : [i])) : [] };
  });
  return { columns: columns.slice(from), rows: list, checked: list.filter((x) => x.checked).length, off: list.filter((x) => x.off.length), shaped: list.some((x) => x.kind === 'heading') && list.some((x) => x.kind === 'gap') };
}

const cell = (v) => { const s = v ?? ''; return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// For Excel and others: all columns as they came. The mark at the start tells Excel that it is UTF-8.
export const toCsv = ({ columns, rows }) => `\uFEFF${[columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

// What Copy gives: a table for programs that take one (Outlook, Word, Teams), with its looks written into each cell since they
// drop style sheets, and text with tabs for the others (Excel, an editor).
const FONT = 'font-family:Segoe UI,Arial,sans-serif;font-size:12px;', LINE = 'border-bottom:1px solid #e0e0e0;';
export function toClipboard(result, report) {
  const columns = report ? report.columns : result.columns, right = (v) => (isNumber(v) ? 'text-align:right;' : '');
  const head = `<tr>${columns.map((c) => `<th style="padding:4px 10px;border-bottom:2px solid #444;background:#eef1f5;color:#222;text-align:left;${FONT}">${esc(c)}</th>`).join('')}</tr>`;
  const td = (v, look = '') => `<td style="padding:3px 10px;color:#222;${FONT}${LINE}${right(v)}${look}">${esc(v ?? '')}</td>`;
  const body = !report ? result.rows.map((r) => `<tr>${r.map((v) => td(v)).join('')}</tr>`) : report.rows.map((r) => {
    if (r.kind === 'gap') return `<tr><td colspan="${columns.length}" style="height:6px"></td></tr>`;
    if (r.kind === 'heading') return `<tr><td colspan="${columns.length}" style="padding:6px 10px;font-weight:bold;background:#d9e2f3;color:#222;${FONT}">${esc(r.name)}</td></tr>`;
    const back = r.checked ? 'background:#fff8e1;' : '';
    return `<tr>${td(r.name, `${back}text-align:left;`)}${r.values.map((v, i) => td(v, `${back}${r.off.includes(i) ? 'font-weight:bold;color:#b42318;' : ''}`)).join('')}</tr>`;
  });
  const line = (r) => r.map((v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t');
  return { html: `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #444;">${head}${body.join('')}</table>`,
    text: [columns, ...(report ? report.rows.map((r) => (r.kind === 'row' ? [r.name, ...r.values] : [r.name])) : result.rows)].map(line).join('\n') };
}
