// What the Insomnia and Bruno imports share. Both turn their file into the shape of a Postman collection and let
// postman.js make the project from it, so sign-in, bodies, scripts and the report work the same for all three.
import { addPostmanEnvironment, newReport, OWN_FIELDS, projectFromPostman, text } from './postman.js';
import { splitUrl } from './query.js';
import { encodeKeepingVars, resolve } from './vars.js';
import { secretLooking } from './varlog.js';
import { VAR_SOURCE } from '../shared/dynvars.js';

export { OWN_FIELDS };
const VAR = new RegExp(VAR_SOURCE, 'g');

// Every string in a value, changed by fn.
export const mapStrings = (value, fn) => {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((x) => mapStrings(x, fn));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  return value;
};

// A URL with the turned-on parameters that it doesn't have yet. rows: [{ name, value, on }]
export function withParams(url, rows) {
  const on = rows.filter((x) => x.on && x.name);
  if (!on.length) return url;
  const { base, query, hash } = splitUrl(url);
  return `${base}?${[query, ...on.map((x) => encodeKeepingVars(x.name) + (x.value === '' ? '' : `=${encodeKeepingVars(x.value)}`))].filter(Boolean).join('&')}${hash}`;
}

// '/shop.Orders/Get' → { service: 'shop.Orders', method: 'Get' }
export const grpcTarget = (path) => { const [service = '', method = ''] = text(path).replace(/^\//, '').split('/'); return { service, method }; };
export const withDefaultScheme = (url, scheme) => (!url || /^([a-z][\w+.-]*:\/\/|\{\{)/i.test(url) ? url : `${scheme}://${url}`);

// Variables set on a folder or request only count there, and this app has none like that: their values are written
// into the requests instead. One that looks like a credential becomes a secret variable, so it isn't shown or exported.
// secrets: the collection's variables [{ key, value, type }] that those are added to.
export function localVariables(secrets) {
  const none = new Map();
  const fill = (value, vars) => String(value).replace(VAR, (m, name) => vars.get(name) ?? m);
  // rows: [{ name, value }] of this level; outer: the level above's → Map name → text to write in its place
  const add = (outer, rows, where) => {
    if (!rows.length) return outer;
    const own = new Map(rows.map((x) => [x.name, x.value])), out = new Map(outer);
    // A value can use its neighbours, and one that uses its own name means the level above's.
    const expand = (name, within) => own.get(name).replace(VAR, (m, inner) => (own.has(inner) && !within.includes(inner) ? expand(inner, [...within, inner]) : outer.get(inner) ?? m));
    for (const name of own.keys()) {
      const value = expand(name, [name]);
      if (!secretLooking(name) || !value || /^\{\{[^{}]+\}\}$/.test(value)) { out.set(name, value); continue; }
      const base = `${name}_${where}`.replace(/[^\w.-]+/g, '_');
      let key = base;
      for (let n = 2; secrets.some((x) => x.key === key); n++) key = `${base}${n}`;
      secrets.push({ key, value, type: 'secret' });
      out.set(name, `{{${key}}}`);
    }
    return out;
  };
  return { none, add, fill: (value, vars) => (vars.size ? mapStrings(value, (s) => fill(s, vars)) : value) };
}

// The project for a collection in Postman's shape, with its environments. envs: [{ name, values: [{ key, value, enabled?, type? }] }];
// the first one becomes the active one. baseName: what to call the collection's own variables. → project
export function buildProject(collection, { report, envs = [], baseName = '' }) {
  const p = projectFromPostman(collection, report);
  const base = p.envs.find((e) => e.collectionVars);
  if (base && baseName) base.name = baseName;
  const added = envs.map((e) => addPostmanEnvironment(p, e, report).env);
  if (added.length) {
    p.activeEnv = added[0].id;
    // A shared variable made from one that each environment sets: those have it filled in, so it isn't a problem.
    const lacking = report.check.find((x) => /isn't in the file/.test(x.text));
    if (lacking) {
      lacking.where = lacking.where.filter((name) => added.some((e) => e.vars.some((v) => `{{${v.k}}}` === name && v.on && resolve(v.v, {}).includes('{{'))));
      if (!lacking.where.length) report.check.splice(report.check.indexOf(lacking), 1);
    }
  }
  return p;
}
export { newReport };
