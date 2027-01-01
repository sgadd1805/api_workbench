'use strict';
// Conditions on a request, for the Fake services page: which scenario line or response applies to it (main/mock.js).
// { from: 'path' | 'query' | 'header' | 'body' | 'text', name, op, value }
//   path: a {part} of the route's address; body: a field of a JSON body ('customer.id', 'items[0].id', 'items[*].id') or
//   of a form; text: the whole body. op: see TESTS; a value that is there several times passes when one of them does.
// All of a list must hold. One that isn't filled in holds for no request.
const num = (v) => (String(v).trim() === '' ? NaN : Number(v));
const TESTS = {
  is: (v, want) => v === want,
  in: (v, want) => want.split(',').map((x) => x.trim()).includes(v),
  contains: (v, want) => v.includes(want),
  matches: (v, want) => { try { return new RegExp(want).test(v); } catch { return false; } },
  more: (v, want) => num(v) > num(want),
  less: (v, want) => num(v) < num(want),
};
const needsBody = (when) => (when || []).some((c) => c.from === 'body' || c.from === 'text');

// The values at a field of parsed JSON: 'items[*].id' → every id.
function pick(root, path) {
  let at = [root];
  for (const key of path.replace(/^\$\.?/, '').replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean)) {
    at = at.flatMap((v) => (v === null || typeof v !== 'object' ? [] : key === '*' ? Object.values(v) : Object.hasOwn(v, key) ? [v[key]] : []));
  }
  return at;
}
const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// request: { route, path, url, headers, body }
function valuesOf({ from, name }, { route, path, url, headers, body }) {
  if (from === 'path') {
    const i = [...route.path.matchAll(/\{([^}]+)\}/g)].findIndex((m) => m[1] === name), found = i >= 0 && route.re.exec(path);
    return found ? [decoded(found[i + 1])] : [];
  }
  if (from === 'query') return url.searchParams.getAll(name);
  if (from === 'header') { const v = headers[name.toLowerCase()]; return v === undefined ? [] : [String(v)]; }
  if (from === 'text') return body ? [body] : [];
  if (from !== 'body' || !body) return [];
  if (/^application\/x-www-form-urlencoded/i.test(headers['content-type'] || '')) return new URLSearchParams(body).getAll(name);
  try { return pick(JSON.parse(body), name).map(text); } catch { return []; }
}

function holds(c, request) {
  const name = String(c.name || '').trim(), value = String(c.value ?? '').trim();
  if (!name && c.from !== 'text') return false;
  const values = valuesOf({ from: c.from, name }, request);
  if (c.op === 'there') return values.length > 0;
  if (c.op === 'missing') return !values.length;
  if (!value) return false;
  if (c.op === 'not') return !values.includes(value);
  return Object.hasOwn(TESTS, c.op) && values.some((v) => TESTS[c.op](v, value));
}
const allHold = (when, request) => (when || []).every((c) => holds(c, request));
// The first of `list` that fits the request: those with conditions first, then the first without.
const firstThatFits = (list, request) => list.find((x) => x.when?.length && allHold(x.when, request)) || list.find((x) => !x.when?.length) || null;

module.exports = { allHold, firstThatFits, needsBody, pick };
