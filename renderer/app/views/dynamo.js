// DynamoDB page (S.page === 'ddb'): tables on the left; on the right the open one, a search by its key, and the items that were found.
import { esc } from '../../shared/html.js';
import { currentPlace, GENERAL } from '../store.js';
import { awsState, sizeText } from '../aws.js';
import { cellText, columnsOf, howFor, itemText, ordered, partOf } from '../dynamo.js';
import { awsBarHtml, signInHtml } from './aws.js';
import { btn } from './gitpage.js';

const COLUMNS = 40; // in the table; an open item shows all
const rowHtml = (name, on) => `<button class="gl-row${on ? ' active' : ''}" data-action="ddb-open" data-id="${esc(name)}" title="${esc(name)}"><span class="grow"><span class="gl-title">${esc(name)}</span></span></button>`;
function listHtml(p, st) {
  const l = st.ddb, kept = p.aws.dynamoTables, want = l.find.toLowerCase(), found = (l.tables || []).filter((t) => t.toLowerCase().includes(want)), at = l.open?.name;
  return `<div class="gl-narrow"><input type="text" id="ddb-find" value="${esc(l.typed['ddb-find'] ?? l.find)}" placeholder="Table names that contain…" title="Enter opens a table by its full name" aria-label="Table names that contain" spellcheck="false"/></div>
    <div class="gp-scroll" data-scroll="ddb-list">${kept.length ? `<div class="side-list-title">${p.id === GENERAL ? 'Kept' : 'Kept in this project'}</div>${kept.map((t) => rowHtml(t, t === at)).join('')}<div class="side-list-title">All tables</div>` : ''}
      ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p><p class="hint gp-pad">You can still open a table: type its full name above and press Enter.</p>` : ''}${found.map((t) => rowHtml(t, t === at && !kept.includes(t))).join('')}
      ${l.loading ? '<p class="hint gp-pad">Reading…</p>' : `${l.tables && !found.length ? `<p class="hint gp-pad">${l.find ? 'No tables with this in their name.' : `No tables in ${esc(st.me.region)}.`}</p>` : ''}${l.next ? `<div class="gp-pad">${btn('ddb-more-tables', 'Show more')}</div>` : ''}`}</div>`;
}

const names = (x) => [...x.hash, ...x.range].map((k) => k.name).join(', ');
const options = (list, chosen) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === chosen ? 'selected' : ''}>${esc(t)}</option>`).join('');
const KIND = { N: 'a number', B: 'base64' };
const field = (id, value, key, placeholder, data = '') => `<input type="text" id="${id}" value="${esc(value)}" ${data} placeholder="${esc(placeholder)}${KIND[key.type] ? `, ${KIND[key.type]}` : ''}" aria-label="${esc(key.name)}" spellcheck="false" autocomplete="off"/>`;
function searchHtml(o) {
  const t = o.item, x = partOf(o), [s] = x.range, hows = s ? howFor(s.type) : [], how = o.how || hows[0]?.[0];
  return `<div class="ddb-search"><label for="ddb-index">Search in</label><div><select id="ddb-index">${options([['', `The table: ${names(t)}`], ...t.indexes.map((i) => [i.name, `Index ${i.name}: ${names(i)}${i.ready ? '' : ' (being made)'}`])], o.index)}</select></div>
    ${x.hash.map((k, i) => `<label for="ddb-key-${i}" class="mono"><b>${esc(k.name)}</b></label><div><span class="hint ddb-is">is</span>${field(`ddb-key-${i}`, o.values[k.name] || '', k, 'The whole value', `data-key="${esc(k.name)}"`)}</div>`).join('')}
    ${s ? `<label for="ddb-sort" class="mono">${esc(s.name)}</label><div><select id="ddb-how" aria-label="How to compare ${esc(s.name)}">${options(hows, how)}</select>${field('ddb-sort', o.sort, s, 'Any')}${how === 'between' ? `<span class="hint">and</span>${field('ddb-to', o.to, s, 'Up to')}` : ''}</div>` : ''}
    <span></span><div>${btn('ddb-search', 'Search', '', { cls: 'btn-primary', off: o.loading })}${s ? `<select id="ddb-last" aria-label="Order">${options([['first', 'First to last'], ['last', 'Last to first']], o.last ? 'last' : 'first')}</select>` : ''}${btn('ddb-few', 'Show 25 items', 'To see what is in it, in no order', { off: o.loading })}</div></div>`;
}
function itemsHtml(o) {
  const keys = o.columns, all = columnsOf(o.list, keys), shown = all.slice(0, COLUMNS);
  const cell = (v) => { const t = cellText(v); return v ? `<td title="${esc(t.slice(0, 1000))}">${esc(t.length > 100 ? `${t.slice(0, 100)}…` : t)}</td>` : '<td></td>'; };
  return `<div class="ddb-items" data-scroll="ddb-items"><div class="db-table s3-table"><table><thead><tr>${shown.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${o.list.map((x, i) => `<tr class="${i === o.picked ? 'active' : ''}" data-action="ddb-item" data-id="${i}">${shown.map((c, n) => (n ? cell(x[c]) : `<td><button class="link-btn mono">${esc(cellText(x[c]).slice(0, 100) || '(none)')}</button></td>`)).join('')}</tr>`).join('')}</tbody></table></div>
    ${all.length > COLUMNS ? `<p class="hint gp-pad">The first ${COLUMNS} of ${all.length} attributes. Open an item to see all of its own.</p>` : ''}${o.next ? `<div class="gp-pad">${btn('ddb-more', 'Show more', 'Reads up to 50 more', { off: o.loading })}</div>` : ''}</div>`;
}
function resultHtml(o) {
  const x = partOf(o), n = o.list?.length || 0, units = `${o.units.toLocaleString(undefined, { maximumFractionDigits: 1 })} read ${o.units === 1 ? 'unit' : 'units'}`, index = o.asked?.index && o.item.indexes.find((i) => i.name === o.asked.index);
  const error = o.findError ? `<p class="error-text gp-pad" role="alert">${esc(o.findError)}</p>` : '';
  if (!o.list) return o.loading ? '<p class="hint gp-pad" role="status">Reading…</p>' : error || `<div class="gp-pad ddb-start"><p>Fill in the value of ${x.hash.map((k) => `<b class="mono">${esc(k.name)}</b>`).join(' and ')} and press Search. Only items with that key are read, at most 50 at a time.</p>
    <p class="hint">Not sure what is in it? <i>Show 25 items</i> reads 25, in no order. The app never reads a whole table: that can slow down the programs that use it.</p></div>`;
  const said = o.few ? `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}, in no order${o.more ? '; there are more' : ', all there are'}.` : `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}${o.next ? ' so far' : ', all there are'}.`;
  const item = o.list[o.picked], title = item && o.item.hash.concat(o.item.range).map((k) => cellText(item[k.name])).join(', ');
  return `<div class="gp-bar"><b>Items</b><span class="hint grow" role="status">${o.loading ? 'Reading…' : `${n ? said : o.few ? 'There is nothing in it.' : 'No items with this key.'} This used ${units}.`}${index?.part ? ' This index doesn\'t hold every attribute.' : ''}</span>${n ? btn('ddb-save', 'Save as JSON…', 'Save the items read so far to a file') : ''}</div>${error}
    ${n || o.next ? itemsHtml(o) : ''}${item ? `<div class="s3-file"><div class="gp-bar"><b class="gl-head grow">${esc(title)}</b>${btn('ddb-types', o.types ? 'Without types' : 'With types', 'DynamoDB\'s own form, with the type of each value')}${btn('ddb-copy', 'Copy')}${btn('ddb-close', '✕', 'Close the item')}</div><pre class="gl-log" data-scroll="ddb-item" tabindex="0">${esc(o.types ? JSON.stringify(ordered(item, o.columns), null, 2) : itemText(item, o.columns))}</pre></div>` : ''}`;
}
function openHtml(p, st) {
  const o = st.ddb.open; if (!o) return '<p class="hint gp-pad">Choose a table from the list.</p>';
  if (!o.item) return o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : '<p class="hint gp-pad">Reading…</p>';
  const kept = p.aws.dynamoTables.includes(o.name);
  return `<div class="gp-bar"><b class="gl-head">${esc(o.name)}</b><span class="hint grow" title="AWS counts them about every six hours">about ${o.item.items.toLocaleString()} ${o.item.items === 1 ? 'item' : 'items'}, ${sizeText(o.item.bytes)}</span>${btn('ddb-keep', kept ? '★ Kept' : '☆ Keep in the list', kept ? 'Take it off the list' : `Always show it at the top${p.id === GENERAL ? '' : ' for this project'}`)}</div>
    ${o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : ''}${searchHtml(o)}${resultHtml(o)}`;
}

export function dynamoPageHtml() {
  const p = currentPlace(), st = awsState(p.id);
  if (!st.me) return '<p class="hint gp-pad">Reading…</p>';
  if (!st.me.ready) return `<div class="page-head"><h3>DynamoDB</h3></div>${signInHtml(st, 'search your DynamoDB tables by key.')}`;
  return `<div class="gp-wrap aws-page">${awsBarHtml(p, st, 'ddb-refresh')}
    <div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml(p, st)}</div><div class="gp-main store-main" data-scroll="ddb-main">${openHtml(p, st)}</div></div></div>`;
}
