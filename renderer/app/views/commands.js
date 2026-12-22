// The sidebar's Project Commands (projectcommands.js; actions/commands.js): four tabs, a filter, and what the files hold by project and category.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S } from '../store.js';
import { KINDS, FILE_OF, foldersNow, grouped, servicesLike, keyOf, sqlOf } from '../projectcommands.js';

const C = () => S.commands;
const btn = (action, label, key, title = '') => `<button class="btn-ghost small" data-action="${action}" data-key="${esc(key)}" ${title ? `title="${esc(title)}"` : ''}>${label}</button>`;

export function commandsHtml() {
  const { tab, filter } = C();
  return `<div class="fs-form"><div class="cmd-tabs" role="tablist">${KINDS.map(([id, label]) => `<button role="tab" id="cmd-tab-${id}" class="${id === tab ? 'on' : ''}" aria-selected="${id === tab}" data-action="cmd-tab" data-tab="${id}">${label}</button>`).join('')}</div>
      <div class="cmd-find"><input type="text" id="cmd-filter" value="${esc(filter)}" placeholder="Filter" aria-label="Filter" spellcheck="false" autocomplete="off"/>
        ${tab === 'services' ? '' : `<button class="row-btn" id="cmd-add" data-action="cmd-add" title="Add to ${FILE_OF[tab]}" aria-label="Add">${icon('plus')}</button>`}
        <button class="row-btn" id="cmd-more" data-action="cmd-more" title="More" aria-label="More">${icon('more')}</button></div></div>
    <div id="cmd-list" class="cmd-list" data-scroll="cmd">${listHtml()}</div>`;
}

function preview(kind, f, e, key) {
  const about = e.description ? `<p class="hint">${esc(e.description)}</p>` : '';
  if (kind === 'endpoints') {
    const headers = Object.entries(e.headers);
    return `${about}<pre>${esc(`${e.method} ${e.url}${headers.length ? `\n${headers.map(([k, v]) => `${k}: ${v}`).join('\n')}` : ''}${e.payload ? `\n\n${e.payload}` : ''}`)}</pre>
      ${e.scope ? `<p class="hint">Scope: <code>${esc(e.scope)}</code></p>` : ''}<div class="cmd-does">${btn('cmd-request', 'Open as request', key)}${btn('cmd-copy', 'Copy as curl', key)}</div>`;
  }
  if (kind === 'sql') {
    const q = sqlOf(e.command);
    return `${about}<pre>${esc(q.sql || e.command)}</pre>${q.why ? `<p class="hint">Can't run here: ${esc(q.why)}. Copy it to use it elsewhere.</p>` : ''}
      <div class="cmd-does">${q.why ? '' : btn('cmd-query', 'Run read-only', key, 'On the Database page, where nothing can be changed')}${btn('cmd-copy', 'Copy', key)}</div>`;
  }
  return `${about}<pre>${esc(e.command)}</pre><p class="hint">In ${esc(f.project)}${e.shell ? `, with ${esc(e.shell)}` : ''}</p><div class="cmd-does">${btn('cmd-run', 'Run', key)}${btn('cmd-copy', 'Copy', key)}</div>`;
}

const fold = (key, label, hint, cls) => { const open = !C().shut.has(key) || !!C().filter.trim(); return [open, `<button class="${cls}" data-action="cmd-fold" data-key="${esc(key)}" aria-expanded="${open}" title="${esc(hint || label)}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 12 })}<span class="item-name">${esc(label)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</button>`]; };

function listHtml() {
  const { tab, filter, error, loaded, problems, more, open } = C();
  if (!foldersNow().length) return '<p class="gp-pad hint">Choose the project\'s code folder first (project ⋯ menu → Project settings).</p>';
  if (error) return `<p class="gp-pad error-text">${esc(error)}</p>`;
  if (!loaded) return '<p class="gp-pad hint">Looking for .vscode files…</p>';
  const warn = problems.filter((p) => p.kind === tab).map((p) => `<div class="cmd-problem">${icon('warning')}<span><b>${esc(p.project)}</b>${p.where ? ` <span class="hint">${esc(p.where)}</span>` : ''}: ${esc(FILE_OF[p.kind])}: ${esc(p.why)} <button class="link-btn" data-action="cmd-open-file" data-path="${esc(p.path)}">Open</button></span></div>`).join('')
    + (more ? '<p class="gp-pad hint">This folder is very large, so part of it was not looked in.</p>' : '');
  if (tab === 'services') {
    const list = servicesLike(filter);
    return warn + (list.map((s) => { const key = s.path, on = open.has(key); return `<div class="cmd-item${on ? ' open' : ''}"><button class="cmd-row" data-action="cmd-open" data-key="${esc(key)}" aria-expanded="${on}" title="${esc(s.docs || s.why)}">${icon('globe')}<span class="item-name">${esc(s.project)}</span><span class="hint">${s.port ? `:${esc(s.port)}` : ''}</span></button>
      ${on ? `<div class="cmd-body">${s.why ? `<p class="hint">${esc(s.why)}, so its address isn't known here.</p>` : `<pre>${esc(s.docs)}</pre><p class="hint">Nothing is requested until you press Load.</p><div class="cmd-does">${btn('cmd-load', 'Load from the running service', key)}</div>`}</div>` : ''}</div>`; }).join('')
      || `<p class="gp-pad hint">${filter ? 'Nothing matches.' : 'No Spring services found: they are recognised by their application.properties or application.yml.'}</p>`);
  }
  const files = grouped(tab, filter);
  if (!files.length) return `${warn}<p class="gp-pad hint">${filter ? 'Nothing matches.' : `Nothing here yet. Entries come from every .vscode/${FILE_OF[tab]} below the project's folder. + adds the first.`}</p>`;
  return warn + files.map((f) => {
    const [on, head] = fold(f.path, f.project, f.where, 'cmd-project'); if (!on) return head;
    return head + f.categories.map((c) => {
      const [shown, title] = fold(`${f.path}\n${c.name}`, c.name, '', 'cmd-category'); if (!shown) return title;
      return title + c.entries.map((e) => {
        const key = keyOf(f.path, e.index), is = open.has(key);
        return `<div class="cmd-item${is ? ' open' : ''}" data-key="${esc(key)}"><button class="cmd-row" id="cmd-${esc(key)}" data-action="cmd-open" data-key="${esc(key)}" aria-expanded="${is}" title="${esc(e.description || e.command || e.url)}">${tab === 'endpoints' ? `<span class="method-tag m-${esc(e.method)}">${esc(e.method)}</span>` : ''}<span class="item-name">${esc(e.name)}</span></button>${is ? `<div class="cmd-body">${preview(tab, f, e, key)}</div>` : ''}</div>`;
      }).join('');
    }).join('');
  }).join('');
}
export function renderCommandList() { const el = $('cmd-list'); if (el) { const top = el.scrollTop; el.innerHTML = listHtml(); el.scrollTop = top; } }
