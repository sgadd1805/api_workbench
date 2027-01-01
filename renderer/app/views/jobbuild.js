// The card on the AWS Batch page that says which GitLab build a run used and what changed since the last good run (actions/jobbuild.js reads it).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { currentProject } from '../store.js';
import { statusWord } from '../gitlab.js';
import { imageName, jobKey, mayHoldBuild, settingsFor } from '../jobcause.js';
import { btn, plural, when } from './gitpage.js';
import { fetchBtn } from './jobcause.js';

const SHOWN = 10;
const ended = (t) => (!t || /[.!?…]$/.test(t) ? t : `${t}.`);
const chip = (s) => `<span class="gl-chip gl-${esc(s)}">${{ success: '✓ ', failed: '✕ ' }[s] || ''}${esc(statusWord(s))}</span>`;
const settings = btn('jb-settings', 'What it reads', 'Where the build number of this job comes from');
const card = (head, body) => `<section class="jc-box jb-card" aria-label="Build"><div><div class="jc-head">${icon('git', { size: 16 })}${head}</div>${body[0]}</div>${body[1] ? `<div>${body[1]}</div>` : ''}</section>`;

function commitHtml(x, link) {
  const id = esc(x.hash.slice(0, 7));
  return `<li>${link && x.parent ? `<button class="link-btn mono" data-action="jb-commit" data-id="${esc(x.hash)}" title="See what it changed">${id}</button>` : `<span class="mono">${id}</span>`}<span>${esc(x.subject)}</span><span class="hint">${esc(when(x.date))}</span></li>`;
}
function sinceHtml(b, link) {
  const { last, was, found } = b, lastGood = last && `The last good run was on ${esc(when(last.started || last.created))}`;
  if (b.state === 'reading') return '<p class="hint" role="status">Looking for the last good run…</p>';
  if (b.error) return `<p class="error-text">${esc(ended(b.error))}</p>${b.missing ? fetchBtn('jb-fetch', b.fetching) : ''}`;
  if (!last) return `<p class="hint">${b.lastError ? `The last good run couldn't be looked up: ${esc(ended(b.lastError))}` : 'AWS knows of no earlier run that passed, so what changed can\'t be shown. It keeps finished jobs for about a week.'}</p>`;
  if (!was) return `<p class="hint">${lastGood}, but its build isn't known: ${esc(ended(b.lastError))}</p>`;
  if (!found) return `<p><b>The same code as in the last good run</b></p><p class="hint">${lastGood} and used ${was.number === b.now.number ? 'the same build' : `build ${esc(was.number)}, of the same commit`}.</p>`;
  const n = found.commits.length, part = (list) => `<ul class="jb-commits">${list.map((x) => commitHtml(x, link)).join('')}</ul>`, rest = found.commits.slice(SHOWN);
  return `<div class="jc-head"><b class="grow">${n ? `${plural(n, 'commit')}${found.more ? ' or more' : ''}` : 'No new commits'} since the last good run</b>${link ? btn('jb-compare', `Compare ${esc(was.number)} with ${esc(b.now.number)}`) : ''}</div>${n ? part(found.commits.slice(0, SHOWN)) : ''}
    ${rest.length ? `<details data-key="jb-rest"><summary class="link-btn">${rest.length} more</summary>${part(rest)}</details>` : ''}${found.back ? `<p class="warn-text">This run is ${plural(found.back, 'commit')} behind the last good one on another line of work: something may have been taken back.</p>` : ''}
    <p class="hint">${lastGood} and used build ${esc(was.number)}${was.ref === b.now.ref ? '' : ` on ${esc(was.ref)}`}.</p>`;
}
export function buildHtml(p, o) {
  const j = o.item, b = o.build, image = j.images[0]; if (!image || j.kind === 'nodes') return '';
  const set = settingsFor(p, jobKey(j.name));
  if (set.findBy !== 'build') return set.findBy === 'tag' && mayHoldBuild(image) ? `<div class="jc-start jb-start"><span class="grow"><b>Which build is this?</b><span class="hint">If the number in <span class="mono">${esc(imageName(image))}</span> is a GitLab build number, its commit, branch and the changes since the last good run can be shown here.</span></span>${btn('jb-settings', 'Set it up')}</div>` : '';
  if (!b) return '';
  if (!b.now) return card(`<h4 class="grow">Build</h4>${b.error ? btn('jb-again', 'Try again') : ''}${settings}`, [b.error ? `<p class="error-text">${esc(ended(b.error))}</p>` : '<p class="hint" role="status">Asking GitLab which build this run used…</p>']);
  const link = !!currentProject() && currentProject().codeFolder === b.folder, { now } = b, fact = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
  return card(`<h4>Build ${esc(now.number)}</h4>${chip(now.status)}<span class="grow"></span>${btn('jb-pipeline', 'Open the pipeline')}${settings}`,
    [`<dl class="jc-points">${fact('Commit', `<span class="mono">${esc(now.sha.slice(0, 7))}</span> ${esc(now.title)}`)}${fact('Branch', esc(now.ref))}${fact('Built', `${esc(when(now.created))}, from tag <span class="mono">${esc(imageName(image))}</span>`)}</dl>`, sinceHtml(b, link)]);
}
