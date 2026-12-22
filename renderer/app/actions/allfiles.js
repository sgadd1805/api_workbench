// All files as one page (views/allfiles.js): which files are on it, reading the ones near the screen, drawing what can be
// seen, and keeping the reader's place while files above turn out longer or shorter than their size suggested.
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { DB, S, saveDB, currentProject } from '../store.js';
import { showing } from '../groups.js';
import { scrollable } from '../autoscroll.js';
import { HEAD, layout, fileAt, chunksIn, placeAt, topOf, linesOf } from '../allfiles.js';
import { onAllFilesPage, pageHtml, headHtml, chunkHtml, chunkTop, rowHtml, ROW } from '../views/allfiles.js';
import { renderPage } from '../views/index.js';
import { openFile } from './files.js';
import { setPage } from './core.js';

const index = (op, opts) => window.electronAPI.fileIndex(op, opts);
const EXCLUDE = 'package-lock.json, yarn.lock, pnpm-lock.yaml, *.min.js, *.min.css, *.map'; // long, and nobody reads them
const KEEP = 40e6, COLOURED = 300000; // characters of text kept, and the longest file that gets colours
const A = { root: null, folder: '', include: '', exclude: null, files: [], by: new Map(), tops: new Float64Array(0), height: 0, shown: 0, left: null, texts: new Map(), kept: 0, loading: new Set(), drawn: new Map(), place: null, asked: null, state: 'new', now: -1 };
const $ = (sel) => A.root.querySelector(sel);
const scroller = () => A.root && $('.af-scroll');

// ---- the element: made once, put back whenever the page is drawn
onAllFilesPage((host) => {
  A.exclude ??= DB.settings.allFilesExclude ?? EXCLUDE;
  const folder = currentProject().codeFolder;
  if (!A.root) {
    A.root = document.createElement('div'); A.root.className = 'af-page'; A.root.innerHTML = pageHtml(A);
    scroller().addEventListener('scroll', () => { if (!A.busy) A.place = placeAt(A.files, A.tops, scroller().scrollTop); draw(); }, { passive: true });
    $('.af-list').addEventListener('scroll', drawList, { passive: true });
    scroller().addEventListener('dblclick', (e) => { const l = e.target.closest('.af-line'); if (l) openFile(joinPath(A.folder, l.closest('.af-file').dataset.path), { at: { line: +l.dataset.n } }); });
    new ResizeObserver(() => { if (A.root.isConnected && A.shown) laySoon(); }).observe(scroller());
  }
  if (A.root.parentElement !== host) { host.replaceChildren(A.root); putBack(); }
  if (folder !== A.folder) { Object.assign(A, { folder, place: null, include: '' }); $('#af-include').value = ''; clear(); list(); }
});
scrollable('allfiles', { find: scroller, showing: () => (A.state === 'ready' && near(scroller().scrollTop, scroller().clientHeight).every((i) => ready(A.files[i])) ? '' : null) });

function clear() { A.texts.clear(); A.kept = 0; for (const el of A.drawn.values()) el.remove(); A.drawn.clear(); }

// ---- which files
async function list() {
  const asked = A.asked = {}; if (!A.files.length) A.state = 'loading';
  say();
  const r = await index('all', { folder: A.folder, include: A.include, exclude: A.exclude });
  if (A.asked !== asked) return;
  if (!r.ok) { Object.assign(A, { state: 'failed', error: r.error, files: [] }); lay(); return; }
  const old = A.by; A.by = new Map();
  A.files = r.files.map(([path, size]) => { const was = old.get(path), f = was?.size === size ? was : { path, size }; A.by.set(path, f); return f; });
  for (const path of [...A.texts.keys()]) if (!A.by.has(path) || A.by.get(path) !== old.get(path)) drop(path);
  Object.assign(A, { state: 'ready', left: r.left, building: r.building });
  lay();
}
function say() {
  const n = A.files.length, { state, left } = A, plural = (k) => `${k.toLocaleString()} ${k === 1 ? 'file' : 'files'}`;
  const out = left ? [left.secret && `${left.secret.toLocaleString()} that may hold secrets`, left.binary && `${left.binary.toLocaleString()} without text`].filter(Boolean).join(', ') : '';
  $('.af-count').textContent = state === 'loading' ? 'Listing files…' : n ? `${A.now >= 0 ? `${(A.now + 1).toLocaleString()} of ` : ''}${plural(n)}` : '';
  $('.af-count').title = out ? `Left out: ${out}` : '';
  const none = $('.af-none'); none.hidden = state === 'loading' || !!n; $('.af-body').hidden = !none.hidden;
  none.textContent = state === 'failed' ? A.error : A.include ? 'No file has a name like that.' : `No files to show here.${out ? ` Left out: ${out}.` : ''}`;
}

// ---- where everything is
// Browsers stop at 33 million pixels of the screen, and zoom counts.
const most = () => 28e6 / Math.max(1, devicePixelRatio);
function lay() {
  Object.assign(A, layout(A.files, most()));
  const all = $('.af-all'), rest = A.files.length - A.shown;
  // Room for the last file's header to get to the top as well
  all.style.height = `${A.height + Math.max(rest ? 60 : 0, A.shown ? scroller().clientHeight - (A.height - A.tops[A.shown - 1]) : 0)}px`;
  let end = all.querySelector('.af-end'); if (rest && !end) { end = document.createElement('p'); end.className = 'af-end hint'; all.append(end); }
  if (end) { end.hidden = !rest; end.style.top = `${A.height}px`; end.textContent = `${rest.toLocaleString()} more files don't fit on one page. Show fewer with the fields above to get to them.`; }
  for (const [path, el] of A.drawn) { const i = A.files.indexOf(A.by.get(path)); if (i < 0 || i >= A.shown) { el.remove(); A.drawn.delete(path); } }
  putBack();
}
function putBack() {
  const el = scroller(); say(); if (!A.root.isConnected) return;
  A.busy = true; el.scrollTop = topOf(A.files, A.tops, A.place); A.busy = false;
  A.now = -1; draw(); drawList();
}
let laying = 0; // several files read at once move the page once
const laySoon = () => { laying ||= requestAnimationFrame(() => { laying = 0; if (scroller().clientHeight) A.place = placeAt(A.files, A.tops, scroller().scrollTop) || A.place; lay(); }); };

// ---- reading
const ready = (f) => !!f.why || A.texts.has(f.path);
const near = (top, height) => { if (!A.shown) return []; const a = fileAt(A.tops, top), b = fileAt(A.tops, top + height), out = []; for (let i = a; i <= b; i++) out.push(i); return out; };
function drop(path) { const t = A.texts.get(path); if (!t) return; A.kept -= t.text.length; A.texts.delete(path); A.drawn.get(path)?.remove(); A.drawn.delete(path); }
async function read(f) {
  if (ready(f) || A.loading.has(f)) return;
  A.loading.add(f);
  const r = await index('read', { folder: A.folder, path: f.path }); A.loading.delete(f);
  if (A.by.get(f.path) !== f) return;
  const before = f.lines ?? -1;
  if (!r.ok || r.why) f.why = r.error || r.why;
  else {
    const starts = linesOf(r.text), t = { text: r.text, starts, spans: null };
    A.texts.set(f.path, t); A.kept += r.text.length; f.lines = starts.length;
    if (r.text.length < COLOURED) colour(f, t);
  }
  if (f.why || f.lines !== before) laySoon(); else draw();
}
let editor = null;
async function colour(f, t) {
  editor ||= import('../codeeditor.js').catch(() => null);
  const spans = await (await editor)?.coloursOf(f.path, t.text); if (!spans?.length || A.texts.get(f.path) !== t) return;
  t.spans = spans;
  for (const c of A.drawn.get(f.path)?.querySelectorAll('.af-chunk') || []) if (getSelection().isCollapsed || !getSelection().containsNode(c, true)) c.innerHTML = chunkHtml(t, +c.dataset.k);
}

// ---- drawing what's near the screen
function draw() {
  const el = scroller(); if (!el?.clientHeight || !A.shown) return;
  el.style.setProperty('--af-width', `${el.clientWidth}px`); // headers stay in view when a long line is scrolled to
  const { scrollTop: top, clientHeight: height } = el, from = top - height, to = top + height * 2, wanted = near(from, to - from), here = fileAt(A.tops, top);
  for (const i of wanted) drawFile(i, from, to);
  const keep = new Set(wanted.map((i) => A.files[i].path));
  for (const [path, x] of A.drawn) if (!keep.has(path)) { x.remove(); A.drawn.delete(path); }
  // What's on screen first, then what comes next.
  const visible = near(top, height); for (const i of [...visible, ...wanted, ...near(to, height)]) read(A.files[i]);
  if (A.kept > KEEP) for (const path of [...A.texts.keys()]) { if (A.kept <= KEEP / 2) break; if (!keep.has(path)) drop(path); }
  if (here !== A.now) { A.now = here; say(); showRow(); }
}
function drawFile(i, from, to) {
  const f = A.files[i], t = A.texts.get(f.path); let el = A.drawn.get(f.path);
  if (!el) { el = document.createElement('section'); el.className = 'af-file'; el.dataset.path = f.path; A.drawn.set(f.path, el); $('.af-all').append(el); }
  el.style.top = `${A.tops[i]}px`; el.style.height = `${(i + 1 < A.shown ? A.tops[i + 1] : A.height) - A.tops[i]}px`;
  const what = f.why ? 'why' : t ? 'text' : 'wait';
  if (el.dataset.is !== what) { el.dataset.is = what; el.innerHTML = headHtml(f) + (what === 'text' ? '<div class="af-text"></div>' : '<div class="af-text hint af-wait"></div>'); if (what !== 'text') el.lastChild.textContent = f.why || 'Reading…'; }
  if (what !== 'text') return;
  const range = chunksIn(A.tops[i], t.starts.length, from, to), box = el.lastChild, have = new Map([...box.children].map((c) => [+c.dataset.k, c]));
  for (const [k, c] of have) if (!range || k < range[0] || k > range[1]) c.remove();
  box.style.paddingTop = range ? `${chunkTop(range[0])}px` : '';
  if (range) for (let k = range[0]; k <= range[1]; k++) if (!have.has(k)) {
    const c = document.createElement('div'); c.className = 'af-chunk'; c.dataset.k = k; c.innerHTML = chunkHtml(t, k);
    box.insertBefore(c, [...box.children].find((x) => +x.dataset.k > k) || null); // in order, for selecting and reading aloud
  }
}

// ---- the list on the left
function drawList() {
  const el = $('.af-list'), all = $('.af-list-all'); if (!el.clientHeight) return;
  all.style.height = `${A.shown * ROW}px`;
  const a = Math.max(0, Math.floor(el.scrollTop / ROW) - 10), b = Math.min(A.shown, Math.ceil((el.scrollTop + el.clientHeight) / ROW) + 10);
  all.innerHTML = A.files.slice(a, b).map((f, n) => rowHtml(f, a + n, a + n === A.now)).join('');
}
function showRow() {
  const el = $('.af-list'), y = A.now * ROW;
  if (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y - el.clientHeight / 2;
  drawList();
}

function go(i) { if (!A.shown) return; scroller().scrollTop = A.tops[Math.min(A.shown - 1, Math.max(0, i))]; }
// To the next file's start, or back to this one's and then the one before.
export function stepFile(by) {
  const top = scroller().scrollTop, i = fileAt(A.tops, top + 1);
  go(by > 0 ? i + 1 : top - A.tops[i] > HEAD ? i : i - 1);
}

// Files changed on disk (main/fileindex.js): ones that are drawn are read again, and new ones find their place.
let again = 0;
export function allFilesMoved(m) {
  if (!A.root || m.folder !== A.folder) return;
  const listed = m.event === 'state' ? A.building && !m.building : true; if (!listed) return;
  for (const path of m.paths || []) { const f = A.by.get(path); if (f) { drop(path); delete f.why; f.size = -1; } }
  clearTimeout(again); again = setTimeout(() => { if (showing('allfiles')) list(); else A.folder = ''; }, 300);
}

let typing = 0;
export function onAllFilesInput(el) {
  if (el.id !== 'af-include' && el.id !== 'af-exclude') return false;
  if (el.id === 'af-include') A.include = el.value; else { A.exclude = el.value; DB.settings.allFilesExclude = el.value; saveDB(); }
  clearTimeout(typing); typing = setTimeout(list, 250); return true;
}
// dir: only that folder, from the code folder
export function openAllFiles(dir = '') {
  if (!currentProject()?.codeFolder) { notify('This project has no code folder yet: choose one in the Files view', 'error'); return; }
  setPage('allfiles');
  if (!A.root) renderPage('allfiles');
  if (dir !== A.include) { A.include = dir; $('#af-include').value = dir; A.place = null; list(); }
  scroller().focus({ preventScroll: true });
}

export const allFilesActions = {
  'open-allfiles'() { openAllFiles(A.include); },
  'af-go'(d) { go(A.files.indexOf(A.by.get(d.path))); },
  'af-open'(d) { openFile(joinPath(A.folder, d.path)); },
  'af-prev'() { stepFile(-1); },
  'af-next'() { stepFile(1); },
};
