// The editor area (groups.js): puts what each group shows into it. Every page has one element of its own, and so does the
// request editor, moved to the group that shows it. A second request on screen is a still copy until it's clicked.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S, findReq, tabFor, methodLabel, currentPlace } from '../store.js';
import { causeTitle } from '../jobcause.js';
import { isReq, isFile, isChat, isOpen, idOf, liveGroup, reqKey } from '../groups.js';
import { chatTitle, spotOfTab } from '../chats.js';
import { waiting } from '../chat.js';
import { baseName, dirName, isDirty, openFiles, preview } from '../files.js';
import { filePane, fileLeaves, fileEnters } from './files.js';
import { welcomeHtml } from './welcome.js';
import { scrollsOf, applyScrolls } from './keep.js';
import { copyOf, branchLabel } from '../copies.js';
import { keyLabel } from '../menus.js';

// Every page a tab can show: its tab's title and icon.
export const PAGE_INFO = { morning: ['Morning', 'morning'], dashboard: ['Dashboard', 'dashboard'], compare: ['Compare', 'compare'], envs: ['Environments', 'globe'], accounts: ['Test accounts', 'key'], history: ['History entry', 'history'], specs: ['API specs', 'file'], swagger: ['Swagger viewer', 'book'],
  settings: ['Settings', 'gear'], tokens: ['Token sources', 'key'], tasks: ['Tasks & logs', 'run'], runner: ['Collection runner', 'run'], load: ['Load test', 'gauge'], fuzz: ['Fuzz from spec', 'warning'],
  audio: ['Audio', 'audio'], database: ['Database', 'database'], timeline: ['Record timeline', 'timeline'], fakes: ['Fake services', 'fakes'], aws: ['AWS Batch', 'cloud'], cloudwatch: ['CloudWatch logs', 'cloudlogs'], cause: ['Why a job failed', 'search'], claude: ['Claude', 'chat'], compose: ['Describe a request', 'chat'], git: ['Git graph', 'git'], branches: ['Compare branches', 'branches'], stories: ['Story changes', 'layers'], versions: ['Local history', 'history'], mdhistory: ['Markdown history', 'history'], space: ['Stored data', 'database'], performance: ['Performance', 'pulse'], vscode: ['VS Code', 'plugins'], gitlab: ['GitLab', 'gitlab'], rally: ['Rally', 'rally'], proxy: ['Proxy', 'compare'], actuator: ['Actuator', 'gauge'] };

// ---- tab strips
const mac = globalThis.navigator?.platform?.startsWith('Mac');
const closeBtn = (key) => `<button class="req-tab-close" data-action="close-tab" data-key="${esc(key)}" title="Close tab (${mac ? '⌘' : 'Ctrl+'}W)">${icon('close')}</button>`;

// The worktree or clone a request's project works in, or a file is in: always in the tooltip, on the tab when open tabs are in different ones.
const copyOfTab = (key) => (isReq(key) ? copyOf(findReq(idOf(key))?.p.codeFolder) : isFile(key) ? copyOf(idOf(key)) : null);
const copiesDiffer = () => new Set(S.groups.flatMap((g) => g.tabs).map((k) => copyOfTab(k)?.path).filter(Boolean)).size > 1;

// A Claude topic: whether it is being answered, or was while its tab wasn't in front.
function chatStatus(s, active) {
  const c = s?.talk.chat; if (!c) return '';
  if (c.busy) return '<span class="req-tab-status sending" title="Claude is answering…"></span>';
  if (!s.unseen || active) return '';
  const [cls, title] = waiting(c).length ? ['ask', 'Claude asks to do something'] : c.problem ? ['err', 'Claude couldn\'t answer'] : ['ok', 'New answer'];
  return `<span class="req-tab-status ${cls}" title="${title}"></span>`;
}

function tabHtml(key, active, differ) {
  const cls = `req-tab${active ? ' active' : ''}`;
  if (isFile(key)) {
    const path = idOf(key), name = baseName(path), copy = copyOfTab(key), outside = openFiles.get(path)?.outside;
    // Files of the same name are told apart by their folder.
    const twin = S.groups.some((g) => g.tabs.some((k) => k !== key && isFile(k) && baseName(idOf(k)) === name && copyOfTab(k) === copy));
    return `<div class="${cls} file-tab${isDirty(path) ? ' dirty' : ''}${preview.path === path ? ' once' : ''}${outside === 'gone' ? ' gone' : ''}" role="tab" aria-selected="${active}" tabindex="0" data-action="switch-tab" data-key="${esc(key)}" draggable="true" title="${esc(path)}${isDirty(path) ? '\nNot saved' : ''}">${icon('file', { size: 13 })}<span class="req-tab-name">${esc(name)}${twin ? ` <span class="hint">${esc(baseName(dirName(path)))}</span>` : ''}</span>${differ && copy ? `<span class="req-tab-copy">${esc(copy.name)}</span>` : ''}${closeBtn(key)}</div>`;
  }
  if (!isReq(key)) {
    const s = spotOfTab(key), [name, ico] = isChat(key) ? [chatTitle(idOf(key)), 'chat'] : PAGE_INFO[idOf(key)] || [idOf(key), 'file'], title = s?.talk.chat.title || (key === 'p:cause' ? causeTitle(currentPlace().id) : name);
    return `<div class="${cls}" role="tab" aria-selected="${active}" tabindex="0" data-action="switch-tab" data-key="${esc(key)}" draggable="true" title="${esc(ico === 'chat' && title !== name ? `Claude: ${title}` : title)}">${icon(ico, { size: 13 })}<span class="req-tab-name">${esc(title)}</span>${chatStatus(s, active)}${closeBtn(key)}</div>`;
  }
  const loc = findReq(idOf(key)), t = tabFor(idOf(key)); if (!loc || !t) return '';
  const { p, f, r } = loc;
  const copy = copyOfTab(key), where = copy ? `${copy.name} ⎇ ${branchLabel(copy)}` : '';
  const status = t.sending ? '<span class="req-tab-status sending" title="Sending…"></span>'
    : t.unseen ? `<span class="req-tab-status ${t.response?.error || t.response?.status >= 400 ? 'err' : 'ok'}" title="New response"></span>` : '';
  return `<div class="${cls}" role="tab" aria-selected="${active}" tabindex="0" data-action="switch-tab" data-key="${esc(key)}" draggable="true" title="${esc(`${[p.name, f?.name].filter(Boolean).join(' / ')}\n${r.method} ${r.url}${where ? `\n${where}` : ''}`)}">
      <span class="method-tag m-${esc(methodLabel(r))}">${esc(methodLabel(r))}</span><span class="req-tab-name">${esc(r.name)}</span>${differ && copy ? `<span class="req-tab-copy">${esc(copy.name)}</span>` : ''}${status}${closeBtn(key)}</div>`;
}

export function renderTabBar() {
  const differ = copiesDiffer();
  for (const [i, el] of [...document.querySelectorAll('#editors .tab-bar')].entries()) {
    const g = S.groups[i], strip = el.querySelector('.tab-strip');
    el.style.display = g?.tabs.length ? '' : 'none';
    if (!g) { strip.innerHTML = ''; continue; }
    strip.innerHTML = g.tabs.map((k) => tabHtml(k, k === g.active, differ)).join('') + `<button class="req-tab-new" data-action="new-tab" data-group="${i}" title="New request">+</button>`;
    const two = S.groups.length > 1, move = el.querySelector('[data-action="tab-other-side"]');
    move.title = two ? 'Move this tab to the other side' : 'Split: move this tab to its own side';
    move.innerHTML = icon('split', { size: 15 }); move.setAttribute('aria-label', move.title);
    const past = el.querySelector('[data-action="tab-history"]');
    past.title = `Tab history (${keyLabel('Ctrl+Alt+H', mac)})`; past.setAttribute('aria-label', 'Tab history'); past.innerHTML ||= icon('history', { size: 15 });
    move.disabled = !two && g.tabs.length < 2;
    strip.querySelector('.req-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

// ---- what each group shows
const hosts = new Map(); // page, or the key of a Claude topic's tab → { el, top: its scroll position while it's off screen }
function hostOf(page) {
  if (!hosts.has(page)) {
    const el = document.createElement('div');
    el.className = 'page-panel'; el.dataset.page = page;
    hosts.set(page, { el, top: 0 });
  }
  return hosts.get(page);
}
export const pageEl = (page) => (hosts.get(page)?.el.isConnected ? hosts.get(page).el : null);
export const visiblePages = () => S.groups.map((g) => g.active).filter((k) => k && !isReq(k) && !isFile(k)).map((k) => (isChat(k) ? k : idOf(k)));

// How far each conversation was scrolled: one that was at its end, or wasn't on screen yet, is shown from its end.
const logTops = new Map(); // chat id → scrollTop
export function keepLogs(el) { for (const x of el.querySelectorAll('[data-chat-log]')) if (x.scrollHeight - x.scrollTop - x.clientHeight < 40) logTops.delete(x.dataset.chatLog); else logTops.set(x.dataset.chatLog, x.scrollTop); }
export function placeLogs(el) { for (const x of el.querySelectorAll('[data-chat-log]')) x.scrollTop = logTops.get(x.dataset.chatLog) ?? x.scrollHeight; }

// A picture of a request that isn't the live one: the real panels drawn for it, copied, with nothing to click or tab to.
export function stillCopy(id, draw) {
  const keep = S.req;
  S.req = findReq(id).r;
  let copy;
  try { draw(); copy = $('workspace').cloneNode(true); } finally { S.req = keep; }
  copy.classList.add('still'); copy.style.display = '';
  copy.dataset.still = id;
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    el.removeAttribute('id');
    if (el.dataset.action) delete el.dataset.action;
    if (el.matches('input, select, textarea, button, a, summary, [tabindex]')) el.tabIndex = -1;
  }
  return copy;
}

export function renderEditors(draw) {
  const groups = document.querySelectorAll('#editors .editor-group'), live = liveGroup(), two = S.groups.length > 1;
  const wanted = S.groups.map((g, i) => {
    if (!g.active) return $('welcome');
    if (isReq(g.active)) return i === live ? $('workspace') : stillCopy(idOf(g.active), draw);
    if (isFile(g.active)) return filePane(idOf(g.active));
    return g.active === 'p:compare' ? $('compare-layout') : hostOf(isChat(g.active) ? g.active : idOf(g.active)).el;
  });
  $('group-handle').style.display = two ? '' : 'none';
  const ratio = Math.min(0.85, Math.max(0.15, DB.settings.layout.groupRatio));
  for (const [i, el] of groups.entries()) {
    el.style.display = S.groups[i] ? '' : 'none';
    el.style.flex = two ? `${i ? 1 - ratio : ratio} 1 0` : '';
    el.classList.toggle('focused', two && i === S.focus);
    const body = el.querySelector('.editor-body'), want = wanted[i];
    for (const old of [...body.children]) {
      if (old === want) continue;
      if (old.dataset.still) {
        if (want?.dataset.still === old.dataset.still) { const s = scrollsOf(old); old.replaceWith(want); applyScrolls(want, s); } else old.remove();
        continue;
      }
      if (wanted.includes(old)) continue; // moves to the other group
      if (old.dataset.file) fileLeaves(old);
      const host = old.dataset.page && hosts.get(old.dataset.page);
      if (host) { host.top = old.scrollTop; keepLogs(old); old.innerHTML = ''; }
      $('parked').append(old);
    }
    if (want && want.parentElement !== body) { if (want.dataset.file && want.closest('.editor-body')) fileLeaves(want); body.append(want); if (want.dataset.file) fileEnters(want); }
  }
  for (const [key, { el }] of hosts) if (isChat(key) && !isOpen(key)) { el.remove(); hosts.delete(key); }
  const welcome = !S.groups[0]?.active;
  if (welcome) $('welcome').innerHTML = welcomeHtml();
}

// Puts a page back where it was scrolled to, once it has its content again.
export function restoreScroll(page) { const h = hosts.get(page); if (h?.top) { h.el.scrollTop = h.top; h.top = 0; } }

// The two sides' copies swap when focus moves between two requests: keep both where they were scrolled to.
export function swappingFocus(change) {
  const still = document.querySelector('.workspace.still'), ws = $('workspace');
  const a = still && scrollsOf(still), b = scrollsOf(ws), was = S.req && reqKey(S.req.id);
  change();
  if (a) applyScrolls(ws, a);
  const now = document.querySelector('.workspace.still');
  if (now && reqKey(now.dataset.still) === was) applyScrolls(now, b);
}
