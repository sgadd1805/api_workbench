// The editor area (groups.js): puts what each group shows into it. Every page has one element of its own, and so does the
// request editor, moved to the group that shows it. Any other request on screen is a still copy until it's clicked.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S, findReq, tabFor, methodLabel, currentPlace } from '../store.js';
import { causeTitle } from '../jobcause.js';
import { hangTitle } from '../hang.js';
import { isReq, isFile, isChat, isOpen, idOf, liveGroup, reqKey, sides, sizeOf } from '../groups.js';
import { chatTitle, spotOfTab } from '../chats.js';
import { waiting } from '../chat.js';
import { baseName, dirName, isDirty, openFiles, preview } from '../files.js';
import { vaultOf } from '../vault.js';
import { filePane, fileLeaves, fileEnters } from './files.js';
import { welcomeHtml } from './welcome.js';
import { scrollsOf, applyScrolls, keepingPlace } from './keep.js';
import { copyOf, branchLabel } from '../copies.js';
import { keyLabel } from '../menus.js';
import { syncWindows, closeWindows, windowOf, raise } from '../tabwindows.js';

// Every page a tab can show: its tab's title and icon.
export const PAGE_INFO = { projects: ['Projects', 'projects'], morning: ['Morning', 'morning'], dashboard: ['Dashboard', 'dashboard'], compare: ['Compare', 'compare'], envs: ['Environments', 'globe'], accounts: ['Test accounts', 'key'], history: ['History entry', 'history'], specs: ['API specs', 'file'], swagger: ['Swagger viewer', 'book'],
  settings: ['Settings', 'gear'], tokens: ['Token sources', 'key'], tasks: ['Tasks & logs', 'run'], runner: ['Collection runner', 'run'], load: ['Load test', 'gauge'], fuzz: ['Fuzz from spec', 'warning'],
  audio: ['Audio', 'audio'], database: ['Database', 'database'], timeline: ['Record timeline', 'timeline'], fakes: ['Fake services', 'fakes'], aws: ['AWS Batch', 'cloud'], jobschedules: ['Job schedules', 'clock'], cloudwatch: ['CloudWatch logs', 'cloudlogs'], s3: ['S3 files', 'bucket'], sqs: ['SQS queues', 'queue'], ddb: ['DynamoDB', 'keytable'], cause: ['Why a job failed', 'search'], hang: ['Why a service hangs', 'threads'], settingscheck: ['Settings check', 'compare'], releasecheck: ['Release check', 'release'], localaws: ['Local AWS', 'localcloud'], claude: ['Claude', 'chat'], claudesetup: ['Claude Code setup', 'gear'], knowledge: ['Knowledge', 'knowledge'], compose: ['Describe a request', 'chat'], git: ['Git graph', 'git'], branches: ['Compare branches', 'branches'], stories: ['Story changes', 'layers'], versions: ['Local history', 'history'], mdhistory: ['Markdown history', 'history'], space: ['Stored data', 'database'], performance: ['Performance', 'pulse'], vscode: ['VS Code', 'plugins'], gitlab: ['GitLab', 'gitlab'], rally: ['Rally', 'rally'], vault: ['Obsidian vault', 'vault'], meetnotes: ['Meeting notes', 'meetnotes'], proxy: ['Proxy', 'compare'], actuator: ['Actuator', 'gauge'], setupjson: ['Setup as JSON', 'gear'] };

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
    const path = idOf(key), name = vaultOf(path) ? baseName(path).replace(/\.md$/i, '') : baseName(path), copy = copyOfTab(key), outside = openFiles.get(path)?.outside;
    // Files of the same name are told apart by their folder.
    const twin = S.groups.some((g) => g.tabs.some((k) => k !== key && isFile(k) && baseName(idOf(k)) === baseName(path) && copyOfTab(k) === copy));
    return `<div class="${cls} file-tab${isDirty(path) ? ' dirty' : ''}${preview.path === path ? ' once' : ''}${outside === 'gone' ? ' gone' : ''}" role="tab" aria-selected="${active}" tabindex="0" data-action="switch-tab" data-key="${esc(key)}" draggable="true" title="${esc(path)}${isDirty(path) ? '\nNot saved' : ''}">${icon('file', { size: 13 })}<span class="req-tab-name">${esc(name)}${twin ? ` <span class="hint">${esc(baseName(dirName(path)))}</span>` : ''}</span>${differ && copy ? `<span class="req-tab-copy">${esc(copy.name)}</span>` : ''}${closeBtn(key)}</div>`;
  }
  if (!isReq(key)) {
    const s = spotOfTab(key), [name, ico] = isChat(key) ? [chatTitle(idOf(key)), 'chat'] : PAGE_INFO[idOf(key)] || [idOf(key), 'file'], title = s?.talk.chat.title || (key === 'p:cause' ? causeTitle(currentPlace().id) : key === 'p:hang' ? hangTitle(currentPlace().id) : name);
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

// A tab in words, for the title of its window and the menu of sides.
export const nameOf = (key) => (isReq(key) ? findReq(idOf(key))?.r.name : isFile(key) ? baseName(idOf(key)) : isChat(key) ? chatTitle(idOf(key)) : PAGE_INFO[idOf(key)]?.[0]) || '';

// index.html has the first side; the others are made when they're first needed, each with the divider before it.
export const MIN_SIDE = 220; // px, with three sides or more: when they don't fit, the editor area scrolls (styles/app.css has it too)
let wireSide = null;
export const onNewSide = (fn) => { wireSide = fn; };
function makeSides() {
  const root = $('editors');
  for (let i = Math.max(1, root.querySelectorAll('.editor-group').length); i < sides().length; i++) {
    const handle = document.createElement('div'), el = root.querySelector('.editor-group').cloneNode(true);
    handle.className = 'split-handle group-handle'; handle.title = 'Drag to resize, double-click to make all sides equally wide';
    el.querySelector('.tab-strip').innerHTML = ''; el.querySelector('.tab-strip').setAttribute('aria-label', `Open tabs, side ${i + 1}`);
    el.querySelector('.editor-body').innerHTML = '';
    for (const x of [el, el.querySelector('[data-action="tab-other-side"]')]) x.dataset.group = i;
    root.append(handle, el); wireSide?.(handle, i);
  }
}
// The side in front comes into view when they don't all fit, except one that was pressed: that would move from under the pointer.
let inView = 0;
export const pressedSide = (i) => { inView = i; };
export function showSide() {
  inView = S.focus;
  if (!S.groups[S.focus]?.win) document.querySelectorAll('#editors .editor-group')[S.focus]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// The sides of the main window, then the group of each window of tabs → [{ g: the group, or undefined, i: its place in S.groups, el, w }]
function places() {
  const main = [...document.querySelectorAll('#editors .editor-group')].map((el, i) => ({ g: sides()[i], i, el }));
  return [...main, ...S.groups.flatMap((g, i) => { const w = g.win && windowOf(g.win); if (!w) return []; w.el.dataset.group = i; return [{ g, i, el: w.el, w }]; })];
}

const drawn = new WeakMap(); // strip → its markup
export function renderTabBar() {
  const differ = copiesDiffer(), two = sides().length > 1;
  for (const { g, i, el: group, w } of places()) {
    const el = group.querySelector('.tab-bar'), strip = el.querySelector('.tab-strip');
    el.style.display = g?.tabs.length ? '' : 'none';
    if (!g) { strip.innerHTML = ''; drawn.delete(strip); continue; }
    const html = g.tabs.map((k) => tabHtml(k, k === g.active, differ)).join('') + `<button class="req-tab-new" data-action="new-tab" data-group="${i}" title="New request">+</button>`;
    if (drawn.get(strip) !== html) { strip.innerHTML = html; drawn.set(strip, html); } // a tab being dragged has to stay the same element
    if (w) w.doc.title = [nameOf(g.active), 'API Workbench'].filter(Boolean).join(' – ');
    const move = el.querySelector(w ? '[data-action="tab-home"]' : '[data-action="tab-other-side"]');
    move.title = w ? 'Move this tab back to the main window' : two ? 'Move this tab to another side' : 'Split: move this tab to its own side';
    move.innerHTML = icon(w ? 'back' : 'split', { size: 15 }); move.setAttribute('aria-label', move.title);
    const past = el.querySelector('[data-action="tab-history"]');
    past.title = `Tab history (${keyLabel('Ctrl+Alt+H', mac)})`; past.setAttribute('aria-label', 'Tab history'); past.innerHTML ||= icon('history', { size: 15 });
    move.disabled = !w && !two && g.tabs.length < 2;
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
// old: the one on screen, which stays when nothing in it changed. What it was made from tells that: labels are added to it later.
const madeFrom = new WeakMap(); // still copy → markup
export function stillCopy(id, draw, old = null) {
  const keep = S.req;
  S.req = findReq(id).r;
  let copy, markup;
  try {
    draw();
    const ws = $('workspace'); markup = [ws.className, ws.style.cssText, $('request-panel').innerHTML, $('response-panel').innerHTML].join('\n');
    if (old && madeFrom.get(old) === markup) return old;
    copy = ws.cloneNode(true);
  } finally { S.req = keep; }
  madeFrom.set(copy, markup);
  copy.classList.remove('drawing'); copy.classList.add('still'); copy.style.display = '';
  copy.dataset.still = id;
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    el.removeAttribute('id');
    if (el.dataset.action) delete el.dataset.action;
    if (el.matches('input, select, textarea, button, a, summary, [tabindex]')) el.tabIndex = -1;
  }
  return copy;
}

// The still copies needed, by request id. They are drawn where the live request is, so that is put aside meanwhile, and
// out of the page's layout, which would be worked out again for each. A copy that came out the same stays the one on screen.
function stillCopies(ids, draw) {
  const out = new Map(), ws = $('workspace'); if (!ids.length) return out;
  const on = new Map([...document.querySelectorAll('#editors .still'), ...S.groups.flatMap((g) => [...(windowOf(g.win)?.el.querySelectorAll('.still') || [])])].map((x) => [x.dataset.still, x]));
  const panels = [$('request-panel'), $('response-panel')];
  keepingPlace(ws, () => {
    const at = scrollsOf(ws), own = panels.map((x) => [...x.childNodes]);
    ws.classList.add('drawing');
    try { for (const id of ids) out.set(id, stillCopy(id, draw, on.get(id))); } finally {
      panels.forEach((x, i) => x.replaceChildren(...own[i])); ws.classList.remove('drawing');
    }
    applyScrolls(ws, at);
  });
  return out;
}

export function renderEditors(draw) {
  makeSides();
  const leaving = syncWindows(), count = sides().length, live = liveGroup(), two = count > 1, all = places();
  const stills = stillCopies(S.groups.filter((g, i) => isReq(g.active) && i !== live).map((g) => idOf(g.active)), draw);
  const wanted = S.groups.map((g, i) => {
    if (!g.active) return $('welcome');
    if (isReq(g.active)) return i === live ? $('workspace') : stills.get(idOf(g.active));
    if (isFile(g.active)) return filePane(idOf(g.active));
    return g.active === 'p:compare' ? $('compare-layout') : hostOf(isChat(g.active) ? g.active : idOf(g.active)).el;
  });
  for (const [i, el] of document.querySelectorAll('#editors .group-handle').entries()) el.style.display = i + 1 < count ? '' : 'none';
  $('editors').classList.toggle('many', count > 2);
  const total = sides().reduce((sum, g) => sum + sizeOf(g), 0); // shares of 1: less than that in all would leave a gap
  for (const { g, i, el, w } of [...leaving.map((x) => ({ el: x.el, w: x })), ...all]) {
    if (!w) {
      el.style.display = g ? '' : 'none';
      el.style.flex = two && g ? `${sizeOf(g) / total} 1 0` : '';
      el.classList.toggle('focused', two && i === S.focus);
    }
    const body = el.querySelector('.editor-body'), want = g && wanted[i];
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
    if (want && want.parentElement !== body) {
      const from = want.closest('.editor-body'), host = from && hosts.get(want.dataset.page);
      if (from && want.dataset.file) fileLeaves(want);
      if (host) { host.top = want.scrollTop; keepLogs(want); }
      const at = w && !w.ready ? scrollsOf(want) : [], top = host?.top;
      body.append(want);
      if (want.dataset.file) fileEnters(want);
      // Before a new window has its styles, nothing in it scrolls.
      if (w && !w.ready) w.later.push(() => { if (want.dataset.file) fileEnters(want); else { applyScrolls(want, at); if (top) want.scrollTop = top; placeLogs(want); } });
    }
  }
  closeWindows(leaving); raise();
  if (S.focus !== inView) showSide();
  for (const [key, { el }] of hosts) if (isChat(key) && !isOpen(key)) { el.remove(); hosts.delete(key); }
  if (!S.groups[0]?.active) $('welcome').innerHTML = welcomeHtml();
}

// Puts a page back where it was scrolled to, once it has its content again.
export function restoreScroll(page) { const h = hosts.get(page); if (h?.top) { h.el.scrollTop = h.top; h.top = 0; } }

// The copies swap when focus moves between two requests: keep both where they were scrolled to.
// key: the request that comes alive.
export function swappingFocus(key, change) {
  const copyOfReq = (k) => [...document.querySelectorAll('.workspace.still')].find((x) => reqKey(x.dataset.still) === k);
  const still = copyOfReq(key), ws = $('workspace');
  const a = still && scrollsOf(still), b = scrollsOf(ws), was = S.req && reqKey(S.req.id);
  change();
  if (a) applyScrolls(ws, a);
  const now = was && copyOfReq(was);
  if (now) applyScrolls(now, b);
}
