// The themes' colours (styles/app.css): text stays readable on every surface it's drawn on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../styles/app.css', import.meta.url), 'utf8');
const colours = (start) => Object.fromEntries([...css.slice(css.indexOf(start)).split('}')[0].matchAll(/--([\w-]+): (#[0-9a-f]{6})\b/g)].map((m) => [m[1], m[2]]));
const THEMES = { dark: colours(':root {'), light: colours(':root[data-theme="light"] {'), system: colours(':root[data-theme="system"] {') };

const light = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const [name, c] of Object.entries(THEMES)) test(`${name}: text, labels and white on filled buttons have a contrast of at least 4.5`, () => {
  const low = [];
  const check = (what, a, b) => { if (contrast(a, b) < 4.5) low.push(`${what}: ${contrast(a, b).toFixed(2)}`); };
  for (const bg of ['bg', 'sidebar-bg', 'panel-bg', 'term-bg']) for (const fg of ['text', 'text-muted', 'accent', 'success', 'error', 'warning', 'method-patch', 'method-ws', 'method-sse', 'method-gql', 'method-grpc']) check(`${fg} on ${bg}`, c[fg], c[bg]);
  for (const bg of ['accent-fill', 'accent-hover', 'error-fill']) check(`white on ${bg}`, '#ffffff', c[bg]);
  assert.deepEqual(low, []);
});
test('"system" in light mode has the light theme\'s colours', () => assert.deepEqual(THEMES.system, THEMES.light));
