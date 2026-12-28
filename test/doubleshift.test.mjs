// Shift Shift opens the search (renderer/shared/doubleshift.js), and files by name in its results (actions/search.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: new Proxy({}, { get: () => async () => null }) };
const el = () => new Proxy({ style: {}, dataset: {} }, { get: (t, k) => (k in t ? t[k] : () => null), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { getElementById: el, body: el(), documentElement: el(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
const { doubleShift } = await import('../renderer/shared/doubleshift.js');
const { withFiles, paletteResults } = await import('../renderer/app/actions/search.js');

// steps: '+x' a key down, '-x' up, 'click', or a number of ms to wait → how often the search opened
function press(...steps) {
  let t = 1000, opened = 0;
  const keys = doubleShift(() => { opened++; }, () => t);
  for (const s of steps) {
    if (typeof s === 'number') t += s;
    else if (s === 'click') keys.other();
    else { const [mod, key] = s.slice(1).includes('+') ? s.slice(1).split('+') : ['', s.slice(1)]; keys[s[0] === '+' ? 'down' : 'up']({ key, [`${mod}Key`]: true }); }
  }
  return opened;
}
const TAP = ['+Shift', 60, '-Shift', 100];

test('Shift twice opens it once, however fast a third press follows', () => {
  assert.equal(press(...TAP, ...TAP), 1);
  assert.equal(press(...TAP, ...TAP, ...TAP), 1);
  assert.equal(press(...TAP), 0);
});

test('capitals, clicks, slow presses and other keys with Shift don\'t open it', () => {
  assert.equal(press('+Shift', 40, '+A', 40, '-A', 20, '-Shift', 50, '+Shift', 40, '+B', 40, '-B', 20, '-Shift'), 0, 'AB');
  assert.equal(press(...TAP, '+Shift', 40, '+A', 40, '-A', '-Shift'), 0, 'a press, then a capital');
  assert.equal(press(...TAP, '+a', '-a', ...TAP), 0, 'a letter between');
  assert.equal(press('+Shift', 'click', 50, '-Shift', 50, '+Shift', 'click', 50, '-Shift'), 0, 'Shift+click');
  assert.equal(press(...TAP, 600, ...TAP), 0, 'too far apart');
  assert.equal(press('+Shift', 900, '-Shift', 50, ...TAP), 0, 'held');
  assert.equal(press(...TAP, '+ctrl+Shift', 40, '-Shift'), 0, 'Ctrl+Shift');
});

test('files are placed among the results by how well they match, loose matches last', () => {
  const items = [{ kind: 'command', title: 'Import orders' }, { kind: 'request', title: 'Reorder', path: '/reorder', method: 'GET' }];
  const found = withFiles(paletteResults(items, 'order'), '/code', ['src/OrderService.java', 'src/old/rider.txt'], 'order');
  assert.deepEqual(found.map((x) => x.title), ['Import orders', 'OrderService.java', 'Reorder', 'rider.txt']);
  assert.deepEqual([found[1].kind, found[1].dir, found[1].file], ['file', 'src', '/code/src/OrderService.java']);
});
