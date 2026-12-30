// Obsidian vaults: connecting them, searching one, its tags, new and daily notes (views/vault.js draws, main/obsidian.js knows
// Obsidian's own files). Opening and saving a note is files.js's, like any file's.
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { DB, S, saveDB, viewOpen } from '../store.js';
import { onePath, treeOf } from '../files.js';
import { V, vaults, vaultNow, vaultOf, connectVault, disconnectVault, dailyPath, fillTemplate } from '../vault.js';
import { stem } from '../mdlinks.js';
import { renderAll, renderPage, renderSideView } from '../views/index.js';
import { renderVaultBody } from '../views/vault.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { showView } from './panel.js';
import { setPage } from './core.js';
import { openFile, make, rowMenu, refreshTree } from './files.js';

const api = (op, opts) => window.electronAPI.obsidian(op, opts);
const files = (op, opts) => window.electronAPI.projectFile(op, opts);
const index = (op, opts) => window.electronAPI.fileIndex(op, { ...opts, vault: true });
const MOST = 200;

// ---- searching: names and text, or the notes with a #tag
let timer = 0;
async function run() {
  const v = vaultNow(), typed = V.query.trim(), asked = V.asked = {};
  if (!v || !typed) { Object.assign(V, { found: null, error: '' }); renderVaultBody(); return; }
  const folder = v.path, tag = /^#\S+$/.test(typed);
  const [names, texts] = await Promise.all(tag ? [index('tagged', { folder, tag: typed })] : [index('find', { folder, query: typed, limit: 30 }), typed.length > 1 ? index('search', { folder, query: typed, include: '*.md, *.markdown', max: MOST }) : null]);
  if (V.asked !== asked || texts?.canceled) return;
  const bad = [names, texts].find((r) => r && !r.ok);
  Object.assign(V, bad ? { found: null, error: bad.error } : { error: '', found: { names: names.paths, texts: texts?.found || [], more: !!texts?.more } });
  renderVaultBody();
}
const soon = (ms = 180) => { clearTimeout(timer); timer = setTimeout(run, ms); };
export function onVaultInput(el) { if (el.id !== 'vault-query') return false; V.query = el.value; V.found = null; soon(); return true; }

async function loadTags() {
  const v = vaultNow(); if (!v || !DB.settings.layout.vaultTags || !viewOpen('vault')) return;
  const r = await index('tags', { folder: v.path }); if (v !== vaultNow()) return;
  const before = JSON.stringify([V.tagsFor, V.tags]);
  Object.assign(V, { tagsFor: v.path, tags: r.ok ? r.tags : [] });
  if (JSON.stringify([V.tagsFor, V.tags]) !== before) renderSideView();
}
// Its files changed on disk.
let later = 0;
export function vaultMoved() { if (V.query) soon(500); clearTimeout(later); later = setTimeout(loadTags, 800); }

// ---- connecting
function show(path) {
  DB.settings.vault = path; saveDB();
  Object.assign(V, { query: '', found: null, error: '' });
  showView('vault'); renderPage('vault'); refreshTree({ always: true }); loadTags();
}
function connect(path) { connectVault(path); show(vaultNow().path); notify(`${vaultNow().name} is connected`, 'info', 3000); }
async function loadKnown() { const r = await api('known'); V.known = r.ok ? r.vaults.map((v) => ({ ...v, path: onePath(v.path) })) : []; renderPage('vault'); }

// Opens a note that is there, or makes it with this text first. Never writes over one.
async function openOrMake(path, text) {
  const r = await files('check', { paths: [path] }); if (!r.ok) { notify(r.error, 'error'); return; }
  if (!r.now[0]) {
    const made = await files('create', { path }); if (!made.ok) { notify(made.error, 'error', 7000); return; }
    if (text) { const seen = (await files('check', { paths: [path] })).now?.[0], w = seen && await files('write', { path, text, bom: false, seen }); if (!w?.ok || w.changed) notify('The template could not be put into the note', 'error', 7000); }
    refreshTree();
  }
  openFile(path);
}
async function openDaily() {
  const v = vaultNow(); if (!v) return;
  const s = await api('settings', { folder: v.path }); if (!s.ok || !s.there) { notify(s.error || 'The vault\'s folder is no longer there', 'error', 7000); return; }
  const now = new Date(), rel = dailyPath(s.daily, now); if (!rel) { notify(`Daily notes in this vault are named ${s.daily.format}, which can't be worked out here. Make today's in Obsidian.`, 'error', 9000); return; }
  let text = '';
  if (s.daily.template) {
    const t = await files('read', { path: onePath(joinPath(v.path, /\.md$/i.test(s.daily.template) ? s.daily.template : `${s.daily.template}.md`)) });
    if (t.ok && t.text) text = fillTemplate(t.text, now, stem(rel)); else notify(`The template ${s.daily.template} was not found, so a new note is empty`, 'error', 7000);
  }
  await openOrMake(onePath(joinPath(v.path, rel)), text);
}

export const vaultActions = {
  'open-vault'() { setPage('vault'); return loadKnown(); },
  // The bar's icon: the connected vault, or the page to connect one
  'vault-toggle'() { showView('vault', { toggle: true }); if (!viewOpen('vault')) return null; if (!vaultNow()) return vaultActions['open-vault'](); refreshTree({ always: true }); return loadTags(); },
  'vault-connect'(d) { connect(d.path); },
  async 'vault-choose'() {
    const folder = await window.electronAPI.pickFolder(); if (!folder) return;
    const s = await api('settings', { folder });
    if (!s.ok || !s.there) { notify(s.error || 'That folder is not there', 'error', 7000); return; }
    if (s.isVault) { connect(folder); return; }
    openModal({ title: 'Use this folder anyway?', ok: 'Connect', cancel: true, fields: [], hint: `Obsidian hasn't opened ${folder} as a vault: it has no .obsidian folder. A vault's own folder has one, which is hidden. You can still use this folder's notes.`, onOk: () => connect(folder) });
  },
  'vault-show'(d) { show(d.path); },
  'vault-disconnect'(d) {
    disconnectVault(d.path); Object.assign(V, { query: '', found: null, tags: null, tagsFor: '' });
    renderAll(); refreshTree({ always: true }); loadTags();
    notify('Disconnected. The notes stay as they are.', 'info', 4000);
  },
  'vault-menu'(_d, el) {
    const now = vaultNow();
    openMenu([...vaults().map((v) => ({ label: (v === now ? '✓ ' : '') + v.name, run: () => show(v.path) })), { sep: true }, { label: 'Connect another vault…', run: () => vaultActions['open-vault']() },
      { label: `Disconnect ${now.name}`, hint: 'its notes stay', run: () => vaultActions['vault-disconnect']({ path: now.path }) }], el);
  },
  'vault-more'(_d, el) { rowMenu('', true, el); },
  'vault-new'() { const tree = treeOf(vaultNow().path, true); make(tree.open.has(tree.at) ? tree.at : tree.at.slice(0, Math.max(0, tree.at.lastIndexOf('/')))); },
  'vault-daily'() { return openDaily(); },
  'vault-tags'() { const l = DB.settings.layout; l.vaultTags = !l.vaultTags; saveDB(); renderSideView(); return loadTags(); },
  'vault-tag'(d, el) {
    const path = el.closest('.file-pane')?.dataset.file, v = path && vaultOf(path); if (path && !v) return; // a tag in a project's file
    if (v) show(v.path);
    V.query = `#${d.tag}`; V.found = null; renderSideView(); run();
  },
  'vault-hit'(d) { openFile(onePath(joinPath(vaultNow().path, d.path)), d.line ? { at: { line: +d.line } } : {}); },
  async 'vault-obsidian'(_d, el) {
    const r = await api('open', { path: el.closest('.file-pane')?.dataset.file || S.file });
    if (!r.ok) notify(`Obsidian could not be opened: ${r.error}`, 'error', 7000);
  },
};
