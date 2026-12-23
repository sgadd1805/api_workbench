// Redraws parts of the page without losing the reader's place: runs draw(), then puts back the scroll position of every
// [data-scroll] list inside root, and the focus and caret of the field being typed in. A field without an id is found
// by its data attributes (rows: list, index, column), if it still holds the same text.
const fieldAt = (el) => (el.id ? `#${CSS.escape(el.id)}` : el.matches('input, textarea') && Object.keys(el.dataset).length
  ? el.tagName + [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') : '');
export function keepingPlace(root, draw) {
  const tops = new Map([...root.querySelectorAll('[data-scroll]')].map((el) => [el.dataset.scroll, el.scrollTop]));
  const el = document.activeElement, field = root.contains(el) ? fieldAt(el) : '', text = el.value;
  const caret = field && el.matches('input[type=text], textarea') ? [el.selectionStart, el.selectionEnd] : null;
  draw();
  for (const x of root.querySelectorAll('[data-scroll]')) if (tops.has(x.dataset.scroll)) x.scrollTop = tops.get(x.dataset.scroll);
  const again = field && document.querySelector(field);
  if (again && again !== document.activeElement && (again.id || again.value === text)) { again.focus({ preventScroll: true }); if (caret) again.setSelectionRange(...caret); }
}

// Scroll positions of a whole subtree by position in it, for copying them to another with the same markup.
export const scrollsOf = (root) => [...root.querySelectorAll('*')].flatMap((el, i) => (el.scrollTop || el.scrollLeft ? [[i, el.scrollTop, el.scrollLeft]] : []));
export function applyScrolls(root, saved) { const all = root.querySelectorAll('*'); for (const [i, top, left] of saved) if (all[i]) { all[i].scrollTop = top; all[i].scrollLeft = left; } }
