// Scrolling by itself (renderer/app/autoscroll.js) and going from change to change in a diff (renderer/app/diffnav.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {} } };
const { advance } = await import('../renderer/app/autoscroll.js');
const { nextChange } = await import('../renderer/app/diffnav.js');

test('scrolls at the chosen speed, follows a jump, and rests at the end before it is done', () => {
  const p = { pos: 0, rest: 0 }, at = { height: 1000, view: 500, dt: 0.1, linesPerSec: 2 };
  let top = 0;
  for (let i = 0; i < 10; i++) top = advance(p, { ...at, top: Math.round(top) }).top; // elements round where they scroll to
  assert.ok(Math.abs(top - 38) < 0.01, 'one second at two lines of 19 px');
  assert.ok(advance(p, { ...at, top: 300 }).top > 300, 'goes on from a jump');
  p.pos = 499.5;
  let seconds = 0, r;
  do { r = advance(p, { ...at, top: 500 }); seconds += 0.1; } while (!r.done);
  assert.ok(seconds > 7.9 && seconds < 8.2, `a full screen rests up to 8 s, not ${seconds}`);
  const short = { pos: 0, rest: 0 };
  assert.equal(advance(short, { top: 0, height: 60, view: 500, dt: 1.4, linesPerSec: 4 }).done, false);
  assert.equal(advance(short, { top: 0, height: 60, view: 500, dt: 0.2, linesPerSec: 4 }).done, true, 'a file that fits rests, then is done');
});

test('next and previous change: from the last one gone to while it is in view, else from the screen', () => {
  const tops = [50, 400, 900, 950];
  assert.equal(nextChange(tops, { change: 0, top: 0, height: 500, by: 1 }), 1);
  assert.equal(nextChange(tops, { change: 2, top: 700, height: 300, by: 1 }), 3, 'also when both are on screen');
  assert.equal(nextChange(tops, { change: 0, top: 600, height: 300, by: 1 }), 2, 'scrolled away from it');
  assert.equal(nextChange(tops, { change: 0, top: 600, height: 300, by: -1 }), 1);
  assert.equal(nextChange(tops, { change: 3, top: 800, height: 300, by: 1 }), 4, 'past the last');
  assert.equal(nextChange(tops, { change: null, top: 0, height: 300, by: -1 }), -1);
});
