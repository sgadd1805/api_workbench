// The Claude chat: the card on a response or a log, and the Claude page (S.page === 'claude') with the setup and earlier chats.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { markdown } from '../../shared/markdown.js';
import { DB } from '../store.js';
import { answerParts, citedLines, markedLines, onlyReads, waiting } from '../chat.js';
import { allSpots, claudePage, modelName, spotAt } from '../chats.js';
import { btn, when } from './gitpage.js';

const lineWord = (a, b) => (b && +b !== +a ? `lines ${a}-${b}` : `line ${a}`);
const badLine = (l) => /\b(ERROR|FATAL|SEVERE)\b/.test(l);
// Claude's words are untrusted: they may repeat what a stranger wrote. So no links, and no pictures.
export function answerHtml(text, id) {
  return markdown(text, { links: false })
    .replace(/<pre class="md-code">([\s\S]*?)<\/pre>/g, (_m, code) => `<pre class="md-code">${code.split('\n').map((l) => (badLine(l) ? `<span class="lvl-error">${l}</span>` : l)).join('\n')}</pre>`)
    .replace(/\[lines? (\d+)(?:\s*[-–]\s*(\d+))?\]/g, (_m, a, b) => `<button class="link-btn" data-action="chat-lines" data-chat="${id}" data-from="${a}" data-to="${b || a}" title="Show in the log">${lineWord(a, b)}</button>`);
}

// ---- what Claude asked for
const PERIOD = [[1440 * 7, 'last 7 days'], [1440, 'last 24 hours'], [60, 'last hour']];
const period = (m) => PERIOD.find(([n]) => n === m)?.[1] || (m % 1440 === 0 ? `last ${m / 1440} days` : m % 60 === 0 ? `last ${m / 60} hours` : `last ${m} minutes`);
const searchOf = (i) => `<b>${esc(i.where)}</b>${i.text ? ` for “${esc(i.text)}”` : ''}, ${period(i.minutes)}`;
const ASKS = {
  send_request: (t, s) => ({ title: 'Send this request?', yes: 'Send it', no: 'Don\'t send',
    what: `<div class="ai-req"><span class="method-tag m-${esc(t.input.method)}">${esc(t.input.method)}</span><span class="mono">${esc(t.input.url)}</span></div>${t.input.body ? `<pre class="md-code">${esc(t.input.body)}</pre>` : ''}`,
    hint: `${onlyReads(t.input) ? 'It only reads.' : '<span class="warn-text">It can change data.</span>'} ${t.signedIn ? 'It uses this request\'s headers and sign-in.' : s.kind === 'response' ? 'It goes to another server, so your sign-in isn\'t sent.' : 'No sign-in is sent.'} Claude will see the response.` }),
  search_logs: (t) => ({ title: 'Search this log?', yes: 'Search', no: 'Don\'t search', what: `<div>${searchOf(t.input)}</div>`, hint: 'Claude will see the lines found, without passwords and tokens.' }),
  find_log_groups: (t) => ({ title: 'Look up log groups?', yes: 'Look up', no: 'Don\'t', what: `<div>Names with “${esc(t.input.text)}”</div>`, hint: 'Claude will see the names found.' }),
};
const DID = {
  send_request: (i) => `sending <span class="mono">${esc(i.method)} ${esc(i.url)}</span>`,
  search_logs: (i) => `a search of ${searchOf(i)}`,
  find_log_groups: (i) => `looking up log groups with “${esc(i.text)}”`,
};
function toolHtml(t, s) {
  const id = s.talk.chat.id;
  if (!ASKS[t.name]) return '';
  if (t.state === 'asked') { const a = ASKS[t.name](t, s); return `<section class="ai-ask" aria-label="${esc(a.title)}"><b>${a.title}</b>${a.what}<div class="hint">${a.hint}</div><div class="ai-row">${btn('chat-allow', a.yes, '', { cls: 'btn-primary', data: `data-chat="${id}" data-id="${esc(t.id)}"` })}${btn('chat-refuse', a.no, '', { data: `data-chat="${id}" data-id="${esc(t.id)}"` })}</div></section>`; }
  let what; try { what = DID[t.name](t.input); } catch { what = esc(t.name); } // it can be anything when it was refused as wrong
  if (t.state === 'running') return `<div class="ai-did" role="status">You allowed ${what}…</div>`;
  if (t.state === 'refused') return `<div class="ai-did">You didn't allow ${what}</div>`;
  return `<div class="ai-did">${icon(t.state === 'failed' ? 'warning' : 'check')}<span>${t.state === 'failed' ? 'Tried' : 'You allowed'} ${what}${t.summary ? `<span class="hint">: ${esc(t.summary)}</span>` : ''}</span></div>`;
}

// ---- the conversation
const PRIVATE = new Set(['address', 'public', 'unreachable', 'certificate']);
function problemHtml(c, id) {
  const p = c.problem, mine = PRIVATE.has(p.kind), unsent = c.items.some((x) => x.unsent);
  return `<section class="ai-problem" role="alert"><div class="ai-row">${icon('warning')}<b>${mine ? 'Can\'t reach Claude privately' : p.kind === 'signIn' ? 'Not signed in to AWS' : 'Claude couldn\'t answer'}</b></div>
    <div>${esc(p.text)}${/[.!?]$/.test(p.text) ? '' : '.'}${p.kind === 'unreachable' ? ' Check that your VPN is connected, then try again.' : ''}</div>
    ${unsent ? `<div>Nothing was sent${mine ? ', and the app won\'t use the public internet instead' : ''}.</div>` : ''}
    <div class="ai-row">${p.sso ? btn('chat-sso', 'Sign in with single sign-on', 'Opens your browser', { cls: 'btn-primary', data: `data-chat="${id}"` }) : ''}${c.pending ? btn('chat-retry', 'Try again', '', { cls: p.sso ? 'btn-ghost' : 'btn-primary', data: `data-chat="${id}"` }) : ''}${btn('chat-setup', 'Chat settings')}</div></section>`;
}
function peekHtml(s) {
  const got = s.peek && citedLines(s.talk.chat, ...s.peek); if (!got) return s.peek ? '<p class="hint">These lines are no longer here.</p>' : '';
  return `<div class="ai-peek"><div class="ai-row"><span class="hint grow">${esc(got.where)} ${lineWord(...s.peek)}</span>${btn('chat-lines-close', icon('close'), 'Hide these lines', { data: `data-chat="${s.talk.chat.id}"` })}</div><pre class="md-code">${got.lines.map((l) => (badLine(l) ? `<span class="lvl-error">${esc(l)}</span>` : esc(l))).join('\n')}</pre></div>`;
}
// first: also show the question that a button asked
export function talkHtml(s, { first = true } = {}) {
  const c = s.talk.chat, id = c.id, end = c.items.findLastIndex((x) => x.who === 'claude'), quiet = !c.busy && !waiting(c).length;
  const item = (x, i) => {
    if (x.who === 'you') return i === 0 && !first && !x.unsent ? '' : `<div class="ai-you${x.unsent ? ' unsent' : ''}">${esc(x.text)}</div>${x.unsent ? '<div class="ai-unsent hint">Not sent</div>' : ''}`;
    if (x.who === 'note') return `<div class="hint">${esc(x.text)}</div>`;
    if (x.who === 'tool') return toolHtml(x, s);
    const { text, next } = answerParts(x.text);
    return `<div class="ai-said">${answerHtml(text, id)}</div>${i === end && quiet && !c.problem ? `${peekHtml(s)}<div class="ai-row">${next.map((q) => btn('chat-next', esc(q), 'Ask this', { data: `data-chat="${id}" data-text="${esc(q)}"` })).join('')}${btn('chat-note', 'Save as a note', '', { data: `data-chat="${id}"` })}</div>` : ''}`;
  };
  const writing = answerParts(c.writing).text;
  return `${c.items.map(item).join('')}${writing ? `<div class="ai-said">${answerHtml(writing, id)}</div>` : ''}${s.gathering ? '<div class="hint" role="status">Collecting what Claude needs…</div>' : c.busy && !writing ? '<div class="hint" role="status">Claude is looking at it…</div>' : ''}${c.problem ? problemHtml(c, id) : ''}`;
}

const HIDDEN = '[REDACTED]';
const countOf = (t) => t.split(HIDDEN).length - 1;
function sentHtml(s) {
  const id = s.talk.chat.id, box = (x) => {
    const n = countOf(x.text), lines = x.text.split('\n'), on = !s.off.has(x.key);
    return `<div class="ai-sent"><label><input type="checkbox" data-chat-section="${esc(x.key)}" data-chat="${id}" ${on ? 'checked' : ''}/><b>${esc(x.title)}</b><span class="grow"></span><span class="hint">${!on ? 'Left out' : n ? `${n} ${n === 1 ? 'value' : 'values'} hidden` : 'Nothing hidden'}</span></label>
      ${on ? `<pre>${esc(lines.slice(0, 12).join('\n')).replaceAll(esc(HIDDEN), '<span class="ai-hidden">hidden</span>')}</pre>${lines.length > 12 ? `<details><summary class="hint">and ${lines.length - 12} more ${lines.length === 13 ? 'line' : 'lines'}</summary><pre>${esc(lines.slice(12).join('\n')).replaceAll(esc(HIDDEN), '<span class="ai-hidden">hidden</span>')}</pre></details>` : ''}` : ''}</div>`;
  };
  return `<h4>What Claude is sent</h4><p class="hint">Passwords, tokens and cookies are taken out first. Untick anything else you want to leave out. It then isn't sent again with your next questions.</p>
    ${!s.sections ? '<p class="hint" role="status">Collecting…</p>' : s.sections.map(box).join('') || '<p class="hint">Only what you type.</p>'}
    <div class="ai-row">${btn('chat-sent', 'Done', '', { cls: 'btn-primary', data: `data-chat="${id}"` })}${btn('chat-always', 'Always leave these out…', 'Opens Settings')}</div>`;
}

const PLACEHOLDER = { response: 'Ask about this request…', logs: 'Ask about these logs…', page: 'Ask something…' };
// where: sets the fields of the same chat apart when it is on screen twice
export function footHtml(s, where) {
  const c = s.talk.chat, id = c.id, off = c.problem && PRIVATE.has(c.problem.kind), asked = c.items.length > 0;
  return `<div class="ai-box"><textarea id="chat-text-${where}-${id}" data-chat-text="${id}" rows="1" placeholder="${asked && s.kind !== 'page' ? 'Ask a follow-up…' : PLACEHOLDER[s.kind]}" aria-label="Message to Claude">${esc(s.draft)}</textarea>
      ${c.busy ? `<button class="ai-send" data-action="chat-stop" data-chat="${id}" title="Stop" aria-label="Stop">${icon('stop')}</button>` : `<button class="ai-send" data-action="chat-send" data-chat="${id}" title="Send (Enter)" aria-label="Send">${icon('send')}</button>`}</div>
    <div class="ai-lock${off ? ' warn-text' : ''}">${icon('lock')}<span>${off ? 'Private connection not available' : `Private AWS connection, ${esc(modelName(DB.settings.chat.model))}`}</span><span class="grow"></span><button class="link-btn" data-action="chat-sent" data-chat="${id}">See what's sent</button></div>`;
}
const insideHtml = (s, where) => (s.view === 'sent' ? `<div class="ai-log" data-scroll="ai-sent-${s.talk.chat.id}">${sentHtml(s)}</div>`
  : `<div class="ai-log" role="log" data-scroll="ai-${where}-${s.talk.chat.id}" data-chat-log="${s.talk.chat.id}">${talkHtml(s, { first: where === 'page' })}</div><div class="ai-foot">${footHtml(s, where)}</div>`);
export function cardInside(s, where) {
  const c = s.talk.chat;
  if (where === 'page') return insideHtml(s, where);
  return `<div class="ai-tools">${icon('chat', { size: 16 })}<span class="grow"></span>${c.items.length ? btn('chat-tab', 'Open in a tab', 'More room for a long chat', { data: `data-chat="${c.id}"` }) : ''}${btn('chat-close', icon('close'), 'Hide this. It stays under earlier chats.', { data: `data-chat="${c.id}"` })}</div>${insideHtml(s, where)}`;
}
export const cardHtml = (s, where = 'place') => (s?.shown || where === 'page' ? `<section class="ai-card ai-${where}" data-chat-card="${s.talk.chat.id}" data-where="${where}" aria-label="Claude">${cardInside(s, where)}</section>` : '');

// The server log under a response, with Claude's notes beside its lines.
export function sheetHtml(s) {
  if (!s?.shown || !s.sheet.length || s.off.has('logs') || !s.talk.chat.items.length) return '';
  const marks = markedLines(s.talk.chat);
  return `<section class="ai-sheet"><h4>Server log for this request</h4><div class="ai-lines" data-scroll="ai-sheet">${s.sheet.map(([n, l]) => `<div class="ai-line${marks.has(n) ? ' marked' : ''}${badLine(l) ? ' lvl-error' : ''}" data-line="${n}">${esc(l)}</div>${marks.get(n) ? `<div class="ai-note">${esc(marks.get(n))}</div>` : ''}`).join('')}</div></section>`;
}
// For the open CloudWatch log group → Map(line id → note or ''), or null when Claude spoke of none of its lines
export function marksIn(s) {
  if (!s?.shown) return null;
  const out = new Map(); for (const [n, note] of markedLines(s.talk.chat)) if (s.ids.has(n)) out.set(s.ids.get(n), note);
  return out.size ? out : null;
}

// ---- the Claude page
function setupHtml() {
  const c = DB.settings.chat, st = claudePage, known = st.models.some((m) => m.id === c.model), good = st.steps?.length === 3 && st.steps.every((x) => x.ok), other = st.other || (st.models.length > 0 && !known);
  const field = (id, label, html, hint = '') => `<label for="${id}">${label}</label>${html}${hint ? `<p class="hint">${hint}</p>` : ''}`;
  const text = (id, value, more = '') => `<input type="text" id="${id}" value="${esc(value)}" spellcheck="false" ${more}/>`;
  const list = st.profiles || [];
  return `<div class="ai-setup"><h3>Set up Claude chat</h3><p class="hint">Claude runs on Bedrock through your company's AWS account. Chat stays off until this is done.</p>
    ${field('chat-profile', 'AWS profile', list.length ? `<select id="chat-profile"><option value="">Choose…</option>${[...new Set([...list.map((p) => p.name), ...(c.profile ? [c.profile] : [])])].map((n) => `<option ${n === c.profile ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : text('chat-profile', c.profile), st.profiles && !list.length ? `No AWS profiles were found in ${esc(st.files)}. Your AWS team can tell you how to add one.` : '')}
    ${(st.profiles && !list.length) || c.filesDir ? field('chat-filesDir', 'Folder with your AWS config and credentials files', text('chat-filesDir', c.filesDir), 'Leave it empty for the usual place.') : ''}
    ${field('chat-region', 'Region', text('chat-region', c.region, 'placeholder="such as us-east-1"'))}
    ${field('chat-address', 'Private Bedrock address', text('chat-address', c.address, 'class="mono" placeholder="https://vpce-….bedrock-runtime.us-east-1.vpce.amazonaws.com"'), 'Your AWS team can give you this: the address of a PrivateLink endpoint for Bedrock. The app won\'t connect to a public address.')}
    ${field('chat-model', 'Model', `<select id="chat-model">${st.models.map((m) => `<option value="${esc(m.id)}" ${m.id === c.model && !other ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}<option value="" ${other ? 'selected' : ''}>Another…</option></select>${other ? text('chat-model-id', known ? '' : c.model, 'class="mono" placeholder="Model id or inference profile" aria-label="Model id"') : ''}`)}
    ${st.steps || st.checking ? `<div class="ai-check"><b>Connection check</b>${(st.steps || []).map((x) => `<div class="ai-row ${x.ok ? '' : 'error-text'}">${icon(x.ok ? 'check' : 'warning')}<span>${esc(x.text)}</span></div>${x.kind === 'unreachable' ? '<p class="hint">Check that your VPN is connected.</p>' : ''}${x.sso ? btn('chat-sso', 'Sign in with single sign-on', 'Opens your browser', { cls: 'btn-primary' }) : ''}`).join('')}${st.checking ? '<div class="hint" role="status">Checking…</div>' : ''}</div>` : ''}
    <div class="ai-row">${c.on ? `${btn('chat-setup-done', 'Done', '', { cls: 'btn-primary' })}${btn('chat-off', 'Turn off chat')}` : good ? btn('chat-on', 'Turn on chat', '', { cls: 'btn-primary' }) : ''}${btn('chat-check', st.steps ? 'Check again' : 'Check the connection', '', { cls: c.on || good ? 'btn-ghost' : 'btn-primary', off: st.checking })}</div>
    <p class="hint">The check asks the model for one word. Nothing about your requests is sent.</p></div>`;
}
const titleOf = (c) => c.title || 'New chat';
// ---- every earlier session: this app's chats and Claude Code's
const DAY = new Intl.DateTimeFormat([], { weekday: 'long' }), MONTH = new Intl.DateTimeFormat([], { month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat([], { timeStyle: 'short' }), DATE = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }); // what the heading above doesn't say
export function dayName(at, now = Date.now()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0); const that = new Date(at); that.setHours(0, 0, 0, 0);
  const days = Math.round((start - that) / 86_400_000); return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? DAY.format(that) : MONTH.format(that);
}
const timeIn = (at, now = Date.now()) => (dayName(at, now) === MONTH.format(at) ? DATE : TIME).format(at);
const folderName = (cwd) => cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
const ONLY = [['', 'All'], ['chat', 'Chats'], ['code', 'Claude Code']];
function pastRow(c) {
  const mine = claudePage.past ? c.code && c.id === claudePage.past.id && c.project === claudePage.past.project : !c.code && c.id === spotAt(claudePage.key)?.talk.chat.id;
  const act = c.code ? `data-action="chat-past" data-id="${esc(c.id)}" data-project="${esc(c.project)}" title="${esc([c.title, c.cwd].filter(Boolean).join('\n'))}"` : `data-action="chat-open" data-id="${esc(c.id)}"`;
  const where = c.code ? `Claude Code${c.cwd ? `, ${esc(folderName(c.cwd))}` : ''}` : 'Chat';
  return `<div class="ai-past${mine ? ' active' : ''}"><button class="gl-row" ${act}>${icon(c.code ? 'commands' : 'chat')}<span class="grow"><span class="gl-title">${esc(titleOf(c))}</span><span class="hint">${where} · ${esc(timeIn(c.at))}</span></span></button>${c.code ? '' : btn('chat-delete', icon('trash'), 'Delete this chat', { data: `data-id="${esc(c.id)}"` })}</div>`;
}
export function pastListHtml() {
  const open = new Map(allSpots().filter((s) => s.talk.chat.items.length).map((s) => [s.talk.chat.id, s.talk.chat])), saved = (claudePage.list || []).filter((c) => !open.has(c.id));
  const words = claudePage.find.toLowerCase().split(/\s+/).filter(Boolean), { only } = claudePage;
  const every = [...(only === 'code' ? [] : [...[...open.values()].map((c) => ({ id: c.id, title: c.title, at: c.at })), ...saved]), ...(only === 'chat' ? [] : (claudePage.sessions || []).map((c) => ({ ...c, code: true })))];
  const all = every.filter((c) => { const text = `${titleOf(c)}\n${c.first || ''}\n${c.cwd || ''}\n${c.branch || ''}`.toLowerCase(); return words.every((w) => text.includes(w)); }).sort((a, b) => b.at - a.at);
  let day = ''; const rows = all.map((c) => { const d = dayName(c.at), head = d === day ? '' : `<div class="side-list-title">${esc(d)}</div>`; day = d; return head + pastRow(c); }).join('');
  const none = every.length ? 'Nothing found.' : claudePage.sessions === null ? 'Looking…' : only === 'code' ? 'No Claude Code sessions were found on this computer.' : 'None yet. Ask on a failed response, on a CloudWatch log, or here.';
  return `${rows || `<p class="hint gp-pad">${none}</p>`}${only !== 'chat' && claudePage.sessionsError ? `<p class="error-text gp-pad">Couldn't read the Claude Code sessions: ${esc(claudePage.sessionsError)}</p>` : ''}${only !== 'chat' && claudePage.sessions?.length ? '<p class="hint gp-pad">Claude Code deletes its own sessions after 30 days, unless its cleanupPeriodDays setting says otherwise.</p>' : ''}`;
}
function listHtml() {
  return `<div class="ai-find"><div class="ai-row">${DB.settings.chat.on ? btn('chat-new', `${icon('plus')} New chat`) : '<b>Claude sessions</b>'}<span class="grow"></span>${btn('chat-setup', icon('gear'), 'Chat settings')}</div><input type="text" id="chat-find" value="${esc(claudePage.find)}" placeholder="Find by title or folder…" aria-label="Find a session"/><div class="ai-row">${ONLY.map(([k, name]) => `<button class="btn-ghost small${claudePage.only === k ? ' on' : ''}" data-action="chat-only" data-only="${k}" aria-pressed="${claudePage.only === k}">${name}</button>`).join('')}</div></div>
    <div class="gp-scroll" id="chat-past-list" data-scroll="ai-list">${pastListHtml()}</div>`;
}

// A session of Claude Code: what was said, with the steps in between folded.
const stepHtml = (x) => `<details class="ai-step"><summary>${x.failed ? icon('warning') : ''}<b>${esc(x.name)}</b> <span class="mono">${esc(x.what.split('\n')[0].slice(0, 160))}</span></summary>${x.what ? `<pre class="md-code">${esc(x.what)}</pre>` : ''}${x.result ? `<pre class="md-code">${esc(x.result)}</pre>` : ''}</details>`;
function pastItems(items) {
  const out = [];
  for (let i = 0; i < items.length;) {
    const x = items[i];
    if (x.who !== 'step') { out.push(x.who === 'you' ? `<div class="ai-you">${esc(x.text)}</div>` : x.who === 'note' ? `<div class="hint">${esc(x.text)}</div>` : `<div class="ai-said">${markdown(x.text, { links: false })}</div>`); i++; continue; }
    const run = []; while (items[i]?.who === 'step') run.push(items[i++]);
    out.push(run.length === 1 ? stepHtml(run[0]) : `<details class="ai-steps"><summary>${run.length} steps${run.some((s) => s.failed) ? ', some failed' : ''}</summary>${run.map(stepHtml).join('')}</details>`);
  }
  return out.join('');
}
export function pastHtml(p) {
  return `<section class="ai-card ai-page" aria-label="Claude Code session"><div class="ai-past-head"><div class="grow"><h3>${esc(p.title)}</h3><span class="hint">${[p.cwd, p.branch && `⎇ ${p.branch}`, when(p.at)].filter(Boolean).map(esc).join(' · ')}</span></div>${btn('chat-past-resume', 'Copy resume command', `claude --resume ${p.id}`)}</div>
    <div class="ai-log ai-past-log" data-scroll="ai-past-${esc(p.id)}">${!p.items ? '<p class="hint" role="status">Reading…</p>' : `${p.earlier ? `<div>${btn('chat-past-all', `Show ${p.earlier.toLocaleString()} earlier entries`)}</div>` : ''}${pastItems(p.items) || '<p class="hint">Nothing was said in this session.</p>'}`}</div>
    <div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>Read from this computer. Nothing is sent.</span></div></div></section>`;
}
export function claudePageHtml() {
  const s = spotAt(claudePage.key), main = claudePage.past ? pastHtml(claudePage.past) : !DB.settings.chat.on || claudePage.setup ? `<div class="gp-scroll gp-pad" data-scroll="ai-setup">${setupHtml()}</div>` : s ? cardHtml(s, 'page') : '';
  return `<div class="gp-wrap aws-page"><div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml()}</div><div class="gp-main">${main}</div></div></div>`;
}
