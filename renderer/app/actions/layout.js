// Window frame actions: split view, side panel (Spec / Git / Tools, incl. pop-out), Session toolbar,
// theme and zoom, top-bar menus, notifications, keyboard-shortcut sheet, settings page.
import { onHistorySetting } from './localhistory.js';
import { onPerfSetting } from './perf.js';
import { onMavenSetting } from './maven.js';
import { $, esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { emit } from '../../shared/bus.js';
import { DB, S, saveDB, flushDB, hasPendingSave, findReq, currentProject, currentPlace } from '../store.js';
import { undo as undoEdit, redo as redoEdit } from '../edits.js';
import { onMcpSettingChange } from './mcp.js';
import { setAutoUpdate } from '../update.js';
import { renderAll, renderSplit, renderSidePanel, renderTopbar, renderPage, toolsFrameReady } from '../views/index.js';
import { renderActivityBar, VIEWS } from '../views/activity.js';
import { menus, commandsOf, keyOf, keyLabel } from '../menus.js';
import { openMenu } from '../views/menu.js';
import { openModal } from '../modal.js';
import { setPage } from './core.js';
import { canPopOut } from '../tabwindows.js';
import { sides, remember } from '../groups.js';
import { onNewSide, MIN_SIDE } from '../views/editors.js';
import { showSection } from './panel.js';
import { loadGit, loadRepo } from './git.js';
import { selectActiveEnv } from './envs.js';

const L = () => DB.settings.layout;
const mac = navigator.platform.startsWith('Mac');

// ---- theme / zoom (applied on boot and when changed)
export function applyAppearance() {
  document.documentElement.dataset.theme = DB.settings.theme;
  window.electronAPI.setZoom?.(DB.settings.zoom); if (canPopOut()) window.electronAPI.tabWindow('zoom', { factor: DB.settings.zoom });
  toolsFrameWindowSafe()?.postMessage({ type: 'tools:theme', theme: DB.settings.theme }, '*');
}
const toolsFrameWindowSafe = () => document.querySelector('#side-tools iframe')?.contentWindow || null;

// ---- side panel
export function openSide(tab) {
  Object.assign(L(), { sideOpen: true, sideTab: tab });
  saveDB(); renderSidePanel(); renderTopbar(); renderActivityBar();
  if (tab === 'git') { loadRepo(); if (S.req) loadGit(S.req.id); }
}
function closeSide() { L().sideOpen = false; saveDB(); renderSidePanel(); renderTopbar(); renderActivityBar(); }

// Send text to a tool (e.g. a token to JWT). Goes to the popped-out Tools window if it's open,
// otherwise to the Tools tab of the side panel.
export async function sendToTool(tool, value) {
  const res = await window.electronAPI.toolsSend({ tool, value });
  if (res?.target === 'window') return;
  openSide('tools');
  const win = await toolsFrameReady();
  win.postMessage({ type: 'tools:send', tool, value }, '*');
}

// ---- menus
const IMPORT_ITEMS = () => [
  { label: 'cURL command…', run: () => ACTIONS_REF['import-curl']() },
  { label: 'Collection or environment file (this app, Postman, Insomnia, Bruno)…', run: () => ACTIONS_REF['import-collection']() },
  { label: 'Bruno collection folder…', run: () => ACTIONS_REF['import-bruno']() },
  { sep: true },
  { label: 'OpenAPI spec: find in code folder…', run: () => ACTIONS_REF['specs-find'](), disabled: !currentProject() },
  { label: 'OpenAPI spec: file…', run: () => ACTIONS_REF['specs-add-file'](), disabled: !currentProject() },
  { label: 'OpenAPI spec: from URL…', run: () => ACTIONS_REF['specs-add-url'](), disabled: !currentProject() },
  { sep: true },
  { label: 'api-client.json (project setup file)…', run: () => ACTIONS_REF['config-pick']() },
  { label: 'Requests from an api-client.json…', hint: 'pick which', run: () => ACTIONS_REF['config-import-requests'](), disabled: !currentProject() },
  { label: 'Token source from file…', run: () => { ACTIONS_REF['open-tokens'](); ACTIONS_REF['ts-import'](); } },
  { label: 'Captured login-window traffic → requests…', run: () => import('./io.js').then((m) => m.importCapture()) },
  { label: 'HAR file into the Network list…', hint: 'from browser DevTools', run: () => ACTIONS_REF['import-har']() },
  { label: 'Shell scripts as a pipeline…', hint: '.sh files', run: () => ACTIONS_REF['pipeline-import']() },
  { sep: true },
  { label: 'Restore from backup…', hint: 'pick what', run: () => ACTIONS_REF['backup-restore']() },
];
const PROJECT_ITEMS = () => {
  const p = currentProject(), tasks = currentPlace().tasks.length;
  return [
    { head: p ? p.name : 'No project' },
    { label: 'Environments…', run: () => ACTIONS_REF['open-envs']() },
    { label: `API specs…${p?.specs.length ? ` (${p.specs.length})` : ''}`, run: () => ACTIONS_REF['open-specs']() },
    { label: 'Run collection…', run: () => ACTIONS_REF['open-runner']() },
    { label: `Tasks & logs…${tasks ? ` (${tasks})` : ''}`, run: () => ACTIONS_REF['open-tasks']() },
    { label: 'Project settings…', run: () => ACTIONS_REF['project-settings']({ id: p.id }), disabled: !p },
    { label: `Cookies…${p?.cookieJar.length ? ` (${p.cookieJar.length})` : ''}`, hint: 'kept per site', run: () => ACTIONS_REF['open-cookies'](), disabled: !p },
    { label: 'Git…', hint: 'graph, changes, branches', run: () => ACTIONS_REF['open-git-page'](), disabled: !p },
    { label: 'Database…', run: () => ACTIONS_REF['open-database']() },
    { label: 'Record timeline…', hint: 'one record\'s rows and log lines', run: () => ACTIONS_REF['open-timeline']() },
    { label: 'Fake services…', hint: 'stand-ins that can be slow or fail', run: () => ACTIONS_REF['open-fakes'](), disabled: !p },
    { label: 'AWS Batch…', hint: 'jobs and their CloudWatch logs', run: () => ACTIONS_REF['open-aws']() },
    { label: 'CloudWatch logs…', hint: 'log groups: search and follow', run: () => ACTIONS_REF['open-cloudwatch']() },
    { label: 'S3 files…', hint: 'buckets, folders and what is in a file', run: () => ACTIONS_REF['open-s3']() },
    { label: 'SQS queues…', hint: 'how many messages wait, and dead-letter queues', run: () => ACTIONS_REF['open-sqs']() },
    { label: 'DynamoDB…', hint: 'find items by their key', run: () => ACTIONS_REF['open-ddb']() },
    { label: 'Local AWS…', hint: 'a stand-in for AWS on this computer, with test data', run: () => ACTIONS_REF['open-localaws']() },
    { label: 'Claude chat…', hint: 'through your own AWS account', run: () => ACTIONS_REF['open-claude']() },
    { label: 'Intercepting proxy…', run: () => ACTIONS_REF['open-proxy']() },
    { label: 'Spring Boot Actuator…', hint: 'health, env, mappings, log levels', run: () => ACTIONS_REF['open-actuator']() },
    { label: `Token sources…${DB.tokenSources.length ? ` (${DB.tokenSources.length})` : ''}`, run: () => ACTIONS_REF['open-tokens']() },
    { sep: true },
    { label: 'Save requests to repo', hint: p?.repo?.auto ? 'auto-sync on' : '', run: () => ACTIONS_REF['repo-save'](), disabled: !p },
    { label: 'Load requests from repo…', run: () => ACTIONS_REF['repo-load'](), disabled: !p },
    { label: 'Setup as JSON…', hint: 'see and edit it as text', run: () => ACTIONS_REF['setupjson-project']() },
    { label: 'Apply api-client.json', hint: 'from the code folder', run: () => ACTIONS_REF['config-apply'](), disabled: !p },
    { label: 'Export…', run: () => ACTIONS_REF['export-collection']() },
    { label: 'Export as api-client.json…', hint: 'setup, no secrets', run: () => ACTIONS_REF['config-export'](), disabled: !p },
    { sep: true },
    { label: 'Back up everything…', hint: 'all projects and settings', run: () => ACTIONS_REF['backup-create']() },
  ];
};

// actions/index.js passes the full action table in, so menus can run any action.
let ACTIONS_REF = {};
export const bindActions = (actions) => { ACTIONS_REF = actions; };

export function showShortcuts() {
  const k = (s) => `<span class="kbd">${esc(s)}</span>`, mod = (rest) => keyLabel(`Mod+${rest}`, mac);
  const also = [
    [`${mod('K')} or Shift Shift`, 'Search requests, operations, files, actions, settings and pages (> for actions and settings only)'], [mod('E'), 'Markdown: reading view and back'],
    [keyLabel('Ctrl+Shift+T', mac), 'In the terminal: new tab'], ['F8', 'In a diff or a file: scroll by itself, or pause'], ['?', 'This list'], ['Esc', 'Close dialogs, menus and search'],
    ['Double-click divider', 'Switch side-by-side / stacked'],
  ];
  const parts = menus({ views: VIEWS }).map((m) => [m.label, commandsOf(m.items).filter((x) => keyOf(x, mac)).map((x) => [keyLabel(keyOf(x, mac), mac), x.label])]).filter(([, rows]) => rows.length);
  const html = [...parts, ['Also', also]].map(([title, rows]) => `<h4>${esc(title)}</h4>${rows.map(([key, what]) => `<span>${k(key)}</span><span>${esc(what)}</span>`).join('')}`).join('');
  openModal({ title: 'Keyboard shortcuts', ok: 'Close', wide: true, fields: [], html: `<div class="shortcuts">${html}</div>` });
}

export function setSplit(dir) { L().split = dir; saveDB(); renderSplit(); }

export const layoutActions = {
  'side-toggle'() { if (L().sideOpen) closeSide(); else openSide(L().sideTab); },
  'side-open'(d) { openSide(d.tab); },
  'side-tab'(d) { openSide(d.tab); },
  'side-close'() { closeSide(); },
  'side-toggle-tools'() { if (L().sideOpen && L().sideTab === 'tools') closeSide(); else openSide('tools'); },
  'side-toggle-spec'() { if (L().sideOpen && L().sideTab === 'spec') closeSide(); else openSide('spec'); },
  'side-open-git'() { openSide('git'); },
  'side-toggle-notes'() {
    if (S.notes.popped) return window.electronAPI.openNotesWindow(); // already in their own window: bring it forward
    if (L().sideOpen && L().sideTab === 'notes') closeSide(); else openSide('notes');
  },
  'open-tools'() { openSide('tools'); },
  async 'tools-pop-out'() { await window.electronAPI.openToolsWindow(); closeSide(); },
  'session-toggle'() { L().session = !L().session; saveDB(); renderAll(); },
  // The Network list lives in the Session toolbar, so it's shown first.
  // Undo / redo of edits (edits.js): the items that changed in the last save go back as they were.
  'undo-edit'() { undoRedo('undo'); },
  'redo-edit'() { undoRedo('redo'); },
  'import-har'() { if (!L().session) { L().session = true; saveDB(); renderAll(); } emit('import-har'); },
  'open-settings'() { setPage('settings'); },
  'zoom-reset'() { DB.settings.zoom = 1; saveDB(); applyAppearance(); renderPage('settings'); },
  'menu-import'(_d, el) { openMenu(IMPORT_ITEMS(), el); },
  'menu-project'(_d, el) { openMenu(PROJECT_ITEMS(), el); },
  'status-env'(_d, el) {
    const p = currentProject(); if (!p) return;
    openMenu([{ head: 'Environment' }, { label: (p.activeEnv ? '' : '✓ ') + 'No environment', run: () => selectActiveEnv('') },
      ...p.envs.map((e) => ({ label: (e.id === p.activeEnv ? '✓ ' : '') + e.name, run: () => selectActiveEnv(e.id) })),
      { sep: true }, { label: 'Edit environments…', run: () => ACTIONS_REF['open-envs']() }], el);
  },
  shortcuts() { showShortcuts(); },
  'welcome-new-project'() { showSection('projects'); $('new-project-input')?.focus(); notify('Type a project name in the sidebar and press Enter'); },
  'welcome-find-specs'() {
    if (!currentProject()) { notify('Create or select a project first', 'error'); $('new-project-input')?.focus(); return; }
    ACTIONS_REF['specs-find']();
  },
};

function undoRedo(which) {
  if (hasPendingSave()) flushDB(); // the edit just made is the step to undo
  const what = (which === 'undo' ? undoEdit : redoEdit)(DB, flushDB);
  if (!what) return notify(which === 'undo' ? 'Nothing to undo' : 'Nothing to redo', 'info', 2500);
  S.tabs = S.tabs.filter((t) => findReq(t.id));
  if (S.req && !findReq(S.req.id)) S.req = S.tabs[0] ? findReq(S.tabs[0].id)?.r || null : null;
  renderAll();
  notify(`${which === 'undo' ? 'Undid' : 'Redid'} changes to ${what}`, 'info', 5000, { label: which === 'undo' ? 'Redo' : 'Undo', run: () => undoRedo(which === 'undo' ? 'redo' : 'undo') });
}

// ---- settings page inputs ('input' / 'change' events)
export function onSettingsInput(el) {
  if (onMavenSetting(el)) return true;
  if (el.id === 'set-ai-instructions') { DB.settings.aiPrompt.instructions = el.value; saveDB(); return true; }
  if (el.id === 'set-zoom') { DB.settings.zoom = Number(el.value); $('set-zoom-label').textContent = Math.round(DB.settings.zoom * 100) + '%'; applyAppearance(); saveDB(); return true; }
  return false;
}
// Encrypting secrets on disk (Settings → Privacy, main/vault.js): saving rewrites db.json, accounts.json and the
// proxy's CA key the new way; then the status line is refreshed.
export async function setEncryption(on) {
  DB.settings.encryptSecrets = !!on;
  flushDB();
  await loadSecretsStatus();
  const st = S.secretsStatus;
  notify(on ? (st?.active ? `Secrets are encrypted with ${st.backend}` : 'This computer offers no secret protection: secrets stay plain text') : 'Secrets are now stored as plain text, readable by your user account only', on && !st?.active ? 'error' : 'info', 7000);
  renderAll();
}
export async function loadSecretsStatus() {
  // The main process seals on save; give the save a moment before asking.
  await new Promise((r) => setTimeout(r, 50));
  try { S.secretsStatus = await window.electronAPI.secretsStatus(); } catch { S.secretsStatus = null; }
}

export function onSettingsChange(el) {
  if (onHistorySetting(el) || onPerfSetting(el)) return true;
  if (el.id === 'set-encrypt') { setEncryption(el.checked); return true; }
  if (onMcpSettingChange(el)) return true;
  if (el.id === 'set-auto-update') { setAutoUpdate(el.checked); saveDB(); return true; }
  if (el.dataset.aiSection) { DB.settings.aiPrompt[el.dataset.aiSection] = el.checked; saveDB(); return true; }
  if (el.name === 'set-theme') { DB.settings.theme = el.value; applyAppearance(); }
  else if (el.name === 'set-split') L().split = el.value;
  else if (el.id === 'set-side') L().sideOpen = el.checked;
  else if (el.id === 'set-session') L().session = el.checked;
  else return false;
  saveDB(); renderAll();
  return true;
}

// ---- drag handles: request/response divider, side panel edge
export function wireLayoutDrag() {
  const drag = (handle, onMove, onEnd) => {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      handle.classList.add('dragging'); document.body.style.userSelect = 'none';
      const move = (ev) => onMove(ev);
      const up = () => { handle.classList.remove('dragging'); document.body.style.userSelect = ''; removeEventListener('mousemove', move); removeEventListener('mouseup', up); onEnd(); };
      addEventListener('mousemove', move); addEventListener('mouseup', up);
    });
  };
  const ws = $('workspace');
  drag($('split-handle'), (e) => {
    const r = ws.getBoundingClientRect();
    L().ratio = getComputedStyle(ws).flexDirection === 'row' ? /* stacked when it's narrow */ (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
    renderSplit();
  }, saveDB);
  $('split-handle').addEventListener('dblclick', () => setSplit(L().split === 'row' ? 'column' : 'row'));
  // Between two sides: what one gets the other gives, and the rest stay as they are.
  onNewSide((handle, i) => {
    drag(handle, (e) => {
      const els = [...document.querySelectorAll('#editors .editor-group')], all = sides(), widths = all.map((_, n) => els[n].offsetWidth);
      const pair = widths[i - 1] + widths[i], least = Math.min(pair / 2, all.length > 2 ? MIN_SIDE : pair * 0.15);
      widths[i - 1] = Math.min(pair - least, Math.max(least, e.clientX - els[i - 1].getBoundingClientRect().left)); widths[i] = pair - widths[i - 1];
      const total = widths.reduce((a, b) => a + b);
      for (const [n, g] of all.entries()) { g.size = widths[n] / total; els[n].style.flexGrow = g.size; }
    }, remember);
    handle.addEventListener('dblclick', () => { for (const g of sides()) delete g.size; renderAll(); });
  });
  drag($('panel-resize'), (e) => {
    const r = $('editors').parentElement.getBoundingClientRect();
    L().panelHeight = Math.round(Math.min(r.height - 120, Math.max(90, r.bottom - e.clientY)));
    $('bottom-panel').style.height = `${L().panelHeight}px`;
  }, saveDB);
  drag($('side-resize'), (e) => {
    L().sideWidth = Math.max(260, Math.min(innerWidth * 0.7, innerWidth - e.clientX));
    $('side-panel').style.width = L().sideWidth + 'px';
  }, saveDB);
  // The OS colour scheme can change while "system" is selected; CSS handles it, Tools follows.
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyAppearance);
}
