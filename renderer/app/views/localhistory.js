// Local history (S.page === 'versions'; actions/localhistory.js): the kept versions of a file and what each differs in, or all
// the project's files that have some, deleted ones included.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { relPath } from '../../shared/paths.js';
import { DB, currentProject } from '../store.js';
import { baseName } from '../files.js';
import { versions, recentShown, WHY, HISTORY_DEFAULTS } from '../localhistory.js';
import { btn, plural, diffBodyHtml, diffMoveHtml } from './gitpage.js';

const MAX_FILES = 500;
const day = (t) => { const d = new Date(t), n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : d.toLocaleDateString([], { dateStyle: 'medium' }); };
const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const off = () => (({ ...HISTORY_DEFAULTS, ...DB.settings.localHistory }).on ? '' : '<p class="warn-text gp-pad">Local history is switched off, so nothing new is kept. <button class="link-btn" data-action="open-settings">Settings</button></p>');

function listHtml(s) {
  let head = '';
  return s.list.map((v) => {
    const d = day(v.at), h = d === head ? '' : `<div class="hint lh-day">${esc(head = d)}</div>`;
    return `${h}<button class="lh-version${v.at === s.at ? ' active' : ''}" data-action="lh-version" data-at="${v.at}" aria-pressed="${v.at === s.at}"><b>${esc(time(v.at))}</b><span>${WHY[v.why] || ''}</span><span class="hint">${v.size < 1000 ? `${v.size} B` : `${(v.size / 1000).toFixed(1)} KB`}</span></button>`;
  }).join('');
}
function fileHtml(s) {
  const d = s.diff, at = s.list.findIndex((v) => v.at === s.at), folder = currentProject()?.codeFolder;
  const same = d?.patch && !d.patch.hunks.length ? `<p class="hint gp-pad">${s.against === 'now' ? 'The same text as the file has now.' : at === s.list.length - 1 ? '' : 'The same text as the version before.'}</p>` : '';
  return `<div class="page-head gp-head-bar"><h3>Local history</h3><span class="bc-title" title="${esc(s.path)}">${esc(folder ? relPath(folder, s.path) : s.path)}</span><span class="grow"></span>
      ${btn('lh-open', 'Open the file', '', { off: s.gone })}${btn('lh-recent', 'All files', 'Every file of this project that has versions')}${btn('lh-forget', 'Forget…', 'Delete this file\'s versions', { off: !s.list.length })}</div>${off()}
    <div class="gp-wrap"><div class="gp-layout bc-layout"><div class="gp-side bc-list"><div class="gp-scroll" data-scroll="lh-list">${listHtml(s) || '<p class="hint gp-pad">No versions yet. The next save makes one.</p>'}</div></div>
      <div class="gp-main">${!s.at ? '' : `<div class="gp-bar"><select id="lh-against" aria-label="Compare with"><option value="now" ${s.against === 'now' ? 'selected' : ''}>From this version to the file now</option><option value="before" ${s.against === 'before' ? 'selected' : ''}>What this version changed</option></select><span class="grow"></span>
        ${diffMoveHtml(d || {}, 'local-history')}${btn('lh-split', s.split ? 'Unified' : 'Side by side')}${btn('lh-restore', `${icon('back')} Restore`, 'Make the file this version again', { cls: 'btn-primary' })}</div>
        <div class="gp-scroll gp-diff" data-scroll="lh-diff">${same || diffBodyHtml({ diff: { ...(d || {}), area: 'commit' }, split: s.split })}</div>`}</div></div></div>`;
}
function recentHtml(s) {
  const files = recentShown(s), folder = currentProject()?.codeFolder || '';
  return `<div class="page-head gp-head-bar"><h3>Local history</h3>${folder ? `<span class="bc-title">${esc(baseName(folder.replace(/[\\/]+$/, '')))}</span>` : ''}<span class="grow"></span>${s.recent?.length ? `<input type="text" id="lh-filter" value="${esc(s.filter)}" placeholder="Filter files…" aria-label="Filter files" spellcheck="false"/>` : ''}</div>${off()}
    <p class="hint mb-8">Files saved here or changed on disk while this project is open, the last changed first. Files that Git ignores are kept only when you save them here, and files that usually hold secrets never.</p>
    ${!folder ? '<p class="hint">Choose this project\'s code folder first.</p>' : s.error ? `<p class="error-text">${esc(s.error)}</p>` : !s.recent ? '<p class="hint">Reading…</p>' : files.slice(0, MAX_FILES).map((f) => `<button class="lh-file" data-action="lh-file" data-path="${esc(f.path)}">${icon('file')}<span class="item-name" title="${esc(f.path)}">${esc(f.path)}</span>${f.gone ? '<span class="warn-text">no longer on disk</span>' : ''}<span class="hint">${plural(f.count, 'version')}, ${esc(day(f.at))} ${esc(time(f.at))}</span></button>`).join('') || `<p class="hint">${s.recent.length ? 'No file matches.' : 'Nothing yet. The next save makes the first version.'}</p>`}
    ${files.length > MAX_FILES ? `<p class="hint">${plural(files.length - MAX_FILES, 'more file')}: filter to see them.</p>` : ''}`;
}
export const versionsPageHtml = () => (!versions.path ? recentHtml(versions) : versions.error ? `<div class="page-head"><h3>Local history</h3></div><p class="error-text">${esc(versions.error)}</p>` : versions.list ? fileHtml(versions) : '<p class="hint">Reading…</p>');

export function historySettingsHtml() {
  const h = { ...HISTORY_DEFAULTS, ...DB.settings.localHistory };
  return `<h4 class="section-title">Files</h4>
      <div class="spec-row"><span class="w-110 hint">Local history</span><label><input type="checkbox" id="set-history" ${h.on ? 'checked' : ''}/> Keep earlier versions of files</label>
        <select id="set-history-days" aria-label="How long" ${h.on ? '' : 'disabled'}>${[7, 30, 90, 365].map((n) => `<option value="${n}" ${n === h.days ? 'selected' : ''}>for ${n === 365 ? 'a year' : `${n} days`}</option>`).join('')}</select>
        <button class="btn-ghost small" data-action="open-versions">Show</button></div>
      <p class="hint">Each save, and each change another program makes in the open project, without Git. The texts are kept as they are in this app's own folder, readable only by your user.
        At most 100 versions of a file and 300 MB in all; files over 2 MB are left out.</p>`;
}
