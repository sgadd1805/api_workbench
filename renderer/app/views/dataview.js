// What a Dataview query was answered (main/dataview/engine.js), in place of its block in a vault's note: a table, a list, tasks or
// a month. The live and the reading view both show these. cell(text): a piece of Markdown on one line as HTML (mdrender.js's renderCell).
import { esc } from '../../shared/html.js';
import { monthOf, monthShown, moveMonth, weeksOf } from '../dataview.js';

const n = (x) => x.toLocaleString('en-US'), count = (x, what) => `${n(x)} ${what}${x === 1 ? '' : 's'}`;
const md = (text, cell) => (/[^\p{L}\p{N}\p{M} .,;:'"()/%+-]|:\/\/|www\.|^\s*$/u.test(text) ? cell(text) : esc(text));
// The [key:: value] of a task's text, as Dataview shows them. Only text is touched, never a tag of the HTML.
const fields = (html) => html.replace(/(<[^>]*>)|\[([^[\]<>:]+)::\s*([^[\]<>]*)\]|\(([^()<>:]+)::\s*([^()<>]*)\)/g, (m, tag, key, value, _hidden, only) => (tag ? tag : key ? `<span class="dv-field"><b>${key.trim()}</b> ${value}</span>` : `<span class="dv-field">${only}</span>`));

function linkHtml(l) {
  if (l.image && !l.missing) return `<img class="md-img" data-src="${esc(l.path)}" data-wiki="1" alt="${esc(l.text)}">`;
  if (l.missing) return `<span class="md-link md-missing" role="link" tabindex="0" data-action="md-follow" data-link="${esc(l.path)}" data-wiki="1" title="No such file yet: click to create it">${esc(l.text)}</span>`;
  return `<span class="md-link" role="link" tabindex="0" data-action="dv-open" data-path="${esc(l.path)}"${l.header ? ` data-heading="${esc(l.header)}"` : ''} title="${esc(l.path)}">${esc(l.text)}</span>`;
}
const itemHtml = (i, cell) => `<li${i.status !== undefined ? ` class="dv-task${/x/i.test(i.status) ? ' done' : ''}"` : ''}>${i.status !== undefined ? `<input type="checkbox" disabled${i.status !== ' ' ? ' checked' : ''} title="Tick it in its own note">` : ''}<span class="dv-text" data-action="dv-open" data-path="${esc(i.path)}" data-line="${i.line + 1}" title="${esc(i.path)}, line ${i.line + 1}">${fields(md(i.text, cell))}</span>${i.children.length ? itemsHtml(i.children, cell) : ''}</li>`;
const itemsHtml = (items, cell) => `<ul>${items.map((i) => itemHtml(i, cell)).join('')}</ul>`;
function cellHtml(c, cell) {
  switch (c.k) {
    case 'text': return md(c.md, cell);
    case 'link': return linkHtml(c);
    case 'web': return /^https?:\/\//i.test(c.url) ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.text)}</a>` : esc(c.text);
    case 'list': return c.of.length ? `<ul>${c.of.map((x) => `<li>${cellHtml(x, cell)}</li>`).join('')}</ul>` : '';
    case 'object': return `<ul>${c.of.map(([k, x]) => `<li>${esc(k)}: ${cellHtml(x, cell)}</li>`).join('')}</ul>`;
    case 'items': return itemsHtml(c.of, cell);
    default: return esc(c.text);
  }
}

function monthHtml(a, text, path) {
  const month = monthShown(path, text, a.days), at = new Date(+month.slice(0, 4), +month.slice(5) - 1, 1), now = new Date(), byDay = new Map();
  for (const d of a.days) if (d.day.startsWith(month)) { const k = +d.day.slice(8); byDay.set(k, [...(byDay.get(k) || []), d.note]); }
  const go = (to, label, title) => `<button class="btn-ghost small" data-action="dv-month" data-month="${to}" title="${title}">${label}</button>`;
  return `<div class="dv-month"><b>${esc(at.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))}</b>${go(moveMonth(month, -1), '‹', 'The month before')}${go(moveMonth(month, 1), '›', 'The month after')}${month === monthOf(now) ? '' : go(monthOf(now), 'Today', 'This month')}</div>
    <table class="dv-days"><thead><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<th>${d}</th>`).join('')}</tr></thead><tbody>${weeksOf(month).map((w) => `<tr>${w.map((d) => `<td${d === now.getDate() && month === monthOf(now) ? ' class="now"' : ''}>${d ? `<span>${d}</span>${(byDay.get(d) || []).map((c) => `<div>${cellHtml(c, (x) => esc(x))}</div>`).join('')}` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

const foot = (words) => `<div class="dv-foot"><span class="hint grow">${words}</span><button class="btn-ghost small" data-action="dv-edit" title="Show the query to change it">Edit query</button></div>`;
export function answerHtml(a, text, path, cell) {
  const box = (inner) => `<div data-query="${esc(text)}">${inner}</div>`;
  if (!a.ok) return box(`<pre class="md-pre"><code>${esc(text)}</code></pre><p class="error-text" role="alert">${esc(a.error)}</p>${a.stopped ? '<button class="btn-ghost small" data-action="dv-again">Try again</button>' : ''}${foot('Dataview')}`);
  const what = a.type === 'task' ? 'task' : 'result', words = [a.count ? count(a.total, what) : '', a.shown ? `the first ${n(a.shown)} are shown` : ''].filter(Boolean).join(', ');
  if (!a.total) return box(`<p class="hint">No results.</p>${foot('')}`);
  if (a.type === 'calendar') return box(monthHtml(a, text, path) + foot(words));
  if (a.type === 'task') return box(a.groups.map((g) => `${g.key ? `<div class="dv-group">${cellHtml(g.key, cell)} <span class="hint">${n(g.count)}</span></div>` : ''}${itemsHtml(g.items, cell)}`).join('') + foot(words));
  if (a.type === 'list') return box(`<ul>${a.rows.map((r) => `<li>${[r.id && cellHtml(r.id, cell), r.value && cellHtml(r.value, cell)].filter((x) => x !== undefined).join(': ')}</li>`).join('')}</ul>${foot(words)}`);
  return box(`<div class="md-table"><table><thead><tr>${a.heads.map((h) => `<th>${md(h, cell)}</th>`).join('')}</tr></thead><tbody>${a.rows.map((r) => `<tr>${r.map((c) => `<td>${cellHtml(c, cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${foot(words)}`);
}
// `= this.due` in a note's text. One that can't be worked out stays as it's written, and says why.
export const valueHtml = (a, text, cell) => (a.ok ? cellHtml(a.value, cell) || ' ' : `<code class="md-missing" title="${esc(a.error)}">= ${esc(text)}</code>`);
export const NOT_JS = '<div class="dv-js hint">JavaScript for Dataview is shown as text. API Workbench doesn\'t run code from a note.</div>';
