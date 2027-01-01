// GitLab: the sidebar's view lists merge requests, pipelines and issues, the page (S.page === 'gitlab') shows the open one. While the
// sidebar shows something else, the page has the list itself.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { currentProject, viewOpen } from '../store.js';
import { gitlabState, filesOf, stagesOf, statusWord, took, canMerge, isGoing, withUploads, TOO_LARGE } from '../gitlab.js';
import { scrollButtons } from '../autoscroll.js';
import { btn, plural, when, fileRow, diffBodyHtml, diffMoveHtml } from './gitpage.js';

const TABS = [['mrs', 'Merge requests'], ['pipelines', 'Pipelines'], ['issues', 'Issues']];
const SIGN = { success: '✓', failed: '✕', running: '●', canceled: '⊘', canceling: '⊘', skipped: '»', manual: '▷', scheduled: '◷' };
const badge = (s, title = '') => `<span class="gl-st gl-${esc(s)}" title="${esc(title || statusWord(s))}">${SIGN[s] || '○'}</span>`;
const chip = (s) => `<span class="gl-chip gl-${esc(s)}">${SIGN[s] ? `${SIGN[s]} ` : ''}${esc(statusWord(s))}</span>`;
const who = (p) => esc(p?.name || 'Someone');
const labels = (list) => list.map((l) => `<span class="gl-label">${esc(l)}</span>`).join('');

let markdown = null; // mdrender.js, once it's needed
export const useMarkdown = (m) => { markdown = m; };
// Someone else's text: all of it is escaped by the renderer; links in it lead to GitLab.
const textHtml = (text, site) => (!text?.trim() ? '<p class="hint">No description.</p>' : markdown ? `<div class="md-page gl-text">${markdown(withUploads(text, site), { site })}</div>` : `<pre class="gl-text">${esc(text)}</pre>`);

// null when there's a project to show, else what to do first
function notYet(p, st) {
  if (!p) return '<p class="hint">Create or select a project first.</p>';
  if (st.error) return `<p class="error-text">${esc(st.error)}</p>${btn('gitlab-servers', 'Servers…')}`;
  if (!st.servers) return '<p class="hint">Reading…</p>';
  if (!st.servers.length) return `<p>Connect to gitlab.com or your own GitLab to see this project's merge requests, pipelines and issues.</p><p class="hint">The app only reads. A token with the scope <code>read_api</code> is enough.</p>${btn('gitlab-connect', 'Connect…', '', { cls: 'btn-primary' })}`;
  if (!st.place) return `<p class="hint">${st.hosts.length ? `This project's repository is on ${esc(st.hosts.join(', '))}, which is not set up here.` : p.codeFolder ? 'This project\'s folder has no Git remote.' : 'This project has no code folder.'}</p><div class="row gap-6">${btn('gitlab-connect', 'Add a server…')}${btn('gitlab-choose', 'Choose the project…')}</div>`;
  return null;
}
const stateNow = () => gitlabState(currentProject()?.id || '');

const userOf = (st) => st.servers.find((s) => s.id === st.place.server)?.user;
const option = (value, label, now) => `<option value="${value}" ${value === now ? 'selected' : ''}>${label}</option>`;
function narrowHtml(st) {
  const l = st.lists[st.tab], q = l.query;
  if (st.tab === 'pipelines') return `<div class="gl-narrow"><input type="text" id="gl-ref" value="${esc(q.ref)}" placeholder="Branch or tag, then Enter" spellcheck="false"/><select id="gl-status" aria-label="Status">${[['', 'Any status'], ['running', 'Running'], ['failed', 'Failed'], ['success', 'Passed'], ['canceled', 'Canceled']].map(([v, t]) => option(v, t, q.status)).join('')}</select>${btn('watch-new', 'Tell me when one fails…', 'Add an alert for these pipelines', { data: `data-kind="gitlab" data-server="${esc(st.place.server)}" data-path="${esc(st.place.path)}" data-ref="${esc(q.ref)}"` })}</div>`;
  const mr = st.tab === 'mrs';
  return `<div class="gl-narrow"><input type="text" id="gl-search" value="${esc(q.search)}" placeholder="Search titles and text, then Enter" spellcheck="false"/>
    <select id="gl-state" aria-label="State">${[['opened', 'Open'], ...(mr ? [['merged', 'Merged']] : []), ['closed', 'Closed'], ['', 'All']].map(([v, t]) => option(v, t, q.state)).join('')}</select>
    ${userOf(st) ? `<select id="gl-mine" aria-label="Whose">${[['', 'Everyone\'s'], ['author', 'By me'], ['assigned', 'Assigned to me'], ...(mr ? [['review', 'For me to review']] : [])].map(([v, t]) => option(v, t, q.mine)).join('')}</select>` : ''}</div>`;
}
function rowHtml(st, x) {
  const o = st.open;
  if (st.tab === 'pipelines') return `<button class="gl-row${o?.kind === 'pipeline' && o.id === x.id ? ' active' : ''}" data-action="gitlab-open" data-kind="pipeline" data-id="${x.id}">${badge(x.status)}<span class="grow"><span class="gl-title">${esc(x.name || x.ref)}</span><span class="hint">#${x.id} ${x.name ? `${esc(x.ref)}, ` : ''}${esc(when(x.created))}</span></span></button>`;
  const kind = st.tab === 'mrs' ? 'mr' : 'issue', mark = kind === 'mr' ? '!' : '#';
  return `<button class="gl-row${o?.kind === kind && o.iid === x.iid ? ' active' : ''}" data-action="gitlab-open" data-kind="${kind}" data-id="${x.iid}" title="${esc(x.title)}"><span class="grow"><span class="gl-title">${x.draft ? '<span class="hint">Draft</span> ' : ''}${esc(x.title.replace(/^(draft|wip):\s*/i, ''))}</span>
    <span class="hint">${mark}${x.iid} ${who(x.author)}${kind === 'mr' ? ` <code>${esc(x.from)}</code>` : ''}</span></span>${x.state === 'opened' ? '' : chip(x.state)}${x.comments ? `<span class="hint" title="${plural(x.comments, 'comment')}">💬${x.comments}</span>` : ''}</button>`;
}
// Nothing in the list: when it was narrowed to yours, say so and offer the rest.
const noneHtml = (st) => (st.lists[st.tab].query.mine && userOf(st) ? `<div class="gp-pad"><p class="hint">None of yours.</p>${btn('gitlab-everyone', 'Show everyone\'s')}</div>` : '<p class="hint gp-pad">None.</p>');
function listHtml(st) {
  const l = st.lists[st.tab];
  const rows = l.items?.map((x) => rowHtml(st, x)).join('') || '';
  return `<div class="bc-tabs">${TABS.map(([id, label]) => `<button class="tab${st.tab === id ? ' active' : ''}" data-action="gitlab-tab" data-tab="${id}">${label}</button>`).join('')}</div>${narrowHtml(st)}
    <div class="gp-scroll" data-scroll="gitlab-list">${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : ''}${rows || (l.items && !l.error && !l.loading ? noneHtml(st) : '')}${l.loading ? '<p class="hint gp-pad">Reading…</p>' : l.next ? `<div class="gp-pad">${btn('gitlab-more', 'Show more')}</div>` : ''}</div>`;
}
const whereHtml = (st) => `<div class="gl-where"><button class="link-btn grow" data-action="gitlab-choose" title="Another project or server">${esc(st.place.path)}</button>${btn('gitlab-refresh', '↻', 'Read again')}${btn('gitlab-servers', '•••', 'Servers')}</div>`;

export function gitlabSideHtml() {
  const st = stateNow(), none = notYet(currentProject(), st);
  return none ? `<div class="gp-pad">${none}</div>` : whereHtml(st) + listHtml(st);
}

// ---- the open one
const fact = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
const names = (list) => list.map(who).join(', ');
function talkHtml(talk, site) {
  if (!talk) return '<p class="hint">Reading the discussion…</p>';
  if (talk.error) return `<p class="hint">The discussion could not be read. ${esc(talk.error)}</p>`;
  if (!talk.threads.length) return '<p class="hint">No comments.</p>';
  return talk.threads.map((notes) => {
    if (notes[0].system) return `<p class="hint gl-event">${who(notes[0].author)} ${esc(notes[0].body.split('\n')[0].replace(/[*`_]/g, ''))}, ${esc(when(notes[0].at))}</p>`;
    const can = notes.some((n) => n.resolvable), open = notes.some((n) => n.resolvable && !n.resolved), f = notes[0];
    return `<div class="gl-thread${can && !open ? ' gl-resolved' : ''}">${f.file ? `<button class="link-btn" data-action="gitlab-file" data-file="${esc(f.file)}" title="Show its changes">${esc(f.file)}${f.line ? `:${f.line}` : ''}</button>` : ''}${can ? `<span class="hint">${open ? 'open' : 'resolved'}</span>` : ''}
      ${notes.map((n) => `<div class="gl-note"><b>${who(n.author)}</b> <span class="hint">${esc(when(n.at))}</span>${textHtml(n.body, site)}</div>`).join('')}</div>`;
  }).join('') + (talk.more ? '<p class="hint">There is more in GitLab.</p>' : '');
}
function aboutHtml(o) {
  const m = o.item, mr = o.kind === 'mr';
  return `<div class="gp-scroll gl-about" data-scroll="gitlab-about"><table class="gl-facts"><tbody>${mr ? fact('Branches', `<code>${esc(m.from)}</code> into <code>${esc(m.to)}</code>`) : ''}${fact('Status', mr ? esc(canMerge(m)) : '')}${mr && m.pipeline ? fact('Pipeline', `<button class="link-btn" data-action="gitlab-open" data-kind="pipeline" data-id="${m.pipeline.id}">${badge(m.pipeline.status)} ${esc(statusWord(m.pipeline.status))}</button>`) : ''}
    ${mr ? fact('Reviewers', names(m.reviewers)) : ''}${fact('Assigned to', names(m.assignees))}${fact('Labels', labels(m.labels))}${fact('Milestone', esc(m.milestone))}${fact('Due', esc(m.due || ''))}${fact('Created', `${esc(when(m.created))} by ${who(m.author)}`)}${m.merged ? fact('Merged', `${esc(when(m.merged))} by ${who(m.mergedBy)}`) : m.closed ? fact('Closed', esc(when(m.closed))) : ''}</tbody></table>
    ${textHtml(m.text, m.url)}<h4 class="section-title">Discussion</h4>${talkHtml(o.talk, m.url)}</div>`;
}
function changesHtml(st) {
  const f = st.open.files; if (!f) return '<p class="hint gp-pad">Reading the changes…</p>';
  if (f.error) return `<p class="error-text gp-pad">${esc(f.error)}</p>`;
  const files = filesOf(st), d = st.diff, at = d ? files.findIndex((x) => x.path === d.file) : -1;
  const body = !d ? '<p class="hint gp-pad">Choose a file to see its changes.</p>' : d.left ? `<p class="hint gp-pad">${TOO_LARGE}</p>` : diffBodyHtml(st);
  return `<div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${f.files.length > 8 ? `<div class="gp-pad"><input type="text" id="gl-filter" value="${esc(st.filter)}" placeholder="Filter files…" spellcheck="false"/></div>` : ''}<div class="gp-scroll" data-scroll="gitlab-files">${files.map((x) => fileRow(st, x, 'commit', x.status, '', 'gitlab-file')).join('') || `<p class="hint gp-pad">${f.files.length ? 'No file matches.' : 'No files differ.'}</p>`}${f.more ? '<p class="hint gp-pad">GitLab has more files than are listed here.</p>' : ''}</div></div>
    <div class="gp-main">${d ? `<div class="gp-bar"><span class="grow gp-path" title="${esc(d.file)}"><b>${d.from ? `${esc(d.from)} → ` : ''}${esc(d.file)}</b></span>${at >= 0 ? `<span class="hint">${at + 1} of ${files.length}</span>` : ''}${btn('gitlab-step', icon('chevron-up'), 'Previous file (Alt+↑)', { data: 'data-step="-1"', off: at <= 0 })}${btn('gitlab-step', icon('chevron-down'), 'Next file (Alt+↓)', { data: 'data-step="1"', off: at < 0 || at >= files.length - 1 })}${diffMoveHtml(d, 'gitlab-diff')}${btn('gitlab-split', st.split ? 'Unified' : 'Side by side')}</div>` : ''}<div class="gp-scroll gp-diff" data-scroll="gitlab-diff">${body}</div></div></div>`;
}
function commitsHtml(o) {
  const c = o.commits; if (!c) return '<p class="hint gp-pad">Reading…</p>'; if (c.error) return `<p class="error-text gp-pad">${esc(c.error)}</p>`;
  return `<div class="gp-scroll" data-scroll="gitlab-commits">${c.commits.map((x) => `<div class="bc-commit"><div>${esc(x.subject)}</div><div class="hint"><code>${esc(x.hash.slice(0, 8))}</code> ${esc(x.author)}, ${esc(when(x.date))}</div></div>`).join('')}</div>`;
}
function runsHtml(o) {
  const r = o.runs; if (!r) return '<p class="hint gp-pad">Reading…</p>'; if (r.error) return `<p class="error-text gp-pad">${esc(r.error)}</p>`;
  return `<div class="gp-scroll" data-scroll="gitlab-runs">${r.list.map((p) => `<button class="gl-row" data-action="gitlab-open" data-kind="pipeline" data-id="${p.id}">${badge(p.status)}<span class="grow"><span class="gl-title">${esc(statusWord(p.status))}</span><span class="hint">#${p.id} <code>${esc(p.sha.slice(0, 8))}</code> ${esc(when(p.created))}</span></span></button>`).join('') || '<p class="hint gp-pad">No pipelines.</p>'}</div>`;
}
function pipelineHtml(o) {
  const p = o.item, l = o.log;
  const jobs = stagesOf(p.jobs).map((s) => `<div class="gl-stage"><div class="hint">${esc(s.name)}</div>${s.jobs.map((j) => `<button class="gl-job${l?.id === j.id ? ' active' : ''}" data-action="gitlab-log" data-id="${j.id}" title="${esc(`${j.name}: ${statusWord(j.status)}${j.why ? `, ${j.why.replace(/_/g, ' ')}` : ''}${j.mayFail ? ' (may fail)' : ''}`)}">${badge(j.status)}<span class="grow">${esc(j.name)}</span><span class="hint">${took(j.seconds)}</span></button>`).join('')}</div>`).join('');
  const log = !l ? '<p class="hint gp-pad">Choose a job to read its log.</p>' : `<div class="gp-bar"><b>${esc(l.job?.name || 'Job')}</b>${l.job ? chip(l.job.status) : ''}<span class="grow hint">${l.job?.why ? esc(l.job.why.replace(/_/g, ' ')) : ''}</span>${l.text ? scrollButtons('gitlab-log') + btn('gitlab-log-end', 'To the end') : ''}${l.job ? `<a class="btn-ghost small" href="${esc(l.job.url)}" target="_blank" rel="noopener">Open in GitLab</a>` : ''}</div>
    ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : l.text == null ? '<p class="hint gp-pad">Reading…</p>' : `<pre id="gl-log" class="gl-log" data-scroll="gitlab-log" tabindex="0">${l.cut ? '<span class="hint">The beginning is left out: this log is very long.</span>\n' : ''}${esc(l.text) || '<span class="hint">No log yet.</span>'}</pre>`}`;
  return `<div class="gl-stages" data-scroll="gitlab-stages">${jobs || '<p class="hint gp-pad">No jobs.</p>'}</div><div class="gl-log-box">${log}</div>`;
}
function openHtml(st) {
  const o = st.open; if (!o) return '<p class="hint gp-pad">Choose something from the list.</p>';
  if (o.error) return `<p class="error-text gp-pad">${esc(o.error)}</p>`;
  const x = o.item; if (!x) return '<p class="hint gp-pad">Reading…</p>';
  const out = `<a class="btn-ghost small" href="${esc(x.url)}" target="_blank" rel="noopener">Open in GitLab</a>`;
  if (o.kind === 'pipeline') return `<div class="gp-bar">${o.back ? btn('gitlab-open', `← !${o.back}`, 'Back to the merge request', { data: `data-kind="mr" data-id="${o.back}"` }) : ''}<b>Pipeline #${x.id}</b>${chip(x.status)}<span class="grow hint">${esc(x.ref)} <code>${esc(x.sha.slice(0, 8))}</code>, ${esc(when(x.created))}${x.by ? ` by ${who(x.by)}` : ''}${x.seconds ? `, ${took(x.seconds)}` : ''}${isGoing(x.status) ? '. Read again every 10 seconds.' : ''}</span>${out}</div>${pipelineHtml(o)}`;
  const mr = o.kind === 'mr', tab = (id, label) => `<button class="tab${o.tab === id ? ' active' : ''}" data-action="gitlab-part" data-tab="${id}">${label}</button>`;
  const part = !mr || o.tab === 'about' ? aboutHtml(o) : o.tab === 'changes' ? changesHtml(st) : o.tab === 'commits' ? commitsHtml(o) : runsHtml(o);
  return `<div class="gp-bar"><b class="grow gl-head">${mr ? '!' : '#'}${x.iid} ${esc(x.title)}</b>${chip(x.state)}${mr ? btn('gitlab-markdown', 'Save as Markdown…', 'Write this merge request to a Markdown file') : ''}${out}</div>
    ${mr ? `<div class="bc-tabs">${tab('about', 'About')}${tab('changes', `Changes${x.files ? ` ${esc(x.files)}` : ''}`)}${tab('commits', `Commits${o.commits?.commits ? ` ${o.commits.commits.length}` : ''}`)}${tab('runs', 'Pipelines')}</div>` : ''}${part}`;
}
export function gitlabPageHtml() {
  const st = stateNow(), none = notYet(currentProject(), st), side = viewOpen('gitlab');
  if (none) return `<div class="page-head"><h3>GitLab</h3></div>${none}`;
  return `<div class="gp-wrap"><div class="gp-layout bc-layout${side ? ' bc-bare' : ''}">${side ? '' : `<div class="gp-side bc-list">${whereHtml(st)}${listHtml(st)}</div>`}<div class="gp-main">${openHtml(st)}</div></div></div>`;
}
