// Moving through an open diff: from one change (a run of added and removed lines) to the next, on to the next file after
// the last one. d is the page's open diff; its `change` is the one last gone to and `start` the one to open at.
const CHANGED = '.diff-row.diff-add, .diff-row.diff-del', MARKER = /^<{7}/;

// The first row of every change in the element, in order; for a conflicted file every conflict.
export function changesIn(el) {
  // Claude's notes (views/review.js) stand between the lines, and can hold lines of their own.
  const above = (r) => { let x = r.previousElementSibling; while (x?.matches('.rv-note')) x = x.previousElementSibling; return x; };
  const first = (r) => !above(r)?.matches(CHANGED);
  const rows = [...el.querySelectorAll(`${CHANGED}, .diff-side tr[data-hunk], .gp-marker`)].filter((r) => !r.closest('.rv-note'));
  return rows.filter((r) => (r.matches('tr') ? true : r.matches('.gp-marker') ? MARKER.test(r.textContent) : first(r)));
}
// Which change comes next, from the last one gone to if it's still in view, else from what's on screen.
export function nextChange(tops, { change, top, height, by }) {
  const seen = change != null && tops[change] >= top && tops[change] < top + height;
  if (seen) return change + by;
  if (by > 0) { const i = tops.findIndex((t) => t >= top); return i < 0 ? tops.length : i; }
  return tops.findLastIndex((t) => t < top);
}

const topOf = (el, row) => row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
function show(el, rows, d, i) {
  for (const old of el.querySelectorAll('.diff-current')) old.classList.remove('diff-current');
  d.change = i; d.changes = rows.length;
  const label = el.parentElement.querySelector('.diff-at'); if (label) label.textContent = changeLabel(d);
  if (!rows[i]) { el.scrollTop = 0; return; }
  rows[i].classList.add('diff-current');
  el.scrollTop = Math.max(0, topOf(el, rows[i]) - el.clientHeight / 4);
}
// Once a newly opened file's diff is drawn.
export function arriveAt(el, d) {
  if (!el || !d?.start || (!d.patch && !d.error)) return;
  const rows = changesIn(el);
  show(el, rows, d, d.start === 'last' ? rows.length - 1 : 0);
  d.start = '';
}
// → false when there's no further change in this file
export function stepChange(el, d, by) {
  const rows = changesIn(el), i = nextChange(rows.map((r) => topOf(el, r)), { change: d.change, top: el.scrollTop, height: el.clientHeight, by });
  if (!rows[i]) return false;
  show(el, rows, d, i);
  return true;
}
export const changeLabel = (d) => (d.changes ? `Change ${d.change + 1} of ${d.changes}` : '');
