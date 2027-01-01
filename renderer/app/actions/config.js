// Applying api-client.json from a project's code folder (config.js), noticing when it changes, writing a
// project's setup out as api-client.json, and importing just the requests of one.
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, currentProject } from '../store.js';
import { applyConfig, newServers, riskyChanges, linkOperations, exportConfig, configRequestPaths, requestsOnly, summaryText, CONFIG_FILE } from '../config.js';
import { samePath } from '../../shared/paths.js';
import { ensureProjectSpecs, specAnalysis } from '../openapi/registry.js';
import { renderAll } from '../views/index.js';
import { attachSpec } from './specs.js';
import { applyAppearance } from './layout.js';
import { applyAiSetting } from './chat.js';
import { openModal } from '../modal.js';
import { gitlabServersChanged } from './gitlab.js';
import { rallyServerChanged } from './rally.js';
import { loadKept } from '../retention.js';
import { initLocalHistory } from './localhistory.js';
import { validateSchema } from '../openapi/schema.js';
import { esc } from '../../shared/html.js';

// Problems against docs/api-client.schema.json (none if the schema can't be loaded).
async function schemaIssues(cfg) {
  try {
    const { default: schema } = await import('../../../docs/api-client.schema.json', { with: { type: 'json' } });
    return validateSchema(schema, cfg, { root: schema }).map((e) => `${e.path || '(top level)'} ${e.message}`);
  } catch { return []; }
}

const api = window.electronAPI;
// The GitLab and Rally servers there are (main/connections.js): [{ id, kind, url, caFile, proxy }]
// Also reads the limits of automatic cleanup, which the setup has too.
export async function setupServers() { await loadKept().catch(() => {}); return (await Promise.all(['gitlab', 'rally'].map(async (kind) => { try { return await api[kind]('servers'); } catch { return null; } }))).flatMap((r) => r?.servers || []); }
// Keeps, changes and removes servers → what takes it back, except for a removed one's token. Nothing is contacted.
export async function applyServers({ add = [], change = [], remove = [] }) {
  const before = await setupServers(), undo = [], ask = async (kind, op, args) => { const r = await api[kind](op, args); if (!r.ok) throw new Error(`${args.url || 'The server'}: ${r.error}`); return r; };
  for (const x of add) if (x.type === 'rally' && before.some((s) => s.kind === 'rally' && !remove.some((y) => y.id === s.id))) throw new Error('There can be one Rally only: take the other one out');
  for (const s of remove) { await ask(s.kind, 'disconnect', { id: s.id }); undo.push(() => ask(s.kind, 'keep', { url: s.url, caFile: s.caFile, proxy: s.proxy })); }
  for (const { id, ...x } of change) { const s = before.find((y) => y.id === id); await ask(s.kind, 'keep', { id, ...x }); undo.push(() => ask(s.kind, 'keep', { id, caFile: s.caFile, proxy: s.proxy })); }
  for (const x of add) { const { server } = await ask(x.type, 'keep', { url: x.url, caFile: x.caFile, proxy: x.proxy }); undo.push(() => ask(x.type, 'disconnect', { id: server.id })); }
  const told = () => { if (!undo.length) return; gitlabServersChanged(); rallyServerChanged(); };
  told(); return async () => { for (const fn of [...undo].reverse()) await fn(); told(); };
}
// Settings were changed from a text: what has to hear of it does.
export function settingsApplied() { applyAppearance(); applyAiSetting(); initLocalHistory(); }
const fileIn = (folder) => `${folder.replace(/[\\/]+$/, '')}/${CONFIG_FILE}`;
const pathOf = (p) => (p.codeFolder ? fileIn(p.codeFolder) : null);
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h >>> 0); };

// riskyChanges() as a list: what changes, and the old and new value.
const MAX_SHOWN = 2000;
const shown = (s) => (s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN)}\n… (${s.length - MAX_SHOWN} more characters)` : s);
const changesHtml = (list) => `<ul class="config-changes">${list.map((c) => `<li><b>${esc(c.what)} “${esc(c.name)}”</b> · ${esc(c.field)}${c.before ? ' changes' : ' is set'}
  ${c.before ? `<div class="hint">was</div><pre>${esc(shown(c.before))}</pre><div class="hint">now</div>` : ''}<pre>${esc(shown(c.after))}</pre></li>`).join('')}</ul>`;

// cfg: an already-parsed (partial) config, e.g. the requests chosen by config-import-requests; content is then ''.
// force: skip the schema check; confirmed: the user has seen the commands / scripts / TLS settings it changes.
async function apply(p, content, codeFolder, { force = false, confirmed = false, cfg = null } = {}) {
  if (!cfg) try { cfg = JSON.parse(content); } catch (err) { return notify(`${CONFIG_FILE} isn't valid JSON: ${err.message}`, 'error', 9000); }
  const issues = force ? [] : await schemaIssues(cfg);
  if (issues.length) {
    return openModal({ title: `${CONFIG_FILE} has ${issues.length} problem${issues.length === 1 ? '' : 's'}`, ok: 'Apply anyway', cancel: true, wide: true, fields: [],
      hint: 'Checked against docs/api-client.schema.json. Fields the app doesn\'t know are ignored when applying.',
      html: `<ul class="config-issues">${issues.slice(0, 30).map((i) => `<li><code>${esc(i)}</code></li>`).join('')}</ul>`,
      onOk: () => apply(p, content, codeFolder, { force: true, cfg }) });
  }
  // Commands and scripts from the file run on this computer, and scripts see secret variables: show what
  // would change before applying it, however the apply was started.
  let servers = await setupServers();
  const risky = confirmed ? [] : riskyChanges(cfg, { project: p, codeFolder, adoptCodeFolder: !!content, servers });
  if (risky.length) {
    return openModal({ title: `Review ${risky.length} change${risky.length === 1 ? '' : 's'} to commands, scripts, databases or TLS settings`, ok: 'Apply', cancel: true, wide: true, fields: [],
      hint: `Applying ${content ? CONFIG_FILE : 'these requests'} would make these changes. Commands run on your computer, scripts can read your variables (secret ones too) and change where a request goes, and the network settings decide which certificates are trusted. Apply only if you trust whoever last changed the file; its git history shows who that was.`,
      html: changesHtml(risky),
      onOk: () => apply(p, content, codeFolder, { force: true, confirmed: true, cfg }) });
  }
  let res; const fresh = newServers(cfg, servers);
  if (fresh.length) { try { await applyServers({ add: fresh }); } catch (err) { return notify(err.message, 'error', 9000); } servers = await setupServers(); } // first, as alerts name them
  try { res = applyConfig(cfg, { project: p, codeFolder, adoptCodeFolder: !!content, servers }); } catch (err) { return notify(err.message, 'error'); }
  let attached = 0;
  for (const location of res.specs) if (await attachSpec(res.project, { type: /^https?:/i.test(location) ? 'url' : 'file', location })) attached++;
  for (const location of res.docs) await attachSpec({ specs: DB.settings.apiDocs ||= [] }, { type: /^https?:/i.test(location) ? 'url' : 'file', location });
  if (res.links.length) { await ensureProjectSpecs(res.project); res.warnings.push(...linkOperations(res.project, res.links, specAnalysis)); }
  if (res.accounts.length) { const n = await mergeAccounts(res.accounts); if (n) res.summary['test accounts'] = n; }
  if (fresh.length) { res.summary.servers = fresh.length; res.warnings.push(`Enter the token of ${fresh.map((x) => x.url).join(' and ')} on its page`); }
  if (res.settings) settingsApplied();
  if (!res.project) { // it was only about the app
    saveDB(); renderAll(); notify(`Applied ${CONFIG_FILE}: ${summaryText(res.summary)}${res.warnings.length ? ` · ${res.warnings.length} warning(s): ${res.warnings[0]}` : ''}`, res.warnings.length ? 'error' : 'info', 9000); return res;
  }
  if (content) res.project.configHash = hash(content); // (requests imported on their own have no file to remember)
  S.projectId = res.project.id; S.projectOpen[res.project.id] = true;
  saveDB(); renderAll();
  notify(`${content ? `Applied ${CONFIG_FILE} to` : 'Imported into'} ${res.project.name}: ${summaryText(res.summary)}${attached ? `, ${attached} spec(s)` : ''}${res.warnings.length ? ` · ${res.warnings.length} warning(s): ${res.warnings[0]}` : ''}`, res.warnings.length ? 'error' : 'info', 9000);
  return res;
}

// Adds Session-toolbar test accounts that aren't there yet (matched by label + environment); passwords
// are entered in the app (Session → Creds → Edit). → number added
async function mergeAccounts(list) {
  const have = await api.accountsList();
  const key = (a) => `${a.label}\u0000${a.env || ''}`;
  const known = new Set(have.map(key));
  const added = list.filter((a) => !known.has(key(a)));
  if (added.length) await api.accountsSave([...have.map(({ id, env, label, user }) => ({ id, env, label, user })), ...added]);
  return added.length;
}

// Offers to apply the project's api-client.json when it exists and changed since it was last applied. → was it offered
export async function checkConfig(p = currentProject()) {
  const file = p && pathOf(p); if (!file) return false;
  const res = await api.readTextFile(file);
  if (!res.ok || !res.exists || hash(res.content) === p.configHash) return false;
  notify(`${p.name}: ${CONFIG_FILE} ${p.configHash ? 'changed' : 'found'} in the code folder`, 'info', 12000, { label: 'Apply', run: () => configActions['config-apply']() });
  return true;
}

// Offers to import the api-client.json of a folder open in VS Code (the extension) that no project has as its code
// folder yet, into the project it names, or a new one.
export async function checkOpenFolders() {
  for (const folder of await api.openFolders()) {
    if (DB.projects.some((p) => p.codeFolder && samePath(p.codeFolder, folder))) continue;
    const res = await api.readTextFile(fileIn(folder));
    if (!res.ok || !res.exists || DB.projects.some((p) => p.configHash === hash(res.content))) continue; // the last: another copy of the repo
    notify(`${CONFIG_FILE} found in ${folder}`, 'info', 20000, { label: 'Import', run: () => apply(null, res.content, folder) });
    return;
  }
}

export const configActions = {
  async 'config-apply'() {
    const p = currentProject(); if (!p) return notify('Select a project first', 'error');
    const file = pathOf(p); if (!file) return notify('Set the project\'s code folder first (Project settings), or use "Apply a config file…"', 'error', 7000);
    const res = await api.readTextFile(file);
    if (!res.ok) return notify(res.error, 'error');
    if (!res.exists) return notify(`No ${CONFIG_FILE} in ${p.codeFolder} (see docs/CONFIGURING.md for the format)`, 'error', 8000);
    await apply(p, res.content, p.codeFolder);
  },
  async 'config-pick'() {
    const file = await api.openTextFile(); if (!file.ok) { if (!file.canceled) notify(file.error, 'error'); return; }
    const dir = file.filePath.replace(/[\\/][^\\/]*$/, '');
    await apply(currentProject() || null, file.content, dir);
  },
  // The selected project's setup as api-client.json (no secret values), for the repo or a backup.
  'config-export'() {
    const p = currentProject(); if (!p) return notify('Select a project first', 'error');
    openModal({ title: `Export ${p.name} as ${CONFIG_FILE}`, ok: 'Save…', wide: true,
      hint: 'Secret values are never written: secret variables become { "secret": true }, literal tokens and passwords are left out, and so are the cookie jar and certificate passphrases.',
      fields: [{ key: 'extra', label: 'Also include', type: 'checklist', options: [
        { value: 'accounts', label: 'Session test accounts (label, user and environment; no passwords)', checked: true },
        { value: 'settings', label: 'App settings and to-dos (also folders of this computer, such as vaults)' }] }],
      onOk: async (v) => {
        const accounts = v.extra.includes('accounts') ? await api.accountsList() : [];
        const { config, warnings } = exportConfig(p, { accounts, settings: v.extra.includes('settings'), servers: await setupServers() });
        const saved = await api.saveTextFile(p.codeFolder ? `${p.codeFolder.replace(/[\\/]+$/, '')}/${CONFIG_FILE}` : CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
        if (!saved.ok) { if (!saved.canceled) notify(saved.error, 'error'); return; }
        notify(`Saved ${saved.filePath}${warnings.length ? ` · ${warnings.length} note(s): ${warnings[0]}` : ''}`, 'info', 9000);
      } });
  },
  // Pick requests from an api-client.json and add them to the selected project (nothing else is applied).
  async 'config-import-requests'() {
    const p = currentProject(); if (!p) return notify('Select a project first', 'error');
    const file = await api.openTextFile(); if (!file.ok) { if (!file.canceled) notify(file.error, 'error'); return; }
    let cfg;
    try { cfg = JSON.parse(file.content); } catch (err) { return notify(`Not valid JSON: ${err.message}`, 'error'); }
    const paths = configRequestPaths(cfg || {});
    if (!paths.length) return notify('That file has no requests (folders[].requests or requests)', 'error');
    const dir = file.filePath.replace(/[\\/][^\\/]*$/, '');
    openModal({ title: `Import requests into ${p.name}`, ok: 'Import', wide: true,
      hint: 'Matched by folder and name: existing requests are updated, others are added. Token sources the chosen requests use come too.',
      fields: [{ key: 'pick', label: `Requests in ${file.filePath.split(/[\\/]/).pop()}`, type: 'checklist', options: paths.map((x) => ({ value: x, label: x, checked: true })) }],
      onOk: (v) => { if (v.pick.length) apply(p, '', dir, { force: true, cfg: requestsOnly(cfg, v.pick) }); } });
  },
};
