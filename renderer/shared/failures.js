// Actions that fail where nothing catches the error: shown as a notice, so a click never just does nothing.
import { notify } from './notify.js';

const SAME_MS = 5000; // the same failure again within this long is shown once

// What a person can use of an error: without Electron's "Error invoking remote method 'x': " around it.
export const failureText = (reason) => String(reason?.message || reason || 'unknown error').replace(/^Error invoking remote method '[^']*': /, '').replace(/^Error: /, '');

export function showFailures(target = window, show = notify) {
  let last = '', at = 0;
  target.addEventListener('unhandledrejection', ({ reason }) => {
    if (reason?.name === 'AbortError') return; // cancelled on purpose
    const text = failureText(reason), now = Date.now();
    if (text === last && now - at < SAME_MS) return;
    last = text; at = now;
    show(`Something went wrong: ${text}`, 'error', 9000);
  });
}
