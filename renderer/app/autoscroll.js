// Hands-free scrolling of whatever shows a file: a play button in its bar, a speed in lines per second, and a pause the
// moment the reader scrolls, clicks in the text or presses a key. A view takes part with scrollable() and scrollButtons().
import { esc } from '../shared/html.js';
import { icon } from '../shared/icons.js';
import { DB, saveDB } from './store.js';

export const SPEEDS = [0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24];
const LINE = 19; // px
const views = new Map(); // id → { find(): the scrolling element, next()?: goes on to the next file → whether there is one, showing()?: which file it's on, or null while loading }
let playing = null; // { id, pos, last, rest, on }

export function scrollable(id, view) { if (view) views.set(id, view); else { if (playing?.id === id) playing = null; views.delete(id); } }
export const isScrolling = (id) => playing?.id === id;
const speed = () => (SPEEDS.includes(DB.settings.scrollSpeed) ? DB.settings.scrollSpeed : 2);

const inner = (id) => {
  const on = isScrolling(id), n = speed();
  const b = (action, name, title, off = false) => `<button class="row-btn" data-action="${action}" data-id="${esc(id)}" title="${title}" aria-label="${title}" ${off ? 'disabled' : ''}>${name}</button>`;
  return b('scroll-play', `${icon(on ? 'pause' : 'play')}<span>${on ? 'Pause' : 'Auto-scroll'}</span>`, `${on ? 'Pause' : 'Scroll by itself'} (F8)`)
    + (on ? `${b('scroll-slower', '−', 'Slower', n === SPEEDS[0])}<span class="hint">${n} ${n === 1 ? 'line' : 'lines'}/s</span>${b('scroll-faster', '+', 'Faster', n === SPEEDS.at(-1))}` : '');
};
export const scrollButtons = (id) => `<span class="auto-scroll" data-auto-scroll="${esc(id)}">${inner(id)}</span>`;
function redraw(id) { for (const el of document.querySelectorAll('[data-auto-scroll]')) if (el.dataset.autoScroll === id) el.innerHTML = inner(id); }

export function stopScroll() { if (!playing) return; const { id } = playing; playing = null; redraw(id); }
export function toggleScroll(id) {
  if (isScrolling(id)) { stopScroll(); return; }
  stopScroll();
  const el = views.get(id)?.find(); if (!el) return;
  // From the end it starts over, unless there's a next file to go to.
  if (atEnd(el) && el.scrollTop > 0 && !views.get(id).next) el.scrollTop = 0;
  playing = { id, pos: el.scrollTop, last: 0, rest: 0, on: undefined };
  redraw(id);
  requestAnimationFrame(tick);
}
const atEnd = (el) => el.scrollTop >= el.scrollHeight - el.clientHeight - 1;

// One step: where to scroll to, or that the end has been on screen long enough to read it.
export function advance(p, { top, height, view, dt, linesPerSec }) {
  if (Math.abs(top - p.pos) > 2) p.pos = top; // moved by something else, e.g. to another change
  const end = Math.max(0, height - view);
  if (p.pos < end - 1) { p.pos = Math.min(end, p.pos + linesPerSec * LINE * dt); p.rest = 0; return { top: p.pos }; }
  p.rest += dt;
  return { done: p.rest >= Math.min(8, Math.max(1.5, Math.min(height, view) / LINE / linesPerSec)) };
}
function tick(now) {
  const p = playing; if (!p) return;
  const v = views.get(p.id), el = v.find();
  if (!el?.isConnected || !el.clientHeight) { stopScroll(); return; }
  const dt = p.last ? Math.min(0.1, (now - p.last) / 1000) : 0; p.last = now;
  const on = v.showing ? v.showing() : '';
  if (on !== null) {
    if (on !== p.on) Object.assign(p, { on, pos: el.scrollTop, rest: 0 });
    const r = advance(p, { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight, dt, linesPerSec: speed() });
    if (r.top !== undefined) el.scrollTop = r.top;
    if (r.done && !v.next?.()) { stopScroll(); return; }
    if (r.done) p.rest = 0;
  }
  requestAnimationFrame(tick);
}

function change(by) { DB.settings.scrollSpeed = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, SPEEDS.indexOf(speed()) + by))]; saveDB(); if (playing) redraw(playing.id); }
export const scrollActions = {
  'scroll-play'(d) { toggleScroll(d.id); },
  'scroll-slower'() { change(-1); },
  'scroll-faster'() { change(1); },
};

const PASS = new Set(['F7', 'F8', 'Shift', 'Control', 'Alt', 'Meta']); // jumping to another change goes on from there
export function wireAutoScroll() {
  const inside = (e) => playing && views.get(playing.id).find()?.contains(e.target);
  for (const type of ['wheel', 'mousedown', 'touchmove']) document.addEventListener(type, (e) => { if (inside(e)) stopScroll(); }, { capture: true, passive: true });
  document.addEventListener('keydown', (e) => { if (playing && !PASS.has(e.key) && !e.altKey && !e.target.closest?.('.auto-scroll')) stopScroll(); }, true);
}
