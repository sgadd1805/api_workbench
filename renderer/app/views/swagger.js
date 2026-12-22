// The Swagger viewer (S.page === 'swagger'; actions/swagger.js): an OpenAPI / Swagger document as pages to read, with its
// operations and schemas in the sidebar. What it shows comes from apidocs.js and the spec code in openapi/.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { markdown } from '../../shared/markdown.js';
import { S } from '../store.js';
import { specAnalysis, specLoadError, ensureProjectSpecs } from '../openapi/registry.js';
import { constraintsOf } from '../openapi/docs.js';
import { deref } from '../openapi/spec.js';
import { docList, currentDoc, byTag, schemasLike, schemasOf, schemaKey, signIn, describeScheme, serversOf } from '../apidocs.js';
import { scrollButtons, scrollable } from '../autoscroll.js';
import { docsHtml, fieldsTable } from './specs.js';
import { renderPage, pageEl } from './index.js';

scrollable('swagger', { find: () => pageEl('swagger') });

const loading = new Set();
// The document on screen, read when it's first needed. → { meta, a } | { meta, error } | { meta } while it loads
function shown() {
  const meta = currentDoc(); if (!meta) return {};
  const a = specAnalysis(meta.id), error = specLoadError(meta.id);
  if (!a && !error && !loading.has(meta.id)) { loading.add(meta.id); ensureProjectSpecs({ specs: [meta] }).then(() => { loading.delete(meta.id); renderPage('swagger'); }); }
  return { meta, a, error };
}

const OPEN = `<button class="btn-ghost small" data-action="swagger-file">Open file…</button><button class="btn-ghost small" data-action="swagger-url">Open URL…</button>`;
const method = (op) => `<span class="method-tag m-${esc(op.method)}">${esc(op.method)}</span>`;

// ---- sidebar
export function swaggerListHtml() {
  const { a, error } = shown(), q = S.swagger.filter;
  if (error) return '<p class="hint pad">This document could not be read.</p>';
  if (!a) return '';
  const row = (key, html, title, gone) => `<div class="sidebar-item sw-row${S.swagger.at === key ? ' active' : ''}${gone ? ' deprecated' : ''}" data-action="swagger-go" data-key="${esc(key)}" title="${esc(title)}">${html}</div>`;
  const groups = byTag(a, q), schemas = schemasLike(a, q);
  if (!groups.length && !schemas.length) return `<p class="hint pad">${q ? 'Nothing matches.' : 'This document describes no operations.'}</p>`;
  return groups.map((g) => `<div class="side-list-title">${esc(g.name)}</div>${g.ops.map((op) => row(op.key, `${method(op)}<span class="item-name">${esc(op.path)}</span>`, [op.key, op.summary].filter(Boolean).join('\n'), op.deprecated)).join('')}`).join('')
    + (schemas.length ? `<div class="side-list-title">Schemas</div>${schemas.map((s) => row(schemaKey(s.name), `<span class="item-name">${esc(s.name)}</span>`, s.name)).join('')}` : '');
}
export function swaggerSideHtml() {
  if (!currentDoc()) return `<p class="hint pad">Open a Swagger or OpenAPI document to browse it here.</p><div class="row gap-6 pad wrap">${OPEN}</div>`;
  return `<div class="pad"><input type="text" id="sw-filter" class="w-full" value="${esc(S.swagger.filter)}" placeholder="Filter operations and schemas" aria-label="Filter operations and schemas" /></div><div id="sw-list">${swaggerListHtml()}</div>`;
}

// ---- page
const signInHtml = (list) => (list.length ? list.map((alt) => (alt.length ? alt.map((n) => `<b>${esc(n.name)}</b>${n.how ? ` <span class="hint">${esc(n.how)}</span>` : ''}${n.scopes.length ? ` <code>${esc(n.scopes.join(' '))}</code>` : ''}`).join(' and ') : 'none')).join(' <span class="hint">or</span> ') : '');

function operationBody(a, op) {
  const auth = signInHtml(signIn(a, op));
  return `<div class="sw-body"><div class="sw-tools"><button class="btn-primary small" data-action="swagger-request" data-key="${esc(op.key)}">Open as request</button><button class="btn-ghost small" data-action="swagger-curl" data-key="${esc(op.key)}">Copy as curl</button>
      ${op.operationId ? `<span class="hint">${esc(op.operationId)}</span>` : ''}</div>
    ${auth ? `<p class="sw-line"><span class="hint">Sign-in:</span> ${auth}</p>` : ''}${docsHtml(op, a.doc, { reading: true }) || '<p class="hint">Nothing more is described.</p>'}</div>`;
}
function schemaBody(a, schema) {
  const s = deref(a.doc, schema) || {}, more = constraintsOf(s);
  return `<div class="sw-body">${s.description ? `<div class="md">${markdown(s.description)}</div>` : ''}${more.length ? `<p class="hint">${esc(more.join(' · '))}</p>` : ''}${fieldsTable(schema, a.doc)}</div>`;
}
const block = (key, head, body, cls = '') => {
  const open = S.swagger.open.has(key);
  return `<section class="sw-item${cls}" data-key="${esc(key)}"><button class="sw-head" data-action="swagger-toggle" data-key="${esc(key)}" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right')}${head}</button>${open ? body() : ''}</section>`;
};
// One operation or schema, drawn again by itself when it opens or closes. An operation with two tags is there twice.
export function swaggerItemHtml(key) {
  const { a } = shown(); if (!a) return '';
  const op = a.byKey.get(key);
  if (op) return block(key, `${method(op)}<code>${esc(op.path)}</code><span class="sw-summary">${esc(op.summary || '')}</span>${op.deprecated ? '<span class="warn-text">deprecated</span>' : ''}`, () => operationBody(a, op), op.deprecated ? ' deprecated' : '');
  const name = key.slice(schemaKey('').length), schema = schemasOf(a.doc)[name];
  return schema ? block(key, `<code>${esc(name)}</code>`, () => schemaBody(a, schema)) : '';
}

function headHtml(meta) {
  const { project, opened } = docList(), option = (s) => `<option value="${esc(s.id)}" ${s.id === meta.id ? 'selected' : ''}>${esc(s.title)}${s.version ? ` ${esc(s.version)}` : ''}</option>`;
  return `<div class="sw-bar"><select id="sw-doc" aria-label="Document">${project.length ? `<optgroup label="This project">${project.map(option).join('')}</optgroup>` : ''}${opened.length ? `<optgroup label="Opened to read">${opened.map(option).join('')}</optgroup>` : ''}</select>
    ${OPEN}<span class="grow"></span>${scrollButtons('swagger')}<button class="btn-ghost small" data-action="swagger-all">${S.swagger.open.size ? 'Close all' : 'Open all'}</button>
    <button class="row-btn" data-action="swagger-menu" title="More" aria-label="More">⋯</button></div>`;
}

export function swaggerPageHtml() {
  const { meta, a, error } = shown();
  if (!meta) return `<div class="page-head"><h3>Swagger viewer</h3></div><p class="hint mb-10">Reads Swagger 2 and OpenAPI 3 documents (JSON or YAML) from a file or an address, such as a running service's <code>/v3/api-docs</code>.
    Specs attached to the project are listed here too.</p><div class="row gap-6">${OPEN}</div>`;
  if (error) return `${headHtml(meta)}<p class="error-text">The stored copy could not be read: ${esc(error)}</p><p><button class="btn-ghost small" data-action="swagger-reload">Read it again from ${esc(meta.source.location)}</button></p>`;
  if (!a) return `${headHtml(meta)}<p class="hint">Reading…</p>`;
  const info = a.doc.info || {}, schemes = Object.entries(a.securitySchemes), schemas = schemasLike(a);
  return `${headHtml(meta)}<div class="sw-doc">
    <h2>${esc(meta.title)} <span class="hint">${esc([meta.version && `version ${meta.version}`, meta.specVersion].filter(Boolean).join(' · '))}</span></h2>
    <p class="hint sw-source">${icon(meta.source.type === 'url' ? 'globe' : 'file')} ${esc(meta.source.location)} · read ${esc(new Date(meta.importedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</p>
    ${info.description ? `<div class="md sw-about">${markdown(String(info.description))}</div>` : ''}
    <p class="sw-line"><span class="hint">Server:</span> ${serversOf(a, meta.source).map((u) => `<code>${esc(u)}</code>`).join(' ')}</p>
    ${schemes.length ? `<p class="sw-line"><span class="hint">Sign-in:</span> ${schemes.map(([name, s]) => `<b>${esc(name)}</b> <span class="hint">${esc(describeScheme(deref(a.doc, s)))}</span>`).join(', ')}</p>` : ''}
    ${byTag(a).map((g) => `<h3 class="sw-tag">${esc(g.name)}</h3>${g.description ? `<div class="md hint">${markdown(g.description)}</div>` : ''}${g.ops.map((op) => swaggerItemHtml(op.key)).join('')}`).join('')}
    ${schemas.length ? `<h3 class="sw-tag">Schemas</h3>${schemas.map((s) => swaggerItemHtml(schemaKey(s.name))).join('')}` : ''}</div>`;
}
