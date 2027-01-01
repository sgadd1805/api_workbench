// Comparing two branches: the sidebar's view picks them and lists the changed files, the page (S.page === 'branches')
// shows the open file's diff. While the sidebar shows something else, the page has the pickers and the list itself.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { currentProject, viewOpen } from '../store.js';
import { branchState, compareFolder, sideKey, filesShown, exists } from '../branches.js';
import { copyOf } from '../copies.js';
import { codeFolders } from '../rally.js';
import { coverBarHtml, coverCount, coverMark } from './coverage.js';
import { noteCount, reviewBarHtml, reviewExtra, reviewFootHtml, reviewSentHtml } from './review.js';
import { btn, plural, when, fileRow, noRepoHtml, diffBodyHtml, diffMoveHtml } from './gitpage.js';

const MAX_FILES = 2000;
const cloneName = (st, folder) => copyOf(folder)?.name || folder.split(/[\\/]/).pop();
const sideName = (st, s) => `${esc(s.kind === 'commit' ? s.name.slice(0, 7) : s.name)}${s.folder !== st.refs?.[0].folder ? ` <span class="hint">in ${esc(cloneName(st, s.folder))}</span>` : ''}`;

function pickerHtml(st, which, label) {
  const chosen = sideKey(st[which]), many = st.refs.length > 1;
  const group = (r, kind, title, list) => (!list.length ? '' : `<optgroup label="${esc(`${title}${many ? ` in ${cloneName(st, r.folder)}` : ''}`)}">${list.map((b) => { const k = sideKey({ folder: r.folder, kind, name: b.name }); return `<option value="${esc(k)}" ${k === chosen ? 'selected' : ''}>${esc(b.name)}${b.current && r === st.refs[0] ? ' (current)' : ''}</option>`; }).join('')}</optgroup>`);
  const listed = exists(st.refs, st[which]) && st[which].kind !== 'commit', name = st[which] && (st[which].kind === 'commit' ? st[which].name.slice(0, 7) : `${st[which].name} (gone)`);
  return `<label class="bc-pick"><span class="hint">${label}</span><select id="bc-${which}">${listed ? '' : `<option selected value="">${esc(name || 'Choose…')}</option>`}${st.refs.map((r) => group(r, 'local', 'Branches', r.local) + group(r, 'remote', 'Remote branches', r.remote) + group(r, 'tag', 'Tags', r.tags)).join('')}</select></label>`;
}
function controlsHtml(st) {
  return `<div class="bc-controls"><div class="bc-sides">${pickerHtml(st, 'a', 'From')}${pickerHtml(st, 'b', 'To')}</div>
    ${btn('bc-swap', '⇅', 'Swap the two')}</div>
    <div class="bc-options"><select id="bc-since" aria-label="What to compare"><option value="yes" ${st.since ? 'selected' : ''}>Changes since they split</option><option value="no" ${st.since ? '' : 'selected'}>Everything that differs</option></select>
    <label class="hint"><input type="checkbox" id="bc-spaces" ${st.spaces ? '' : 'checked'}/> Ignore spaces</label></div>`;
}

function listHtml(st) {
  if (st.error) return `<p class="error-text gp-pad">${esc(st.error)}</p>`;
  const r = st.result; if (!r) return '<p class="hint gp-pad">Comparing…</p>';
  const tab = (id, label) => `<button class="tab${st.list === id ? ' active' : ''}" data-action="bc-list" data-list="${id}">${label}</button>`;
  const files = filesShown(st);
  const body = st.list === 'commits'
    ? `${r.commits.map((c) => `<div class="bc-commit" title="${esc(c.hash)}"><div>${esc(c.subject)}</div><div class="hint"><code>${esc(c.hash.slice(0, 7))}</code> ${esc(c.author)}, ${esc(when(c.date))}</div></div>`).join('') || '<p class="hint gp-pad">No commits that the other side lacks.</p>'}${r.more ? '<p class="hint gp-pad">Older ones are left out.</p>' : ''}`
    : `${r.files.length > 8 ? `<div class="gp-pad"><input type="text" id="bc-filter" value="${esc(st.filter)}" placeholder="Filter files…" spellcheck="false"/></div>` : ''}
      ${files.slice(0, MAX_FILES).map((f) => fileRow(st, f, 'commit', f.status, noteCount(st, f.path) + coverCount(st, f.path), 'bc-file')).join('')}${files.length > MAX_FILES ? `<p class="hint gp-pad">${plural(files.length - MAX_FILES, 'more file')}: filter to see them.</p>` : ''}
      ${r.files.length ? files.length ? '' : '<p class="hint gp-pad">No file matches.</p>' : `<p class="hint gp-pad">${r.from === r.to ? `${sideName(st, st.b)} has no commits that ${sideName(st, st.a)} lacks.${r.behind ? ' Swap the two to see the other way round.' : ''}` : 'No files differ.'}</p>`}`;
  return `<div class="bc-tabs">${tab('files', `Files ${r.files.length}`)}${tab('commits', `Commits ${r.commits.length}${r.more ? '+' : ''}`)}</div>${body}`;
}

// Without a project: whose code is compared
function whereHtml(st) {
  if (currentProject()) return '';
  const list = codeFolders(), other = st.folder && !list.some((p) => p.codeFolder === st.folder);
  return `<div class="bc-where">${list.length || other ? `<select id="bc-folder" aria-label="Code of">${st.folder ? '' : '<option value="" selected>Choose a project…</option>'}${list.map((p) => `<option value="${esc(p.codeFolder)}" ${p.codeFolder === st.folder ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}${other ? `<option value="${esc(st.folder)}" selected>${esc(st.folder.split(/[\\/]/).pop())}</option>` : ''}</select>` : ''}${btn('bc-folder', 'Choose a folder…')}</div>`;
}
// null when there's a repository to show, else what to say instead
function noBranches(p, st) {
  const none = p && !st.refs && noRepoHtml(p); if (none) return none; // the Git page may not have read the repository yet
  if (!st.folder) return `<p class="mb-8 hint">Choose the folder that has the code.</p>${whereHtml(st)}`;
  if (!st.refs) return st.error ? `<p class="error-text">${esc(st.error)}</p>` : '<p class="hint">Reading the branches…</p>';
  return null;
}
const stateNow = () => branchState(compareFolder());

// The sidebar's Compare branches view.
export function branchSideHtml() {
  const st = stateNow(), none = noBranches(currentProject(), st);
  return none ? `<div class="gp-pad">${none}${st.folder ? whereHtml(st) : ''}</div>` : `${whereHtml(st)}${controlsHtml(st)}<div class="gp-scroll" data-scroll="side-branches">${listHtml(st)}</div>`;
}

function extraFor(st) { const notes = reviewExtra(st), mark = coverMark(st); return notes || mark ? { top: '', below: () => '', under: () => '', ...notes, mark } : null; }

export function branchesPageHtml() {
  const p = currentProject(), st = stateNow(), side = viewOpen('branches'), none = noBranches(p, st);
  const title = '<h3>Compare branches</h3>';
  if (none) return `<div class="page-head">${title}</div>${none}${st.folder ? whereHtml(st) : ''}`;
  const r = st.result, d = st.diff;
  const sum = (k) => (r?.files || []).reduce((n, f) => n + (f[k] || 0), 0);
  const about = !r || !st.a || !st.b ? '' : `<span class="hint">${plural(r.files.length, 'file')}, <span class="status-ok">+${sum('added').toLocaleString()}</span> <span class="status-err">-${sum('removed').toLocaleString()}</span>. ${sideName(st, st.b)} is ${plural(r.commits.length, 'commit')}${r.more ? ' or more' : ''} ahead, ${r.behind.toLocaleString()} behind.${r.split ? '' : ' The two have no commit in common.'}</span>`;
  const files = filesShown(st), at = d ? files.findIndex((f) => f.path === d.file) : -1;
  const main = reviewSentHtml(st) || (!d ? `<p class="hint gp-pad">${r?.files.length ? 'Choose a file to see its changes.' : ''}</p>` : `<div class="gp-bar"><span class="grow gp-path" title="${esc(d.from ? `${d.from} → ${d.file}` : d.file)}"><b>${d.from ? `${esc(d.from)} → ` : ''}${esc(d.file)}</b></span>
      ${at >= 0 ? `<span class="hint">${at + 1} of ${files.length}</span>` : ''}${btn('bc-step', icon('chevron-up'), 'Previous file (Alt+↑)', { data: 'data-step="-1"', off: at <= 0 })}${btn('bc-step', icon('chevron-down'), 'Next file (Alt+↓)', { data: 'data-step="1"', off: at < 0 || at >= files.length - 1 })}
      ${diffMoveHtml(d, 'branch-diff')}${btn('bc-split', st.split ? 'Unified' : 'Side by side')}</div><div class="gp-scroll gp-diff" data-scroll="branch-diff">${diffBodyHtml(st, extraFor(st))}</div>`);
  return `<div class="page-head gp-head-bar">${title}${st.a && st.b ? `<span class="bc-title">${sideName(st, st.a)} → ${sideName(st, st.b)}</span>` : ''}<span class="grow"></span>${btn('bc-markdown', 'Save as Markdown…', 'Write this comparison to a Markdown file', { off: !r })}${btn('bc-refresh', '↻', 'Compare again')}</div>
    <div class="bc-about">${about}</div>
    <div class="gp-wrap"><div class="gp-layout bc-layout${side ? ' bc-bare' : ' bc-stack'}">${side ? '' : `<div class="gp-side bc-list" data-scroll="branch-side">${whereHtml(st)}${controlsHtml(st)}<div class="gp-scroll" data-scroll="branch-files">${listHtml(st)}</div></div>`}<div class="gp-main">${coverBarHtml(st)}${reviewBarHtml(st)}${main}${reviewFootHtml(st)}</div></div></div>`;
}
