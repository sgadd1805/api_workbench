// Token sources: named requests that fetch an access token (e.g. an OAuth2 client-credentials call), or a
// sign-in in the browser (kind 'browser': OAuth 2.0 authorization code with PKCE; oauth.js, main/oauth.js),
// used by the "token source" auth type. Tokens are kept in memory only, per source + project +
// environment (the source's {{variables}} come from the requesting project's active environment),
// and re-fetched when they expire.
//
// TokenSource (DB.tokenSources): { id, name, method, url, headers: [Row], body: { type, text, form }, tokenPath,
//   kind: 'request' | 'browser', oauth?: OAUTH_DEFAULTS (store.js; url is then the token URL, and method, headers and body are unused) }
import { DB, uid, normalizeRequest, activeEnv, oauthFields } from './store.js';
import { activeVars, resolve } from './vars.js';
import { oauthSettings, tokenRequest, tokenError } from './oauth.js';

const EXPIRY_MARGIN_MS = 30_000; // refresh a little before the server would reject the token
const cache = new Map();          // `${sourceId}|${projectId}|${envId}` → { token, expiresAt, fetchedAt, refreshToken? }
const flights = new Map();        // same key → { id, sendIds, signIn, promise }: a browser sign-in or refresh under way

export const tokenSource = (id) => DB.tokenSources.find((t) => t.id === id) || null;

export function newTokenSource(fields = {}) {
  const r = normalizeRequest({ method: 'POST', url: '', headers: [], body: { type: 'raw', text: '' }, ...fields });
  return { id: uid(), name: fields.name || 'New token source', method: r.method, url: r.url, headers: r.headers, body: r.body, tokenPath: fields.tokenPath || 'access_token',
    kind: fields.kind || 'request', ...(fields.kind === 'browser' && { oauth: oauthFields(fields.oauth) }) };
}

const keyFor = (sourceId, p) => `${sourceId}|${p?.id ?? ''}|${p?.activeEnv ?? ''}`;

// The cached token if it is still fresh, else null (sync, for cURL export and the auth hint).
export function cachedToken(sourceId, p, now = Date.now()) {
  const hit = cache.get(keyFor(sourceId, p));
  return hit && (!hit.expiresAt || hit.expiresAt - EXPIRY_MARGIN_MS > now) ? hit : null;
}
// Every cached token (and refresh token), so that they can be removed from what Claude is sent (main/claude.js knownSecrets).
export const cachedTokenValues = () => [...cache.values()].flatMap((e) => [e.token, e.refreshToken]).filter((t) => typeof t === 'string' && t);
export const forgetTokens = (sourceId) => {
  const mine = (k) => !sourceId || k.startsWith(sourceId + '|');
  for (const k of cache.keys()) if (mine(k)) cache.delete(k);
  for (const [k, f] of flights) if (mine(k)) { window.electronAPI.oauthCancel?.(f.id); flights.delete(k); } // it was for the old settings
};


const pathGet = (obj, path) => path.replace(/^body\./, '').split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), obj);

// A JWT's payload, or null when the token isn't a JWT.
export function jwtPayload(token) {
  try {
    const part = String(token).split('.');
    if (part.length !== 3) return null;
    const json = new TextDecoder().decode(Uint8Array.from(atob(part[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
    const payload = JSON.parse(json);
    return payload && typeof payload === 'object' ? payload : null;
  } catch { return null; }
}

// JWT `exp` (seconds) → ms, when the token is a JWT.
export function jwtExpiry(token) {
  const exp = jwtPayload(token)?.exp;
  return typeof exp === 'number' ? exp * 1000 : null;
}

// The bearer token in a header set (case-insensitive), if any.
export function bearerOf(headers) {
  const v = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
  const m = v && /^Bearer\s+(\S+)/i.exec(v);
  return m && !m[1].startsWith('<') ? m[1] : null;
}

// What the token inspector shows: { token, jwt: payload | null, expiresAt, expired, expiresInMs }.
export function inspectToken(token, now = Date.now()) {
  const jwt = jwtPayload(token);
  const expiresAt = typeof jwt?.exp === 'number' ? jwt.exp * 1000 : null;
  return { token, jwt, expiresAt, expired: !!expiresAt && expiresAt <= now, expiresInMs: expiresAt ? expiresAt - now : null };
}

// The wire request for a source, with variables from the project's active environment.
export function buildSourceRequest(src, p) {
  const vars = activeVars(p);
  const sub = (s) => resolve(s, vars);
  const headers = {};
  for (const h of src.headers) if (h.on && h.k) headers[sub(h.k)] = sub(h.v);
  let body = '';
  if (src.body.type === 'form') body = src.body.form.filter((r) => r.on && r.k).map((r) => encodeURIComponent(sub(r.k)) + '=' + encodeURIComponent(sub(r.v))).join('&');
  else if (src.body.type !== 'none') body = sub(src.body.text);
  const has = (k) => Object.keys(headers).some((x) => x.toLowerCase() === k);
  if (body && !has('content-type')) headers['Content-Type'] = src.body.type === 'json' ? 'application/json' : 'application/x-www-form-urlencoded';
  return { method: src.method, url: sub(src.url), headers, body, network: activeEnv(p)?.network || null };
}

// Response → { token, expiresAt } using the source's token path (+ expires_in or the JWT's exp).
export function extractToken(src, res, now = Date.now()) {
  let json; try { json = JSON.parse(res.body); } catch { throw new Error(`Token source "${src.name}" did not return JSON (HTTP ${res.status})`); }
  const token = pathGet(json, src.tokenPath || 'access_token');
  if (typeof token !== 'string' || !token) throw new Error(`No "${src.tokenPath}" in the response of token source "${src.name}" (HTTP ${res.status})`);
  const expiresIn = Number(json.expires_in ?? json.expiresIn);
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : jwtExpiry(token);
  return { token, expiresAt: expiresAt || null };
}

// Fetches (or reuses) the token for a source. → { token, expiresAt, fetchedAt }; throws with a readable message.
// force: not the cached one. For browser sign-in sources: signIn allows opening the sign-in page (only for
// something the user just did, never in the middle of a run); fresh goes there even if the token could be
// refreshed (to sign in as someone else); sendId: the send that waits for it (cancelSignIn).
export async function getToken(sourceId, p, { force = false, signIn = false, fresh = false, sendId } = {}) {
  const src = tokenSource(sourceId);
  if (!src) throw new Error('The token source used by this request no longer exists');
  if (!force) { const hit = cachedToken(sourceId, p); if (hit) return hit; }
  if (src.kind === 'browser') return browserToken(src, p, { signIn, fresh, sendId });
  const wire = buildSourceRequest(src, p);
  const res = await window.electronAPI.doFetch({ ...wire, body: wire.body || undefined, timeoutMs: 30000 });
  if (!res.ok) throw new Error(`Token source "${src.name}": ${res.error}`);
  if (res.status >= 400) throw new Error(`Token source "${src.name}" failed: HTTP ${res.status} ${res.statusText}${res.body ? ' — ' + res.body.slice(0, 200) : ''}`);
  const entry = { ...extractToken(src, res), fetchedAt: Date.now() };
  cache.set(keyFor(sourceId, p), entry);
  return entry;
}

// ---- browser sign-in

export const isBrowserSource = (id) => tokenSource(id)?.kind === 'browser';

// Stops the sign-in a send is waiting for.
export function cancelSignIn(sendId) {
  for (const [k, f] of flights) if (f.sendIds.has(sendId)) { flights.delete(k); window.electronAPI.oauthCancel?.(f.id); }
}

// One sign-in or refresh at a time per source, project and environment; others wait for its result.
function browserToken(src, p, opts) {
  const key = keyFor(src.id, p), running = flights.get(key);
  if (running) {
    running.sendIds.add(opts.sendId);
    // One that may not open the sign-in page can fail where this one needn't.
    return opts.signIn && !running.signIn ? running.promise.catch(() => browserToken(src, p, opts)) : running.promise;
  }
  const flight = { id: uid(), sendIds: new Set([opts.sendId]), signIn: opts.signIn };
  flights.set(key, flight);
  flight.promise = obtainToken(src, p, cache.get(key), flight.id, opts)
    .then((entry) => { if (flights.get(key) === flight) cache.set(key, entry); return entry; })
    .finally(() => { if (flights.get(key) === flight) flights.delete(key); });
  return flight.promise;
}

async function obtainToken(src, p, old, id, { signIn, fresh }) {
  const s = oauthSettings(src, p);
  if (old?.refreshToken && !fresh) {
    try { return await requestToken(src, s, { grant_type: 'refresh_token', refresh_token: old.refreshToken }, old.refreshToken); } catch (err) {
      if (!err.refused) throw err; // e.g. offline: the refresh token may still be good
      delete old.refreshToken;
    }
  }
  if (!window.electronAPI.oauthSignIn) throw new Error(`Token source "${src.name}" signs in through a browser, which only the app can do. Use a client credentials source here`);
  if (!signIn) throw new Error(`Sign in to "${src.name}" first (Token sources → Sign in)`);
  const { authUrl, clientId, scope, redirectUri, params } = s;
  const back = await window.electronAPI.oauthSignIn({ id, authUrl, clientId, scope, redirectUri, params });
  if (!back.ok) throw Object.assign(new Error(`Token source "${src.name}": ${back.error}`), { cancelled: !!back.cancelled });
  return requestToken(src, s, { grant_type: 'authorization_code', code: back.code, redirect_uri: back.redirectUri, code_verifier: back.verifier });
}

async function requestToken(src, s, grant, refreshToken = null) {
  const res = await window.electronAPI.doFetch({ ...tokenRequest(s, grant), timeoutMs: 30000 });
  if (!res.ok) throw new Error(`Token source "${src.name}": ${res.error}`);
  const refused = tokenError(res);
  if (refused) throw Object.assign(new Error(`Token source "${src.name}" failed: ${refused}`), { refused: res.status < 500 });
  const next = extractToken(src, res);
  return { ...next, fetchedAt: Date.now(), refreshToken: JSON.parse(res.body).refresh_token || refreshToken }; // servers may keep the old one
}

// ---- importing a source from a file
// Accepts a bare request object — { method, url, headers: [{ key, value, enabled }], body, body_type, token_path? } —
// or any export that contains requests (this app's collection export, a full data export, …): the
// first object with a method and URL is used.
export function tokenSourceFromFile(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Not a JSON file'); }
  const found = findRequest(data);
  if (!found) throw new Error('No request (an object with "method" and "url") found in the file');
  const headers = (Array.isArray(found.headers) ? found.headers : []).map((h) => ({
    k: h.key ?? h.k ?? h.name ?? '', v: String(h.value ?? h.v ?? ''), on: h.enabled ?? h.on ?? !h.disabled,
  }));
  const body = typeof found.body === 'object' && found.body
    ? { type: found.body.type || 'raw', text: found.body.text ?? found.body.raw ?? '', form: found.body.form || [] }
    : { type: found.body_type || found.bodyType || (found.body ? 'raw' : 'none'), text: found.body || '', form: [] };
  return newTokenSource({
    name: found.name || `${String(found.method).toUpperCase()} ${found.url}`.slice(0, 60),
    method: String(found.method).toUpperCase(), url: found.url, headers, body,
    tokenPath: found.token_path || found.tokenPath || 'access_token',
  });
}

function findRequest(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  if (!Array.isArray(node) && typeof node.method === 'string' && typeof node.url === 'string') return node;
  for (const v of Array.isArray(node) ? node : Object.values(node)) { const hit = findRequest(v, depth + 1); if (hit) return hit; }
  return null;
}
