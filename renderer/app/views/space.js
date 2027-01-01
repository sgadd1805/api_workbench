// Stored data (S.page === 'space'; actions/space.js): what each kind of the app's own data takes, and deleting it.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { btn } from './gitpage.js';
import { retentionHtml, kept } from '../retention.js';

export const space = { sizes: null, error: '', busy: '' };
// [kind, name, what it is, where it's looked at]
export const CACHES = [
  ['pages', 'Page cache', 'What the app\'s own window keeps to start faster.'],
  ['index', 'File index', 'For searching in files. It is built again when a project is opened.'],
  ['logs', 'Live log lines', 'Output of tasks and log sources, held in memory. Tasks keep running.'],
  ['traces', 'Received traces', 'Held in memory.'],
];
export const KEPT = [
  ['history', 'Request history', 'The last 200 requests sent, with their responses.'],
  ['timings', 'Response times', 'What the trend of each request is drawn from. Sends still in the request history count again.'],
  ['runs', 'Recorded runs', 'Logs and settings of recorded tasks, the database snapshots taken for them, the record of preflight checks, and earlier runs of pipelines.', 'open-tasks'],
  ['snapshots', 'Database snapshots', 'The ones you took yourself. Those of recorded runs stay with their run.', 'open-database'],
  ['versions', 'Local history', 'Earlier versions of files. The files themselves stay as they are.', 'open-versions'],
  ['mdhistory', 'Markdown history', 'Which Markdown files you opened, and when. The files themselves stay as they are.', 'open-mdhistory'],
  ['reads', 'Read marks of Story changes', 'Which files you ticked off, with their text at the time.', 'open-stories'],
  ['chats', 'Claude chats', 'The last 500, without passwords and tokens.', 'open-claude'],
  ['knowledge', 'Knowledge', 'The kept copy of what was said in Claude Code sessions, and its index. Sessions that Claude Code has deleted are only here. Keeping them is turned off as well.', 'open-knowledge'],
  ['recordings', 'Meeting recordings', 'The sound, and transcripts if there are any.', 'open-audio'],
];
export const sizeText = (n) => (!n ? 'Empty' : n < 1e3 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`);
export const sumOf = (sizes, kinds) => kinds.reduce((n, [k]) => n + (sizes?.[k]?.bytes || 0), 0);

export function spacePageHtml() {
  const { sizes, busy, error } = space, bytes = (k) => sizes?.[k]?.bytes || 0;
  const row = ([k, name, what, open], end) => `<tr><td><b>${name}</b><div class="hint">${what}</div></td><td class="space-size">${sizes ? sizeText(bytes(k)) : '…'}</td><td class="space-end">${end && open ? btn(open, 'Open') : ''}${end ? btn('space-delete', 'Delete…', '', { data: `data-kind="${k}"`, off: !!busy || !bytes(k) }) : ''}</td></tr>`;
  return `<div class="page-head gp-head-bar"><h3>Stored data</h3><span class="grow"></span>${btn('open-space', '↻', 'Measure again')}</div>${error ? `<p class="error-text">${esc(error)}</p>` : ''}
    ${retentionHtml(sizeText)}
    <div class="space-head"><h4 class="section-title">Caches and logs</h4><span class="hint">${sizes ? sizeText(sumOf(sizes, CACHES)) : ''}</span><span class="grow"></span>${btn('space-clear-caches', `${icon('trash')} ${busy === 'caches' ? 'Clearing…' : 'Clear caches and logs'}`, '', { cls: 'btn-primary', off: !!busy })}</div>
    <p class="hint">Nothing you made is in here. What is needed again is built again.</p>
    <table class="space-table"><tbody>${CACHES.map((x) => row(x, false)).join('')}</tbody></table>
    <div class="space-head"><h4 class="section-title">Kept until you delete it${kept.settings?.on ? ', or automatic cleanup does' : ''}</h4><span class="hint">${sizes ? sizeText(sumOf(sizes, KEPT)) : ''}</span></div>
    <p class="hint">Deleting any of these cannot be undone. A run or a recording that is still going stays.</p>
    <table class="space-table"><tbody>${KEPT.map((x) => row(x, true)).join('')}</tbody></table>
    <p class="hint">Projects, requests, notes, to-dos, test accounts, attached specs and unsaved text are not listed here and are never cleared by it.</p>`;
}
