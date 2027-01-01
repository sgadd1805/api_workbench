// The QA test plan on a Rally ticket's page (testplan.js; actions/testplan.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { relPath } from '../../shared/paths.js';
import { DB } from '../store.js';
import { chatOn, modelName, offlineHint, wayName } from '../chats.js';
import { codeFolderFor } from '../rally.js';
import { vaultNow, vaults } from '../vault.js';
import { branchKey, hasWords, sidesFor, ticketText } from '../storycheck.js';
import { folderFor, nameFor, planOf, planSettings, staleBy, working } from '../testplan.js';
import { pathNow } from '../storypath.js';
import { filesLeftOut, sentBoxHtml } from './review.js';
import { btn, plural } from './gitpage.js';

let markdown = null; // mdrender.js, once it's needed
export const usePlanMarkdown = (render) => { markdown = render; };
const option = (value, label, on) => `<option value="${esc(value)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;
const field = (label, inner, cls = '') => `<label class="sp-field ${cls}"><span class="hint">${label}</span>${inner}</label>`;
const said = (p) => `${esc(p.text)}${/[.!?]$/.test(p.text) ? '' : '.'}${offlineHint(p.kind)}${p.unsent ? ' Nothing was sent.' : ''}`;
const noteAt = (path) => { const v = vaults().filter((x) => relPath(x.path, path) !== path)[0]; return v ? `${v.name}/${relPath(v.path, path)}`.replace(/\.md$/i, '') : path; };
// Links, tasks and queries in the draft do nothing until it is a note.
const readable = (text) => (markdown ? markdown(text).replace(/ data-action="[^"]*"/g, '').replace(/<input /g, '<input disabled ') : `<pre>${esc(text)}</pre>`);

const sidesNow = (o) => { const folder = codeFolderFor(); return folder && o.refs && o.folder === folder ? sidesFor(o.refs, o.id) : null; };
function branchOf(o, p, sides) { return !sides || p.branch === '' ? null : p.branch === null ? pathNow()?.branch || null : sides.branches.find((b) => branchKey(b) === p.branch) || null; }

function choicesHtml(o, p, sides) {
  const set = planSettings(), v = vaultNow(), branch = branchOf(o, p, sides), off = working(p) ? 'disabled' : '';
  return `<div class="sp-fields">${sides?.branches.length ? field('Written from', `<select id="tp-branch" ${off}>${option('', 'The ticket only', !branch)}${sides.branches.map((b) => option(branchKey(b), `The ticket and ${b.name}`, b === branch || (!!branch && branchKey(b) === branchKey(branch)))).join('')}</select>`, 'sp-short') : ''}
    ${field('Format', `<select id="tp-kind" ${off}>${option('', 'The app\'s own', !set.like)}${option('note', 'Like a note in my vault', set.like)}</select>`, 'sp-short')}
    ${set.like ? (v ? field(`The note in ${esc(v.name)}: a template, or a plan you already have`, `<input type="text" id="tp-format" list="tp-notes" value="${esc(set.format)}" placeholder="Type its name" autocomplete="off" spellcheck="false" ${off}/><datalist id="tp-notes"></datalist>`) : btn('open-vault', 'Connect your vault…')) : ''}</div>`;
}
function saveHtml(p, item) {
  const v = vaultNow(); if (!v) return `<div class="ai-row"><span class="hint grow">Connect your Obsidian vault to save it as a note there.</span>${btn('open-vault', 'Connect your vault…', '', { cls: 'btn-primary' })}${btn('tp-copy', 'Copy')}</div>`;
  const text = (id, value, more = '') => `<input type="text" id="${id}" value="${esc(value)}" autocomplete="off" spellcheck="false" ${more}/>`, same = p.saved && p.saved.text === p.draft.text;
  return `<div class="sp-fields">${vaults().length > 1 ? field('Vault', `<select id="tp-vault">${vaults().map((x) => option(x.path, x.name, x === v)).join('')}</select>`, 'tp-vault') : ''}${field(`Folder in ${esc(v.name)}`, text('tp-folder', folderFor(p), 'placeholder="The vault itself"'))}${field('Name of the note', text('tp-name', nameFor(p, item)))}</div>
    ${p.there ? `<div class="ai-row"><span class="warn-text grow">${esc(noteAt(p.there))} is already there, and it isn't this draft. Change the name, or replace that note.</span>${btn('tp-open', 'Open it', '', { data: `data-path="${esc(p.there)}"` })}${btn('tp-replace', 'Replace it', 'Its text now stays in the file\'s earlier versions', { off: p.saving })}</div>` : ''}
    <div class="ai-row">${btn('tp-save', p.saved ? 'Save again' : 'Save as a note', '', { cls: same ? 'btn-ghost' : 'btn-primary', off: p.saving })}${btn('tp-copy', 'Copy')}${chatOn() ? btn('tp-again', 'Draft it again…', 'Claude writes a new one; you can go back to this one') : ''}${p.draft.was ? btn('tp-back', 'Back to the draft before', '') : ''}${p.saved ? `<span class="grow"></span><span class="assert-pass">✓ Saved as ${esc(noteAt(p.saved.path))}</span>${btn('tp-open', 'Open the note', '', { data: `data-path="${esc(p.saved.path)}"` })}` : ''}</div>`;
}
function draftHtml(o, p, sides) {
  const { read, text, check } = p.draft, stale = staleBy(p.draft, sides?.branches.find((b) => b.name === read.branch), ticketText(o.item));
  const from = read.branch ? `the ticket and ${plural(read.files, 'changed file')} on ${read.branch}` : read.none ? `the ticket only, because ${read.none} has no changes to read yet` : 'the ticket only';
  const mode = (id, label) => `<button class="btn-ghost small" data-action="tp-mode" data-mode="${id}" aria-pressed="${(id === 'edit') === p.edit}">${label}</button>`;
  return `<div class="ai-row"><div class="grow"><b>QA test plan: a draft</b><div class="hint">Read it through before you use it. Written from ${esc(from)}${read.like ? `, like ${esc(read.like)}` : ''}.${stale ? ` <span class="warn-text">The ${stale} has changed since.</span>` : ''}</div></div>${mode('read', 'Read')}${mode('edit', 'Edit')}</div>
    ${check.length ? `<div class="tp-check"><b>Claude wasn't sure about</b><ul>${check.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${p.edit ? `<textarea id="tp-text" class="mono tp-text" rows="20" data-scroll="tp-text" aria-label="Test plan" spellcheck="true">${esc(text)}</textarea>` : `<div class="md-page tp-page" data-scroll="tp-page" tabindex="0" aria-label="Test plan">${readable(text)}</div>`}
    ${saveHtml(p, o.item)}`;
}
function sentHtml(p) {
  const g = p.given, ready = g.files && p.format, box = (f) => sentBoxHtml({ title: f.path, sub: `${plural(f.lines, 'changed line')}, with some around them`, text: f.text, on: !g.off.has(f.path), off: working(p), attr: `data-plan-file="${esc(f.path)}"` });
  return `<p class="hint">The ticket, the format, and what the branch changes with 12 lines around it. Passwords, keys and tokens are taken out first. Untick a file to leave it out.</p>${p.problem ? `<div class="error-text">${said(p.problem)}</div>` : !ready ? '<p class="hint" role="status">Collecting…</p>'
    : `${sentBoxHtml({ title: 'The ticket', sub: 'Name, description, acceptance criteria and notes', text: g.story, on: true, off: true })}${sentBoxHtml({ title: 'The format', sub: planSettings().like ? planSettings().format : 'The app\'s own', text: p.format, on: true, off: true })}${g.files.map(box).join('')}`}${g.skipped.length ? `<p class="hint">Not sent: ${filesLeftOut(g.skipped)}.</p>` : ''}`;
}

export function testPlanHtml(o) {
  if (o.item.kind === 'task' || !hasWords(o.item)) return '';
  const p = planOf(o.id), sides = sidesNow(o);
  const card = (inner, foot = '') => `<section class="ai-card sp-card tp-card" aria-label="QA test plan"><div class="ai-log">${inner}</div>${foot}</section>`;
  const intro = (more) => `<div><b>QA test plan</b><div class="hint">${more}</div></div>`;
  if (!chatOn()) return p.draft ? card(draftHtml(o, p, sides)) : card(`<div class="ai-row"><div class="grow">${intro('Claude can draft one from the acceptance criteria. Set up Claude chat for it.')}</div>${btn('chat-setup', 'Set up Claude chat')}</div>`);
  const foot = `<div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="tp-sent">${p.view === 'sent' ? 'Back' : 'See what\'s sent'}</button></div></div>`;
  if (p.view === 'sent') return card(`<b>What Claude is sent for the test plan</b>${sentHtml(p)}`, foot);
  if (working(p)) return card(`<div class="ai-row"><span class="grow" role="status">${p.state === 'reading' ? 'Reading the ticket and your branch…' : 'Claude is writing the test plan…'}</span>${btn('tp-stop', 'Stop')}</div>`, foot);
  const start = (label) => btn('tp-draft', label, '', { cls: 'btn-primary' }), problem = p.problem ? `<div class="error-text">${said(p.problem)}</div>` : '';
  if (p.draft && p.again) return card(`${intro('Claude writes a new draft. You can go back to the one you have.')}${choicesHtml(o, p, sides)}${problem}<div class="ai-row">${start('Draft it again')}${btn('tp-again', 'Cancel')}</div>`, foot);
  if (p.draft) return card(`${problem}${draftHtml(o, p, sides)}`, foot);
  return card(`${intro('Claude drafts one from the acceptance criteria. You change what you like and save it as a note in your Obsidian vault. Nothing is written to Rally.')}${choicesHtml(o, p, sides)}${problem}<div class="ai-row">${start(p.state === 'failed' ? 'Try again' : 'Draft the test plan')}</div>`, foot);
}
