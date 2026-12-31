// S3 files page (S.page === 's3'): buckets on the left; on the right the open folder and, below it, the start of the open file.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { currentPlace, GENERAL } from '../store.js';
import { awsState, baseName, downloadText, fileRows, prettyText, sizeText } from '../aws.js';
import { awsBarHtml, signInHtml } from './aws.js';
import { btn, when } from './gitpage.js';

const ROWS = 1000, ARCHIVED = /^(GLACIER|DEEP_ARCHIVE)$/;
const placeRow = (bucket, prefix, hint, on) => `<button class="gl-row${on ? ' active' : ''}" data-action="s3-go" data-bucket="${esc(bucket)}" data-prefix="${esc(prefix)}" title="${esc(`s3://${bucket}/${prefix}`)}"><span class="grow"><span class="gl-title">${esc(bucket)}</span>${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</span></button>`;
function listHtml(p, st) {
  const l = st.s3, kept = p.aws.s3Places, found = (l.buckets || []).filter((b) => b.name.includes(l.find)), at = l.open && `${l.open.bucket}/${l.open.prefix}`;
  return `<div class="gl-narrow"><input type="text" id="s3-find" value="${esc(l.typed['s3-find'] ?? l.find)}" placeholder="Bucket, or s3://bucket/folder/" title="Part of a name shows only those buckets. Enter opens a bucket or an address." aria-label="Bucket or S3 address" spellcheck="false"/></div>
    <div class="gp-scroll" data-scroll="s3-list">${kept.length ? `<div class="side-list-title">${p.id === GENERAL ? 'Kept' : 'Kept in this project'}</div>${kept.map((x) => { const i = x.indexOf('/'); return placeRow(x.slice(0, i), x.slice(i + 1), x.slice(i + 1), x === at); }).join('')}<div class="side-list-title">All buckets</div>` : ''}
      ${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p><p class="hint gp-pad">You can still open a bucket: type its name above and press Enter.</p>` : ''}
      ${found.map((b) => placeRow(b.name, '', b.region, l.open?.bucket === b.name && !kept.includes(at))).join('')}
      ${l.loading ? '<p class="hint gp-pad">Reading…</p>' : `${l.buckets && !found.length ? `<p class="hint gp-pad">${l.find ? 'No buckets with this in their name.' : 'No buckets.'}</p>` : ''}${l.next ? `<div class="gp-pad">${btn('s3-more-buckets', 'Show more')}</div>` : ''}`}</div>`;
}

function pathHtml(o) {
  const steps = o.prefix.split('/').slice(0, -1), all = [[o.bucket, ''], ...steps.map((x, i) => [x || '(no name)', `${steps.slice(0, i + 1).join('/')}/`])];
  return all.map(([name, prefix], i) => (i === all.length - 1 ? `<b>${esc(name)}</b>` : `<button class="link-btn" data-action="s3-go" data-bucket="${esc(o.bucket)}" data-prefix="${esc(prefix)}">${esc(name)}</button> / `)).join('');
}
const count = (n, one, many) => (n ? `${n.toLocaleString()} ${n === 1 ? one : many}` : '');
const SORT = [['name', 'By name'], ['new', 'Newest first'], ['big', 'Largest first']];
const sorted = (o) => (o.sort === 'new' ? [...o.files].sort((a, b) => b.changed - a.changed) : o.sort === 'big' ? [...o.files].sort((a, b) => b.size - a.size) : o.files);
function rowsHtml(o) {
  const cut = (key) => esc(key.slice(o.prefix.length));
  return `${o.folders.map((f) => `<button class="gl-row" data-action="s3-go" data-bucket="${esc(o.bucket)}" data-prefix="${esc(f)}"><span class="grow gl-title s3-name">${icon('folder')} ${cut(f)}</span></button>`).join('')}
    ${sorted(o).map((f) => `<button class="gl-row${o.file?.key === f.key ? ' active' : ''}" data-action="s3-file" data-id="${esc(f.key)}" title="${esc(baseName(f.key))}"><span class="grow gl-title">${cut(f.key)}</span>${ARCHIVED.test(f.storage) ? '<span class="gl-chip">archived</span>' : ''}<span class="hint s3-size">${sizeText(f.size)}</span><span class="hint s3-when">${esc(when(f.changed))}</span></button>`).join('')}`;
}
function tableHtml(rows) {
  const [head, ...data] = rows, cells = (r, t) => head.map((_h, i) => `<${t}>${esc(r[i] ?? '')}</${t}>`).join('');
  return `<div class="db-table s3-table"><table><thead><tr>${cells(head, 'th')}</tr></thead><tbody>${data.slice(0, ROWS).map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody></table></div>`;
}
function fileHtml(o) {
  const f = o.file, rows = f.read && f.text ? fileRows(f.key, f.text) : null, table = rows && !o.plain;
  const about = [f.size == null ? '' : sizeText(f.size), f.type, f.zip && 'gzip', f.changed && `changed ${when(f.changed)}`].filter(Boolean).join(', ');
  const shown = table && rows.length - 1 > ROWS ? `The first ${ROWS.toLocaleString()} rows.` : f.cut ? `Only the start of the file${table ? `: ${count(rows.length - 1, 'row', 'rows')}` : ''}. Download it for the rest.` : '';
  const body = f.loading ? '<p class="hint gp-pad">Reading…</p>' : f.error ? `<p class="error-text gp-pad">${esc(f.error)}</p>` : f.text === null ? '<p class="hint gp-pad">This file isn\'t text, so it can\'t be shown here. You can download it.</p>' : !f.text ? '<p class="hint gp-pad">The file is empty.</p>'
    : `${shown ? `<p class="hint gp-pad">${shown}</p>` : ''}${table ? tableHtml(rows) : `<pre class="gl-log" data-scroll="s3-text" tabindex="0">${esc(o.plain || f.cut ? f.text : prettyText(f.text))}</pre>`}`;
  return `<div class="s3-file"><div class="gp-bar"><b class="gl-head">${esc(baseName(f.key))}</b><span class="hint grow">${esc(about)}</span>${rows ? btn('s3-plain', o.plain ? 'As a table' : 'As text') : ''}${btn('s3-copy', 'Copy s3:// address', '', { data: `data-id="${esc(f.key)}"` })}
    ${f.saving ? `<span class="hint" role="status">${f.saving.bytes ? downloadText(f.saving) : 'Downloading…'}</span>${btn('s3-stop', 'Stop')}` : btn('s3-download', 'Download…', 'Save the whole file on this computer', { cls: 'btn-primary' })}${btn('s3-close', '✕', 'Close the file')}</div>${body}</div>`;
}
function openHtml(p, st) {
  const o = st.s3.open; if (!o) return '<p class="hint gp-pad">Choose a bucket from the list.</p>';
  const kept = p.aws.s3Places.includes(`${o.bucket}/${o.prefix}`), n = [count(o.folders.length, 'folder', 'folders'), count(o.files?.length, 'file', 'files')].filter(Boolean).join(', ');
  return `<div class="gp-bar"><span class="grow gl-head">${pathHtml(o)}</span>${btn('s3-copy', 'Copy address', 'The s3:// address of this folder', { data: `data-id="${esc(o.prefix)}"` })}${btn('s3-keep', kept ? '★ Kept' : '☆ Keep in the list', kept ? 'Take it off the list' : `Always show this folder at the top${p.id === GENERAL ? '' : ' for this project'}`)}</div>
    <div class="gp-bar cw-ask"><input type="text" id="s3-begins" value="${esc(o.typed['s3-begins'] ?? o.begins)}" placeholder="Names that begin with…" title="Capitals matter" aria-label="Names that begin with" spellcheck="false"/><select id="s3-sort" aria-label="Order">${SORT.map(([v, t]) => `<option value="${v}" ${v === o.sort ? 'selected' : ''}>${t}</option>`).join('')}</select><span class="hint" role="status">${o.loading ? 'Reading…' : n}${o.next && !o.loading ? ' so far' : ''}</span></div>
    ${o.error ? `<p class="error-text gp-pad">${esc(o.error)}</p>` : ''}
    <div class="gp-scroll s3-files${o.file ? ' s3-half' : ''}" data-scroll="s3-files">${o.files ? `${rowsHtml(o)}${o.next ? `<div class="gp-pad">${o.sort === 'name' ? '' : '<p class="hint">AWS lists files by name, so the order is only of those read so far.</p>'}${btn('s3-more', 'Show more', '', { off: o.loading })}</div>` : !n && !o.loading ? `<p class="hint gp-pad">${o.begins ? 'Nothing here begins with this.' : 'Nothing in here.'}</p>` : ''}` : ''}</div>${o.file ? fileHtml(o) : ''}`;
}

export function s3PageHtml() {
  const p = currentPlace(), st = awsState(p.id);
  if (!st.me) return '<p class="hint gp-pad">Reading…</p>';
  if (!st.me.ready) return `<div class="page-head"><h3>S3 files</h3></div>${signInHtml(st, 'look through your S3 buckets and read the files in them.')}`;
  return `<div class="gp-wrap aws-page">${awsBarHtml(p, st, 's3-refresh')}
    <div class="gp-layout bc-layout gl-changes"><div class="gp-side bc-list">${listHtml(p, st)}</div><div class="gp-main store-main" data-scroll="s3-main">${openHtml(p, st)}</div></div></div>`;
}
