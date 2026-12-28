// CloudWatch logs page (S.page === 'cloudwatch'): log groups on the left, the open one's lines on the right.
import { esc } from '../../shared/html.js';
import { currentPlace, GENERAL } from '../store.js';
import { SINCE, awsState, eventText, sizeText } from '../aws.js';
import { scrollButtons } from '../autoscroll.js';
import { awsBarHtml, signInHtml } from './aws.js';
import { btn } from './gitpage.js';
import { icon } from '../../shared/icons.js';
import { chatOn, logsKey, spotAt } from '../chats.js';
import { cardHtml, marksIn } from './chat.js';

const about = (g) => [g.days ? `kept ${g.days} ${g.days === 1 ? 'day' : 'days'}` : 'kept forever', sizeText(g.bytes)].join(', ');
const rowHtml = (name, hint, open) => `<button class="gl-row${open?.group === name ? ' active' : ''}" data-action="cw-open" data-id="${esc(name)}" title="${esc(name)}"><span class="grow"><span class="gl-title">${esc(name)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</span></button>`;
function listHtml(p, st) {
  const l = st.logs, kept = p.aws.logGroups, found = l.groups || [], named = l.find && ![...kept, ...found.map((g) => g.name)].includes(l.find);
  return `<div class="gl-narrow"><input type="text" id="cw-find" value="${esc(l.typed['cw-find'] ?? l.find)}" placeholder="Find log groups by part of their name" aria-label="Find log groups" spellcheck="false"/></div>
    <div class="gp-scroll" data-scroll="cw-list">${kept.length ? `<div class="side-list-title">${p.id === GENERAL ? 'Kept' : 'Kept in this project'}</div>${kept.map((x) => rowHtml(x, '', l.open)).join('')}<div class="side-list-title">All log groups</div>` : ''}
      ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p><p class="hint gp-pad">You can still open a log group: type its full name above.</p>` : ''}
      ${found.map((g) => rowHtml(g.name, about(g), l.open)).join('')}
      ${l.loading ? '<p class="hint gp-pad">Reading…</p>' : `${l.groups && !found.length ? '<p class="hint gp-pad">No log groups with this in their name. Capitals matter.</p>' : ''}${l.next ? `<div class="gp-pad">${btn('cw-more-groups', 'Show more')}</div>` : ''}${named && (l.error || !found.length) ? rowHtml(l.find, 'Open this name', l.open) : ''}`}</div>`;
}
// The lines Claude spoke of, with what it noted beside them.
const markedText = (o, marks) => o.lines.map((l) => { const t = esc(eventText([l], o.streams)); return marks.has(l[3]) ? `<span class="ai-line marked" data-line="${esc(l[3])}">${t}</span>${marks.get(l[3]) ? `<span class="ai-note">${esc(marks.get(l[3]))}</span>` : ''}` : `${t}\n`; }).join('');
function openHtml(p, st) {
  const o = st.logs.open; if (!o) return '<p class="hint gp-pad">Choose a log group from the list.</p>';
  const kept = p.aws.logGroups.includes(o.group), n = o.lines?.length, spot = spotAt(logsKey(p.id, o.group)), marks = o.lines && marksIn(spot);
  return `<div class="gp-bar"><b class="grow gl-head" title="${esc(o.group)}">${esc(o.group)}</b>${chatOn() && n ? btn('cw-claude', `${icon('chat')} Ask Claude`, 'About the lines shown here', { cls: 'btn-ghost with-icon' }) : ''}${btn('cw-keep', kept ? '★ Kept' : '☆ Keep in the list', kept ? 'Take it off the list' : `Always show it at the top${p.id === GENERAL ? '' : ' for this project'}`)}</div>
    <div class="gp-bar cw-ask"><select id="cw-since" aria-label="Since">${SINCE.map(([v, t]) => `<option value="${v}" ${v === o.since ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <input type="text" id="cw-filter" value="${esc(o.typed['cw-filter'] ?? o.filter)}" placeholder="Lines with… such as ERROR" title="Every word has to be in the line, and capitals matter. CloudWatch's filter patterns work too." aria-label="Lines with" spellcheck="false"/>
      <input type="text" id="cw-stream" value="${esc(o.typed['cw-stream'] ?? o.stream)}" placeholder="Log streams that begin with…" aria-label="Log streams that begin with" spellcheck="false"/>
      <label class="hint" title="New lines are read every 10 seconds"><input type="checkbox" id="cw-follow" ${o.follow ? 'checked' : ''}/> Follow</label></div>
    <div class="gp-bar"><span class="grow hint" role="status">${o.loading ? 'Reading…' : o.lines ? `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}${o.next ? ', and there may be newer ones' : ''}` : ''}</span>${o.next ? btn('cw-more', 'Read on', 'The lines after these', { off: o.loading, cls: 'btn-primary' }) : ''}${n ? `${btn('cw-streams', o.streams ? 'Hide streams' : 'Show streams', 'Which log stream each line is from')}${scrollButtons('cw-log')}${btn('cw-end', 'To the end')}${btn('cw-save', 'Save…', 'Save the lines shown here to a file')}` : ''}</div>
    ${cardHtml(spot)}${marks ? '<p class="hint gp-pad">Lines from Claude\'s answer are highlighted.</p>' : ''}
    ${o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : ''}<div class="gl-log-box">${!o.lines ? '' : n ? `<pre id="cw-log-text" class="gl-log" data-scroll="cw-log" tabindex="0">${marks ? markedText(o, marks) : esc(eventText(o.lines, o.streams))}</pre>` : o.next ? '<p class="hint gp-pad">Nothing found so far. Read on to search the rest of this time.</p>' : '<p class="hint gp-pad">No lines in this time.</p>'}</div>`;
}

export function cloudwatchPageHtml() {
  const p = currentPlace(), st = awsState(p.id);
  if (!st.me) return '<p class="hint gp-pad">Reading…</p>';
  if (!st.me.ready) return `<div class="page-head"><h3>CloudWatch logs</h3></div>${signInHtml(st, 'search and follow your CloudWatch logs.')}`;
  return `<div class="gp-wrap aws-page">${awsBarHtml(p, st, 'cw-refresh')}
    <div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml(p, st)}</div><div class="gp-main">${openHtml(p, st)}</div></div></div>`;
}
