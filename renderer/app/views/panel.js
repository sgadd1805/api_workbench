// The bottom panel: the terminal (terminal.js), live logs, recorded runs, what was sent, and the app's messages.
// actions/panel.js opens it and switches tabs.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { notifications, unseenErrors } from '../../shared/notify.js';
import { stateChip, logEntriesHtml } from '../../shared/logview.js';
import { DB, S, currentProject } from '../store.js';
import { taskInfo, logLines } from '../tasks.js';
import { historyEntries } from '../history.js';
import { unseenCount } from '../logwatch.js';
import { duration, runWhen, runStateHtml } from './runs.js';

export const PANEL_TABS = [['terminal', 'Terminal'], ['logs', 'Logs'], ['runs', 'Runs'], ['network', 'Network'], ['messages', 'Messages']];
const L = () => DB.settings.layout;
export const panelShows = (tab) => L().panelOpen && L().panelTab === tab;
const MAX_ROWS = 300;
const none = (text) => `<p class="hint pad-10">${text}</p>`;

const sources = (p) => (p ? [...p.tasks.map((t) => ({ task: true, item: t })), ...p.logSources.map((s) => ({ task: false, item: s }))] : []);
export const panelLog = () => { const all = sources(currentProject()); return (all.find((x) => x.item.id === S.panel.logId) || all[0])?.item.id || null; };

const logLinesHtml = () => logEntriesHtml(logLines(panelLog()), { filter: S.panel.filter, minLevel: S.panel.level });

function logsHtml() {
  const all = sources(currentProject()), id = panelLog();
  if (!all.length) return none('This project has no tasks or log sources yet. Add one on the Tasks page to see its log here.');
  return `<div class="panel-split"><div class="panel-list" data-scroll="panel-sources">${all.map(({ task, item }) => `<div class="sidebar-item${item.id === id ? ' active' : ''}" data-action="panel-log" data-id="${esc(item.id)}"><span class="item-name">${esc(item.name)}</span>${stateChip(task ? taskInfo(item.id).state : item.running ? 'ready' : 'stopped')}</div>`).join('')}</div>
    <div id="panel-log" class="log-view" tabindex="0" aria-label="Log">${logLinesHtml()}</div></div>`;
}

function runsHtml() {
  const list = S.runs.list, p = currentProject();
  if (S.runs.error) return `<p class="error-text pad-10">${esc(S.runs.error)}</p>`;
  if (!list) return none('Reading…');
  if (!list.length) return none('No recorded runs. Turn on recording in a task\'s settings to keep each run\'s log, exit code and row changes.');
  const name = (id) => p?.tasks.find((t) => t.id === id)?.name || '';
  return `<table class="panel-table"><thead><tr><th>Task</th><th>Started</th><th>Result</th><th>Took</th></tr></thead><tbody>${list.slice(0, MAX_ROWS).map((r) => `<tr data-action="panel-run" data-id="${esc(r.id)}" data-task="${esc(r.taskId)}">
      <td>${esc(name(r.taskId))}</td><td>${esc(runWhen(r.startedAt))}</td><td>${runStateHtml(r)}</td><td>${esc(duration(r))}</td></tr>`).join('')}</tbody></table>`;
}

function networkHtml() {
  const list = historyEntries().slice(0, MAX_ROWS);
  if (!list.length) return none('Nothing sent yet.');
  return `<table class="panel-table"><thead><tr><th>Time</th><th>Method</th><th>URL</th><th>Status</th><th>Took</th></tr></thead><tbody>${list.map((e) => `<tr data-action="history-open" data-id="${esc(e.id)}">
      <td>${esc(new Date(e.at).toLocaleTimeString())}</td><td><span class="method-tag m-${esc(e.method)}">${esc(e.method)}</span></td><td class="panel-url" title="${esc(e.url)}">${esc(e.url)}</td>
      <td>${e.error ? `<span class="status-err" title="${esc(e.error)}">failed</span>` : `<span class="${e.response.status < 400 ? 'status-ok' : 'status-err'}">${esc(e.response.status)}</span>`}</td><td>${e.response?.time != null ? `${esc(e.response.time)} ms` : ''}</td></tr>`).join('')}</tbody></table>`;
}

function messagesHtml() {
  const list = notifications();
  return list.length ? list.map((n) => `<div class="notif ${n.kind}"><span class="hint">${new Date(n.at).toLocaleTimeString()}</span> ${esc(n.message)}</div>`).join('') : none('Nothing yet.');
}

const BODY = { logs: logsHtml, runs: runsHtml, network: networkHtml, messages: messagesHtml };

function headHtml() {
  const { panelTab } = L(), p = currentProject();
  const badge = { logs: p ? unseenCount(p.id) : 0, messages: unseenErrors() };
  const extra = panelTab === 'logs' ? `<input type="text" id="panel-filter" placeholder="Filter lines…" value="${esc(S.panel.filter)}" spellcheck="false"/>
      <select id="panel-level" aria-label="Lowest level">${['all', 'INFO', 'WARN', 'ERROR'].map((l) => `<option value="${l}" ${S.panel.level === l ? 'selected' : ''}>${l === 'all' ? 'All levels' : l + '+'}</option>`).join('')}</select>`
    : panelTab === 'messages' ? '<button class="btn-ghost small" data-action="notifications-clear">Clear all</button>' : '';
  return `<div class="tabs panel-tabs" role="tablist">${PANEL_TABS.map(([id, label]) => `<button class="tab${id === panelTab ? ' active' : ''}" role="tab" aria-selected="${id === panelTab}" data-action="panel-tab" data-tab="${id}">${label}${badge[id] ? ` <span class="badge-err">${badge[id]}</span>` : ''}</button>`).join('')}</div>
    <span class="grow"></span>${extra}<button class="btn-ghost small" data-action="panel-toggle" title="Close the panel">${icon('close')}</button>`;
}

export function renderPanel() {
  const { panelOpen, panelTab, panelHeight } = L();
  $('bottom-panel').style.display = $('panel-resize').style.display = panelOpen ? '' : 'none';
  if (!panelOpen) return;
  $('bottom-panel').style.height = `${panelHeight}px`;
  renderPanelHead();
  const body = $('panel-body'), html = BODY[panelTab];
  body.style.display = html ? '' : 'none';
  if (!html) { body.innerHTML = ''; return; }
  const top = body.dataset.tab === panelTab ? body.scrollTop : 0;
  body.dataset.tab = panelTab;
  body.innerHTML = html(); body.scrollTop = top;
  const log = $('panel-log'); if (log) log.scrollTop = log.scrollHeight;
}

// Tabs and their counts, unless the filter is being typed in.
export function renderPanelHead() {
  const head = $('panel-head');
  if (L().panelOpen && !(head.contains(document.activeElement) && document.activeElement.matches('input, select'))) head.innerHTML = headHtml();
}

// New lines: the log follows its end unless it's been scrolled up.
export function refreshPanelLog() {
  const log = $('panel-log'); if (!log || !panelShows('logs')) return;
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40, top = log.scrollTop;
  log.innerHTML = logLinesHtml();
  log.scrollTop = atEnd ? log.scrollHeight : top;
}
