// Updates of the installed app (main/update.js): what the status bar, Settings and the Help menu say about them.
import { esc } from '../shared/html.js';
import { notify } from '../shared/notify.js';
import { DB, places } from './store.js';
import { taskInfo } from './tasks.js';
import { openModal } from './modal.js';

const api = () => window.electronAPI;
// The last state from the main process; null where there's no updater (the VS Code extension shows these pages too)
export const U = { state: null };
// Off until it's turned on: the app contacts nothing that it wasn't asked to.
export const looksByItself = () => DB.settings.autoUpdate === true;

let told = '';
function take(state, redraw) {
  U.state = state;
  const key = `${state.phase} ${state.version}`;
  if (key !== told && state.phase === 'ready') notify(`API Workbench ${state.version} is ready. It is installed when you quit.`, 'info', 12000, { label: 'Restart to update', run: restartToUpdate });
  if (key !== told && state.phase === 'available') notify(`API Workbench ${state.version} is out`, 'info', 12000, { label: 'Download', run: () => api().updateReleases() });
  told = key;
  redraw();
}

// redraw(): the status bar and Settings
export async function initUpdates(redraw) {
  if (!api().updateState) return;
  const state = await api().updateState();
  if (!state) return; // whatever shows these pages has its own updates
  api().onUpdateState((now) => take(now, redraw));
  take(state, redraw);
  api().updateAutomatic(looksByItself());
}

export function setAutoUpdate(on) { DB.settings.autoUpdate = !!on; api().updateAutomatic?.(!!on); }

// Asks first when that would stop something.
export function restartToUpdate() {
  const tasks = places().flatMap((p) => p.tasks || []).filter((t) => ['ready', 'starting'].includes(taskInfo(t.id).state));
  if (!tasks.length) return api().updateRestart();
  openModal({ title: 'Restart to update?', hint: `This stops ${tasks.map((t) => t.name || 'a task').join(', ')}. Without restarting now, the update is installed when you quit.`, fields: [], cancel: true, ok: 'Restart', onOk: () => api().updateRestart() });
}

export async function checkForUpdates() {
  const s = await api().updateCheck();
  if (!s) { notify('VS Code updates this extension, from its Extensions view'); return; }
  if (s.how === 'source') notify('This copy runs from its source: update it with git pull, then npm install', 'info', 7000);
  else if (s.error) notify(`Couldn't look for updates: ${s.error}`, 'error', 8000);
  else if (s.phase === 'idle') notify(`API Workbench ${s.current} is the newest version`);
  else if (s.phase === 'downloading') notify(`Downloading API Workbench ${s.version}`);
}

export function updateStatusItem() {
  const s = U.state;
  if (s?.phase === 'ready') return `<button class="status-item" data-action="update-restart" title="API Workbench ${esc(s.version)} is ready. It is installed when you quit, or now.">Restart to update</button>`;
  if (s?.phase === 'available') return `<button class="status-item" data-action="update-releases" title="Opens the download page">Version ${esc(s.version)} is out</button>`;
  return '';
}

export function updateSettingsHtml() {
  const s = U.state; if (!s) return '';
  const row = (inner) => `<h4 class="section-title">Updates</h4><div class="spec-row"><span class="w-110 hint">Version ${esc(s.current)}</span>${inner}</div>`;
  if (s.how === 'source') return row('<span class="hint">Runs from its source, so it is updated with <code>git pull</code> and <code>npm install</code>.</span>');
  const now = { checking: 'Looking for a new version…', downloading: `Downloading ${esc(s.version)}: ${s.percent}%`, ready: `${esc(s.version)} is ready. It is installed when you quit.`, available: `${esc(s.version)} is out.` }[s.phase]
    || (s.error ? `<span class="warn-text">Couldn't look for updates: ${esc(s.error)}</span>` : s.at ? `Newest version. Looked at ${esc(new Date(s.at).toLocaleTimeString())}.` : '');
  const button = s.phase === 'ready' ? '<button class="btn-ghost small" data-action="update-restart">Restart to update</button>'
    : s.phase === 'available' ? '<button class="btn-ghost small" data-action="update-releases">Download…</button>'
      : `<button class="btn-ghost small" data-action="update-check" ${s.phase === 'idle' ? '' : 'disabled'}>Check now</button>`;
  return row(`<label><input type="checkbox" id="set-auto-update" ${looksByItself() ? 'checked' : ''}/> ${s.how === 'auto' ? 'Download new versions by itself' : 'Look for new versions by itself'}</label> ${button}<span class="hint">${now}</span>`)
    + (s.how === 'manual' ? '<p class="hint">This installation can\'t replace itself: download the new version and install it over this one.</p>' : '');
}

export const updateActions = {
  'update-check': checkForUpdates,
  'update-restart': restartToUpdate,
  'update-releases'() { api().updateReleases(); },
};
