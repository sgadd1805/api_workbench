// Meeting notes page (S.page === 'meetnotes'; meetnotes.js, actions/meetnotes.js): choosing a transcript, what Claude makes of it, and
// saving that to the Obsidian vault. The transcript stays beside the notes, so that each decision and to-do can be checked against it.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { clock } from '../../shared/time.js';
import { DB } from '../store.js';
import { chatOn, isPrivateWay, modelName, offlineHint, wayName } from '../chats.js';
import { N, docFor, docNow, isMine, kept, speakers, wordCount, working } from '../meetnotes.js';
import { vaults } from '../vault.js';
import { btn, plural } from './gitpage.js';

const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const ended = (t) => `${esc(t)}${/[.!?]$/.test(t) ? '' : '.'}`;
export const recordingName = (r) => r.title || `Meeting, ${when(r.started)}`;
// Whether this window has the page that plays recordings: VS Code hasn't.
const canListen = () => !(document.documentElement.dataset?.barWithout || '').split(' ').includes('audio');

// ---- choosing one
function chooseHtml() {
  const row = (r) => { const d = docFor(`rec:${r.id}`); return `<button class="mt-pick" data-action="mt-recording" data-id="${esc(r.id)}">${icon('audio', { size: 16 })}<span class="grow"><b>${esc(recordingName(r))}</b><span class="hint">${r.title && r.started ? `${esc(when(r.started))}, ` : ''}${clock(r.seconds)} long</span></span>${d?.notes ? `<span class="hint">${d.saved ? 'Saved' : 'Not saved yet'}</span>` : ''}${icon('chevron-right')}</button>`; };
  const none = canListen() ? `<p class="hint">No recording has a transcript yet. Record a meeting on the Audio page and press Transcribe there, or use a transcript from another program.</p><p>${btn('open-audio', 'Open Audio')}</p>`
    : '<p class="hint">VS Code can\'t record meetings. Use a transcript file or paste its text below. Recordings you transcribed in the desktop app are listed here when both share their data.</p>';
  const more = N.without && canListen() ? `<p class="hint">${plural(N.without, 'recording')} without a transcript. <button class="link-btn" data-action="open-audio">Transcribe on the Audio page</button></p>` : '';
  return `<div class="page-head"><h3>Meeting notes</h3></div>
    <p class="mt-lead">Claude turns a transcript into a summary, decisions and to-dos. You check them, then save them to your Obsidian vault. Nothing is sent when you choose a transcript, only when you press <b>Write the notes</b>.</p>
    ${N.error ? `<p class="error-text" role="alert">${ended(N.error)}</p>` : ''}
    <h4 class="section-title">Your transcribed recordings</h4>${!N.list ? '<p class="hint">Reading…</p>' : N.list.length ? `<div class="mt-box">${N.list.map(row).join('')}</div>${more}` : none}
    <h4 class="section-title">Another transcript</h4>
    <div class="ai-row">${btn('mt-file', `${icon('folder')} Open a file…`, 'A .vtt, .srt, .txt or .md file, such as Teams and Zoom save')}${N.pasting ? '' : btn('mt-paste', 'Paste text')}<span class="hint">.vtt, .srt, .txt or .md, such as Teams and Zoom save</span></div>
    ${N.pasting ? `<div class="mt-paste"><textarea id="mt-paste" rows="9" placeholder="Paste the transcript here" aria-label="Transcript" spellcheck="false">${esc(N.paste)}</textarea><div class="ai-row">${btn('mt-use-paste', 'Use this text', '', { cls: 'btn-primary' })}${btn('mt-paste', 'Cancel')}</div></div>` : ''}`;
}

// ---- the transcript, at the side
function linesHtml(d) {
  const shows = new Set(d.notes ? [...kept(d.notes.decisions), ...kept(d.notes.todos)].flatMap((x) => x.lines) : []);
  return d.lines.map((l, i) => { const n = i + 1, off = d.off.has(n); return `<div class="mt-line${l.who === 'Me' ? ' me' : ''}${off ? ' off' : ''}${shows.has(n) ? ' used' : ''}${d.at === n ? ' now' : ''}" data-line="${n}">
      <span class="mt-at">${d.kind === 'recording' && canListen() ? `<button class="link-btn" data-action="mt-listen" data-at="${l.seconds}" title="Listen from here on the Audio page">${l.at}</button>` : l.at}</span><span>${l.who ? `<b>${esc(l.who)}</b> ` : ''}${esc(l.text)}</span>
      <button class="row-btn" data-action="mt-off" data-n="${n}" ${working(d) ? 'disabled' : ''} title="${off ? 'Send this line too' : 'Leave this line out: Claude isn\'t sent it'}" aria-label="${off ? 'Send this line too' : 'Leave this line out'}">${icon(off ? 'plus' : 'close', { size: 11 })}</button></div>`; }).join('');
}
const sideHtml = (d) => `<section class="mt-side" aria-label="Transcript"><header><b>Transcript</b><span class="hint">${plural(wordCount(d), 'word')}${d.off.size ? `, ${plural(d.off.size, 'line')} left out` : ''}</span></header><div class="mt-lines" id="mt-lines" data-scroll="mt-lines" tabindex="0">${linesHtml(d)}</div></section>`;

// ---- before the notes are there
const lockHtml = (d) => `<div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="mt-sent">${d.view === 'sent' ? 'Back' : 'See what\'s sent'}</button></div></div>`;
const card = (d, inner) => `<section class="ai-card mt-card" aria-label="Claude"><div class="ai-log">${inner}</div>${chatOn() ? lockHtml(d) : ''}</section>`;
const HIDDEN = '[REDACTED]';
function sentHtml(d) {
  if (!d.sent) return `<b>What Claude is sent</b><p class="hint" role="status">${d.problem ? ended(d.problem.text) : 'Reading…'}</p>`;
  const n = d.sent.text.split(HIDDEN).length - 1;
  return `<b>What Claude is sent</b><p class="hint">The meeting's name and date, and these lines. ${n ? `${plural(n, 'secret value')} taken out.` : 'No passwords, keys or tokens were found in it.'} The sound is never sent.</p>
    <pre class="mt-sent">${esc(`${d.sent.head}\n\n${d.sent.text}`).replaceAll(HIDDEN, '<span class="ai-hidden">hidden</span>')}</pre>`;
}
function startHtml(d) {
  const who = speakers(d).filter((x) => x !== 'Me' && x !== 'Others'), go = (label) => btn('mt-start', label, '', { cls: 'btn-primary', off: !wordCount(d) });
  if (d.view === 'sent') return card(d, sentHtml(d));
  if (!chatOn()) return card(d, `<div><b>Claude writes the notes</b><div class="hint">Set up Claude chat first. It uses Claude on Amazon Bedrock, with your AWS sign-in.</div></div><div class="ai-row">${btn('chat-setup', 'Set up Claude chat', '', { cls: 'btn-primary' })}</div>`);
  if (working(d)) return card(d, `<div class="ai-row"><span class="grow" role="status">${d.state === 'reading' ? 'Taking out passwords and keys…' : 'Claude is reading the transcript…'}</span>${btn('mt-stop', 'Stop')}</div>`);
  if (d.state === 'failed') return card(d, `<div><b>The notes weren't written</b><div>${ended(d.problem.text)}${offlineHint(d.problem.kind)}${d.problem.unsent ? ' Nothing was sent.' : ''}</div></div><div class="ai-row">${go('Try again')}${btn('chat-setup', 'Chat settings')}</div>`);
  return card(d, `<div><b>Write a summary, decisions and to-dos?</b></div>
    <div class="mt-warn">${icon('warning')}<span>This sends the transcript to Claude ${isPrivateWay() ? 'over your private AWS connection' : 'on Amazon Bedrock'}, with what other people said${who.length ? ` (${who.slice(0, 6).map(esc).join(', ')}${who.length > 6 ? ` and ${who.length - 6} more` : ''})` : ''}. Leave out any line with its ×.</span></div>
    <div class="ai-row">${go('Write the notes')}</div>`);
}

// ---- the notes
const linesOf = (d, x) => (x.lines.length ? x.lines.map((n) => `<button class="link-btn" data-action="mt-line" data-n="${n}" title="${esc(d.lines[n - 1].text.slice(0, 300))}">${d.lines[n - 1].at || `line ${n}`}</button>`).join(' ') : x.own ? '' : '<span class="warn-text" title="Claude named no line that shows it">no source</span>');
function itemHtml(d, part, x, i) {
  const field = (key, label, more = '') => `<input type="text" data-mt="${part}" data-i="${i}" data-key="${key}" value="${esc(x[key])}" aria-label="${label}" placeholder="${label}" ${more}/>`;
  return `<li class="mt-item${x.on ? '' : ' off'}"><input type="checkbox" data-mt="${part}" data-i="${i}" data-key="on" ${x.on ? 'checked' : ''} aria-label="Keep it" title="Keep it"/>
    <div class="mt-fields"><textarea rows="1" data-mt="${part}" data-i="${i}" data-key="text" aria-label="${part === 'todos' ? 'To-do' : 'Decision'}">${esc(x.text)}</textarea>${part === 'todos' ? `<div class="mt-who">${field('who', 'Who')}${field('due', 'By when')}</div>` : ''}</div><span class="mt-from">${linesOf(d, x)}</span></li>`;
}
function listHtml(d, part, title, none, add) {
  const list = d.notes[part];
  return `<div class="mt-part"><h4>${title}</h4>${list.length ? `<ul>${list.map((x, i) => itemHtml(d, part, x, i)).join('')}</ul>` : `<p class="hint">${none}</p>`}${btn('mt-add', `${icon('plus')} ${add}`, '', { data: `data-part="${part}"` })}</div>`;
}
function saveHtml(d) {
  const all = vaults(), mine = kept(d.notes.todos).filter(isMine).length;
  const copy = btn('mt-copy', 'Copy as Markdown'), todos = d.added !== null ? '<span class="assert-pass">✓ On your to-do list</span>' : mine ? btn('mt-todos', `Add ${mine === 1 ? 'my to-do' : `my ${mine} to-dos`} to the to-do list`, 'The app\'s own to-do list, on this computer') : '';
  if (!all.length) return `<div class="mt-save"><b>Save it to your Obsidian vault</b><p class="hint">No vault is connected yet.</p><div class="ai-row">${btn('open-vault', 'Connect a vault…', '', { cls: 'btn-primary' })}${copy}${todos}</div></div>`;
  const field = (id, label, html) => `<label for="${id}">${label}</label>${html}`;
  return `<div class="mt-save"><b>Save it to your Obsidian vault</b><div class="mt-where">
      ${all.length > 1 ? field('mt-vault', 'Vault', `<select id="mt-vault">${all.map((v) => `<option value="${esc(v.path)}" ${v.path === d.vault ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>`) : ''}
      ${field('mt-folder', 'Folder', `<input type="text" id="mt-folder" value="${esc(d.folder)}" placeholder="The vault itself" spellcheck="false"/>`)}${field('mt-name', 'Name', `<input type="text" id="mt-name" value="${esc(d.name)}" spellcheck="false"/>`)}</div>
    <label class="mt-check"><input type="checkbox" id="mt-whole" ${d.whole ? 'checked' : ''}/> Put the transcript below the notes too</label>
    <div class="ai-row">${btn('mt-save', d.saved ? 'Save again' : 'Save to the vault', '', { cls: 'btn-primary' })}${copy}${todos}</div>
    ${d.saved ? `<p id="mt-saved" role="status"><span class="assert-pass">✓ Saved as ${esc(d.saved.name)}</span> <button class="link-btn" data-action="mt-open">Open the note</button></p>` : ''}</div>`;
}
const notesHtml = (d) => `<div class="mt-notes"><div class="mt-warn mild">${icon('chat')}<span>Claude wrote this and can be wrong. Press a time to see what was said.</span></div>
    <label class="mt-label" for="mt-title">Title</label><input type="text" id="mt-title" value="${esc(d.notes.title)}"/>
    <label class="mt-label" for="mt-summary">Summary</label><textarea id="mt-summary" rows="2">${esc(d.notes.summary)}</textarea>
    ${listHtml(d, 'decisions', 'Decisions', 'Claude found no decisions.', 'Decision')}${listHtml(d, 'todos', 'To-dos', 'Claude found no to-dos.', 'To-do')}
    ${saveHtml(d)}<div class="ai-row mt-again">${btn('mt-again', 'Write them again…', 'Sends the transcript once more')}<span class="grow"></span><button class="link-btn" data-action="mt-sent">See what was sent</button></div></div>`;

export function meetNotesPageHtml() {
  const d = docNow(); if (!d) return `<div class="mt-page">${chooseHtml()}</div>`;
  const info = [d.started && when(d.started), d.seconds && `${clock(d.seconds)} long`].filter(Boolean).join(', ');
  return `<div class="mt-page mt-open"><div class="page-head gp-head-bar"><button class="row-btn" data-action="mt-back" title="All transcripts" aria-label="All transcripts">${icon('back', { size: 16 })}</button><h3>${esc(d.title || 'Pasted transcript')}</h3><span class="hint">${esc(info)}</span></div>
    <div class="mt-cols"><div class="mt-main" data-scroll="mt-main">${d.state === 'done' && d.view === 'notes' ? notesHtml(d) : d.state === 'done' ? card(d, sentHtml(d)) : startHtml(d)}</div>${sideHtml(d)}</div></div>`;
}
// Shows a line of the transcript
export function showLine(n) {
  const el = $('mt-lines'), at = el?.querySelector(`[data-line="${n}"]`); if (!at) return;
  el.querySelector('.now')?.classList.remove('now'); at.classList.add('now'); at.scrollIntoView({ block: 'center' });
}
// A text field as high as its text
export function fitFields(root) { for (const el of root?.querySelectorAll?.('.mt-item textarea, #mt-summary') || []) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; } }
