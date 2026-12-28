// Claude's review on the Compare branches page: the strip above the diff, and the notes between its lines. actions/review.js does the work.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { chatOn, modelName } from '../chats.js';
import { given, notesIn, outdated, placeOf, reviewOf, working, worthReading } from '../review.js';
import { btn, plural } from './gitpage.js';

const WHY = { generated: 'generated', 'too much': 'more than fits in one question', 'not text': 'not text' };
export const filesLeftOut = (list) => `${list.slice(0, 3).map((f) => `${esc(f.path.split('/').pop())} (${WHY[f.why]})`).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
const lockHtml = (rv) => `<div class="ai-lock">${icon('lock')}<span>Private AWS connection, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="rv-sent">${rv.view === 'sent' ? 'Back to the changes' : 'See what\'s sent'}</button></div>`;

export function reviewBarHtml(st) {
  if (!chatOn() || !st.result?.files.length || st.error) return '';
  const rv = reviewOf(st), n = rv.notes.length, count = worthReading(st.result.files).length;
  const strip = (title, sub, buttons, cls = '') => `<section class="rv-bar${cls}" aria-label="Claude's review"${working(rv) ? ' role="status"' : ''}>${icon(rv.state === 'failed' ? 'warning' : 'chat', { size: 18 })}<div class="grow"><b>${title}</b><div class="hint">${sub}</div></div><div class="ai-row">${buttons}</div></section>`;
  if (working(rv)) return strip(rv.state === 'reading' ? 'Collecting the changes…' : `Claude is reading ${plural(given(rv).length, 'file')}…`, 'This can take a few minutes. You can go on reading the changes.', btn('rv-stop', 'Stop'));
  const start = (label, cls = 'btn-primary') => btn('rv-start', label, '', { cls, off: !count || (!!rv.files && !given(rv).length) });
  if (rv.state === 'failed') return strip('Claude didn\'t review these changes', `${esc(rv.problem.text)}${/[.!?]$/.test(rv.problem.text) ? '' : '.'}${rv.problem.kind === 'unreachable' ? ' Check that your VPN is connected, then try again.' : ''}${rv.problem.unsent ? ' Nothing was sent.' : ''}`, `${start('Try again')}${btn('chat-setup', 'Chat settings')}`, ' rv-failed');
  if (rv.state !== 'done') return strip('Review these changes with Claude', count ? `It reads the ${plural(count, 'changed file')} and puts notes beside the lines to look at.` : 'Only generated files changed, so there is nothing to review.', start('Review changes'));
  const old = outdated(rv, st.result), title = n ? `${plural(n, 'thing')} to look at before you merge` : rv.dismissed ? 'No notes left' : 'Claude found nothing to fix';
  return strip(title, `${esc(rv.summary)}${rv.summary && !/[.!?]$/.test(rv.summary) ? '.' : ''} Claude read ${plural(rv.read.files, 'file')}, ${plural(rv.read.lines, 'changed line')}.${rv.skipped.length ? ` Not read: ${filesLeftOut(rv.skipped)}.` : ''}${old ? ' <span class="warn-text">The branches have changed since.</span>' : ''}`,
    `${n ? btn('rv-next', 'Next note', 'Go to the next note, also in another file') : ''}${btn('rv-start', 'Review again', '', { cls: old ? 'btn-primary' : 'btn-ghost' })}`);
}
export const reviewFootHtml = (st) => (chatOn() && st.result?.files.length && !st.error ? `<div class="rv-foot">${lockHtml(reviewOf(st))}</div>` : '');

const row = (type, sign, no, t) => `<div class="diff-row diff-${type}"><span class="diff-ln">${no}</span><span class="diff-sign">${sign}</span>${esc(t)}</div>`;
// Lines from f.from on, and what Claude would put there: { from, before: [text], code: [text] }
export const fixRowsHtml = (f) => `<div class="rv-fix gp-lines">${f.before.map((t, i) => row('del', '-', f.from + i, t)).join('')}${f.code.map((t, i) => row('add', '+', f.from + i, t)).join('')}</div>`;
const LEVEL = { high: 'Will go wrong', medium: 'Can go wrong', low: 'Worth knowing' };
function noteHtml(n, { where = false } = {}) {
  const id = `data-id="${n.id}"`, f = n.fix;
  const fix = f && n.open ? fixRowsHtml(f) : '';
  return `<section class="rv-note rv-${n.level}" data-note="${n.id}" tabindex="-1" aria-label="Claude's note: ${esc(n.title)}"><div><span class="rv-level">${LEVEL[n.level]}${where && n.line ? `, ${n.side === 'old' ? 'removed line' : 'line'} ${n.line}` : ''}</span> <b>${esc(n.title)}</b> ${esc(n.text)}</div>${fix}
    <div class="ai-row">${f ? btn('rv-fix', n.open ? 'Hide the fix' : 'Show a fix', '', { data: id }) : ''}${f && n.open ? btn('rv-copy', 'Copy the fix', 'Copy the new lines', { data: id }) : ''}${btn('rv-ask', 'Ask about this', 'Opens a topic in Claude chat', { data: id })}${btn('rv-dismiss', 'Dismiss', '', { data: id })}</div></section>`;
}
// The notes for the open file, for diffBodyHtml()
export function reviewExtra(st) {
  const d = st.diff; if (!chatOn() || !d?.patch || !st.result) return null;
  const notes = notesIn(reviewOf(st), d.file); if (!notes.length) return null;
  const at = notes.map((n) => [n, placeOf(n, d.patch)]), html = (list, opts) => list.map(([n]) => noteHtml(n, opts)).join('');
  return {
    top: html(at.filter(([, p]) => !p), { where: true }),
    below: (hunk, line) => html(at.filter(([, p]) => p?.hunk === hunk && p.line === line)),
    under: (hunk) => html(at.filter(([, p]) => p?.hunk === hunk), { where: true }),
  };
}
export function noteCount(st, file) {
  const n = chatOn() && st.reviews ? notesIn(reviewOf(st), file).length : 0;
  return n ? `<span class="rv-count" title="${plural(n, 'note')} from Claude" aria-label="${plural(n, 'note')} from Claude">${n}</span>` : '';
}

const HIDDEN = '[REDACTED]';
// One thing Claude is given, with its tick. sub: how much of it; attr: the tick's data-…; off: it can't be changed
export function sentBoxHtml({ title, sub, text, on, off = false, attr = '' }) {
  const n = text.split(HIDDEN).length - 1, shown = esc(text).replaceAll(HIDDEN, '<span class="ai-hidden">hidden</span>');
  return `<div class="ai-sent"><label><input type="checkbox" ${attr} ${on ? 'checked' : ''} ${off ? 'disabled' : ''}/><b>${esc(title)}</b><span class="grow"></span><span class="hint">${!on ? 'Left out' : n ? `${plural(n, 'value')} hidden` : 'Nothing hidden'}</span></label>
      ${on ? `<details><summary class="hint">${esc(sub)}</summary><pre>${shown}</pre></details>` : ''}</div>`;
}
// What Claude is given, a file at a time
export function reviewSentHtml(st) {
  const rv = reviewOf(st); if (rv.view !== 'sent' || !chatOn()) return '';
  const box = (f) => sentBoxHtml({ title: f.path, sub: `${plural(f.lines, 'changed line')}, with some around them`, text: f.text, on: !rv.off.has(f.path), off: working(rv), attr: `data-review-file="${esc(f.path)}"` });
  return `<div class="gp-scroll rv-sent" data-scroll="rv-sent"><h4>What Claude is sent</h4><p class="hint">The changed lines with ${plural(12, 'line')} around them, the files' names and the branches' names. Passwords, keys and tokens are taken out first. Untick a file to leave it out.</p>
    ${!rv.files ? `<p class="hint" role="status">${rv.problem ? esc(rv.problem.text) : 'Collecting…'}</p>` : rv.files.map(box).join('')}${rv.skipped.length ? `<p class="hint">Not sent: ${filesLeftOut(rv.skipped)}.</p>` : ''}</div>`;
}
