// Morning page (S.page === 'morning'; morning.js): what failed, reviews that wait, your stories and your to-dos, for all projects together.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { morning, failures, problems, summary, sinceText, agoText, daysLeft } from '../morning.js';
import { stateWord, ticketsShown } from '../rally.js';
import { timeText } from '../schedules.js';
import { shownTodos } from '../todos.js';
import { dot } from './rally.js';
import { btn, plural } from './gitpage.js';
import { day } from '../dayend.js';
import { dayEndHtml } from './dayend.js';

export const settings = () => DB.settings.morning;
const MOST = 8; // rows of a part before the rest is behind a link
const sign = (name, cls = '') => `<span class="mn-sign ${cls}">${icon(name, { size: 15 })}</span>`;
const text = (title, below = '') => `<span class="grow"><span class="mn-title">${title}</span>${below ? `<span class="hint">${below}</span>` : ''}</span>`;
const line = (html, after = '') => `<div class="mn-row">${html}${after}</div>`;
const good = (words) => line(`<span class="mn-good">${icon('check')}</span><span class="grow">${words}</span>`);
const reading = (words = 'Reading…') => line(`<span class="hint">${words}</span>`);
const trouble = (name, words, button = '') => line(`${sign(name)}<span class="grow">${esc(words)}</span>`, button);
const card = (id, title, sub, body, foot = '') => `<section class="mn-card" aria-labelledby="mn-${id}"><header><h3 id="mn-${id}">${title}</h3>${sub === '' ? '' : `<span class="hint">${sub}</span>`}</header>${body}${foot ? `<footer>${foot}</footer>` : ''}</section>`;
const cut = (part, rows) => (rows.length <= MOST || morning.all.has(part) ? rows.join('') : `${rows.slice(0, MOST).join('')}<button class="mn-row mn-rest" data-action="morning-all" data-part="${part}">Show ${rows.length - MOST} more</button>`);

const KIND = { batch: ['cloud', 'AWS Batch'], build: ['gitlab', 'GitLab'], schedule: ['timeline', 'Your schedule'] };
function failedRow(x) {
  const [name, from] = KIND[x.kind];
  return `<button class="mn-row${x.fixed ? ' fixed' : ''}" id="mn-${esc(x.key.replace(/\W+/g, '-'))}" data-action="morning-failure" data-key="${esc(x.key)}" title="${esc([x.name, x.why].filter(Boolean).join('\n'))}">${sign(name, x.fixed ? '' : 'bad')}
    ${text(esc(x.name), esc(`${[from, x.where].filter(Boolean).join(', ')}${x.why ? `. ${x.why}` : ''}`))}<span class="mn-when">${esc(timeText(x.at, Date.now(), { soon: false }))}${x.fixed ? '<br/><span class="mn-good">passed since</span>' : x.times > 1 ? `<br/>${x.times} times` : ''}</span></button>`;
}
function failedHtml() {
  const list = failures(), bad = list.filter((x) => !x.fixed).length, not = problems(), m = morning;
  const counts = [[m.batch, 'job queue'], [m.schedules, 'schedule'], [m.builds, 'GitLab project']].filter(([x]) => x?.checked).map(([x, word]) => plural(x.checked, word));
  const going = ['batch', 'builds', 'schedules'].some((k) => m.busy.has(k) || !m[k]);
  const help = not.map((x) => trouble(KIND[x.kind][0], x.text, x.signIn ? btn('morning-sign-in', 'Sign in…', '', { data: `data-id="${esc(x.placeId)}"` }) : '')).join('');
  const nothing = list.length || going ? '' : !counts.length ? (not.length ? '' : reading('Nothing to check yet. Failed AWS Batch jobs, GitLab pipelines and schedules show here once your projects have them.')) : good(not.length ? 'Nothing failed in what was checked.' : 'Nothing failed.');
  return card('failed', 'Failed', bad || '', cut('failed', list.map(failedRow)) + nothing + help + (going ? reading() : ''), counts.length ? `Checked: ${counts.join(', ')}` : '');
}

function reviewsHtml() {
  const r = morning.reviews, title = 'Waiting for your review';
  if (!r) return card('reviews', title, '', reading());
  if (!r.servers && !r.problems.length) return card('reviews', title, '', trouble('gitlab', 'Connect GitLab to see the merge requests that wait for you.', btn('gitlab-connect', 'Connect…')));
  const row = (x) => `<button class="mn-row" id="mn-mr-${esc(x.server)}-${esc(x.path.replace(/\W+/g, '-'))}-${x.iid}" data-action="morning-review" data-server="${esc(x.server)}" data-path="${esc(x.path)}" data-iid="${x.iid}" title="${esc(x.title)}">${sign('gitlab')}
    ${text(`${x.draft ? '<span class="hint">Draft</span> ' : ''}${esc(x.title.replace(/^(draft|wip):\s*/i, ''))}`, `${esc(x.path)} !${x.iid} by ${esc(x.author?.name || 'someone')}${x.comments ? `. ${plural(x.comments, 'comment')}` : ''}`)}<span class="mn-when" title="Since you were asked">${agoText(Date.parse(x.asked))}</span></button>`;
  return card('reviews', title, r.items.length || '', cut('reviews', r.items.map(row)) + (r.items.length || r.problems.length ? '' : good('No merge request waits for you.')) + r.problems.map((x) => trouble('gitlab', x)).join(''),
    [r.seen && `${r.seen} more you have reviewed already`, r.more && 'There are more than are shown here'].filter(Boolean).join('. '));
}

function storiesHtml() {
  const s = morning.stories, title = 'Your stories';
  if (!s) return card('stories', title, '', reading());
  if (s.state === 'none') return card('stories', title, '', trouble('rally', 'Connect Rally to see your stories here.', btn('rally-connect', 'Connect…')));
  if (s.state === 'choose') return card('stories', title, '', trouble('rally', 'Choose the workspace and team to look at.', btn('rally-choose', 'Choose…')));
  if (s.state === 'error') return card('stories', title, '', trouble('rally', s.error, btn('open-rally', 'Open Rally')));
  const it = s.iteration, left = it?.end ? daysLeft(it.end) : null;
  const row = (x) => `<button class="mn-row" id="mn-story-${esc(x.id)}" data-action="rally-open" data-id="${esc(x.id)}" title="${esc(x.name)}">${dot(x)}<code>${esc(x.id)}</code>${text(esc(x.name))}<span class="mn-when${x.blocked ? ' mn-bad' : ''}">${x.blocked ? 'Blocked' : esc(stateWord(x.state))}</span></button>`;
  return card('stories', title, it ? esc(`${it.name}${left === null ? '' : `, ${left === 1 ? 'last day' : `${left} days left`}`}`) : 'not accepted yet', cut('stories', s.items.map(row)) + (s.items.length ? '' : good(s.done ? 'All of them are done.' : 'Nothing is assigned to you.')),
    `<span class="grow">${s.done ? `${s.done} done${it ? ' this iteration' : ''}` : ''}</span><button class="link-btn" data-action="open-rally">Open Rally</button>`);
}

function todosHtml() {
  const { open } = shownTodos();
  if (open.length) ticketsShown(open.flatMap((t) => t.tickets));
  const row = (t) => `<div class="mn-row todo"><button class="todo-check" id="mn-check-${esc(t.id)}" role="checkbox" aria-checked="false" aria-label="Done: ${esc(t.text)}" data-action="todo-toggle" data-id="${esc(t.id)}"></button><button class="todo-text grow" id="mn-todo-${esc(t.id)}" data-action="todo-edit" data-id="${esc(t.id)}" title="Edit">${esc(t.text)}</button>${t.tickets.map((id) => `<button class="todo-tag" data-action="rally-open" data-id="${esc(id)}" title="Open ${esc(id)} in Rally">${esc(id)}</button>`).join('')}</div>`;
  return card('todos', 'To-do', open.length || '', cut('todos', open.map(row)) + line(`<input type="text" id="mn-todo" value="${esc(morning.draft)}" placeholder="Add a to-do, e.g. Fix totals US1234" aria-label="Add a to-do" title="Enter adds it" autocomplete="off"/>`));
}

const HTML = { failed: failedHtml, reviews: reviewsHtml, stories: storiesHtml, todos: todosHtml };
const switcher = () => `<div class="md-modes mn-switch" role="group" aria-label="Part of the day">${[['', 'Start of day'], ['end', 'End of day']].map(([v, label]) => `<button class="${(v === 'end') === day.shown ? 'on' : ''}" aria-pressed="${(v === 'end') === day.shown}" data-action="day-show" data-v="${v}">${label}</button>`).join('')}</div>`;
export function morningPageHtml() {
  if (day.shown) return dayEndHtml(switcher());
  const s = settings(), show = (list) => list.filter((x) => !s.hidden.includes(x)).map((x) => HTML[x]()).join(''), left = show(['failed', 'reviews']), right = show(['stories', 'todos']);
  const option = (v) => { const words = sinceText(v); return `<option value="${v}" ${v === s.since ? 'selected' : ''}>${esc(words[0].toUpperCase() + words.slice(1))}</option>`; };
  return `<div class="mn-top"><div class="grow"><h2>${esc(new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</h2><p class="hint" role="status">${esc(summary(s))}</p></div>
      ${switcher()}<select id="mn-since" aria-label="Show what failed">${['evening', 'day', 'week'].map(option).join('')}</select>${btn('morning-refresh', morning.busy.size ? 'Reading…' : 'Refresh', morning.at ? `Read at ${timeText(morning.at, Date.now(), { soon: false })}` : '', { off: morning.busy.size > 0 })}
      <button class="row-btn" data-action="morning-menu" title="More" aria-label="More">${icon('more')}</button></div>
    ${left || right ? `<div class="mn-cols${left && right ? '' : ' one'}">${left ? `<div>${left}</div>` : ''}${right ? `<div>${right}</div>` : ''}</div>` : '<p class="hint">Every part is hidden. Bring them back with the menu at the top right.</p>'}`;
}
