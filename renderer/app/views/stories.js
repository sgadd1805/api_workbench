// Story changes: the sidebar's view lists branches and stories by epic, the page (S.page === 'stories') shows one story's files with the open
// file's changes, or one epic. While the sidebar shows something else, the page has the list as well.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, currentProject, viewOpen } from '../store.js';
import { baseName } from '../files.js';
import { rally, ticketsShown, titleOf } from '../rally.js';
import { FOLDS, claudeIn, counted, epic, epicOf, fileOpen, filesListed, grouped, isTicketKey, keyOf, nameFrom, nextUnread, overlaps, sameBranch, stories as st, storyNow, ticketOf } from '../stories.js';
import { btn, diffBodyHtml, diffMoveHtml, plural, when } from './gitpage.js';

const at = (s) => `data-branch="${esc(s.branch)}" data-kind="${s.kind}"`;
const titled = (key, s) => titleOf(key)?.name || (s ? nameFrom(s) : '');
const headOf = (key, s) => (isTicketKey(key) ? `<b>${esc(key)}</b> ${esc(titled(key, s))}` : esc(s.branch));
const bar = (n, of) => `<span class="st-bar${n === of ? ' st-all' : ''}" aria-hidden="true"><span style="width:${of ? Math.round((n / of) * 100) : 0}%"></span></span>`;
function progress(s, short = false) {
  if (!s) return '<span>No branch here</span>';
  if (s.error) return `<span class="error-text">${esc(s.error)}</span>`;
  if (s.left) return '<span>Merged</span>';
  if (!s.files) return `<span>${s.all ? 'Only tests, formatting or generated files' : 'No changes yet'}</span>`;
  return `${bar(s.read, s.files)}<span>${s.read === s.files ? 'All read' : `${s.read} of ${s.files}${short ? '' : ' read'}`}</span>${s.again.length ? `<span class="warn-text">${s.again.length} changed since</span>` : ''}`;
}

// ---- the list
function rowHtml({ key, story: s }, tag) {
  const label = `<span class="st-name">${headOf(key, s)}</span><span class="st-sub">${progress(s)}</span>`;
  const main = s ? `<button class="st-row-main" data-action="st-open" ${at(s)} title="${esc(s.branch)}">${label}</button>` : `<div class="st-row-main">${label}</div>`;
  return `<div class="st-row${s && sameBranch(st.open, s) ? ' active' : ''}">${main}${tag && s && !s.main ? `<button class="link-btn st-tag" data-action="st-tag" ${at(s)}>Tag to an epic</button>` : ''}</div>`;
}
function groupHtml(id, name, rows, count, { isEpic = false, tag = false } = {}) {
  const shut = st.shut.has(id);
  return `<div class="st-group${isEpic && st.open?.epic === id ? ' active' : ''}"><button class="st-fold" data-action="st-fold" data-id="${esc(id)}" aria-expanded="${!shut}" aria-label="${shut ? 'Show' : 'Hide'} ${esc(name)}">${icon(shut ? 'chevron-right' : 'chevron-down', { size: 11 })}</button>
      ${isEpic ? `<button class="st-epic" data-action="st-epic" data-id="${esc(id)}">${icon('layers')}<b>${esc(name)}</b></button>` : `<b class="st-epic">${esc(name)}</b>`}<span class="hint">${count}</span></div>${shut ? '' : rows.map((r) => rowHtml(r, tag)).join('')}`;
}
const storyCount = (rows) => { const n = new Set(rows.map((r) => r.key)).size; return n === 1 ? '1 story' : `${n} stories`; };

const folderHtml = () => (currentProject()?.codeFolder || st.folders.length < 2 ? '' : `<div class="gp-pad"><select id="st-folder" aria-label="Whose code">${st.folders.map((f) => `<option value="${esc(f)}" ${f === st.folder ? 'selected' : ''} title="${esc(f)}">${esc(baseName(f))}</option>`).join('')}</select></div>`);
function listHtml() {
  if (!st.list) return `<p class="gp-pad ${st.error ? 'error-text' : 'hint'}">${esc(st.error || 'Reading the branches…')}</p>`;
  const g = grouped(); ticketsShown([...DB.epics.flatMap((e) => e.stories).filter(isTicketKey), ...st.list.map(ticketOf).filter(Boolean)]);
  return `${st.error ? `<p class="gp-pad error-text">${esc(st.error)}</p>` : ''}${g.epics.map(({ epic: e, rows }) => groupHtml(e.id, e.name, rows, storyCount(rows), { isEpic: true })).join('')}
    ${g.rest.length ? groupHtml('rest', g.epics.length ? 'Not in an epic' : 'Branches', g.rest, String(g.rest.length), { tag: true }) : g.epics.length ? '' : `<p class="gp-pad hint">No branch changes anything that ${esc(st.main || 'the main branch')} doesn't have.</p>`}
    ${g.merged.length ? groupHtml('merged', 'Merged', g.merged, String(g.merged.length)) : ''}${st.older ? `<p class="gp-pad hint">${st.older === 1 ? '1 older branch' : `${st.older} older branches`} left out.</p>` : ''}`;
}
const none = () => (st.folder ? '' : `<p class="mb-8 hint">Choose the folder that holds the code.</p>${btn('st-choose', 'Choose code folder…', '', { cls: 'btn-primary' })}`);
export function storiesSideHtml() {
  const no = none(); if (no) return `<div class="gp-pad">${no}</div>`;
  return `<div class="st-tools"><span class="grow"></span>${btn('st-new-epic', `${icon('plus')} New epic`, '', { cls: 'btn-ghost with-icon' })}</div>${folderHtml()}<div class="gp-scroll" data-scroll="st-list">${listHtml()}</div>`;
}

// ---- one story
function fileRow(f, by) {
  const name = baseName(f.path), dir = f.path.slice(0, -name.length), on = st.diff?.file === f.path;
  const about = [by.has(f.path) && 'Claude', { A: 'new file', D: 'deleted', R: 'renamed' }[f.status]].filter(Boolean).join(', ');
  return `<div class="st-file${on ? ' active' : ''}${f.read ? ' st-read' : ''}" data-file="${esc(f.path)}"><input type="checkbox" data-st-read="${esc(f.path)}" ${f.read ? 'checked' : ''} aria-label="Read: ${esc(f.path)}"/>
    <button class="st-file-main" data-action="st-file" title="${esc(f.from ? `${f.from} → ${f.path}` : f.path)}"><span class="st-file-top"><span class="st-base">${esc(name)}</span><span class="hint gp-dir">${esc(dir)}</span>${f.added == null ? '' : `<span class="gp-count"><span class="status-ok">+${f.added}</span> <span class="status-err">-${f.removed}</span></span>`}</span>
      <span class="st-about">${f.fold ? '' : `<span>${f.kind}</span>`}${about ? `<span class="hint">${about[0].toUpperCase()}${about.slice(1)}</span>` : ''}${f.again ? '<span class="warn-text">Changed since you read it</span>' : ''}</span></button></div>`;
}
function filesHtml(d, by) {
  const list = counted(d), first = list.filter((f) => f.first), then = list.filter((f) => !f.first), rows = (l) => l.map((f) => fileRow(f, by)).join('');
  const folds = FOLDS.map(([k, name]) => [k, name, d.files.filter((f) => f.fold === k)]).filter(([, , l]) => l.length);
  return `${first.length ? `<div class="st-part"><b>Read these first</b> <span class="hint">database, security, logic</span></div>${rows(first)}` : ''}
    ${then.length ? `<div class="st-part"><b>${first.length ? 'Then these' : 'Files'}</b></div>${rows(then)}` : ''}${d.files.length ? '' : '<p class="gp-pad hint">Nothing has changed on this branch yet.</p>'}
    ${folds.length ? `<div class="st-part"><b>Folded away</b> <span class="hint">not counted</span></div>${folds.map(([k, name, l]) => { const open = st.unfolded.has(k), gone = l.filter((f) => f.status === 'D').length; return `<button class="st-files-fold" data-action="st-files-fold" data-id="${k}" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 11 })}<span class="grow">${name}</span><span class="hint">${plural(l.length, 'file')}${gone && k === 'tests' ? `, <span class="warn-text">${gone} deleted</span>` : ''}</span></button>${open ? rows(l) : ''}`; }).join('')}` : ''}
    ${d.more ? `<p class="gp-pad hint">${plural(d.more, 'more new file')} not listed.</p>` : ''}`;
}
function changesHtml(by) {
  const d = st.diff, f = fileOpen(); if (!d || !f) return '<p class="hint gp-pad">Choose a file to see its changes.</p>';
  const files = filesListed(st.detail), i = files.indexOf(f), e = by.get(f.path);
  const about = [f.again && d.patch && (d.since ? 'Only what changed since you read it.' : f.sinceKept ? 'All its changes.' : 'It changed since you read it. Its earlier text wasn\'t kept, so all its changes are shown.'),
    e && `Claude edited it in “${e.title}”, ${when(e.at)}.`].filter(Boolean).join(' ');
  return `<div class="gp-bar"><span class="grow gp-path" title="${esc(f.path)}"><b>${esc(f.path)}</b></span>${i >= 0 ? `<span class="hint">${i + 1} of ${files.length}</span>` : ''}${diffMoveHtml(d, 'story-diff')}
      ${btn('st-split', st.split ? 'Unified' : 'Side by side')}${f.status === 'D' || !st.detail.top ? '' : btn('st-edit', 'Open file')}${f.again && f.sinceKept ? btn('st-whole', st.whole ? 'Only what\'s new' : 'All its changes') : ''}${btn('st-mark', f.read ? 'Mark as unread' : 'Mark as read', '', { cls: f.read ? 'btn-ghost' : 'btn-primary', off: !f.read && !d.id })}</div>
    ${about ? `<div class="st-said hint">${esc(about)}</div>` : ''}<div class="gp-scroll gp-diff" data-scroll="story-diff">${diffBodyHtml(st)}</div>`;
}
function storyHtml() {
  const d = st.detail, s = storyNow(), key = s && keyOf(s), in_ = key && epicOf(key), ticket = s && ticketOf(s);
  const title = s ? (ticket ? `${ticket} ${titled(ticket, s)}` : s.branch) : st.open.branch;
  if (!d) return `<div class="page-head gp-head-bar"><h3>${esc(title)}</h3></div><p class="${st.problem ? 'error-text' : 'hint'}">${esc(st.problem || 'Reading its changes…')}</p>`;
  const list = counted(d), read = list.filter((f) => f.read).length, by = claudeIn({ ...st.open, since: d.since }), left = list.length - read;
  const what = [d.commits && plural(d.commits, 'commit'), d.dirty && 'what isn\'t committed yet'].filter(Boolean).join(' and ') || 'no commits';
  return `<div class="page-head gp-head-bar"><h3>${esc(title)}</h3><span class="grow"></span>${list.length ? `<span role="status"><b>${read} of ${plural(list.length, 'file')} read</b> <span class="hint">${left ? `${left} to go` : 'nothing left to read'}</span></span>` : ''}
      ${s && !s.main ? btn('st-tag', `${icon('layers')} ${esc(in_ ? in_.name : 'Tag to an epic')}`, in_ ? 'Change its epic' : '', { cls: 'btn-ghost with-icon', data: at(s) }) : ''}${ticket && rally.server ? btn('rally-open', 'Rally', `Open ${ticket}`, { data: `data-id="${esc(ticket)}"` }) : ''}${s && !s.main ? btn('rk-story', 'In a release?', 'Checks whether all of it is in a release branch') : ''}${btn('st-next', 'Next unread', '', { cls: 'btn-primary', off: !nextUnread(d, st.diff?.file) })}</div>
    <div class="bc-about hint">${esc(st.open.branch)}, ${what}, compared with ${esc(d.main)}${d.merged ? ' before it was merged' : ''}</div>
    <div class="gp-wrap"><div class="gp-layout bc-layout st-story"><div class="gp-side bc-list"><div class="gp-scroll" data-scroll="st-files">${filesHtml(d, by)}</div></div><div class="gp-main">${changesHtml(by)}</div></div></div>`;
}

// ---- one epic
function epicHtml(e) {
  const { rows } = grouped().epics.find((x) => x.epic === e), here = rows.filter((r) => r.story && !r.story.error && !r.story.left), sum = (fn) => here.reduce((n, r) => n + fn(r.story), 0);
  const files = sum((s) => s.files), read = sum((s) => s.read), again = here.flatMap((r) => r.story.again.map((p) => [p, r])), open = here.filter((r) => r.story.read < r.story.files).length;
  const titles = new Set(), byClaude = sum((s) => { const by = claudeIn(s); return s.paths.filter((p) => { const x = by.get(p); if (x) titles.add(x.title); return x; }).length; }), twice = overlaps(rows);
  const card = (t, v, x) => `<div class="st-card"><div class="hint">${t}</div><div class="st-big">${v}</div><div class="hint">${x}</div></div>`, short = ({ key, story }) => (isTicketKey(key) ? key : story.branch);
  return `<div class="page-head gp-head-bar">${icon('layers', { size: 18 })}<h3>${esc(e.name)}</h3><span class="grow"></span>${btn('st-rename', 'Rename…')}${btn('st-delete', 'Delete', 'The stories and branches stay')}${btn('st-add', `${icon('plus')} Add a story or branch`, '', { cls: 'btn-primary with-icon' })}</div>
    <div class="st-cards">${card('Files read', `${read} of ${files}`, files - read ? `${files - read} to go, in ${open === 1 ? '1 story' : `${open} stories`}` : 'Nothing left to read')}
      ${card('Changed since you read them', plural(again.length, 'file'), again.length ? esc(again.length === 1 ? `${baseName(again[0][0])} in ${short(again[0][1])}` : [...new Set(again.map(([, r]) => short(r)))].join(', ')) : 'Everything you read is still the same')}
      ${st.edits ? card('Edited by Claude', `${byClaude} of ${files}`, byClaude ? `in ${plural(titles.size, 'session')}` : 'No saved session names these files') : ''}</div>
    ${rows.length ? `<table class="rl-table st-table"><thead><tr><th>Story</th><th>Read</th><th class="num">Lines</th><th class="num">Last change</th><th></th></tr></thead><tbody>${rows.map((r) => { const s = r.story; return `<tr><td>${s ? `<button class="link-btn st-link" data-action="st-open" ${at(s)}>${headOf(r.key, s)}</button><div class="hint">${esc(s.branch)}${s.merged ? ', merged' : ''}</div>` : `${headOf(r.key, s)}<div class="hint">No branch here yet</div>`}</td><td><span class="st-sub">${s ? progress(s, true) : ''}</span></td>
      <td class="num">${s?.all ? `<span class="gp-count"><span class="status-ok">+${s.added.toLocaleString()}</span> <span class="status-err">-${s.removed.toLocaleString()}</span></span>` : ''}</td><td class="num">${s?.at ? esc(when(s.at)) : ''}</td><td><button class="row-btn" data-action="st-untag" data-key="${esc(r.key)}" title="Take it out of this epic" aria-label="Take ${esc(s ? short(r) : r.key)} out of this epic">${icon('close', { size: 11 })}</button></td></tr>`; }).join('')}</tbody></table>` : '<p class="hint">No stories here yet. Add one, or open a story and tag it to this epic.</p>'}
    ${twice.length ? `<h4 class="st-twice">Files that more than one story changes</h4><p class="hint mb-8">These can clash when the branches are merged.</p><div class="st-lines">${twice.slice(0, 50).map((x) => `<div><span class="grow">${esc(x.path)}</span><span class="hint">${esc(x.keys.join(', '))}</span></div>`).join('')}</div>${twice.length > 50 ? `<p class="hint">and ${twice.length - 50} more</p>` : ''}` : ''}`;
}

export function storiesPageHtml() {
  const beside = viewOpen('stories'), no = none();
  if (no) return `<div class="page-head"><h3>Story changes</h3></div>${no}`;
  const e = st.open?.epic && epic(st.open.epic);
  const inner = e && st.list ? `<div class="gp-scroll" data-scroll="st-epic">${epicHtml(e)}</div>` : st.open?.branch ? storyHtml() : `<p class="hint">${st.list ? 'Choose a story or a branch from the list.' : esc(st.error || 'Reading the branches…')}</p>`;
  return `<div class="st-page${beside ? '' : ' st-with-list'}">${beside ? '' : `<div class="st-side">${storiesSideHtml()}</div>`}<div class="st-main">${inner}</div></div>`;
}
