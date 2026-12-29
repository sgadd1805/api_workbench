// The VS Code page (main/vscode.js runs the editor): what it says before there is one, and the bar above it. The editor itself is a
// frame laid over #vs-slot (actions/vscode.js).
import { esc } from '../../shared/html.js';
import { currentProject } from '../store.js';
import { baseName } from '../files.js';

// The last state from the main process
export const V = { state: null };
// Not where VS Code shows these pages itself, in this app's extension for it.
export const hasEditor = () => !globalThis.location?.protocol || globalThis.location.protocol === 'file:';

const mb = (n) => `${Math.round(n / 1e6)} MB`;
export const projectFolder = () => currentProject()?.codeFolder || '';
export const sameFolder = (a, b) => { const plain = (x) => String(x || '').replaceAll('\\', '/').replace(/\/+$/, '').replace(/^[a-z]:/i, (m) => m.toLowerCase()); return plain(a) === plain(b); };

const button = (action, label, more = '') => `<button class="btn-ghost small" data-action="${action}" ${more}>${label}</button>`;
const problem = (s) => (s.error ? `<p class="warn-text" role="alert">${esc(s.error)}</p>` : '');
const downloading = (s) => `<p>${s.phase === 'unpacking' ? 'Unpacking the editor…' : `Downloading the editor: ${mb(s.got)} of ${mb(s.bytes)}`}</p>
    <progress max="${s.bytes}" value="${s.phase === 'unpacking' ? s.bytes : s.got}" aria-label="Download"></progress>${s.phase === 'downloading' ? `<div>${button('vscode-cancel', 'Cancel')}</div>` : ''}`;

function introHtml(s) {
  if (!s.supported) return '<p>There is no VS Code editor for this kind of computer.</p>';
  return `<p>A full VS Code editor on a page of its own, so that you can use VS Code plugins here: language support, themes, linters, debuggers and more.</p>
    <ul>
      <li><b>The editor</b> is VSCodium, the open source version of VS Code without Microsoft's additions. Turning this on downloads it from GitHub (${mb(s.bytes)}, about 330 MB on disk).</li>
      <li><b>Plugins</b> come from the Open VSX store, or from a .vsix file. Microsoft allows the plugins of its own store only in its own products, so a few aren't there, such as Pylance and GitHub Copilot.</li>
      <li><b>A plugin is a program that runs as you.</b> It can use the network, and read your files, including this app's data. Install only plugins you trust.</li>
      <li><b>The editor itself</b> sends no telemetry and doesn't look for updates. It contacts the store when you open its Extensions view; a plugin's description there can load pictures from other sites.</li>
    </ul>${problem(s)}
    <div><button class="btn-primary" data-action="vscode-install">Download and turn on</button></div>`;
}

export function vscodePageHtml() {
  const s = V.state; if (!s) return '';
  if (s.phase === 'running') {
    const own = projectFolder(), other = own && !sameFolder(own, s.folder);
    return `<div class="vs-page"><div class="vs-bar"><span class="hint grow" title="${esc(s.folder)}">${s.folder ? esc(baseName(s.folder.replaceAll('\\', '/'))) : 'No folder open'}</span>
      ${other ? button('vscode-folder', `Open ${esc(baseName(own.replaceAll('\\', '/')))}`, `title="${esc(own)}"`) : ''}${button('vscode-pick', 'Open folder…')}${button('vscode-plugins', 'Plugins…')}
      ${s.newer ? button('vscode-install', 'Update the editor…', `title="${mb(s.bytes)} from GitHub"`) : ''}${button('vscode-stop', 'Stop', 'title="Ends the editor and its plugins, and frees their memory"')}</div><div id="vs-slot"></div></div>`;
  }
  const busy = ['downloading', 'unpacking'].includes(s.phase);
  return `<div class="page-head"><h3>VS Code</h3></div><div class="vs-intro">${busy ? downloading(s) : s.phase === 'starting' ? '<p>Starting the editor…</p>'
    : s.installed ? `<p>The editor isn't running.</p>${problem(s)}<div><button class="btn-primary" data-action="vscode-start">Start</button></div>` : introHtml(s)}</div>`;
}

export function vscodeSettingsHtml() {
  const s = V.state; if (!s) return '';
  const now = { off: 'Off', downloading: 'Downloading…', unpacking: 'Unpacking…', starting: 'Starting…', running: 'Running', stopped: 'On, not running' }[s.phase];
  return `<h4 class="section-title">VS Code page</h4><div class="spec-row"><span class="w-110 hint">Editor</span><span>${now}${s.installed ? ` (VSCodium ${esc(s.installed)})` : ''}</span>
      ${button('open-vscode', s.installed ? 'Open' : 'Set up…')}${s.installed ? button('vscode-remove', 'Remove…') : ''}</div>
    <p class="hint">Off until you turn it on. Its plugins are programs that run as you and can use the network.</p>`;
}
