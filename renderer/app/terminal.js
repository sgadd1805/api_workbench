// Terminal panel: tabs, each with one or more shells side by side. The shells run in main/terminal.js; xterm.js draws them.
// A shell starts when it's first shown and goes on in the background. What is remembered in DB.settings.termTabs: names, shells and folders.
import { $, esc, copyText } from '../shared/html.js';
import { notify } from '../shared/notify.js';
import { icon } from '../shared/icons.js';
import { joinPath, relPath } from '../shared/paths.js';
import { DB, S, saveDB, currentProject, activeEnv, findReq, uid } from './store.js';
import { activeVars } from './vars.js';
import { buildRequest } from './http.js';
import { toCurl } from './curl.js';
import { openModal } from './modal.js';
import { openMenu } from './views/menu.js';
import { copyOf, branchLabel } from './copies.js';

const MAX_TABS = 12, MAX_PANES = 4;
const mac = globalThis.navigator?.platform?.startsWith('Mac');

// tabs: [{ id, name (set by the user, or '' = automatic), panes, active: a pane's id }]
// pane: { id, shell, cwd, env: name of the environment its variables came from, state: 'new' | 'starting' | 'on' | 'ended', program: what it's running, busy, unseen, size: its share of the width, screen, el }
const T = { open: false, shells: [], home: '', platform: '', tabs: [], active: null, find: false };
let makeScreen = null, themeNow = null; // xterm.js, once a terminal has been shown

const tabOf = (id = T.active) => T.tabs.find((t) => t.id === id) || null;
const panes = () => T.tabs.flatMap((t) => t.panes);
const paneOf = (id) => panes().find((p) => p.id === id) || null;
const current = () => { const t = tabOf(); return t && (t.panes.find((p) => p.id === t.active) || t.panes[0]); };
const baseName = (p) => (p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p || '~';
// The folder, and the copy and branch it is in.
export const placeLabel = (cwd) => { const c = copyOf(cwd), name = baseName(cwd); return c ? `${name === c.name || !c.name ? name : `${c.name}/${name}`} ⎇ ${branchLabel(c)}` : name; };
export const tabLabel = (t) => t.name || placeLabel((t.panes.find((p) => p.id === t.active) || t.panes[0]).cwd);

// What is remembered of a tab; before splits a tab was one shell.
export const savedTab = (t) => ({ name: t.name, panes: t.panes.map(({ shell, cwd, size }) => ({ shell, cwd, size })) });
export const tabFrom = (t) => ({ name: t.name || '', panes: (t.panes?.length ? t.panes : [t]).slice(0, MAX_PANES).map(({ shell, cwd, size }) => ({ shell, cwd, size })) });
function remember() {
  DB.settings.termTabs = T.tabs.map(savedTab);
  DB.settings.termActive = T.tabs.findIndex((t) => t.id === T.active);
  saveDB();
}

const defaultShell = () => (DB.settings.termShell && T.shells.some((s) => s.id === DB.settings.termShell) ? DB.settings.termShell : T.shells[0]?.id);
const newPane = ({ shell, cwd, size } = {}) => ({ id: uid(), shell: T.shells.some((x) => x.id === shell) ? shell : defaultShell(), cwd: cwd || currentProject()?.codeFolder || T.home, state: 'new', program: '', busy: false, unseen: false, size: size > 0 ? size : 1, screen: null, el: null });
function newTab({ name = '', panes: list = [{}] } = {}) {
  const made = list.map(newPane), t = { id: uid(), name, panes: made, active: made[0].id };
  T.tabs.push(t);
  return t;
}

let ready = null;
function init() {
  return ready ||= (async () => {
    const [r, x] = await Promise.all([window.electronAPI.termShells(), import('./xterm.js').catch(() => null)]);
    makeScreen = x?.createScreen; themeNow = x?.themeNow;
    Object.assign(T, { shells: r.shells, home: r.home, platform: r.platform });
    for (const t of DB.settings.termTabs || []) newTab(tabFrom(t));
    if (!T.tabs.length) newTab();
    T.active = T.tabs[Math.min(Math.max(DB.settings.termActive ?? 0, 0), T.tabs.length - 1)].id;
    window.electronAPI.onTermData(({ id, data }) => {
      const p = paneOf(id); if (!p?.screen) return;
      p.screen.term.write(data, () => window.electronAPI.termDrawn(id, data.length));
      if (!shown(p) && !p.unseen) { p.unseen = true; renderTabs(); }
      p.heard?.(); lookSoon(p);
    });
    window.electronAPI.onTermExit(({ id, code }) => { const p = paneOf(id); if (p) ended(p, code); });
    const el = $('terminal-panel');
    el.innerHTML = `<div id="term-head" class="term-head"></div><div id="term-find" class="term-find" style="display:none"><input type="text" id="term-find-text" placeholder="Find in this terminal" spellcheck="false"/><button class="btn-ghost small" data-action="term-find-step" data-dir="-1" title="Previous (Shift+Enter)">↑</button><button class="btn-ghost small" data-action="term-find-step" data-dir="1" title="Next (Enter)">↓</button><button class="btn-ghost small" data-action="term-find-close" title="Close (Esc)">${icon('close', { size: 12 })}</button></div><div id="term-body" class="term-body"></div>`;
    wire(el);
  })();
}

function wire(el) {
  // Double-click a tab to rename it.
  el.addEventListener('dblclick', (e) => { const tab = e.target.closest('.term-tab'); if (tab && !e.target.closest('.term-tab-close')) renameTab(tab.dataset.id); });
  el.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.term-tab'), pane = e.target.closest('.term-pane'); if (!tab && !pane) return;
    e.preventDefault(); e.stopPropagation();
    if (tab) { activate(tab.dataset.id); tabMenu({ x: e.clientX, y: e.clientY }); } else paneMenu(paneOf(pane.dataset.id), { x: e.clientX, y: e.clientY });
  });
  el.addEventListener('focusin', (e) => {
    const id = e.target.closest('.term-pane')?.dataset.id, t = tabOf();
    window.electronAPI.termFocus(!!e.target.closest('.xterm'));
    if (id && t && t.active !== id && t.panes.some((p) => p.id === id)) { t.active = id; markActive(); renderHead(); remember(); }
  });
  el.addEventListener('focusout', (e) => { if (!e.relatedTarget?.closest?.('.xterm')) window.electronAPI.termFocus(false); });
  // Dragging the line between two shells
  el.addEventListener('pointerdown', (e) => {
    const line = e.target.closest('.term-gutter'); if (!line) return;
    e.preventDefault(); line.setPointerCapture(e.pointerId);
    const a = paneOf(line.previousElementSibling.dataset.id), b = paneOf(line.nextElementSibling.dataset.id), left = a.el.getBoundingClientRect().left, width = a.el.offsetWidth + b.el.offsetWidth, both = a.size + b.size;
    const move = (m) => { const part = Math.min(0.9, Math.max(0.1, (m.clientX - left) / width)); a.size = both * part; b.size = both - a.size; a.el.style.flexGrow = a.size; b.el.style.flexGrow = b.size; };
    line.addEventListener('pointermove', move);
    line.addEventListener('lostpointercapture', () => { line.removeEventListener('pointermove', move); remember(); }, { once: true });
  });
  el.addEventListener('input', (e) => { if (e.target.id === 'term-find-text') find(); });
  el.addEventListener('keydown', (e) => {
    if (e.target.id !== 'term-find-text') return;
    if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
  });
  new ResizeObserver(() => fitSoon()).observe($('term-body'));
  // Light or dark, also when the system changes it
  const colours = () => { for (const p of panes()) if (p.screen) p.screen.term.options.theme = themeNow(); };
  new MutationObserver(colours).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', colours);
}

const shown = (p) => T.open && tabOf()?.panes.includes(p);
let fitting = 0;
function fitSoon() { cancelAnimationFrame(fitting); fitting = requestAnimationFrame(() => { for (const p of tabOf()?.panes || []) if (shown(p) && p.el?.offsetWidth) p.screen?.fit(); }); }

// ---- a shell
const isMac = () => T.platform === 'darwin', isWindows = () => T.platform === 'win32';
function build(p) {
  p.el = document.createElement('div'); p.el.className = 'term-pane'; p.el.dataset.id = p.id;
  p.el.innerHTML = '<div class="term-pane-head"></div><div class="term-host"></div>';
  if (!makeScreen) { p.el.lastChild.innerHTML = '<p class="error-text pad-10">The terminal\'s packages are missing. Run npm install in the app\'s folder, then start the app again.</p>'; return; }
  p.screen = makeScreen({
    input(text) {
      if (p.state === 'ended') { if (text === '\r') restart(p); return; }
      if (p.state !== 'on') return;
      if (isWindows() && text.includes('\r')) setBusy(p, true); // its next prompt says it's done
      window.electronAPI.termInput(p.id, text);
    },
    size: (cols, rows) => window.electronAPI.termSize(p.id, cols, rows),
    folder(cwd) { if (isWindows()) setBusy(p, false); movedTo(p, cwd); },
    key: (e) => !appKey(e),
    open: (url) => window.open(url),
    openPath: (path, line) => openPath(p, path, line),
  });
}
function setBusy(p, on, program = '') { if (p.busy === on && p.program === program) return; p.busy = on; p.program = program; renderTabs(); renderPaneHeads(); }
function movedTo(p, cwd) { if (!cwd || cwd === p.cwd) return; p.cwd = cwd; remember(); renderHead(); renderPaneHeads(); }

async function start(p) {
  if (p.state !== 'new' || !p.screen) return;
  p.state = 'starting'; p.screen.fit();
  const project = currentProject(), { cols, rows } = p.screen.term;
  p.env = activeEnv(project)?.name || '';
  const r = await window.electronAPI.termStart({ id: p.id, shell: p.shell, cwd: p.cwd, cols, rows, env: activeVars(project) });
  if (!paneOf(p.id)) { window.electronAPI.termKill(p.id); return; } // closed meanwhile
  if (!r.ok) { p.state = 'ended'; p.screen.term.write(`\x1b[31m${r.error.replace(/\n/g, '\r\n')}\x1b[0m\r\nPress Enter to try again.\r\n`); renderTabs(); return; }
  p.state = 'on'; p.startedAt = Date.now(); movedTo(p, r.cwd);
  if (p.screen.term.cols !== cols || p.screen.term.rows !== rows) window.electronAPI.termSize(p.id, p.screen.term.cols, p.screen.term.rows);
  renderTabs();
}
function restart(p) { window.electronAPI.termKill(p.id); const old = p.id; p.id = uid(); p.el.dataset.id = p.id; const t = T.tabs.find((x) => x.panes.includes(p)); if (t.active === old) t.active = p.id; p.state = 'new'; p.busy = false; p.program = ''; p.screen.term.reset(); renderHead(); renderPaneHeads(); return start(p); }

function ended(p, code) {
  p.state = 'ended'; p.busy = false; p.program = '';
  const t = T.tabs.find((x) => x.panes.includes(p));
  // Left with "exit": it goes, unless it's the last one there is or something went wrong.
  if (!code && Date.now() - p.startedAt > 1000 && (t.panes.length > 1 || T.tabs.length > 1)) return closePane(p);
  p.screen.term.write(`\r\n\x1b[2m[The shell ended${code ? ` with code ${code}` : ''}. Press Enter for a new one.]\x1b[0m\r\n`);
  renderTabs(); renderPaneHeads();
}

// Where the shell is and what it runs, asked once it has been quiet for a moment, and again while something runs.
function lookSoon(p, ms = 350) { clearTimeout(p.look); p.look = setTimeout(() => look(p), ms); }
async function look(p) {
  if (p.state !== 'on') return;
  const r = await window.electronAPI.termState(p.id); if (!r.ok || r.gone || !paneOf(p.id)) return;
  movedTo(p, r.cwd);
  if (r.program != null) setBusy(p, !!r.program, r.program);
}

// A path in the output opens in the editor when it's in the project's folder or in a copy of it.
async function openPath(p, path, line) {
  const { openFile } = await import('./actions/files.js');
  const full = path.startsWith('~') ? joinPath(T.home, path.slice(2)) : /^([A-Za-z]:)?[\\/]/.test(path) ? path : joinPath(p.cwd, path);
  const root = currentProject()?.codeFolder;
  if (!root || relPath(root, full) === full) return notify(`${full} is not in this project's folder`, 'error');
  openFile(full, { at: line ? { line, col: 1 } : null });
}

// ---- drawing
function tabsHtml() {
  return T.tabs.map((t, i) => {
    const busy = t.panes.filter((p) => p.busy), on = t.id === T.active;
    return `<div class="term-tab${on ? ' active' : ''}" role="tab" aria-selected="${on}" tabindex="0"
      data-action="term-tab" data-id="${esc(t.id)}" title="${esc(`${t.panes.map((p) => `${p.cwd} (${p.shell}${p.env ? `, variables of ${p.env}` : ''})${p.busy ? `: ${p.program || 'running'}` : ''}`).join('\n')}\nDouble-click to rename`)}">
      ${busy.length ? '<span class="term-tab-dot running" title="Running"></span>' : !on && t.panes.some((p) => p.unseen) ? '<span class="term-tab-dot" title="New output"></span>' : ''}
      <span class="term-tab-name">${esc(tabLabel(t))}</span>${t.panes.length > 1 ? `<span class="hint" title="${t.panes.length} shells side by side">×${t.panes.length}</span>` : ''}${i < 9 && !mac ? `<span class="hint term-tab-key">${i + 1}</span>` : ''}
      <button class="term-tab-close" data-action="term-tab-close" data-id="${esc(t.id)}" title="Close tab${busy.length ? ' (stops what it runs)' : ''}">${icon('close', { size: 12 })}</button></div>`;
  }).join('') + `<button class="btn-ghost small term-tab-new" data-action="term-tab-new" title="New terminal (Ctrl+Shift+T)" ${T.tabs.length >= MAX_TABS ? 'disabled' : ''}>${icon('plus')}</button>`;
}
// Just the tab strip: dots and names.
function renderTabs() { const el = $('term-tabs'); if (el) el.innerHTML = tabsHtml(); }
export const shellKind = () => defaultShell() || '';
export const terminalHome = () => current()?.cwd || T.home;
export function refreshTerminalTabs() { renderTabs(); renderPaneHeads(); }

function renderHead() {
  const el = $('term-head'), p = current(); if (!el || !p) return;
  el.innerHTML = `<div id="term-tabs" class="term-tabs" role="tablist" aria-label="Terminal tabs">${tabsHtml()}</div>
    <span class="hint term-cwd" title="${esc(p.cwd)}">&lrm;${esc(p.cwd)}</span>
    <span class="term-actions">
      <button class="btn-ghost small" data-action="term-split" title="Another shell beside this one (Ctrl+Shift+5)" ${tabOf().panes.length >= MAX_PANES ? 'disabled' : ''}>Split</button>
      <select id="term-shell" title="Shell for new terminals. Choosing another one opens it in a new tab.">${T.shells.map((x) => `<option value="${esc(x.id)}" ${x.id === p.shell ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
      <button class="btn-ghost small" data-action="term-insert-curl" title="Type the open request as a curl command, without running it">Insert request as curl</button>
      <button class="btn-ghost small" data-action="term-menu" title="More">•••</button></span>`;
}
function renderPaneHeads() {
  const t = tabOf(); if (!t) return;
  for (const p of t.panes) if (p.el) p.el.firstChild.innerHTML = t.panes.length < 2 ? '' : `<span class="term-pane-name" title="${esc(p.cwd)}">${esc(placeLabel(p.cwd))}</span><span class="hint">${esc(p.program || (p.busy ? 'running' : p.shell))}</span><span class="grow"></span><button class="term-tab-close" data-action="term-pane-close" data-id="${esc(p.id)}" title="Close this shell">${icon('close', { size: 12 })}</button>`;
}
function markActive() { const t = tabOf(); for (const p of t.panes) p.el?.classList.toggle('active', t.panes.length > 1 && p.id === t.active); }

export function renderTerminal() {
  const el = $('terminal-panel');
  el.style.display = T.open ? '' : 'none';
  const t = tabOf(), body = $('term-body'); if (!T.open || !t || !body) return;
  for (const p of t.panes) { p.unseen = false; if (!p.el) build(p); p.el.style.flexGrow = p.size; }
  const want = t.panes.flatMap((p, i) => (i ? [gutter(p), p.el] : [p.el]));
  if (want.length !== body.children.length || want.some((x, i) => x !== body.children[i])) body.replaceChildren(...want);
  for (const p of t.panes) if (p.screen && !p.screen.term.element) p.screen.term.open(p.el.lastChild);
  renderHead(); renderPaneHeads(); markActive();
  for (const p of t.panes) { p.screen?.fit(); start(p); }
}
const gutter = (p) => (p.gutter ||= Object.assign(document.createElement('div'), { className: 'term-gutter' }));
function focus() { current()?.screen?.term.focus(); }

// The bottom panel shows the terminal, or stops showing it (actions/panel.js).
export async function showTerminal(on) {
  if (!on && !T.open) return;
  if (on) await init();
  T.open = on;
  renderTerminal();
  if (on) focus(); else window.electronAPI.termFocus(false);
}

// ---- tabs and splits
function activate(id) {
  if (!tabOf(id)) return;
  if (T.active !== id && T.find) closeFind();
  T.active = id; remember(); renderTerminal(); focus();
}
const full = () => { if (T.tabs.length < MAX_TABS) return false; notify(`Up to ${MAX_TABS} terminal tabs: close one first`, 'error'); return true; };
// A new one starts where the current one is, with the same shell.
function addTab({ shell = current()?.shell, cwd = current()?.cwd } = {}) { if (!full()) activate(newTab({ panes: [{ shell, cwd }] }).id); }
export function openTerminalAt(cwd) { addTab({ cwd }); }
function split() {
  const t = tabOf(), p = current(); if (!t) return;
  if (t.panes.length >= MAX_PANES) return notify(`Up to ${MAX_PANES} shells side by side`, 'error');
  const made = newPane({ shell: p.shell, cwd: p.cwd, size: p.size / 2 }); p.size /= 2;
  t.panes.splice(t.panes.indexOf(p) + 1, 0, made); t.active = made.id;
  remember(); renderTerminal(); focus();
}
function drop(p) { clearTimeout(p.look); window.electronAPI.termKill(p.id); p.screen?.term.dispose(); p.el?.remove(); }
function closePane(p) {
  const t = T.tabs.find((x) => x.panes.includes(p)); if (!t) return;
  if (t.panes.length < 2) return closeTab(t.id);
  const i = t.panes.indexOf(p), next = t.panes[i ? i - 1 : 1];
  drop(p); t.panes.splice(i, 1); next.size += p.size;
  if (t.active === p.id) t.active = next.id;
  remember(); renderTerminal(); if (T.open && t.id === T.active) focus();
}
function closeTab(id) {
  const t = tabOf(id); if (!t) return;
  const i = T.tabs.indexOf(t), had = t.panes[0];
  T.tabs.splice(i, 1); t.panes.forEach(drop);
  if (!T.tabs.length) newTab({ panes: [{ shell: had.shell, cwd: had.cwd }] });
  if (T.active === id || !tabOf()) T.active = T.tabs[Math.min(i, T.tabs.length - 1)].id;
  remember(); renderTerminal(); if (T.open) focus();
}
const cycle = (by) => { const i = T.tabs.findIndex((t) => t.id === T.active); activate(T.tabs[(i + by + T.tabs.length) % T.tabs.length].id); };
function focusPane(by) { const t = tabOf(), i = t.panes.indexOf(current()); t.active = t.panes[(i + by + t.panes.length) % t.panes.length].id; markActive(); renderHead(); focus(); }

// Runs a command in a tab kept for its folder and shell. One that's still running something is left alone. shell: its name, or '' for the usual one.
const SHELLS = (name) => ({ bash: ['bash', 'gitbash'], 'git-bash': ['gitbash'], powershell: ['powershell', 'pwsh'], pwsh: ['pwsh'] })[name] || [name];
export async function runIn({ name, cwd, shell = '', command }) {
  await init();
  const want = shell.split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase(), id = want ? SHELLS(want).find((x) => T.shells.some((s) => s.id === x)) : defaultShell();
  if (!id) return notify(`This command asks for ${shell}, which wasn't found on this computer`, 'error', 7000);
  const r = DB.settings.mavenSettings ? await window.electronAPI.mavenCommand({ command, settings: DB.settings.mavenSettings, shell: id, cwd }) : { ok: true, command };
  if (!r.ok) return notify(r.error, 'error', 9000);
  let t = null;
  for (const x of T.tabs) {
    const p = x.panes[0]; if (x.name !== name || x.panes.length > 1 || p.shell !== id) continue;
    if (p.state === 'on') await look(p);
    if (p.cwd === cwd && !p.busy) { t = x; break; }
  }
  if (!t && full()) return;
  activate((t || newTab({ name, panes: [{ shell: id, cwd }] })).id);
  return runCommand(r.command);
}
// Types a command into the shell in front, and Enter. A shell that was just opened first shows its prompt.
export async function runCommand(command) {
  const p = current(); if (!p?.screen || !command.trim()) return;
  if (p.state === 'ended') restart(p);
  if (p.state !== 'on' || Date.now() - p.startedAt < 300) await prompted(p);
  if (p.state !== 'on') return;
  p.screen.term.paste(command.replace(/\s+$/, ''));
  p.screen.term.input('\r');
  setBusy(p, true); lookSoon(p); focus();
}
const prompted = (p) => new Promise((resolve) => {
  const done = () => { p.heard = null; clearTimeout(quiet); clearTimeout(limit); resolve(); };
  let quiet = 0; const limit = setTimeout(done, 5000);
  p.heard = () => { clearTimeout(quiet); quiet = setTimeout(done, 200); };
});

// ---- find
function find(step = 0) { const text = $('term-find-text').value, s = current()?.screen; if (!s) return; if (!text) return s.endFind(); const ok = step > 0 ? s.findNext(text) : s.find(text, step < 0); $('term-find-text').classList.toggle('none-found', !ok); }
function openFind() { T.find = true; $('term-find').style.display = ''; const chosen = current()?.screen?.term.getSelection(); if (chosen && !chosen.includes('\n')) $('term-find-text').value = chosen; $('term-find-text').select(); }
function closeFind() { T.find = false; $('term-find').style.display = 'none'; for (const p of tabOf()?.panes || []) p.screen?.endFind(); focus(); }

// ---- keys, copying and pasting
function copy() { const term = current()?.screen?.term; if (!term?.hasSelection()) return false; copyText(term.getSelection()); term.clearSelection(); return true; }
async function paste() { const text = await navigator.clipboard.readText().catch(() => ''); if (text) current()?.screen?.term.paste(text); focus(); }
// Keys the terminal doesn't get. The other ones with Ctrl belong to the shell.
export function appKey(e) {
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
  if (mac && e.metaKey) return true;
  if (ctrl && (e.key === '`' || e.key === 'Tab' || e.key === 'PageUp' || e.key === 'PageDown' || (e.shiftKey && (/^[a-z]$/.test(k) || e.code === 'Digit5' || e.code === 'Backquote')))) return true;
  if (mac) return false;
  if (ctrl && !e.shiftKey && (k === 'j' || k === 'f')) return true;
  // As other Windows terminals do: copy what is selected, or else stop the program.
  if (ctrl && !e.shiftKey && isWindows() && (k === 'v' || (k === 'c' && current()?.screen?.term.hasSelection()))) return true;
  return e.altKey && !e.ctrlKey && (/^[1-9]$/.test(e.key) || (/^Arrow(Left|Right)$/.test(e.key) && tabOf()?.panes.length > 1));
}
// → true when handled. Called for the keys above, pressed in a terminal.
export function onTerminalKey(e) {
  const k = e.key.toLowerCase(), cmd = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
  if (e.ctrlKey && e.shiftKey && k === 't') { addTab(); return true; }
  if (e.ctrlKey && e.shiftKey && e.code === 'Digit5') { split(); return true; }
  if (e.ctrlKey && (e.key === 'PageDown' || e.key === 'PageUp')) { cycle(e.key === 'PageDown' ? 1 : -1); return true; }
  if (cmd && !e.shiftKey && !e.altKey && k === 'f') { openFind(); return true; }
  if (!mac && e.ctrlKey && k === 'c') { copy(); return true; }
  if (!mac && e.ctrlKey && k === 'v') { paste(); return true; }
  if (!mac && e.altKey && /^[1-9]$/.test(e.key)) { const t = T.tabs[+e.key - 1]; if (t) activate(t.id); return true; }
  if (!mac && e.altKey && e.key.startsWith('Arrow')) { focusPane(e.key === 'ArrowRight' ? 1 : -1); return true; }
  return false;
}
// A shell by its id, for the Performance page.
export function shellInfo(id) { const p = paneOf(id); return p && { name: T.tabs.find((t) => t.panes.includes(p)).name || p.program || p.shell, cwd: p.cwd, close: () => closePane(p) }; }
export const inTerminal = (el) => !!el.closest?.('.xterm');

function renameTab(id) {
  const t = tabOf(id); if (!t) return;
  openModal({ title: 'Rename terminal', ok: 'Rename', fields: [{ key: 'name', label: 'Name (empty = its folder and branch)', value: t.name }],
    onOk: (v) => { t.name = v.name.trim(); remember(); renderTabs(); } });
}
const clear = (p) => { p.screen?.term.clear(); focus(); };
const external = async () => { const r = await window.electronAPI.termOpenExternal(current()?.cwd); if (!r.ok) notify('Could not open a terminal: ' + r.error, 'error'); };
const shellItems = (p) => [
  { label: 'Split', hint: 'Ctrl+Shift+5', disabled: tabOf().panes.length >= MAX_PANES, run: split },
  { label: 'Find', hint: mac ? '⌘F' : 'Ctrl+F', run: openFind },
  { label: 'Clear', run: () => clear(p) },
  { label: 'Start the shell again', hint: 'with the variables as they are now', run: () => { restart(p); focus(); } },
];
function paneMenu(p, at) {
  openMenu([{ label: 'Copy', disabled: !p.screen?.term.hasSelection(), run: copy }, { label: 'Paste', run: paste }, { sep: true }, ...shellItems(p), { sep: true }, { label: 'Close this shell', run: () => closePane(p) }], at);
}
function tabMenu(at) {
  const p = current(), folder = currentProject()?.codeFolder;
  openMenu([...shellItems(p), { sep: true }, { label: 'Rename…', run: () => renameTab(T.active) },
    { label: 'New terminal in the project\'s folder', disabled: !folder, run: () => addTab({ cwd: folder }) },
    { label: 'Open the system\'s terminal here', run: external }, { sep: true }, { label: 'Close tab', run: () => closeTab(T.active) }], at);
}

export const terminalActions = {
  'term-external': external,
  'term-tab'(d) { if (d.id !== T.active) activate(d.id); else focus(); },
  'term-tab-new'() { addTab(); },
  'term-tab-close'(d, _el, e) { e?.stopPropagation(); closeTab(d.id); },
  'term-pane-close'(d) { const p = paneOf(d.id); if (p) closePane(p); },
  'term-split': split,
  'term-menu'(_d, el) { tabMenu(el); },
  'term-find-step'(d) { find(+d.dir); },
  'term-find-close': closeFind,
  'term-insert-curl'() {
    const loc = S.req && findReq(S.req.id); if (!loc) return notify('Open a request first', 'error');
    // One line, so the shell gets it as a single command.
    current()?.screen?.term.paste(toCurl(buildRequest(loc)).replace(/ \\\n\s*/g, ' ') + ' -sS -i'); focus();
  },
};

// Another shell opens in a new tab, and is the one new terminals get.
export function selectShell(id) { DB.settings.termShell = id; addTab({ shell: id }); saveDB(); renderHead(); }
