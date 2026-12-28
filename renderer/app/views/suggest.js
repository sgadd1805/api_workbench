// The card with the tests that Claude suggests, below a response's status (actions/suggest.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, S, kindOf } from '../store.js';
import { chatOn, modelName } from '../chats.js';
import { suggestOf, testCode } from '../suggest.js';
import { btn, plural } from './gitpage.js';

export function suggestButton(res) {
  if (!chatOn() || !S.req || res.error || res.captured || !['http', 'graphql'].includes(kindOf(S.req))) return '';
  return `<button class="btn-ghost small" data-action="tests-suggest" title="Claude suggests checks for this response, to run after each send">Suggest tests</button>`;
}
export function suggestHtml(res) {
  const s = chatOn() && suggestOf(res); if (!s?.shown) return '';
  const foot = (link) => `<div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>Private AWS connection, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span>${link ? `<button class="link-btn" data-action="tests-sent">${s.view === 'sent' ? 'Back' : 'See what\'s sent'}</button>` : ''}</div></div>`;
  const card = (title, inner, link = !!s.sent) => `<section class="ai-card st-card" aria-label="Suggested tests"><div class="ai-log"><div class="ai-row">${icon('chat', { size: 16 })}<b class="grow">${title}</b>${s.state === 'asking' ? btn('tests-stop', 'Stop') : `<button class="btn-ghost small" data-action="tests-close" title="Close" aria-label="Close">${icon('close')}</button>`}</div>${inner}</div>${foot(link)}</section>`;
  if (s.view === 'sent') return card('What Claude was sent', `<p class="hint">Known credentials were taken out before sending.</p><pre>${esc(s.sent)}</pre>`);
  if (s.state === 'asking') return card('Tests worth keeping', '<div class="hint" role="status">Claude is looking at this response…</div>');
  if (s.state === 'failed') return card('No tests were suggested', `<div>${esc(s.problem.text)}${/[.!?]$/.test(s.problem.text) ? '' : '.'}${s.problem.kind === 'unreachable' ? ' Check that your VPN is connected, then try again.' : ''}${s.problem.unsent ? ' Nothing was sent.' : ''}</div><div class="ai-row">${btn('tests-again', 'Try again', '', { cls: 'btn-primary' })}${s.problem.kind === 'stopped' ? '' : btn('chat-setup', 'Chat settings')}</div>`);
  const on = s.tests.filter((t) => t.on), post = S.req.scripts.post;
  const rows = s.tests.map((t, i) => `<label class="st-test"><input type="checkbox" data-test="${i}" ${t.on ? 'checked' : ''} ${s.added !== null ? 'disabled' : ''}/><span>${esc(t.title)}<span class="hint">${esc(t.why)}</span>${t.fails ? '<span class="warn-text">Fails on this response</span>' : ''}</span></label>`).join('');
  const more = s.more.length ? `<div><div class="hint">Also worth a request of its own</div><div class="ai-row">${s.more.map((m, i) => btn('tests-more', esc(m.title), 'Claude describes it as a new request; you send it', { data: `data-i="${i}"` })).join('')}</div></div>` : '';
  const act = s.added !== null ? `<span class="assert-pass">✓ ${s.added ? `Added ${plural(s.added, 'test')}. They run after each send.` : 'These tests were there already.'}</span>${btn('tests-show', 'Show the script')}`
    : `${btn('tests-add', on.length ? `Add ${plural(on.length, 'test')}` : 'Add tests', '', { cls: 'btn-primary', off: !on.length })}${btn('tests-code', s.code ? 'Hide the code' : 'Show the code')}`;
  return card('Tests worth keeping', s.tests.length ? `${rows}${more}${s.code && s.added === null ? `<pre>${esc(on.map((t) => testCode(t, post)).join('\n') || 'Tick a test to see its code.')}</pre>` : ''}<div class="ai-row">${act}</div>` : `<div>Claude found nothing worth adding.</div>${more}`);
}
