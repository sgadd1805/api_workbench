// Obsidian vault: the sidebar's view (the vault's folders, a search, its tags) and the page that connects one
// (S.page === 'vault'). actions/vault.js does the work; the tree's rows are the Files view's.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S } from '../store.js';
import { dirName, treeOf } from '../files.js';
import { stem } from '../mdlinks.js';
import { relPath } from '../../shared/paths.js';
import { V, vaults, vaultNow } from '../vault.js';
import { treeRowsHtml } from './files.js';

const btn = (action, name, title) => `<button class="row-btn" data-action="${action}" title="${title}" aria-label="${title}">${icon(name)}</button>`;

export function vaultSideHtml() {
  const v = vaultNow();
  if (!v) return '<div class="gp-pad"><p class="mb-8 hint">No vault is connected yet.</p><button class="btn-primary small" data-action="open-vault">Connect a vault…</button></div>';
  const open = !!DB.settings.layout.vaultTags, tags = V.tagsFor === v.path ? V.tags : null;
  return `<div class="ft-head" title="${esc(v.path)}"><button class="btn-ghost small btn-menu vt-name" data-action="vault-menu"><b class="item-name">${esc(v.name)}</b></button><span class="grow"></span>
      ${btn('vault-daily', 'timeline', 'Today\'s daily note')}${btn('vault-new', 'plus', 'New note')}${btn('vault-more', 'more', 'More')}</div>
    <div class="vt-search"><input type="text" id="vault-query" value="${esc(V.query)}" placeholder="Search names, text and #tags" aria-label="Search the vault" autocomplete="off" spellcheck="false"/></div>
    <div id="vault-body" class="vt-body">${vaultBodyHtml()}</div>
    <div class="side-section rf-section vt-tags${open ? ' open' : ''}"><div class="rf-head"><button class="grow side-section-head" data-action="vault-tags" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 12 })}Tags</button></div>
      ${open ? `<div class="rf-list" data-scroll="vault-tags">${!tags ? '<p class="gp-pad hint">Reading…</p>' : tags.map(([t, n]) => `<div class="ft-row rf-row" data-action="vault-tag" data-tag="${esc(t)}" role="button" tabindex="0"><span class="item-name">#${esc(t)}</span><span class="grow"></span><span class="hint">${n}</span></div>`).join('') || '<p class="gp-pad hint">No note has a tag.</p>'}</div>` : ''}</div>`;
}
// The folders, or what the search found
export function vaultBodyHtml() {
  const v = vaultNow(); if (!v) return '';
  if (!V.query.trim()) return treeRowsHtml(treeOf(v.path, true), new Map(), S.page === 'file' && relPath(v.path, S.file), 'This vault is empty.');
  if (V.error) return `<p class="gp-pad error-text">${esc(V.error)}</p>`;
  if (!V.found) return '<p class="gp-pad hint">Searching…</p>';
  const { names, texts, more } = V.found, file = (p) => `data-path="${esc(p)}" title="${esc(p)}"`;
  if (!names.length && !texts.length) return '<p class="gp-pad hint">Nothing found.</p>';
  return `<div class="ft-list vt-found" data-scroll="vault-found">${names.map((p) => `<div class="ft-row rf-row" data-action="vault-hit" ${file(p)} role="button" tabindex="0">${icon('file')}<span class="item-name">${esc(stem(p))}</span><span class="hint rf-dir">${esc(dirName(p))}</span></div>`).join('')}
    ${texts.length ? `<div class="side-list-title">In the text</div>${texts.map((f) => `<div class="md-links-file" title="${esc(f.path)}"><b>${esc(stem(f.path))}</b> <span class="hint">${esc(dirName(f.path))}</span></div>${f.matches.map((m) => `<div class="fs-line" data-action="vault-hit" ${file(f.path)} data-line="${m.line}" role="button" tabindex="0"><span class="fs-no">${m.line}</span><span>${esc(m.text.slice(0, m.at))}<mark>${esc(m.text.slice(m.at, m.at + m.length))}</mark>${esc(m.text.slice(m.at + m.length))}</span></div>`).join('')}`).join('')}${more ? '<p class="gp-pad hint">There are more: type more of it.</p>' : ''}` : ''}</div>`;
}
export function renderVaultBody() { const el = $('vault-body'); if (el) el.innerHTML = vaultBodyHtml(); }

export function vaultPageHtml() {
  const mine = vaults(), here = (p) => mine.some((v) => v.path === p), others = (V.known || []).filter((v) => !here(v.path));
  const row = (v, button) => `<div class="vt-row">${icon('vault', { size: 18 })}<div class="grow"><b>${esc(v.name)}</b><div class="hint">${esc(v.path)}</div></div>${button}</div>`;
  return `<div class="page-panel"><div class="vt-page"><h2>${mine.length ? 'Obsidian vaults' : 'Connect your Obsidian vault'}</h2>
    <p>Read, search and edit your notes here, and run the SQL queries in them. The app uses the files in the vault's folder on this computer. Obsidian doesn't have to be open, and nothing is sent anywhere.</p>
    ${mine.length ? `<h3>Connected</h3><div class="vt-list">${mine.map((v) => row(v, `<button class="btn-ghost small" data-action="vault-show" data-path="${esc(v.path)}">Open</button><button class="btn-ghost small" data-action="vault-disconnect" data-path="${esc(v.path)}" title="The notes stay as they are">Disconnect</button>`)).join('')}</div>` : ''}
    ${others.length ? `<h3>${mine.length ? 'Other vaults' : 'Vaults'} Obsidian knows on this computer</h3><div class="vt-list">${others.map((v, i) => row(v, `<button class="${i || mine.length ? 'btn-ghost' : 'btn-primary'} small" data-action="vault-connect" data-path="${esc(v.path)}">Connect</button>`)).join('')}</div>` : !V.known ? '<p class="hint">Looking for vaults…</p>' : mine.length ? '' : '<p class="hint">Obsidian\'s own list of vaults wasn\'t found on this computer, or is empty. Choose the vault\'s folder yourself.</p>'}
    <p><button class="${others.length || mine.length ? 'btn-ghost' : 'btn-primary'} small" data-action="vault-choose">${icon('folder')} Choose ${others.length ? 'another' : 'a'} folder…</button></p>
    <p class="hint">Works with or without a project. You can connect more than one vault and switch between them.</p></div></div>`;
}
