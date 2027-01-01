// The end of the day on the Morning page (dayend.js): the summary on the right, and on the left what it is made from, to tick.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { chatOn, modelName, offlineHint, wayName } from '../chats.js';
import { day, PARTS, dayLine, dayName, hasAny, rowsOf, summaryText, ticked } from '../dayend.js';
import { timeText } from '../schedules.js';
import { btn } from './gitpage.js';

const MOST = 8;
const line = (html) => `<div class="mn-row">${html}</div>`;
const card = (id, title, sub, body, foot = '') => `<section class="mn-card" aria-labelledby="de-${id}"><header><h3 id="de-${id}">${title}</h3>${sub ? `<span class="hint">${sub}</span>` : ''}</header>${body}${foot ? `<footer>${foot}</footer>` : ''}</section>`;

const NONE = { commits: 'No commits of yours on this day.', mrs: 'No merge request of yours was opened or merged.', stories: 'No story of yours is started, blocked or was finished.', runs: 'No recorded run on this day.', todos: 'No to-do was ticked off.' };
const FOOT = { stories: 'Rally says when a story last changed, not who changed it.', runs: 'Tasks count when they keep a record of their runs.' };
const SETUP = {
  commits: ['git', 'Choose a project\'s code folder to see your commits.', ''], runs: ['run', 'Tasks and pipelines you run show here.', ''],
  mrs: ['gitlab', 'Connect GitLab to see your merge requests.', ['gitlab-connect', 'Connect…']], stories: ['rally', 'Connect Rally to see your stories.', ['rally-connect', 'Connect…']], choose: ['rally', 'Choose the workspace and team to look at.', ['rally-choose', 'Choose…']],
};
const setup = (key) => { const [name, words, action] = SETUP[key]; return line(`<span class="mn-sign">${icon(name, { size: 15 })}</span><span class="grow">${words}</span>${action ? btn(...action) : ''}`); };

function rowHtml(r) {
  const on = ticked(r), when = r.part === 'stories' ? '' : timeText(r.at, Date.now(), { soon: false });
  return `<label class="mn-row de-row${on ? '' : ' off'}" title="${esc(r.title)}"><input type="checkbox" data-day-row="${esc(r.key)}" ${on ? 'checked' : ''}/>${r.id && r.part === 'stories' ? `<code>${esc(r.id)}</code>` : ''}<span class="grow"><span class="mn-title">${esc(r.title)}</span>${r.below ? `<span class="hint">${esc(r.below)}</span>` : ''}</span>
    <span class="mn-when">${r.tag ? `<span class="${r.bad || r.group === 'blocked' ? 'mn-bad' : ''}">${esc(r.tag)}</span>` : ''}${r.tag && when ? '<br/>' : ''}${esc(when)}</span></label>`;
}
function partHtml([id, title]) {
  const got = day.got[id], rows = rowsOf(id), most = day.all.has(id) ? rows.length : MOST, n = rows.filter((r) => ticked(r)).length;
  const more = rows.length > most ? `<button class="mn-row mn-rest" data-action="day-all" data-part="${id}">Show ${rows.length - most} more</button>` : '';
  const body = !got ? line('<span class="hint">Reading…</span>') : got.none ? setup(got.none) : rows.slice(0, most).map(rowHtml).join('') + more + (rows.length || got.problems.length ? '' : line(`<span class="hint">${NONE[id]}</span>`));
  return card(id, title, rows.length ? (n === rows.length ? n : `${n} of ${rows.length}`) : '', body + (got?.problems || []).map((x) => line(`<span class="mn-sign">${icon('warning', { size: 15 })}</span><span class="grow">${esc(x)}</span>`)).join(''), rows.length ? FOOT[id] : '');
}

function claudeHtml() {
  if (!chatOn()) return `<div class="ai-lock"><span>Claude can make it shorter and join what belongs together.</span><span class="grow"></span><button class="link-btn" data-action="chat-setup">Set up Claude chat</button></div>`;
  const p = day.problem;
  return `${p ? `<div class="error-text">${esc(p.text)}${/[.!?]$/.test(p.text) ? '' : '.'}${offlineHint(p.kind)}${p.unsent ? ' Nothing was sent.' : ''}</div>` : ''}
    <div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="day-sent">${day.sent === null ? 'See what\'s sent' : 'Back'}</button></div>`;
}
function summaryHtml() {
  const asking = day.state === 'asking', any = hasAny(), text = summaryText(), from = day.by === 'claude' ? 'written by Claude' : day.by === 'you' ? 'edited' : 'from the ticked rows';
  const main = day.sent !== null ? `<p class="hint">Only the ticked rows, as text. Passwords, keys and tokens are taken out first.</p><pre class="de-sent" data-scroll="de-sent">${esc(day.sent || 'Nothing is ticked.')}</pre>`
    : `<textarea id="de-text" aria-label="Summary" spellcheck="true" ${asking ? 'readonly' : ''} placeholder="Tick what you did, and it shows here.">${esc(text)}</textarea>`;
  const claude = !chatOn() ? '' : asking ? btn('day-stop', 'Stop') : btn('day-write', day.by === 'claude' ? 'Write it again' : 'Write it with Claude', '', { off: !any });
  return card('summary', 'Summary', asking ? 'Claude is writing…' : from, `<div class="de-body">${main}
    <label class="de-own"><span>Anything else?</span><textarea id="de-own" rows="2" placeholder="What the app can't know, one line each: Planning meeting" ${asking ? 'readonly' : ''}>${esc(day.own)}</textarea></label>
    <div class="ai-row">${btn('day-copy', 'Copy', '', { cls: 'btn-primary', off: !text.trim() || asking })}${claude}${day.text !== null && !asking ? btn('day-reset', 'Back to the list', 'Makes the summary from the ticked rows again') : ''}</div>${claudeHtml()}</div>`);
}

export function dayEndHtml(switcher) {
  const option = (v) => `<option value="${v}" ${v === day.which ? 'selected' : ''}>${esc(dayName(v))}</option>`;
  return `<div class="mn-top"><div class="grow"><h2>${esc(new Date(day.from).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</h2><p class="hint" role="status">${esc(dayLine())}</p></div>
      ${switcher}<select id="de-which" aria-label="Which day">${['today', 'before'].map(option).join('')}</select>${btn('morning-refresh', day.busy.size ? 'Reading…' : 'Refresh', day.at ? `Read at ${timeText(day.at, Date.now(), { soon: false })}` : '', { off: day.busy.size > 0 })}</div>
    <div class="mn-cols de-cols"><div>${PARTS.map(partHtml).join('')}</div><div>${summaryHtml()}</div></div>`;
}
