// The order of the icons in the left bar, and which are hidden (DB.settings.layout.barOrder, barHidden).

// ids in the order that was chosen. An icon that came later goes after the one it follows by default.
export function inOrder(ids, order = []) {
  const out = (order || []).filter((id, i, all) => ids.includes(id) && all.indexOf(id) === i);
  for (const [i, id] of ids.entries()) if (!out.includes(id)) out.splice(i ? out.indexOf(ids[i - 1]) + 1 : 0, 0, id);
  return out;
}

// id moved to just before another, or to the end.
export function placeBefore(ids, id, before) {
  if (id === before) return ids;
  const rest = ids.filter((x) => x !== id), at = before ? rest.indexOf(before) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, id);
  return rest;
}

// id one step up (-1) or down (1) past its neighbour on screen; hidden icons in between don't count as a step.
export function step(ids, hidden, id, by) {
  const seen = ids.filter((x) => !hidden.includes(x)), to = seen.indexOf(id) + by;
  if (to < 0 || to >= seen.length) return ids;
  return by < 0 ? placeBefore(ids, id, seen[to]) : placeBefore(ids, id, ids[ids.indexOf(seen[to]) + 1]);
}
