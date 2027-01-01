// The four steps on a Rally ticket's page, from its branch to its merge request (storypath.js; actions/storypath.js does the work).
import { esc } from '../../shared/html.js';
import { chatOn } from '../chats.js';
import { currentProject } from '../store.js';
import { branchName, codeFolderFor, codeFolders } from '../rally.js';
import { branchKey, hasWords, isDone, staleBy, working } from '../storycheck.js';
import { STEPS, countsOf, failedStep, failedTests, isStale, pathNow, pushedState, startsFor, targetOf, targetsFor, testsLine } from '../storypath.js';
import { duration } from '../pipelines.js';
import { canMerge, isGoing, statusWord } from '../gitlab.js';
import { linesText } from '../coverage.js';
import { coverFact, ticketCoverHtml } from './coverage.js';
import { checkStepHtml } from './storycheck.js';
import { btn, plural } from './gitpage.js';

const TITLES = { branch: 'Branch', tests: 'Tests', check: 'Acceptance criteria', merge: 'Merge request' };
const SIGN = { ok: '✓', bad: '✕', warn: '⚠' }, MOST_TESTS = 20, LOG_LINES = 300;
const option = (value, label, on) => `<option value="${esc(value)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;
const field = (label, inner, cls = '') => `<label class="sp-field ${cls}"><span class="hint">${label}</span>${inner}</label>`;
const short = (hash) => esc(hash.slice(0, 7));

// How far each step is → { branch, tests, check, merge: { state: 'ok' | 'bad' | 'warn' | 'going' | '', line } }
export function statesOf({ o, at, ch, sides, branch }) {
  const { tests, mr, info } = at, n = ch.points.length, done = ch.points.filter(isDone).length, stale = ch.read && staleBy(ch, sides, o.item);
  const pushed = branch && pushedState(branch, o.refs), checked = !hasWords(o.item) ? { state: '', line: 'Nothing to check' } : { state: '', line: 'Not checked' };
  return {
    branch: branch ? { state: branch.current ? 'ok' : 'warn', line: branch.current ? (info ? plural(info.commits.length, 'commit') + (info.more ? ' or more' : '') : branch.name) : 'Not checked out' } : { state: '', line: 'Not made yet' },
    tests: !tests ? { state: '', line: 'Not run' } : tests.state === 'running' ? { state: 'going', line: 'Running…' } : branch && isStale(tests, branch) ? { state: 'warn', line: 'Changed since they ran' }
      : { state: { passed: 'ok', stopped: '' }[tests.state] ?? 'bad', line: testsLine(tests) },
    check: ch.state === 'reading' || ch.state === 'asking' ? { state: 'going', line: 'Checking…' } : !ch.read ? checked : stale ? { state: 'warn', line: 'Changed since the check' } : { state: n && done === n ? 'ok' : 'warn', line: n ? `${done} of ${n} done` : 'None found' },
    merge: mr ? { state: 'ok', line: `!${mr.iid} ${mr.draft && mr.state === 'opened' ? 'draft' : statusWord(mr.state)}` } : ch.merge?.state === 'asking' ? { state: 'going', line: 'Claude is writing…' } : { state: '', line: ch.merge ? (pushed?.pushed ? 'Ready to open' : 'Written, not pushed') : 'Not written' },
  };
}
// The step to show when none was chosen: the first that isn't done. A branch without commits has nothing to test yet
export const openStep = (now, states) => (now.at.step || (now.at.mr ? 'merge' : STEPS.find((s) => (s === 'branch' ? !now.branch || now.at.info?.commits.length === 0 : states[s].state !== 'ok')) || 'merge'));

// ---- the steps
const pickHtml = ({ sides, branch }) => `<div class="ai-row"><select id="sp-branch" aria-label="Branch">${sides.branches.map((b) => option(branchKey(b), `${b.name}${b.current ? ' (checked out)' : ''}`, branch ? b === branch : b.current)).join('')}</select>${btn('sp-use', 'Use this branch')}</div>`;
function branchStep(now) {
  const { o, at, sides, branch } = now, off = !!at.busy;
  if (!branch) {
    const starts = startsFor(o.refs, sides.main), dirty = o.refs.files.length;
    return `<div><b>Make a branch for this ticket</b><div class="hint">It stays on this computer until you push it.${dirty ? ` Your ${plural(dirty, 'uncommitted file')} come${dirty === 1 ? 's' : ''} along.` : ''}</div></div>
      <div class="sp-fields">${field('Name', `<input type="text" id="sp-name" class="mono" value="${esc(at.name ?? branchName(o.item))}" spellcheck="false" autocomplete="off"/>`)}${starts.length ? field('Start from', `<select id="sp-from">${starts.map((s) => option(s.key, s.label, s.key === at.from)).join('')}</select>`, 'sp-short') : ''}</div>
      <div class="ai-row">${btn('sp-create', 'Create and switch to it', '', { cls: 'btn-primary', off })}${sides.branches.length ? btn('sp-other', 'Use a branch I already have', '', { off }) : ''}</div>${at.picking ? pickHtml(now) : ''}`;
  }
  const p = pushedState(branch, o.refs), { info } = at, dirty = branch.current ? o.refs.files.length : 0;
  const facts = [info && (info.commits.length ? `${plural(info.commits.length, 'commit')}${info.more ? ' or more' : ''} that ${esc(sides.main.name)} doesn't have` : 'No commits of its own yet'), info?.behind && `${esc(sides.main.name)} has ${plural(info.behind, 'newer commit')}`, info?.commits.length && (p.pushed ? 'pushed' : p.ahead ? `${plural(p.ahead, 'commit')} not pushed` : 'not pushed'), dirty && plural(dirty, 'uncommitted file')].filter(Boolean).join(', ');
  return `<div><b class="mono sp-name">${esc(branch.name)}</b><div class="hint">${facts ? `${facts}.` : 'Reading…'}${info && !info.commits.length ? ' Write your code and commit it, and go on from here.' : ''}</div></div>
    <div class="ai-row">${branch.current ? btn('sp-step', info?.commits.length ? 'Go on to the tests' : 'Go to the tests', '', { cls: info?.commits.length ? 'btn-primary' : 'btn-ghost', data: 'data-step="tests"' }) : btn('sp-switch', 'Switch to it', '', { cls: 'btn-primary', off })}${dirty && currentProject()?.codeFolder === now.folder ? btn('open-git-page', 'Commit your changes…', 'Opens source control') : ''}${btn('sp-other', 'Use another branch', '', { off })}</div>${at.picking ? pickHtml(now) : ''}`;
}
const noBranch = (what) => `<div><b>Make a branch first</b><div class="hint">${what}</div></div><div class="ai-row">${btn('sp-step', 'Go to the branch', '', { cls: 'btn-primary', data: 'data-step="branch"' })}</div>`;

function resultHtml({ at, branch }) {
  const { tests } = at, { run } = tests, took = run.endedAt ? ` in ${duration(run.endedAt - run.startedAt)}` : '';
  if (tests.state === 'running') { const i = run.steps.findIndex((s) => s.state === 'running'), s = run.steps[i]; return `<div class="ai-row"><span class="grow" role="status">Running${run.steps.length > 1 && s ? ` step ${i + 1} of ${run.steps.length}, ${esc(s.name)}` : ''}…</span>${btn('sp-log', at.log ? 'Hide the output' : 'Show the output')}${btn('sp-stop', 'Stop')}</div>`; }
  const stale = isStale(tests, branch), n = countsOf(run), step = failedStep(run), bad = step ? failedTests(step.lines || []) : [], on = `on ${stale ? 'an earlier commit' : 'your latest commit'} ${short(tests.hash)}${tests.dirty ? ` with ${plural(tests.dirty, 'uncommitted file')}` : ''}`;
  const what = tests.state === 'passed' ? `<b class="assert-pass">${n?.total ? `${plural(n.total, 'test')} passed` : 'Passed'}</b>` : tests.state === 'stopped' ? '<b>Stopped</b>' : `<b class="error-text">${n?.failed ? `${n.failed} of ${plural(n.total, 'test')} failed` : esc(step ? `${step.name} failed` : 'Failed')}</b>`;
  return `<div>${what} <span class="hint">${took} ${on}</span>${stale ? '<div class="warn-text">The branch has changed since. Run them again.</div>' : ''}${step && !bad.length && step.message ? `<div>${esc(step.message)}</div>` : ''}</div>
    ${bad.length ? `<ul class="sc-points">${bad.slice(0, MOST_TESTS).map((t, i) => `<li class="sc-point sc-missing"><span class="sc-sign" aria-hidden="true">✕</span><div class="grow"><div class="mono sp-name">${esc(t.name)}</div>${t.why ? `<div class="hint">${esc(t.why)}</div>` : ''}</div>${t.line ? btn('sp-test', 'Open the test', '', { data: `data-i="${i}"` }) : ''}</li>`).join('')}</ul>${bad.length > MOST_TESTS ? `<p class="hint">and ${bad.length - MOST_TESTS} more</p>` : ''}` : ''}`;
}
const coverNow = ({ at, branch }) => (branch?.current && at.cover && at.cover.info === at.info?.key ? at.cover : null);
function coverHtml(now, typed) {
  const data = coverNow(now);
  return ticketCoverHtml(data, linesText, typed && data?.command && now.p.storyPath.tests?.command !== data.command ? `<div class="ai-row"><span class="hint grow">With coverage, the tests also show which of your changed lines have no test.</span>${btn('sp-cover-on', 'Run with coverage', `Runs ${data.command}`, { off: !now.branch.current })}</div>` : '');
}
function logHtml({ tests, log }) {
  if (!log || !tests) return '';
  const s = failedStep(tests.run) || tests.run.steps.findLast((x) => x.lines?.length), lines = s?.lines || [];
  return `<pre data-scroll="sp-log" tabindex="0" aria-label="Output">${lines.length ? `${lines.length > LOG_LINES ? '⋯\n' : ''}${esc(lines.slice(-LOG_LINES).map((l) => l.text).join('\n'))}` : 'No output'}</pre>`;
}
function testsStep(now) {
  const { at, p, branch } = now, t = p.storyPath.tests, { tests } = at; if (!branch) return noBranch('The tests run on what the branch has.');
  const typed = !t?.pipeline || !p.pipelines.some((x) => x.id === t.pipeline), ready = !typed || !!t?.command?.trim(), going = tests?.state === 'running';
  const what = field('What to run for this project', `<select id="sp-tests" ${going ? 'disabled' : ''}>${p.pipelines.map((x) => option(x.id, `${x.name}, a pipeline of ${plural(x.steps.length, 'step')}`, !typed && x.id === t.pipeline)).join('')}${option('', 'A command', typed)}</select>`, 'sp-short');
  const command = typed ? field('Command, in the project\'s folder', `<input type="text" id="sp-command" class="mono" value="${esc(t?.command || '')}" placeholder="mvn test" spellcheck="false" autocomplete="off" ${going ? 'disabled' : ''}/>`) : '';
  const failed = tests && !going && tests.state === 'failed';
  return `<div class="sp-fields">${what}${command}${typed && !t?.command && !going ? btn('sp-detect', 'Find it', 'Looks for a Maven or Gradle build') : ''}${going ? '' : btn('sp-run', tests ? 'Run again' : 'Run', '', { cls: 'btn-primary', off: !ready || !branch.current })}</div>
    ${branch.current || going ? '' : `<div class="ai-row"><span class="warn-text grow">Tests run on what is checked out, and that isn't ${esc(branch.name)}.</span>${btn('sp-switch', 'Switch to it', '', { off: !!at.busy })}</div>`}
    ${tests ? resultHtml(now) : `<div class="hint">Your choice is remembered for ${esc(p.name)}. You can go on without running them.</div>`}${going ? '' : coverHtml(now, typed)}${logHtml(at)}
    ${going ? '' : `<div class="ai-row">${failed && chatOn() ? btn('sp-why', 'Ask Claude why', 'Opens a topic in Claude chat with the output, without passwords and tokens') : ''}${tests ? btn('sp-log', at.log ? 'Hide the output' : 'Show the output') : ''}${btn('sp-step', failed ? 'Go on anyway' : 'Go on', '', { data: 'data-step="check"' })}${failed ? '<span class="hint">The merge request step will say that tests failed.</span>' : ''}</div>`}`;
}

function beforeHtml(now, states) {
  const { o, branch } = now, p = pushedState(branch, o.refs), dirty = branch.current ? o.refs.files.length : 0, { tests, check } = states, cover = coverFact(coverNow(now));
  const line = (state, text) => `<li class="sp-${state}"><span class="sc-sign" aria-hidden="true">${SIGN[state]}</span><span>${text}</span></li>`;
  return `<div class="sp-before"><b>Before you open it</b><ul>${line(tests.state === 'ok' ? 'ok' : tests.state === 'bad' ? 'bad' : 'warn', tests.state === 'ok' ? 'Tests passed on your latest commit' : `Tests: ${esc(tests.line.toLowerCase())}`)}
    ${cover ? line(cover.ok ? 'ok' : 'warn', esc(cover.text)) : ''}
    ${hasWords(o.item) ? line(check.state === 'ok' ? 'ok' : 'warn', check.state === 'ok' ? 'All acceptance criteria are done' : `Acceptance criteria: ${esc(check.line.toLowerCase())}`) : ''}
    ${line(dirty ? 'warn' : 'ok', dirty ? `${plural(dirty, 'file')} not committed` : 'Everything is committed')}${line(p.pushed ? 'ok' : 'warn', p.pushed ? 'Everything is pushed' : p.behind ? `The server has ${plural(p.behind, 'commit')} you don't have: pull first` : p.ahead ? `${plural(p.ahead, 'commit')} not pushed yet` : 'The branch is not pushed yet')}</ul></div>`;
}
function madeHtml({ at }) {
  const { mr } = at, can = canMerge(mr), run = mr.pipeline;
  return `<div><b>!${mr.iid} ${esc(mr.title)}</b><div class="hint">${esc(mr.from)} into ${esc(mr.to)}, ${mr.draft && mr.state === 'opened' ? 'draft' : esc(statusWord(mr.state))}</div></div>
    ${run || can ? `<div>${run ? `Pipeline: <span class="${run.status === 'success' ? 'assert-pass' : run.status === 'failed' ? 'error-text' : isGoing(run.status) ? 'warn-text' : 'hint'}">${esc(statusWord(run.status))}</span>` : ''}${run && can ? '<br/>' : ''}${esc(can)}</div>` : ''}
    <div class="ai-row"><a class="btn-primary small" href="${esc(mr.url)}" target="_blank" rel="noopener">Open in GitLab ↗</a>${btn('sp-again', 'Read again')}</div>`;
}
function mergeStep(now, states) {
  const { o, at, ch, branch } = now, m = ch.merge; if (at.mr) return madeHtml(now);
  if (!branch) return noBranch('A merge request asks to merge a branch.');
  if (m?.state === 'asking') return `<div class="ai-row"><span class="grow" role="status">Claude is writing the title and the description…</span>${btn('story-stop', 'Stop')}</div>`;
  const problem = ch.problem ? `<div class="error-text">${esc(ch.problem.text)}</div>` : '';
  if (!m) return `<div><b>Write the title and the description</b><div class="hint">${ch.read ? 'Claude writes them from the ticket, your changes and what the check found. You read them through and change what you like.' : 'After the acceptance criteria are checked, Claude can write them. Or start from the ticket and your commits.'}</div></div>${problem}
    <div class="ai-row">${ch.read && chatOn() ? btn('story-merge', 'Write it with Claude', '', { cls: 'btn-primary' }) : ''}${btn('sp-plain', 'Start from my commits', '', { cls: ch.read && chatOn() ? 'btn-ghost' : 'btn-primary' })}</div>`;
  const pushed = pushedState(branch, o.refs), to = targetOf(now), targets = [...new Set([to, ...targetsFor(o.refs, pushed.name)])], off = !!at.busy;
  const open = at.place?.url ? btn('sp-open', `${pushed.pushed ? 'Open' : 'Push and open'} in GitLab ↗`, 'You press Create there', { cls: 'btn-primary', off }) : `${pushed.pushed ? '' : btn('sp-push', 'Push', '', { cls: 'btn-primary', off })}${at.place === undefined ? '' : btn('open-gitlab', 'Connect GitLab…', 'So that the app knows where to open it')}`;
  return `<div class="sp-merge"><div class="sp-draft">${field('Title', `<input type="text" id="sp-title" value="${esc(m.title)}" autocomplete="off"/>`)}${field('Description. Change anything you like.', `<textarea id="sp-text" class="mono" rows="14" data-scroll="sp-text">${esc(m.text)}</textarea>`)}</div>
      <div>${field('Merge into', `<select id="sp-target">${targets.map((n) => option(n, n, n === to)).join('')}</select>`)}${beforeHtml(now, states)}</div></div>${problem}
    <div class="ai-row">${open}${btn('story-copy-title', 'Copy title')}${btn('story-copy-text', 'Copy description')}${ch.read && chatOn() ? btn('story-merge', 'Write it again', 'Claude writes a new one in its place', { off: working(ch) }) : ''}${at.opened ? btn('sp-again', 'I created it', 'Looks for it in GitLab') : ''}</div>
    <div class="hint">${at.place?.url ? 'GitLab opens in your browser with this filled in, and you press Create there. After that, this step shows how its pipeline and approval are going.' : at.mrError ? esc(at.mrError) : ''}</div>`;
}

export function storyPathHtml(o) {
  const folder = codeFolderFor(), projects = currentProject()?.codeFolder ? [] : codeFolders(); if (!folder && !projects.length) return '';
  const where = projects.length > 1 ? `<label class="ai-row">Code of <select id="story-project">${folder ? '' : option('', 'Choose a project', true)}${projects.map((p) => option(p.codeFolder, p.name, p.codeFolder === folder)).join('')}</select></label>` : '';
  const card = (head, inner, foot = '') => `<section class="ai-card sp-card" aria-label="From here to the merge request">${head}<div class="ai-log">${where}${inner}</div>${foot}</section>`;
  if (!folder) return card('', '<div class="hint">Take this ticket from a branch to its merge request here. Choose the project that has the code.</div>');
  const now = pathNow(); if (!now) return o.code?.error ? (where ? card('', `<div class="hint">${esc(o.code.error)}</div>`) : '') : card('', '<div class="hint" role="status">Reading your branches…</div>');
  const states = statesOf(now), step = openStep(now, states), { at } = now;
  const head = `<div class="sp-steps">${STEPS.map((s, i) => { const x = states[s]; return `<button class="sp-step sp-${x.state || 'none'}${s === step ? ' active' : ''}" data-action="sp-step" data-step="${s}" id="sp-go-${s}" ${s === step ? 'aria-current="step"' : ''}><span class="sp-sign" aria-hidden="true">${SIGN[x.state] || i + 1}</span><span><b>${TITLES[s]}</b><span class="sp-line" title="${esc(x.line)}">${esc(x.line)}</span></span></button>`; }).join('')}</div>`;
  const { body, foot } = step === 'check' ? (now.branch ? checkStepHtml(now) : { body: noBranch('Claude compares the acceptance criteria with what the branch changes.'), foot: '' }) : { body: { branch: branchStep, tests: testsStep, merge: mergeStep }[step](now, states), foot: '' };
  return card(head, `${body}${at.busy ? `<div class="hint" role="status">${esc(at.busy)}</div>` : ''}${at.error ? `<div class="error-text sp-error">${esc(at.error)}</div>` : ''}`, foot);
}
