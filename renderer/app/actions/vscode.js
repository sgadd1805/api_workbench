// The VS Code page: turning the editor on (main/vscode.js), and its frame. The frame stays in one place in the document, above the
// page's slot, because moving it or drawing it again would load the editor again.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { DB } from '../store.js';
import { showing, isOpen, pageKey } from '../groups.js';
import { renderPage, pageEl } from '../views/index.js';
import { V, projectFolder } from '../views/vscode.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { setPage } from './core.js';

const api = async (op, args) => { const r = await window.electronAPI.vscode(op, args); if (r && !r.ok) notify(r.error, 'error', 8000); return r; };
const layer = () => $('vscode-layer');
const frame = () => layer().firstElementChild;

// A path as the editor's address has it: C:\x is /c:/x there.
export const inAddress = (folder) => { const p = folder.replaceAll('\\', '/'); return p.startsWith('/') ? p : `/${p}`; };
const addressOf = (folder) => `${V.state.url}/?${folder ? `folder=${encodeURIComponent(inAddress(folder))}` : 'ew=true'}`;

async function show(folder) {
  await window.electronAPI.vscode('start', { theme: DB.settings.theme }); // it runs: only tells it the theme to draw in
  let el = frame();
  if (!el) { el = document.createElement('iframe'); el.title = 'VS Code'; el.allow = 'clipboard-read; clipboard-write'; layer().append(el); }
  if (V.state.phase === 'running') el.src = addressOf(folder);
}

let drawing = false;
// The frame goes where the slot is. Another tab in front hides it and leaves it running.
function place() {
  const el = layer(), slot = V.state?.phase === 'running' && showing('vscode') ? $('vs-slot') : null;
  if (slot && !frame() && !drawing) { drawing = true; show(projectFolder() || V.state.folder).finally(() => { drawing = false; }); }
  el.hidden = !slot; if (!slot) return;
  if (el.ownerDocument !== slot.ownerDocument) slot.ownerDocument.body.append(el); // its tab is in another window now: the editor loads again there, with what wasn't saved
  const r = slot.getBoundingClientRect();
  Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}
let sizes = null, watched = null;

// After every full draw
export function followVscode() {
  if (!V.state) return;
  if (!isOpen(pageKey('vscode')) && ['running', 'starting'].includes(V.state.phase)) { frame()?.remove(); window.electronAPI.vscode('stop'); }
  const el = pageEl('vscode');
  if (el !== watched) { if (watched) sizes.unobserve(watched); if (el) (sizes ||= new ResizeObserver(place)).observe(el); watched = el; }
  place();
}

function take(state) {
  const was = V.state?.phase; V.state = state;
  if (state.phase !== 'running') frame()?.remove();
  if (showing('vscode')) { renderPage('vscode'); place(); }
  if (was !== state.phase) renderPage('settings');
}

export async function initVscode() {
  if (!window.electronAPI.vscode) return;
  const state = await window.electronAPI.vscode('state').catch(() => null);
  if (!state?.ok) return; // another program shows these pages
  window.electronAPI.onVscodeState(take); take(state);
  window.addEventListener('resize', place);
  // While something is dragged outside the frame, the frame would take the pointer.
  const through = (on) => () => layer().classList.toggle('through', on);
  for (const [name, on] of [['pointerdown', true], ['dragstart', true], ['pointerup', false], ['pointercancel', false], ['dragend', false], ['drop', false], ['blur', false]]) window.addEventListener(name, (e) => { if (name !== 'pointercancel' || !e.pointerType || e.pointerType !== 'mouse') through(on)(); }, true);
  if (showing('vscode')) start();
}
async function start() { if (V.state?.installed && V.state.phase === 'stopped') await api('start', { theme: DB.settings.theme }); }

export async function openInVscode(file, line = 0) {
  setPage('vscode');
  if (!V.state?.installed) return;
  await start();
  const r = await api('open', { file, line });
  if (r?.ok && !r.opened) notify('VS Code didn\'t open the file', 'error');
}

export const vscodeActions = {
  'open-vscode'() { setPage('vscode'); return start(); },
  async 'vscode-install'() {
    if (V.state?.phase === 'running') { openModal({ title: 'Update the editor?', ok: 'Update', cancel: true, fields: [], hint: 'The editor closes while the new version is downloaded. Your plugins and settings stay.', onOk: () => { install(); } }); return; }
    await install();
  },
  'vscode-cancel'() { return api('cancel'); },
  'vscode-start': start,
  'vscode-stop'() { frame()?.remove(); return api('stop'); },
  'vscode-folder'() { show(projectFolder()); },
  async 'vscode-pick'() { const folder = await window.electronAPI.pickFolder(); if (folder) show(folder); },
  'vscode-plugins'(_d, el) {
    openMenu([{ head: 'Plugins' }, { label: 'From the Open VSX store', hint: 'the Extensions icon in VS Code', run: () => api('command', { id: 'workbench.view.extensions' }) },
      { label: 'From a .vsix file…', run: () => api('command', { id: 'workbench.extensions.action.installVSIX' }) }], el);
  },
  'vscode-remove'() {
    openModal({ title: 'Remove the VS Code editor?', ok: 'Remove', cancel: true, fields: [], hint: 'The editor, the plugins you installed in it and their data are deleted from this computer. Your project\'s files stay.',
      async onOk() { frame()?.remove(); const r = await api('remove'); if (r?.ok) notify('The VS Code editor was removed'); } });
  },
};
async function install() { const r = await api('install'); if (r?.ok && r.phase === 'stopped' && !r.error && isOpen(pageKey('vscode'))) await start(); }
