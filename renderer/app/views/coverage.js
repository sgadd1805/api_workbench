// Test coverage of the changed lines (coverage.js): the strip above a comparison, the marks in its diff, and the list in a ticket's Tests step.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { DB } from '../store.js';
import { coverOf, marksFor, measured, stopsIn, untested } from '../coverage.js';
import { btn, plural } from './gitpage.js';

const LOG_LINES = 300, NAMED = 3;
const base = (p) => p.slice(p.lastIndexOf('/') + 1);
const namesOf = (files) => `${files.slice(0, NAMED).map((f) => esc(base(f.path))).join(', ')}${files.length > NAMED ? ` and ${files.length - NAMED} more` : ''}`;
function ago(at) {
  const min = Math.round((Date.now() - at) / 60000), some = (n, what) => `${plural(n, what)} ago`;
  return min < 1 ? 'just now' : min < 60 ? some(min, 'minute') : min < 1440 ? some(Math.round(min / 60), 'hour') : some(Math.round(min / 1440), 'day');
}
export function coverTitle(d) {
  if (!d.total) return 'No changed line could be checked';
  if (d.untested) return `${d.untested} of ${plural(d.total, 'changed line')} ${d.untested === 1 ? 'has' : 'have'} no test`;
  return d.partly ? `Tests run every changed line, ${d.partly} of them only partly` : 'Tests run every changed line';
}
// What the count leaves out, and why
export function coverNotes(d) {
  const of = (state) => d.files.filter((f) => f.state === state), changed = of('changed'), edited = of('edited'), absent = of('absent');
  return [changed.length && `<span class="warn-text">Written since the tests ran, so not counted: ${namesOf(changed)}.</span>`, edited.length && `Has edits that aren't committed, so not counted: ${namesOf(edited)}.`, absent.length && `Not in the report: ${namesOf(absent)}.`,
    d.later && '<span class="warn-text">Tests ran again since, without making a report.</span>'].filter(Boolean).join(' ');
}
const logHtml = (r) => { if (!r.log) return ''; const lines = (r.run?.steps || []).flatMap((s) => s.lines || []); return `<pre class="cv-log" data-scroll="cv-log" tabindex="0" aria-label="Output">${lines.length ? esc(lines.slice(-LOG_LINES).map((l) => l.text).join('\n')) : 'No output'}</pre>`; };

export function coverBarHtml(st) {
  if (!st.result?.files.length || st.error) return '';
  const d = coverOf(st), r = st.coverRun, known = !!DB.settings.coverage?.[st.b.folder];
  const strip = (title, sub, buttons, cls = '') => `<section class="rv-bar cv-bar ${cls}" aria-label="Test coverage"${r?.state === 'running' ? ' role="status"' : ''}>${icon('shield', { size: 18 })}<div class="grow"><b>${title}</b><div class="hint">${sub}</div></div><div class="ai-row">${buttons}</div>${r ? logHtml(r) : ''}</section>`;
  const output = () => btn('cv-log', r.log ? 'Hide the output' : 'Show the output'), again = btn('cv-run', 'Run again'), change = btn('cv-run', 'Change the command…', '', { data: 'data-ask="1"' }), close = btn('cv-close', 'Close');
  if (r?.state === 'running') return strip('Running the tests with coverage…', 'You can go on reading the changes.', `${output()}${btn('cv-stop', 'Stop')}`);
  if (r?.state === 'failed') return strip('The tests failed, so there is no new report', esc(r.message), `${output()}${change}${again}${close}`, 'cv-warn');
  if (!d) return st.cover?.error ? strip('The coverage couldn\'t be read', esc(st.cover.error), '') : '';
  if (!d.build || d.state === 'nothing') return '';
  if (d.state === 'elsewhere') return strip('See which changed lines have no test', `Reports are about what is checked out, and that isn't ${esc(st.b.kind === 'commit' ? st.b.name.slice(0, 7) : st.b.name)}.`, '');
  if (r?.state === 'passed' && d.state !== 'ok') return strip('The tests ran, but made no coverage report', 'The build may give the tests\' Java its own options, such as argLine in Maven, and leave out JaCoCo\'s.', `${output()}${change}${close}`, 'cv-warn');
  const start = btn('cv-run', known ? 'Run the tests with coverage' : 'Run the tests with coverage…', '', { cls: 'btn-primary' });
  if (d.state === 'noxml') return strip('See which changed lines have no test', 'Your tests left JaCoCo\'s data, but no XML report to read it from.', start);
  if (d.state !== 'ok') return strip('See which changed lines have no test', 'There is no JaCoCo report in this project yet. Your tests make one when they run with coverage. Your build file stays as it is.', start);
  const part = d.untested && d.partly ? `${d.partly} more ${d.partly === 1 ? 'is' : 'are'} only partly tested. ` : '', notes = coverNotes(d), next = stopsIn(d, st.result.files.map((f) => f.path)).length;
  return strip(coverTitle(d), `${part}From the JaCoCo report made ${ago(d.ran)}.${notes ? ` ${notes}` : ''}`,
    `${next ? btn('cv-next', d.untested ? 'Next untested line' : 'Next partly tested line', 'Also in another file', { cls: 'btn-primary' }) : ''}${btn('cv-run', known ? 'Run the tests again' : 'Run the tests again…')}`, d.untested || d.partly || !d.total ? 'cv-warn' : 'cv-ok');
}
export function coverCount(st, file) {
  const n = untested(coverOf(st), file).length, what = `${plural(n, 'changed line')} without a test`;
  return n ? `<span class="cv-count" title="${what}" aria-label="${what}">${n}</span>` : '';
}
// For the open file, for diffBodyHtml(): (line of the patch) → { cls, tag, line } | null
export function coverMark(st) {
  const marks = marksFor(coverOf(st), st.diff?.file); if (!marks.size) return null;
  return (l) => {
    const m = l.type === 'add' && marks.get(l.b); if (!m) return null;
    const said = m.state === 'no' ? 'No test runs this' : m.state === 'part' ? `${m.ways} of ${m.all} ways tested` : '';
    return { cls: `cv-row cv-${m.state}`, line: l.b, tag: said ? `<span class="cv-tag">${said}</span>` : '' };
  };
}

// In a ticket's Tests step. showing: linesText of each file, by its place in data.files
export function ticketCoverHtml(data, linesText, offer = '') {
  if (!data || data.state === 'nothing' || !data.build) return '';
  if (data.state !== 'ok') return offer;
  const bad = data.files.map((f, i) => ({ f, i, lines: untested(data, f.path) })).filter((x) => x.lines.length), notes = coverNotes(data), most = 10;
  return `<div><b class="${data.untested || !data.total ? 'warn-text' : 'assert-pass'}">${coverTitle(data)}</b> <span class="hint">${data.untested && data.partly ? `${data.partly} more ${data.partly === 1 ? 'is' : 'are'} only partly tested. ` : ''}${notes}</span>
    ${bad.length ? `<ul class="sc-points cv-files">${bad.slice(0, most).map(({ f, i, lines }) => `<li class="sc-point sc-risk"><span class="sc-sign" aria-hidden="true">⚠</span><div class="grow"><span class="mono" title="${esc(f.path)}">${esc(base(f.path))}</span> <span class="hint">${linesText(lines)}</span></div>${btn('sp-cover', 'Show', 'Opens the comparison at the first of them', { data: `data-i="${i}"` })}</li>`).join('')}</ul>${bad.length > most ? `<p class="hint">and ${plural(bad.length - most, 'more file')}</p>` : ''}` : ''}</div>`;
}
export const coverFact = (data) => (measured(data) && !data.files.some((f) => f.state === 'changed') ? { ok: !data.untested, text: coverTitle(data) } : null);
