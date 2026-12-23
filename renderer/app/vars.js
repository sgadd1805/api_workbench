// {{variable}} substitution. Variables come from the project's active environment
// (Postman uses the same syntax, so imported collections keep working); {{$dynamic}} ones are made
// when sending (shared/dynvars.js).
import { VAR_SOURCE, dynamicValue } from '../shared/dynvars.js';

const VAR = new RegExp(VAR_SOURCE, 'g');

// Enabled variables of the active environment → { name: value }.
export function activeVars(p) {
  const env = p?.envs?.find((e) => e.id === p.activeEnv);
  return Object.fromEntries((env?.vars || []).filter((v) => v.on && v.k).map((v) => [v.k, v.v]));
}

// Replaces known {{names}}; unknown ones are left as written and reported via `missing`.
// dyn: a Map shared by one send, so each {{$expression}} gets one value throughout the request.
export function resolve(str, vars, missing, dyn = new Map()) {
  return String(str ?? '').replace(VAR, (m, name) => {
    if (Object.hasOwn(vars, name)) return vars[name];
    if (name.startsWith('$')) { const v = dynamicValue(name, dyn); if (v !== undefined) return v; }
    missing?.add(name);
    return m;
  });
}

// An address with its variables filled in, for showing: secrets stay hidden, and {{$dynamic}} or unknown ones stay as written.
// vars: { name: { value, secret } }
export const shownUrl = (url, vars, hide = () => '••••••') => String(url ?? '').replace(VAR, (m, name) => (Object.hasOwn(vars, name) ? (vars[name].secret ? hide(m) : String(vars[name].value ?? '')) : m));
// The same for copying: a secret stays its {{name}}, so it isn't pasted somewhere by accident.
export const copiedUrl = (url, vars) => shownUrl(url, vars, (m) => m);

// Enabled variables of the active environment → { name: { value, secret } }.
export function activeVarInfo(p) {
  const env = p?.envs?.find((e) => e.id === p.activeEnv);
  return Object.fromEntries((env?.vars || []).filter((v) => v.on && v.k).map((v) => [v.k, { value: v.v, secret: !!v.secret }]));
}

// The path of an address as typed: no scheme and host (or the {{variable}} in their place), no query. '' when it has none.
export function urlPath(url) {
  const m = /^(?:\{\{[^}]*\}\}|[^/?#{])*(\/[^?#]*)/.exec(String(url ?? '').trim().replace(/^[a-z][a-z\d+.-]*:\/\//i, ''));
  return m && m[1] !== '/' ? m[1] : '';
}

// encodeURIComponent that leaves {{variables}} intact, for building query strings / form bodies.
export function encodeKeepingVars(s) {
  let out = '', last = 0;
  for (const m of String(s).matchAll(VAR)) {
    out += encodeURIComponent(s.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + encodeURIComponent(String(s).slice(last));
}
