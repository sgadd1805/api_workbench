import { $, esc } from '../../shared/html.js';
import { isJson } from '../../shared/json.js';
import { DB, S, activeTab, kindOf, currentProject } from '../store.js';
import { activeVars, resolve } from '../vars.js';
import { chatOn } from '../chats.js';
import { showing } from '../groups.js';
import { queryRows } from '../query.js';
import { kvRows } from './kv.js';
import { specTabBadge, opSummaryHtml } from './specs.js';
import { tokenChipHtml } from './tokenchip.js';
import { codeEditorHtml, urlFieldHtml, fullUrlHtml, refreshUrlField } from '../editor.js';
import { langFor } from '../../shared/highlight.js';
import { KIND_CHOICES, KIND_TABS, isLive, isStreaming } from '../protocols.js';
import { KIND_TAB_BODIES } from './kinds.js';
import { icon } from '../../shared/icons.js';
import { AUTH_FIELDS, AUTH_LABELS, authFieldsHtml } from '../auth.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const BODY_TYPES = [['none', 'none'], ['raw', 'raw'], ['json', 'JSON'], ['form', 'form (urlencoded)'], ['multipart', 'multipart (form-data)'], ['binary', 'file']];

// Multipart rows: like key/value rows (same data-list, so actions/rows.js edits them), plus a text / file switch
// per part; a file part's value is its path, with a picker.
function multipartRowsHtml(rows) {
  const attrs = (i, k) => `data-list="form" data-idx="${i}" data-k="${k}"`;
  return rows.map((h, i) => `<div class="kv-row multipart-row">
      <input type="checkbox" ${attrs(i, 'on')} ${h.on ? 'checked' : ''} aria-label="Send this part"/>
      <input type="text" ${attrs(i, 'k')} value="${esc(h.k)}" placeholder="name" spellcheck="false"/>
      <button class="btn-ghost small part-kind" data-action="part-kind" data-idx="${i}" title="Switch between a text value and a file">${h.file ? 'File' : 'Text'}</button>
      <input type="text" ${attrs(i, 'v')} value="${esc(h.v)}" placeholder="${h.file ? 'path to the file' : 'value (may use {{variables}})'}" spellcheck="false"/>
      ${h.file ? `<button class="btn-ghost small" data-action="part-file" data-idx="${i}" title="Choose the file">Choose…</button>` : ''}
      <button class="btn-ghost small" data-action="del-kv" data-list="form" data-idx="${i}" title="Remove">${icon('close')}</button></div>`).join('')
    + '<button class="btn-ghost small" data-action="add-kv" data-list="form">+ Add</button> <button class="btn-ghost small" data-action="add-file-part">+ Add file</button>';
}

function binaryBodyHtml(r) {
  return `<div class="spec-row"><input type="text" id="body-file" class="grow" value="${esc(r.body.file || '')}" placeholder="path to the file to send" spellcheck="false"/>
    <button class="btn-ghost small" data-action="body-file-pick">Choose…</button></div>`;
}

// Spec and Git live in the side panel (views/layout.js); Extract, Assertions and Options under More.
export const REQUEST_TABS = [['params', 'Params'], ['headers', 'Headers'], ['body', 'Body'], ['auth', 'Auth'], ['more', 'More']];
const OLD_TAB = { extract: 'more', assert: 'more', options: 'more', spec: 'params', git: 'params' };

// "token source" auth: which source, and a link to manage them.
function tokenAuthHtml(auth) {
  if (!DB.tokenSources.length) return '<p class="mt-6 hint">No token sources yet. <button class="link-btn" data-action="open-tokens">Create one…</button></p>';
  return `<div class="mt-6 spec-row"><select id="auth-source">${DB.tokenSources.map((t) => `<option value="${esc(t.id)}" ${t.id === auth.sourceId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
    <button class="link-btn" data-action="open-tokens" data-id="${esc(auth.sourceId || '')}">Manage token sources…</button></div>
    <p class="hint">The token is fetched before sending (and again after a 401), then sent as <code>Authorization: Bearer …</code>.</p>`;
}

// Pre-request / post-response JavaScript (renderer/app/scripts.js documents what scripts can use).
function scriptsHtml(r) {
  return `<details class="script-help"><summary class="hint">What scripts can use</summary><div class="hint md">
      <code>request</code> {method, url, headers, body} (editable before sending) · <code>response</code> {status, headers, body, json(), header(name)} ·
      <code>vars.get(n)</code> / <code>vars.set(n, v)</code> (saved to the active environment) · <code>log(…)</code> ·
      <code>test(name, () => …)</code> with <code>expect(x).toBe(y)</code> · <code>ctx.crypto.hmac('SHA-256', key, msg)</code>, <code>ctx.uuid()</code>, <code>ctx.now()</code> ·
      <code>ctx.setNextRequest(name)</code> in the collection runner. Scripts may <code>await</code>; each has 5 s. Project-wide scripts (Project settings) run first.
      Postman's <code>pm.test</code>, <code>pm.expect</code>, <code>pm.environment</code>, <code>pm.request</code> and <code>pm.response</code> work too; <code>pm.sendRequest</code> and <code>require()</code> don't.</div></details>
    <label class="hint">Before sending</label>
    ${codeEditorHtml({ id: 'script-pre', value: r.scripts.pre, lang: 'js', rows: 5, placeholder: "request.headers['X-Signature'] = await ctx.crypto.hmac('SHA-256', vars.get('secret'), request.body);" })}
    <label class="mt-6 block hint">After the response</label>
    ${codeEditorHtml({ id: 'script-post', value: r.scripts.post, lang: 'js', rows: 5, placeholder: "test('created', () => expect(response.status).toBe(201));\nvars.set('petId', response.json().id);" })}`;
}

// Small status line under the JSON body editor; updated in place while typing.
export function jsonStatus(text) {
  if (!text.trim()) return '';
  return isJson(text) ? '<span class="assert-pass">✓ valid JSON</span>' : '<span class="assert-fail">✗ invalid JSON (still sent as typed)</span>';
}

const TAB_BODIES = {
  params: (r) => `<p class="mb-6 hint">Edits here rewrite the URL's query string.</p>`
    + kvRows(queryRows(r.url), 'params', { toggle: false, extraRow: activeTab()?.pendingParam }),
  headers: (r) => kvRows(r.headers, 'headers', { keyPh: 'Header', valPh: 'value (may use {{variables}})' }),
  body(r) {
    const radios = BODY_TYPES.map(([t, label]) =>
      `<label class="mr-10"><input type="radio" name="body_type" value="${t}" ${r.body.type === t ? 'checked' : ''}/> ${label}</label>`).join('');
    let editor = '';
    const contentType = r.headers.find((h) => h.on !== false && /^content-type$/i.test(h.k))?.v;
    if (r.body.type === 'raw') editor = codeEditorHtml({ id: 'body-text', value: r.body.text, lang: langFor(contentType), rows: 10 });
    if (r.body.type === 'json') editor = `${codeEditorHtml({ id: 'body-text', value: r.body.text, lang: 'json', rows: 10, placeholder: '{"key": "{{value}}"}' })}
      <div style="display:flex;gap:10px;align-items:center;margin-top:4px"><button class="btn-ghost small" data-action="format-json-body">Format</button><span id="json-status" class="hint">${jsonStatus(r.body.text)}</span></div>`;
    if (r.body.type === 'form') editor = kvRows(r.body.form, 'form');
    if (r.body.type === 'multipart') editor = multipartRowsHtml(r.body.form);
    if (r.body.type === 'binary') editor = binaryBodyHtml(r);
    const NOTES = {
      json: 'Content-Type is set automatically unless you add one in Headers.',
      form: 'Content-Type is set automatically unless you add one in Headers.',
      multipart: 'Files are read when sending. Content-Type (with its boundary) is set automatically; a file part\'s type comes from its extension. Relative paths are inside the project\'s code folder.',
      binary: 'The file is sent as the whole body, read when sending. Content-Type comes from the file\'s extension unless you set one in Headers. A relative path is inside the project\'s code folder.',
    };
    const note = NOTES[r.body.type] ? `<p class="mt-6 hint">${esc(NOTES[r.body.type])}</p>` : '';
    return `<div class="mb-6">${radios}</div>${editor}${note}`;
  },
  auth: (r) => `<select id="auth-type">${Object.entries(AUTH_LABELS).map(([t, label]) => `<option value="${t}" ${r.auth.type === t ? 'selected' : ''}>${label}</option>`).join('')}</select>
      ${r.auth.type === 'token' ? tokenAuthHtml(r.auth) : ''}
      ${AUTH_FIELDS[r.auth.type] ? authFieldsHtml(r.auth, resolve(r.url, activeVars(currentProject()))) : ''}
      ${r.auth.type === 'inherit' ? '<p class="mt-6 hint">Uses the folder\'s auth, else the project\'s (project ⋯ menu).</p>' : ''}`,
  more: (r) => `<h4 class="section-title">Extract</h4>${TAB_BODIES.extract(r)}
    <h4 class="mt-14 section-title">Assertions</h4>${TAB_BODIES.assert(r)}
    <h4 class="mt-14 section-title">Options</h4>${TAB_BODIES.options(r)}
    <h4 class="mt-14 section-title">Scripts</h4>${scriptsHtml(r)}`,
  extract: (r) => `<p class="mb-6 hint">After a successful send, copy values from the response.
      Source: a JSON path like <code>data.token</code> or <code>items.0.id</code>, or <code>header.x-token</code>.
      Target: <code>bearer</code> (the project's bearer token) or a variable name for the active environment.</p>`
    + kvRows(r.chain, 'chain', { keyPh: 'source, e.g. data.token', valPh: 'target: bearer or variable name' }),
  assert: (r) => `<p class="mb-6 hint">JS expressions using <code>status</code> and <code>body</code> (parsed JSON if possible).</p>
      <textarea id="assert-text" rows="5" spellcheck="false" placeholder="status === 200&#10;body.ok === true">${esc((r.assertions || []).join('\n'))}</textarea>`,
  options: (r) => `<div style="display:flex;flex-direction:column;gap:8px">
      <label>Timeout <input type="text" id="opt-timeout" class="w-70" value="${esc(r.options.timeoutSec)}"/> seconds <span class="hint">(0 = none)</span></label>
      <label><input type="checkbox" id="opt-redirects" ${r.options.followRedirects ? 'checked' : ''}/> Follow redirects <span class="hint">(off: the 3xx response itself is shown)</span></label></div>`,
};

// The editor tabs for the request's kind; a tab that doesn't exist for it falls back to the first.
export function tabsFor(r) {
  const tabs = KIND_TABS[kindOf(r)] || REQUEST_TABS;
  const t = activeTab();
  if (t && OLD_TAB[t.editorTab]) t.editorTab = OLD_TAB[t.editorTab];
  if (t && !tabs.some(([id]) => id === t.editorTab)) t.editorTab = tabs[0][0];
  return tabs;
}

export function renderTabBody(r) {
  tabsFor(r);
  const id = activeTab()?.editorTab;
  return (KIND_TAB_BODIES[id] || TAB_BODIES[id])?.(r) ?? '';
}

// Method picker: HTTP methods, then the other protocols (value "kind:ws" …).
function methodSelectHtml(r) {
  const kind = kindOf(r);
  return `<select class="method-select" id="method-select" title="Method or protocol">${METHODS.map((m) => `<option ${kind === 'http' && m === r.method ? 'selected' : ''}>${m}</option>`).join('')}
    <optgroup label="Other protocols">${KIND_CHOICES.map(([k, label]) => `<option value="kind:${k}" ${kind === k ? 'selected' : ''}>${label}</option>`).join('')}</optgroup></select>`;
}

// Send button per kind: WebSocket connects, SSE listens, a GraphQL subscription subscribes; all disconnect while open.
function sendButtonHtml(r, t) {
  const kind = kindOf(r);
  if (isLive(r, t)) {
    return isStreaming(t) ? `<button class="btn-primary danger" data-action="stream-stop">${kind === 'ws' ? 'Disconnect' : 'Stop'}</button>`
      : `<button class="btn-primary" data-action="send">${{ ws: 'Connect', sse: 'Listen' }[kind] || 'Subscribe'}</button>`;
  }
  return t.sending ? '<button class="btn-primary danger" data-action="cancel-send">Cancel</button>' : '<button class="btn-primary" data-action="send">Send</button>';
}

// Swap just the send button (a query became a subscription, or back) so the editor keeps focus.
export function refreshSendButton() {
  const el = document.querySelector('#request-panel .url-bar > .btn-primary');
  if (el && S.req) el.outerHTML = sendButtonHtml(S.req, activeTab());
}

// Re-render just the tab body (e.g. Params after the URL changes) so the URL input keeps focus.
export function refreshTabBody() {
  const el = document.querySelector('#request-panel .tab-body');
  if (el && S.req) el.innerHTML = renderTabBody(S.req);
}

export function renderRequestPanel() {
  const r = S.req, t = activeTab();
  const el = $('request-panel');
  if (!r || !t || !showing('request')) return; // the workspace is hidden (views/layout.js renderSplit)
  if (OLD_TAB[t.editorTab]) t.editorTab = OLD_TAB[t.editorTab];
  el.innerHTML = `<div class="url-bar">
      ${methodSelectHtml(r)}
      ${urlFieldHtml(r.url)}
      ${sendButtonHtml(r, t)}
      ${['http', 'graphql'].includes(kindOf(r)) ? '<button class="btn-ghost" data-action="copy-curl" title="Copy as cURL">cURL</button><button class="btn-ghost" data-action="copy-code" title="Copy as fetch, axios, Python, Java or C#, or make a JUnit test">Code ▾</button>' : ''}
      <button class="btn-ghost" data-action="duplicate-req" title="Duplicate request">Duplicate</button>
      <button class="btn-ghost" data-action="side-open" data-tab="spec" title="Spec: docs and checks for this request">Spec${specTabBadge(r) ? ' ' + specTabBadge(r) : ''}</button>
      <button class="btn-ghost" data-action="request-menu" title="Rename, move, add to feature, delete">${icon('more')}</button></div>
    ${!r.url && kindOf(r) === 'http' && chatOn() ? '<p class="hint cp-hint">Or <button class="link-btn" data-action="compose-here">describe it in words</button>, and Claude writes it.</p>' : ''}${fullUrlHtml()}${opSummaryHtml(r)}${tokenChipHtml(r)}
    <div class="tabs">${tabsFor(r).map(([id, label]) => {
      const count = id === 'headers' ? r.headers.length : id === 'more' ? r.chain.length + r.assertions.filter((a) => a.trim()).length + (r.scripts.pre.trim() ? 1 : 0) + (r.scripts.post.trim() ? 1 : 0) : 0;
      const badge = count ? `<span class="hint">${count}</span>` : '';
      return `<button class="tab${t.editorTab === id ? ' active' : ''}" data-action="tab" data-tab="${id}">${label}${badge ? ' ' + badge : ''}</button>`;
    }).join('')}</div>
    <div class="tab-body">${renderTabBody(r)}</div>`;
  refreshUrlField();
}
