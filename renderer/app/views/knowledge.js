// Knowledge (S.page === 'knowledge'; actions/knowledge.js): turning it on, searching in past Claude Code sessions, and reading one.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { markdown } from '../../shared/markdown.js';
import { DB } from '../store.js';
import { knowledge, DAYS, ROWS } from '../knowledge.js';
import { btn, plural, when } from './gitpage.js';

const day = (t) => (t ? new Date(t).toLocaleDateString([], { dateStyle: 'medium' }) : '');
const folderName = (cwd) => cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
// With the folder it's in, when another has the same name.
const folderLabel = (cwd, all) => (all.some((f) => f.cwd !== cwd && folderName(f.cwd) === folderName(cwd)) ? cwd.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : folderName(cwd));
// What was found is marked with two characters that no text holds (the worker takes them out).
export const markedHtml = (text) => esc(text).replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>');

function startHtml() {
  const { state, error } = knowledge, kept = state?.sessions || 0;
  return `<div class="page-head"><h3>Knowledge</h3></div>${error ? `<p class="error-text">${esc(error)}</p>` : ''}
    <div class="kb-start"><p>Keep what you and Claude said in your Claude Code sessions, and search all of it. Claude Code deletes its sessions after 30 days, unless its cleanupPeriodDays setting says otherwise. What is kept here stays.</p>
      <ul><li>Only the messages are kept, not commands, files or their output.</li><li>It stays on this computer, and nothing is sent. It is not encrypted, but only your user can read it.</li>
        <li>Passwords and tokens that the app recognises are taken out first. One written in an ordinary sentence can be missed.</li><li>It reads the sessions of every project on this computer.</li></ul>
      <div>${btn('knowledge-on', 'Turn on', '', { cls: 'btn-primary' })}</div>
      ${kept ? `<p class="hint">${plural(kept, 'session')} from before ${kept === 1 ? 'is' : 'are'} still kept. ${btn('knowledge-clear', 'Delete…')}</p>` : ''}</div>`;
}

function hitHtml(s) {
  const data = (n) => `data-id="${esc(s.id)}" data-n="${n}"`;
  return `<div class="kb-hit"><button class="kb-title" data-action="knowledge-open" ${data(s.parts[0]?.message ?? '')} title="${esc(s.cwd)}"><b>${esc(s.title || 'Untitled')}</b><span class="hint">${[day(s.to), s.cwd && folderName(s.cwd)].filter(Boolean).map(esc).join(' · ')}</span>${s.gone ? '<span class="kb-chip" title="Claude Code no longer has this session">Kept copy</span>' : ''}</button>
    ${s.parts.map((p) => `<button class="kb-part" data-action="knowledge-open" ${data(p.message)}><span class="hint">${p.who === 'you' ? 'You' : 'Claude'}:</span> ${markedHtml(p.text.replace(/\*\*|`/g, ''))}</button>`).join('')}</div>`;
}
export function foundHtml() {
  const { found, state, busy } = knowledge;
  if (!found) return '<p class="hint" role="status">Searching…</p>';
  if (!found.hits.length) {
    if (!state?.sessions) return busy ? '' : `<p class="hint">No Claude Code sessions were found in ${esc(state?.source || 'its folder')}.</p>`;
    return '<p class="hint">Nothing found. Try fewer words, another folder or any time.</p>';
  }
  return `${found.partial ? '<p class="hint">No passage has every word. These have some of them.</p>' : ''}${found.hits.map(hitHtml).join('')}${found.more ? `<p>${btn('knowledge-more', `Show ${ROWS} more`)}</p>` : ''}`;
}
export function statusHtml() {
  const { state, busy } = knowledge;
  if (busy) return `<span class="hint" role="status">Updating…${busy.total ? ` ${busy.done} of ${busy.total}` : ''}</span>`;
  if (!state) return '';
  return `<span class="hint">${plural(state.sessions, 'session')}${state.gone ? `, ${state.gone.toLocaleString()} no longer in Claude Code` : ''}${state.updatedAt ? `, updated ${esc(when(state.updatedAt))}` : ''}</span>`;
}

function readHtml(o) {
  const s = o.session, more = (n, what) => (n ? `<div>${btn('knowledge-all', `Show ${n.toLocaleString()} ${what} ${n === 1 ? 'message' : 'messages'}`)}</div>` : '');
  const message = (m) => `<div class="${m.who === 'you' ? 'ai-you' : 'ai-said'}${m.n === o.message ? ' kb-here' : ''}" data-n="${m.n}"${m.at ? ` title="${esc(when(m.at))}"` : ''}>${m.who === 'you' ? esc(m.text) : markdown(m.text, { links: false })}</div>`;
  return `<div class="gp-wrap ai-wrap"><section class="ai-card ai-page" aria-label="Kept session"><div class="ai-past-head">${btn('knowledge-back', `${icon('back')} Results`)}<div class="grow"><h3>${esc(s?.title || 'Session')}</h3><span class="hint">${s ? [s.cwd, s.branch && `⎇ ${s.branch}`, when(s.to), s.gone && 'kept copy: Claude Code no longer has it'].filter(Boolean).map(esc).join(' · ') : ''}</span></div>
      ${s && !s.gone ? btn('knowledge-resume', 'Copy resume command', `claude --resume ${s.id}`) : ''}${s ? btn('knowledge-remove', 'Delete…', 'Delete this kept copy') : ''}</div>
    <div class="ai-log ai-past-log" data-scroll="kb-${esc(o.id)}">${!o.items ? '<p class="hint" role="status">Reading…</p>' : `${more(o.before, 'earlier')}${o.items.map(message).join('')}${more(o.after, 'later')}`}</div>
    <div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>Kept on this computer. Commands and their output are left out.</span></div></div></section></div>`;
}

export function knowledgePageHtml() {
  const k = knowledge, { state, error } = k;
  if (!DB.settings.knowledge.on) return startHtml();
  if (k.open) return readHtml(k.open);
  const opt = (v, label, now) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(label)}</option>`;
  return `<div class="kb-page"><div class="page-head gp-head-bar"><h3>Knowledge</h3><span id="kb-status">${statusHtml()}</span><span class="grow"></span>${btn('knowledge-update', 'Update now', 'Keep what was said since', { off: !!k.busy })}${btn('knowledge-settings', 'Settings…')}</div>
    ${error ? `<p class="error-text">${esc(error)}</p>` : ''}${state?.failed?.length ? `<details class="warn-text"><summary>${plural(state.failed.length, 'session')} couldn't be read</summary>${state.failed.map((f) => `<p class="hint">${esc(f.title || f.id)}: ${esc(f.error)}</p>`).join('')}</details>` : ''}
    <div class="kb-find"><input type="text" id="kb-query" value="${esc(k.query)}" placeholder="Search what was said… &quot;exact words&quot;" aria-label="Search past sessions" spellcheck="false"/>
      <select id="kb-folder" aria-label="Folder">${opt('', 'Every folder', k.folder)}${(state?.folders || []).map((f) => opt(f.cwd, `${folderLabel(f.cwd, state.folders)} (${f.n})`, k.folder)).join('')}</select>
      <select id="kb-days" aria-label="When">${DAYS.map(([v, label]) => opt(v, label, k.days)).join('')}</select></div>
    <div id="kb-found">${foundHtml()}</div></div>`;
}
