// The wave of a recording under way (Audio page): a bar for each 80 ms of sound, the newest at the right. What was heard is kept
// here by name, so the wave goes on where it was when the page is drawn again.
import { onTabWindow } from './tabwindows.js';

const BAR = 3, GAP = 1, KEEP = 600;
const heard = {}; // name → levels, 0 to 1

export const clearWave = (name) => { heard[name] = []; };
export function addToWave(name, level) {
  const l = heard[name] ||= []; l.push(level); if (l.length > KEEP) l.shift();
  if (globalThis.document) for (const el of document.querySelectorAll(`sound-wave[name="${name}"]`)) el.ask();
}
export const waveHtml = (name, label) => `<sound-wave name="${name}" role="img" aria-label="Sound wave: ${label}"></sound-wave>`;

// Where the bars go in w × h. Quiet speech is only a few hundredths of full scale, so the height goes with the square root.
export function bars(levels, w, h) {
  const out = [];
  for (let i = levels.length - 1, x = w - BAR; i >= 0 && x >= 0; i--, x -= BAR + GAP) {
    const height = Math.max(1, Math.round(Math.sqrt(Math.min(1, Math.max(0, levels[i]))) * h));
    out.push({ x, y: (h - height) / 2, height });
  }
  return out;
}

// Each window knows only the elements it was told about itself.
export function defineWave({ customElements, HTMLElement }) {
  customElements.define('sound-wave', class extends HTMLElement {
    // Drawn when it gets its size, so also when the page was drawn again during a pause.
    connectedCallback() { this.canvas = document.createElement('canvas'); this.replaceChildren(this.canvas); this.sized = new ResizeObserver(() => this.draw()); this.sized.observe(this); }
    disconnectedCallback() { this.sized.disconnect(); }
    ask() { this.asked ||= requestAnimationFrame(() => this.draw()); }
    draw() {
      this.asked = 0;
      const w = this.clientWidth, h = this.clientHeight, dpr = window.devicePixelRatio || 1; if (!w || !h) return;
      Object.assign(this.canvas, { width: Math.round(w * dpr), height: Math.round(h * dpr) }); // empties it too
      const g = this.canvas.getContext('2d');
      g.scale(dpr, dpr); g.fillStyle = getComputedStyle(this).color;
      for (const { x, y, height } of bars(heard[this.getAttribute('name')] || [], w, h)) g.fillRect(x, y, BAR, height);
    }
  });
}
if (globalThis.customElements) { defineWave(globalThis); onTabWindow(({ win }) => defineWave(win)); }
