// Drafting a QA test plan from a Rally ticket with Claude, and saving it as a note in an Obsidian vault (testplan.js, views/testplan.js,
// main/aijobs.js). Rally is only read. Works without a project and without a repository: then from the ticket alone.
import { $, copyText, esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { DB, saveDB, uid } from '../store.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { rally, codeFolderFor } from '../rally.js';
import { given } from '../review.js';
import { onePath } from '../files.js';
import { vaultNow, vaults } from '../vault.js';
import { branchKey, sidesFor, ticketText } from '../storycheck.js';
import { pathNow } from '../storypath.js';
import { OWN_FORMAT, fillFormat, folderFor, keepSettings, nameFor, pickBranch, planOf, planQuestion, planSettings, readPlan, rememberPlace, working } from '../testplan.js';
import { usePlanMarkdown } from '../views/testplan.js';
import { ask, collect, failed, problemOf } from './storycheck.js';
import { rerenderRally } from './rally.js';
import { noteName, saveNote } from './vaultnotes.js';
import { openFile } from './files.js';
import { openSetup } from './chat.js';

const now = () => { const o = rally.open; return o?.item ? { o, item: o.item, p: planOf(o.id) } : null; };
const clean = async (texts) => { const c = await window.electronAPI.claudeChat('clean', { texts, secrets: cachedTokenValues() }); if (!c.ok) throw failed('clean', c.error); return c.texts; };
let loading = null;
const needMarkdown = () => { loading ||= import('../mdrender.js').then((m) => { usePlanMarkdown(m.renderMarkdown); rerenderRally(); }).catch(() => { loading = null; }); };

// The branch that was picked, or the ticket's own
export function branchNow(o, p) {
  const folder = codeFolderFor(); if (!folder || !o.refs || o.folder !== folder || p.branch === '') return null;
  return p.branch === null ? pathNow()?.branch || null : sidesFor(o.refs, o.id).branches.find((b) => branchKey(b) === p.branch) || null;
}
// Reads the ticket, the branch and the format as they are now, and takes the secrets out → what the draft is from
async function gather({ o, item, p }) {
  const branch = branchNow(o, p), g = p.given, set = planSettings(), vault = vaultNow(); let read = { branch: '', to: '', files: 0, none: '' }, main = '';
  if (branch) {
    if (g.branch !== branchKey(branch)) Object.assign(g, { branch: branchKey(branch), key: '', files: null, skipped: [] }), g.off.clear();
    const got = await collect({ o, folder: codeFolderFor(), ch: g }), n = given(g).length;
    main = got.main.name; read = n ? { branch: got.branch.name, to: got.to, files: n, none: '' } : { ...read, none: g.files.length ? '' : got.branch.name };
  } else { const [story] = await clean([ticketText(item)]); Object.assign(g, { branch: '', key: '', files: [], skipped: [], story }); }
  let text = OWN_FORMAT;
  if (set.like) {
    if (!vault) throw failed('format', 'Connect your Obsidian vault first, or use the app\'s own format');
    if (!set.format.trim()) throw failed('format', 'Choose the note that the plan should be written like');
    const r = await window.electronAPI.projectFile('read', { path: onePath(joinPath(vault.path, set.format.trim())) });
    if (!r.ok || r.text === undefined) throw failed('format', `${set.format.trim()} can't be read in ${vault.name}: ${r.gone ? 'it is not there' : r.error || r.cannot}`);
    text = r.text;
  }
  [p.format] = await clean([fillFormat(text, { item, branch: read.branch || read.none, name: noteName(nameFor(p, item)), date: new Date() })]);
  return { ...read, main, ticket: ticketText(item), like: set.like ? set.format.trim() : '' };
}
async function start() {
  if (!chatOn()) return openSetup();
  const at = now(); if (!at || working(at.p)) return null;
  const { p } = at, id = `plan:${uid()}`, mine = () => p.id === id; needMarkdown();
  Object.assign(p, { id, state: 'reading', view: 'plan', again: false, problem: null }); rerenderRally();
  try {
    const { main, ...read } = await gather(at); if (!mine()) return null;
    p.state = 'asking'; rerenderRally();
    const plan = readPlan(await ask(p, id, 'plan', planQuestion(p, { branch: read.branch, main, like: !!read.like }))); if (!mine()) return null;
    if (!plan) throw failed('empty', 'Claude gave no plan. Try again', false);
    Object.assign(p, { state: 'done', edit: false, there: '', draft: { ...plan, read, was: p.draft && { ...p.draft, was: null } } });
  } catch (err) { if (!mine()) return null; Object.assign(p, { state: p.draft ? 'done' : 'failed', problem: problemOf(err) }); }
  rerenderRally(); return null;
}
async function save(replace = false) {
  const at = now(), vault = vaultNow(); if (!at?.p.draft || !vault || at.p.saving) return;
  const { p, item } = at, { text } = p.draft; Object.assign(p, { saving: true, problem: null, there: '' }); rerenderRally();
  let r; try { r = await saveNote({ vault: vault.path, folder: folderFor(p), name: nameFor(p, item), text, was: p.saved?.text ?? null, replace }); } catch (err) { r = { error: err.message }; }
  p.saving = false;
  if (r.ok) { p.saved = { path: r.path, text }; rememberPlace(p, item); notify(`Saved in ${vault.name}`); } else if (r.there) p.there = r.there; else p.problem = { text: `Not saved: ${r.error}`, kind: 'save', unsent: false };
  rerenderRally();
}

// ---- finding the note to write it like
let asked = 0;
async function suggest(query) {
  const v = vaultNow(), mine = ++asked; if (!v) return;
  const r = await window.electronAPI.fileIndex('find', { folder: v.path, vault: true, query, limit: 40 }), el = $('tp-notes'); if (mine !== asked || !r.ok || !el) return;
  el.innerHTML = r.paths.filter((x) => /\.(md|markdown)$/i.test(x)).slice(0, 15).map((x) => `<option value="${esc(x)}"></option>`).join('');
}

const on = (fn) => (d) => { const at = now(); if (at) { fn(at.p, d); rerenderRally(); } };
export const testPlanActions = {
  'tp-draft': start,
  'tp-stop': on((p) => { const { id } = p; Object.assign(p, { id: '', state: p.draft ? 'done' : 'idle' }); window.electronAPI.claudeChat('stop', { id }); }),
  'tp-mode': on((p, d) => { p.edit = d.mode === 'edit'; needMarkdown(); }),
  'tp-again': on((p) => { p.again = !p.again; p.problem = null; }),
  'tp-back': on((p) => { if (p.draft?.was) p.draft = p.draft.was; }),
  'tp-save': () => save(),
  'tp-replace': () => save(true),
  'tp-open'(d) { return openFile(d.path); },
  async 'tp-copy'() { const text = now()?.p.draft?.text; if (text) { await copyText(text); notify('Copied'); } },
  async 'tp-sent'() {
    const at = now(); if (!at) return; const { p } = at; p.view = p.view === 'sent' ? 'plan' : 'sent'; p.problem = null; rerenderRally();
    if (p.view !== 'sent' || working(p)) return;
    try { await gather(at); } catch (err) { p.problem = problemOf(err); }
    rerenderRally();
  },
};
export function onTestPlanInput(el) {
  if (!el.id?.startsWith('tp-')) return false;
  const at = now(); if (!at) return true; const { p } = at;
  if (el.id === 'tp-text' && p.draft) p.draft.text = el.value;
  else if (el.id === 'tp-folder') p.folder = el.value;
  else if (el.id === 'tp-name') p.name = el.value;
  else if (el.id === 'tp-format') { keepSettings({ format: el.value }); suggest(el.value); }
  return true;
}
export function onTestPlanChange(el) {
  const file = el.dataset?.planFile; if (file === undefined && !el.id?.startsWith('tp-')) return false;
  const at = now(); if (!at) return true; const { p } = at;
  if (file !== undefined) { if (el.checked) p.given.off.delete(file); else p.given.off.add(file); }
  else if (el.id === 'tp-kind') keepSettings({ like: el.value === 'note' });
  else if (el.id === 'tp-branch') pickBranch(p, el.value);
  else if (el.id === 'tp-vault') { const v = vaults().find((x) => x.path === el.value); if (v) { DB.settings.vault = v.path; saveDB(); } }
  else return true; // drawing again here would take the button away that is being pressed
  rerenderRally(); return true;
}
