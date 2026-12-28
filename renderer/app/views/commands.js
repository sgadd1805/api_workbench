// The sidebar's Project Commands (projectcommands.js; actions/commands.js): four tabs, a search, and what the files hold as groups of
// cards, one group per category. The Swagger tab shows the operations of the running services' API documents the same way.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S, currentProject } from '../store.js';
import { KINDS, FILE_OF, foldersNow, grouped, docSources, keyOf, sqlOf } from '../projectcommands.js';
import { docList, byTag } from '../apidocs.js';
import { specAnalysis, specLoadError, ensureProjectSpecs } from '../openapi/registry.js';

const C = () => S.commands;
const btn = (action, label, key, title = '') => `<button class="btn-ghost small" data-action="${action}" data-key="${esc(key)}" ${title ? `title="${esc(title)}"` : ''}>${label}</button>`;
const ADD = { commands: 'Add command', sql: 'Add query' }; // an endpoint is added from the ⋯ menu
const SEARCH = { commands: 'Search commands…', sql: 'Search queries…', endpoints: 'Search endpoints…', swagger: 'Search operations…' };

export function commandsHtml() {
  const { tab, filter, reading } = C();
  return `<div class="cmd-top"><div class="cmd-tabs"><div role="tablist">${KINDS.map(([id, label]) => `<button role="tab" id="cmd-tab-${id}" class="${id === tab ? 'on' : ''}" aria-selected="${id === tab}" data-action="cmd-tab" data-tab="${id}">${label}</button>`).join('')}</div>
        <button class="row-btn" id="cmd-more" data-action="cmd-more" title="More" aria-label="More">${icon('more')}</button></div>
      ${ADD[tab] ? `<button class="btn-primary" id="cmd-add" data-action="cmd-add" title="Add to ${FILE_OF[tab]}">+ ${ADD[tab]}</button>` : ''}
      ${tab === 'swagger' ? `<button class="btn-primary" id="cmd-refresh" data-action="cmd-refresh" ${reading ? 'disabled' : ''}>${reading ? 'Reading…' : 'Refresh from running service'}</button>` : ''}
      <input type="text" id="cmd-filter" value="${esc(filter)}" placeholder="${SEARCH[tab]}" aria-label="${SEARCH[tab]}" spellcheck="false" autocomplete="off"/></div>
    <div id="cmd-list" class="cmd-list" data-scroll="cmd">${listHtml()}</div>`;
}

function preview(kind, f, e, key) {
  if (kind === 'endpoints') {
    const headers = Object.entries(e.headers);
    return `<pre>${esc(`${e.method} ${e.url}${headers.length ? `\n${headers.map(([k, v]) => `${k}: ${v}`).join('\n')}` : ''}${e.payload ? `\n\n${e.payload}` : ''}`)}</pre>
      ${e.scope ? `<p class="hint">Scope: <code>${esc(e.scope)}</code></p>` : ''}<div class="cmd-does">${btn('cmd-request', 'Open as request', key)}${btn('cmd-copy', 'Copy as curl', key)}</div>`;
  }
  if (kind === 'sql') {
    const q = sqlOf(e.command);
    return `<pre>${esc(q.sql || e.command)}</pre>${q.why ? `<p class="hint">Can't run here: ${esc(q.why)}. Copy it to use it elsewhere.</p>` : ''}
      <div class="cmd-does">${q.why ? '' : btn('cmd-query', 'Run read-only', key, 'On the Database page, where nothing can be changed')}${btn('cmd-copy', 'Copy', key)}</div>`;
  }
  return `<pre>${esc(e.command)}</pre><p class="hint">In ${esc(f.project)}${e.shell ? `, with ${esc(e.shell)}` : ''}</p><div class="cmd-does">${btn('cmd-run', 'Run', key)}${btn('cmd-copy', 'Copy', key)}</div>`;
}

// ---- what every tab is made of
const searching = () => !!C().filter.trim();
function project(key, label, hint, body) {
  const open = !C().shut.has(key) || searching();
  return `<button class="cmd-project" data-action="cmd-fold" data-key="${esc(key)}" aria-expanded="${open}" title="${esc(hint || label)}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 12 })}<span class="item-name">${esc(label)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</button>${open ? body() : ''}`;
}
function group(key, label, body) {
  const open = C().unfolded.has(key) || searching();
  return `<button class="cmd-group" data-action="cmd-group" data-key="${esc(key)}" aria-expanded="${open}">${esc(label)}</button>${open ? body() : ''}`;
}
// about: its description, or else code: what it does, on one line.
function card(key, { name, kind = '', method = '', about = '', code = '', cls = '' }, body) {
  const open = C().open.has(key);
  return `<div class="cmd-item${cls}" data-key="${esc(key)}"><button class="cmd-row" data-action="cmd-open" data-key="${esc(key)}" aria-expanded="${open}"><b>${esc(name)}</b>${method ? `<span class="cmd-kind method-tag m-${esc(method)}">${esc(method)}</span>` : kind ? `<span class="cmd-kind">${esc(kind)}</span>` : ''}${about ? `<span class="cmd-about">${esc(about)}</span>` : code && !open ? `<code class="cmd-about">${esc(code)}</code>` : ''}</button>${open ? `<div class="cmd-body">${body()}</div>` : ''}</div>`;
}

// ---- Swagger
const opKey = (meta, op) => `${meta.id}\n${op.key}`, tagKey = (meta, g) => `${meta.id}\n${g.tag}`;
export function operationAt(key) {
  const cut = key.indexOf('\n'), { project: own, opened } = docList(), meta = cut > 0 && [...own, ...opened].find((d) => d.id === key.slice(0, cut));
  const op = meta && specAnalysis(meta.id)?.byKey.get(key.slice(cut + 1));
  return op ? { meta, op } : null;
}
const loading = new Set();
// A stored document is read when it's first shown.
function analysisOf(meta) {
  const a = specAnalysis(meta.id);
  if (!a && !specLoadError(meta.id) && !loading.has(meta.id)) { loading.add(meta.id); ensureProjectSpecs({ specs: [meta] }).then(() => { loading.delete(meta.id); renderCommandList(); }); }
  return a;
}
const problem = (html) => `<div class="cmd-problem">${icon('warning')}<span>${html}</span></div>`;
function swaggerHtml() {
  const { filter, unread, services } = C(), from = docSources(), read = from.filter((s) => s.meta);
  const warn = from.filter((s) => unread.has(s.location)).map((s) => problem(`<b>${esc(s.name)}</b>: ${esc(unread.get(s.location))}${s.meta ? ` Below is what it said on ${esc(new Date(s.meta.importedAt).toLocaleString())}.` : ''}`)).join('');
  if (!read.length) {
    const unknown = services.filter((s) => s.why).map((s) => `${s.project}: ${s.why}, so its address isn't known here.`);
    return `${warn}<div class="cmd-empty">Nothing fetched yet. Press Refresh to read the OpenAPI document from your running service.
      <span class="hint">${esc(from.length ? `Asks ${from.map((s) => s.location).join(', ')}` : 'No Spring service was found in this folder, so Refresh asks for the address.')}</span>${unknown.map((u) => `<span class="hint">${esc(u)}</span>`).join('')}</div>`;
  }
  const docs = read.map(({ name, meta }) => {
    const a = analysisOf(meta); if (!a) return { name, meta, html: `<p class="gp-pad hint">${specLoadError(meta.id) ? 'The stored copy could not be read. Press Refresh.' : 'Loading…'}</p>` };
    return { name, meta, html: byTag(a, filter).map((g) => group(tagKey(meta, g), g.name, () => g.ops.map((op) => {
      const key = opKey(meta, op);
      return card(key, { name: op.path, method: op.method, about: op.summary, cls: op.deprecated ? ' deprecated' : '' }, () => `<div class="cmd-does">${btn('cmd-op-request', 'Open as request', key)}${btn('cmd-op-curl', 'Copy as curl', key)}${btn('cmd-op-show', 'Show in Swagger viewer', key)}</div>`);
    }).join(''))).join('') };
  }).filter((d) => d.html);
  if (!docs.length) return `${warn}<p class="gp-pad hint">${searching() ? 'Nothing matches.' : 'The document describes no operations.'}</p>`;
  return warn + (read.length > 1 ? docs.map((d) => project(d.meta.id, d.name, d.meta.title, () => d.html)).join('') : docs[0].html);
}

// The groups of the tab on screen, for opening and closing all of them.
export function groupKeys() {
  if (C().tab !== 'swagger') return grouped(C().tab).flatMap((f) => f.categories.map((c) => `${f.path}\n${c.name}`));
  return docSources().flatMap(({ meta }) => { const a = meta && specAnalysis(meta.id); return a ? byTag(a).map((g) => tagKey(meta, g)) : []; });
}

function listHtml() {
  const { tab, filter, error, loaded, problems, more } = C();
  if (!foldersNow().length) return `<div class="cmd-empty">${currentProject() ? 'Choose the project\'s code folder' : 'Choose a folder'} to see the commands in its .vscode files.
    <div class="cmd-does"><button class="btn-primary small" data-action="cmd-folder">Choose a folder…</button>${DB.projects.some((p) => p.codeFolder) ? '<button class="btn-ghost small" data-action="cmd-all">Show every project\'s</button>' : ''}</div></div>`;
  if (error) return `<p class="gp-pad error-text">${esc(error)}</p>`;
  if (!loaded) return '<p class="gp-pad hint">Looking for .vscode files…</p>';
  if (tab === 'swagger') return swaggerHtml();
  const warn = problems.filter((p) => p.kind === tab).map((p) => problem(`<b>${esc(p.project)}</b>${p.where ? ` <span class="hint">${esc(p.where)}</span>` : ''}: ${esc(FILE_OF[p.kind])}: ${esc(p.why)} <button class="link-btn" data-action="cmd-open-file" data-path="${esc(p.path)}">Open</button>`)).join('')
    + (more ? '<p class="gp-pad hint">This folder is very large, so part of it was not looked in.</p>' : '');
  const files = grouped(tab, filter), several = grouped(tab).length > 1;
  if (!files.length) return `${warn}<p class="gp-pad hint">${searching() ? 'Nothing matches.' : `Nothing here yet. Entries come from every .vscode/${FILE_OF[tab]} below ${currentProject() ? 'the project\'s' : 'this'} folder. ${ADD[tab] ? `+ ${ADD[tab]}` : 'Add an endpoint, in the ⋯ menu,'} makes the first.`}</p>`;
  return warn + files.map((f) => {
    const body = () => f.categories.map((c) => group(`${f.path}\n${c.name}`, c.name, () => c.entries.map((e) => {
      const key = keyOf(f.path, e.index);
      return card(key, { name: e.name, kind: e.shell, method: tab === 'endpoints' ? e.method : '', about: e.description, code: e.command || e.url }, () => preview(tab, f, e, key));
    }).join(''))).join('');
    return several ? project(f.path, f.project, f.where, body) : body(); // one project needs no heading
  }).join('');
}
export function renderCommandList() { const el = $('cmd-list'); if (el) { const top = el.scrollTop; el.innerHTML = listHtml(); el.scrollTop = top; } }
