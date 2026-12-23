// Merging two sets of edits to the same data (db.json's DB): another program sharing the data folder (the VS Code
// extension) saved while the app was open. Three-way: `base` is what both started from, so what only one side changed
// is taken from that side. Lists are merged item by item: by id (projects, folders, requests …), by name for rows
// ({ k, v }), or by value (request ids, tags). Used by main/storage.js on save and by store.js on the page's own copy.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.hasOwn(o, k) && o[k] !== undefined; // undefined doesn't survive JSON: the same as missing

export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  return Object.keys(a).every((k) => same(a[k], b[k])) && Object.keys(b).every((k) => has(a, k) || !has(b, k));
}

// How the items of these lists are told apart, or null when they can't be (then a list is taken whole).
const KEYS = [(v) => (isObject(v) ? v.id : undefined), (v) => (isObject(v) ? v.k : undefined), (v) => (isObject(v) ? undefined : v)];
function keyFor(lists) {
  return KEYS.find((key) => lists.every((list) => {
    const keys = list.map(key);
    return keys.every((k) => (typeof k === 'string' && k !== '') || typeof k === 'number') && new Set(keys).size === keys.length;
  })) || null;
}

// The three-way merge of any value. Where both sides changed the same thing, `mine` wins and conflict(name of the item
// it is in) is called. name: of the item around this value.
function merge(base, mine, theirs, conflict, name = '') {
  if (same(mine, theirs) || same(base, theirs)) return mine;
  if (same(base, mine)) return theirs;
  if (isObject(mine) && isObject(theirs)) {
    const from = isObject(base) ? base : {}, label = mine.name || mine.title || name, out = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const v = k === 'updatedAt' ? Math.max(mine[k] || 0, theirs[k] || 0) : merge(from[k], mine[k], theirs[k], conflict, label);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const from = Array.isArray(base) ? base : [], key = keyFor([from, mine, theirs]);
    if (key) return mergeList(from, mine, theirs, key, conflict, name);
  }
  if (base !== undefined) conflict(name); // without a base, both only filled in something missing
  return mine;
}

function mergeList(base, mine, theirs, key, conflict, name) {
  const byKey = (list) => new Map(list.map((v) => [key(v), v]));
  const b = byKey(base), m = byKey(mine), t = byKey(theirs), kept = new Map();
  for (const k of new Set([...m.keys(), ...t.keys()])) {
    if (m.has(k) && t.has(k)) kept.set(k, merge(b.get(k), m.get(k), t.get(k), conflict, name));
    // Deleted on one side: stays deleted, unless the other side changed it meanwhile.
    else if (!b.has(k) || !same(b.get(k), m.has(k) ? m.get(k) : t.get(k))) kept.set(k, m.has(k) ? m.get(k) : t.get(k));
  }
  // The order: theirs if only they reordered, else mine. The other side's new items go after the one they followed there.
  const orderIn = (x) => [...x.keys()].filter((k) => b.has(k) && m.has(k) && t.has(k)).join('\n');
  const [lead, other] = orderIn(m) === orderIn(b) ? [t, m] : [m, t];
  const order = [...lead.keys()].filter((k) => kept.has(k)), placed = new Set(order);
  let after = -1;
  for (const k of other.keys()) {
    if (placed.has(k)) { after = order.indexOf(k); continue; }
    if (kept.has(k)) { order.splice(++after, 0, k); placed.add(k); }
  }
  return order.map((k) => kept.get(k));
}

// Which tabs are and were open and how the window is laid out belong to each window: never taken from the other side.
const OWN_SETTINGS = ['openTabs', 'activeTab', 'tabHistory', 'layout', 'sidebarWidth', 'notesWindow'];
export function withOwnSettings(db, own) {
  const settings = { ...db?.settings };
  for (const k of OWN_SETTINGS) if (has(own?.settings || {}, k)) settings[k] = own.settings[k]; else delete settings[k];
  return { ...db, settings };
}

// `value` with each `unreadable` in it replaced by what `base` has in that place ('' if nothing).
function withKnown(value, base, unreadable) {
  if (value === unreadable) return typeof base === 'string' ? base : '';
  if (Array.isArray(value)) {
    const from = Array.isArray(base) ? base : [], key = keyFor([from, value]);
    return value.map((v, i) => withKnown(v, key ? from.find((x) => key(x) === key(v)) : from[i], unreadable));
  }
  return isObject(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withKnown(v, base?.[k], unreadable)])) : value;
}

const requestLists = (db) => (db?.projects || []).flatMap((p) => [p, ...(p.folders || [])]).map((c) => ({ in: c.id, list: c.requests || [] }));

// The whole DB. unreadable: stands in `theirs` for a secret that couldn't be opened, and counts as unchanged.
// → { db, conflicts: [name of an item both sides changed in the same place ('' = a setting)] }
export function mergeDB(base, mine, theirs, { unreadable } = {}) {
  const names = new Set(), conflict = (name) => names.add(name);
  if (unreadable) theirs = withKnown(theirs, base, unreadable);
  // The result shares no objects with what came in, so editing one never edits the other.
  const db = structuredClone(merge(base ?? {}, mine, withOwnSettings(theirs, mine), conflict));
  // A request one side moved and the other edited is now in both places: it goes where it was moved, with the edits.
  const places = new Map();
  for (const c of requestLists(db)) for (const r of c.list) places.set(r.id, [...(places.get(r.id) || []), c]);
  const moved = [...places].filter(([, at]) => at.length > 1);
  if (moved.length) {
    const wasIn = new Map(requestLists(base).flatMap((c) => c.list.map((r) => [r.id, c.in])));
    const find = (from, id) => requestLists(from).flatMap((c) => c.list).find((r) => r.id === id);
    for (const [id, at] of moved) {
      const to = at.find((c) => c.in !== wasIn.get(id)) || at[0];
      const r = structuredClone(merge(find(base, id), find(mine, id), find(theirs, id), conflict));
      for (const c of at) { const i = c.list.findIndex((x) => x.id === id); if (c === to) c.list[i] = r; else c.list.splice(i, 1); }
    }
  }
  return { db, conflicts: [...names] };
}

// Makes `target` equal to `value` in place: objects with an id stay the same objects, wherever they moved to, so what
// refers to them (open tabs, the request being edited) keeps working.
export function updateInPlace(target, value) {
  const known = new Map();
  const collect = (v) => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (isObject(v)) { if (typeof v.id === 'string' && !known.has(v.id)) known.set(v.id, v); Object.values(v).forEach(collect); }
  };
  collect(target);
  const put = (old, v) => {
    if (Array.isArray(v)) {
      const items = v.map((x) => put(isObject(x) ? known.get(x.id) : null, x));
      if (!Array.isArray(old)) return items;
      old.length = 0; for (const x of items) old.push(x);
      return old;
    }
    if (!isObject(v)) return v;
    const into = isObject(old) ? old : {};
    for (const k of Object.keys(into)) if (!Object.hasOwn(v, k)) delete into[k];
    for (const k of Object.keys(v)) into[k] = put(into[k], v[k]);
    return into;
  };
  put(target, value);
}
