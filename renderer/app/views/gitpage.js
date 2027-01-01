// Git page (S.page === 'git'; actions/gitpage.js): branches, tags and stashes on the left, the commit graph or an open
// file's diff in the middle, and the working tree or the selected commit on the right. While the sidebar shows source
// control (activity.js), the branches and the working tree are there instead. main/gitrepo.js runs git.
import { esc } from '../../shared/html.js';
import { sideBySideHtml, markWords } from '../../shared/diff.js';
import { scrollButtons } from '../autoscroll.js';
import { changeLabel } from '../diffnav.js';
import { icon } from '../../shared/icons.js';
import { currentProject, viewOpen } from '../store.js';
import { gitPage, conflicted, unstagedFiles, stagedFiles, currentBranch, pickedIn, openElsewhere } from '../gitpage.js';
import { layoutGraph } from '../gitgraph.js';
import { copyOf, branchLabel } from '../copies.js';

const ROW = 26, LANE = 14, MAX_LANES = 16, COLORS = 8, MAX_LINES = 4000;
export const plural = (n, what) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;
// One formatter for all: toLocaleString makes a new one per call, which adds up over hundreds of branches and commits.
const WHEN = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });
export const when = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? 'Invalid Date' : WHEN.format(d); };
export const btn = (action, label, title = '', { cls = 'btn-ghost', off = false, data = '' } = {}) => `<button class="${cls} small" data-action="${action}" ${data} ${off ? 'disabled' : ''} title="${esc(title)}">${label}</button>`;

// ---- left: worktrees and other clones, branches, tags, stashes
function copyRow(pg, c) {
  const here = c.path === pg.copies.current, state = c.missing ? 'its folder is gone' : c.error || `${branchLabel(c)}${c.subject ? `: ${c.subject}` : ''}`;
  return `<div class="gp-ref gp-copy${here ? ' active' : ''}${c.missing ? ' gp-missing' : ''}" data-gp-menu="copy" data-path="${esc(c.path)}">
      <button class="gp-ref-name" data-action="gp-copy" data-path="${esc(c.path)}" ${c.missing ? 'disabled' : ''} title="${esc(c.path)}&#10;${esc(state)}${c.locked ? `&#10;Locked${c.lockReason ? `: ${esc(c.lockReason)}` : ''}` : ''}${here || c.missing ? '' : '&#10;Click to move this project to it'}">${here ? '● ' : ''}${esc(c.name)} <span class="hint">${c.missing ? 'gone' : `⎇ ${esc(branchLabel(c))}`}</span></button>
      ${c.changes ? `<span class="hint" title="${plural(c.changes, 'uncommitted file')}">${c.changes}</span>` : ''}${c.ahead || c.behind ? `<span class="hint">${c.ahead ? `↑${c.ahead}` : ''}${c.behind ? `↓${c.behind}` : ''}</span>` : ''}
      <button class="gp-more" data-action="gp-copy-menu" title="Actions for ${esc(c.name)}">⋯</button></div>`;
}
function copiesHtml(pg) {
  if (!pg.copies) return '';
  const { list } = pg.copies, open = !pg.closed.has('copies'), mine = list.filter((c) => !c.clone), others = list.filter((c) => c.clone);
  return `<div class="gp-section-row"><button class="gp-section" data-action="gp-section" data-id="copies" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 11 })} Worktrees and clones <span class="hint">${list.length}</span></button>
      <button class="gp-more" data-action="gp-worktree-new" title="New worktree" ${pg.busy || !pg.overview.head ? 'disabled' : ''}>+</button><button class="gp-more" data-action="gp-copies" title="Move this project, new clone, look for clones">⋯</button></div>
    ${open ? mine.map((c) => copyRow(pg, c)).join('') + (others.length ? `<div class="gp-sub hint">Other clones</div>${others.map((c) => copyRow(pg, c)).join('')}` : '') : ''}`;
}
// The copy and branch the project works in, which opens the list of copies.
const whereHtml = (o) => { const c = copyOf(o.repo); return `${c ? `${esc(c.name)} ` : ''}⎇ ${o.detached ? `detached at ${esc(o.head.slice(0, 7))}` : esc(o.branch)}`; };

function refsHtml(pg) {
  const o = pg.overview, q = pg.refFilter.toLowerCase();
  const section = (id, title, list, row) => {
    const shown = list.filter((x) => !q || (x.name || x.message).toLowerCase().includes(q));
    const open = q ? shown.length > 0 : !pg.closed.has(id);
    return `<button class="gp-section" data-action="gp-section" data-id="${id}" aria-expanded="${open}">${icon(open ? 'chevron-down' : 'chevron-right', { size: 11 })} ${title} <span class="hint">${list.length}</span></button>
      ${open ? shown.slice(0, 500).map(row).join('') : ''}`;
  };
  const ref = (kind) => (b) => `<div class="gp-ref${b.current ? ' active' : ''}" data-gp-menu="ref" data-kind="${kind}" data-name="${esc(b.name)}">
      <button class="gp-ref-name" data-action="gp-ref" data-hash="${esc(b.hash)}" title="${esc(b.name)}${b.upstream ? ` → ${esc(b.upstream)}${b.gone ? ' (gone)' : ''}` : ''} · ${esc(when(b.date))}&#10;${b.at ? `Open in ${esc(b.at.path)}: double-click to go there` : 'Double-click to switch to it'}">${b.current ? '● ' : ''}${esc(b.name)}${b.at ? ` <span class="hint">in ${esc(b.at.name)}</span>` : ''}</button>
      ${b.ahead || b.behind ? `<span class="hint">${b.ahead ? `↑${b.ahead}` : ''}${b.behind ? `↓${b.behind}` : ''}</span>` : ''}
      <button class="gp-more" data-action="gp-ref-menu" title="Actions for ${esc(b.name)}">⋯</button></div>`;
  const stash = (s) => `<div class="gp-ref${pg.sel === s.hash ? ' active' : ''}" data-gp-menu="stash" data-hash="${esc(s.hash)}">
      <button class="gp-ref-name" data-action="gp-select" data-hash="${esc(s.hash)}" title="${esc(s.message)} · ${esc(when(s.date))}">${esc(s.message)}</button>
      <button class="gp-more" data-action="gp-stash-menu" title="Actions for this stash">⋯</button></div>`;
  return `<input type="text" id="gp-ref-filter" value="${esc(pg.refFilter)}" placeholder="Filter branches…" spellcheck="false"/>
    ${q ? '' : copiesHtml(pg)}${section('local', 'Local', o.local.map((b) => ({ ...b, at: openElsewhere(pg, b.name) })), ref('local'))}${section('remote', 'Remote', o.remote, ref('remote'))}
    ${section('stashes', 'Stashes', o.stashes, stash)}${section('tags', 'Tags', o.tags, ref('tag'))}`;
}

// ---- middle: the graph
function laneSvg(row, width, { wip, merge }) {
  const x = (lane) => 9 + lane * LANE, mid = ROW / 2;
  const line = (l) => {
    const a = x(l.from), b = x(l.to), c = `class="gc${l.color % COLORS}"`;
    if (l.half === 'full') return `<path ${c} d="M${a} 0V${ROW}"/>`;
    const [y0, y1] = l.half === 'top' ? [0, mid] : [mid, ROW];
    return `<path ${c} d="${a === b ? `M${a} ${y0}V${y1}` : `M${a} ${y0}C${a} ${y0 + 9} ${b} ${y1 - 9} ${b} ${y1}`}"/>`;
  };
  return `<svg class="gp-lanes" width="${width}" height="${ROW}" aria-hidden="true">${row.lines.map(line).join('')}<circle class="gc${row.color % COLORS}${wip ? ' gp-wip-dot' : ''}" cx="${x(row.lane)}" cy="${mid}" r="${merge ? 3 : 4.5}"/></svg>`;
}

const chip = (r) => `<span class="gp-chip gp-${r.kind}${r.head ? ' gp-head' : ''}" title="${esc(r.name)}">${r.kind === 'tag' ? '⌂ ' : ''}${esc(r.name)}</span>`;

function graphHtml(pg) {
  const o = pg.overview, log = pg.log;
  if (!log) return '<p class="hint gp-pad">Loading commits…</p>';
  const wip = log.connected && o.files.length > 0;
  const list = wip ? [{ hash: 'wip', parents: o.head ? [o.head] : [], refs: [] }, ...log.commits] : log.commits;
  const graph = log.connected ? layoutGraph(list) : null;
  const width = graph ? Math.min(graph.width, MAX_LANES) * LANE + 8 : 0;
  const rows = list.map((c, i) => {
    const isWip = c.hash === 'wip', active = pg.sel === c.hash;
    const lanes = graph ? laneSvg(graph.rows[i], width, { wip: isWip, merge: c.parents.length > 1 }) : '';
    if (isWip) return `<div class="gp-row${active ? ' active' : ''}" id="gp-c-wip" data-action="gp-select" data-hash="wip">${lanes}<span class="gp-subject"><i>Uncommitted changes</i> <span class="hint">${plural(o.files.length, 'file')}</span></span></div>`;
    return `<div class="gp-row${active ? ' active' : ''}${c.hash === o.head ? ' gp-at-head' : ''}" id="gp-c-${c.hash}" data-action="gp-select" data-hash="${esc(c.hash)}" data-gp-menu="commit">${lanes}
      <span class="gp-subject">${c.refs.map(chip).join('')}${esc(c.subject)}</span><span class="gp-author" title="${esc(c.email)}">${esc(c.author)}</span><span class="gp-date">${esc(when(c.date))}</span><code class="gp-hash">${esc(c.hash.slice(0, 7))}</code></div>`;
  }).join('');
  const none = pg.query || pg.file ? 'No commits match.' : 'No commits yet. Stage your files and write the first one.';
  return `${rows || `<p class="hint gp-pad">${none}</p>`}${log.more ? `<div class="gp-pad">${btn('gp-more-commits', 'Load more commits')}</div>` : ''}`;
}

function graphBarHtml(pg) {
  if (pg.file) return `<div class="gp-bar"><span class="grow gp-path">History of <b>${esc(pg.file)}</b></span>${btn('gp-file-history-close', 'Show all commits')}</div>`;
  return `<div class="gp-bar"><select id="gp-scope" aria-label="Commits shown"><option value="all" ${pg.scope === 'all' ? 'selected' : ''}>All branches</option><option value="current" ${pg.scope === 'current' ? 'selected' : ''}>Current branch</option></select>
    <input type="text" id="gp-query" class="grow" value="${esc(pg.query)}" placeholder="Search messages, authors or a commit id" spellcheck="false"/></div>`;
}

// ---- middle: an open file's diff
const AREA = { staged: 'Staged', unstaged: 'Not staged', untracked: 'New file', commit: '' };

// A conflicted file: git's combined diff, whose first two columns say which side a line differs from.
function conflictHtml(text) {
  const lines = text.split('\n'), first = lines.findIndex((l) => l.startsWith('@@@'));
  if (first === -1) return '<p class="hint gp-pad">One side deleted this file. Use Resolve to keep or delete it.</p>';
  let side = '';
  return `<p class="hint gp-pad">Take one side whole with Resolve, or edit the file yourself and then mark it as resolved.</p><div class="gp-lines">${lines.slice(first, first + MAX_LINES).map((l) => {
    if (l.startsWith('@@@')) return `<div class="gp-hunk-head"><code>${esc(l)}</code></div>`;
    const t = l.slice(2), mark = /^(<{7}|\|{7}|={7}|>{7})( |$)/.exec(t)?.[1][0];
    if (mark) side = { '<': 'gp-ours', '|': '', '=': 'gp-theirs', '>': '' }[mark];
    return `<div class="diff-row ${mark ? 'gp-marker' : side}">${esc(t)}</div>`;
  }).join('')}</div>`;
}

// extra: what goes between the lines (views/review.js) → { top: html, below(hunk index, line index): html, under(hunk index): html, for side by side, mark(line): views/coverage.js coverMark() }
export function diffBodyHtml(pg, extra = null) {
  const d = pg.diff, p = d.patch;
  if (d.error) return `<p class="error-text gp-pad">${esc(d.error)}</p>`;
  if (!p) return '<p class="hint gp-pad">Loading…</p>';
  if (p.binary) return '<p class="hint gp-pad">A binary file: there is no text to compare.</p>';
  if (d.conflict && d.text) return conflictHtml(d.text);
  if (!p.hunks.length) return `<p class="hint gp-pad">${p.renamed ? 'Renamed without other changes.' : d.conflict ? 'One side deleted this file. Use Resolve to keep or delete it.' : 'No text changes (an empty file, or only its mode changed).'}</p>`;
  // Lines can be moved only while the patch shown is all of it and applies on its own.
  const live = d.area !== 'commit' && !d.truncated && !d.conflict && !p.renamed;
  let shown = 0;
  return (extra?.top || '') + p.hunks.map((h, i) => {
    if (shown > MAX_LINES) return '';
    shown += h.lines.length;
    const picked = live ? pickedIn(pg, i) : null, what = picked ? plural(picked.size, 'line') : 'hunk', data = { data: `data-hunk="${i}"`, off: !!pg.busy };
    const actions = !live ? '' : d.area === 'staged' ? btn('gp-hunk-unstage', `Unstage ${what}`, '', data)
      : `${btn('gp-hunk-stage', `Stage ${what}`, '', data)}${d.area === 'unstaged' ? btn('gp-hunk-discard', `Discard ${what}`, 'Throw these edits away (can be undone)', data) : ''}`;
    if (!h.marked) { markWords(h.lines); h.marked = true; }
    const text = (l) => (l.words ? l.words.map((w) => (w.changed ? `<span class="diff-word">${esc(w.text)}</span>` : esc(w.text))).join('') : esc(l.text));
    const line = (l, k) => {
      const on = !!picked?.has(k), pick = live && l.type !== 'same' ? ` data-action="gp-line" data-hunk="${i}" data-line="${k}" role="checkbox" aria-checked="${on}" tabindex="-1"` : '';
      const m = extra?.mark?.(l);
      return `<div class="diff-row${l.type === 'add' ? ' diff-add' : l.type === 'del' ? ' diff-del' : ''}${on ? ' gp-picked' : ''}${m ? ` ${m.cls}" data-cover-line="${m.line}` : ''}"${pick}>${m ? m.tag : ''}<span class="diff-ln">${l.a ?? ''}</span><span class="diff-ln">${l.b ?? ''}</span><span class="diff-sign">${{ add: '+', del: '-', same: ' ' }[l.type]}</span>${text(l)}${l.noEol ? '<span class="hint"> (no newline at end)</span>' : ''}</div>${extra ? extra.below(i, k) : ''}`;
    };
    return `<div class="gp-hunk"><div class="gp-hunk-head"><code class="grow">${esc(h.head)}</code>${actions}</div>${pg.split ? sideBySideHtml(h.lines, { mark: extra?.mark }) + (extra ? extra.under(i) : '') : `<div class="gp-lines">${h.lines.map(line).join('')}</div>`}</div>`;
  }).join('') + (d.truncated || shown > MAX_LINES ? '<p class="warn-text gp-pad">This diff is too long to show in full.</p>' : '');
}

// Between a diff's changes, and scrolling by itself. id: of the scrolling list (autoscroll.js)
export const diffMoveHtml = (d, id) => `<span class="hint diff-at">${changeLabel(d)}</span>${btn('diff-step', icon('chevron-up'), 'Previous change (Shift+F7)', { data: 'data-step="-1"' })}${btn('diff-step', icon('chevron-down'), 'Next change, then the next file (F7)', { data: 'data-step="1"' })}
      ${scrollButtons(id)}`;

function diffHtml(pg) {
  const d = pg.diff;
  const hint = d.area !== 'commit' && d.patch?.hunks.length && !pg.split ? '<span class="hint">Click changed lines to choose only those</span>' : '';
  return `<div class="gp-bar">${btn('gp-diff-close', `${icon('back')} Graph`, 'Back to the commits (Esc)')}
      <span class="grow gp-path" title="${esc(d.file)}"><b>${esc(d.file)}</b> <span class="hint">${AREA[d.area] || esc((d.hash || '').slice(0, 7))}</span></span>${hint}
      ${diffMoveHtml(d, 'diff')}${btn('gp-file-history', 'File history', 'Commits that changed this file', { off: d.area === 'untracked' })}
      ${btn('gp-split', pg.split ? 'Unified' : 'Side by side')}</div>
    <div class="gp-scroll gp-diff" data-scroll="diff">${diffBodyHtml(pg)}</div>`;
}

// ---- right: the working tree
const STATUS = { M: 'Changed', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', '?': 'New' };
// Whether a row of a file list is the open diff's.
export const isOpenIn = (pg, file, area) => !!pg.diff && pg.diff.file === file && pg.diff.area === area;
export function fileRow(pg, f, area, letter, buttons = '', action = 'gp-file') {
  const slash = f.path.lastIndexOf('/') + 1;
  const active = isOpenIn(pg, f.path, area);
  const count = f.added == null ? '' : `<span class="gp-count"><span class="status-ok">+${f.added}</span> <span class="status-err">-${f.removed}</span></span>`;
  return `<div class="gp-file${active ? ' active' : ''}" data-file="${esc(f.path)}" data-area="${area}"${action === 'gp-file' ? ' data-gp-menu="file"' : ''}>
    <button class="gp-file-name" data-action="${action}" title="${esc(f.from ? `${f.from} → ${f.path}` : f.path)}"><b class="gp-st gp-st-${letter === '?' ? 'A' : letter}" title="${STATUS[letter] || ''}">${letter === '?' ? '+' : esc(letter)}</b><span class="gp-base">${esc(f.path.slice(slash))}</span><span class="hint gp-dir">${esc(f.path.slice(0, slash))}</span></button>${count}${buttons}</div>`;
}

function operationHtml(pg) {
  const o = pg.overview, left = conflicted(o).length, off = !!pg.busy;
  if (!o.operation) return '';
  const name = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' }[o.operation];
  return `<div class="gp-op"><b>${name} under way</b><p class="hint">${left ? `${plural(left, 'file')} with conflicts. Settle each one, then continue.` : 'No conflicts left.'}</p>
    <div class="spec-row">${btn('gp-op', 'Continue', '', { cls: 'btn-primary', off: off || left > 0, data: 'data-step="continue"' })}${o.operation === 'merge' ? '' : btn('gp-op', 'Skip this commit', '', { off, data: 'data-step="skip"' })}${btn('gp-op', 'Abort', 'Go back to how it was before', { off, data: 'data-step="abort"' })}</div></div>`;
}

function filesHtml(pg) {
  const o = pg.overview, off = !!pg.busy, conflicts = conflicted(o), unstaged = unstagedFiles(o), staged = stagedFiles(o);
  const small = (action, label, title) => `<button class="gp-more" data-action="${action}" title="${title}" ${off ? 'disabled' : ''}>${label}</button>`;
  const head = (title, n, extra = '') => `<div class="gp-list-head"><span class="grow">${title} <span class="hint">${n}</span></span>${extra}</div>`;
  const conflictRows = conflicts.map((f) => fileRow(pg, f, 'unstaged', '!', `<button class="btn-ghost small" data-action="gp-conflict-menu">Resolve ▾</button>`)).join('');
  return `${conflicts.length ? head('Conflicts', conflicts.length) + conflictRows : ''}
      ${head('Not staged', unstaged.length, unstaged.length ? `${btn('gp-discard-all', 'Discard all', '', { off })}${btn('gp-stage-all', 'Stage all', '', { off })}` : '')}
      ${unstaged.map((f) => fileRow(pg, f, f.untracked ? 'untracked' : 'unstaged', f.untracked ? '?' : f.y, small('gp-file-menu', '⋯', 'More') + small('gp-stage', '+', 'Stage'))).join('')}
      ${head('Staged', staged.length, staged.length ? btn('gp-unstage-all', 'Unstage all', '', { off }) : '')}
      ${staged.map((f) => fileRow(pg, f, 'staged', f.x, small('gp-file-menu', '⋯', 'More') + small('gp-unstage', '−', 'Unstage'))).join('')}
      ${o.files.length ? '' : '<p class="hint gp-pad">No changes: the working tree is clean.</p>'}`;
}

function commitBoxHtml(pg) {
  const o = pg.overview, off = !!pg.busy, staged = stagedFiles(o), cur = currentBranch(o);
  const pushed = pg.amend && cur?.upstream && !cur.gone && cur.ahead === 0;
  const canCommit = !off && pg.message.trim() && (staged.length || pg.amend) && !conflicted(o).length;
  return o.operation ? '' : `<div class="gp-commit"><textarea id="gp-message" rows="4" placeholder="Commit message (first line is the summary)" spellcheck="true">${esc(pg.message)}</textarea>
      <label class="hint"><input type="checkbox" id="gp-amend" ${pg.amend ? 'checked' : ''} ${o.head ? '' : 'disabled'}/> Amend the last commit</label>
      ${pushed ? '<p class="warn-text">The last commit is already pushed. Amending it means a force push afterwards.</p>' : ''}
      ${btn('gp-commit', pg.amend ? 'Amend commit' : `Commit${staged.length ? ` ${plural(staged.length, 'file')}` : ''}${o.detached ? '' : ` to ${esc(o.branch)}`}`, 'Ctrl+Enter / ⌘Enter in the message', { cls: 'btn-primary', off: !canCommit })}</div>`;
}

const changesHtml = (pg) => `${operationHtml(pg)}<div class="gp-scroll" data-scroll="changes">${filesHtml(pg)}</div>${commitBoxHtml(pg)}`;

// What to show instead of a repository, or '' when there is one.
export function noRepoHtml(p) {
  if (!p) return '<p class="hint">Select a project first.</p>';
  if (!p.codeFolder) return `<p class="mb-8 hint">Choose the folder that holds this project's code.</p>${btn('gp-folder', 'Choose code folder…', '', { cls: 'btn-primary' })}`;
  const pg = gitPage(p.codeFolder), notRepo = /not a git repository/i.test(pg.error);
  if (pg.overview) return '';
  return pg.error ? `<p class="mb-8 ${notRepo ? 'hint' : 'error-text'}">${notRepo ? `${esc(p.codeFolder)} is not a git repository yet.` : esc(pg.error)}</p><div class="spec-row wrap">${notRepo ? btn('gp-init', 'Create a repository here', 'git init', { cls: 'btn-primary' }) : btn('gp-refresh', 'Try again')}${btn('gp-folder', 'Choose another folder…')}</div>` : '<p class="hint">Reading the repository…</p>';
}

// The sidebar's Source control view.
export function gitSideHtml() {
  const p = currentProject(), none = noRepoHtml(p);
  if (none) return `<div class="gp-pad">${none}</div>`;
  const pg = gitPage(p.codeFolder);
  return `<div class="gp-where"><button class="gp-branch" data-action="gp-copies" title="${esc(pg.overview.repo)}&#10;Move this project to another worktree or clone">${whereHtml(pg.overview)} ▾</button></div>${operationHtml(pg)}${commitBoxHtml(pg)}<div class="gp-scroll" data-scroll="side-git">${filesHtml(pg)}<div class="gp-refs">${refsHtml(pg)}</div></div>`;
}

// ---- right: the selected commit
function commitHtml(pg) {
  const c = pg.commit;
  if (!c) return '<p class="hint gp-pad">Loading…</p>';
  if (c.error) return `<p class="error-text gp-pad">${esc(c.error)}</p>`;
  const [subject, ...body] = c.message.split('\n'), stash = pg.overview.stashes.some((s) => s.hash === c.hash);
  return `<div class="gp-scroll" data-scroll="commit"><div class="gp-pad" data-hash="${esc(c.hash)}">
      <div class="gp-title">${esc(subject)}</div>${body.join('\n').trim() ? `<pre class="gp-body">${esc(body.join('\n').trim())}</pre>` : ''}
      <p class="hint">${esc(c.author)} &lt;${esc(c.email)}&gt;<br/>${esc(when(c.date))}${c.committer !== c.author ? `<br/>Committed by ${esc(c.committer)}, ${esc(when(c.committed))}` : ''}</p>
      <p class="hint"><code>${esc(c.hash.slice(0, 12))}</code>${c.parents.length && !stash ? ` · parent${c.parents.length > 1 ? 's' : ''} ${c.parents.map((p) => `<button class="gp-link" data-action="gp-select" data-hash="${esc(p)}"><code>${esc(p.slice(0, 7))}</code></button>`).join(' ')}` : ''}</p>
      <div class="spec-row">${stash ? btn('gp-stash-menu', 'Stash actions ▾') : btn('gp-commit-menu', 'Commit actions ▾', 'Branch, tag, cherry-pick, revert, reset')}</div></div>
      <div class="gp-list-head"><span class="grow">${plural(c.files.length, 'file')} changed</span></div>
      ${c.files.slice(0, 1000).map((f) => fileRow(pg, f, 'commit', f.status)).join('')}</div>`;
}

// The middle of the page, which is all that changes with the open file (actions/gitpage.js redrawDiff).
export const gitMainHtml = (pg) => (pg.diff ? diffHtml(pg) : `${graphBarHtml(pg)}<div class="gp-scroll" data-scroll="graph">${graphHtml(pg)}</div>`);

export function gitPageHtml() {
  const p = currentProject();
  const head = (extra = '') => `<div class="page-head gp-head-bar"><h3>Git${p ? `: ${esc(p.name)}` : ''}</h3>${extra}</div>`;
  const none = noRepoHtml(p);
  if (none) return head() + none;
  const pg = gitPage(p.codeFolder), o = pg.overview, side = viewOpen('git'), detail = pg.sel !== 'wip' || !side;
  const cur = currentBranch(o), off = !!pg.busy;
  const count = (n, arrow) => (n ? ` ${arrow}${n}` : '');
  const bar = `<button class="gp-branch" data-action="gp-copies" title="${esc(o.repo)}&#10;Move this project to another worktree or clone">${whereHtml(o)} ▾</button>
    <span class="grow">${pg.busy ? `<span class="hint">${esc(pg.busy)}…</span>` : ''}</span>
    ${btn('gp-fetch', 'Fetch', 'git fetch --all --prune', { off: off || !o.remotes.length })}
    <span class="gp-group">${btn('gp-pull', `Pull${count(cur?.behind, '↓')}`, 'Bring in the upstream branch', { off: off || !cur?.upstream || cur.gone })}${btn('gp-pull-menu', '▾', 'Ways to pull', { off: off || !cur?.upstream || cur.gone })}</span>
    <span class="gp-group">${btn('gp-push', `Push${count(cur?.ahead, '↑')}`, cur?.upstream && !cur.gone ? `Push ${cur.name}` : 'Push this branch for the first time', { off: off || !cur || !o.remotes.length })}${btn('gp-push-menu', '▾', 'More ways to push', { off: off || !cur || !o.remotes.length })}</span>
    ${btn('gp-branch', 'New branch', '', { off })}${btn('gp-stash', 'Stash', 'Put the uncommitted changes aside', { off: off || !o.files.length || !o.head })}
    ${btn('gp-select', `Changes (${o.files.length})`, 'Show uncommitted changes', { data: 'data-hash="wip"' })}${btn('gp-refresh', '↻', 'Refresh')}`;
  return head(bar) + `${pg.error ? `<div class="gp-error"><pre class="grow">${esc(pg.error)}</pre>${btn('gp-error-close', '✕', 'Dismiss')}</div>` : ''}
    <div class="gp-wrap"><div class="gp-layout${side ? ' gp-bare' : ''}${detail ? '' : ' gp-wide'}">${side ? '' : `<div class="gp-refs gp-scroll" data-scroll="refs">${refsHtml(pg)}</div>`}
      <div class="gp-main">${gitMainHtml(pg)}</div>
      ${detail ? `<div class="gp-side">${pg.sel === 'wip' ? changesHtml(pg) : commitHtml(pg)}</div>` : ''}</div></div>`;
}
