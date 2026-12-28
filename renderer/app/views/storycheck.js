// The card on a Rally ticket that holds its acceptance criteria against a branch (actions/storycheck.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, currentProject } from '../store.js';
import { chatOn, modelName } from '../chats.js';
import { rally, codeFolderFor, codeFolders } from '../rally.js';
import { branchKey, checkOf, chosen, hasWords, isDone, openPoints, sidesFor, staleBy, working } from '../storycheck.js';
import { filesLeftOut, sentBoxHtml } from './review.js';
import { btn, plural } from './gitpage.js';

const SIGN = { done: ['✓', 'Done'], risk: ['⚠', 'Done, with a risk'], missing: ['✕', 'Not found'], unclear: ['?', 'Unclear'] };
const option = (value, label, on) => `<option value="${esc(value)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;
const said = (p) => `${esc(p.text)}${/[.!?]$/.test(p.text) ? '' : '.'}${p.kind === 'unreachable' ? ' Check that your VPN is connected, then try again.' : ''}${p.unsent ? ' Nothing was sent.' : ''}`;
const nameOf = (path) => path.split('/').pop();

const pointHtml = (p, i) => `<li class="sc-point sc-${p.state}"><span class="sc-sign" role="img" aria-label="${SIGN[p.state][1]}" title="${SIGN[p.state][1]}">${SIGN[p.state][0]}</span><div><div>${esc(p.title)}</div><div class="hint">${esc(p.text)}</div>${p.places.length ? `<div class="sc-places">${p.places.map((x, n) => `<button class="link-btn" data-action="story-open" data-i="${i}" data-n="${n}" title="Open ${esc(x.file)}">${esc(nameOf(x.file))}${x.line ? `:${x.line}` : ''}</button>`).join('')}</div>` : ''}</div></li>`;
function mergeHtml(ch) {
  const m = ch.merge; if (!m) return '';
  if (m.state === 'asking') return `<div class="ai-row"><span class="hint grow" role="status">Claude is writing the description…</span>${btn('story-stop', 'Stop')}</div>`;
  return `<div class="sc-merge"><div class="ai-row"><b class="grow">${esc(m.title)}</b>${btn('story-copy-title', 'Copy title')}${btn('story-copy-text', 'Copy description')}</div><pre>${esc(m.text)}</pre></div>`;
}
function answerHtml(ch, stale) {
  const n = ch.points.length, done = ch.points.filter(isDone).length, open = openPoints(ch).length, r = ch.read;
  const add = !open ? '' : ch.added !== null ? '<span class="assert-pass">✓ On your to-do list</span>' : btn('story-todos', `Add the ${open === 1 ? 'open point' : `${open} open points`} to my to-do list`, '', { cls: 'btn-primary' });
  return `<div><b>${n ? `${done} of ${n} acceptance ${n === 1 ? 'criterion is' : 'criteria are'} done` : 'Claude found no acceptance criteria in this ticket'}</b><div class="hint">Compared with your branch ${esc(r.branch.name)}, ${plural(r.files, 'file')}.${ch.skipped.length ? ` Not read: ${filesLeftOut(ch.skipped)}.` : ''}${stale ? ` <span class="warn-text">The ${stale === 'branch' ? 'branch' : 'ticket'} has changed since.</span>` : ''}</div></div>
    ${n ? `<ul class="sc-points">${ch.points.map(pointHtml).join('')}</ul>` : ''}${ch.problem ? `<div class="error-text">${said(ch.problem)}</div>` : ''}${mergeHtml(ch)}
    <div class="ai-row">${add}${ch.merge ? '' : btn('story-merge', 'Write a merge request description', 'Claude writes it, you copy it')}${btn('story-check', 'Check again', '', { cls: stale && ch.added !== null ? 'btn-primary' : 'btn-ghost', off: working(ch) })}</div>`;
}
function sentHtml(ch) {
  const box = (f) => sentBoxHtml({ title: f.path, sub: `${plural(f.lines, 'changed line')}, with some around them`, text: f.text, on: !ch.off.has(f.path), off: working(ch), attr: `data-story-file="${esc(f.path)}"` });
  return `<p class="hint">The ticket, and what the branch changes with 12 lines around it. Passwords, keys and tokens are taken out first. Untick a file to leave it out.</p>${!ch.files ? `<p class="hint" role="status">${ch.problem ? said(ch.problem) : 'Collecting…'}</p>`
    : `${sentBoxHtml({ title: 'The ticket', sub: 'Name, description, acceptance criteria and notes', text: ch.story, on: true, off: true })}${ch.files.map(box).join('')}`}${ch.skipped.length ? `<p class="hint">Not sent: ${filesLeftOut(ch.skipped)}.</p>` : ''}`;
}

export function storyCheckHtml(o) {
  if (!chatOn() || !hasWords(o.item)) return '';
  const folder = codeFolderFor(), projects = currentProject()?.codeFolder ? [] : codeFolders();
  if (!folder && !projects.length) return '';
  const where = projects.length > 1 ? `<label class="ai-row">Code of <select id="story-project">${folder ? '' : option('', 'Choose a project', true)}${projects.map((p) => option(p.codeFolder, p.name, p.codeFolder === folder)).join('')}</select></label>` : '';
  const card = (inner, foot = '') => `<section class="ai-card sc-card" aria-label="Check against your branch"><div class="ai-log">${where}${inner}</div>${foot}</section>`;
  if (!folder) return card('<div class="hint">Claude can compare this ticket with your branch. Choose the project that has the code.</div>');
  const ch = checkOf(folder, o.id), sides = o.refs && sidesFor(o.refs, o.id), at = sides && chosen(ch, sides);
  const foot = `<div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>Private AWS connection, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span>${at || ch.read ? `<button class="link-btn" data-action="story-sent">${ch.view === 'sent' ? 'Back' : 'See what\'s sent'}</button>` : ''}</div></div>`;
  if (ch.view === 'sent') return card(`<b>What Claude is sent</b>${sentHtml(ch)}`, foot);
  if (ch.state === 'reading' || ch.state === 'asking') return card(`<div class="ai-row"><span class="grow" role="status">${ch.state === 'reading' ? 'Reading your branch…' : 'Claude is comparing the ticket with your branch…'}</span>${btn('story-stop', 'Stop')}</div>`, foot);
  if (!o.refs) return o.code?.error ? '' : card('<div class="hint" role="status">Reading your branches…</div>', foot);
  const pick = sides.branches.length > 1 ? `<label class="ai-row">Branch <select id="story-branch">${sides.branches.map((b) => option(branchKey(b), `${b.name}${b.current ? ' (checked out)' : ''}`, b === at)).join('')}</select></label>` : '';
  const go = (label) => btn('story-check', label, '', { cls: 'btn-primary', off: !at });
  if (ch.state === 'failed') return card(`<div><b>The ticket wasn't checked</b><div>${said(ch.problem)}</div></div>${pick}<div class="ai-row">${go('Try again')}${['git', 'empty'].includes(ch.problem.kind) ? '' : btn('chat-setup', 'Chat settings')}</div>`, foot);
  if (ch.state === 'done') return card(`${answerHtml(ch, staleBy(ch, sides, o.item))}${working(ch) ? '' : pick}`, foot);
  return card(`<div><b>Is this ticket done?</b><div class="hint">${at ? `Claude compares its acceptance criteria with what ${esc(at.name)} changes, and says what is still open. Only what you have committed counts.` : 'Make a branch for it first. Claude then compares the two and says what is still open.'}</div></div>${pick}<div class="ai-row">${go('Check my branch')}</div>`, foot);
}
