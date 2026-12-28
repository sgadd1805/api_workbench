// Project Commands' actions (views/commands.js, projectcommands.js). Everything here comes from files in a repository, so it only
// ever runs, or asks a service for something, on a click.
import { copyText } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { DB, S, saveDB, currentProject, currentPlace, GENERAL, allRequests, newReq, addRequest, viewOpen } from '../store.js';
import { activeVars, resolve } from '../vars.js';
import { onePath, baseName } from '../files.js';
import { changeEntry, entryFrom } from '../commandfile.js';
import { FILE_OF, foldersNow, take, grouped, entryAt, docSources, sqlOf, curlFor, endpointUrl, requestFrom, headerLines, headersFrom, secretIn } from '../projectcommands.js';
import { renderAll, renderSideView } from '../views/index.js';
import { renderCommandList, groupKeys, operationAt } from '../views/commands.js';
import { runIn } from '../terminal.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { openReq, withRequestProject } from './core.js';
import { openPanel } from './panel.js';
import { openFile } from './files.js';
import { readDoc, requestOf, copyCurl, askAddress, showOperation } from './swagger.js';
import { mavenActions } from './maven.js';
import { runQuery } from './database.js';

const C = S.commands, api = window.electronAPI;

let asked = 0;
export async function loadCommands() {
  const mine = ++asked;
  if (!currentProject()) { const here = await api.openFolders(); if (mine !== asked) return; C.here = here; }
  const folders = foldersNow(), key = folders.join('\n');
  if (C.key !== key) Object.assign(C, { key, loaded: false, error: '', files: [], services: [], problems: [], more: false, unread: new Map() });
  if (!folders.length) return renderCommandList();
  const r = await api.projectCommands(folders); if (mine !== asked) return;
  if (r.ok) Object.assign(C, take(r, folders), { loaded: true, more: r.more, error: '' }); else C.error = r.error;
  // Entries are known by their place in the file: one that was open stays so only while it's the same one.
  for (const k of [...C.open.keys()]) if (!operationAt(k)) { const at = entryAt(k); if (!at || at.entry.name !== C.open.get(k)) C.open.delete(k); }
  renderCommandList();
}
// Another project was chosen: its own commands.
export function followCommands() { if (viewOpen('commands') && C.key !== foldersNow().join('\n')) loadCommands(); }
export function initCommands() {
  api.onProjectCommands(() => { if (viewOpen('commands')) loadCommands(); });
  // A file that wasn't there before, or a service's settings.
  api.onFileIndex((m) => { if (viewOpen('commands') && m.event === 'changed' && (m.paths || []).some((p) => /(^|\/)(\.vscode\/[^/]+\.json|application\.(properties|ya?ml))$/.test(p))) loadCommands(); });
  if (viewOpen('commands')) loadCommands();
}

// ---- doing something with an entry
async function run({ file, entry }) {
  copyText(entry.command);
  await openPanel('terminal');
  runIn({ name: `Commands: ${file.project}`, cwd: file.dir, shell: entry.shell, command: entry.command });
}
function query({ entry }) {
  const q = sqlOf(entry.command); if (q.why) return notify(`"${entry.name}" can't run here: ${q.why}`, 'error', 7000);
  return runQuery({ name: entry.name, sql: q.sql, writtenFor: q.database });
}
const request = ({ entry }) => withRequestProject((p) => requestIn(p, entry));
function requestIn(p, entry) {
  const fields = requestFrom(entry), had = allRequests(p).find((r) => r.method === fields.method && r.url === fields.url && r.name === fields.name);
  const r = had || addRequest(p, null, newReq(fields));
  saveDB(); openReq(r.id);
  const needs = [fields.url.includes('{{baseUrl}}') && !activeVars(p).baseUrl && 'baseUrl', fields.headers.some((h) => h.v.includes('{{AUTH_TOKEN}}')) && !activeVars(p).AUTH_TOKEN && 'AUTH_TOKEN'].filter(Boolean);
  notify(had ? 'Opened the request this project already has for it' : `Made a request in ${p.name}.${needs.length ? ` Set ${needs.join(' and ')} in its environment.` : ''}${entry.scope ? ` It needs a token with the scope ${entry.scope}.` : ''}`, 'info', 8000);
}
const textOf = ({ file, entry }) => (file.kind === 'endpoints'
  ? curlFor({ method: entry.method, url: resolve(endpointUrl(entry), activeVars(currentProject())), headers: entry.headers, body: entry.payload, token: !!entry.scope }) : entry.command);
function copy(at) { copyText(textOf(at)); notify(at.file.kind === 'endpoints' ? 'Copied as curl. It reads the token from $AUTH_TOKEN.' : 'Copied'); }

// ---- the API documents of the running services
// Asks every service found for its document, or the address entered by hand. Only on a click.
async function refresh() {
  const from = docSources(); if (C.reading) return;
  if (!from.length) return askDocs();
  C.reading = true; C.unread = new Map(); renderSideView();
  const unread = C.unread;
  try { await Promise.all(from.map(({ location }) => readDoc({ type: 'url', location }, (why) => unread.set(location, why)))); } finally { C.reading = false; renderSideView(); }
}
function askDocs() {
  const p = currentPlace();
  askAddress((location) => { p.docsUrl = location; saveDB(); refresh(); });
}

// The folder whose .vscode files are listed: the project's code folder, or one for when no project is chosen.
async function chooseFolder() {
  const p = currentPlace(), folder = await api.pickFolder(); if (!folder) return;
  p.codeFolder = onePath(folder); saveDB(); renderAll(); loadCommands();
}

// ---- changing a file
// Writes one change, unless the file is no longer the one that was read.
async function change(path, seen, edit, done) {
  const fail = (text) => { notify(text, 'error', 8000); loadCommands(); };
  try {
    if (!seen) { const r = await api.projectFile('create', { path }); if (r.ok === false) return fail(`Nothing was written: ${r.error}`); }
    const now = await api.projectFile('read', { path });
    if (now.ok === false || now.text == null || now.readOnly) return fail(`Nothing was written: ${now.error || now.cannot || now.readOnly}`);
    const stale = 'The file changed on disk in the meantime, so nothing was written. The list is up to date again: please try once more.';
    if (seen && (now.mtimeMs !== seen.mtimeMs || now.size !== seen.size)) return fail(stale);
    const r = await api.projectFile('write', { path, text: edit(now.text), bom: now.bom, seen: { mtimeMs: now.mtimeMs, size: now.size } });
    if (r.ok === false) return fail(`Nothing was written: ${r.error}`);
    if (r.changed) return fail(stale);
    notify(done); await loadCommands();
  } catch (err) { fail(`Nothing was written: ${err.message}`); }
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
// at: the entry to edit, or null for a new one. again: what was typed, when the form comes back with a remark.
function form(at, again = null, remark = '') {
  const kind = at?.file.kind || C.tab, e = again || at?.entry || {}, ends = kind === 'endpoints', name = FILE_OF[kind];
  // A new entry goes to a file of this kind, or makes one in a project that has another kind, or in the project's own folder.
  const known = new Map(C.files.map((f) => [f.dir, f])), own = foldersNow(), dirs = [...new Set([...C.files.map((f) => f.dir), ...own])];
  const fileIn = (dir) => C.files.find((f) => f.kind === kind && f.dir === dir) || null;
  const cats = [...new Set(C.files.filter((f) => f.kind === kind).flatMap((f) => f.entries.map((x) => x.category)))];
  if (!at && !dirs.length) return chooseFolder();
  openModal({ title: at ? `Edit ${at.entry.name}` : `Add ${ends ? 'an endpoint' : kind === 'sql' ? 'a query' : 'a command'}`, ok: 'Save', wide: true,
    hint: remark || (at ? `Saves to ${at.file.path}` : `Saves to .vscode/${name}, which can be shared through Git.`),
    fields: [...(!at && dirs.length > 1 ? [{ key: 'dir', label: 'Project', type: 'select', value: e.dir || dirs[0], options: dirs.map((d) => ({ value: d, label: `${known.get(d)?.project || baseName(d)}${known.get(d)?.where ? ` (${known.get(d).where})` : ''}` })) }] : []),
      { key: 'name', label: 'Name', value: e.name },
      ...(ends ? [{ key: 'method', label: 'Method', type: 'select', options: METHODS.includes(e.method || 'GET') ? METHODS : [e.method, ...METHODS], value: e.method || 'GET' }, { key: 'url', label: 'URL, or a path after {{baseUrl}}', value: e.url }]
        : [{ key: 'command', label: kind === 'sql' ? 'Query, or a psql -c "…" command' : 'Command', type: 'textarea', value: e.command }]),
      { key: 'description', label: 'Description (optional)', value: e.description },
      { key: 'category', label: 'Category (optional; type a new one or pick)', value: e.category === 'Other' && !at?.entry.raw.category ? '' : e.category, suggest: cats },
      ...(ends ? [{ key: 'scope', label: 'OAuth scope (optional)', value: e.scope }, { key: 'headers', label: 'Headers, one per line (optional). Write tokens as $AUTH_TOKEN.', type: 'textarea', value: typeof e.headers === 'string' ? e.headers : headerLines(e.headers) }, { key: 'payload', label: 'Body (optional)', type: 'textarea', value: e.payload }]
        : [{ key: 'shell', label: 'Shell (optional), e.g. bash or pwsh', value: e.shell }])],
    onOk: (v) => {
      const back = (text) => form(at, v, text), must = ends ? 'url' : 'command';
      if (!v.name.trim() || !v[must].trim()) return back(`Fill in the name and the ${ends ? 'URL' : kind === 'sql' ? 'query' : 'command'}.`);
      const values = { name: v.name.trim(), description: v.description.trim(), category: v.category.trim() };
      if (ends) {
        const headers = headersFrom(v.headers), secret = secretIn(headers);
        if (secret) return back(`${secret} holds a value written out in full. This file can end up in Git, so write it as $AUTH_TOKEN or another $VARIABLE.`);
        // A body written as JSON in the file, not as text, stays JSON.
        let payload = v.payload; const was = at?.entry.raw.payload; if (was && typeof was === 'object') try { payload = JSON.parse(v.payload); } catch { /* text then */ }
        Object.assign(values, { url: v.url.trim(), method: v.method === 'GET' && !at?.entry.raw.method ? '' : v.method, scope: v.scope.trim(), headers, payload });
      } else Object.assign(values, { command: v.command.trim(), shell: v.shell.trim() });
      const entry = entryFrom(at?.entry.raw || {}, values);
      if (at) return change(at.file.path, at.file.seen, (text) => changeEntry(text, at.entry.index, entry), `Saved ${entry.name}`);
      const dir = v.dir || dirs[0], file = fileIn(dir), path = file?.path || onePath(joinPath(dir, `.vscode/${name}`)), broken = C.problems.find((p) => p.dir === dir && p.kind === kind);
      if (!file && broken) return notify(`${name} in ${broken.project} has to be put right first: ${broken.why}`, 'error', 8000);
      C.unfolded.add(`${path}\n${values.category || 'Other'}`); C.shut.delete(path); // so the new entry is in sight
      return change(path, file?.seen || null, (text) => changeEntry(text, null, entry), `Added ${entry.name}`);
    } });
}
function remove(at) {
  openModal({ title: `Delete ${at.entry.name}?`, ok: 'Delete', cancel: true, fields: [], hint: `Takes it out of ${at.file.path}. The rest of the file stays as it is.`,
    onOk: () => change(at.file.path, at.file.seen, (text) => changeEntry(text, at.entry.index, null), `Deleted ${at.entry.name}`) });
}

function entryMenu(key, where) {
  const at = entryAt(key); if (!at) return;
  const { kind } = at.file, why = kind === 'sql' && sqlOf(at.entry.command).why;
  openMenu([{ head: at.entry.name },
    ...(kind === 'commands' ? [{ label: 'Run', hint: `in ${at.file.project}`, run: () => run(at) }] : kind === 'sql' ? [{ label: 'Run read-only', disabled: !!why, run: () => query(at) }] : [{ label: 'Open as request', run: () => request(at) }]),
    { label: kind === 'endpoints' ? 'Copy as curl' : 'Copy', run: () => copy(at) }, { sep: true },
    { label: 'Edit…', run: () => form(at) }, { label: 'Delete…', danger: true, run: () => remove(at) }, { sep: true }, { label: `Open ${FILE_OF[kind]}`, run: () => openFile(onePath(at.file.path), { keep: true }) }], where);
}

function showAll() { DB.settings.commandsAll = !DB.settings.commandsAll; saveDB(); loadCommands(); renderSideView(); }
const withEntry = (fn) => (d) => { const at = entryAt(d.key); if (at) return fn(at); };
const withOperation = (fn) => (d) => { const at = operationAt(d.key); if (at) return fn(at.op.key, at.meta); };
const turn = (set, key) => { if (set.has(key)) set.delete(key); else set.add(key); renderCommandList(); };
export const commandActions = {
  'cmd-tab'(d) { C.tab = d.tab; renderSideView(); },
  'cmd-open'(d) { if (C.open.has(d.key)) C.open.delete(d.key); else C.open.set(d.key, entryAt(d.key)?.entry.name); renderCommandList(); document.querySelector(`.cmd-row[data-key="${CSS.escape(d.key)}"]`)?.focus({ preventScroll: true }); },
  'cmd-fold'(d) { turn(C.shut, d.key); },
  'cmd-group'(d) { turn(C.unfolded, d.key); },
  'cmd-run': withEntry(run), 'cmd-query': withEntry(query), 'cmd-request': withEntry(request), 'cmd-copy': withEntry(copy),
  'cmd-add'() { form(null); },
  'cmd-open-file'(d) { openFile(onePath(d.path), { keep: true }); },
  'cmd-refresh'() { return refresh(); },
  'cmd-op-request': withOperation(requestOf), 'cmd-op-curl': withOperation(copyCurl), 'cmd-op-show': withOperation(showOperation),
  'cmd-more'(_d, el) {
    const groups = groupKeys(), p = currentPlace(), files = grouped(C.tab).map((f) => f.path);
    openMenu([...(C.tab === 'endpoints' ? [{ label: 'Add an endpoint…', run: () => form(null) }, { sep: true }] : []),
      ...(C.tab === 'swagger' ? [{ label: 'Read from an address…', run: askDocs }, ...(p.docsUrl ? [{ label: 'Forget the address', hint: p.docsUrl, run: () => { delete p.docsUrl; saveDB(); renderCommandList(); } }] : []), { sep: true }] : []),
      ...(p.id === GENERAL ? [{ label: p.codeFolder ? 'Choose another folder…' : 'Choose a folder…', hint: p.codeFolder, run: chooseFolder }, ...(p.codeFolder ? [{ label: 'Forget the folder', run: () => { p.codeFolder = ''; saveDB(); renderAll(); loadCommands(); } }] : []), { sep: true }] : []),
      ...(C.tab === 'commands' ? [{ label: 'Maven settings.xml…', hint: DB.settings.mavenSettings || 'Maven\'s own', run: mavenActions['maven-browse'] }, ...(DB.settings.mavenSettings ? [{ label: 'Use Maven\'s own settings.xml', run: mavenActions['maven-clear'] }] : []), { sep: true }] : []),
      { label: 'Look again', run: () => loadCommands() }, { label: 'Open all groups', disabled: !groups.length, run: () => { for (const k of groups) C.unfolded.add(k); for (const f of files) C.shut.delete(f); renderCommandList(); } },
      { label: 'Close all groups', disabled: !groups.some((k) => C.unfolded.has(k)), run: () => { for (const k of groups) C.unfolded.delete(k); renderCommandList(); } }, { sep: true },
      { label: `${DB.settings.commandsAll ? '✓ ' : ''}Show every project in this app`, run: showAll }], el);
  },
  'cmd-folder': chooseFolder, 'cmd-all': showAll,
};
export function onCommandsInput(el) { if (el.id !== 'cmd-filter') return false; C.filter = el.value; renderCommandList(); return true; }
export function wireCommands() {
  document.getElementById('other-view').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.cmd-item[data-key]'); if (!row || e.target.closest('pre') && String(getSelection())) return;
    e.preventDefault(); entryMenu(row.dataset.key, { x: e.clientX, y: e.clientY });
  });
}
