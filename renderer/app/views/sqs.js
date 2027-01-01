// SQS queues page (S.page === 'sqs'): queues with their numbers on the left; the open one on the right, with its messages when it's a dead-letter queue.
import { esc } from '../../shared/html.js';
import { currentPlace, GENERAL } from '../store.js';
import { awsState, lastedText, prettyText } from '../aws.js';
import { awsBarHtml, signInHtml } from './aws.js';
import { btn, when } from './gitpage.js';

const chip = (n, bad) => (n == null ? '' : `<span class="gl-chip${bad && n ? ' gl-failed' : ''}" title="Messages waiting">${n.toLocaleString()}</span>`);
const isOpen = (o, q) => !!o && (o.queue === q.url || o.queue === q.name || o.item?.url === q.url);
function rowHtml(q, l, dead) {
  const hint = [dead && 'dead-letter queue', q.working && `${q.working.toLocaleString()} being worked on`].filter(Boolean).join(', ');
  return `<button class="gl-row${isOpen(l.open, q) ? ' active' : ''}" data-action="sqs-open" data-id="${esc(q.url || q.name)}" title="${esc(q.name)}"><span class="grow"><span class="gl-title">${esc(q.name)}</span>${hint ? `<span class="hint">${hint}</span>` : ''}</span>${chip(q.waiting, dead)}</button>`;
}
function listHtml(p, st) {
  const l = st.sqs, found = l.queues || [], dead = new Set(found.map((q) => q.failedTo).filter(Boolean)), rows = (list) => list.map((q) => rowHtml(q, l, dead.has(q.name))).join('');
  const kept = p.aws.sqsQueues.map((name) => found.find((q) => q.name === name) || { name }), named = l.find && !found.some((q) => q.name === l.find);
  return `<div class="gl-narrow"><input type="text" id="sqs-find" value="${esc(l.typed['sqs-find'] ?? l.find)}" placeholder="Queue names that begin with…" title="Capitals matter" aria-label="Queue names that begin with" spellcheck="false"/></div>
    <div class="gp-scroll" data-scroll="sqs-list">${kept.length ? `<div class="side-list-title">${p.id === GENERAL ? 'Kept' : 'Kept in this project'}</div>${rows(kept)}<div class="side-list-title">All queues</div>` : ''}
      ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p><p class="hint gp-pad">You can still open a queue: type its full name above.</p>` : ''}${l.problem ? `<p class="hint gp-pad">Some numbers couldn't be read. ${esc(l.problem)}</p>` : ''}
      ${rows(found)}${l.loading ? '<p class="hint gp-pad">Reading…</p>' : `${l.queues && !found.length ? `<p class="hint gp-pad">${l.find ? 'No queues that begin with this.' : `No queues in ${esc(st.me.region)}.`}</p>` : ''}${l.next ? `<div class="gp-pad">${btn('sqs-more', 'Show more')}</div>` : ''}${named && (l.error || !found.length) ? `<button class="gl-row" data-action="sqs-open" data-id="${esc(l.find)}"><span class="grow"><span class="gl-title">${esc(l.find)}</span><span class="hint">Open this name</span></span></button>` : ''}`}</div>`;
}

const fact = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
const card = (v, what, title = '') => `<div class="sqs-card" ${title ? `title="${esc(title)}"` : ''}><b>${v}</b><span class="hint">${what}</span></div>`;
const queueLink = (id, name) => `<button class="link-btn" data-action="sqs-open" data-id="${esc(id)}">${esc(name)}</button>`;
function whyNot(q) {
  if (q.failedTo) return `Not shown for this queue. SQS has no way to only look: each look counts as one of a message's ${q.failedTo.after || ''} tries, so looking could push a message into the dead-letter queue.`;
  if (!q.sources) return 'Not shown. Messages are only shown for dead-letter queues, and your AWS role isn\'t allowed to ask whether this is one. It needs sqs:ListDeadLetterSourceQueues.';
  return 'Not shown for this queue. SQS has no way to only look: a look hides messages for a moment from whoever is working on them. Only messages in dead-letter queues are shown.';
}
function messageHtml(m) {
  const about = [m.sent && `Sent ${when(m.sent)}`, m.first && `first received ${when(m.first)}`, m.from && `from ${m.from}`, m.group && `group ${m.group}`].filter(Boolean).join(', ');
  return `<div class="sqs-message"><pre class="gl-log" data-scroll="sqs-message" tabindex="0">${esc(prettyText(m.body))}</pre><div class="gp-pad"><div class="hint">${esc(about)}</div><div class="hint mono">${esc(m.id)}</div>${m.attributes.length ? `<table class="gl-facts"><tbody>${m.attributes.map(([k, v]) => fact(esc(k), `<span class="mono">${esc(v) || ' '}</span>`)).join('')}</tbody></table>` : ''}</div></div>`;
}
function messagesHtml(o) {
  const q = o.item, list = o.messages, m = list?.find((x) => x.id === o.message);
  if (!q.canLook) return `<div class="gp-pad sqs-why"><h4 class="section-title">Messages</h4><p>${whyNot(q)}</p></div>`;
  const said = o.looking ? 'Asking AWS…' : !list ? 'A look adds 1 to each message\'s receive count.' : `${list.length.toLocaleString()} of about ${Math.max(o.about, list.length).toLocaleString()}, looked at ${when(o.lookedAt)}. Each look adds 1 to their receive count.`;
  return `<div class="gp-bar sqs-messages"><b>Messages</b><span class="hint grow" role="status">${said}</span>${btn('sqs-look', list ? 'Look again…' : 'Look at them…', '', { off: o.looking, cls: list ? 'btn-ghost' : 'btn-primary' })}${list?.length ? btn('sqs-save', 'Save…', 'Save these messages to a file') : ''}</div>
    ${o.lookError ? `<p class="error-text gp-pad">${esc(o.lookError)}</p>` : ''}${!list ? '' : !list.length ? '<p class="hint gp-pad">AWS gave no messages. Someone else may have them right now, or there are none.</p>'
    : `<div class="gp-scroll s3-half" data-scroll="sqs-messages">${list.map((x) => `<button class="gl-row${x === m ? ' active' : ''}" data-action="sqs-message" data-id="${esc(x.id)}"><span class="hint s3-when">${esc(when(x.sent))}</span><span class="grow gl-title mono">${esc(x.body.slice(0, 300).replace(/\s+/g, ' '))}</span><span class="hint">received ${x.times === 1 ? 'once' : `${x.times} times`}</span></button>`).join('')}</div>${m ? messageHtml(m) : ''}`}`;
}
function openHtml(p, st) {
  const o = st.sqs.open; if (!o) return '<p class="hint gp-pad">Choose a queue from the list.</p>';
  if (!o.item) return o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : '<p class="hint gp-pad">Reading…</p>';
  const q = o.item, kept = p.aws.sqsQueues.includes(q.name), age = o.age === undefined ? '…' : o.age === null || (!o.age && q.waiting) ? 'Not known' : q.waiting ? lastedText(o.age) : 'None';
  return `<div class="gp-bar"><b class="grow gl-head">${esc(q.name)}</b>${q.sources?.length ? '<span class="gl-chip gl-failed">dead-letter queue</span>' : ''}<span class="hint">Read again every 10 seconds</span>${btn('sqs-keep', kept ? '★ Kept' : '☆ Keep in the list', kept ? 'Take it off the list' : `Always show it at the top${p.id === GENERAL ? '' : ' for this project'}`)}</div>
    ${o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : ''}
    <div class="aws-facts sqs-facts" data-scroll="sqs-facts"><div class="sqs-cards">${card(q.waiting.toLocaleString(), 'waiting')}${card(q.working.toLocaleString(), 'being worked on')}${card(q.delayed.toLocaleString(), 'delayed')}${card(age, 'oldest message waiting', o.ageError || 'From CloudWatch, which has it to the minute. It has no number for a queue that was idle for a while.')}</div>
    <table class="gl-facts"><tbody>${fact('Failed messages go to', q.failedTo ? `${queueLink(q.failedTo.arn, q.failedTo.name)} after ${q.failedTo.after} ${q.failedTo.after === 1 ? 'try' : 'tries'}` : '')}${fact('Gets failed messages of', (q.sources || []).map((x) => queueLink(x.url, x.name)).join(', '))}
    ${fact('Hidden while worked on', lastedText(q.hide))}${fact('Kept for', lastedText(q.keep))}${fact('Delayed by', q.delay ? lastedText(q.delay) : '')}${fact('Type', q.fifo ? 'FIFO' : 'Standard')}${fact('Address', `<span class="mono">${esc(q.url)}</span>`)}</tbody></table></div>${messagesHtml(o)}`;
}

export function sqsPageHtml() {
  const p = currentPlace(), st = awsState(p.id);
  if (!st.me) return '<p class="hint gp-pad">Reading…</p>';
  if (!st.me.ready) return `<div class="page-head"><h3>SQS queues</h3></div>${signInHtml(st, 'see your SQS queues and how many messages wait in them.', 'Looking at the messages of a dead-letter queue adds 1 to their receive count, and the app asks you first.')}`;
  return `<div class="gp-wrap aws-page">${awsBarHtml(p, st, 'sqs-refresh')}
    <div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml(p, st)}</div><div class="gp-main store-main" data-scroll="sqs-main">${openHtml(p, st)}</div></div></div>`;
}
