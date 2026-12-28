// Shift pressed twice by itself, as in IntelliJ, opens the search. It counts when the second press is let go, so
// typing capitals, Shift+click and any other key with Shift never open it.
const WITHIN = 400; // ms: how long a press may be held, and from the first press's end to the second's

// → { down(e), up(e), other() }; `now` is only for tests
export function doubleShift(run, now = () => performance.now()) {
  let pressed = 0, tapped = 0; // when Shift went down by itself, and when such a press ended; 0: not
  const other = () => { pressed = 0; tapped = 0; };
  return {
    other,
    down(e) {
      if (e.key !== 'Shift' || e.ctrlKey || e.altKey || e.metaKey) return other();
      if (!e.repeat) pressed = now();
    },
    up(e) {
      if (e.key !== 'Shift' || !pressed) return other();
      const t = now(), quick = t - pressed <= WITHIN, second = tapped && t - tapped <= WITHIN;
      pressed = 0; tapped = quick && !second ? t : 0;
      if (quick && second) run();
    },
  };
}

// On the way down (capture), as editors and the terminal keep some keys to themselves.
export function wireDoubleShift(run) {
  const keys = doubleShift(run);
  document.addEventListener('keydown', keys.down, true);
  document.addEventListener('keyup', keys.up, true);
  for (const what of ['pointerdown', 'wheel']) document.addEventListener(what, keys.other, { capture: true, passive: true });
  window.addEventListener('blur', keys.other);
}
