// AWS Batch page (S.page === 'aws'): the jobs of a queue on the left, the open one with its log on the right.
import { esc } from '../../shared/html.js';
import { currentProject } from '../store.js';
import { awsState, SHOW, STYLE, isOver, jobWord, logText } from '../aws.js';
import { took } from '../gitlab.js';
import { scrollButtons } from '../autoscroll.js';
import { btn, when } from './gitpage.js';

const SIGN = { SUCCEEDED: '✓', FAILED: '✕', RUNNING: '●', STARTING: '●' };
const badge = (s) => `<span class="gl-st gl-${STYLE[s] || 'waiting'}" title="${esc(jobWord(s))}">${SIGN[s] || '○'}</span>`;
const chip = (s) => `<span class="gl-chip gl-${STYLE[s] || 'waiting'}">${SIGN[s] || '○'} ${esc(jobWord(s))}</span>`;
const lasted = (j) => (j.started ? took(((j.stopped || Date.now()) - j.started) / 1000) : '');

function whoHtml(p, me) {
  const a = p.aws, how = a.source === 'profile' ? `profile ${a.profile}` : a.source === 'env' ? 'environment variables' : 'pasted credentials';
  return `<b>${me.who?.name ? `${esc(me.who.name)}${me.who.account ? ` <span class="hint">in ${esc(me.who.account)}</span>` : ''}` : 'Signed in'}</b> <span class="hint">${esc(how)}, ${esc(me.region || 'no region')}${me.expires ? `, until ${esc(when(me.expires))}` : ''}</span>`;
}
const signInHtml = (me) => `<div class="gp-pad aws-sign-in">${me.expired ? '<p class="warn-text">⚠ Your AWS credentials have expired. Get new ones and paste them.</p>' : ''}
  <p>Sign in to see your AWS Batch jobs and read their logs.</p>
  <p class="hint">Paste temporary credentials (access key, secret key and session token), or use an AWS profile. The app only reads: it can't submit, change or cancel a job.</p>
  ${btn('aws-sign-in', me.expired ? 'Paste new credentials…' : 'Sign in…', '', { cls: 'btn-primary' })}</div>`;

const rowHtml = (j, o, part) => `<button class="gl-row${o?.id === j.id ? ' active' : ''}" data-action="aws-open" data-id="${esc(j.id)}" ${part ? `data-back="${esc(part)}"` : ''} title="${esc(j.why || j.name)}">${badge(j.status)}<span class="grow"><span class="gl-title">${part ? `#${j.index ?? '?'}` : esc(j.name)}${j.children && !part ? ` <span class="hint">${j.children} jobs</span>` : ''}</span><span class="hint">${esc(when(j.created))}${j.started ? `, ${lasted(j)}` : ''}${j.exitCode ? `, exit code ${j.exitCode}` : ''}</span></span></button>`;
function listHtml(p, st) {
  const l = st.list, a = p.aws;
  return `<div class="gl-narrow"><input type="text" id="aws-queue" list="aws-queues" value="${esc(a.queue)}" placeholder="Job queue" aria-label="Job queue" spellcheck="false"/><datalist id="aws-queues">${(st.queues || []).map((q) => `<option value="${esc(q.name)}">${q.enabled ? '' : 'disabled'}</option>`).join('')}</datalist>
      <input type="text" id="aws-jobName" value="${esc(a.jobName)}" placeholder="Job names that begin with…" aria-label="Job name" spellcheck="false"/>
      <select id="aws-show" aria-label="Show">${SHOW.map(([v, t]) => `<option value="${v}" ${v === st.show ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="gp-scroll" data-scroll="aws-list">${st.queuesError ? `<p class="hint gp-pad">The queues couldn't be listed, so type the queue's name. ${esc(st.queuesError)}</p>` : ''}${!a.queue ? '<p class="hint gp-pad">Choose a job queue.</p>' : ''}
      ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : ''}${(l.items || []).map((j) => rowHtml(j, st.open)).join('')}
      ${l.loading ? '<p class="hint gp-pad">Reading…</p>' : l.next ? `<div class="gp-pad">${l.items?.length ? '' : '<p class="hint">None so far.</p>'}${btn('aws-more', 'Show more')}</div>` : l.items && !l.items.length && !l.error ? '<p class="hint gp-pad">No jobs.</p>' : ''}</div>`;
}

const fact = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
const pairs = (list) => list.map(([k, v]) => `<div class="mono">${esc(k)}=${esc(v)}</div>`).join('');
function factsHtml(j) {
  const more = [fact('Command', j.command.map((c) => `<div class="mono">${esc(c)}</div>`).join('')), fact('Parameters', pairs(j.parameters)), fact('Environment', pairs(j.environment)), fact('Image', j.images.map(esc).join('<br/>')), fact('Job id', `<span class="mono">${esc(j.id)}</span>`), fact('Waits for', j.dependsOn.map((d) => `<button class="link-btn mono" data-action="aws-open" data-id="${esc(d)}">${esc(d)}</button>`).join('<br/>'))].join('');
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
function openHtml(st) {
  const o = st.open; if (!o) return '<p class="hint gp-pad">Choose a job from the list.</p>';
  const back = o.back ? btn('aws-open', '← All of them', 'Back to the job this one is part of', { data: `data-id="${esc(o.back)}"` }) : '';
  if (!o.item) return o.error ? `${back && `<div class="gp-bar">${back}</div>`}<p class="error-text gp-pad">${esc(o.error)}</p>` : '<p class="hint gp-pad">Reading…</p>';
  const j = o.item;
  return `<div class="gp-bar">${back}<b class="grow gl-head">${esc(j.name)}${j.index == null ? '' : ` #${j.index}`}</b>${chip(j.status)}${isOver(j.status) ? '' : '<span class="hint">Read again every 10 seconds</span>'}</div>
    ${o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : ''}<div class="aws-facts" data-scroll="aws-facts">${factsHtml(j)}</div><div class="gl-log-box">${j.kind ? childrenHtml(o) : logHtml(o)}</div>`;
}

export function awsPageHtml() {
  const p = currentProject(); if (!p) return '<div class="content-pad"><p class="hint">Create or select a project first.</p></div>';
  const st = awsState(p.id), me = st.me;
  if (!me) return '<p class="hint gp-pad">Reading…</p>';
  if (!me.ready) return `<div class="page-head"><h3>AWS Batch</h3></div>${signInHtml(me)}`;
  return `<div class="gp-wrap aws-page"><div class="gp-bar"><span class="grow gp-path">${whoHtml(p, me)}</span>${btn('aws-refresh', '↻', 'Read again')}${btn('aws-sign-in', 'Change…', 'Other credentials, profile or region')}${p.aws.source === 'pasted' ? btn('aws-sign-out', 'Sign out', 'Forget the credentials now') : ''}</div>
    <div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml(p, st)}</div><div class="gp-main">${openHtml(st)}</div></div></div>`;
}
