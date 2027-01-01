// The Local AWS page (S.page === 'localaws'; actions/localaws.js): the stand-in, what is created in it, names found in the code, and its setup.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { GENERAL, currentPlace } from '../store.js';
import { KINDS, RELEASES, describe, localAwsView, newDraft, notCreated, setupProblem } from '../localaws.js';
import { btn } from './gitpage.js';

const titled = (p) => (p.id === GENERAL ? '' : `: ${esc(p.name)}`);
const NAMES = { floci: 'Floci', moto: 'moto', running: 'Your own stand-in' };
const SAFE = 'Stand-ins for AWS on this computer only. No AWS account or sign-in is used, and nothing is sent to AWS.';
const SHOWN = 30;

// ---- the setup
const row = (label, id, body) => `<div class="spec-row"><label class="sc-label" for="${id}">${label}</label>${body}</div>`;
const field = (key, label, value, { hint = '', cls = '' } = {}) => row(label, `la-${key}`, `<input type="text" id="la-${key}" class="mono ${cls}" data-la="${key}" value="${esc(value)}" placeholder="${esc(hint)}" spellcheck="false" autocomplete="off"/>`);
const box = (title, body) => `<section class="sc-box" aria-label="${esc(title)}"><h4>${title}</h4>${body}</section>`;
function checkedHtml(v) {
  const c = v.checked; if (!c) return '';
  if (c.busy) return '<p class="hint" role="status">Starting it for a moment…</p>';
  if (!c.ok) return `<p class="error-text">${esc(c.error)}</p>${c.lines?.length ? `<pre class="jc-lines">${esc(c.lines.join('\n'))}</pre>` : ''}`;
  return `<p class="assert-pass">✓ It works${c.version ? `: version ${esc(c.version)}` : ''}.${c.listed === 'same' ? ' The file matches the checksum that Floci published for it.' : ''}</p>${c.sum && !c.listed ? `<p class="hint">To check that the file is Floci's own, put the release's <code>sha256sums.txt</code> next to it and check again, or compare it yourself. Its SHA-256 is <code class="la-sum">${esc(c.sum)}</code></p>` : ''}`;
}
function programHtml(v) {
  const { setup: s, programs: mine } = v.draft;
  const choice = (kind, title, what, more) => `<label class="la-choice"><input type="radio" name="la-kind" data-la="kind" value="${kind}" ${s.kind === kind ? 'checked' : ''}/><b>${title}</b><span class="hint">${what}</span></label>${s.kind === kind ? `<div class="la-more">${more()}</div>` : ''}`;
  const check = btn('la-check', 'Check', 'Starts it for a moment on a free port, with nothing in it', { off: !!v.checked?.busy });
  const path = (key, label, hint) => `<div class="spec-row"><input type="text" id="la-${key}" class="grow mono" data-la-program="${key}" value="${esc(mine[key])}" aria-label="${label}" placeholder="${esc(hint)}" spellcheck="false" autocomplete="off"/>${btn('la-choose', 'Choose…', '', { data: `data-key="${key}"` })}${check}</div>`;
  return choice('floci', 'Floci', 'One program file. Needs no Docker, Python or account. MIT license.', () => `${path('floci', 'The Floci program', 'the file you downloaded')}${checkedHtml(v)}
      <p class="hint">The app never downloads it. Get it from its releases page: <code>${RELEASES.replace('https://', '')}</code> ${btn('la-copy-link', 'Copy link')} On Windows it is the file that ends in <code>.exe</code>. It isn't signed, so Windows may warn about it.</p>`)
    + choice('moto', 'moto', 'Uses the Python on this computer. Apache 2.0 license.', () => `${path('python', 'The Python program', 'the usual Python')}${checkedHtml(v)}<p class="hint">The app never installs it. Install it yourself with <code>pip install "moto[server]"</code></p>`)
    + choice('running', 'One that is already running', 'Any other stand-in, by its address on this computer.', () => `<div class="spec-row"><input type="text" id="la-address" class="grow mono" data-la="address" value="${esc(s.address)}" aria-label="Its address" placeholder="http://127.0.0.1:4566" spellcheck="false" autocomplete="off"/>${btn('la-check', 'Check', 'Looks whether something answers there', { off: !!v.checked?.busy })}</div>${checkedHtml(v)}`);
}
function tasksHtml(p, v) {
  if (!p.tasks.length) return '<p class="hint">There are no tasks yet. <button class="link-btn" data-action="open-tasks">Add one on the Tasks page</button>, and choose it here.</p>';
  return `${p.tasks.map((t) => { const on = v.draft.tasks.includes(t.id); return `<label class="la-task"><input type="checkbox" data-la-task="${esc(t.id)}" ${on ? 'checked' : ''}/><b>${esc(t.name)}</b><code class="hint">${esc(t.command)}</code></label>${v.looked?.old?.includes(t.id) ? '<p class="warn-text la-more">⚠ Its build has the older AWS library for Java (1.x), which ignores the address. Set the address in the code, or the real AWS is called.</p>' : ''}`; }).join('')}
    <p class="hint">These tasks get the stand-in's address and made-up keys, in place of your own AWS sign-in. They start it if it isn't running. Scripts in a pipeline don't get it.</p>`;
}
const LIMITS = { floci: 'Batch jobs are marked as finished without running. Lambda functions don\'t run, as they need Docker, which the stand-in isn\'t given.', moto: 'Batch jobs and Lambda functions don\'t run, as they need Docker. It forgets everything when it stops.', running: 'The app can\'t empty it or stop it, and doesn\'t know what it does with what you create.' };
function setupHtml(p, v) {
  const { setup: s, programs: mine } = v.draft, problem = setupProblem(s, mine), own = s.kind !== 'running';
  return `<div class="jc-page la-page"><div class="page-head jc-title"><h3>Set up Local AWS${titled(p)}</h3><span class="grow"></span>${p.localAws ? btn('la-cancel', 'Cancel') : ''}${btn('la-save', 'Save', problem, { cls: 'btn-primary', off: !!problem })}</div>
    ${p.localAws ? '' : `<p class="hint">${SAFE} It creates the queues, tables, buckets and secrets that your program needs, with test data.</p>`}
    ${box('Program that stands in for AWS', programHtml(v))}
    ${box('When it runs', `${own ? field('port', 'Port', s.port, { cls: 'la-short' }) : ''}${field('region', 'Region', s.region, { cls: 'la-short' })}${s.kind === 'floci' ? row('When it stops', 'la-keep', `<select id="la-keep" data-la="keep"><option value="">Forget everything, so each start is the same</option><option value="1" ${s.keep ? 'selected' : ''}>Keep what is in it</option></select>`) : ''}`)}
    ${box('Use it for', tasksHtml(p, v))}
    ${box('What it can\'t do', `<p class="hint">${LIMITS[s.kind]} Permissions aren't checked, so a program that works here can still be refused by the real AWS.</p>`)}</div>`;
}

// ---- the page
function barHtml(p, v) {
  const s = v.state, made = (s.results || []).filter((x) => x.state !== 'failed').length;
  if (s.state === 'stopped') return '';
  if (s.state === 'starting') return '<section class="sc-box la-bar" role="status"><span class="hint">●</span><b>Starting…</b></section>';
  return `<section class="sc-box la-bar"><span class="assert-pass">●</span><b>Running</b><code>${esc(s.url)}</code>${btn('la-copy', 'Copy', 'Copy the address')}<span class="grow"></span><span class="hint">${[`${NAMES[s.kind]}${s.version ? ` ${esc(s.version)}` : ''}`, `${made} thing${made === 1 ? '' : 's'} there`].join(' · ')}</span>${btn('la-log', 'Show its log')}</section>`;
}
function errorHtml(v) {
  const e = v.error; if (!e) return '';
  const inUse = e.portInUse ? `<p>Stop what uses it, or use another port.</p>` : '';
  return `<section class="sc-box la-error" role="alert"><h4 class="error-text">${e.portInUse ? `It couldn't start: port ${e.portInUse} is in use` : 'It couldn\'t start'}</h4><p>${esc(e.error)}</p>${inUse}<div class="spec-row">${e.free ? btn('la-port', `Use port ${e.free}`, '', { data: `data-port="${e.free}"` }) : ''}${e.setup ? btn('la-setup', 'Set up…') : ''}${e.log ? btn('la-log', 'Show its log') : ''}</div></section>`;
}
const RESULT = { created: ['assert-pass', '✓ created'], kept: ['hint', 'was there'], failed: ['error-text', '✕ not created'] };
function resultHtml(v, it) {
  const r = v.state.results?.find((x) => x.id === it.id); if (v.state.state !== 'running') return '';
  if (v.changed.has(it.id)) return '<span class="warn-text">Changed since the start</span>';
  if (!r) return '<span class="hint">not there yet</span>';
  const [cls, word] = RESULT[r.state]; return `<span class="${cls}">${word}</span>${r.note && r.state !== 'kept' ? `${r.state === 'failed' ? ': ' : ', '}${esc(r.note)}` : ''}`;
}
function itemsHtml(p, v) {
  const { items } = p.localAws, on = v.state.state === 'running';
  const details = (it) => describe(it).map((d, i) => `<div${i && !d.file ? ' class="hint"' : ''}>${esc(d.text)}${d.file ? `<span class="mono">${esc(d.file)}</span>` : ''}</div>`).join('');
  const body = items.length ? `<div class="db-table sc-table la-table"><table><thead><tr><th>Kind</th><th>Name</th><th>Details and test data</th>${on ? '<th>This start</th>' : ''}<th></th></tr></thead><tbody>${items.map((it) => `<tr><td>${KINDS[it.kind]}</td><td class="sc-value">${esc(it.name)}</td><td>${details(it)}</td>${on ? `<td>${resultHtml(v, it)}</td>` : ''}<td>${btn('la-edit', 'Edit', `Edit ${it.name}`, { data: `data-id="${esc(it.id)}"` })}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="hint">Nothing yet. Add a queue, table, bucket, secret, parameter or topic, or take over the names found in your code.</p>';
  return `<div class="jc-part"><div class="jc-head"><h4>Created at each start</h4><span class="grow"></span>${btn('la-add', '+ Add…')}</div>${body}${on && items.some((it) => v.changed.has(it.id)) && v.state.kind !== 'running' ? '<p class="hint">Changes to something that is there already count after “Start again empty”.</p>' : ''}</div>`;
}
function foundHtml(p, v) {
  const l = v.looked; if (!p.codeFolder) return '<p class="hint jc-part">Choose the project\'s code folder to have the names in your code found.</p>';
  if (!l) return '';
  if (l.state === 'reading') return '<p class="hint jc-part" role="status">Looking for names in your code…</p>';
  if (!l.ok) return `<p class="error-text jc-part">${esc(l.error)}</p>`;
  const list = notCreated(v, p.localAws.items);
  return `<div class="jc-part"><div class="jc-head"><h4>Found in your code, not created yet</h4><span class="grow"></span>${btn('la-look', '↻', 'Look again')}</div>
    ${list.length ? `<div class="db-table sc-table la-table"><table><tbody>${list.slice(0, SHOWN).map((x) => `<tr><td>${KINDS[x.kind]}</td><td class="sc-value">${esc(x.name)}</td><td><button class="link-btn" data-action="la-place" data-path="${esc(x.path)}" data-line="${x.line}" title="${esc(x.file)}">${esc(x.file.split('/').pop())}, line ${x.line}</button></td><td>${btn('la-take', 'Add', `Add ${x.name}`, { data: `data-kind="${x.kind}" data-name="${esc(x.name)}"` })}</td></tr>`).join('')}</tbody></table></div>${list.length > SHOWN ? `<p class="hint">The first ${SHOWN} of ${list.length}.</p>` : ''}` : '<p class="hint">Nothing else was found. A name that is put together as the code runs isn\'t seen.</p>'}
    <p class="hint">Only names are read from your code. Values are never copied from it or from AWS.</p></div>`;
}
export function localAwsPageHtml() {
  const p = currentPlace(), v = localAwsView(p.id); if (!p.localAws) v.draft ||= newDraft(p);
  if (v.draft) return setupHtml(p, v);
  const s = v.state.state, mine = p.localAws.kind !== 'running', busy = !!v.busy || s === 'starting';
  return `<div class="jc-page la-page"><div class="page-head jc-title"><h3>Local AWS${titled(p)}</h3><span class="grow"></span>${btn('la-setup', 'Set up…')}${s === 'running' && mine ? btn('la-renew', 'Start again empty', 'Forgets everything in it, and creates the list again', { off: busy }) : ''}${s === 'stopped' ? btn('la-start', `${icon('play')} ${mine ? 'Start' : 'Connect'}`, '', { cls: 'btn-primary', off: busy }) : btn('la-stop', `${icon('stop')} ${mine ? 'Stop' : 'Disconnect'}`, '', { cls: 'btn-primary', off: v.busy === 'stop' })}</div>
    <p class="hint">${SAFE}</p>${barHtml(p, v)}${errorHtml(v)}${itemsHtml(p, v)}${foundHtml(p, v)}
    ${s === 'running' ? `<div class="jc-part"><h4>Look inside</h4><p class="hint">The S3, SQS and DynamoDB pages can show the stand-in too. “Back to AWS” there leaves it again.</p><div class="spec-row">${btn('la-inside', 'S3 files', '', { data: 'data-page="open-s3"' })}${btn('la-inside', 'SQS queues', '', { data: 'data-page="open-sqs"' })}${btn('la-inside', 'DynamoDB', '', { data: 'data-page="open-ddb"' })}</div></div>` : ''}</div>`;
}
