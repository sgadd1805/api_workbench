// Token sources that sign in through the browser (OAuth 2.0 authorization code with PKCE): what goes to
// main/oauth.js, and the token requests. tokens.js caches the result and decides when to sign in or refresh.
import { activeEnv } from './store.js';
import { b64utf8 } from './http.js';
import { activeVars, resolve } from './vars.js';

// A source's fields with {{variables}} filled in from the project's active environment; throws when one is missing.
export function oauthSettings(src, p) {
  const vars = activeVars(p), missing = new Set();
  const sub = (s) => resolve(s || '', vars, missing).trim();
  const o = src.oauth;
  const out = {
    authUrl: sub(o.authUrl), tokenUrl: sub(src.url), clientId: sub(o.clientId), clientSecret: sub(o.clientSecret), scope: sub(o.scope),
    redirectUri: sub(o.redirectUri), clientAuth: o.clientAuth, params: o.params.filter((r) => r.on && r.k).map((r) => [sub(r.k), sub(r.v)]),
    network: activeEnv(p)?.network || null,
  };
  const fail = (why) => { throw new Error(`Token source "${src.name}": ${why}`); };
  if (missing.size) fail(`${[...missing].map((v) => `{{${v}}}`).join(', ')} not defined in the active environment`);
  for (const [k, label] of [['authUrl', 'sign-in URL'], ['tokenUrl', 'token URL'], ['clientId', 'client ID'], ['redirectUri', 'redirect URL']]) if (!out[k]) fail(`the ${label} is empty`);
  return out;
}

// The token endpoint request for a grant: { grant_type, code … } or { grant_type, refresh_token }.
export function tokenRequest(s, grant) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }; // GitHub answers with a form otherwise
  const fields = { ...grant };
  const enc = encodeURIComponent;
  if (s.clientAuth === 'basic' && s.clientSecret) headers.Authorization = 'Basic ' + b64utf8(`${enc(s.clientId)}:${enc(s.clientSecret)}`); // RFC 6749 §2.3.1
  else { fields.client_id = s.clientId; if (s.clientSecret) fields.client_secret = s.clientSecret; }
  return { method: 'POST', url: s.tokenUrl, headers, body: Object.entries(fields).map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&'), network: s.network };
}

// Why the token endpoint said no, or null when it didn't (some answer 200 with an error in the body).
export function tokenError(res) {
  let json; try { json = JSON.parse(res.body); } catch {}
  if (json?.error) return `${typeof json.error === 'string' ? json.error : JSON.stringify(json.error)}${json.error_description ? `: ${json.error_description}` : ''}`;
  return res.status >= 400 ? `HTTP ${res.status} ${res.statusText}${res.body ? ' — ' + res.body.slice(0, 200) : ''}` : null;
}
