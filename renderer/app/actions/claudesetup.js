// The Claude Code setup page's actions (views/claudesetup.js). main/claudesetup.js reads and writes the files; each change is
// followed by a fresh read. What is typed stays in C.draft (an item) or C.form (a new one) until it's saved.
import { $, esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB, S, currentPlace, uid, viewOpen } from '../store.js';
import { chatOn, wayName } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { ONE, EVENTS, RULES, setupFolder, placeName, shortPath, whenOf, itemsOf, picked, splitArgs, joinArgs, withSecrets, masked, commandOf, draftOf, newForm, isDirty, creates } from '../claudesetup.js';
import { showing } from '../groups.js';
import { openModal } from '../modal.js';
import { renderPage, renderSideView, pageEl } from '../views/index.js';
import { keepingPlace } from '../views/keep.js';
import { openSetup } from './chat.js';
import { setPage } from './core.js';
import { openFile } from './files.js';
import { showView } from './panel.js';

const C = S.claudeSetup;
const call = (op, args = {}) => window.electronAPI.claudeSetup(op, { folder: setupFolder(), ...args });
function draw() { const el = pageEl('claudesetup'); if (el) keepingPlace(el, () => renderPage('claudesetup')); else renderSideView(); }

// ---- reading
let turn = 0, was = '';
export async function readSetup() {
  const mine = ++turn; C.asked = setupFolder(); C.here = (await window.electronAPI.openFolders().catch(() => null)) || C.here; if (mine !== turn) return;
  const folder = C.asked = setupFolder(), r = await call('read').catch((err) => ({ ok: false, error: err.message })); if (mine !== turn) return;
  if (!r.ok) { C.error = r.error; if (C.data?.folder !== folder) C.data = null; was = ''; draw(); return; }
  const now = JSON.stringify(r); if (now === was && C.data && !C.error) return;
  was = now; C.error = ''; C.data = r;
  const x = picked(); if (!x) { C.at = ''; C.draft = null; } else if (!C.draft || C.draft.id !== x.id || !C.draft.changed) C.draft = draftOf(x);
  draw();
}
const other = async () => { C.at = ''; C.draft = null; C.form = null; C.extras = {}; C.data = null; was = ''; draw(); await readSetup(); };
// Asks before something typed is lost.
function leaving(then) {
  if (!isDirty()) return then();
  return openModal({ title: 'Leave without saving?', ok: 'Leave', cancel: true, hint: 'What you changed here isn\'t saved yet.', fields: [], onOk: () => { C.draft = null; C.form = null; then(); } });
}
async function change(op, args, said, { undo = true } = {}) {
  const r = await call(op, args).catch((err) => ({ ok: false, error: err.message }));
  if (!r.ok) { const stale = /changed meanwhile/.test(r.error); notify(r.error, 'error', 9000, stale ? { label: 'Show the new version', run: () => { C.draft = null; was = ''; readSetup(); } } : null); await readSetup(); draw(); return null; }
  notify(said, 'info', undo && r.undo ? 9000 : 4000, undo && r.undo ? { label: 'Undo', run: () => change('undo', { undo: r.undo }, 'Undone') } : null);
  await readSetup(); return r;
}
function pick(id) {
  C.at = id; const x = picked(); C.draft = x ? draftOf(x) : null; draw(); $('cs-detail')?.scrollIntoView?.({ block: 'nearest' });
  if (x && C.kind === 'skills' && !C.extras[id]) call('extras', { id }).then((r) => { if (r.ok) { C.extras[id] = r.files; if (C.at === id && r.files.length) draw(); } });
}
const find = (id) => itemsOf(C.kind).find((x) => x.id === id);
const now = () => (C.form || C.draft)?.values;
function touched() {
  const f = C.form || C.draft, first = !f.changed; f.changed = true;
  if (first && !C.form) { const b = pageEl('claudesetup')?.querySelector('[data-action="ccsetup-save"]'); if (b) b.disabled = false; }
}
const values = (v) => (C.kind === 'servers' ? { ...v, args: splitArgs(v.args) } : v);
const pre = (text) => `<pre class="cs-command">${esc(text)}</pre>`;
const pairsText = (all) => (all.length ? `\n${all.map((x) => `${x.name}=${masked(x.value)}`).join('\n')}` : '');
const runs = (s) => `${s.type === 'stdio' ? '<p>Claude Code will run this on this computer:</p>' : '<p>Claude Code will connect to this address, and send it what it asks its tools:</p>'}${pre(commandOf(s) + pairsText(s.type === 'stdio' ? s.env : s.headers))}`;
const oneOf = () => ONE[C.kind].replace(/^./, (c) => c.toUpperCase());

function approve(x) { openModal({ title: `Approve ${x.name}?`, ok: 'Approve', cancel: true, html: runs(x), hint: `It comes from ${x.scope === 'project' ? 'the project\'s .mcp.json, which others can change' : 'a plugin'}.`, fields: [], onOk: () => change('state', { kind: 'servers', id: x.id, value: 'on' }, `${x.name} is approved for this project`) }); }

function hookForm(h) {
  const known = h && !EVENTS.some(([e]) => e === h.event) ? [{ value: h.event, label: h.event }] : [];
  openModal({ title: h ? 'Change the hook' : 'Add a hook', ok: h ? 'Save' : 'Add', wide: true, hint: 'Claude Code runs this command on this computer by itself, with your rights. Look at the whole command before you go on.',
    fields: [...(h ? [] : [{ key: 'scope', label: 'Where', type: 'radio', value: 'user', options: [{ value: 'user', label: 'Yours, in every project' }, ...(setupFolder() ? [{ value: 'local', label: `${placeName()}, only you` }, { value: 'project', label: `${placeName()}, shared with the team` }] : [])] }]),
      { key: 'event', label: 'When', type: 'select', value: h?.event || 'PostToolUse', options: [...EVENTS.map(([value, label]) => ({ value, label: `${label} (${value})` })), ...known] },
      { key: 'matcher', label: 'Only for (empty for all)', value: h?.matcher || '', placeholder: 'Edit|Write', hint: 'The names of tools with | between them, or of the subagent or kind.', when: (get) => !!(EVENTS.find(([e]) => e === get('event')) || [0, 0, 'x'])[2] },
      { key: 'command', label: 'Command', type: 'textarea', value: h?.command || '' }, { key: 'timeout', label: 'Stop it after (seconds, empty for Claude Code\'s own limit)', type: 'number', value: h?.timeout || '' }],
    onOk: async (v) => { const has = (EVENTS.find(([e]) => e === v.event) || [0, 0, 'x'])[2], r = await change('saveHook', { id: h?.id || '', scope: v.scope || '', event: v.event, matcher: has ? v.matcher : '', command: v.command, timeout: v.timeout }, h ? 'Hook saved' : 'Hook added. Sessions that are open may need a restart to run it.'); if (!r) hookForm({ ...h, ...v }); } });
}

// ---- a new one, with Claude's help
function askClaude() {
  if (!chatOn()) return openSetup();
  const f = C.form, what = ONE[f.kind];
  return openModal({ title: `What should the ${what} do?`, ok: 'Write it', hint: `What you write here, and what the form holds, goes to Claude (${wayName()}). It fills in the form, and nothing is saved until you press Create.`, fields: [{ key: 'text', label: 'In your words', type: 'textarea', value: f.asked || '' }],
    onOk: async ({ text }) => {
      if (!text.trim()) return; f.asked = text; const id = C.writing = `ccfile:${uid()}`; draw();
      const { name, values: v } = f, held = v.description || v.body ? `\n\n<form>\nname: ${name}\ndescription: ${v.description}\n\n${v.body}\n</form>` : '';
      const r = await window.electronAPI.claudeChat('job', { id, settings: DB.settings.chat, job: 'ccfile', text: `Kind: ${what}\n\n<description>\n${text.trim()}\n</description>${held}`, secrets: cachedTokenValues() }).catch((err) => ({ ok: false, error: err.message }));
      if (C.writing === id) C.writing = ''; if (C.form !== f) { draw(); return; }
      if (!r.ok) notify(r.error, 'error', 8000); else { if (!f.name.trim()) f.name = String(r.answer.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64); Object.assign(v, { description: r.answer.description.trim(), body: r.answer.body.trim() }); f.changed = true; }
      draw();
    } });
}
async function create() {
  const f = C.form, v = f.values; if (!f.name.trim()) return notify('Give it a name', 'error');
  if (f.kind === 'servers') {
    const s = values(v), go = async () => { const r = await change('server', { scope: f.scope, name: f.name, values: s }, `${f.name.trim()} is added`); if (r && C.form === f) { C.form = null; pick(r.id); } };
    return openModal({ title: `Add ${f.name.trim()}?`, ok: 'Add', cancel: true, html: runs({ ...s, env: s.env.map((x) => ({ ...x })) }), hint: `It goes into ${creates()}.`, fields: [], onOk: go });
  }
  const r = await change('create', { kind: ONE[f.kind] === 'subagent' ? 'agent' : ONE[f.kind], scope: f.scope, name: f.name, values: v }, `${oneOf()} created. Claude Code finds it by itself.`); if (r && C.form === f) { C.form = null; C.filter = 'all'; C.find = ''; pick(r.id); }
  return null;
}
const mainKind = () => ({ skills: 'skill', commands: 'command', agents: 'agent' })[C.kind];

export const setupActions = {
  'open-claudesetup'() { setPage('claudesetup'); return readSetup(); },
  'claudesetup-icon'() { const open = viewOpen('claudesetup'); showView('claudesetup', { toggle: true }); if (!open && !showing('claudesetup')) return setupActions['open-claudesetup'](); return open ? null : readSetup(); },
  'ccsetup-kind'(d) { leaving(() => { Object.assign(C, { kind: d.kind, at: '', draft: null, form: null, find: '', filter: 'all' }); if (!showing('claudesetup')) setPage('claudesetup'); draw(); readSetup(); }); },
  'ccsetup-problem'(d) { leaving(() => { Object.assign(C, { kind: d.kind, at: '', draft: null, form: null, find: '', filter: 'all' }); if (!showing('claudesetup')) setPage('claudesetup'); if (d.id && find(d.id) && (ONE[C.kind] || C.kind === 'servers')) pick(d.id); else draw(); }); },
  'ccsetup-filter'(d) { C.filter = d.filter; draw(); },
  'ccsetup-pick'(d) { if (d.id === C.at && !isDirty()) { C.at = ''; C.draft = null; draw(); } else if (d.id !== C.at) leaving(() => pick(d.id)); },
  'ccsetup-folder'() { const x = itemsOf(C.kind).find((i) => i.scope === 'user') || C.data.files.find((f) => f.scope === 'user' && f.there); window.electronAPI.projectFile('reveal', { path: x ? x.dir || x.path : C.data.own }); },
  'ccsetup-open'(d) { openFile(d.path); },
  'ccsetup-extra'(d) { const x = picked(); openFile(`${x.dir}${x.dir.includes('\\') ? '\\' : '/'}${d.file}`); },
  // ---- skills, commands, subagents and servers
  'ccsetup-new'() { leaving(() => { C.at = ''; C.draft = null; C.form = newForm(C.kind); draw(); $('cs-name')?.focus(); }); },
  'ccsetup-cancel'() { leaving(() => { C.form = null; draw(); }); },
  'ccsetup-create': () => create(), 'ccsetup-write': () => askClaude(),
  async 'ccsetup-save'() {
    const x = picked(), sent = C.draft, args = { id: x.id, seen: sent.seen, values: values(sent.values) }; sent.changed = false; // typed while it saves: changed again
    const r = C.kind === 'servers' ? await change('server', args, `${x.name} is saved`) : await change('save', { ...args, kind: mainKind() }, `${x.name} is saved`);
    if (!r && C.draft?.id === x.id && !C.draft.changed) { C.draft = { ...sent, changed: true }; draw(); }
  },
  'ccsetup-delete'() {
    const x = picked(), gone = () => { C.at = ''; C.draft = null; };
    if (C.kind === 'servers') return openModal({ title: `Delete ${x.name}?`, ok: 'Delete', cancel: true, hint: `It is taken out of ${x.scope === 'project' ? '.mcp.json, for everyone on the team once you push that' : shortPath(C.data.state)}.`, fields: [], onOk: () => { gone(); change('dropServer', { id: x.id }, `${x.name} is deleted`); } });
    return openModal({ title: `Delete ${x.name}?`, ok: 'Delete', cancel: true, hint: `${C.kind === 'skills' ? `Its folder ${shortPath(x.dir)}, with all files in it,` : shortPath(x.path)} goes to the ${C.data.trash}.`, fields: [], onOk: () => { gone(); change('remove', { kind: mainKind(), id: x.id }, `${x.name} is in the ${C.data.trash}`); } });
  },
  'ccsetup-copy'(d) { leaving(async () => { const x = picked() || find(C.at); if (!x) return; const r = await change('copy', { kind: mainKind(), id: x.id, scope: d.scope }, `${x.name} is copied`); if (r) pick(r.id); }); },
  'ccsetup-tool'() { openModal({ title: 'Add a tool', ok: 'Add', hint: C.kind === 'agents' ? 'The subagent can only use the tools that are named.' : 'It then runs without asking while this one is used.', fields: [{ key: 'tool', label: 'Tool', placeholder: 'Bash(git diff *)', suggest: ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'Bash(git diff *)', 'WebFetch', 'WebSearch'] }], onOk: ({ tool }) => { const t = tool.trim(), v = now(); if (!t || !v || v.tools.includes(t)) return; v.tools.push(t); touched(); draw(); } }); },
  'ccsetup-tool-drop'(d) { now().tools.splice(+d.i, 1); touched(); draw(); },
  'ccsetup-pair'() { const web = now().type !== 'stdio'; openModal({ title: web ? 'Add a header' : 'Add a variable', ok: 'Add', fields: [{ key: 'name', label: 'Name', placeholder: web ? 'Authorization' : 'PGHOST' }, { key: 'value', label: 'Value' }], onOk: ({ name, value }) => { const v = now(), all = v?.[web ? 'headers' : 'env'], called = name.trim(); if (!all || !called) return; const had = all.find((x) => x.name === called); if (had) had.value = value; else all.push({ name: called, value }); touched(); draw(); } }); },
  'ccsetup-pair-drop'(d) { const v = now(); v[v.type === 'stdio' ? 'env' : 'headers'].splice(+d.i, 1); touched(); draw(); },
  async 'ccsetup-show'(d) {
    const draft = C.draft, r = await call('reveal', { id: draft.id }); if (!r.ok) return notify(r.error, 'error'); if (C.draft !== draft) return null;
    if (find(draft.id)?.seen !== draft.seen) return notify('It was changed meanwhile. Look at it again.', 'error');
    const v = draft.values, [list, i] = d.of.split('-');
    if (i !== undefined) v[list][+i].value = withSecrets(v[list][+i].value, r.secrets); else if (d.of === 'args') v.args = joinArgs(splitArgs(v.args).map((a) => withSecrets(a, r.secrets))); else v[d.of] = withSecrets(v[d.of], r.secrets);
    draw(); $(`cs-${d.of}`)?.focus(); return null;
  },
  'ccsetup-approve'(d) { approve(find(d.id)); },
  // ---- the other kinds
  async 'ccsetup-hook'(d) {
    if (!d.id) return hookForm(null);
    const h = find(d.id); if (h.type !== 'command') { notify('This kind of hook is changed in its file'); return openFile(C.data.files.find((f) => f.scope === h.scope).path); }
    const r = await call('hook', { id: d.id }); if (!r.ok) { notify(r.error, 'error'); return readSetup(); } return hookForm({ id: d.id, ...r.hook });
  },
  'ccsetup-hook-delete'(d) { const h = find(d.id); openModal({ title: 'Delete this hook?', ok: 'Delete', cancel: true, html: `<p>${esc(whenOf(h))}</p>${pre(h.what)}`, fields: [], onOk: () => change('dropHook', { id: h.id }, 'Hook deleted') }); },
  'ccsetup-rule'() { openModal({ title: 'Add a rule', ok: 'Add', hint: 'The name of a tool, or a tool with what it is about.', fields: [{ key: 'scope', label: 'Where', type: 'radio', value: 'user', options: [{ value: 'user', label: 'Yours, in every project' }, ...(setupFolder() ? [{ value: 'local', label: `${placeName()}, only you` }, { value: 'project', label: `${placeName()}, shared with the team` }] : [])] }, { key: 'which', label: 'What happens', type: 'radio', value: 'ask', options: RULES.map(([value, label]) => ({ value, label })) }, { key: 'rule', label: 'Rule', placeholder: 'Bash(npm run test *)', suggest: ['Bash(git push *)', 'Read(./.env)', 'Edit', 'WebFetch', 'WebFetch(domain:example.com)'] }], onOk: (v) => change('addRule', v, 'Rule added') }); },
  'ccsetup-rule-delete'(d) { return change('dropRule', { id: d.id }, 'Rule deleted'); },
  'ccsetup-rule-file'() { openModal({ title: 'New rule file', ok: 'Create', hint: 'Instructions for Claude Code in a file of their own, for all files or only for some.', fields: [...(setupFolder() ? [{ key: 'scope', label: 'Where', type: 'radio', value: 'project', options: [{ value: 'project', label: `${placeName()}, shared with the team` }, { value: 'user', label: 'Yours, in every project' }] }] : []), { key: 'name', label: 'Name', placeholder: 'api-style' }, { key: 'paths', label: 'Only for these files (empty for all)', placeholder: 'src/api/**/*.java, *.sql' }], onOk: async (v) => { const r = await change('rule', { scope: v.scope || 'user', name: v.name, paths: v.paths.split(/,(?![^{]*\})/).map((p) => p.trim()).filter(Boolean) }, 'Rule file created'); if (r) openFile(r.path); } }); },
  async 'ccsetup-make'(d) { if (await change('make', { path: d.path }, `${shortPath(d.path)} is created`)) openFile(d.path); },
  'ccsetup-doc-delete'(d) { const x = find(d.id); openModal({ title: 'Delete this file?', ok: 'Delete', cancel: true, hint: `${shortPath(x.path)} goes to the ${C.data.trash}.`, fields: [], onOk: () => change('removeDoc', { id: x.id }, `It is in the ${C.data.trash}`) }); },
};

export function onSetupInput(el) {
  const { cs, csPair, csForm } = el.dataset || {}; if (el.id === 'cs-find') { C.find = el.value; draw(); return true; }
  if (csForm === 'name') { C.form.name = el.value; C.form.changed = true; const at = $('cs-creates'); if (at) at.textContent = creates(); const slash = $('cs-slash'); if (slash) slash.textContent = `/${el.value.trim() || 'name'}`; return true; }
  if (el.tagName === 'SELECT' || !now()) return !!cs;
  if (cs) { now()[cs] = el.value; touched(); return true; }
  if (csPair) { const v = now(); v[v.type === 'stdio' ? 'env' : 'headers'][+csPair].value = el.value; touched(); return true; }
  return false;
}
export function onSetupChange(el) {
  const { cs, csForm, csState } = el.dataset || {};
  if (el.id === 'cs-project') { const folder = el.value; leaving(() => { C.picked = { for: currentPlace().id, folder }; other(); }); if (isDirty()) renderSideView(); return true; }
  if (csState) {
    const x = find(csState), { value } = el; if (!x) return true;
    if (C.kind === 'servers' && value === 'on' && x.scope === 'project') { draw(); approve(x); return true; }
    change('state', { kind: C.kind, id: x.id, value }, `${x.name}: ${el.selectedOptions[0].textContent.toLowerCase()}`); return true;
  }
  if (csForm === 'scope') { C.form.scope = el.value; C.form.changed = true; draw(); return true; }
  if (cs && el.tagName === 'SELECT' && now()) { now()[cs] = el.value; touched(); draw(); return true; }
  return !!cs;
}
// Claude Code, or an editor, may have changed them; and another project may be open now.
export function initSetup() {
  const again = () => { if (document.visibilityState !== 'hidden' && (showing('claudesetup') || viewOpen('claudesetup'))) readSetup(); };
  window.addEventListener('focus', again); document.addEventListener('visibilitychange', again);
}
// The page came up at the start, or the project was switched: the page goes along, unless something on it isn't saved.
export function followSetup() { if ((showing('claudesetup') || viewOpen('claudesetup')) && C.asked !== setupFolder() && !isDirty()) other(); }
