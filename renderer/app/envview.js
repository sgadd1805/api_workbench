// A project as it is with another environment active, for what runs beside the reader's own work (a schedule's pipeline). Everything else,
// read or written, is the project's own.
import { GENERAL } from './store.js';
export function inEnv(p, envId) {
  if (p.id === GENERAL || !envId) return p;
  let active = envId;
  return new Proxy(p, { get: (t, k) => (k === 'activeEnv' ? active : t[k]), set(t, k, v) { if (k === 'activeEnv') active = v; else t[k] = v; return true; } });
}
