'use strict';
// What the Claude chat (main/chat.js) can be told about: one request and its response, or what the login window captured. Both come as
// sections, which the page shows before anything is sent and the person can leave out; Settings → Privacy (DB.settings.aiPrompt) leaves
// some out for good. Passwords, tokens, API keys and cookies are removed from every section (secrets.js redactText).
const { windows, alive } = require('./windows');
const { recorder } = require('./har');
const { getConsoleLogs } = require('./login');
const { redactHeaders, redactText, secretValues } = require('./secrets');

const LEVEL_NAMES = { 0: 'verbose', 1: 'info', 2: 'warning', 3: 'error' };
const has = (opts, section) => opts[section] !== false;

// Every secret the app knows of: saved auth / cookies / passphrases / secret variables (db.json), test
// account passwords and TOTP secrets (accounts.json), plus `extra` (e.g. the renderer's cached tokens).
async function knownSecrets(extra = []) {
  const out = [...extra];
  try { out.push(...secretValues((await require('./storage').load())?.db)); } catch { /* no data yet */ }
  try { out.push(...require('./aws').heldSecrets()); } catch { /* none */ }
  try { for (const a of await require('./accounts').load()) out.push(a.pass, a.totp); } catch { /* no accounts */ }
  return out;
}

// → [{ key, text }], cleaned. key: the option that leaves it out. opts: DB.settings.aiPrompt ({ [section]: false }) plus `known` (secret values to remove).
const clean = (sections, opts) => sections.filter((s) => has(opts, s.key) && s.text).map(({ key, text }) => ({ key, text: redactText(text, opts.known) }));

function captureSections({ url, html, consoleLogs, entries }, opts = {}) {
  const calls = entries.map((e) => {
    const res = e.response || {};
    return [`${e.request.method} ${e.request.url}`, `  Status: ${res.status || '?'} | Time: ${e.time}ms`,
      ...(has(opts, 'networkBodies') && res.content?.text ? [`  Response: ${res.content.text.slice(0, 4000)}`] : [])].join('\n');
  });
  return clean([
    { key: 'page', text: `URL: ${url}\n\n${html}` },
    { key: 'console', text: consoleLogs.map((l) => `[${LEVEL_NAMES[l.level] || l.level}] ${l.message} (${l.sourceId}:${l.line})`).join('\n') || '(no console logs captured)' },
    { key: 'network', text: calls.join('\n\n') || '(no network requests captured)' },
  ], opts);
}

// context (all optional): { timing, validation: { op, request, response }, warnings, logs: [{ name, lines }],
//   lastGood: { status, at, body, headers }, commits: [string] }
function exchangeSections(requestData, responseData, context = {}, opts = {}) {
  const MAX_BODY = 8000;
  const trunc = (s) => (s && s.length > MAX_BODY ? s.slice(0, MAX_BODY) + '\n…(truncated)' : s || '');
  // An API key can be sent under any header's name, so the request says which.
  const key = requestData?.auth?.type === 'apikey' && requestData.auth.in === 'header' ? [requestData.auth.name] : [];
  const fmtH = (obj) => Object.entries(redactHeaders(obj || {}, key)).map(([k, v]) => `${k}: ${v}`).join('\n');
  const issues = (list) => (list || []).map((i) => `- [${i.level}] ${i.where}: ${i.message}`).join('\n');
  const v = context.validation, t = context.timing, res = responseData;
  return clean([
    { key: 'request', text: requestData && `${requestData.method} ${requestData.url}\n${fmtH(requestData.headers)}` },
    { key: 'requestBody', text: trunc(requestData?.body) },
    { key: 'response', text: res.error ? `No response: ${res.error}` : `HTTP ${res.status} ${res.statusText || ''}\n${fmtH(res.headers)}` },
    { key: 'responseBody', text: trunc(res.body) },
    { key: 'logs', text: context.logs?.some((g) => g.lines.length) ? context.logs.filter((g) => g.lines.length).map((g) => `# ${g.name}\n${g.lines.map((l) => l.text).join('\n')}`).join('\n').slice(0, 20000) : '' },
    { key: 'spec', text: v?.op ? [`Operation: ${v.op}`, issues(v.request) ? `Request issues:\n${issues(v.request)}` : 'Request matches the spec.', issues(v.response) ? `Response issues:\n${issues(v.response)}` : 'Response matches the spec.'].join('\n') : '' },
    { key: 'warnings', text: (context.warnings || []).map((w) => `- ${w}`).join('\n') },
    { key: 'timing', text: t ? `Milliseconds: dns ${t.dns}, tcp ${t.tcp}, tls ${t.tls}, request ${t.request}, waiting ${t.wait}, download ${t.download}, total ${t.total}${t.redirects?.length ? `, ${t.redirects.length} redirect(s)` : ''}` : '' },
    { key: 'lastGood', text: context.lastGood ? `${context.lastGood.at}, HTTP ${context.lastGood.status}\n${trunc(context.lastGood.body)}` : '' },
    { key: 'commits', text: (context.commits || []).map((c) => `- ${c}`).join('\n') },
  ], opts);
}

// Body HTML of the login page without scripts, capped at 40k chars.
async function captureLoginDom(win) {
  if (!win) return '(login window not open)';
  try {
    return await win.webContents.executeJavaScript(`
      (function() {
        const raw = document.body ? document.body.innerHTML : '';
        const clean = raw.replace(/<script[\\s\\S]*?<\\/script>/gi, '');
        return clean.length > 40000 ? clean.slice(0, 40000) + '…(truncated)' : clean;
      })()
    `);
  } catch (err) {
    return '(failed to capture: ' + err.message + ')';
  }
}

function register(ipcMain) {
  // secrets: values only the page holds (cached tokens), removed as well.
  ipcMain.handle('claude-sections', async (_e, { requestData, responseData, context, options, secrets }) => {
    try { return { ok: true, sections: exchangeSections(requestData, responseData, context || {}, { ...options, known: await knownSecrets(secrets || []) }) }; } catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('investigate-browser', async (_e, { options, secrets } = {}) => {
    const win = alive(windows.login);
    const capture = { url: win ? win.webContents.getURL() : '(none)', html: await captureLoginDom(win), consoleLogs: getConsoleLogs(), entries: recorder.entries };
    return { ok: true, sections: captureSections(capture, { ...options, known: await knownSecrets(secrets || []) }) };
  });
}

module.exports = { captureSections, exchangeSections, knownSecrets, register };
