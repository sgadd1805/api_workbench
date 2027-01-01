// What the DynamoDB page shows: its state, and items in AWS's own form ({ S: 'text' }, { N: '1.50' }, …) as JSON, cells and columns. No DOM here.
// Numbers are kept as they were written: one can have 38 digits, more than JavaScript's.
export const freshDdb = () => ({ find: '', typed: {}, tables: null, next: '', error: '', loading: false, open: null });
// An open table. item: main/dynamo.js describe(); index: '' is the table itself; values: what is typed, by the key's name; how, sort, to: the sort key's.
// list: null before a search; asked: what the list is the answer to; few: the list is a first look; picked: the number of the open item
export const newTable = (name) => ({ name, item: null, error: '', index: '', values: {}, how: '', sort: '', to: '', last: false, list: null, asked: null, next: null, units: 0, few: false, more: false, loading: false, findError: '', picked: -1, types: false });
export const partOf = (o) => (o.index && o.item.indexes.find((i) => i.name === o.index)) || o.item;
const HOW = [['is', 'is'], ['begins', 'begins with'], ['between', 'is between'], ['from', 'is at least'], ['to', 'is at most'], ['after', 'is more than'], ['before', 'is less than']];
export const howFor = (type) => HOW.filter(([v]) => v !== 'begins' || type !== 'N');
// What a search asks for → main/dynamo.js ddbFind's arguments
export function searchOf(o) {
  const { hash, range } = partOf(o), [s] = range;
  return { table: o.name, index: o.index, last: o.last, keys: hash.map((k) => ({ ...k, value: o.values[k.name] || '' })), ...(s && o.sort && { sort: { ...s, how: o.how || howFor(s.type)[0][0], value: o.sort, to: o.to } }) };
}

const only = (v) => Object.entries(v || {})[0] || ['NULL', true];
const LISTS = { SS: 'S', NS: 'N', BS: 'B' };
function json(v, pad) {
  const [type, x] = only(v), deep = `${pad}  `;
  const many = (open, parts, close) => (parts.length ? `${open}\n${deep}${parts.join(`,\n${deep}`)}\n${pad}${close}` : open + close);
  if (type === 'N') return String(x);
  if (type === 'BOOL') return String(x);
  if (type === 'NULL') return 'null';
  if (type === 'M') return many('{', Object.entries(x).map(([k, y]) => `${JSON.stringify(k)}: ${json(y, deep)}`), '}');
  if (type === 'L') return many('[', x.map((y) => json(y, deep)), ']');
  if (LISTS[type]) return many('[', x.map((y) => json({ [LISTS[type]]: y }, deep)), ']');
  return JSON.stringify(x);
}
// Key attributes first, the others as AWS gave them
export const ordered = (item, keys) => Object.fromEntries([...keys.filter((k) => k in item).map((k) => [k, item[k]]), ...Object.entries(item).filter(([k]) => !keys.includes(k))]);
export const itemText = (item, keys = [], pad = '') => json({ M: ordered(item, keys) }, pad);
export const itemsText = (items, keys) => `[\n${items.map((i) => `  ${itemText(i, keys, '  ')}`).join(',\n')}\n]\n`;
export const keyNames = (o) => [...new Set([...partOf(o).hash, ...partOf(o).range, ...o.item.hash, ...o.item.range].map((k) => k.name))];
export const columnsOf = (items, keys) => [...new Set([...keys, ...items.flatMap((i) => Object.keys(i))])];
const some = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// → the text of a cell; '' where the item has no such attribute
export function cellText(v) {
  if (!v) return '';
  const [type, x] = only(v);
  if (type === 'M') return `{${some(Object.keys(x).length, 'field', 'fields')}}`;
  if (type === 'L' || LISTS[type]) return `[${some(x.length, 'item', 'items')}]`;
  if (type === 'B') return `(${some(Math.floor(x.replace(/=+$/, '').length * 3 / 4), 'byte', 'bytes')})`;
  return type === 'NULL' ? 'null' : String(x);
}
