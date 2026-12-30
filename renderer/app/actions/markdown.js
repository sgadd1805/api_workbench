// Markdown files in the editor: switching between live, source and reading view, following links, [[names]], images and
// what links here. The text is always the editor's (codeeditor.js); the reading view is drawn from it.
import { notify } from '../../shared/notify.js';
import { joinPath, relPath } from '../../shared/paths.js';
import { DB, S, currentProject, saveDB } from '../store.js';
import { openFiles, dirName, onePath } from '../files.js';
import { isMarkdown, findWiki, fromFile, readWiki, readHref, backlinks, headingLine, stem } from '../mdlinks.js';
import { drawFile, fileScroller } from '../views/files.js';
import { drawBacklinks } from '../views/markdown.js';
import { openModal } from '../modal.js';
import { openMenu } from '../views/menu.js';
import { openFile, refreshTree } from './files.js';
import { vaultOf, newNoteIn } from '../vault.js';
import { isSql, forgetResults } from '../notequeries.js';
import { queryBarHtml, queryResultHtml } from '../views/notequeries.js';
import { onQueriesChanged } from './notequeries.js';
import { isDataview, isDataviewJs, inlineQuery, forgetAnswers } from '../dataview.js';
import { answerHtml, valueHtml, NOT_JS } from '../views/dataview.js';
import { answerFor, askAgain, onAnswers } from './dataview.js';

const api = (op, opts) => window.electronAPI.projectFile(op, opts);
const index = (op, opts) => window.electronAPI.fileIndex(op, opts);
const MODES = new Set(['live', 'source', 'read']);
let editor = null; // codeeditor.js, given when the first file has loaded
export const useEditor = (e) => { editor = e; };

export const firstMode = (path) => (!isMarkdown(path) ? '' : MODES.has(DB.settings.mdMode) ? DB.settings.mdMode : 'live');

// ---- where a file is: in the project's code folder or a vault (whichever is nearer), or on its own beside its neighbours
function homeOf(doc) {
  const v = vaultOf(doc.path), project = currentProject()?.codeFolder || '';
  if (v && !(project.length > v.path.length && relPath(onePath(project), doc.path) !== doc.path)) return { folder: v.path, file: relPath(v.path, doc.path), indexed: true, vault: true };
  const folder = currentProject()?.codeFolder || '', rel = folder && relPath(onePath(folder), doc.path);
  return rel && rel !== doc.path ? { folder, file: rel.replace(/\\/g, '/'), indexed: true } : { folder: dirName(doc.path), file: doc.path.slice(dirName(doc.path).length + 1), indexed: false };
}
const known = new Map(); // folder → { names, asked }
async function namesOf(doc) {
  const { folder, indexed, vault } = homeOf(doc); if (!indexed) return [];
  if (!known.has(folder)) known.set(folder, { names: null, asked: index('names', { folder, vault }).then((r) => { const k = known.get(folder); if (k) k.names = r.ok ? r.paths : []; return r.ok ? r.paths : []; }) });
  return known.get(folder).asked;
}
const namesNow = (doc) => known.get(homeOf(doc).folder)?.names || null;
const missing = (doc) => (target) => { const names = namesNow(doc); return !!names && !findWiki(names, homeOf(doc).file, target); };

// Where a link leads → the file's path, or ''
async function placeOf(doc, target, wiki) {
  const { folder, file } = homeOf(doc);
  if (!target) return doc.path;
  if (wiki) { const names = await namesOf(doc), hit = findWiki(names, file, target); if (hit) return onePath(joinPath(folder, hit)); }
  const rel = fromFile(file, target);
  return rel === null ? (wiki ? '' : onePath(joinPath(dirName(doc.path), target))) : onePath(joinPath(folder, rel));
}
const isThere = async (path) => { const r = path && await api('check', { paths: [path] }); return !!(r?.ok && r.now[0]); };

export function openAt(path, heading) { openFile(path); const to = openFiles.get(path); if (to && heading) { if (to.view) goHeading(to, heading); else to.heading = heading; } }
async function follow(doc, link, wiki) {
  if (/^https?:/i.test(link)) { window.open(link, '_blank', 'noopener'); return; }
  const { target, heading } = wiki ? readWiki(link) : readHref(link), path = await placeOf(doc, target, wiki);
  if (path === doc.path) { goHeading(doc, heading); return; }
  if (await isThere(path)) { openAt(path, heading); return; }
  if (!wiki && !isMarkdown(target)) { notify(`${target} was not found`, 'error'); return; }
  const { folder, file, vault } = homeOf(doc), name = isMarkdown(target) ? target : `${target}.md`;
  // In a vault, where Obsidian itself would put it
  const own = vault && wiki && !target.includes('/') ? newNoteIn(await window.electronAPI.obsidian('settings', { folder }), file) : null;
  const rel = own !== null ? `${own ? `${own}/` : ''}${name}` : wiki ? fromFile(target.includes('/') ? '' : file, name) : fromFile(file, name); if (!rel) { notify(`${target} was not found`, 'error'); return; }
  openModal({ title: `Create ${stem(rel)}?`, ok: 'Create', cancel: true, fields: [], hint: `No file has this name yet. It will be ${rel}.`, onOk: async () => {
    const at = onePath(joinPath(folder, rel)), r = await api('create', { path: at });
    if (!r.ok) { notify(r.error, 'error', 7000); return; }
    known.delete(folder); refreshTree(); openFile(at);
  } });
}

async function image(doc, src, wiki) {
  let path = await placeOf(doc, wiki ? src : readHref(src).target, wiki);
  if (!path) return '';
  const r = await api('read', { path });
  return r.ok && r.image ? r.image : '';
}

// What codeeditor.js and mdlive.js ask of the app.
export const hooksFor = (doc) => (isMarkdown(doc.path) ? {
  follow: (link, wiki) => follow(doc, link, wiki), image: (src, wiki) => image(doc, src, wiki), menu: openMenu, missing: missing(doc),
  names: () => namesOf(doc), file: () => homeOf(doc).file,
  // A vault's SQL blocks can be run.
  ...(homeOf(doc).vault && { query: (sql) => ({ above: queryBarHtml(doc.path, sql), below: queryResultHtml(doc.path, sql, { readOnly: !!doc.readOnly }) }),
    dataview: (text, inline = false) => { const a = answerFor(doc, text, inline); return !a ? '' : inline ? valueHtml(a, text, editor.renderCell) : answerHtml(a, text, doc.path, editor.renderCell); } }),
} : null);
// What the reading view puts around, or in place of, a code block of a vault's note
const aroundFor = (doc) => {
  const hooks = hooksFor(doc); if (!hooks?.query) return {};
  return { around: (info, code) => (isDataviewJs(info) ? { above: NOT_JS, below: '' } : isDataview(info) ? { instead: hooks.dataview(code.trim()) } : isSql(info) && code.trim() ? hooks.query(code.trim()) : null),
    value: (code) => { const q = inlineQuery(code); return q && hooks.dataview(q, true); } };
};

// ---- the reading view
const topBlock = (el) => { const top = el.getBoundingClientRect().top; return [...el.querySelectorAll('[data-at]')].find((b) => b.getBoundingClientRect().bottom > top + 4); };
function goAt(el, pos) { let hit = null; for (const b of el.querySelectorAll('[data-at]')) { if (+b.dataset.at > pos) break; hit = b; } el.scrollTop = hit ? el.scrollTop + hit.getBoundingClientRect().top - el.getBoundingClientRect().top - 8 : 0; }

function draw(doc) {
  if (!doc.reading) { doc.reading = document.createElement('div'); doc.reading.className = 'md-read'; doc.reading.tabIndex = 0; }
  const el = doc.reading, page = document.createElement('div');
  page.className = 'md-page';
  page.innerHTML = editor.renderMarkdown(doc.view.state.doc.toString(), { missing: missing(doc), tagged: !!homeOf(doc).vault, ...aroundFor(doc) }) || '<p class="hint">This file is empty.</p>';
  if (doc.readOnly) for (const b of page.querySelectorAll('[data-action="md-task"]')) b.disabled = true;
  // Pictures that are there already stay while the text around them is drawn again.
  const have = new Map([...el.querySelectorAll('img[data-src][src]')].map((i) => [i.dataset.src, i.src]));
  for (const i of page.querySelectorAll('img[data-src]')) {
    if (have.has(i.dataset.src)) i.src = have.get(i.dataset.src);
    image(doc, i.dataset.src, !!i.dataset.wiki).then((url) => { if (url) i.src = url; else { const s = document.createElement('span'); s.className = 'md-picture md-missing'; s.textContent = i.alt || i.dataset.src; s.title = 'This image was not found'; i.replaceWith(s); } });
  }
  const top = el.scrollTop;
  el.replaceChildren(page); el.scrollTop = top;
  editor.colourCode(page);
}

export function setMode(doc, mode, { remember = true } = {}) {
  if (!doc.view || !isMarkdown(doc.path) || doc.mode === mode) return;
  const was = doc.mode, s = fileScroller(doc);
  // The same place stays at the top.
  const pos = was === 'read' ? +(topBlock(s)?.dataset.at || 0) : s.scrollTop < 4 ? 0 : doc.view.lineBlockAtHeight(s.scrollTop - doc.view.documentPadding.top).from;
  if (mode === 'read') doc.wasMode = was;
  doc.mode = mode;
  if (remember) { DB.settings.mdMode = mode; saveDB(); }
  if (mode === 'read') draw(doc); else { doc.reading = null; editor.setLive(doc.view, mode === 'live' ? hooksFor(doc) : null); }
  drawFile(doc);
  if (mode === 'read') { goAt(doc.reading, pos); doc.reading.focus({ preventScroll: true }); } else { doc.view.requestMeasure(); editor.showAt(doc.view, pos); doc.view.focus(); }
}
export function toggleReading(doc) { setMode(doc, doc.mode === 'read' ? doc.wasMode || 'live' : 'read'); }

// The file has its editor now.
export function markdownReady(doc) {
  if (!isMarkdown(doc.path)) return;
  if (doc.mode === 'read') draw(doc);
  namesOf(doc).then(() => { if (!openFiles.has(doc.path) || !doc.view) return; refreshLinks(doc); });
  loadBacklinks(doc);
}
const refreshLinks = (doc) => { if (doc.mode === 'read') draw(doc); else if (doc.mode === 'live') editor.redrawLive(doc.view); };
onQueriesChanged((doc) => { if (openFiles.get(doc.path) === doc && doc.view) refreshLinks(doc); else forgetResults(doc.path); });
onAnswers((doc) => { if (openFiles.get(doc.path) === doc && doc.view) refreshLinks(doc); else forgetAnswers(doc.path); });
export function markdownEdited(doc) { if (doc.mode !== 'read' || doc.redraw) return; doc.redraw = requestAnimationFrame(() => { doc.redraw = 0; if (doc.view && doc.mode === 'read') draw(doc); }); }
// → whether the reading view took care of it
export function arriveReading(doc) {
  if (doc.heading) { const h = doc.heading; doc.heading = ''; goHeading(doc, h); return true; }
  if (doc.mode !== 'read' || !doc.reading) return false;
  if (doc.goto) { const l = doc.view.state.doc.line(Math.min(doc.goto.line, doc.view.state.doc.lines)); doc.goto = null; doc.top = 0; goAt(doc.reading, l.from); }
  if (doc.focus) { doc.focus = false; doc.reading.focus({ preventScroll: true }); }
  return true;
}
function goHeading(doc, heading) {
  if (!heading) return;
  const line = headingLine(doc.view.state.doc.toString(), heading); if (!line) { notify(`There is no heading "${heading}"`, 'error'); return; }
  if (doc.mode === 'read') goAt(doc.reading, doc.view.state.doc.line(line).from); else { editor.goTo(doc.view, { line }); editor.showAt(doc.view, doc.view.state.doc.line(line).from); doc.view.focus(); }
}

// ---- what links here
async function loadBacklinks(doc) {
  const { folder, file, indexed, vault } = homeOf(doc); if (!indexed) return;
  const name = stem(file), texts = [...new Set([name, encodeURI(name), encodeURIComponent(name)])], asked = doc.linkedAsked = {};
  const [names, r] = await Promise.all([namesOf(doc), index('linking', { folder, vault, texts })]);
  if (doc.linkedAsked !== asked || !openFiles.has(doc.path) || !r.ok) return;
  doc.linked = backlinks(names, file, r.found); drawBacklinks(doc);
}
let timer = 0;
// Files changed on disk. listed: some came or went.
export function markdownMoved(folder, listed) {
  if (listed) known.delete(folder);
  clearTimeout(timer);
  timer = setTimeout(() => { for (const doc of openFiles.values()) if (doc.view && isMarkdown(doc.path) && doc.el?.isConnected) { loadBacklinks(doc); askAgain(doc); if (listed) namesOf(doc).then(() => doc.view && refreshLinks(doc)); } }, 300);
}
export const markdownShown = (doc) => { if (doc.view && isMarkdown(doc.path)) { loadBacklinks(doc); askAgain(doc); } };

const docOf = (el) => openFiles.get(el.closest('.file-pane')?.dataset.file || S.file);
export const markdownActions = {
  'md-mode'(d, el) { const doc = docOf(el); if (doc) setMode(doc, d.mode); },
  'md-toggle-reading'() { const doc = openFiles.get(S.file); if (S.page === 'file' && doc) toggleReading(doc); },
  'md-follow'(d, el) { follow(docOf(el), d.link, !!d.wiki); },
  'md-task'(d, el) { const doc = docOf(el); if (doc) editor.toggleTask(doc.view, +d.pos); },
  'md-links'() { DB.settings.mdLinksOpen = !DB.settings.mdLinksOpen; saveDB(); for (const doc of openFiles.values()) drawBacklinks(doc); },
  'md-links-open'(d, el) { openFile(joinPath(homeOf(docOf(el)).folder, d.path), { at: { line: +d.line } }); },
};
export const tableItem = (doc) => (isMarkdown(doc?.path || '') && doc.view && !doc.readOnly ? [{ label: 'Insert table', run: () => { if (doc.mode === 'read') setMode(doc, 'live'); editor.insertTable(doc.view); } }] : []);
