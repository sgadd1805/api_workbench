// Token Sources page.
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, currentProject, uid, findReq, effectiveAuth, oauthFields } from '../store.js';
import { buildRequest } from '../http.js';
import { newTokenSource, tokenSourceFromFile, tokenSource, getToken, cachedToken, forgetTokens, cancelSignIn, isBrowserSource, bearerOf } from '../tokens.js';
import { selectedTokenSource } from '../views/tokens.js';
import { renderPage, renderRequestPanel } from '../views/index.js';
import { openModal } from '../modal.js';
import { setPage } from './core.js';
import { sendToTool } from './layout.js';

const changed = () => { saveDB(); renderPage('tokens'); };

export function openTokenSources(id) { if (id) S.tokens.id = id; S.tokens.test = null; setPage('tokens'); }

const SIGN_IN = 'sign-in'; // stands in for a send id (cancelSignIn) where no request is being sent

// Before a run: signs in to the browser sign-in sources its requests use, since a run itself never opens the
// browser. → false (and says why) when one didn't work out.
export async function signInForRun(locs) {
  cancelSignIn(SIGN_IN); // started again: the sign-in page may have been closed
  const need = new Map(locs.map((loc) => [`${effectiveAuth(loc).sourceId}|${loc.p.id}`, loc]));
  for (const loc of need.values()) {
    const auth = effectiveAuth(loc);
    if (auth.type !== 'token' || !isBrowserSource(auth.sourceId)) continue;
    if (!cachedToken(auth.sourceId, loc.p)) notify(`Sign in to "${tokenSource(auth.sourceId).name}" to start`, 'info', 8000);
    try { await getToken(auth.sourceId, loc.p, { signIn: true, sendId: SIGN_IN }); } catch (err) { notify(err.message, 'error', 8000); return false; }
  }
  return true;
}

export const tokenActions = {
  'open-tokens'(d) { openTokenSources(d?.id); },
  'ts-open'(d) { S.tokens.id = d.id; S.tokens.test = null; renderPage('tokens'); },
  'ts-new'() { const t = newTokenSource(); DB.tokenSources.push(t); S.tokens.id = t.id; S.tokens.test = null; changed(); document.getElementById('ts-name')?.select(); },
  'ts-duplicate'() {
    const src = selectedTokenSource(); if (!src) return;
    const copy = { ...structuredClone(src), id: uid(), name: src.name + ' copy' };
    DB.tokenSources.push(copy); S.tokens.id = copy.id; changed();
  },
  'ts-delete'() {
    const src = selectedTokenSource(); if (!src) return;
    openModal({ title: `Delete "${src.name}"?`, ok: 'Delete', fields: [], hint: 'Requests that use it will report that their token source is missing until you pick another.',
      onOk: () => { DB.tokenSources = DB.tokenSources.filter((t) => t !== src); forgetTokens(src.id); S.tokens.id = null; changed(); } });
  },
  async 'ts-import'() {
    const file = await window.electronAPI.openTextFile();
    if (!file.ok) { if (!file.canceled) notify(file.error, 'error'); return; }
    try {
      const t = tokenSourceFromFile(file.content);
      DB.tokenSources.push(t); S.tokens.id = t.id; S.tokens.test = null; changed();
      notify(`Imported token source "${t.name}"`);
    } catch (err) { notify('Import failed: ' + err.message, 'error', 8000); }
  },
  async 'ts-test'() {
    const src = selectedTokenSource(); if (!src) return;
    const browser = isBrowserSource(src.id);
    if (browser) cancelSignIn(SIGN_IN);
    const test = S.tokens.test = { id: src.id, waiting: browser }; renderPage('tokens');
    const show = (result) => { if (S.tokens.test !== test) return; S.tokens.test = { id: src.id, ...result }; if (S.page === 'tokens') renderPage('tokens'); };
    try { show(await getToken(src.id, currentProject(), { force: true, signIn: true, fresh: true, sendId: SIGN_IN })); }
    catch (err) { show({ error: err.message }); }
  },
  'ts-cancel'() { cancelSignIn(SIGN_IN); },
  'ts-forget'() { const src = selectedTokenSource(); if (src) { forgetTokens(src.id); renderPage('tokens'); } },
  // Token inspector line (views/tokenchip.js)
  'token-inspect'() { const loc = S.req && findReq(S.req.id); const t = loc && bearerOf(buildRequest(loc).headers); if (t) sendToTool('jwt', t); },
  async 'token-refresh'() {
    const loc = S.req && findReq(S.req.id); if (!loc) return;
    const auth = effectiveAuth(loc);
    if (auth.type !== 'token') return import('./io.js').then((m) => m.useLoginSession());
    try { await getToken(auth.sourceId, loc.p, { force: true, signIn: true }); notify('Fetched a fresh token'); } catch (err) { notify(err.message, 'error', 8000); }
    renderRequestPanel();
  },
  'ts-to-jwt'() { if (S.tokens.test?.token) sendToTool('jwt', S.tokens.test.token); },
};

// Editor fields ('input' / 'change').
export function onTokenSourceInput(el) {
  const src = selectedTokenSource(); if (!src) return false;
  const map = { 'ts-name': 'name', 'ts-url': 'url', 'ts-token-path': 'tokenPath' };
  if (map[el.id]) { src[map[el.id]] = el.value; forgetTokens(src.id); saveDB(); return true; }
  const field = { 'ts-auth-url': 'authUrl', 'ts-client-id': 'clientId', 'ts-client-secret': 'clientSecret', 'ts-scope': 'scope', 'ts-redirect': 'redirectUri' }[el.id];
  if (field && src.oauth) { src.oauth[field] = el.value; forgetTokens(src.id); saveDB(); return true; }
  if (el.id === 'ts-body') { src.body.text = el.value; forgetTokens(src.id); saveDB(); return true; }
  return false;
}
export function onTokenSourceChange(el) {
  const src = selectedTokenSource(); if (!src) return false;
  if (el.id === 'ts-method') { src.method = el.value; forgetTokens(src.id); changed(); return true; }
  if (el.name === 'ts_kind') { src.kind = el.value; if (src.kind === 'browser') src.oauth = oauthFields(src.oauth); S.tokens.test = null; forgetTokens(src.id); changed(); return true; }
  if (el.id === 'ts-client-auth') { src.oauth.clientAuth = el.value; forgetTokens(src.id); changed(); return true; }
  if (el.name === 'ts_body_type') { src.body.type = el.value; forgetTokens(src.id); changed(); return true; }
  if (el.id === 'ts-name') { renderPage('tokens'); return true; } // refresh the list label once editing is done
  return false;
}
