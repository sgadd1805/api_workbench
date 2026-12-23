// Browser sign-in token sources (OAuth 2.0 authorization code with PKCE): the redirect listener and window
// (main/oauth.js), the token requests, refreshing, cancelling, and what a send, a run and an export do.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const oauth = require('../main/oauth.js');
const { sealSecrets } = require('../main/secrets.js');

let signIns, requests, cancelled, onSignIn, onFetch;
const reply = (body, status = 200) => ({ ok: true, status, statusText: status === 200 ? 'OK' : 'No', headers: {}, body: JSON.stringify(body) });
globalThis.window = { electronAPI: { storageSet() {}, historyAppend() {}, cancelFetch() {}, oauthCancel: (id) => cancelled.push(id),
  oauthSignIn: async (o) => { signIns.push(o); return onSignIn(o); }, doFetch: async (r) => { requests.push(r); return onFetch(r); } } };

const { DB, normalizeDB, addProject, addRequest, addEnv, newReq } = await import('../renderer/app/store.js');
const { newTokenSource, getToken, cachedToken, forgetTokens, cachedTokenValues, cancelSignIn } = await import('../renderer/app/tokens.js');
const { send, cancelSend } = await import('../renderer/app/http.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { buildBackup } = await import('../renderer/app/backup.js');

const form = (r) => Object.fromEntries(new URLSearchParams(r.body));
let p, src, loc;
beforeEach(() => {
  Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  forgetTokens();
  signIns = []; requests = []; cancelled = [];
  onSignIn = async () => ({ ok: true, code: 'c0de', verifier: 'v', redirectUri: 'http://localhost:8976/callback' });
  p = addProject('P'); addEnv(p, 'dev').vars.push({ k: 'id', v: 'app 1', on: true }); p.activeEnv = p.envs[0].id;
  src = newTokenSource({ kind: 'browser', name: 'Auth', url: 'https://auth.test/token', oauth: { authUrl: 'https://auth.test/authorize', clientId: '{{id}}', scope: 'openid' } });
  DB.tokenSources.push(src);
  p.auth = { type: 'token', sourceId: src.id };
  loc = { p, f: null, r: addRequest(p, null, newReq({ url: 'https://api.test/me' })) };
  let n = 0;
  onFetch = (r) => (r.url === src.url ? reply({ access_token: `T${++n}`, refresh_token: `R${n}`, expires_in: 3600 }) : reply({ auth: r.headers.Authorization }));
});

// ---- main/oauth.js

const get = (url, options) => new Promise((resolve, reject) => http.get(url, options, (res) => { let body = ''; res.on('data', (d) => { body += d; }).on('end', () => resolve({ status: res.statusCode, body })); }).on('error', reject));
const base = { authUrl: 'https://auth.test/authorize?tenant=a', clientId: 'app', scope: 'openid', params: [['audience', 'api'], ['state', 'mine']] };
const noWindow = { openWindow() { throw new Error('no window expected'); }, focus() {} };

test('default browser: PKCE in the address, only the right state is accepted, the port is freed', async () => {
  let opened;
  const out = await oauth.signIn({ ...base, redirectUri: 'http://127.0.0.1/cb' }, { ...noWindow, openBrowser: async (url) => {
    opened = new URL(url);
    const back = opened.searchParams.get('redirect_uri'), state = opened.searchParams.get('state');
    assert.equal((await get(`${back}?code=evil&state=wrong`)).status, 404);
    assert.equal((await get(back.replace('/cb', '/other') + `?code=evil&state=${state}`)).status, 404);
    const page = await get(`${back}?code=good&state=${state}`);
    assert.match(page.body, /signed in/);
  } });
  const q = Object.fromEntries(opened.searchParams);
  assert.deepEqual([q.tenant, q.audience, q.response_type, q.client_id, q.scope, q.code_challenge_method], ['a', 'api', 'code', 'app', 'openid', 'S256']);
  assert.notEqual(q.state, 'mine');
  assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/cb$/);
  assert.equal(out.code, 'good'); assert.equal(out.redirectUri, q.redirect_uri);
  assert.equal(createHash('sha256').update(out.verifier).digest('base64url'), q.code_challenge);
  await assert.rejects(get(q.redirect_uri), /ECONNREFUSED/);
});

test('default browser: a refusal, a port in use, cancelling, running out of time, a bad address', async () => {
  const backWith = (query) => ({ ...noWindow, openBrowser: async (url) => { const q = new URL(url).searchParams; await get(`${q.get('redirect_uri')}?${query}&state=${q.get('state')}`); } });
  const redirectUri = 'http://127.0.0.1/cb';
  await assert.rejects(oauth.signIn({ ...base, redirectUri }, backWith('error=access_denied&error_description=Not+you')), /refused: Not you/);
  const busy = http.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r));
  await assert.rejects(oauth.signIn({ ...base, redirectUri: `http://localhost:${busy.address().port}/cb` }, noWindow), /in use by another program/);
  busy.close();
  const waits = oauth.signIn({ ...base, id: 's1', redirectUri }, { ...noWindow, openBrowser: async () => { oauth.cancel('s1'); } });
  await assert.rejects(waits, (err) => err.cancelled && /cancelled/.test(err.message));
  await assert.rejects(oauth.signIn({ ...base, redirectUri }, { ...noWindow, openBrowser: async () => {} }, 20), /Nobody signed in/);
  for (const authUrl of ['file:///etc/passwd', 'javascript:alert(1)', '']) await assert.rejects(oauth.signIn({ ...base, authUrl, redirectUri }, noWindow), /sign-in URL/);
});

test('app window: stops at the redirect address, whatever its scheme', async () => {
  for (const redirectUri of ['https://app.example.com/callback', 'myapp://callback', 'https://localhost/cb']) {
    let closed = false;
    const out = await oauth.signIn({ ...base, redirectUri }, { focus() {}, openBrowser() { throw new Error('no browser expected'); }, openWindow(url, { onUrl }) {
      const q = new URL(url).searchParams;
      assert.equal(q.get('redirect_uri'), redirectUri);
      setImmediate(() => { assert.equal(onUrl('https://auth.test/step2'), false); assert.equal(onUrl(`${redirectUri}?code=ok&state=${q.get('state')}`), true); });
      return () => { closed = true; };
    } });
    assert.deepEqual([out.code, out.redirectUri, closed], ['ok', redirectUri, true]);
  }
  const shut = oauth.signIn({ ...base, redirectUri: 'myapp://cb' }, { openWindow(_u, { onClosed }) { setImmediate(onClosed); return () => {}; } });
  await assert.rejects(shut, (err) => err.cancelled && /window was closed/.test(err.message));
});

// ---- tokens.js

test('a send signs in once, trades the code, and reuses the token', async () => {
  const [a, b] = await Promise.all([send(loc, undefined, { signIn: true }), send(loc, undefined, { signIn: true })]);
  assert.deepEqual([a, b].map((r) => JSON.parse(r.body).auth), ['Bearer T1', 'Bearer T1']);
  await send(loc);
  assert.equal(signIns.length, 1);
  assert.deepEqual([signIns[0].clientId, signIns[0].scope, signIns[0].redirectUri], ['app 1', 'openid', 'http://localhost:8976/callback']);
  assert.deepEqual(form(requests[0]), { grant_type: 'authorization_code', code: 'c0de', redirect_uri: 'http://localhost:8976/callback', code_verifier: 'v', client_id: 'app 1' });
  assert.deepEqual(cachedTokenValues(), ['T1', 'R1']); // both are kept out of Claude prompts
});

test('client secret: in the body, or a Basic header', async () => {
  src.oauth.clientSecret = 's&t';
  await getToken(src.id, p, { signIn: true });
  assert.equal(form(requests[0]).client_secret, 's&t');
  src.oauth.clientAuth = 'basic';
  await getToken(src.id, p, { signIn: true, force: true, fresh: true });
  assert.equal(requests[1].headers.Authorization, 'Basic ' + Buffer.from('app%201:s%26t').toString('base64'));
  assert.ok(!('client_secret' in form(requests[1])) && !('client_id' in form(requests[1])));
});

test('refresh: used on a 401 and on expiry without signing in; a refused one means signing in again', async () => {
  await getToken(src.id, p, { signIn: true });
  const issue = onFetch;
  onFetch = (r) => (r.url === src.url ? issue(r) : reply({}, r.headers.Authorization === 'Bearer T2' ? 200 : 401));
  const res = await send(loc);
  assert.equal(res.status, 200);
  assert.deepEqual([form(requests[2]).grant_type, form(requests[2]).refresh_token, signIns.length], ['refresh_token', 'R1', 1]);

  onFetch = (r) => (r.url === src.url ? reply({ error: 'invalid_grant', error_description: 'expired' }, 400) : reply({}, 401));
  const bad = await send(loc); // not allowed to open the browser, so the 401 is shown
  assert.equal(bad.status, 401); assert.equal(signIns.length, 1);
  assert.match(bad.warnings.join(), /Sign in to "Auth" first/);

  onFetch = issue;
  await getToken(src.id, p, { force: true, signIn: true });
  assert.equal(signIns.length, 2);
});

test('refresh: offline keeps the refresh token; a response without a new one keeps the old', async () => {
  await getToken(src.id, p, { signIn: true });
  onFetch = () => ({ ok: false, error: 'offline' });
  await assert.rejects(getToken(src.id, p, { force: true, signIn: true }), /offline/);
  onFetch = () => reply({ access_token: 'X', expires_in: 60 });
  assert.equal((await getToken(src.id, p, { force: true })).refreshToken, 'R1');
  assert.equal(signIns.length, 1);
});

test('without signIn nothing opens; missing variables and errors with status 200 are explained', async () => {
  assert.match((await send(loc)).error, /Sign in to "Auth" first/);
  assert.equal(signIns.length, 0);
  onFetch = () => reply({ error: 'bad_verification_code', error_description: 'The code is wrong' });
  await assert.rejects(getToken(src.id, p, { signIn: true }), /bad_verification_code: The code is wrong/);
  src.oauth.clientId = '{{nope}}';
  await assert.rejects(getToken(src.id, p, { signIn: true }), /\{\{nope\}\} not defined/);
});

test('cancelling a send cancels its sign-in, and a new one can start at once; an edited source drops the old result', async () => {
  let finish = [];
  onSignIn = () => new Promise((r) => finish.push(r));
  const first = send(loc, 'send1', { signIn: true });
  await new Promise(setImmediate);
  cancelSend('send1');
  assert.deepEqual(cancelled, [signIns[0].id]);
  const second = getToken(src.id, p, { signIn: true, sendId: 'x' });
  await new Promise(setImmediate);
  assert.equal(signIns.length, 2);
  finish[0]({ ok: false, error: 'Sign-in cancelled', cancelled: true });
  assert.equal((await first).cancelled, true);
  forgetTokens(src.id); // what editing the source does
  finish[1]({ ok: true, code: 'late', verifier: 'v', redirectUri: 'r' });
  await second;
  assert.equal(cachedToken(src.id, p), null);
  cancelSignIn('unknown');
});

test('the client secret is sealed on disk and left out of backups and api-client.json', () => {
  Object.assign(src.oauth, { clientSecret: 'hush', params: [{ k: 'audience', v: 'api', on: true }] });
  const db = structuredClone({ projects: [], tokenSources: DB.tokenSources });
  sealSecrets(db, () => 'x'); assert.deepEqual(db.tokenSources[0].oauth.clientSecret, { $secret: 'x' });
  assert.equal(buildBackup().data.tokenSources[0].oauth.clientSecret, '');
  assert.equal(buildBackup({ includeSecrets: true }).data.tokenSources[0].oauth.clientSecret, 'hush');
  const { config, warnings } = exportConfig(p);
  assert.ok(!JSON.stringify(config).includes('hush')); assert.match(warnings.join(), /client secret was left out/);
  assert.deepEqual(config.tokenSources, [{ name: 'Auth', url: 'https://auth.test/token', tokenPath: 'access_token',
    signIn: { authUrl: 'https://auth.test/authorize', clientId: '{{id}}', scope: 'openid', params: { audience: 'api' } } }]);
  DB.tokenSources = []; applyConfig(config, { project: p });
  assert.deepEqual([DB.tokenSources[0].kind, DB.tokenSources[0].oauth], ['browser', { ...src.oauth, clientSecret: '' }]);
});
