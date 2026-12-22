// All files as one page: where each file is on it. The page is as long as all files together, but only what's near the
// screen is drawn (views/allfiles.js) and read, so a file's length is a guess from its size until it has been read. No DOM here.
export const HEAD = 30, LINE = 19, GAP = 18; // px: a file's header, a line, and the space after a file
export const CHUNK = 60; // lines drawn at a time
export const LONGEST = 2000; // characters shown of a line

export const guessLines = (size) => Math.max(1, Math.round(size / 34));
export const heightOf = (f) => HEAD + Math.max(1, f.why ? 1 : f.lines ?? guessLines(f.size)) * LINE + GAP;

// → { tops: where each file starts, height, shown: how many files fit: a browser can't draw a page of any length }
export function layout(files, most) {
  const tops = new Float64Array(files.length); let at = 0, shown = 0;
  for (; shown < files.length; shown++) {
    const h = heightOf(files[shown]); if (shown && at + h > most) break;
    tops[shown] = at; at += h;
  }
  return { tops: tops.subarray(0, shown), height: at, shown };
}
// The file at this height: the last one that starts at or above it.
export function fileAt(tops, y) {
  let a = 0, b = tops.length - 1;
  while (a < b) { const m = (a + b + 1) >> 1; if (tops[m] <= y) a = m; else b = m - 1; }
  return Math.max(0, a);
}
// The chunks of a file between two heights on the page → [first, last], or null
export function chunksIn(top, lines, from, to) {
  const start = top + HEAD, last = Math.ceil(lines / CHUNK) - 1, a = Math.max(0, Math.floor((from - start) / (CHUNK * LINE))), b = Math.min(last, Math.floor((to - start) / (CHUNK * LINE)));
  return a <= b ? [a, b] : null;
}

// Where the reader is: a file and how far into it. It's put back when files above turn out longer or shorter, come or go.
export const placeAt = (files, tops, y) => { if (!tops.length) return null; const i = fileAt(tops, y); return { path: files[i].path, i, off: y - tops[i] }; };
export function topOf(files, tops, place) {
  if (!place) return 0;
  let i = files.findIndex((f) => f.path === place.path), off = place.off;
  if (i < 0) { i = Math.min(place.i, tops.length - 1); off = 0; } // it's gone: what took its place
  return i < 0 || i >= tops.length ? tops.at(-1) || 0 : tops[i] + Math.min(off, heightOf(files[i]) - 1);
}

// spans: [[from, to, class]] over the whole text, in order. → one line's pieces as [text, class or '']
export function pieces(text, from, to, spans) {
  if (!spans?.length) return [[text.slice(from, to), '']];
  let a = 0, b = spans.length; while (a < b) { const m = (a + b) >> 1; if (spans[m][1] <= from) a = m + 1; else b = m; }
  const out = []; let at = from;
  for (; a < spans.length && spans[a][0] < to; a++) {
    const s = Math.max(at, spans[a][0]), e = Math.min(to, spans[a][1]); if (e <= s) continue;
    if (s > at) out.push([text.slice(at, s), '']);
    out.push([text.slice(s, e), spans[a][2]]); at = e;
  }
  if (at < to) out.push([text.slice(at, to), '']);
  return out;
}
// Where every line starts and ends, its line end left out.
export function linesOf(text) {
  const starts = [0]; for (let i = text.indexOf('\n'); i >= 0 && i + 1 < text.length; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}
export function lineEnd(text, starts, i) {
  let e = i + 1 < starts.length ? starts[i + 1] - 1 : text.endsWith('\n') ? text.length - 1 : text.length;
  if (e > starts[i] && text[e - 1] === '\r') e--;
  return Math.max(starts[i], e);
}
