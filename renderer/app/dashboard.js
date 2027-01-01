// The panels of the Dashboard page: their shape, and what their data comes to (views/dashboard.js draws it, actions/dashboard.js reads it).
// Imports nothing: store.js uses it.
//
// Project.dashboard: [Panel], in the order they are shown. Panel: { id, source, w: how many of the page's 12 columns it takes, name, and by source:
//   schedule, pipelines, alerts: the built-in ones (their id is their source)
//   query:    queryId, as: 'number' | 'table' | 'bar' | 'line', x, y (columns; '' = the first, and the last one), refreshSec (0 = only when asked)
//             limitOp: '' | 'above' | 'below', limit: values past it are marked red
//   logs:     sourceId ('' = all of the project's tasks and log sources): flagged lines (logwatch.js) since the app opened
//   requests: folder ('' = all of the project): how the last send of each went
//   task:     taskId: its state }
export const SOURCES = [['query', 'Database query'], ['logs', 'Log errors'], ['requests', 'Request results'], ['task', 'Task state']];
export const SHAPES = [['number', 'Number'], ['table', 'Table'], ['bar', 'Bar chart'], ['line', 'Line chart']];
export const AS_SHAPES = SHAPES.map(([v]) => v);
export const WIDTHS = [[3, 'Small'], [4, 'A third'], [6, 'Half'], [8, 'Two thirds'], [12, 'Full width']];
export const REFRESH = [['30', 'Every 30 seconds while this page is shown'], ['60', 'Every minute while this page is shown'], ['300', 'Every 5 minutes while this page is shown'], ['3600', 'Every hour while this page is shown'], ['0', 'Only when I press Refresh']];
export const BUILT_IN = { schedule: 'Schedule', pipelines: 'Pipelines', alerts: 'Alerts' };
export const PANEL_DEFAULTS = { source: 'query', name: '', w: 6, queryId: '', as: 'number', x: '', y: '', refreshSec: 300, limitOp: '', limit: '', sourceId: '', folder: '', taskId: '' };
export const firstPanels = () => [{ id: 'schedule', source: 'schedule', w: 8 }, { id: 'pipelines', source: 'pipelines', w: 4 }, { id: 'alerts', source: 'alerts', w: 8 }];

const number = (v) => (v === null || v === undefined || String(v).trim() === '' ? NaN : Number(v));
export function pastLimit(panel, v) {
  const n = number(v), limit = number(panel.limit);
  return !Number.isNaN(n) && !Number.isNaN(limit) && (panel.limitOp === 'above' ? n > limit : panel.limitOp === 'below' ? n < limit : false);
}

const at = (columns, name, otherwise) => { if (!name) return otherwise; const i = columns.findIndex((c) => c.toLowerCase() === name.trim().toLowerCase()); if (i < 0) throw new Error(`The query gives no column "${name}". It has ${columns.join(', ')}`); return i; };
// What the panel shows of a query's result { columns, rows }. Throws when it can't.
export function shaped(panel, { columns, rows }) {
  if (panel.as === 'number') {
    const y = at(columns, panel.y, 0), value = rows[0]?.[y];
    return { value: rows.length ? value : undefined, past: pastLimit(panel, value) };
  }
  const y = at(columns, panel.y, columns.length - 1);
  if (panel.as === 'table') return { columns, rows, y };
  const x = at(columns, panel.x, 0), points = rows.map((r) => ({ label: r[x] === null ? 'NULL' : String(r[x]), value: number(r[y]) }));
  if (points.length && points.every((p) => Number.isNaN(p.value))) throw new Error(`"${columns[y]}" has no numbers to draw. Choose another column`);
  return { x: columns[x], y: columns[y], points: points.filter((p) => !Number.isNaN(p.value)).map((p) => ({ ...p, past: pastLimit(panel, p.value) })) };
}

// Round steps for an axis from the lowest to the highest value, zero always being on it for bars → [number], 3 to 6 of them
export function ticks(min, max) {
  if (min === max) { if (max > 0) min = 0; else if (min < 0) max = 0; else max = 1; }
  const raw = (max - min) / 4, unit = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find((k) => k * unit >= raw - unit * 1e-9) * unit;
  const out = []; for (let k = Math.floor(min / step + 1e-9); k <= Math.ceil(max / step - 1e-9); k++) out.push(+(k * step).toPrecision(12));
  return out;
}
export const numberText = (v) => { const n = number(v); return Number.isNaN(n) || /^0\d/.test(String(v).trim()) || Math.abs(n) >= 2 ** 53 ? String(v ?? 'NULL') : n.toLocaleString([], { maximumFractionDigits: 6 }); };
// '2026-12-28' or '2026-12-28 00:00:00+00' → '28 Dec'; with a time of day '28 Dec 14:05'. Anything else as it is.
export function labelText(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d:\d\d)(:\d\d)?(\.\d+)?([+-]\d\d(:?\d\d)?|Z)?)?$/.exec(s); if (!m) return s;
  const day = new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString([], { day: 'numeric', month: 'short' });
  return m[4] && m[4] !== '00:00' ? `${day} ${m[4]}` : day;
}
