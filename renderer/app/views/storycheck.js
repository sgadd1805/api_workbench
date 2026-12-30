// Holding a Rally ticket's acceptance criteria against a branch: the third step of its path (views/storypath.js; actions/storycheck.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { chatOn, modelName, offlineHint, wayName } from '../chats.js';
import { hasWords, isDone, openPoints, staleBy, working } from '../storycheck.js';
import { filesLeftOut, sentBoxHtml } from './review.js';
import { btn, plural } from './gitpage.js';

const SIGN = { done: ['✓', 'Done'], risk: ['⚠', 'Done, with a risk'], missing: ['✕', 'Not found'], unclear: ['?', 'Unclear'] };
const said = (p) => `${esc(p.text)}${/[.!?]$/.test(p.text) ? '' : '.'}${offlineHint(p.kind)}${p.unsent ? ' Nothing was sent.' : ''}`;
const nameOf = (path) => path.split('/').pop();

const pointHtml = (p, i) => `<li class="sc-point sc-${p.state}"><span class="sc-sign" role="img" aria-label="${SIGN[p.state][1]}" title="${SIGN[p.state][1]}">${SIGN[p.state][0]}</span><div><div>${esc(p.title)}</div><div class="hint">${esc(p.text)}</div>${p.places.length ? `<div class="sc-places">${p.places.map((x, n) => `<button class="link-btn" data-action="story-open" data-i="${i}" data-n="${n}" title="Open ${esc(x.file)}">${esc(nameOf(x.file))}${x.line ? `:${x.line}` : ''}</button>`).join('')}</div>` : ''}</div></li>`;
const toMerge = () => btn('sp-step', 'Go on to the merge request', '', { data: 'data-step="merge"' });
function answerHtml(ch, stale) {
  const n = ch.points.length, done = ch.points.filter(isDone).length, open = openPoints(ch).length, r = ch.read;
  const add = !open ? '' : ch.added !== null ? '<span class="assert-pass">✓ On your to-do list</span>' : btn('story-todos', `Add the ${open === 1 ? 'open point' : `${open} open points`} to my to-do list`, '');
  const again = btn('story-check', 'Check again', '', { cls: stale ? 'btn-primary' : 'btn-ghost', off: working(ch) });
  return `<div><b>${n ? `${done} of ${n} acceptance ${n === 1 ? 'criterion is' : 'criteria are'} done` : 'Claude found no acceptance criteria in this ticket'}</b><div class="hint">Compared with your branch ${esc(r.branch.name)}, ${plural(r.files, 'file')}.${ch.skipped.length ? ` Not read: ${filesLeftOut(ch.skipped)}.` : ''}${stale ? ` <span class="warn-text">The ${stale === 'branch' ? 'branch' : 'ticket'} has changed since.</span>` : ''}</div></div>
    ${n ? `<ul class="sc-points">${ch.points.map(pointHtml).join('')}</ul>` : ''}${ch.problem ? `<div class="error-text">${said(ch.problem)}</div>` : ''}
    <div class="ai-row">${stale ? again : ''}${ch.merge ? btn('sp-step', 'Go on to the merge request', '', { cls: stale ? 'btn-ghost' : 'btn-primary', data: 'data-step="merge"' }) : btn('story-merge', 'Write the merge request', 'Claude writes its title and description, you read them through', { cls: stale ? 'btn-ghost' : 'btn-primary' })}${add}${stale ? '' : again}</div>`;
}
function sentHtml(ch) {
  const box = (f) => sentBoxHtml({ title: f.path, sub: `${plural(f.lines, 'changed line')}, with some around them`, text: f.text, on: !ch.off.has(f.path), off: working(ch), attr: `data-story-file="${esc(f.path)}"` });
  return `<p class="hint">The ticket, and what the branch changes with 12 lines around it. Passwords, keys and tokens are taken out first. Untick a file to leave it out.</p>${!ch.files ? `<p class="hint" role="status">${ch.problem ? said(ch.problem) : 'Collecting…'}</p>`
    : `${sentBoxHtml({ title: 'The ticket', sub: 'Name, description, acceptance criteria and notes', text: ch.story, on: true, off: true })}${ch.files.map(box).join('')}`}${ch.skipped.length ? `<p class="hint">Not sent: ${filesLeftOut(ch.skipped)}.</p>` : ''}`;
}

// The third step of the ticket's path (views/storypath.js) → { body, foot }. now: pathNow() of storypath.js, with a branch
export function checkStepHtml({ o, ch, sides, branch }) {
  if (!chatOn()) return { body: `<div><b>Claude can hold the acceptance criteria against your branch</b><div class="hint">Set up Claude chat for it, or go on to the merge request without.</div></div><div class="ai-row">${btn('chat-setup', 'Set up Claude chat')}${toMerge()}</div>`, foot: '' };
  if (!hasWords(o.item)) return { body: `<div><b>There is nothing to check</b><div class="hint">The ticket has no description and no acceptance criteria.</div></div><div class="ai-row">${toMerge()}</div>`, foot: '' };
  const foot = `<div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="story-sent">${ch.view === 'sent' ? 'Back' : 'See what\'s sent'}</button></div></div>`;
  const go = (label) => btn('story-check', label, '', { cls: 'btn-primary' });
  if (ch.view === 'sent') return { body: `<b>What Claude is sent</b>${sentHtml(ch)}`, foot };
  if (ch.state === 'reading' || ch.state === 'asking') return { body: `<div class="ai-row"><span class="grow" role="status">${ch.state === 'reading' ? 'Reading your branch…' : 'Claude is comparing the ticket with your branch…'}</span>${btn('story-stop', 'Stop')}</div>`, foot };
  if (ch.state === 'failed') return { body: `<div><b>The ticket wasn't checked</b><div>${said(ch.problem)}</div></div><div class="ai-row">${go('Try again')}${['git', 'empty'].includes(ch.problem.kind) ? '' : btn('chat-setup', 'Chat settings')}${toMerge()}</div>`, foot };
  if (ch.state === 'done') return { body: answerHtml(ch, staleBy(ch, sides, o.item)), foot };
  return { body: `<div><b>Is this ticket done?</b><div class="hint">Claude compares its acceptance criteria with what ${esc(branch.name)} changes, and says what is still open. Only what you have committed counts.</div></div><div class="ai-row">${go('Check my branch')}${toMerge()}</div>`, foot };
}
