// The Claude chat: asking on a response, on a CloudWatch log or on its page; running what Claude asks for once it's allowed; the setup.
// The conversation itself is chat.js, where it is shown is chats.js, and how it looks is views/chat.js.
import { copyText } from '../../shared/html.js';
import { on } from '../../shared/bus.js';
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, uid, findReq, project, general, currentPlace, currentProject, addProject, viewOpen, activeTab, addNote, updateNote, GENERAL } from '../store.js';
import { chatKey, chatTabs, closeKey, isOpen, pageKey, replaceKey, showing } from '../groups.js';
import { answerParts, citedLines, contextText, createConversation, logResult, newChat, nextLine, numberLines, requestFor, responseResult, waiting } from '../chat.js';
import { TITLES, addSpot, allSpots, chatExists, chatOn, claudePage, dropSpot, logsKey, opened, responseKey, spotAt, spotOf, topicGroups } from '../chats.js';
import { awsState } from '../aws.js';
import { send, newSendId } from '../http.js';
import { historyEntry } from '../history.js';
import { logLines, sourceDef, SEARCHABLE } from '../tasks.js';
import { cachedTokenValues } from '../tokens.js';
import { openModal } from '../modal.js';
import { answerHtml, cardInside, chatAtHtml, codeListHtml, runAsShown, talkHtml, writingOf } from '../views/chat.js';
import { openMenu } from '../views/menu.js';
import { keepingPlace } from '../views/keep.js';
import { pageEl, renderAll, renderCompare, renderPage, renderResponsePanel, renderSideView, renderTabBar } from '../views/index.js';
import { ask as askAws, rerender as rerenderAws } from './aws.js';
import { failureContext, responseFor } from './response.js';
import { openSide } from './layout.js';
import { showView } from './panel.js';
import { setPage } from './core.js';
import { changeSetup, isSetupTopic, onSetupTick, setupActions, setupFor, setupPlace, setupProblem, stillAsShown } from './setup.js';
import { runAll } from './runnables.js';
import { listText, outcomeShort, outcomeText, runnablesOf, wantedOf } from '../runnables.js';
import { onRepoChange } from '../repoat.js';
import { onWhisperChange, onWhisperInput } from './transcripts.js';

const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
// A chat that is read at its end stays at its end, with what is new.
const drawPage = () => {
  const el = pageEl('claude'), log = () => el?.querySelector?.('.ai-page > [data-chat-log]'), had = log(), end = had && atEnd(had), id = had?.dataset.chatLog;
  if (el && showing('claude')) keepingPlace(el, () => renderPage('claude')); else if (viewOpen('claude')) renderSideView();
  const now = end && log(); if (now && now.dataset.chatLog === id) now.scrollTop = now.scrollHeight;
};
const listShown = () => showing('claude') || showing('chat') || viewOpen('claude');

// ---- drawing. While an answer is being written only its text is drawn again, so that what is typed or selected below stays.
const queued = new Map(); // spot → whether all of it has to be drawn
let timer = 0;
function changed(s, all) {
  queued.set(s, all || queued.get(s) || false);
  if (!timer) timer = setTimeout(() => { timer = 0; const list = [...queued]; queued.clear(); for (const [x, whole] of list) if (whole) draw(x); else drawText(x); }, 80);
}
export const cardsOf = (s) => [...document.querySelectorAll(`[data-chat-card="${s.talk.chat.id}"]`)];
const atEnd = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 40;
function drawText(s) {
  for (const card of cardsOf(s)) {
    const el = card.querySelector('[data-chat-log]'); if (!el) continue;
    const end = atEnd(el), c = s.talk.chat, text = writingOf(c), part = text && el.querySelector(`:scope > [data-chat-writing="${c.items.length}"]`);
    if (part) part.innerHTML = answerHtml(text, c.id); else el.innerHTML = talkHtml(s, { first: card.dataset.where === 'page' });
    if (end) el.scrollTop = el.scrollHeight;
  }
}
function draw(s) {
  const ends = cardsOf(s).filter((c) => { const el = c.querySelector('[data-chat-log]'); return !el || atEnd(el); }).map((c) => c.dataset.where);
  if (s.kind === 'response') {
    if (showing('request') && activeTab()?.response === s.res) renderResponsePanel();
    if (showing('compare') && cardsOf(s).length) renderCompare();
    for (const page of ['history', 'proxy']) if (showing(page)) { const el = pageEl(page); if (el) keepingPlace(el, () => renderPage(page)); }
  }
  if (s.kind === 'logs' && currentPlace().id === s.placeId) rerenderAws(awsState(s.placeId));
  if (claudePage.key === s.key) drawPage();
  const own = chatKey(s.talk.chat.id), el = pageEl(own); if (el) keepingPlace(el, () => renderPage(own));
  if (isOpen(own)) { if (viewOpen('claude')) renderSideView(); renderTabBar(); } else if (claudePage.key === s.key) renderTabBar();
  for (const card of cardsOf(s)) if (ends.includes(card.dataset.where)) { const el = card.querySelector('[data-chat-log]'); if (el) el.scrollTop = el.scrollHeight; }
}
export const redrawCards = (s) => { for (const card of cardsOf(s)) keepingPlace(card, () => { card.innerHTML = cardInside(s, card.dataset.where); }); };

// The folder and branch below each chat on screen. Only that line is drawn again, so what is typed stays.
const AT_MS = 10000;
function drawAt(maxAge) { for (const el of document.querySelectorAll('[data-chat-at]')) { const s = spotOf(el.dataset.chatAt), html = s && chatAtHtml(s, maxAge); if (html && el.atHtml !== html) { el.innerHTML = html; el.atHtml = html; } } }
// A branch can be switched in a terminal or another program, which tells nobody.
const followBranches = () => { if (document.hasFocus()) drawAt(AT_MS - 1000); };
async function findOpened() { const [folder = ''] = await api().openFolders().catch(() => null) || []; if (folder !== opened.folder) { opened.folder = folder; drawAt(); } }

// ---- a place to talk
function makeSpot(fields, chat = newChat()) {
  let s = null, wasBusy = false;
  const talk = createConversation({ call, run: (t) => run(s, t), settings: () => DB.settings.chat, secrets: cachedTokenValues, check: (t) => (t.name === 'change_setup' ? setupProblem(s, t) : t.name === 'run_task' ? wantedOf(setupPlace(s), t.input, wants('setup')).problem : ''),
    changed: () => { for (const t of waiting(chat)) if (t.name === 'send_request') t.signedIn ??= signedInFor(s, t.input); const writing = chat.busy && wasBusy && chat.writing; if (wasBusy && !chat.busy && !cardsOf(s).length) s.unseen = true; wasBusy = chat.busy; changed(s, !writing); } }, chat);
  s = addSpot({ ...fields, talk }); return s;
}
const placeOf = (s) => (s.placeId && s.placeId !== GENERAL && project(s.placeId)) || (s.reqId && findReq(s.reqId)?.p) || (s.kind === 'page' && project(s.talk.chat.placeId)) || general();

function spotForResponse(d) {
  const res = responseFor(d); if (!res) return null;
  const id = d.slot === 'history' ? S.history.id : S.proxy.selected, key = responseKey(res, d.slot, id), had = spotAt(key); if (had) return had;
  const reqId = d.slot == null ? S.req?.id : d.slot === 'history' ? historyEntry(id)?.reqId : null;
  const p = reqId ? findReq(reqId)?.p : null;
  return makeSpot({ key, kind: 'response', res, reqId, envId: p?.activeEnv || null }, { ...newChat(), placeId: p?.id || null });
}
function spotForLogs() {
  const p = currentPlace(), o = awsState(p.id).logs.open; if (!o) return null;
  return spotAt(logsKey(p.id, o.group)) || makeSpot({ key: logsKey(p.id, o.group), kind: 'logs', placeId: p.id, group: o.group, seen: new Set() }, { ...newChat(), placeId: p.id === GENERAL ? null : p.id });
}

// ---- what Claude is told
const wants = (k) => DB.settings.aiPrompt?.[k] !== false;
const sourcesOf = (p) => [...new Map([...(p.id === GENERAL ? [] : [p]), general()].flatMap((x) => [...(x.tasks || []).map((t) => [t.name, { p: x, task: t }]), ...(x.logSources || []).filter((l) => SEARCHABLE.has(l.type)).map((l) => [l.name, { p: x, source: l }])]).reverse()).entries()];
async function sourcesSection(s) {
  if (!wants('logs')) return [];
  const p = placeOf(s), own = sourcesOf(p).map(([name]) => name), groups = [...new Set([...(p.aws?.logGroups || []), ...(general().aws?.logGroups || [])])];
  const text = [own.length && `The project's own logs: ${own.join(', ')}`, groups.length && `CloudWatch log groups the person keeps at hand: ${groups.join(', ')}`].filter(Boolean).join('\n');
  if (!text) return [];
  const r = await call('clean', { texts: [text], secrets: cachedTokenValues() }); return r.ok ? [{ key: 'sources', text: r.texts[0] }] : [];
}
async function gather(s) {
  if (s.sections) return; s.gathering = true; changed(s, true);
  try {
    let sections = [];
    if (s.kind === 'response') {
      const { res } = s, context = await failureContext(res, s.reqId);
      const r = await api().claudeSections({ requestData: res.requestData, responseData: { status: res.status, statusText: res.statusText, headers: res.headers, body: res.binary ? '(a file, not text)' : res.body, error: res.error }, context, options: DB.settings.aiPrompt, secrets: cachedTokenValues() });
      if (!r.ok) throw new Error(r.error);
      sections = r.sections.map((x) => {
        if (x.key !== 'logs') return x;
        const { text } = numberLines(x.text, nextLine(s.talk.chat)); s.sheet = [...text.matchAll(/^(\d+)\| (.*)$/gm)].map((m) => [+m[1], m[2]]);
        return { ...x, text };
      });
    } else if (s.kind === 'page') sections = s.given || [];
    s.sections = [...sections, ...await sourcesSection(s)].map((x) => ({ ...x, title: TITLES[x.key] || x.key }));
  } finally { s.gathering = false; changed(s, true); }
}
// The lines of the open log group that Claude wasn't given yet. A new search starts over.
async function logLinesFor(s) {
  const o = awsState(s.placeId).logs.open; if (o?.group !== s.group || !o.lines) return null;
  const question = JSON.stringify([o.filter, o.stream, o.since]); if (question !== s.question) { s.seen = new Set(); s.question = question; }
  const lines = o.lines.filter((l) => !s.seen.has(l[3])); if (!lines.length) return null;
  const last = lines.slice(-300), r = await call('clean', { texts: last.map((l) => l[1]), secrets: cachedTokenValues() }); if (!r.ok) throw new Error(r.error);
  const first = nextLine(s.talk.chat), minutes = Math.max(1, Math.round((Date.now() - (o.from || Date.now() - o.since * 1000)) / 60_000));
  const out = logResult({ where: `${o.group}${o.stream ? ` (streams that begin with ${o.stream})` : ''}`, text: o.filter, minutes, lines: last.map((l, i) => [l[0], r.texts[i]]), first, more: !!o.next || last.length < lines.length });
  return { text: out.text, told() { for (const l of lines) s.seen.add(l[3]); last.slice(-out.shown).forEach((l, i) => s.ids.set(first + i, l[3])); } };
}
// The setup is told again when it changed since.
async function setSetup(s) { const text = await setupFor(s); s.sections = [...(text ? [{ key: 'setup', title: TITLES.setup, text }] : []), ...(s.sections || []).filter((x) => x.key !== 'setup')]; }
// What run_task can run, told again when it changed. A topic's setup has the project's own already.
async function setRunnables(s) {
  const p = setupPlace(s), list = !wants('setup') ? [] : runnablesOf(p).filter((x) => x.p !== p || !isSetupTopic(s)); let text = listText(list);
  if (text) { const r = await call('clean', { texts: [text], secrets: cachedTokenValues() }); if (!r.ok) throw new Error(r.error); text = r.texts[0]; }
  s.sections = [...(s.sections || []).filter((x) => x.key !== 'runnables'), ...(text ? [{ key: 'runnables', title: TITLES.runnables, text }] : [])];
}
const setLines = (s, text) => { s.sections = [...(text ? [{ key: 'lines', title: TITLES.lines, text }] : []), ...(s.sections || []).filter((x) => x.key !== 'lines')]; };

async function ask(s, text) {
  if (!chatOn()) return openSetup();
  if (!text.trim() || s.gathering || s.talk.chat.busy || s.talk.chat.items.some((x) => x.state === 'running')) return null;
  Object.assign(s, { draft: '', view: 'chat', shown: true, peek: null });
  try {
    await gather(s); if (s.kind === 'page') await setSetup(s); await setRunnables(s);
    const news = s.kind === 'logs' && !s.off.has('lines') && await logLinesFor(s); if (news) setLines(s, news.text);
    const say = s.sections.filter((x) => !s.off.has(x.key) && (x.key === 'lines' ? news : x.key === 'setup' ? x.text !== s.setupTold : x.key === 'runnables' ? x.text !== s.runnablesTold : !s.told.has(x.key)));
    const context = contextText(say, { titles: TITLES, instructions: s.told.has('instructions') ? '' : DB.settings.aiPrompt?.instructions || '' });
    news?.told?.(); s.told.add('instructions'); for (const x of say) { s.told.add(x.key); if (x.key === 'setup') s.setupTold = x.text; if (x.key === 'runnables') s.runnablesTold = x.text; }
    changed(s, true);
    await s.talk.ask(text, context); if (listShown()) loadList();
  } catch (err) { s.draft = text; notify(`Claude wasn't asked. ${err.message}`, 'error', 8000); changed(s, true); }
  return null;
}

// ---- what Claude asked for and the person allowed
const signIn = () => { const c = DB.settings.chat; return { project: 'claude-chat', source: 'profile', profile: c.profile, region: c.region || /\.([a-z]{2}(?:-[a-z]+)+-\d)\./.exec(c.address)?.[1] || '', filesDir: c.filesDir, caFile: c.caFile }; };
// CloudWatch, as whoever is signed in on its page, else with the chat's own profile
const cloudwatch = (s, op, args) => { const p = placeOf(s), st = awsState(p.id); return st.me?.ready ? askAws(p, st, op, args) : api().aws(op, { ...args, ...signIn() }); };
const wrong = (error) => ({ text: error, summary: error, failed: true });
const TOOLS = {
  async send_request(s, input) {
    const { loc } = requestFor(input, base(s));
    return responseResult(await send(loc, newSendId(), { scripts: false, sideEffects: false }));
  },
  async search_logs(s, { where, text, minutes }) {
    const own = sourcesOf(placeOf(s)).find(([name]) => name === where.trim())?.[1], from = Date.now() - minutes * 60_000; let lines, more = false;
    if (own?.task) lines = logLines(own.task.id).filter((l) => text.split(/\s+/).every((w) => l.text.includes(w)) && !(l.at < from)).map((l) => [l.at ?? null, l.text]);
    else if (own) {
      const r = await api().logsSearch(uid(), sourceDef(own.p, own.source), { pattern: text || '.', regex: !text, ignoreCase: false, context: 0, since: `${minutes}m`, max: 300 });
      if (r.error || r.ok === false) return wrong(r.error || 'The search failed');
      lines = r.hits.map((h) => [null, h.text]); more = !!r.truncated;
    } else {
      const r = await cloudwatch(s, 'events', { group: where.trim(), filter: text, from }); if (!r.ok) return wrong(r.error);
      lines = r.lines; more = !!r.next;
    }
    const last = lines.slice(-300), c = await call('clean', { texts: last.map((l) => l[1]), secrets: cachedTokenValues() }); if (!c.ok) return wrong(c.error);
    const first = nextLine(s.talk.chat), out = logResult({ where, text, minutes, lines: [...lines.slice(0, -300).map((l) => [l[0], '']), ...last.map((l, i) => [l[0], c.texts[i]])], first, more });
    if (s.kind === 'logs' && where.trim() === s.group) lines.slice(-out.shown).forEach((l, i) => s.ids.set(first + i, l[3]));
    return { text: out.text, summary: out.count };
  },
  async find_log_groups(s, { text }) {
    const r = await cloudwatch(s, 'logGroups', { find: text, next: '' }); if (!r.ok) return wrong(r.error);
    return { text: r.groups.length ? `${r.groups.map((g) => g.name).join('\n')}${r.next ? '\n(there are more)' : ''}` : 'No log group has this in its name.', summary: `${r.groups.length}${r.next ? ' or more' : ''} found` };
  },
  async find_files(s, { text }) {
    const folder = setupPlace(s).codeFolder; if (!folder) return wrong('There is no code folder to look in. Ask the person for the full path.');
    const r = await api().fileIndex('find', { folder, query: text.trim(), limit: 40 }); if (!r?.ok) return wrong(r?.error || 'The code folder couldn\'t be read');
    const c = await call('clean', { texts: [r.paths.join('\n')], secrets: cachedTokenValues() }); if (!c.ok) return wrong(c.error);
    return { text: c.texts[0] || 'No file fits this.', summary: `${r.of ?? r.paths.length} found` };
  },
  change_setup: changeSetup,
  async run_task(s, input, t) {
    const { list, problem } = wantedOf(setupPlace(s), input, wants('setup')); if (problem) return wrong(problem);
    const stop = new AbortController(); stops.set(t.id, stop);
    try {
      const results = await runAll(list, { signal: stop.signal, ask: true }).done;
      return { text: outcomeText(results), summary: outcomeShort(results), failed: results.every((r) => r.state === 'failed') };
    } finally { stops.delete(t.id); }
  },
};
const stops = new Map(); // tool call id → what ends the run that Claude was allowed
const run = (s, t) => TOOLS[t.name](s, t.input, t);
// The request the chat is about, with the environment it was sent in.
function base(s) {
  const loc = s.kind === 'response' && s.reqId && findReq(s.reqId), url = s.res?.requestData?.url; if (!loc || !url) return null;
  return { loc: { ...loc, p: { ...loc.p, activeEnv: s.envId } }, url };
}
// The approval card says whether the sign-in goes along.
const signedInFor = (s, input) => { try { return requestFor(input, base(s)).signedIn; } catch { return false; } };

// ---- the page
// The saved topics. A tab whose topic isn't among them any more is closed.
async function loadTopics() {
  if (!chatOn() && !chatTabs().length) return;
  const r = await call('list'); claudePage.list = r.ok ? r.chats : [];
  const gone = r.ok ? chatTabs().filter((id) => !chatExists(id)) : []; for (const id of gone) closeKey(chatKey(id));
  if (gone.length) renderAll(); else renderTabBar();
}
async function loadList() {
  await Promise.all([
    loadTopics(),
    api().claudeSessions('list').then((r) => { claudePage.sessions = r.sessions || []; claudePage.sessionsError = r.ok ? '' : r.error || 'Unknown error'; }),
  ]);
  drawPage();
}
// A session of Claude Code, to read.
async function openPast({ id, project: folder }, all = false) {
  const s = claudePage.sessions?.find((x) => x.id === id && x.project === folder); if (!s) return;
  const past = claudePage.past = { ...s, items: null, earlier: 0 }; claudePage.setup = false; if (!showing('claude')) setPage('claude'); drawPage();
  const r = await api().claudeSessions('open', { id, project: folder, all }); if (claudePage.past !== past) return;
  if (!r.ok) { claudePage.past = null; notify(r.error, 'error', 8000); return void loadList(); }
  Object.assign(past, { items: r.items, earlier: r.earlier }); drawPage();
  const el = document.querySelector('.ai-past-log'); if (el) el.scrollTop = all ? 0 : el.scrollHeight;
}
async function loadSetup() {
  const c = DB.settings.chat, place = currentPlace().aws; if (!c.profile && !c.filesDir && place?.filesDir) c.filesDir = place.filesDir;
  const [m, a] = await Promise.all([call('models'), api().aws('state', signIn())]);
  if (m.ok) claudePage.models = m.models;
  Object.assign(claudePage, a.ok ? { profiles: a.profiles, files: a.files } : { profiles: [] }); drawPage();
}
export function openSetup() { claudePage.setup = true; claudePage.past = null; claudePage.filled = null; setPage('claude'); return loadSetup(); }
const openPage = () => { setPage('claude'); if (!chatOn()) return Promise.all([loadSetup(), loadList()]); claudePage.key && spotAt(claudePage.key) || newPageChat(); drawPage(); return loadList(); };
// The topic gets a tab of its own: the Claude tab, if that shows it. The next topic then opens in a new Claude tab.
function leavePage(s) {
  if (claudePage.key !== s.key) return;
  if (!claudePage.setup && !claudePage.past) replaceKey(pageKey('claude'), chatKey(s.talk.chat.id));
  claudePage.key = null;
}
function openOwn(s) { leavePage(s); S.chat = s.talk.chat.id; setPage('chat'); focusBox(s); if (viewOpen('claude')) return loadList(); return null; }
async function spotSaved(id) {
  const had = spotOf(id); if (had) return had;
  const r = await call('open', { id }); if (!r.ok || !r.chat) return null;
  return spotOf(id) || makeSpot({ key: `page:${uid()}`, kind: 'page', told: new Set(['instructions']) }, { ...newChat(), ...r.chat });
}
// A new topic, in the Claude tab. One that is open there stays open, in a tab of its own.
function newPageChat(given, placeId = currentProject()?.id || null) {
  const now = spotAt(claudePage.key); if (now?.talk.chat.items.length && isOpen(pageKey('claude'))) leavePage(now);
  const s = makeSpot({ key: `page:${uid()}`, kind: 'page', given }, { ...newChat(), placeId }); claudePage.key = s.key; claudePage.past = null; return s;
}
// A new topic that knows something from another page. given: [{ key: one of TITLES, text }], without secrets.
export function topicAbout({ title, placeId, given }) {
  if (!chatOn()) return openSetup();
  const s = newPageChat(given, placeId); s.talk.chat.title = title.slice(0, 80); front(); drawPage(); focusBox(s); return loadList();
}
function front() { claudePage.setup = false; claudePage.past = null; if (!showing('claude')) setPage('claude'); }
// Fills in what Claude Code's settings.json has. The person looks at it, checks the connection and turns it on.
const NAMES = { profile: 'AWS profile', region: 'region', address: 'private address', model: 'model', caFile: 'company certificate file' };
async function fillIn() {
  const r = await call('claudeCode'); if (!r.ok) { claudePage.filled = { error: r.error }; return drawPage(); }
  const c = DB.settings.chat, keys = Object.keys(NAMES).filter((k) => r.values[k]), changed = keys.filter((k) => c[k] !== r.values[k]);
  if (changed.length) { for (const k of changed) c[k] = r.values[k]; c.on = false; claudePage.steps = null; claudePage.setup = true; claudePage.other = false; saveDB(); applyAiSetting(); }
  claudePage.filled = { file: r.file, names: keys.map((k) => NAMES[k]), left: r.left }; return drawPage();
}
async function check() {
  Object.assign(claudePage, { checking: true, steps: null }); drawPage();
  const r = await call('check', { settings: DB.settings.chat });
  Object.assign(claudePage, { checking: false, steps: r.ok ? r.steps : [{ id: 'address', ok: false, text: r.error }] }); drawPage();
}
// AI assistance is opt-in: nothing asks Claude before the setup is done and turned on.
export function applyAiSetting() { const btn = document.getElementById('investigate-btn'); if (btn) btn.hidden = !chatOn(); }
function turn(to) { DB.settings.chat.on = to; saveDB(); applyAiSetting(); if (to) { claudePage.setup = false; notify('Claude chat is on'); } renderAll(); }
async function sso(d) {
  notify('Finish signing in in your browser…'); const r = await api().aws('ssoSignIn', signIn()); if (!r.ok) return notify(r.error, 'error', 10000);
  const s = spotOf(d.chat); return s ? s.talk.retry() : check();
}

async function investigate() {
  if (!chatOn()) return openSetup();
  const r = await api().investigate({ options: DB.settings.aiPrompt, secrets: cachedTokenValues() });
  if (!r.ok) return notify(`Could not read the login window. ${r.error || ''}`, 'error', 8000);
  claudePage.setup = false; const s = newPageChat(r.sections); setPage('claude'); loadList();
  return ask(s, 'What is wrong on this page?');
}

// ---- actions
const store = (s) => { s.talk.save(); draw(s); return loadList(); };
const unfold = (id = '') => { const l = DB.settings.layout; if (l.chatFolded.includes(id)) { l.chatFolded = l.chatFolded.filter((x) => x !== id); saveDB(); } };
// Another project has other logs, so Claude is told those.
function moveTo(s, placeId) { if (s.talk.chat.placeId === placeId) return; s.talk.chat.placeId = placeId; if (s.kind === 'page') { s.sections = null; s.setupTold = null; s.runnablesTold = null; s.told.delete('sources'); } }
const spot = (fn) => (d, el) => { const s = spotOf(d.chat); return s ? fn(s, d, el) : null; };
export const focusBox = (s) => setTimeout(() => cardsOf(s)[0]?.querySelector('textarea')?.focus(), 0);
function show(s, question) {
  s.shown = true;
  if (question && !s.talk.chat.items.length) return ask(s, question);
  draw(s); focusBox(s); return null;
}
export const chatActions = {
  'open-claude': () => openPage(),
  'claude-icon'() { const open = viewOpen('claude'); showView('claude', { toggle: true }); if (!open) return showing('chat') ? loadList() : openPage(); if (showing('claude')) drawPage(); return null; },
  trace(d) {
    if (!chatOn()) return openSetup();
    const s = spotForResponse(d); return s && show(s, s.res.error || s.res.status >= 400 ? 'Why did this fail?' : '');
  },
  'cw-claude'() { if (!chatOn()) return openSetup(); const s = spotForLogs(); return s && show(s); },
  'chat-send': spot((s) => ask(s, s.draft)),
  'chat-next': spot((s, d) => ask(s, d.text)),
  'chat-stop': spot((s) => s.talk.stop()),
  'chat-allow': spot((s, d) => { const t = waiting(s.talk.chat).find((x) => x.id === d.id); if (t?.name === 'change_setup' && !stillAsShown(s, t)) return draw(s);
    if (t?.name === 'run_task' && !runAsShown(t, setupPlace(s))) { notify('What would run has changed since Claude asked. Look at it again.', 'error', 8000); return draw(s); }
    return s.talk.allow(d.id); }),
  ...setupActions((s) => draw(s)),
  'chat-run-stop'(d) { stops.get(d.id)?.abort(); },
  'chat-refuse': spot((s, d) => s.talk.refuse(d.id)),
  'chat-retry': spot((s) => s.talk.retry()),
  'chat-sso': sso,
  'chat-close': spot((s) => { s.shown = false; draw(s); }),
  'chat-tab': spot(openOwn),
  // A topic's own tab comes forward. After a restart its topic is read first.
  async 'chat-show'({ id }) {
    S.chat = id; setPage('chat'); if (spotOf(id)) return;
    if (await spotSaved(id)) { const el = pageEl(chatKey(id)); if (el) renderPage(chatKey(id)); renderTabBar(); return; }
    closeKey(chatKey(id)); renderAll(); notify('This topic is no longer there', 'error');
  },
  'chat-sent': spot(async (s) => {
    s.view = s.view === 'sent' ? 'chat' : 'sent'; redrawCards(s); if (s.view !== 'sent') return;
    try { await gather(s); if (s.kind === 'page') await setSetup(s); await setRunnables(s); const news = s.kind === 'logs' && !s.told.has('lines') && await logLinesFor(s); if (news) setLines(s, news.text); } catch (err) { s.sections ||= []; notify(err.message, 'error', 8000); }
    redrawCards(s);
  }),
  'chat-always'() { setPage('settings'); document.querySelector('[data-ai-section]')?.scrollIntoView({ block: 'center' }); },
  // To the lines on screen, or else shown below the answer.
  'chat-lines': spot((s, d, el) => {
    const from = +d.from, to = +d.to, id = [...s.ids].find(([n]) => n >= from && n <= to)?.[1], place = el.closest('[data-where]')?.dataset.where !== 'page';
    const line = place && (document.querySelector(`.ai-sheet [data-line="${from}"]`) || (id && document.querySelector(`#cw-log-text [data-line="${CSS.escape(id)}"]`)));
    if (line) { line.scrollIntoView({ block: 'center' }); line.classList.add('ai-flash'); setTimeout(() => line.classList.remove('ai-flash'), 1500); return; }
    s.peek = [from, to]; redrawCards(s); document.querySelector(`[data-chat-card="${s.talk.chat.id}"] .ai-peek`)?.scrollIntoView({ block: 'nearest' });
  }),
  'chat-lines-close': spot((s) => { s.peek = null; redrawCards(s); }),
  'chat-note': spot((s) => {
    const { chat } = s.talk, said = chat.items.findLast((x) => x.who === 'claude'), asked = chat.items.findLast((x) => x.who === 'you'); if (!said) return;
    const p = placeOf(s), quote = (_m, a, b) => { const got = citedLines(chat, +a, +(b || a)); return got ? `\n\n\`\`\`\n${got.lines.join('\n')}\n\`\`\`\n` : ''; };
    const n = addNote(p.id === GENERAL ? null : p.id); updateNote(n.id, { title: asked?.text.slice(0, 80) || 'Claude', body: answerParts(said.text).text.replace(/ ?\[lines? (\d+)(?:\s*[-–]\s*(\d+))?\]/g, quote) });
    S.notes.id = n.id; saveDB(); openSide('notes'); notify('Saved as a note');
  }),
  'chat-new'(d) {
    const now = spotAt(claudePage.key), placeId = d.place || null; unfold(d.place);
    if (!now || now.kind !== 'page' || now.talk.chat.items.length) newPageChat(undefined, placeId); else moveTo(now, placeId);
    front(); drawPage(); focusBox(spotAt(claudePage.key));
  },
  'chat-project-new'() {
    openModal({ title: 'New project', ok: 'Create', hint: 'It is also a project in the rest of the app.', fields: [{ key: 'name', label: 'Name' }], onOk: ({ name }) => {
      if (!name.trim()) return; const p = addProject(name.trim()); saveDB(); renderAll(); chatActions['chat-new']({ place: p.id });
    } });
  },
  'chat-fold'(d) { const l = DB.settings.layout; l.chatFolded = l.chatFolded.includes(d.place) ? l.chatFolded.filter((id) => id !== d.place) : [...l.chatFolded, d.place]; saveDB(); renderSideView(); },
  // Where the sidebar shows something else.
  'chat-topics'(d, el) {
    openMenu(topicGroups().filter((g) => g.topics.length).flatMap((g) => [{ head: g.name }, ...g.topics.map((t) => ({ label: t.title, hint: t.open ? '✓' : '', run: () => chatActions['chat-open']({ id: t.id }) }))]), el);
  },
  'chat-rename': spot((s) => {
    const { chat } = s.talk;
    openModal({ title: 'Rename this topic', ok: 'Rename', fields: [{ key: 'title', label: 'Name', value: chat.title }], onOk: ({ title }) => { if (!title.trim()) return null; chat.title = title.trim().slice(0, 80); return store(s); } });
  }),
  'chat-move': spot((s, d, el) => {
    const at = project(s.talk.chat.placeId)?.id || '';
    openMenu(topicGroups().map((g) => ({ label: g.name, hint: g.id === at ? '✓' : '', run: () => { moveTo(s, g.id || null); unfold(g.id); return store(s); } })), el);
  }),
  // In the Claude tab, or in its own: where it has one, and with Ctrl or ⌘.
  async 'chat-open'(d, _el, e) {
    const s = await spotSaved(d.id); if (!s) { notify('This topic is no longer there', 'error'); return loadList(); }
    if (d.own || e?.ctrlKey || e?.metaKey || isOpen(chatKey(d.id))) return openOwn(s);
    claudePage.key = s.key; front(); return drawPage();
  },
  'chat-delete'(d) {
    openModal({ title: 'Delete this topic?', ok: 'Delete', fields: [], onOk: async () => {
      const s = spotOf(d.id); if (s) { s.talk.stop(); s.shown = false; draw(s); dropSpot(s.key); if (claudePage.key === s.key) newPageChat(undefined, s.talk.chat.placeId); }
      if (isOpen(chatKey(d.id))) { closeKey(chatKey(d.id)); renderAll(); }
      await call('remove', { id: d.id }); return loadList();
    } });
  },
  'chat-past': (d) => openPast(d),
  'chat-past-all': () => openPast(claudePage.past, true),
  async 'chat-past-resume'() { const text = `claude --resume ${claudePage.past.id}`; await copyText(text); notify(`Copied ${text}`); },
  'chat-code-every'() { claudePage.every = true; renderSideView(); },
  'chat-setup': () => openSetup(),
  'chat-setup-done'() { claudePage.setup = false; return openPage(); },
  'chat-check': check,
  'chat-fill': fillIn,
  'chat-on': async () => { turn(true); return openPage(); },
  'chat-off': () => turn(false),
};

// ---- typing
const FIELD = { 'chat-profile': 'profile', 'chat-region': 'region', 'chat-address': 'address', 'chat-model-id': 'model', 'chat-filesDir': 'filesDir', 'chat-caFile': 'caFile' };
// A changed connection has to be checked again before anything is sent over it.
function setField(key, value) {
  const c = DB.settings.chat; if (c[key] === value) return; c[key] = value; saveDB();
  if (!c.on && !claudePage.steps) return;
  c.on = false; claudePage.steps = null; claudePage.setup = true; applyAiSetting(); drawPage();
}
export function onChatInput(el) {
  if (onWhisperInput(el)) return true;
  if (el.id === 'chat-find') { claudePage.find = el.value; const list = document.getElementById('chat-code-list'); if (list) list.innerHTML = codeListHtml(); return true; }
  if (el.dataset?.chatText) { const s = spotOf(el.dataset.chatText); if (s) s.draft = el.value; fit(el); return true; }
  if (FIELD[el.id] && el.tagName === 'INPUT') { setField(FIELD[el.id], el.value.trim()); return true; }
  return !!el.id?.startsWith('chat-');
}
export const fit = (el) => { el.style.height = 'auto'; el.style.height = `${Math.min(140, el.scrollHeight + 2)}px`; };
export function onChatChange(el) {
  if (el.id?.startsWith('whisper-')) return onWhisperChange(el);
  if (el.dataset?.setupItem) { onSetupTick(el, (s) => draw(s)); return true; }
  if (el.dataset?.chatSection) {
    const s = spotOf(el.dataset.chat), k = el.dataset.chatSection; if (!s) return true;
    if (el.checked) s.off.delete(k); else { s.off.add(k); s.told.delete(k); if (k === 'setup') s.setupTold = null; if (k === 'runnables') s.runnablesTold = null; s.talk.forget(TITLES[k] || k); if (k === 'lines') { s.seen = new Set(); s.ids.clear(); } }
    draw(s); redrawCards(s); return true;
  }
  if (el.id === 'chat-model') { claudePage.other = !el.value; if (el.value) setField('model', el.value); drawPage(); return true; }
  if (el.id === 'chat-profile') { setField('profile', el.value.trim()); const p = claudePage.profiles?.find((x) => x.name === DB.settings.chat.profile); if (p?.region && !DB.settings.chat.region) setField('region', p.region); if (el.tagName === 'SELECT') drawPage(); return true; }
  if (el.id === 'chat-filesDir') { loadSetup(); return true; }
  return !!(el.dataset?.chatText || el.id?.startsWith('chat-'));
}
// Enter sends, Shift+Enter makes a new line.
export function onChatKey(e) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !e.target.dataset?.chatText) return false;
  const s = spotOf(e.target.dataset.chatText); if (s && !s.talk.chat.busy) ask(s, s.draft);
  return true;
}
export function initChat() {
  api().onClaudeChat?.((e) => spotOf(e.id)?.talk.onEvent(e));
  on('investigate', investigate);
  onRepoChange(() => drawAt()); findOpened(); setInterval(followBranches, AT_MS); window.addEventListener('focus', followBranches);
  if (viewOpen('claude')) loadList(); else if (chatTabs().length) loadTopics();
  const topicAt = (e) => e.target.closest?.('[data-action="chat-open"]')?.dataset.id;
  document.addEventListener('auxclick', (e) => { const id = e.button === 1 && topicAt(e); if (id) { e.preventDefault(); chatActions['chat-open']({ id, own: true }); } });
  document.addEventListener('contextmenu', (e) => {
    const id = topicAt(e); if (!id) return;
    e.preventDefault(); openMenu([{ label: 'Open', run: () => chatActions['chat-open']({ id }) }, { label: 'Open in its own tab', run: () => chatActions['chat-open']({ id, own: true }) }], { x: e.clientX, y: e.clientY });
  });
}
