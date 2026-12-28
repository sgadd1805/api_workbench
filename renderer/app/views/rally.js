// Rally: the sidebar's view lists an iteration's stories, defects and tasks, the page (S.page === 'rally') shows one ticket. While the
// sidebar shows something else, the page has the list itself.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, currentProject, viewOpen } from '../store.js';
import { rally, stateKind, stateWord, currentIteration, isTicket } from '../rally.js';
import { cleanHtml, hasText } from '../richtext.js';
import { storyCheckHtml } from './storycheck.js';
import { btn, plural, when } from './gitpage.js';

const place = () => DB.settings.rally || {};
export const dot = (x) => `<span class="rl-dot rl-${stateKind(x)}" title="${esc(x.blocked ? 'Blocked' : stateWord(x.state))}"></span>`;
const day = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
const span = (i) => (i.start && i.end ? ` (${day(i.start)} to ${day(i.end)})` : '');
const ago = (ms) => { const m = Math.floor((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? `${plural(m, 'minute')} ago` : when(ms); };
const option = (value, label, on) => `<option value="${esc(value)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;
const link = (x) => `<button class="link-btn" data-action="rally-open" data-id="${esc(x.id)}">${esc(x.id)}</button> ${esc(x.name)}`;

// null when there's something to list, else what to do first
function notYet() {
  if (rally.server === undefined && !rally.error) return '<p class="hint">Reading…</p>';
  if (rally.server === null) return `<p>Connect to Rally to see your stories, defects and tasks next to your code.</p><p class="hint">The app only reads, so an API key that can only read is enough.</p>${btn('rally-connect', 'Connect…', '', { cls: 'btn-primary' })}`;
  if (rally.error) return `<p class="error-text">${esc(rally.error)}</p><div class="row gap-6">${btn('rally-refresh', 'Try again')}${btn('rally-connect', 'Connection…')}</div>`;
  if (!place().workspace) return rally.user ? `<p class="hint">Choose the workspace and team to look at.</p>${btn('rally-choose', 'Choose…', '', { cls: 'btn-primary' })}` : '<p class="hint">Reading…</p>';
  return null;
}

const row = (x, cls = '') => `<button class="rl-row ${cls}${rally.open?.id === x.id ? ' active' : ''}" data-action="rally-open" data-id="${esc(x.id)}" title="${esc(`${x.id} ${x.name}\n${stateWord(x.state)}${x.blocked ? ', blocked' : ''}${x.owner ? `, ${x.owner}` : ''}`)}">${dot(x)}<code>${esc(x.id)}</code><span class="grow">${esc(x.name)}</span></button>`;
function groupsHtml() {
  const l = rally.list, q = rally.filter.trim().toLowerCase(), hit = (x) => !q || `${x.id} ${x.name} ${x.owner} ${x.state}`.toLowerCase().includes(q);
  const { stories, defects, tasks } = l.items, listed = new Set([...stories, ...defects].map((x) => x.id));
  // A task goes below its story or defect; the ones of someone else's are together at the end.
  const section = (title, list) => {
    const html = list.map((x) => { const own = tasks.filter((t) => t.parent?.id === x.id), mine = hit(x) ? own : own.filter(hit); return hit(x) || mine.length ? row(x) + mine.map((t) => row(t, 'rl-task')).join('') : ''; }).filter(Boolean);
    return html.length ? `<div class="rl-group"><span>${title}</span><span>${html.length}</span></div>${html.join('')}` : '';
  };
  const rest = tasks.filter((t) => !listed.has(t.parent?.id) && (hit(t) || (t.parent && hit(t.parent) && q)));
  return section('Stories', stories) + section('Defects', defects) + (rest.length ? `<div class="rl-group"><span>Tasks for others' work</span><span>${rest.length}</span></div>${rest.map((t) => row(t)).join('')}` : '')
    || `<p class="hint gp-pad">${q ? (isTicket(q) ? `Press Enter to open ${esc(q.toUpperCase())}.` : 'Nothing matches.') : 'Nothing here.'}</p>`;
}
export function rallyListHtml() {
  const l = rally.list;
  return `${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : ''}${l.items ? groupsHtml() : l.loading ? '<p class="hint gp-pad">Reading…</p>' : ''}${l.items ? `<p class="hint gp-pad">${l.loading ? 'Reading…' : `Updated ${ago(l.at)}`}${l.items.more ? '. There are more than are shown here.' : ''}</p>` : ''}`;
}
function sideHtml() {
  const p = place(), now = currentIteration(rally.iterations), mine = p.mine !== false;
  return `<div class="gl-where"><button class="link-btn grow" data-action="rally-choose" title="Another workspace or team">${esc(p.team?.name || p.workspace.name)}</button>${btn('rally-refresh', '↻', 'Read again')}${btn('rally-connect', '•••', 'Connection')}</div>
    <div class="gl-narrow rl-narrow"><select id="rl-mine" aria-label="Whose">${option('mine', 'Assigned to me', mine)}${option('all', 'The whole team', !mine)}</select>
      <select id="rl-iteration" aria-label="Iteration">${option('', 'Not accepted yet, any iteration', !rally.iteration)}${rally.iterations.map((i) => option(i.id, `${i.name}${i === now ? ', now' : ''}${span(i)}`, rally.iteration === i.id)).join('')}</select>
      <input type="text" id="rl-filter" value="${esc(rally.filter)}" placeholder="Filter, or type an ID like US1042" spellcheck="false" autocomplete="off"/></div>
    <div class="gp-scroll" id="rl-list" data-scroll="rally-list">${rallyListHtml()}</div>`;
}
export function rallySideHtml() { const none = notYet(); return none ? `<div class="gp-pad">${none}</div>` : sideHtml(); }

const card = (title, body, extra = '') => `<section class="rl-card"><h3>${title}${extra ? ` <span class="hint">${extra}</span>` : ''}</h3><div class="rl-card-body">${body}</div></section>`;
const rich = (html, site) => `<div class="md-page gl-text">${cleanHtml(html, { site })}</div>`;
const lines = (list) => list.map((x) => `<button class="rl-line" data-action="rally-open" data-id="${esc(x.id)}">${dot(x)}<code>${esc(x.id)}</code><span class="grow">${esc(x.name)}</span></button>`).join('');
const hours = (n) => (n == null ? '' : `${n} h`);

function tasksHtml(x) {
  const done = x.tasks.filter((t) => stateKind({ state: t.state }) === 'done').length, left = x.tasks.reduce((n, t) => n + (t.left || 0), 0);
  return card('Tasks', `<table class="rl-table"><thead><tr><th>ID</th><th>Name</th><th>State</th><th>Owner</th><th class="num">Estimate</th><th class="num">To do</th></tr></thead><tbody>${x.tasks.map((t) => `<tr data-action="rally-open" data-id="${esc(t.id)}"><td><button class="link-btn" data-action="rally-open" data-id="${esc(t.id)}">${esc(t.id)}</button></td><td>${esc(t.name)}</td><td>${dot(t)} ${esc(t.blocked ? `${stateWord(t.state)}, blocked` : stateWord(t.state))}</td><td>${esc(t.owner)}</td><td class="num">${hours(t.hours)}</td><td class="num">${hours(t.left)}</td></tr>`).join('')}</tbody></table>`, `${done} of ${x.tasks.length} done${left ? `, ${left} h left` : ''}`);
}
function codeHtml(o) {
  const c = o.code; if (!currentProject()?.codeFolder) return '';
  if (!c) return card('Your code', '<p class="hint">Reading…</p>');
  if (c.error) return card('Your code', `<p class="hint">${esc(c.error)}</p>`);
  const move = (hash, label, extra = '') => `<button class="rl-line" data-action="rally-commit" data-hash="${esc(hash)}" title="Show in the Git graph">${label}${extra}</button>`;
  return card('Your code', (c.branches.length ? `<div class="hint">${c.branches.length === 1 ? 'Branch' : 'Branches'}</div>${c.branches.map((b) => move(b.hash, `<code class="grow">${esc(b.name)}</code>`, `<span class="hint">${b.current ? 'checked out ' : ''}${b.ahead ? `↑${b.ahead} ` : ''}${b.behind ? `↓${b.behind}` : ''}</span>`)).join('')}` : '')
    + (c.commits.length ? `<div class="hint">Commits that name it</div>${c.commits.slice(0, 20).map((k) => move(k.hash, `<code>${esc(k.hash.slice(0, 7))}</code><span class="grow">${esc(k.subject)}</span>`)).join('')}${c.commits.length > 20 ? `<p class="hint">and ${c.commits.length - 20} more</p>` : ''}` : '')
    || `<p class="hint">No branch or commit names ${esc(o.id)} yet.</p>`);
}
function todosHtml(id) {
  const mine = DB.todos.filter((t) => t.tickets.includes(id));
  return card('To-dos', `${mine.map((t) => `<label class="rl-todo${t.done ? ' done' : ''}"><input type="checkbox" data-action="todo-toggle" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''}/> <span>${esc(t.text)}</span></label>`).join('')}<input type="text" id="rl-todo" placeholder="Add a to-do for ${esc(id)}, then Enter" autocomplete="off"/>`, mine.length ? `${mine.filter((t) => t.done).length} of ${mine.length} done` : '');
}
function ticketHtml() {
  const o = rally.open, x = o?.item;
  if (!o) return '<div class="gp-pad hint">Choose a ticket from the list.</div>';
  if (!x) return `<div class="gp-pad">${o.error ? `<p class="error-text">${esc(o.error)}</p>` : `<p class="hint">Reading ${esc(o.id)}…</p>`}</div>`;
  const site = `${rally.server.url}/`, text = (title, html) => (hasText(html) ? `<h4>${title}</h4>${rich(html, site)}` : '');
  const facts = [['State', `${dot(x)} ${esc(stateWord(x.state))}`], x.defectState && ['Defect', esc(x.defectState)], x.blocked && ['Blocked', `<span class="warn-text">${esc(x.blockedWhy || 'Yes')}</span>`], ['Owner', esc(x.owner || 'Nobody')], x.kind === 'task' ? ['Hours', esc(`${x.hours ?? 0} h, ${x.left ?? 0} h left`)] : x.points != null && ['Estimate', plural(x.points, 'point')],
    x.priority && x.priority !== 'None' && ['Priority', esc(x.priority)], x.severity && x.severity !== 'None' && ['Severity', esc(x.severity)], x.iteration && ['Iteration', `<span title="${esc(span(x.iteration).trim())}">${esc(x.iteration.name)}</span>`], x.release && ['Release', esc(x.release)], x.team && ['Team', esc(x.team)], x.partOf?.id && ['Part of', link(x.partOf)]].filter(Boolean);
  return `<div class="rl-ticket"><div class="rl-head"><code class="hint">${esc(x.id)}</code><h2 class="grow">${esc(x.name)}</h2>${btn('rally-copy', 'Copy ID')}${currentProject()?.codeFolder ? btn('rally-new-branch', 'New branch for this…', 'In your repository on this computer') : ''}<a class="btn-ghost small" href="${esc(x.url)}" target="_blank" rel="noopener">Open in Rally ↗</a></div>
    <div class="rl-facts">${facts.map(([k, v]) => `<div><div class="hint">${k}</div><div>${v}</div></div>`).join('')}</div>
    <div class="rl-cols"><div>${card('Description', text('', x.text).replace('<h4></h4>', '') + text('Acceptance criteria', x.criteria) + text('Notes', x.notes) || '<p class="hint">No description.</p>')}${storyCheckHtml(o)}${x.tasks.length ? tasksHtml(x) : ''}</div>
      <div>${codeHtml(o)}${todosHtml(x.id)}${x.defects.length ? card('Defects', lines(x.defects), String(x.defects.length)) : ''}${card('Discussion', x.talkError ? `<p class="hint">${esc(x.talkError)}</p>` : x.talk.map((t) => `<div class="rl-post"><b>${esc(t.who)}</b> <span class="hint">${t.at ? esc(when(t.at)) : ''}</span>${rich(t.text, site)}</div>`).join('') || '<p class="hint">Nobody has written anything.</p>', x.talk.length ? String(x.talk.length) : '')}</div></div></div>`;
}
export function rallyPageHtml() {
  const none = notYet(), beside = viewOpen('rally');
  if (none) return `<div class="page-panel"><h2>Rally</h2>${none}</div>`;
  return `<div class="page-panel rl-page${beside ? '' : ' rl-with-list'}">${beside ? '' : `<div class="rl-side side-rally">${sideHtml()}</div>`}<div class="rl-main" data-scroll="rally-ticket" tabindex="-1">${ticketHtml()}</div></div>`;
}

// The ticket the checked-out branch names
export const rallyStatusHtml = (id, item) => `<button class="status-item" data-action="rally-open" data-id="${esc(id)}" title="${esc(item ? `${id} ${item.name}\n${stateWord(item.state)}` : `Open ${id} in the Rally page`)}">${icon('rally')} ${esc(id)}</button>`;
