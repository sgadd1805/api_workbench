// Claude on a task that failed: the card below its log (actions/buildfix.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { chatOn, modelName } from '../chats.js';
import { NEXT, changedFiles, fixOf, given, working } from '../buildfix.js';
import { btn, plural } from './gitpage.js';
import { fixRowsHtml, sentBoxHtml } from './review.js';

const lockHtml = (fx) => `<div class="ai-lock">${icon('lock')}<span>Private AWS connection, ${esc(modelName(DB.settings.chat.model))}</span><span class="grow"></span><button class="link-btn" data-action="bf-sent">${fx.view === 'sent' ? 'Back' : 'See what\'s sent'}</button></div>`;
const ended = (t) => (/[.!?]$/.test(t) ? t : `${t}.`);

function sentHtml(fx) {
  const shown = (key, title, text, sub, on) => sentBoxHtml({ title, text, sub, on, off: !key || working(fx), attr: key ? `data-fix-file="${esc(key)}"` : '' });
  return `<h4>What Claude is sent</h4><p class="hint">The command, its output and the files it names. Passwords, keys and tokens are taken out first. Untick a file to leave it out.</p>
    ${fx.output === null ? '<p class="hint" role="status">Collecting…</p>' : `${shown('', 'Output', `${fx.command}\n${fx.output}`, plural(fx.output.split('\n').length, 'line'), true)}${fx.files.map((f) => shown(f.path, f.path, f.text, f.shown.map(([a, b]) => `lines ${a}-${b}`).join(', ') || 'empty', !fx.off.has(f.path))).join('')}${fx.files.length ? '' : '<p class="hint">No source files were found in the output.</p>'}`}`;
}
function editsHtml(fx) {
  return changedFiles(fx).map((f) => fx.edits.filter((e) => e.file === f.path).map((e) => `<div><button class="link-btn mono bf-file" data-action="bf-open" data-file="${esc(f.path)}" data-line="${e.from}" title="Open the file">${esc(f.path)}, line ${e.from}</button>${fixRowsHtml(e)}</div>`).join('')).join('');
}
const testName = (t) => `${t.type}${t.method ? `.${t.method}` : ''}`;
// What Apply led to, by the state of the run after it
function outcome(fx, info) {
  const undo = btn('bf-undo', 'Undo the change', 'Puts the files back as they were'), one = fx.tries === 'test' && fx.test;
  if (fx.after === NEXT) return { title: 'The change is in your files', buttons: `${fx.test ? btn('bf-test', 'Run this test', fx.test.command, { cls: 'btn-primary' }) : ''}${btn('bf-run', 'Run again', '', { cls: fx.test ? 'btn-ghost' : 'btn-primary' })}${undo}` };
  if (info.state === 'failed') return { title: one ? `${testName(fx.test)} still fails` : 'It still fails', bad: true, buttons: `${btn('bf-start', 'Look again', 'Claude reads the new output', { cls: 'btn-primary' })}${undo}` };
  if (info.state === 'stopped' && info.exitCode === 0) return { title: one ? `${testName(fx.test)} passes now` : 'It works now', buttons: `${one ? btn('bf-run', 'Run everything', '', { cls: 'btn-primary' }) : ''}${undo}${btn('bf-close', 'Done')}` };
  if (info.state === 'stopped') return { title: 'Stopped', buttons: `${btn('bf-run', 'Run again', '', { cls: 'btn-primary' })}${undo}` };
  if (info.state === 'ready' && !one) return { title: 'It started this time', buttons: `${undo}${btn('bf-close', 'Done')}` };
  return { title: one ? `Running ${testName(fx.test)}…` : 'Running it again…', buttons: '' };
}
function doneHtml(fx, info) {
  const said = `<div>${esc(fx.text)}</div>`, ask = btn('bf-ask', 'Ask a follow-up', 'Opens a topic in Claude chat');
  if (fx.applied) { const o = outcome(fx, info); return { title: o.title, bad: o.bad, body: `<div class="hint">${esc(fx.title)}</div>${editsHtml(fx)}<div class="ai-row">${o.buttons}${ask}</div>` }; }
  const why = fx.unusable ? 'Claude\'s change doesn\'t fit the files, so it can\'t be applied here. Ask again, or ask a follow-up.' : '';
  return { title: esc(fx.title) || 'Claude looked at it', body: `${said}${editsHtml(fx)}
    <div class="ai-row">${fx.edits.length ? `${btn('bf-apply-run', fx.test ? 'Apply and run this test' : 'Apply and run again', fx.test?.command || '', { cls: 'btn-primary' })}${btn('bf-apply', 'Apply')}` : btn('bf-start', 'Ask again')}${ask}</div>
    ${fx.edits.length ? '<div class="hint">Nothing is changed until you press Apply.</div>' : why ? `<div class="warn-text">${why}</div>` : ''}` };
}
export function buildFixHtml(taskId, info) {
  if (!chatOn()) return '';
  const fx = fixOf(taskId, info); if (info.state !== 'failed' && !fx.applied) return '';
  const card = ({ title, body, bad }) => `<section class="ai-card bf-card" aria-label="Claude on this failure"><div class="ai-log" data-scroll="bf-${esc(taskId)}">${fx.view === 'sent' ? sentHtml(fx) : `<div class="ai-row">${icon(bad ? 'warning' : 'chat', { size: 16 })}<b${working(fx) ? ' role="status"' : ''}>${title}</b></div>${body}`}</div><div class="ai-foot">${lockHtml(fx)}</div></section>`;
  if (working(fx)) return card({ title: fx.state === 'reading' ? 'Collecting the output and the files it names…' : `Claude is reading the output${given(fx).length ? ` and ${plural(given(fx).length, 'file')}` : ''}…`, body: `<div class="ai-row"><span class="hint">This can take a minute or two.</span>${btn('bf-stop', 'Stop')}</div>` });
  if (fx.state === 'failed') return card({ bad: true, title: 'Claude couldn\'t look at this', body: `<div>${esc(ended(fx.problem.text))}${fx.problem.kind === 'unreachable' ? ' Check that your VPN is connected, then try again.' : ''}${fx.problem.unsent ? ' Nothing was sent.' : ''}</div><div class="ai-row">${btn('bf-start', 'Try again', '', { cls: 'btn-primary' })}${btn('chat-setup', 'Chat settings')}</div>` });
  if (fx.state === 'done') return card(doneHtml(fx, info));
  return card({ title: 'Why did this fail?', body: `<div class="ai-row"><span class="hint grow">Claude reads the output and the files it names, and suggests a change when it can.</span>${btn('bf-start', 'Find out', '', { cls: 'btn-primary' })}</div>` });
}
