'use strict';
// OAuth 2.0 browser sign-in (authorization code with PKCE; RFC 7636, RFC 8252): opens the sign-in page and
// waits for the redirect that carries the code. renderer/app/tokens.js trades the code for tokens.
//   - An http redirect address on this computer (localhost, 127.0.0.1, [::1]): the page opens in the
//     default browser and a server listening on that address only, for this one sign-in, gets the redirect.
//     Without a port, any free one is used.
//   - Any other redirect address: the page opens in a window of the app, which stops at the redirect
//     before it's loaded.
// Electron is only required when a sign-in runs, so the rest is testable in plain Node.
const crypto = require('crypto');
const http = require('http');

const TIMEOUT_MS = 5 * 60 * 1000;
const active = new Map(); // sign-in id → cancel()

const LOOPBACK = { localhost: ['127.0.0.1', '::1'], '127.0.0.1': ['127.0.0.1'], '[::1]': ['::1'] };
const isLoopback = (url) => url.protocol === 'http:' && !!LOOPBACK[url.hostname];

const random = () => crypto.randomBytes(32).toString('base64url');
const challengeOf = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');

function parseUrl(text, what) {
  try { return new URL(text); } catch { throw new Error(`The ${what} isn't a full URL${text ? `: ${text}` : ''}`); }
}

// The sign-in page's address. Extra parameters can't replace the ones the flow depends on.
function authorizeUrl({ authUrl, clientId, scope, params = [] }, { redirectUri, state, challenge }) {
  const url = parseUrl(authUrl, 'sign-in URL');
  if (!/^https?:$/.test(url.protocol)) throw new Error('The sign-in URL must start with https:// or http://');
  for (const [k, v] of params) url.searchParams.set(k, v);
  const flow = { response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256' };
  if (scope) url.searchParams.set('scope', scope);
  for (const [k, v] of Object.entries(flow)) url.searchParams.set(k, v);
  return url.href;
}

// What a redirect says: { code } | { error } | null when it isn't the answer to this sign-in.
function readRedirect(url, state) {
  const q = url.searchParams, error = q.get('error');
  // Some servers leave the state out of errors.
  if (error && [state, null].includes(q.get('state'))) return { error: `The sign-in was refused: ${q.get('error_description') || error}` };
  return q.get('code') && q.get('state') === state ? { code: q.get('code') } : null;
}

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 1em"><h1 style="font-size:1.4em">${title}</h1><p>${text}</p>`;

function answer(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", Connection: 'close' });
  res.end(html);
}

const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen({ port, host, exclusive: true }, () => { server.off('error', reject); resolve(server.address().port); });
});

// Listens on every address the redirect's host stands for: a browser may try either one for "localhost",
// and another program on the second would be handed the code. → { redirectUri, close }
async function listenForRedirect(redirect, onRequest) {
  const servers = [];
  const close = () => servers.forEach((s) => s.close());
  let port = Number(redirect.port) || 0;
  try {
    for (const host of LOOPBACK[redirect.hostname]) {
      const server = http.createServer(onRequest);
      try { port = await listen(server, port, host); servers.push(server); } catch (err) {
        if (servers.length && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(err.code)) continue; // no IPv6 here
        throw err.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use by another program, so the sign-in can't come back to ${redirect.href}`) : err;
      }
    }
  } catch (err) { close(); throw err; }
  // Built from the text rather than the URL, which would add a slash the server might not have registered.
  const redirectUri = redirect.port ? redirect.text : redirect.text.replace(redirect.host, `${redirect.hostname}:${port}`);
  return { redirectUri, close };
}

const place = (url) => `${url.protocol}//${url.host}${url.pathname.replace(/\/$/, '')}`;

// opts: { id, authUrl, clientId, scope, redirectUri, params: [[name, value]] }
// ui: { openBrowser(url), openWindow(url, { onUrl(url) → true to stop there, onClosed }) → close(), focus() }
// → { code, verifier, redirectUri: the one sent, to repeat in the token request }
async function signIn(opts, ui, timeoutMs = TIMEOUT_MS) {
  const text = String(opts.redirectUri || '').trim();
  const redirect = Object.assign(parseUrl(text, 'redirect URL'), { text });
  const verifier = random(), state = random(), challenge = challengeOf(verifier);
  let settle, stop = () => {}, over = false;
  const done = new Promise((resolve) => { settle = resolve; });
  done.then(() => { over = true; });
  const cancel = (error = 'Sign-in cancelled') => settle({ error, cancelled: true });
  if (opts.id) active.set(opts.id, cancel);
  const timer = setTimeout(() => settle({ error: `Nobody signed in within ${Math.round(timeoutMs / 60000)} minutes` }), timeoutMs);
  try {
    let redirectUri = text;
    if (isLoopback(redirect)) {
      const server = await listenForRedirect(redirect, (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        const result = req.method === 'GET' && url.pathname === redirect.pathname && readRedirect(url, state);
        if (!result) return answer(res, 404, page('Nothing here', 'This address is only used while signing in to API Workbench.'));
        if (result.error) answer(res, 200, page('Sign-in failed', 'Go back to API Workbench to see why. You can close this tab.'));
        else answer(res, 200, page('You’re signed in', 'Go back to API Workbench. You can close this tab.'));
        settle(result);
      });
      stop = server.close;
      redirectUri = server.redirectUri;
      const url = authorizeUrl(opts, { redirectUri, state, challenge });
      if (!over) await ui.openBrowser(url);
    } else {
      const url = authorizeUrl(opts, { redirectUri, state, challenge });
      stop = ui.openWindow(url, {
        onUrl(to) {
          let u; try { u = new URL(to); } catch { return false; }
          if (place(u) !== place(redirect)) return false;
          settle(readRedirect(u, state) || { error: 'The sign-in came back without a code for this request' });
          return true;
        },
        onClosed: () => cancel('The sign-in window was closed'),
      });
    }
    const result = await done;
    if (!result.code) throw Object.assign(new Error(result.error), { cancelled: !!result.cancelled });
    ui.focus();
    return { code: result.code, verifier, redirectUri };
  } finally {
    clearTimeout(timer);
    stop();
    active.delete(opts.id);
  }
}

const cancel = (id) => { active.get(id)?.(); };

// ---- Electron

function openWindow(url, { onUrl, onClosed }) {
  const { BrowserWindow } = require('electron');
  const { webPreferences } = require('./security');
  const { windows, alive } = require('./windows');
  alive(windows.signIn)?.close(); // one sign-in window at a time
  const win = new BrowserWindow({ width: 560, height: 760, title: 'Sign in', webPreferences: webPreferences() }); // no preload: real sites get no app API
  windows.signIn = win;
  const watch = (wc) => {
    for (const event of ['will-redirect', 'will-navigate']) wc.on(event, (e) => { if (e.isMainFrame && onUrl(e.url)) e.preventDefault(); });
  };
  watch(win.webContents);
  win.webContents.on('did-create-window', (child) => watch(child.webContents)); // a provider's pop-up
  win.on('closed', () => { if (windows.signIn === win) windows.signIn = null; onClosed(); });
  win.loadURL(url).catch(() => {}); // also rejects when a redirect is stopped; a real failure shows its error page
  return () => { if (!win.isDestroyed()) win.destroy(); };
}

const electronUi = {
  openBrowser: (url) => require('electron').shell.openExternal(url),
  openWindow,
  focus() {
    const { windows, alive } = require('./windows');
    const win = alive(windows.main); if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  },
};

function register(ipcMain) {
  ipcMain.handle('oauth-sign-in', async (_e, opts) => {
    try { return { ok: true, ...(await signIn(opts, electronUi)) }; } catch (err) { return { ok: false, error: err.message, cancelled: !!err.cancelled }; }
  });
  ipcMain.handle('oauth-cancel', (_e, id) => cancel(id));
}

module.exports = { signIn, cancel, authorizeUrl, challengeOf, register };
