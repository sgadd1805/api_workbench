// Job schedules page (S.page === 'jobschedules'): what AWS starts by itself on the left, the next ones first; on the right the open one.
import { esc } from '../../shared/html.js';
import { inWords, zoneName } from '../../shared/awscron.js';
import { atWords, awayWords, clock, CLOSE, closeMinutes, lengthWords, runKey, startsOf } from '../../shared/jobschedules.js';
import { currentPlace } from '../store.js';
import { awsState } from '../aws.js';
import { groupsOf, lineOf, PLACES, POLICY, runsOf, unread } from '../jobschedules.js';
import { awsBarHtml, signInHtml } from './aws.js';
import { btn } from './gitpage.js';

const WHY = { off: 'turned off', over: 'no more starts', unknown: 'not known', unread: 'not understood' };
const titleOf = (s) => s.job || s.target || s.name;
// A start in the place the schedule goes by, where that isn't this computer's time
const there = (t, zone) => { const f = (z) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: z }); try { return f(zone || 'UTC') === f() ? '' : `${f(zone || 'UTC')} ${zoneName(zone)}`; } catch { return ''; } };

function rowHtml(x, open, now) {
  const { s, at, about, why, overlap } = x;
  return `<button class="gl-row${s.key === open ? ' active' : ''}" data-action="js-open" data-id="${esc(s.key)}" title="${esc(s.name)}"><span class="gl-st${overlap ? ' warn-text' : ''}">${overlap ? '⚠' : at ? '○' : '–'}</span>
    <span class="grow"><span class="gl-title">${esc(titleOf(s))}</span><span class="hint js-sub">${esc([s.batch ? s.queue : s.kind, inWords(s.expression, s.zone)].filter(Boolean).join(' · '))}</span>${overlap ? '<span class="warn-text js-sub">A run is still going</span>' : ''}</span>
    <span class="js-at">${at ? `<b>${about ? 'about ' : ''}${esc(atWords(at, now).replace(/^tomorrow /, ''))}</b><span class="hint js-sub">${esc(awayWords(at, now))}</span>` : `<span class="hint">${WHY[why]}</span>`}</span></button>`;
}
function listHtml(p, st, now) {
  const l = st.sched, groups = groupsOf(l, now, p.aws.closeMinutes), missing = unread(l), read = Object.keys(PLACES).filter((k) => !missing.includes(k));
  return `<div class="gl-narrow"><input type="text" id="js-find" value="${esc(l.typed.find ?? l.find)}" placeholder="Find a job, queue or schedule" aria-label="Find a job, queue or schedule" spellcheck="false"/>
      <select id="js-all" aria-label="Show"><option value="">AWS Batch jobs</option><option value="all" ${l.all ? 'selected' : ''}>Everything that AWS starts on a schedule</option></select></div>
    <div class="gp-scroll" data-scroll="js-list">${l.error ? `<p class="error-text gp-pad">${esc(l.error)}</p>` : ''}
      ${missing.length ? `<p class="warn-text gp-pad">⚠ ${read.length ? `Only ${PLACES[read[0]][0]} could be read.` : 'No schedules could be read.'} <button class="link-btn" data-action="js-help">Why?</button></p>` : ''}
      ${Object.values(l.sources || {}).some((x) => x.more) ? '<p class="hint gp-pad">There are more schedules than are shown here.</p>' : ''}
      ${l.loading ? '<p class="hint gp-pad" role="status">Reading…</p>' : ''}${groups.map((g) => `<div class="side-list-title">${esc(g.title)}</div>${g.lines.map((x) => rowHtml(x, l.open, now)).join('')}`).join('')}
      ${!l.loading && l.items && !groups.length && read.length ? `<p class="hint gp-pad">${l.find ? 'Nothing with this in its name.' : l.all ? `Nothing starts on a schedule in ${esc(st.me.region)}.` : `No AWS Batch job has a schedule in ${esc(st.me.region)}. One that starts through Step Functions or Lambda is under <i>Everything that AWS starts on a schedule</i>.`}</p>` : ''}</div>
    <div class="gp-bar js-close"><label class="hint grow" for="js-close">Warn when a start is within</label><input type="text" id="js-close" class="js-minutes" value="${esc(p.aws.closeMinutes)}" placeholder="${CLOSE}" inputmode="numeric"/><span class="hint">minutes of a run</span></div>`;
}

const fact = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
const code = (v) => `<span class="mono">${esc(v)}</span>`;
function overlapHtml(x, runs, now) {
  const { run, ends } = x.overlap, over = ends >= x.at, when = atWords(run.since, now);
  return `<div class="db-rule js-warn"><b class="warn-text">⚠ ${over ? 'This will probably overlap with a run that is going now' : 'A run of this job is going, and the next start is close'}</b>
    <p>${esc(run.name)} ${run.status === 'RUNNING' ? 'started' : 'was submitted'} at ${esc(when)}. ${ends ? `It usually takes ${lengthWords(runs.usual)}, so it would end around ${esc(atWords(ends, now))}.` : runs.usual ? `It usually takes ${lengthWords(runs.usual)}, and has already taken longer.` : 'How long it takes isn\'t known: no run that succeeded is left to go by.'} AWS starts the next one at ${x.about ? 'about ' : ''}${esc(atWords(x.at, now))}.</p>
    <p>${btn('js-run', 'Open the run', '', { data: `data-id="${esc(run.id)}"` })}</p></div>`;
}
function openHtml(p, l, s, now) {
  const x = lineOf(l, s, now, closeMinutes(p.aws.closeMinutes)), runs = runsOf(l, s), more = startsOf(s, { now, n: 4, last: runs?.last }).times.slice(1), zone = x.at && !x.about ? there(x.at, s.zone) : '', [place] = PLACES[s.from];
  const why = { off: 'It is turned off', over: 'It has no more starts', unknown: 'AWS doesn\'t say since when it counts, and no run is left to go by', unread: 'This schedule isn\'t understood here' }[x.why], version = /:(\d+)$/.exec(s.definition)?.[1];
  return `<div class="gp-bar"><b class="grow gl-head">${esc(titleOf(s))}</b><span class="gl-chip">${x.at ? `starts ${x.about ? 'about ' : ''}${esc(awayWords(x.at, now))}` : WHY[x.why]}</span>${s.batch && s.queue ? btn('js-runs', 'Show its runs', 'On the AWS Batch page') : ''}</div>
    <div class="gp-scroll gl-about" data-scroll="js-open">${x.overlap ? overlapHtml(x, runs, now) : ''}
    <table class="gl-facts"><tbody>${fact('Next start', x.at ? `<b>${x.about ? `About ${esc(atWords(x.at, now))}` : esc(atWords(x.at, now, { today: 'Today ' }).replace(/^t/, 'T'))}</b>, your time${zone ? ` <span class="hint">(${esc(zone)})</span>` : ''}` : esc(why))}
      ${x.about ? fact('', `<span class="hint">${s.from === 'rule' ? 'AWS doesn\'t say since when this rule counts, so this goes by the last run.' : 'Counted from when the schedule was made. If it was changed since, AWS may count from then.'}</span>`) : ''}
      ${fact('Can be later by', s.flexible ? `up to ${s.flexible} min` : '')}${fact('After that', more.map((t) => esc(atWords(t, now))).join('<br/>'))}
      ${fact('Rule', `${esc(inWords(s.expression, s.zone))}${inWords(s.expression, s.zone) === s.expression ? ` <span class="hint">${esc(zoneName(s.zone))}</span>` : ` <span class="hint mono">${esc(s.expression)}</span>`}`)}
      ${fact('From', s.start > now ? esc(atWords(s.start, now)) : '')}${fact('Until', s.end ? esc(atWords(s.end, now)) : '')}
      ${fact('Starts', s.batch ? `Job ${code(s.job || 'not named')}${s.queue ? ` in the queue ${code(s.queue)}` : ''}` : `${esc(s.kind)} ${code(s.target)}`)}
      ${fact('Definition', s.definition ? `${code(s.definition.replace(/:\d+$/, ''))}, ${version ? `version ${version}` : 'newest version'}` : '')}
      ${fact('Usually takes', runs?.usual ? `${lengthWords(runs.usual)} <span class="hint">(${runs.of === 1 ? 'the last run that succeeded' : `the last ${runs.of} runs that succeeded`})</span>` : '')}
      ${fact('Its runs', s.batch && l.runs.get(runKey(s))?.error ? `<span class="hint">${esc(l.runs.get(runKey(s)).error)}</span>` : '')}
      ${fact('Going now', runs?.going.length && !x.overlap ? runs.going.slice(0, 5).map((r) => `<button class="link-btn" data-action="js-run" data-id="${esc(r.id)}">${esc(r.name)}</button> <span class="hint">since ${esc(atWords(r.since, now))}</span>`).join('<br/>') : '')}
      ${fact('Kept in', `${place}, ${s.from === 'scheduler' ? `group ${code(s.group)}, schedule` : 'rule'} ${code(s.name)}`)}</tbody></table>
    <p class="hint">The app only reads schedules. It can't add, change or turn them off. Jobs started by something outside AWS, such as a GitLab schedule, aren't listed.</p></div>`;
}

function helpHtml(l) {
  const denied = unread(l).some((k) => l.sources[k].denied), row = (k) => { const x = l.sources[k], [name, needs] = PLACES[k]; return fact(name, x.ok ? '<span class="js-ok">✓ can be read</span>' : `<span class="error-text">✕ ${x.denied ? `needs ${needs.join(' and ')}` : esc(x.error)}</span>`); };
  return `<div class="gp-scroll gl-about js-help" data-scroll="js-help"><h4 class="error-text">${denied ? 'Your AWS role isn\'t allowed to read all schedules' : 'Not all schedules could be read'}</h4><table class="gl-facts"><tbody>${Object.keys(PLACES).map(row).join('')}</tbody></table>
    <p>The list shows only what could be read, so a job may have a schedule that isn't here. Until this is fixed, the warning before a run says "can't tell" when nothing close was found.</p>
    ${denied ? `<p>Ask whoever manages your AWS access to add this. It only allows reading:</p><pre class="log-view small">${esc(POLICY)}</pre>` : ''}<p>${denied ? `${btn('js-copy', 'Copy it', '', { cls: 'btn-primary' })} ` : ''}${btn('js-refresh', 'Try again')}</p></div>`;
}

export function jobSchedulesPageHtml(now = Date.now()) {
  const p = currentPlace(), st = awsState(p.id), l = st.sched;
  if (!st.me) return '<p class="hint gp-pad">Reading…</p>';
  if (!st.me.ready) return `<div class="page-head"><h3>Job schedules</h3></div>${signInHtml(st, 'see when AWS starts your jobs next.')}`;
  const s = l.items?.find((x) => x.key === l.open);
  return `<div class="gp-wrap aws-page">${awsBarHtml(p, st, 'js-refresh')}
    <div class="gp-layout bc-layout gl-changes js-layout"><div class="gp-side bc-list">${listHtml(p, st, now)}</div><div class="gp-main">${s ? openHtml(p, l, s, now) : l.help && unread(l).length ? helpHtml(l) : `<p class="hint gp-pad">Choose a job from the list.${l.at ? ` Times are this computer's. Read at ${esc(clock(l.at))}.` : ''}</p>`}</div></div></div>`;
}

// Above 'Run it for real?' of a script that submits jobs (views/pipelines.js). c: closeToScript()'s, null while AWS is being asked
export function closeHtml(c) {
  if (!c) return '<p class="hint" role="status">Asking AWS whether it starts this job soon too…</p>';
  const cant = (why) => `<p class="hint">Can't tell whether AWS starts this job soon too. ${esc(why)}</p>`;
  if (c.error) return cant(c.error);
  const now = Date.now(), [x] = c.close, [run] = c.going, rest = c.close.slice(1); if (!x && !run) return c.unsure.length ? cant(c.unsure.join(' ')) : '<p class="hint">AWS has no scheduled start of it close to now.</p>';
  const ends = x?.usual ? now + x.usual : 0, same = c.named;
  return `<div class="db-rule js-warn"><b class="warn-text">⚠ ${x ? `AWS starts ${same ? 'the same job' : esc(x.name)} ${x.about ? 'about ' : ''}${esc(awayWords(x.at, now))}` : `${same ? 'A run of this job' : esc(run.name)} is already going`}</b>
    ${x ? `<p>${esc(x.name)} is scheduled for ${x.about ? 'about ' : ''}${esc(atWords(x.at, now))}.${ends ? ` It usually takes ${lengthWords(x.usual)}, so a run started now would ${ends >= x.at ? 'still be going, until' : 'end'} around ${esc(atWords(ends, now))}.` : ''}</p>` : ''}
    ${run ? `<p>${esc(run.name)} is going since ${esc(atWords(run.since, now))}. <button class="link-btn" data-action="js-run" data-id="${esc(run.id)}">Open the run</button></p>` : ''}
    ${rest.length ? `<p>Also close: ${rest.slice(0, 5).map((r) => `${esc(r.name)} at ${esc(atWords(r.at, now))}`).join(', ')}.</p>` : ''}${same ? '' : '<p class="hint">The script doesn\'t say which job it submits in a way that can be read, so this is every job of the queue.</p>'}${c.unsure.length ? `<p class="hint">${esc(c.unsure.join(' '))}</p>` : ''}
    ${x ? `<p><button class="link-btn" data-action="js-show" data-id="${esc(x.schedule.key)}">Show the schedule</button></p>` : ''}${c.as ? `<p class="hint">Asked with ${esc(c.as)}. If the script uses another AWS account, this says nothing about it.</p>` : ''}</div>`;
}
