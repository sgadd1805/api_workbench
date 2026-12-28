// The page where a request is described in words (S.page === 'compose'; actions/compose.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { STATUS_TEXT } from '../../shared/statustext.js';
import { DB, currentPlace, activeEnv } from '../store.js';
import { chatOn, modelName } from '../chats.js';
import { aroundText, composeOf, specMetas, specText, specsHere } from '../compose.js';
import { responseFor } from '../openapi/validate.js';
import { specAnalysis, specLoadError } from '../openapi/registry.js';
import { btn } from './gitpage.js';

const withVars = (s) => esc(s).replace(/\{\{[^{}]+\}\}/g, '<span class="cp-var">$&</span>');
const line = (kind, text) => `<li class="cp-${kind}">${icon({ good: 'check', warn: 'warning', bad: 'close' }[kind])}<span>${text}</span></li>`;
const names = (list) => list.map((n) => `<code>{{${esc(n)}}}</code>`).join(', ');

function madeHtml(c) {
  const { fields: f, checks, specTitle } = c.made, b = f.body, env = activeEnv(currentPlace()), e = c.expect;
  const known = e && f.spec && responseFor(specAnalysis(f.spec.specId)?.byKey.get(f.spec.opKey) || { responses: {} }, e.status);
  const lines = [
    checks.op ? (checks.errors.length ? checks.errors.map((x) => line('bad', `Doesn't match the spec: ${esc(x)}`)).join('') : line('good', `Matches the spec${specTitle ? `, ${esc(specTitle)}` : ''}`)) : line('warn', specsHere().length ? 'This isn\'t in the API spec, so it couldn\'t be checked' : 'There is no API spec here to check it against'),
    e ? line('good', `Expect ${e.status}${STATUS_TEXT[e.status] ? ` ${STATUS_TEXT[e.status]}` : ''}${e.why ? `: ${esc(e.why)}` : ''}${f.spec && !known ? ' <span class="hint">The spec doesn\'t list this status.</span>' : ''}`) : '',
    checks.missing.length ? line('warn', `${names(checks.missing)} ${checks.missing.length > 1 ? 'have' : 'has'} no value in ${env ? esc(env.name) : 'an environment'} yet`) : '',
    ...[...checks.warnings, ...c.warnings].map((x) => line('warn', esc(x))),
  ];
  const rows = b.form?.length ? b.form.map((x) => `${x.k}: ${x.file ? '(a file you choose)' : x.v}`).join('\n') : b.text;
  return `<div class="cp-url"><span class="method-tag m-${esc(f.method)}">${esc(f.method)}</span><code>${withVars(f.url)}</code></div>
    ${f.headers.length ? `<pre aria-label="Headers">${withVars(f.headers.map((h) => `${h.k}: ${h.v}`).join('\n'))}</pre>` : ''}${rows ? `<pre class="cp-body" aria-label="Body">${withVars(rows)}</pre>` : ''}
    <ul class="cp-checks">${lines.join('')}</ul>
    <div class="ai-row">${btn('compose-open', 'Open as a request', '', { cls: 'btn-primary' })}${e ? btn('compose-test', c.test ? `${icon('check')} With a test for the ${e.status}` : `Add a test for the ${e.status}`, 'The request then checks its status after each send') : ''}</div>
    <p class="hint">Nothing is sent until you press Send.</p>`;
}

export function composePageHtml() {
  if (!chatOn()) return `<div class="gp-wrap"><div class="gp-empty"><p>Describe a request in words, and Claude writes it from your API spec.</p>${btn('chat-setup', 'Set up Claude chat', '', { cls: 'btn-primary' })}</div></div>`;
  const c = composeOf(), on = c.state === 'asking', p = currentPlace(), specs = specsHere(), broken = specMetas().filter((m) => specLoadError(m.id));
  const card = (inner) => `<section class="ai-card cp-card" aria-label="Claude's request"><div class="ai-log">${inner}</div></section>`;
  const head = (q) => `<div class="ai-row">${icon('chat', { size: 16 })}<b class="grow">${esc(q)}</b></div>`;
  let body;
  if (c.view === 'sent') body = card(`<h4>What Claude is sent</h4><p class="hint">Your question, the request before it, and this. If the request doesn't fit the spec, what is wrong with it too. Known credentials are taken out before sending. The values of variables aren't sent.</p><pre>${esc(`${specText(specs, c.draft || c.question) || 'There is no API spec here.'}\n\n${aroundText(p, specs)}`)}</pre>`);
  else if (on) body = card(`${head(c.asking)}<div class="hint" role="status">Claude is writing the request…</div>`);
  else if (c.state === 'failed') body = card(`<div class="ai-row">${icon('warning', { size: 16 })}<b>Claude didn't write a request</b></div><div>${esc(c.problem.text)}${/[.!?]$/.test(c.problem.text) ? '' : '.'}${c.problem.kind === 'unreachable' ? ' Check that your VPN is connected, then try again.' : ''}${c.problem.unsent ? ' Nothing was sent.' : ''}</div><div class="ai-row">${btn('compose-send', 'Try again', '', { cls: 'btn-primary' })}${btn('chat-setup', 'Chat settings')}</div>`);
  else if (c.state === 'done') body = card(`${head(c.question)}<div>${esc(c.text || (c.made ? '' : 'Claude found no request for that.'))}</div>${c.made ? madeHtml(c) : ''}`);
  else body = `<div class="cp-start"><h3>Describe a request</h3><p>For example: <i>create an order for customer 88 with two items</i>.</p><p class="hint">${specs.length ? `Claude writes it from ${specs.length > 1 ? `the ${specs.length} API specs here` : 'the API spec here'}.` : `There is no API spec here yet, so Claude goes by your words and the project's other requests. <button class="link-btn" data-action="open-specs">Add a spec</button>`}</p></div>`;
  return `<div class="gp-wrap ai-wrap cp-page"><div class="ai-card ai-page"><div class="ai-log">${broken.map((m) => `<p class="warn-text">${esc(m.name || 'A spec')} couldn't be read: ${esc(specLoadError(m.id))}</p>`).join('')}${body}</div>
    <div class="ai-foot"><div class="ai-box"><textarea id="compose-text" rows="1" placeholder="${c.made ? 'Describe another request, or change this one…' : 'Describe a request…'}" aria-label="Describe a request" ${on ? 'disabled' : ''}>${esc(c.draft)}</textarea>
      ${on ? `<button class="ai-send" data-action="compose-stop" title="Stop" aria-label="Stop">${icon('stop')}</button>` : `<button class="ai-send" data-action="compose-send" title="Ask (Enter)" aria-label="Ask">${icon('send')}</button>`}</div>
      <div class="ai-lock">${icon('lock')}<span>Private AWS connection, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="compose-sent">${c.view === 'sent' ? 'Back' : 'See what\'s sent'}</button></div></div></div></div>`;
}
