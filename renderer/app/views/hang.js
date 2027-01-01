// "Why does it hang?" (S.page === 'hang'): choosing a Java program, then what is stuck in it, Claude's explanation and all its threads (actions/hang.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB, currentPlace, places } from '../store.js';
import { chatOn, modelName, offlineHint, wayName } from '../chats.js';
import { taskInfo } from '../tasks.js';
import { KINDS, frameText, shownStack, who } from '../threads.js';
import { RATES, TIMES, fitting, hangOf, hangTitle, isJava, working } from '../hang.js';
import { btn, plural } from './gitpage.js';
import { sentBoxHtml } from './review.js';

const ended = (t) => (!t || /[.!?…]$/.test(t) ? t : `${t}.`);
const section = (name, title, body, more = '') => `<section class="jc-part" aria-label="${title}"><div class="jc-head">${icon(name, { size: 16 })}<h4 class="grow">${title}</h4>${more}</div>${body}</section>`;
const frameBtn = (f) => (f.file && f.line ? `<button class="link-btn mono" data-action="hang-frame" data-frame="${esc(f.text)}" title="${esc(f.text)}">${esc(frameText(f))}</button>` : `<span class="mono" title="${esc(f.text)}">${esc(frameText(f))}</span>`);

// On a running task that may be Java (views/tasks.js)
export const hangButtonHtml = (t, on) => (on && isJava(t.command) ? '<button class="btn-ghost small" data-action="hang-task" title="Looks at what each of its threads is doing. It goes on running">Why does it hang?</button>' : '');

// ---- choosing a program
function programHtml(x) {
  const t = x.task && !x.tool && places().flatMap((p) => p.tasks).find((y) => y.id === x.task), port = t && taskInfo(t.id).port;
  return `<div class="jc-row hang-pick"><div class="grow"><b>${esc(t?.name || x.name)}</b> <span class="hint">${x.tool ? 'a build tool or an editor' : t ? 'started here as a task' : 'started outside the app'}</span><div class="hint mono hang-main" title="${esc(x.main)}">${esc(x.main)}</div></div><span class="hint">${port ? `port ${esc(port)}, ` : ''}process ${x.pid}</span>${btn('hang-pid', 'Look at it', '', { cls: 'btn-primary', data: `data-pid="${x.pid}"` })}</div>`;
}
function chooseHtml(h) {
  const { list } = h, own = list.programs.filter((x) => !x.tool), tools = list.programs.filter((x) => x.tool), shown = [...own].sort((a, b) => !!b.task - !!a.task || a.name.localeCompare(b.name));
  const running = !list.state || (list.state === 'reading' && !list.programs.length) ? `<p class="hint" role="status">${list.state ? 'Looking for running services…' : 'Press Refresh to look for them.'}</p>`
    : list.error ? `<p class="error-text">${esc(ended(list.error))}</p>${list.kind === 'jdk' ? `<div class="ai-row">${btn('hang-jdk', 'Choose the JDK\'s folder…')}</div>` : ''}`
      : `${shown.length || h.tools ? `<div class="jc-box">${[...shown, ...(h.tools ? tools : [])].map(programHtml).join('')}</div>` : '<p class="hint">None is running that this app can see. It sees the ones that you started, not those in Docker or of another user.</p>'}${tools.length ? `<p class="hint">${tools.length === 1 ? '1 other belongs' : `${tools.length} others belong`} to Maven, Gradle or an editor. <button class="link-btn" data-action="hang-tools">${h.tools ? 'Hide' : 'Show'} ${tools.length === 1 ? 'it' : 'them'}</button></p>` : ''}`;
  return `<div class="page-head jc-title"><h3>Why a Java service hangs</h3><span class="grow"></span>${btn('hang-list', list.state === 'reading' ? 'Looking…' : 'Refresh', '', { off: list.state === 'reading' })}</div>
    <p class="hint">Takes thread dumps: lists of what every thread is doing at that moment. The service goes on running. Look while it hangs.</p>${h.note ? `<p class="warn-text" role="status">${esc(h.note)}</p>` : ''}
    ${section('run', 'Java running on this computer', running)}
    ${section('globe', 'A service with Spring Boot Actuator', `<div class="ai-row hang-line"><input type="text" id="hang-base" class="grow mono" value="${esc(h.base)}" placeholder="http://localhost:8080/actuator" aria-label="Actuator address" spellcheck="false"/>${btn('hang-actuator', 'Look at it')}</div><p class="hint">For one in Docker or on a server. It must allow its <span class="mono">threaddump</span> address (<span class="mono">management.endpoints.web.exposure.include</span>), and have a thread free to answer.</p>`)}
    ${section('file', 'A thread dump you already have', `<div class="ai-row">${btn('hang-file', 'Open a file…')}${btn('hang-paste', 'Paste one…')}</div><p class="hint">What <span class="mono">jstack</span> or <span class="mono">jcmd</span> printed, or a log that holds some.</p>`)}`;
}

// ---- Claude
function sentHtml(ai) {
  const box = (x) => sentBoxHtml({ title: x.title, sub: x.sub, text: x.text, on: !ai.off.has(x.key), off: working(ai) || x.key === 'found', attr: `data-hang-part="${esc(x.key)}"` });
  return `<h4>What Claude is sent</h4><p class="hint">Passwords, keys and tokens are taken out first. Untick what to leave out.</p>${ai.parts ? ai.parts.map(box).join('') : '<p class="hint" role="status">Collecting…</p>'}`;
}
function answerHtml(a) {
  const line = (k, v) => (v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : '');
  return `<div class="ai-row jc-answer">${icon('chat', { size: 16 })}<b class="grow">${esc(a.title) || 'Claude looked at it'}</b><span class="jc-rate jc-${a.sure}">${RATES[a.sure]}</span></div><div>${esc(a.text)}</div>
    <dl class="jc-points">${line('To repair it', a.fix)}${line('Separate from it', a.other)}${line('To be sure', a.check)}</dl>
    <div class="ai-row">${a.place ? btn('hang-place', `Open ${esc(a.place.path.split('/').pop())}, line ${a.place.line}`, a.place.path, { cls: 'btn-primary' }) : ''}${btn('hang-ask', 'Ask a follow-up', 'Opens a topic in Claude chat')}${btn('hang-copy', 'Copy as text')}${btn('hang-explain-again', 'Explain it again')}</div>`;
}
function claudeHtml(h) {
  if (!chatOn()) return '<p class="hint jc-off">Claude can explain what is below, once <button class="link-btn" data-action="chat-setup">Claude chat is set up</button>.</p>';
  const { ai } = h, body = () => {
    if (ai.view === 'sent') return sentHtml(ai);
    if (working(ai)) return `<div class="ai-row" role="status">${icon('chat', { size: 16 })}<b>${ai.state === 'reading' ? 'Collecting the code…' : 'Claude is looking at the threads…'}</b></div><div class="ai-row"><span class="hint">This can take a minute or two.</span>${btn('hang-explain-stop', 'Stop')}</div>`;
    if (ai.state === 'failed') return `<div class="ai-row">${icon('warning', { size: 16 })}<b>Claude couldn't explain it</b></div><div>${esc(ended(ai.problem.text))}${offlineHint(ai.problem.kind)}${ai.problem.unsent ? ' Nothing was sent.' : ''}</div><div class="ai-row">${btn('hang-explain', 'Try again', '', { cls: 'btn-primary' })}${btn('chat-setup', 'Chat settings')}</div>`;
    if (ai.state === 'done') return answerHtml(ai.answer);
    return `<div class="ai-row">${icon('chat', { size: 16 })}<b class="grow">Have Claude explain it</b>${btn('hang-explain', 'Explain it', '', { cls: 'btn-primary' })}</div><div class="hint">It is sent what is below, the stacks of those threads and the code they are in. Passwords, keys and tokens are taken out first.</div>`;
  };
  return `<section class="ai-card jc-card" aria-label="Claude on why it hangs"><div class="ai-log">${body()}</div><div class="ai-foot"><div class="ai-lock">${icon('lock')}<span>${wayName()}, ${esc(modelName(DB.settings.chat.model))}.</span><span class="grow"></span><button class="link-btn" data-action="hang-sent">${ai.view === 'sent' ? 'Back' : ai.state === 'done' ? 'See what was sent' : 'See what\'s sent'}</button></div></div></section>`;
}

// ---- what was seen
const lineHtml = (parts) => `<div class="hint">${parts.map((x) => (typeof x === 'string' ? esc(x) : x ? frameBtn(x) : 'its code')).join('')}</div>`;
const findingHtml = (f) => `<div class="jc-row"><b class="hang-label hang-${f.level}">${f.label}</b><div class="grow"><b>${esc(f.title)}</b>${f.lines.map(lineHtml).join('')}</div></div>`;
const some = (threads) => esc(who(threads));
// Virtual threads without a name that have the same stack are one entry.
function stacks(threads) {
  const same = new Map(); for (const t of threads) { const k = t.unnamed ? shownStack({ ...t, name: '' }) : t; if (!same.has(k)) same.set(k, []); same.get(k).push(t); }
  const all = [...same.values()], one = (l) => (l[0].kind === 'start' ? `<p class="hint">${esc(who(l))}: not run yet, so there is no stack.</p>` : `<pre class="jc-lines">${esc(shownStack(l.length > 1 ? { ...l[0], name: who(l) } : l[0]))}</pre>`);
  return all.slice(0, 20).map(one).join('') + (all.length > 20 ? `<p class="hint">And ${all.slice(20).flat().length} more.</p>` : '');
}
const MOST_IDLE = 300;
const rowHtml = (id, threads, kind, where) => `<details class="hang-group" data-key="${esc(id)}"><summary class="hang-row"><b>${threads.length}</b><span>${kind}</span><span class="hang-where">${where}</span><span class="hint">${some(threads)}</span></summary>${stacks(threads)}</details>`;
function threadsHtml(h) {
  const { look } = h, { groups, idle } = fitting(look, h.filter), shown = h.idle || h.filter.trim();
  const rows = groups.map((g) => rowHtml(g.threads[0].key, g.threads, KINDS[g.kind], g.frame ? `<span class="mono">${esc(frameText(g.frame))}</span>` : ''));
  if (idle.length) rows.push(shown ? idle.slice(0, MOST_IDLE).map((t) => rowHtml(t.key, [t], KINDS.idle, t.frames[0] ? `<span class="mono hint">${esc(frameText(t.frames[0]))}</span>` : '')).join('') + (idle.length > MOST_IDLE ? `<p class="hint">And ${idle.length - MOST_IDLE} more idle ones.</p>` : '') : '', h.filter.trim() ? '' : `<div class="hang-row"><b>${idle.length}</b><span>idle</span><span class="hint">Waiting for work, as they should: those of the server, of timers and of Java itself</span><button class="link-btn" data-action="hang-idle">${h.idle ? 'Hide them' : 'Show them'}</button></div>`);
  return section('layers', `All ${look.total} threads`, `${rows.join('') ? `<div class="jc-box">${rows.join('')}</div>` : '<p class="hint">No thread fits this.</p>'}<p class="hint">Threads that do the same are on one line. Click a line for the whole stack.</p>`, `<input type="text" id="hang-filter" value="${esc(h.filter)}" placeholder="Filter threads and code…" aria-label="Filter threads and code" spellcheck="false"/>`);
}
function seenHtml(h) {
  const { look } = h, again = h.target.kind === 'pid' || h.target.kind === 'actuator';
  const notes = [look.dumps < 2 ? 'This is a single moment, so a thread that waits here may go on right after.' : '', look.unlisted ? `This program also uses virtual threads, and they aren't listed here, so one that is stuck can't be seen. ${h.hidden ? esc(ended(h.hidden)) : h.target.kind === 'actuator' ? 'Actuator leaves them out. If the service runs on this computer, choose it from the list instead.' : 'Java writes them only with <span class="mono">jcmd &lt;process&gt; Thread.dump_to_file -format=json &lt;file&gt;</span>, and that file can be opened here too.'}` : ''].filter(Boolean).map((x) => `<p class="warn-text">${x}</p>`).join('');
  const found = look.findings.length ? `<div class="jc-box">${look.findings.map(findingHtml).join('')}</div>` : `<p><b>Nothing is stuck${again ? ' right now' : ' in it'}.</b></p><p class="hint">${again ? 'If it only hangs at times, look again while it does. ' : ''}No thread waits for a lock, a connection or an answer${look.dumps > 1 ? ' all the time' : ''}. If a request still doesn't end, filter the threads below for its code.</p>`;
  return `${claudeHtml(h)}${section('warning', 'What is stuck', `${found}${notes}`)}${threadsHtml(h)}`;
}

export function hangPageHtml() {
  const h = hangOf(currentPlace().id), t = h.target, { look } = h; if (!t) return `<div class="jc-page">${chooseHtml(h)}</div>`;
  const live = t.kind === 'pid' || t.kind === 'actuator', time = h.at ? new Date(h.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const chip = !look || h.run ? '' : look.stuck ? `<span class="gl-chip gl-failed">${plural(look.stuck, 'thread')} stuck</span>` : look.findings.length ? '' : '<span class="gl-chip gl-success">nothing stuck</span>';
  const what = h.run ? `<p class="hint" role="status">Looking, ${h.step} of ${TIMES}… What is at the same place each time is stuck.</p>`
    : look ? `<p class="hint">${look.dumps > 1 ? `Looked ${look.dumps} times within ${plural(look.seconds, 'second')}` : 'Looked once'}${time ? `, at ${esc(time)}` : ''}. It has ${plural(look.total - look.virtual, 'thread')}${look.virtual ? ` and ${plural(look.virtual, 'virtual thread')}` : ''}${live ? `${look.virtual ? ',' : ''} and goes on running` : ''}.${t.pid ? ` Process ${t.pid}.` : ''}</p>` : '';
  return `<div class="jc-page"><div class="page-head jc-title"><h3>${esc(hangTitle(h.place))}</h3>${chip}<span class="grow"></span>${h.run ? btn('hang-stop', 'Stop') : live ? btn('hang-again', 'Look again') : ''}${look && !h.run ? btn('hang-save', 'Save the dump…') : ''}${btn('hang-list', 'Another service')}</div>${what}
    ${h.error ? `<p class="error-text">${esc(ended(h.error))}</p>` : ''}${look && !h.run ? seenHtml(h) : ''}</div>`;
}
