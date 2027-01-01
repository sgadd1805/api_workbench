// AWS Batch page (S.page === 'aws'): the jobs of a queue on the left, the open one with its log on the right.
import { esc } from '../../shared/html.js';
import { currentPlace } from '../store.js';
import { awsState, showsLocal, linkS3, SHOW, STYLE, isOver, jobWord, logText } from '../aws.js';
import { took } from '../gitlab.js';
import { scrollButtons } from '../autoscroll.js';
import { btn, when } from './gitpage.js';
import { findCauseHtml } from './jobcause.js';
import { buildHtml } from './jobbuild.js';

const SIGN = { SUCCEEDED: '✓', FAILED: '✕', RUNNING: '●', STARTING: '●' };
const badge = (s) => `<span class="gl-st gl-${STYLE[s] || 'waiting'}" title="${esc(jobWord(s))}">${SIGN[s] || '○'}</span>`;
const chip = (s) => `<span class="gl-chip gl-${STYLE[s] || 'waiting'}">${SIGN[s] || '○'} ${esc(jobWord(s))}</span>`;
const lasted = (j) => (j.started ? took(((j.stopped || Date.now()) - j.started) / 1000) : '');

function whoHtml(p, me, otherwise) {
  if (showsLocal(p.id)) return `<b>Local AWS</b> <span class="hint">the stand-in on this computer, ${esc(me.region)}</span>`;
  const a = p.aws, how = a.source === 'profile' ? `profile ${a.profile}` : a.source === 'env' ? 'environment variables' : 'pasted credentials';
  return `<b>${me.who?.name && otherwise === 'Signed in' ? `${esc(me.who.name)}${me.who.account ? ` <span class="hint">in ${esc(me.who.account)}</span>` : ''}` : otherwise}</b> <span class="hint">${esc(how)}, ${esc(me.region || 'no region')}${me.expires ? `, until ${esc(when(me.expires))}` : ''}</span>`;
}
const profileRow = (st, x) => `<button class="gl-row" data-action="aws-use-profile" data-id="${esc(x.name)}" ${st.busy ? 'disabled' : ''}><span class="grow"><span class="gl-title">${esc(x.name)}</span><span class="hint">${esc([x.region || 'asks for the region', x.sso && 'single sign-on'].filter(Boolean).join(', '))}</span></span><span class="link-btn">Use</span></button>`;
// what: what signing in is for. but: the exception to only reading
export function signInHtml(st, what, but = '') {
  const me = st.me, p = currentPlace();
  if (showsLocal(p.id)) return `<div class="gp-pad aws-sign-in"><p>Local AWS isn't running, so there is nothing to show from it.</p><p>${btn('open-localaws', 'Open Local AWS', '', { cls: 'btn-primary' })} ${btn('aws-local-off', 'Back to AWS')}</p></div>`;
  return `<div class="gp-pad aws-sign-in">${me.expired ? '<p class="warn-text">⚠ Your AWS credentials have expired. Get new ones and paste them.</p>' : ''}
  <p>Sign in to ${what}</p>${st.busy ? `<p class="hint" role="status">${esc(st.busy)}</p>` : ''}${st.signInError ? `<p class="error-text">${esc(st.signInError)}</p>` : ''}
  ${me.profiles.length ? `<h4 class="section-title">Profiles on this computer</h4><div class="aws-profiles">${me.profiles.map((x) => profileRow(st, x)).join('')}</div><p class="hint">From ${esc(me.files)} and the credentials file next to it.</p>` : `<p class="hint">No AWS profiles were found in ${esc(me.files)}.</p>`}
  <p>${btn('aws-sign-in', me.expired ? 'Paste new credentials…' : 'Other ways to sign in…', 'Paste temporary credentials, or use environment variables', { cls: me.profiles.length ? 'btn-ghost' : 'btn-primary' })} ${btn('aws-files', 'My AWS files are in another folder…')}${p.localAws ? ` ${btn('aws-local', 'Show Local AWS', 'The stand-in on this computer: no sign-in is needed')}` : ''}</p>
  <p class="hint">The app only reads: it can't change anything in your AWS account. ${but ? `${but} ` : ''}It contacts AWS only for these pages, and for alerts you add.</p></div>`;
}
// The bar above each page. refresh: the action that reads the page again
export const awsBarHtml = (p, st, refresh) => `<div class="gp-bar"><span class="grow gp-path">${whoHtml(p, st.me, st.sso ? 'Not signed in' : 'Signed in')}</span>${st.busy ? `<span class="hint" role="status">${esc(st.busy)}</span>` : st.sso ? btn('aws-sso', 'Sign in with single sign-on', 'Opens your browser', { cls: 'btn-primary' }) : ''}${btn(refresh, '↻', 'Read again')}${showsLocal(p.id) ? btn('aws-local-off', 'Back to AWS') : btn('aws-sign-in', 'Change…', 'Other profile, credentials or region')}${p.aws.source === 'pasted' && !showsLocal(p.id) ? btn('aws-sign-out', 'Sign out', 'Forget the credentials now') : ''}</div>${st.signInError ? `<p class="error-text gp-pad">${esc(st.signInError)}</p>` : ''}`;

const rowHtml = (j, o, part) => `<button class="gl-row${o?.id === j.id ? ' active' : ''}" data-action="aws-open" data-id="${esc(j.id)}" ${part ? `data-back="${esc(part)}"` : ''} title="${esc(j.why || j.name)}">${badge(j.status)}<span class="grow"><span class="gl-title">${part ? `#${j.index ?? '?'}` : esc(j.name)}${j.children && !part ? ` <span class="hint">${j.children} jobs</span>` : ''}</span><span class="hint">${esc(when(j.created))}${j.started ? `, ${lasted(j)}` : ''}${j.exitCode ? `, exit code ${j.exitCode}` : ''}</span></span></button>`;
function listHtml(p, st) {
  const l = st.list, a = p.aws;
  return `<div class="gl-narrow"><input type="text" id="aws-queue" list="aws-queues" value="${esc(a.queue)}" placeholder="Job queue" aria-label="Job queue" spellcheck="false"/><datalist id="aws-queues">${(st.queues || []).map((q) => `<option value="${esc(q.name)}">${q.enabled ? '' : 'disabled'}</option>`).join('')}</datalist>
      <input type="text" id="aws-jobName" value="${esc(a.jobName)}" placeholder="Job names that begin with…" aria-label="Job name" spellcheck="false"/>
      <select id="aws-show" aria-label="Show">${SHOW.map(([v, t]) => `<option value="${v}" ${v === st.show ? 'selected' : ''}>${t}</option>`).join('')}</select>${a.queue ? btn('watch-new', 'Tell me when one fails…', 'Add an alert for this queue', { data: `data-kind="batch" data-queue="${esc(a.queue)}" data-name="${esc(a.jobName)}"` }) : ''}</div>
    <div class="gp-scroll" data-scroll="aws-list">${st.queuesError ? `<p class="hint gp-pad">The queues couldn't be listed, so type the queue's name. ${esc(st.queuesError)}</p>` : ''}${!a.queue ? '<p class="hint gp-pad">Choose a job queue.</p>' : ''}
      ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : ''}${(l.items || []).map((j) => rowHtml(j, st.open)).join('')}
      ${l.loading ? '<p class="hint gp-pad">Reading…</p>' : l.next ? `<div class="gp-pad">${l.items?.length ? '' : '<p class="hint">None so far.</p>'}${btn('aws-more', 'Show more')}</div>` : l.items && !l.items.length && !l.error ? '<p class="hint gp-pad">No jobs.</p>' : ''}</div>`;
}

const fact = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
const pairs = (list) => list.map(([k, v]) => `<div class="mono">${esc(k)}=${linkS3(esc(v))}</div>`).join('');
function factsHtml(j) {
  const more = [fact('Command', j.command.map((c) => `<div class="mono">${linkS3(esc(c))}</div>`).join('')), fact('Parameters', pairs(j.parameters)), fact('Environment', pairs(j.environment)), fact('Image', j.images.map(esc).join('<br/>')), fact('Job id', `<span class="mono">${esc(j.id)}</span>`), fact('Waits for', j.dependsOn.map((d) => `<button class="link-btn mono" data-action="aws-open" data-id="${esc(d)}">${esc(d)}</button>`).join('<br/>'))].join('');
  return `<table class="gl-facts"><tbody>${fact('Reason', esc([j.why, j.reason].filter((x, i, a) => x && a.indexOf(x) === i).join('. ')))}${fact('Exit code', j.exitCode == null ? '' : String(j.exitCode))}
    ${fact('Created', j.created ? esc(when(j.created)) : '')}${fact('Ran', j.started ? `${esc(when(j.started))}${j.stopped ? ` to ${esc(when(j.stopped))}` : ''} (${lasted(j)})` : '')}${fact('Attempts', j.attempts > 1 || j.tries > 1 ? `${j.attempts}${j.tries ? ` of ${j.tries}` : ''}` : '')}${fact('Definition', esc(j.definition))}</tbody></table>
    <details class="aws-more" data-key="aws-more"><summary class="hint">Command, environment and more</summary><table class="gl-facts"><tbody>${more}</tbody></table></details>`;
}
function childrenHtml(o) {
  const c = o.children, what = o.item.kind === 'nodes' ? 'nodes' : 'jobs'; if (!c) return `<p class="hint gp-pad">Reading its ${what}…</p>`; if (c.error) return `<p class="error-text gp-pad">${esc(c.error)}</p>`;
  return `<div class="gp-scroll" data-scroll="aws-children">${c.jobs.map((j) => rowHtml(j, o, o.id)).join('') || '<p class="hint gp-pad">None yet.</p>'}${c.more ? '<p class="hint gp-pad">There are more than are shown here.</p>' : ''}</div>`;
}
function logHtml(o) {
  const j = o.item, l = o.log;
  if (!j.logs.length) return `<p class="hint gp-pad">${j.driver ? `This job sends its log to ${esc(j.driver)}, not to CloudWatch.` : j.eks ? 'Jobs on Kubernetes (EKS) don\'t name their log, so it can\'t be opened here.' : isOver(j.status) ? 'This job has no log: it never started a container.' : 'No log yet: it begins when the job runs.'}</p>`;
  const pick = j.logs.length > 1 ? `<select id="aws-log" aria-label="Log">${j.logs.map((x) => `<option value="${esc(x.stream)}" ${x.stream === l?.stream ? 'selected' : ''}>${esc(x.label)}${x.exitCode == null ? '' : `, exit code ${x.exitCode}`}</option>`).join('')}</select>` : '<b>Log</b>';
  const bar = `<div class="gp-bar">${pick}<span class="grow hint gp-path" title="${esc(l ? `${l.group} ${l.stream}` : '')}">${l?.lines ? `${l.lines.length.toLocaleString()} lines` : ''}</span>${l?.lines ? `${l.older ? btn('aws-older', l.loading ? 'Reading…' : 'Read earlier lines', '', { off: l.loading }) : ''}${btn('aws-times', o.times ? 'Hide times' : 'Show times', 'When CloudWatch got each line')}${scrollButtons('aws-log')}${btn('aws-log-end', 'To the end')}${btn('aws-save', 'Save…', 'Save the lines shown here to a file')}` : ''}</div>`;
  return bar + (l?.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : '') + (!l?.lines ? (l?.error ? '' : '<p class="hint gp-pad">Reading…</p>') : `<pre id="aws-log-text" class="gl-log" data-scroll="aws-log" tabindex="0">${l.older ? '<span class="hint">There are earlier lines.</span>\n' : ''}${esc(logText(l.lines, o.times)) || '<span class="hint">The log is empty.</span>'}</pre>`);
}
function openHtml(p, st) {
  const o = st.open; if (!o) return '<p class="hint gp-pad">Choose a job from the list.</p>';
  const back = o.back ? btn('aws-open', '← All of them', 'Back to the job this one is part of', { data: `data-id="${esc(o.back)}"` }) : '';
  if (!o.item) return o.error ? `${back && `<div class="gp-bar">${back}</div>`}<p class="error-text gp-pad">${esc(o.error)}</p>` : '<p class="hint gp-pad">Reading…</p>';
  const j = o.item;
  return `<div class="gp-bar">${back}<b class="grow gl-head">${esc(j.name)}${j.index == null ? '' : ` #${j.index}`}</b>${chip(j.status)}${isOver(j.status) ? '' : '<span class="hint">Read again every 10 seconds</span>'}${o.back ? '' : btn('watch-new', 'Alert…', 'Tell me when a job with this name fails', { data: `data-kind="batch" data-queue="${esc(j.queue)}" data-name="${esc(j.name)}"` })}</div>
    ${o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : ''}<div class="aws-facts" data-scroll="aws-facts">${factsHtml(j)}${buildHtml(p, o)}${findCauseHtml(j)}</div><div class="gl-log-box">${j.kind ? childrenHtml(o) : logHtml(o)}</div>`;
}

export function awsPageHtml() {
  const p = currentPlace(), st = awsState(p.id), me = st.me;
  if (!me) return '<p class="hint gp-pad">Reading…</p>';
  if (!me.ready) return `<div class="page-head"><h3>AWS Batch</h3></div>${signInHtml(st, 'see your AWS Batch jobs and read their logs.')}`;
  return `<div class="gp-wrap aws-page">${awsBarHtml(p, st, 'aws-refresh')}
    <div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml(p, st)}</div><div class="gp-main">${openHtml(p, st)}</div></div></div>`;
}
