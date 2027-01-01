// The Release check page (S.page === 'releasecheck'; actions/releasecheck.js): a story and a release, whether all of it is in there, and what is missing.
import { esc } from '../../shared/html.js';
import { GENERAL, currentPlace } from '../store.js';
import { baseName } from '../files.js';
import { ticketsShown, titleOf } from '../rally.js';
import { comesWith, commitSays, commitsShown, databaseSays, fileName, onDay, pickCommand, refKey, releaseCheckOf, settingSays, settingWhere, verdictOf } from '../releasecheck.js';
import { btn, when } from './gitpage.js';

const two = (a, b, mono = false) => `<span${mono ? ' class="sc-value"' : ''}>${a}</span>${b ? `<span class="hint sc-sub">${b}</span>` : ''}`;
const says = ([what, cls, why]) => `<td class="sc-why"><b class="${cls}">${esc(what)}</b><span class="hint sc-sub">${esc(why)}</span></td>`;
const tableHtml = (cls, heads, rows) => `<div class="db-table lb-table sc-table rk-table ${cls}"><table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const code = (h) => `<span class="sc-value">${h.slice(0, 7)}</span>`;

function commitRow(c, open, hasMain) {
  const main = c.onMain ? esc(onDay(c.landed)) || 'Yes' : c.state === 'only' ? '<span class="hint">no</span>' : `<span class="hint">not yet${c.branch ? `, on ${esc(c.branch)}` : ''}</span>`;
  return `<tr class="lb-row${c.hash === open ? ' active' : ''}" data-action="rk-open" data-hash="${c.hash}" tabindex="0"><td>${two(esc(c.subject), `${code(c.hash)} ${esc(c.author)}, ${esc(onDay(c.date))}`)}</td>${hasMain ? `<td>${main}</td>` : ''}${says(commitSays(c))}</tr>`;
}
const lineHtml = (l, side) => `<div class="rk-line ${l[0] === '+' ? 'rk-add' : 'rk-cut'}"><span class="hint">${side}</span><span>${esc(l)}</span></div>`;
function openHtml(c, ck) {
  const p = currentPlace(), onGit = p.id !== GENERAL && p.codeFolder === ck.folder, commitBtn = (h, title) => (onGit ? btn('rk-commit', `Open ${h.slice(0, 7)}`, title, { data: `data-hash="${h}"` }) : btn('rk-copy-id', `Copy ${h.slice(0, 7)}`, 'Copies the whole commit id', { data: `data-hash="${h}"` }));
  const d = ck.lines, title = `<div class="spec-row wrap"><b>${esc(c.subject)}</b><span class="grow"></span>${commitBtn(c.hash, 'Shows it on the Git page')}${c.by && c.by.hash !== c.hash ? commitBtn(c.by.hash, c.by.subject) : ''}${btn('rk-close', '✕', 'Close')}</div>`;
  const body = c.state !== 'changed' ? '' : c.together ? '<p class="hint">Several commits were cherry-picked as one, so what differs isn\'t told for each. Open both to compare them.</p>' : !d ? '<p class="hint" role="status">Comparing…</p>' : d.error ? `<p class="error-text">${esc(d.error)}</p>`
    : `<p class="hint">Lines that only one of the two commits changes. Someone may have solved a conflict here.</p>${d.files.map((f) => `<div class="rk-file mono">${esc(f.file)}</div><div class="rk-lines">${f.main.map((l) => lineHtml(l, 'main')).join('')}${f.release.map((l) => lineHtml(l, 'release')).join('')}</div>`).join('')}${d.more ? '<p class="hint">There are more; open the commits to see all.</p>' : ''}`;
  return `<div class="db-rule lb-open">${title}${body}</div>`;
}

const databaseRow = (x) => `<tr><td>${two(esc(x.id || fileName(x.file)), esc(x.id ? x.does : 'SQL file'), true)}</td><td title="${esc(x.file)}">${two(esc(fileName(x.file)), esc(comesWith(x.commit)))}</td>${says(databaseSays(x))}</tr>`;
function settingRow(x) {
  const [a, b] = settingWhere(x), value = x.read ? esc(`${/\.(java|kt)$/i.test(x.read.file) ? 'read' : 'used'} in ${fileName(x.read.file)}, line ${x.read.line}`) : x.hidden ? '<span title="Secret: compared, but not shown" aria-label="hidden">••••••••</span>' : `<span class="sc-value">${esc(x.value || '(empty)')}</span>`;
  return `<tr><td>${two(esc(x.name), value, true)}</td><td title="${esc(x.file || x.read.file)}">${two(x.read ? `<span class="hint">${esc(a)}</span>` : esc(a), esc(b))}</td>${says(settingSays(x))}</tr>`;
}

function resultHtml(ck) {
  const r = ck.result, [word, cls, sentence, needs] = verdictOf(r), name = titleOf(r.story)?.name || '', there = `In ${r.release}`, open = r.commits.find((c) => c.hash === ck.open); ticketsShown([r.story]);
  return `<div class="sc-box" role="status"><p><b class="${cls} rk-word">${esc(word)}</b> <b>${esc(`${r.story}${name ? ` ${name}` : ''}`)}</b>: ${esc(sentence)}</p>${needs ? `<p class="hint">${esc(needs)}</p>` : ''}</div>
    ${r.warnings.map((w) => `<p class="warn-text">⚠ ${esc(w)}</p>`).join('')}
    ${r.commits.length ? `<div class="spec-row rk-head"><h4>Commits</h4><span class="grow"></span>${pickCommand(r) ? btn('rk-command', 'Copy the cherry-pick command', 'For the missing ones, the oldest first. Nothing is run') : ''}</div>${tableHtml('', ['Commit', ...(r.main ? [`On ${r.main}`] : []), there], commitsShown(r).map((c) => commitRow(c, ck.open, !!r.main)))}<div id="rk-open">${open ? openHtml(open, ck) : ''}</div>` : ''}
    ${r.database.length ? `<h4 class="rk-head">Database changes <span class="hint">in the missing commits</span></h4>${tableHtml('rk-needs', ['Changeset', 'File', there], r.database.map(databaseRow))}` : ''}
    ${r.settings.length ? `<h4 class="rk-head">Settings <span class="hint">that the missing commits add or read</span></h4>${tableHtml('rk-needs', ['Setting', 'Where', there], r.settings.map(settingRow))}` : ''}`;
}

export function releaseCheckPageHtml() {
  const p = currentPlace(), ck = releaseCheckOf(p.id), { refs } = ck, r = ck.result, now = refKey(ck.release);
  const title = `Release check${p.id === GENERAL ? '' : `: ${esc(p.name)}`}`, ready = !!(ck.folder && ck.story.trim() && ck.release);
  if (!ck.folder) return `<div class="sc-page"><div class="page-head"><h3>${title}</h3></div><p class="mb-8 hint">Shows whether all of a story is in a release branch, and what is missing. Choose the folder that holds the code.</p>${btn('rk-choose', 'Choose code folder…', '', { cls: 'btn-primary' })}</div>`;
  const group = (label, list) => (list.length ? `<optgroup label="${label}">${list.map((b) => `<option value="${esc(refKey(b))}" ${refKey(b) === now ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</optgroup>` : '');
  return `<div class="sc-page"><div class="page-head jc-title"><h3>${title}</h3><span class="grow"></span>${btn('rk-options', 'Options…', 'Which branches are releases, and more files with settings')}${r ? btn('rk-copy', 'Copy as text') : ''}${btn('rk-check', ck.run ? 'Checking…' : r ? 'Check again' : 'Check', '', { cls: 'btn-primary', off: !ready || !!ck.run })}</div>
    <div class="spec-row wrap rk-ask">${ck.folders.length > 1 ? `<select id="rk-folder" aria-label="Whose code">${ck.folders.map((f) => `<option value="${esc(f)}" ${f === ck.folder ? 'selected' : ''} title="${esc(f)}">${esc(baseName(f))}</option>`).join('')}</select>` : ''}<label for="rk-story">Story</label><input type="text" id="rk-story" value="${esc(ck.story)}" placeholder="US1234, or a branch" spellcheck="false" autocomplete="off"/>
      <label for="rk-release">is in</label><select id="rk-release" ${refs ? '' : 'disabled'}>${refs ? `${ck.release ? '' : '<option value="">Choose a branch or tag…</option>'}${group('Releases', refs.releases)}${group('Other branches', refs.others)}${group('Tags', refs.tags)}` : '<option>Reading the branches…</option>'}</select>
      ${refs?.canFetch ? `<span class="hint">${refs.fetched ? `Last fetched ${esc(when(refs.fetched))}` : 'Not fetched since it was cloned'}</span>${btn('rk-fetch', ck.fetching ? 'Fetching…' : 'Fetch', 'Gets new commits from the remote, as git fetch does', { off: ck.fetching })}` : ''}</div>
    ${ck.error ? `<p class="error-text">${esc(ck.error)}</p>` : ''}${ck.run ? '<p class="hint" role="status">Looking for the story\'s commits…</p>' : r ? resultHtml(ck) : ''}
    <p class="hint rk-foot">Your branches and files aren't changed. Commits are found by the story's number in their message and on its branches.</p></div>`;
}
