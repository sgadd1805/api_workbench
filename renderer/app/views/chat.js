// The Claude chat: the card on a response or a log, and the Claude page (S.page === 'claude') with the setup and
// one topic, and a topic in a tab of its own (S.page === 'chat', S.chat). The topics, by project, are the sidebar's Claude view.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { markdown } from '../../shared/markdown.js';
import { DB, general, project, viewOpen } from '../store.js';
import { clock } from './meetings.js';
import { whisperHtml } from './transcripts.js';
import { waveHtml } from '../wave.js';
import { answerParts, citedLines, markedLines, onlyReads, waiting } from '../chat.js';
import { chatFolder, claudePage, modelName, spotAt, spotOf, topicGroups, isPrivateWay, offlineHint, opened, wayName, voice } from '../chats.js';
import { btn, when } from './gitpage.js';
import { signature, stateText, wantedOf, whatRuns } from '../runnables.js';
import { branchText, folderLabel, repoAt } from '../repoat.js';
import { setupAskHtml, setupDidHtml } from './setup.js';

const mac = globalThis.navigator?.platform?.startsWith('Mac');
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
  run_task: (t, s) => {
    const { list, problem } = wantedOf(placeOf(s), t.input); shownRuns.set(t, signature(list));
    if (problem) return { title: 'This can\'t be run any more', yes: '', no: 'Tell Claude', what: `<div>${esc(problem.split('\n')[0])}</div>`, hint: '' };
    const one = list.length === 1, all = one ? '' : ` tagged “${esc(t.input.tag)}”`;
    return { title: one ? `Run this ${list[0].kind}?` : `Run these ${list.length}${all}?`, yes: one ? 'Run it' : `Run all ${list.length}`, no: 'Don\'t run',
      what: list.map((x) => `<div><div class="su-head"><span class="su-kind">${x.kind}</span><b>${esc(x.item.name)}</b>${x.kind === 'task' && ['starting', 'ready'].includes(stateText(x)) ? '<span class="hint">already running, so it isn\'t started again</span>' : ''}</div>${x.item.label ? `<div class="hint">${esc(x.item.label)}</div>` : ''}<pre class="md-code">${esc(whatRuns(x).join('\n'))}</pre></div>`).join(''),
      hint: `<span class="warn-text">${one ? 'It runs' : 'They run'} on your computer${one ? '' : ', one after another'}.</span> Claude will see how ${one ? 'it' : 'each'} went and the last lines of the output, without passwords and tokens.` };
  },
  find_files: (t) => ({ title: 'Look for files?', yes: 'Look', no: 'Don\'t', what: `<div>Files like “${esc(t.input.text)}” in the code folder</div>`, hint: 'Claude will see their names, not what is in them.' }),
};
const placeOf = (s) => project(s.talk.chat.placeId) || general();
const shownRuns = new WeakMap(); // call → what its card said would run
export const runAsShown = (t, p) => shownRuns.get(t) === signature(wantedOf(p, t.input).list);
const DID = {
  send_request: (i) => `sending <span class="mono">${esc(i.method)} ${esc(i.url)}</span>`,
  search_logs: (i) => `a search of ${searchOf(i)}`,
  find_log_groups: (i) => `looking up log groups with “${esc(i.text)}”`,
  run_task: (i) => `running ${i.tag?.trim() ? `what is tagged <b>${esc(i.tag.trim())}</b>` : `<b>${esc(i.name)}</b>`}`,
  find_files: (i) => `looking for files like “${esc(i.text)}”`,
};
function toolHtml(t, s) {
  const id = s.talk.chat.id;
  if (t.name === 'change_setup') return t.state === 'asked' ? setupAskHtml(t, id, project(s.talk.chat.placeId) || general()) : setupDidHtml(t, id);
  if (!ASKS[t.name]) return '';
  if (t.state === 'asked') { const a = ASKS[t.name](t, s); return `<section class="ai-ask" aria-label="${esc(a.title)}"><b>${a.title}</b>${a.what}<div class="hint">${a.hint}</div><div class="ai-row">${a.yes ? btn('chat-allow', a.yes, '', { cls: 'btn-primary', data: `data-chat="${id}" data-id="${esc(t.id)}"` }) : ''}${btn('chat-refuse', a.no, '', { data: `data-chat="${id}" data-id="${esc(t.id)}"` })}</div></section>`; }
  let what; try { what = DID[t.name](t.input); } catch { what = esc(t.name); } // it can be anything when it was refused as wrong
  if (t.state === 'running') return `<div class="ai-did" role="status">You allowed ${what}…${t.name === 'run_task' ? ` ${btn('chat-run-stop', 'Stop', 'End what is running, and start no more', { data: `data-id="${esc(t.id)}"` })}` : ''}</div>`;
  if (t.state === 'refused') return `<div class="ai-did">You didn't allow ${what}</div>`;
  return `<div class="ai-did">${icon(t.state === 'failed' ? 'warning' : 'check')}<span>${t.state === 'failed' ? 'Tried' : 'You allowed'} ${what}${t.summary ? `<span class="hint">: ${esc(t.summary)}</span>` : ''}</span></div>`;
}

// ---- the conversation
const PRIVATE = new Set(['address', 'public', 'unreachable', 'certificate']);
function problemHtml(c, id) {
  const p = c.problem, mine = PRIVATE.has(p.kind), unsent = c.items.some((x) => x.unsent);
  return `<section class="ai-problem" role="alert"><div class="ai-row">${icon('warning')}<b>${mine ? `Can't reach Claude${isPrivateWay() ? ' privately' : ''}` : p.kind === 'signIn' ? 'Not signed in to AWS' : 'Claude couldn\'t answer'}</b></div>
    <div>${esc(p.text)}${/[.!?]$/.test(p.text) ? '' : '.'}${offlineHint(p.kind)}</div>
    ${unsent ? `<div>Nothing was sent${mine && isPrivateWay() ? ', and the app won\'t use the public internet instead' : ''}.</div>` : ''}
    <div class="ai-row">${p.sso ? btn('chat-sso', 'Sign in with single sign-on', 'Opens your browser', { cls: 'btn-primary', data: `data-chat="${id}"` }) : ''}${c.pending ? btn('chat-retry', 'Try again', '', { cls: p.sso ? 'btn-ghost' : 'btn-primary', data: `data-chat="${id}"` }) : ''}${btn('chat-setup', 'Chat settings')}</div></section>`;
}
function peekHtml(s) {
  const got = s.peek && citedLines(s.talk.chat, ...s.peek); if (!got) return s.peek ? '<p class="hint">These lines are no longer here.</p>' : '';
  return `<div class="ai-peek"><div class="ai-row"><span class="hint grow">${esc(got.where)} ${lineWord(...s.peek)}</span>${btn('chat-lines-close', icon('close'), 'Hide these lines', { data: `data-chat="${s.talk.chat.id}"` })}</div><pre class="md-code">${got.lines.map((l) => (badLine(l) ? `<span class="lvl-error">${esc(l)}</span>` : esc(l))).join('\n')}</pre></div>`;
}
// The answer that is being written, the only part that changes while it comes in. data-chat-writing: how many items stand before it.
export const writingOf = (c) => answerParts(c.writing).text;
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
  const writing = writingOf(c);
  return `${c.items.map(item).join('')}${writing ? `<div class="ai-said" data-chat-writing="${c.items.length}">${answerHtml(writing, id)}</div>` : ''}${s.gathering ? '<div class="hint" role="status">Collecting what Claude needs…</div>' : c.busy && !writing ? '<div class="hint" role="status">Claude is looking at it…</div>' : ''}${c.problem ? problemHtml(c, id) : ''}`;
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

// While the microphone listens for this chat, and while Whisper writes down what it heard
function voiceHtml(id) {
  if (voice.chat !== id) return '';
  const data = `data-chat="${id}"`, cancel = btn('voice-cancel', 'Cancel', 'Forget what was said', { data });
  if (voice.state === 'listening') return `<div class="ai-voice" role="group" aria-label="Listening"><span class="meet-dot"></span><span class="ai-voice-time mono">${clock((Date.now() - voice.since) / 1000)}</span>${waveHtml('voice', 'your microphone')}${cancel}${btn('voice-done', 'Done', 'Stop listening and write it down', { cls: 'btn-primary', data })}</div>`;
  return `<div class="ai-voice"><span class="hint grow" role="status">${voice.state === 'writing' ? 'Writing it down…' : 'Turning on the microphone…'}</span>${cancel}</div>`;
}

const PLACEHOLDER = { response: 'Ask about this request…', logs: 'Ask about these logs…', page: 'Ask in this topic, or say what to set up…' };
// The folder and branch a chat is about. maxAge: ask git again when what is known is older, in ms
const atHtml = (folder, top, branch) => `${icon('folder')}<span>${esc(folderLabel(folder, top))}</span>${branch ? `<span><span aria-hidden="true">⎇</span> ${esc(branch)}</span>` : ''}`;
export function chatAtHtml(s, maxAge) {
  const folder = chatFolder(s), r = repoAt(folder, maxAge);
  if (!folder) return `<span title="${project(s.talk.chat.placeId) ? 'Choose one in the project\'s settings' : 'Move this topic to a project that has one'}">No code folder</span>`;
  const title = [folder, folder === opened.folder && !project(s.talk.chat.placeId) ? 'The folder that is open in VS Code' : '', r.branch ? `Branch: ${branchText(r)}` : !r.answered ? '' : 'No Git branch was found here'].filter(Boolean).join('\n');
  return `<div title="${esc(title)}">${atHtml(folder, r.top, branchText(r))}</div>`;
}
// where: sets the fields of the same chat apart when it is on screen twice
export function footHtml(s, where) {
  const c = s.talk.chat, id = c.id, off = c.problem && PRIVATE.has(c.problem.kind), asked = c.items.length > 0;
  return `${voiceHtml(id)}<div class="ai-box"><textarea id="chat-text-${where}-${id}" data-chat-text="${id}" rows="1" placeholder="${asked && s.kind !== 'page' ? 'Ask a follow-up…' : PLACEHOLDER[s.kind]}" aria-label="Message to Claude">${esc(s.draft)}</textarea>
      <button class="ai-mic" data-action="voice-start" data-chat="${id}" title="Speak instead of typing, or play an encoded message" aria-label="Speak instead of typing" ${voice.chat ? 'disabled' : ''}>${icon('mic')}</button>
      ${c.busy ? `<button class="ai-send" data-action="chat-stop" data-chat="${id}" title="Stop" aria-label="Stop">${icon('stop')}</button>` : `<button class="ai-send" data-action="chat-send" data-chat="${id}" title="Send (Enter)" aria-label="Send">${icon('send')}</button>`}</div>
    <div class="ai-lock${off ? ' warn-text' : ''}">${icon('lock')}<span>${off ? `${isPrivateWay() ? 'Private connection' : 'Amazon Bedrock'} not available` : `${wayName()}, ${esc(modelName(DB.settings.chat.model))}`}</span><span class="grow"></span><button class="link-btn" data-action="chat-sent" data-chat="${id}">See what's sent</button></div>
    <div class="ai-at" data-chat-at="${id}">${chatAtHtml(s)}</div>`;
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
function filledHtml(f) {
  if (!f) return '';
  const list = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);
  if (f.error) return `<div class="ai-check" role="status"><div class="ai-row error-text">${icon('warning')}<span>${esc(f.error)}</span></div></div>`;
  return `<div class="ai-check" role="status"><b>${f.names.length ? `Filled in the ${list(f.names)}` : 'Nothing for Bedrock was found'}</b><p class="hint">${f.names.length ? 'Look at the values below, then check the connection. ' : ''}From ${esc(f.file)}, which stays as it is.</p>${f.left.map((x) => `<div class="ai-row">${icon('warning')}<span>${esc(x)}</span></div>`).join('')}</div>`;
}
function setupHtml() {
  const c = DB.settings.chat, st = claudePage, known = st.models.some((m) => m.id === c.model), good = st.steps?.length === 3 && st.steps.every((x) => x.ok), other = st.other || (st.models.length > 0 && !known);
  const field = (id, label, html, hint = '') => `<label for="${id}">${label}</label>${html}${hint ? `<p class="hint">${hint}</p>` : ''}`;
  const text = (id, value, more = '') => `<input type="text" id="${id}" value="${esc(value)}" spellcheck="false" ${more}/>`;
  const list = st.profiles || [];
  return `<div class="ai-setup"><h3>Set up Claude chat</h3><p class="hint">Claude runs on Bedrock through your company's AWS account. Chat stays off until this is done.</p>
    <div class="ai-row">${btn('chat-fill', 'Fill in from Claude Code\'s settings', 'Reads settings.json of Claude Code on this computer')}<span class="hint">If your Claude Code runs on Bedrock.</span></div>${filledHtml(st.filled)}
    ${field('chat-profile', 'AWS profile', list.length ? `<select id="chat-profile"><option value="">Choose…</option>${[...new Set([...list.map((p) => p.name), ...(c.profile ? [c.profile] : [])])].map((n) => `<option ${n === c.profile ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : text('chat-profile', c.profile), st.profiles && !list.length ? `No AWS profiles were found in ${esc(st.files)}. Your AWS team can tell you how to add one.` : '')}
    ${(st.profiles && !list.length) || c.filesDir ? field('chat-filesDir', 'Folder with your AWS config and credentials files', text('chat-filesDir', c.filesDir), 'Leave it empty for the usual place.') : ''}
    ${field('chat-region', 'Region', text('chat-region', c.region, 'placeholder="such as us-east-1"'))}
    ${field('chat-address', 'Private Bedrock address, if your company has one', text('chat-address', c.address, 'class="mono"'), '<b>Left empty, Claude is reached over the internet</b>, at Amazon\'s public address for the region. The requests, code and logs you ask about go there encrypted, to Bedrock in your AWS account and not to Anthropic. With an AWS PrivateLink address here, the app uses only that and never the internet.')}
    ${field('chat-caFile', 'Company certificate file, if needed', text('chat-caFile', c.caFile, 'class="mono"'), 'Only where your company inspects web traffic with a certificate of its own. The full path of a PEM file.')}
    ${field('chat-model', 'Model', `<select id="chat-model">${st.models.map((m) => `<option value="${esc(m.id)}" ${m.id === c.model && !other ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}<option value="" ${other ? 'selected' : ''}>Another…</option></select>${other ? text('chat-model-id', known ? '' : c.model, 'class="mono" placeholder="Model id or inference profile" aria-label="Model id"') : ''}`)}
    ${st.steps || st.checking ? `<div class="ai-check"><b>Connection check</b>${(st.steps || []).map((x) => `<div class="ai-row ${x.ok ? '' : 'error-text'}">${icon(x.ok ? 'check' : 'warning')}<span>${esc(x.text)}</span></div>${x.kind === 'unreachable' ? `<p class="hint">${offlineHint(x.kind)}</p>` : ''}${x.sso ? btn('chat-sso', 'Sign in with single sign-on', 'Opens your browser', { cls: 'btn-primary' }) : ''}`).join('')}${st.checking ? '<div class="hint" role="status">Checking…</div>' : ''}</div>` : ''}
    <div class="ai-row">${c.on ? `${btn('chat-setup-done', 'Done', '', { cls: 'btn-primary' })}${btn('chat-off', 'Turn off chat')}` : good ? btn('chat-on', 'Turn on chat', '', { cls: 'btn-primary' }) : ''}${btn('chat-check', st.steps ? 'Check again' : 'Check the connection', '', { cls: c.on || good ? 'btn-ghost' : 'btn-primary', off: st.checking })}</div>
    <p class="hint">The check asks the model for one word. Nothing about your requests is sent.</p>
    <h3>Speak instead of typing</h3><p class="hint">The microphone button beside the message writes down what you say. Your own Whisper does it on this computer. What you say is kept in memory only, and no file is saved. You see the text before it is sent. It also decodes a message played as tones by <i>Play text as sound</i>, which takes no Whisper.</p>${whisperHtml({ memory: true })}</div>`;
}
const DAY = { month: 'short', day: 'numeric' }, sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const shortWhen = (at) => (sameDay(at, Date.now()) ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : new Date(at).toLocaleDateString([], new Date(at).getFullYear() === new Date().getFullYear() ? DAY : { ...DAY, year: 'numeric' }));
// The sidebar's view: projects, and the topics of each.
export function topicsHtml() {
  if (!DB.settings.chat.on) return `<div class="empty small">Claude chat is off.</div><div class="ai-row ai-side-tools">${btn('chat-setup', 'Set up…')}</div>${codeHtml()}`;
  return `<div class="ai-row ai-side-tools">${btn('chat-project-new', `${icon('plus')} New project`)}<span class="grow"></span>${btn('chat-setup', icon('gear'), 'Chat settings')}</div>
    ${topicGroups().map((g) => `<section class="ai-group" aria-label="${esc(g.name)}"><div class="ai-group-head"><button class="ai-fold" data-action="chat-fold" data-place="${esc(g.id)}" aria-expanded="${!g.folded}">${icon(g.folded ? 'chevron-right' : 'chevron-down', { size: 12 })}<span>${esc(g.name)}</span></button>
      ${g.folded && g.topics.length ? `<span class="hint">${g.topics.length}</span>` : ''}${btn('chat-new', icon('plus'), `New topic in ${esc(g.name)}`, { data: `data-place="${esc(g.id)}"` })}</div>
      ${g.folded ? '' : g.topics.map((t) => `<button class="ai-topic${t.open ? ' active' : ''}" data-action="chat-open" data-id="${esc(t.id)}" title="${esc(`${t.title}\n${mac ? '⌘' : 'Ctrl+'}click or middle-click: in its own tab`)}"${t.open ? ' aria-current="true"' : ''}><span>${esc(t.title)}</span><time class="hint" title="${esc(when(t.at))}">${esc(shortWhen(t.at))}</time></button>`).join('')}</section>`).join('')}${codeHtml()}`;
}

// ---- below the topics: the sessions of Claude Code that are saved on this computer
export const CODE = 'claude-code', LATEST = 15; // CODE: its id among the folded groups
const folderName = (cwd) => cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
export function codeListHtml() {
  const { sessions, sessionsError, past, find, every } = claudePage, words = find.toLowerCase().split(/\s+/).filter(Boolean);
  if (sessionsError) return `<p class="error-text">Couldn't read them: ${esc(sessionsError)}</p>`;
  if (!sessions) return '<p class="hint" role="status">Looking…</p>';
  if (!sessions.length) return '<p class="hint">None were found on this computer.</p>';
  const all = sessions.filter((c) => { const text = `${c.title}\n${c.first}\n${c.cwd}\n${c.branch}`.toLowerCase(); return words.every((w) => text.includes(w)); }), shown = every ? all : all.slice(0, LATEST);
  return `${shown.map((c) => { const open = past?.id === c.id && past.project === c.project; return `<button class="ai-topic${open ? ' active' : ''}" data-action="chat-past" data-id="${esc(c.id)}" data-project="${esc(c.project)}" title="${esc([c.title, c.cwd].filter(Boolean).join('\n'))}"${open ? ' aria-current="true"' : ''}><span>${esc(c.title)}${c.cwd ? `<small class="hint">${esc(folderName(c.cwd))}</small>` : ''}</span><time class="hint" title="${esc(when(c.at))}">${esc(shortWhen(c.at))}</time></button>`; }).join('') || '<p class="hint">Nothing found.</p>'}
    ${all.length > shown.length ? btn('chat-code-every', `Show all ${all.length.toLocaleString()}`) : ''}<p class="hint">Claude Code deletes its sessions after 30 days, unless its cleanupPeriodDays setting says otherwise.</p>`;
}
function codeHtml() {
  const folded = DB.settings.layout.chatFolded.includes(CODE), n = claudePage.sessions?.length || 0;
  return `<section class="ai-group ai-code" aria-label="Claude Code sessions"><div class="ai-group-head"><button class="ai-fold" data-action="chat-fold" data-place="${CODE}" aria-expanded="${!folded}">${icon(folded ? 'chevron-right' : 'chevron-down', { size: 12 })}<span>Claude Code sessions</span></button>${folded && n ? `<span class="hint">${n.toLocaleString()}</span>` : ''}</div>
    ${folded ? '' : `${n ? `<input type="text" id="chat-find" value="${esc(claudePage.find)}" placeholder="Find by title or folder…" aria-label="Find a Claude Code session"/>` : ''}<div id="chat-code-list">${codeListHtml()}</div>`}</section>`;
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
    <div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>Read from this computer. Nothing is sent.</span></div>${p.cwd ? `<div class="ai-at"><div title="${esc([p.cwd, p.branch && `Branch then: ${p.branch}`].filter(Boolean).join('\n'))}">${atHtml(p.cwd, '', p.branch)}</div></div>` : ''}</div></section>`;
}
export function claudePageHtml() {
  if (claudePage.past) return `<div class="gp-wrap ai-wrap">${pastHtml(claudePage.past)}</div>`;
  if (!DB.settings.chat.on || claudePage.setup) return setupHtml();
  const s = spotAt(claudePage.key); return s ? topicHtml(s, btn('chat-tab', 'Open in its own tab', 'Keeps this tab for this topic. The next one you open gets another tab.', { data: `data-chat="${s.talk.chat.id}"` })) : '';
}
// A topic in a tab of its own
export function topicTabHtml(id) { const s = spotOf(id); return s ? topicHtml(s) : '<p class="hint" role="status">Opening…</p>'; }
function topicHtml(s, own = '') {
  s.unseen = false;
  const c = s.talk.chat, data = { data: `data-chat="${c.id}"` }, name = esc(project(c.placeId)?.name || 'No project'), title = esc(c.title || 'New topic');
  const head = viewOpen('claude') ? `<div class="ai-where"><div class="hint">${name}</div><h3>${title}</h3></div>`
    : `<button class="btn-ghost small btn-menu ai-pick" data-action="chat-topics" title="Choose a topic"><span>${name} / ${title}</span></button>${btn('chat-new', `${icon('plus')} New topic`, '', { data: `data-place="${esc(project(c.placeId)?.id || '')}"` })}`;
  return `<div class="gp-wrap ai-wrap"><header class="ai-head">${head}<span class="grow"></span>${c.items.length ? `${own}${btn('chat-rename', 'Rename…', '', data)}${btn('chat-move', 'Move to…', 'Put this topic in another project', data)}${btn('chat-delete', 'Delete…', '', { data: `data-id="${c.id}"` })}` : ''}</header>${cardHtml(s, 'page')}</div>`;
}
