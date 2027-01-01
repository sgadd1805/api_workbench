// Navigation, tabs and sending, used by several action groups and by events.js.
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, findReq, activeTab, activateTab, tabFor, addRequest, addProject, project, currentProject } from '../store.js';
import { closeKey, isReq, isFile, isChat, idOf, currentKey, showing, reqKey } from '../groups.js';
import { recordHistory } from '../history.js';
import { ensureProjectSpecs } from '../openapi/registry.js';
import { attachValidation } from '../verify.js';
import { loadGit, loadRepo } from './git.js';
import { waitForTasks } from './tasks.js';
import { send, newSendId, cancelSend } from '../http.js';
import { renderAll } from '../views/index.js';
import { sendStreamRequest } from './protocols.js';
import { openFile, askUnsaved, filesClosed } from './files.js';
import { noteClosed } from '../tabhistory.js';
import { LATE } from '../logwatch.js';
import { forgetValues } from '../settingscheck.js';
import { openModal } from '../modal.js';

// Opens the request in its tab (creating the tab if needed) and shows the editor.
export function openReq(id) {
  if (!activateTab(id)) return;
  S.page = 'request';
  renderAll();
  // The Spec tab and its badge need the project's spec documents; render again once they've loaded.
  ensureProjectSpecs(findReq(id)?.p).then((loaded) => { if (loaded && S.req?.id === id) renderAll(); });
  const { sideOpen, sideTab } = DB.settings.layout;
  if (sideOpen && sideTab === 'git') { loadRepo(); loadGit(id); }
}

// Assertions, snapshot and spec checks on a finished send (verify.js), re-exported for the action groups.
export { attachValidation };

const loaded = new Set(); // pages that were opened by their own action, which reads what they need
export function setPage(page) { S.page = page; if (page !== 'request') loaded.add(page); renderAll(); }

// Files with unsaved changes are asked about first.
export function closeTabs(keys) { if (!askUnsaved(keys, () => closeNow(keys))) closeNow(keys); }
function closeNow(keys) {
  noteClosed(keys);
  for (const key of keys) { const tab = closeKey(key); if (tab?.sending) cancelSend(tab.sending); }
  filesClosed(keys);
  if (keys.includes('p:settingscheck')) for (const id of forgetValues()) window.electronAPI.settingsCheck('cancel', { id }); // its values are kept only while it's open
  renderAll();
}

// A page's own action reads its data; a tab kept from the last start needs that once. (bindPages: actions/index.js.)
const PAGE_ACTION = { projects: 'open-projects', morning: 'open-morning', dashboard: 'open-dashboard', envs: 'open-envs', accounts: 'open-test-accounts', specs: 'open-specs', tokens: 'open-tokens', tasks: 'open-tasks', runner: 'open-runner', load: 'open-load', fuzz: 'open-fuzz',
  audio: 'open-audio', database: 'open-database', timeline: 'open-timeline', fakes: 'open-fakes', aws: 'open-aws', jobschedules: 'open-jobschedules', cloudwatch: 'open-cloudwatch', s3: 'open-s3', sqs: 'open-sqs', ddb: 'open-ddb', cause: 'open-cause', hang: 'open-hang', settingscheck: 'open-settingscheck', releasecheck: 'open-releasecheck', localaws: 'open-localaws', claude: 'open-claude', claudesetup: 'open-claudesetup', knowledge: 'open-knowledge', compose: 'open-compose', git: 'open-git-page', branches: 'open-branches', stories: 'open-stories', versions: 'open-versions', mdhistory: 'open-mdhistory', space: 'open-space', performance: 'open-performance', vscode: 'open-vscode', gitlab: 'open-gitlab', rally: 'open-rally', vault: 'open-vault', meetnotes: 'open-meetnotes', proxy: 'open-proxy', actuator: 'open-actuator', setupjson: 'open-setupjson' };
let actions = {};
export const bindPages = (table) => { actions = table; };

export function showTab(key) {
  if (isReq(key)) return openReq(idOf(key));
  if (isFile(key)) return openFile(idOf(key), { keep: true });
  if (isChat(key)) return actions['chat-show']({ id: idOf(key) });
  const page = idOf(key);
  if (!loaded.has(page) && actions[PAGE_ACTION[page]]) { loaded.add(page); return actions[PAGE_ACTION[page]]({}); }
  return setPage(page);
}

// At start: each page on screen reads its data, the one in front last.
export async function loadShownPages() {
  const front = S.groups[S.focus].active;
  const pages = S.groups.map((g) => g.active).filter((k) => k && !isReq(k)).sort((a, b) => (a === front) - (b === front));
  for (const key of pages) await showTab(key);
  if (front && front !== currentKey()) showTab(front);
}

// Ctrl+Tab / Ctrl+Shift+Tab, within the group in front
export function cycleTab(step) {
  const { tabs, active } = S.groups[S.focus] || { tabs: [] };
  if (tabs.length) showTab(tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]);
}

// A request belongs to a project: then(project) gets the one in front, or the one chosen here, which can be new.
export function withRequestProject(then) {
  const p = currentProject(); if (p) return then(p);
  const go = (to) => { S.projectId = to.id; S.projectOpen[to.id] = true; saveDB(); renderAll(); then(to); };
  openModal({ title: 'Which project is the request for?', ok: 'Go on', hint: 'Requests are kept in a project.', fields: [
    ...(DB.projects.length ? [{ key: 'project', label: 'Project', type: 'select', value: DB.projects[0].id, options: [...DB.projects.map((x) => ({ value: x.id, label: x.name })), { value: '', label: 'A new one' }] }] : []),
    { key: 'name', label: 'Name of the new project', value: 'My requests', ...(DB.projects.length && { when: ['project', ''] }) }],
  onOk: (v) => go(project(v.project) || addProject(v.name.trim() || 'My requests')) });
}

// "+" in the tab bar: a new request next to the active one (same folder), else in the current project.
export function newRequestTab() {
  const loc = S.req && findReq(S.req.id);
  const p = loc?.p || currentProject();
  if (!p) return notify('Create a project first', 'error');
  const r = addRequest(p, loc?.f || null);
  if (loc?.f) S.folderOpen[loc.f.id] = true;
  S.projectOpen[p.id] = true;
  saveDB(); openReq(r.id);
}

// Sends the active tab's request. The result lands in that tab even if you've switched away meanwhile.
export async function sendCurrent() {
  const loc = S.req && findReq(S.req.id), tab = activeTab();
  if (!loc || !tab || tab.sending) return;
  if (sendStreamRequest()) return; // WebSocket / SSE: connect, or send the composed message
  const id = newSendId();
  tab.sending = id; renderAll();
  await waitForTasks(loc.p); // a local service that's still starting
  const ranFrom = Date.now();
  const res = await attachValidation(loc, await send(loc, id, { signIn: true }));
  // For log watch: which flagged lines arrived while this ran (re-checked once late lines are in).
  Object.assign(res, { ranFrom, ranTo: Date.now() });
  setTimeout(() => { if (activeTab()?.response === res && showing('request')) renderAll(); }, LATE + 200);
  if (tab.sending === id) tab.sending = null;
  recordHistory(loc, res);
  tab.response = res; tab.historyBase = 1;
  tab.unseen = !S.groups.some((g) => g.active === reqKey(tab.id)) && !!tabFor(tab.id);
  renderAll();
}

export function cancelCurrent() { const tab = activeTab(); if (tab?.sending) cancelSend(tab.sending); }

