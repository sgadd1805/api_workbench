// Why a query is slow, on the Database page: what stands out in Postgres's plan, indexes to copy, and the plan's steps (queryplan.js reads it).
import { esc } from '../../shared/html.js';
import { bytesText, count, detailOf, msText, readPlan } from '../queryplan.js';

const percent = (x) => (x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`);
const LEVEL = { high: 'assert-fail', medium: 'warn-text', low: 'hint' };

function findingHtml(f, measured) {
  const share = f.step !== null && f.share >= 0.01 ? `<span class="${LEVEL[f.level]}">${percent(f.share)} of the ${measured ? 'time' : 'cost'}</span>` : '';
  const sql = f.sql.join('\n');
  return `<li class="db-rule qp-finding"><div class="qp-title"><b class="grow">${esc(f.title)}</b>${share}</div><p>${esc(f.text)}</p>
    ${sql ? `<div class="qp-sql"><pre>${esc(sql)}</pre><button class="btn-ghost small" data-action="copy-text" data-text="${esc(sql)}">Copy</button></div>` : ''}</li>`;
}

function stepHtml(s, measured) {
  const never = measured && !s.loops, detail = detailOf(s.n), about = [s.name !== s.words && s.name, s.times > 1 && `${count(s.times)} times`, never && 'never needed'].filter(Boolean).join(', ');
  return `<tr${s.share >= 0.3 ? ' class="qp-slow"' : ''}><td><div style="padding-left:${Math.min(s.depth, 12) * 16}px">${esc(s.words)} <span class="hint">${esc(about)}</span>${detail ? `<div class="hint qp-detail" title="${esc(detail)}">${esc(detail)}</div>` : ''}</div></td>
    <td class="qp-number"><span class="qp-bar" style="width:${Math.round(s.share * 60)}px"></span>${measured ? msText(s.own) : percent(s.share)}</td><td class="qp-number">${measured ? count(s.rows) : ''}</td><td class="qp-number">${count(s.expected)}</td></tr>`;
}

// r: what main/db.js explainQuery gave; action: runs it again with data-measure; identityLine: the page's
export function planHtml(r, { action, identityLine, busy }) {
  const x = readPlan(r), m = r.measured, most = `${percent(x.top.share)} of ${m ? 'that' : 'the cost'} is one step: ${x.top.words}.`;
  const measure = busy ? '' : `<button class="btn-ghost small" data-action="${action}" data-measure="1" title="Runs the query for up to 30 seconds. Its rows aren't shown.">${m ? 'Measure again' : 'Run and measure'}</button>`;
  const why = !r.unmeasured ? '' : `<p class="warn-text">${/statement timeout|^Timed out/.test(r.unmeasured) ? 'It was still running after 30 seconds, so it was stopped.' : `It couldn't be measured: ${esc(r.unmeasured)}.`}</p>`;
  const io = m && x.read.disk + x.read.memory ? ` It read ${[x.read.disk && `${bytesText(x.read.disk)} from disk`, x.read.memory && `${bytesText(x.read.memory)} from Postgres's memory`].filter(Boolean).join(' and ')}.` : '';
  const head = m ? `<b>It took ${msText(x.ms)}.</b> ${x.ms < 50 ? 'That is quick, so there is little to gain here.' : most}${io}` : `<b>This is Postgres's plan. The query wasn't run,</b> so these are estimates. ${most}`;
  const indexes = x.findings.some((f) => f.sql.some((q) => q.startsWith('CREATE INDEX')));
  return `<section class="qp" aria-label="Why it is slow">${why}<div class="spec-row"><p class="grow">${head}</p>${measure}</div>
    ${x.findings.length ? `<ul class="qp-findings">${x.findings.map((f) => findingHtml(f, m)).join('')}</ul>` : `<p>Nothing stands out in the plan.${m ? ' If it is slow at other times, it may be waiting for a lock or a busy server, which a plan doesn\'t show.' : ' Measuring shows more.'}</p>`}
    ${indexes ? '<p class="hint">The app can\'t create an index, since it only reads. Try one on a test database with as much data first: it takes space and makes changes to the table a little slower. CONCURRENTLY keeps the table in use meanwhile, and can\'t run inside a transaction (in Liquibase: <code>runInTransaction: false</code>).</p>' : ''}
    <div class="db-table qp-steps"><table><thead><tr><th>Step</th><th class="qp-number">${m ? 'Time' : 'Cost'}</th><th class="qp-number">${m ? 'Rows' : ''}</th><th class="qp-number">Expected rows</th></tr></thead><tbody>${x.steps.map((s) => stepHtml(s, m)).join('')}</tbody></table></div>
    <p class="hint">${m ? 'The time is what each step took by itself.' : 'The cost is each step\'s share of the work, by itself.'} A plan depends on how much data there is, so a small test database can show another one.</p>${identityLine(r.identity)}</section>`;
}
