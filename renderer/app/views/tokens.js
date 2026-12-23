// Token Sources page: requests that fetch access tokens for the "token source" auth type.
import { esc } from '../../shared/html.js';
import { DB, S, currentProject } from '../store.js';
import { tokenSource, cachedToken } from '../tokens.js';
import { kvRows } from './kv.js';

const METHODS = ['POST', 'GET', 'PUT'];
const BODY_TYPES = [['none', 'none'], ['raw', 'raw'], ['json', 'JSON'], ['form', 'form (urlencoded)']];
const fmtTime = (t) => (t ? new Date(t).toLocaleTimeString() : '');
const mask = (t) => (t.length > 24 ? `${t.slice(0, 12)}…${t.slice(-6)}` : t);

const KINDS = [['request', 'a request'], ['browser', 'browser sign-in (OAuth 2.0)']];
const CLIENT_AUTH = [['body', 'in the request body'], ['basic', 'as a Basic auth header']];

export const selectedTokenSource = () => tokenSource(S.tokens.id) || DB.tokenSources[0] || null;

// The fields of a request source: any request whose response holds a token.
function requestFields(src) {
  const radios = BODY_TYPES.map(([t, label]) => `<label class="mr-10"><input type="radio" name="ts_body_type" value="${t}" ${src.body.type === t ? 'checked' : ''}/> ${label}</label>`).join('');
  return `<div class="url-bar" style="padding:0;border:none;margin-bottom:8px">
      <select class="method-select" id="ts-method">${METHODS.map((m) => `<option ${m === src.method ? 'selected' : ''}>${m}</option>`).join('')}</select>
      <input class="url-input" id="ts-url" type="text" spellcheck="false" value="${esc(src.url)}" placeholder="https://… /oauth/token"/></div>
    <h4 class="section-title">Headers</h4>${kvRows(src.headers, 'ts-headers', { keyPh: 'Header', valPh: 'value (may use {{variables}})' })}
    <h4 class="mt-10 section-title">Body</h4><div class="mb-6">${radios}</div>
    ${src.body.type === 'form' ? kvRows(src.body.form, 'ts-form') : src.body.type === 'none' ? '' : `<textarea id="ts-body" rows="4" spellcheck="false" placeholder="grant_type=client_credentials&client_id={{clientId}}&client_secret={{clientSecret}}">${esc(src.body.text)}</textarea>`}`;
}

// The fields of a browser sign-in (oauth.js).
function signInFields(src) {
  const o = src.oauth;
  const field = (id, label, value, ph, { type = 'text', hint = '' } = {}) => `<div class="spec-row"><label class="hint" style="width:110px;flex-shrink:0" for="${id}">${label}</label>
      <input type="${type}" id="${id}" value="${esc(value)}" placeholder="${esc(ph)}" spellcheck="false" ${type === 'password' ? 'autocomplete="new-password"' : ''} style="flex:1;min-width:0"/>${hint ? `<span class="hint" style="flex:1">${hint}</span>` : ''}</div>`;
  return field('ts-auth-url', 'Sign-in URL', o.authUrl, 'https://… /authorize')
    + field('ts-url', 'Token URL', src.url, 'https://… /oauth/token')
    + field('ts-client-id', 'Client ID', o.clientId, '{{clientId}}')
    + field('ts-client-secret', 'Client secret', o.clientSecret, '{{clientSecret}}', { type: /^\s*(\{\{[^}]+\}\})?\s*$/.test(o.clientSecret) ? 'text' : 'password', hint: 'leave empty for a public client' })
    + field('ts-scope', 'Scope', o.scope, 'openid profile')
    + field('ts-redirect', 'Redirect URL', o.redirectUri, 'http://localhost:8976/callback')
    + `<p class="mb-6 hint">Register this exact redirect URL with the sign-in service. An <code>http://localhost</code> or <code>http://127.0.0.1</code> address
        signs in with your default browser. Any other address (<code>https://…</code>, <code>myapp://…</code>) opens a window in the app.</p>
      <div class="spec-row"><label class="hint" style="width:110px;flex-shrink:0" for="ts-client-auth">Send secret</label>
        <select id="ts-client-auth" style="flex:none">${CLIENT_AUTH.map(([v, label]) => `<option value="${v}" ${v === o.clientAuth ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
      <h4 class="mt-10 section-title">Extra sign-in parameters</h4>${kvRows(o.params, 'ts-params', { keyPh: 'audience, prompt …', valPh: 'value (may use {{variables}})' })}`;
}

function resultHtml(src, test, cached, p) {
  if (test?.waiting) return '<p class="mt-8">Waiting for you to sign in… <button class="btn-ghost small" data-action="ts-cancel">Cancel</button></p>';
  if (test?.error) return `<p class="error-text">✗ ${esc(test.error)}</p>`;
  if (test?.token) return `<div class="ts-result"><span class="assert-pass">✓ Token received</span> <code>${esc(mask(test.token))}</code>
      <span class="hint">${test.expiresAt ? `expires ${esc(new Date(test.expiresAt).toLocaleString())}` : 'no expiry given'}${src.kind === 'browser' ? (test.refreshToken ? ', then renewed without signing in' : ', then you sign in again') : ''}</span>
      <button class="btn-ghost small" data-action="ts-to-jwt">Inspect in JWT tool</button></div>`;
  return cached ? `<p class="hint">Cached token from ${esc(fmtTime(cached.fetchedAt))} for ${esc(p?.name || '')}${cached.expiresAt ? `, expires ${esc(new Date(cached.expiresAt).toLocaleTimeString())}` : ''}. <button class="link-btn" data-action="ts-forget">Forget</button></p>` : '';
}

function editorHtml(src) {
  const p = currentProject();
  const cached = cachedToken(src.id, p);
  const test = S.tokens.test?.id === src.id ? S.tokens.test : null;
  const browser = src.kind === 'browser';
  const kinds = KINDS.map(([k, label]) => `<label class="mr-10"><input type="radio" name="ts_kind" value="${k}" ${src.kind === k ? 'checked' : ''}/> ${label}</label>`).join('');
  return `<div class="spec-row"><input type="text" id="ts-name" value="${esc(src.name)}" placeholder="Name" style="flex:1;font-weight:600"/>
      <button class="btn-primary small" data-action="ts-test" title="${browser ? 'Sign in' : 'Fetch a token'} now, using ${esc(p ? p.name : 'no project')}'s active environment">${browser ? 'Sign in' : 'Test'}</button>
      <button class="btn-ghost small" data-action="ts-duplicate">Duplicate</button>
      <button class="btn-ghost small" data-action="ts-delete">Delete</button></div>
    <div class="mb-10"><span class="hint mr-10">Get the token with</span>${kinds}</div>
    ${browser ? signInFields(src) : requestFields(src)}
    <div class="mt-10 spec-row"><label class="w-90 hint" for="ts-token-path">Token path</label>
      <input type="text" id="ts-token-path" value="${esc(src.tokenPath)}" placeholder="access_token" spellcheck="false" style="width:220px"/>
      <span class="hint">where the token is in the JSON response (e.g. <code>access_token</code>, <code>${browser ? 'id_token' : 'data.token'}</code>)</span></div>
    <p class="mt-8 hint">{{variables}} come from the requesting project's active environment, so one source can serve several environments.
      ${browser ? 'Tokens are kept in memory only, so you sign in again after restarting the app. When one expires it is renewed if the service gave a refresh token (many need the <code>offline_access</code> scope).'
    : 'Tokens are kept in memory only, reused until they expire (<code>expires_in</code> or the JWT\'s <code>exp</code>), and fetched again after a 401.'}</p>
    ${resultHtml(src, test, cached, p)}`;
}

export function tokensPageHtml() {
  const src = selectedTokenSource();
  const used = (id) => DB.projects.reduce((n, p) => n + [p.auth, ...p.folders.map((f) => f.auth), ...[...p.requests, ...p.folders.flatMap((f) => f.requests)].map((r) => r.auth)].filter((a) => a?.type === 'token' && a.sourceId === id).length, 0);
  const list = DB.tokenSources.map((t) => `<div class="sidebar-item${t === src ? ' active' : ''}" data-action="ts-open" data-id="${esc(t.id)}">
      <span class="item-name">${esc(t.name)}</span><span class="hint">${used(t.id) || ''}</span></div>`).join('');
  return `<div class="page-head"><h3>Token sources</h3></div>
    <p class="mb-10 hint">Requests or browser sign-ins that get an access token. Use one from a request's, folder's or project's Auth → <b>token source</b>.
      Sources are shared by all projects and aren't included in collection exports.</p>
    <div class="row gap-14 items-start">
      <div style="width:210px;flex-shrink:0">${list || '<p class="hint">None yet.</p>'}
        <div style="display:flex;gap:4px;margin:6px 4px"><button class="btn-ghost small" data-action="ts-new">+ New</button>
          <button class="btn-ghost small" data-action="ts-import" title="A bare request object, or any export containing requests (first one is used)">Import from file…</button></div></div>
      <div class="grow min0">${src ? editorHtml(src) : '<p class="hint">Create a token source, or import one from a file.</p>'}</div></div>`;
}
