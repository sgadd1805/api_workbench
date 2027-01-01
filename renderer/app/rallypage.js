// What a Rally ticket's page shows and in which order (drawing: views/rally.js and views/rallycustomize.js; doing: actions/rallycustomize.js).
// Kept in DB.settings.rally.page, absent while nothing was changed: { fields, top, left, right: [id], hidden: [id], extra: [{ id, name, kind }] }.
// The ids are the app's own parts (below) and extra fields of the workspace, whose id is Rally's name for them ('c_…' for a custom one).
export const FIELDS = [['state', 'State'], ['defect', 'Defect'], ['blocked', 'Blocked'], ['owner', 'Owner'], ['estimate', 'Estimate'], ['priority', 'Priority'], ['severity', 'Severity'], ['iteration', 'Iteration'], ['release', 'Release'], ['team', 'Team'], ['partof', 'Part of']];
export const LEFT = [['text', 'Description'], ['criteria', 'Acceptance criteria'], ['notes', 'Notes'], ['tasks', 'Tasks']];
export const RIGHT = [['code', 'Your code'], ['todos', 'To-dos'], ['defects', 'Defects'], ['talk', 'Discussion']];
export const TOP = [['path', 'From here to the merge request'], ['plan', 'QA test plan']]; // as wide as the page, above the columns
export const LISTS = ['fields', 'top', 'left', 'right'];
export const MOST_EXTRA = 40;
const OWN = { fields: FIELDS, top: TOP, left: LEFT, right: RIGHT }, NAMES = new Map([...FIELDS, ...TOP, ...LEFT, ...RIGHT]);
const ids = (list) => list.map(([id]) => id), group = (where) => (where === 'right' ? 'left' : where); // the two columns share their sections
export const isLong = (x) => x.kind === 'TEXT'; // formatted text gets a section, anything else a place among the fields

// saved → a whole layout. A part that is new in the app comes at the end of its list; an unknown or doubled one is left out.
export function layoutOf(saved) {
  const list = (x) => (Array.isArray(x) ? x : []), seen = new Set(), extra = list(saved?.extra).filter((x) => x?.id && !NAMES.has(x.id)), byId = new Map(extra.map((x) => [x.id, x]));
  const fits = (id, where) => (byId.has(id) ? (isLong(byId.get(id)) ? 'left' : 'fields') === group(where) : NAMES.has(id) && group(LISTS.find((x) => ids(OWN[x]).includes(id))) === group(where));
  const out = Object.fromEntries(LISTS.map((where) => [where, list(saved?.[where]).filter((id) => fits(id, where) && !seen.has(id) && seen.add(id))]));
  for (const where of LISTS) out[where].push(...ids(OWN[where]).filter((id) => !seen.has(id)));
  for (const x of extra) if (!seen.has(x.id)) out[isLong(x) ? 'left' : 'fields'].push(x.id);
  return { ...out, hidden: list(saved?.hidden).filter((id) => NAMES.has(id) || byId.has(id)), extra };
}
export const nameIn = (layout, id) => NAMES.get(id) || layout.extra.find((x) => x.id === id)?.name || id;
export const listWith = (layout, id) => LISTS.find((where) => layout[where].includes(id));
export const shown = (layout, where) => layout[where].filter((id) => !layout.hidden.includes(id));

// Each gives a new layout.
export const toggled = (layout, id) => ({ ...layout, hidden: layout.hidden.includes(id) ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] });
export function stepped(layout, id, by) {
  const where = listWith(layout, id); if (!where) return layout;
  const list = [...layout[where]], i = list.indexOf(id), to = i + by; if (to < 0 || to >= list.length) return layout;
  list.splice(i, 1); list.splice(to, 0, id); return { ...layout, [where]: list };
}
// before: the id it goes in front of, null = at the end. A field can't become a section, nor the other way round.
export function placed(layout, id, where, before = null) {
  const from = listWith(layout, id); if (!from || id === before || group(from) !== group(where)) return layout;
  const next = { ...layout, [from]: layout[from].filter((x) => x !== id) }, list = [...next[where]], at = before ? list.indexOf(before) : -1;
  list.splice(at < 0 ? list.length : at, 0, id); return { ...next, [where]: list };
}
export const added = (layout, { id, name, kind }) => (layout.extra.some((x) => x.id === id) || layout.extra.length >= MOST_EXTRA ? layout
  : { ...layout, extra: [...layout.extra, { id, name, kind }], ...(isLong({ kind }) ? { left: [...layout.left, id] } : { fields: [...layout.fields, id] }) });
export const removed = (layout, id) => ({ ...layout, ...Object.fromEntries([...LISTS, 'hidden'].map((k) => [k, layout[k].filter((x) => x !== id)])), extra: layout.extra.filter((x) => x.id !== id) });

// An extra field's value as text. undefined: this kind of ticket doesn't have the field.
export function valueText(value, kind) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return '';
  if (kind === 'BOOLEAN') return value ? 'Yes' : 'No';
  if (kind === 'DATE') { const d = new Date(value); return Number.isNaN(+d) ? String(value) : d.toLocaleDateString([], { dateStyle: 'medium' }); }
  return String(value);
}
