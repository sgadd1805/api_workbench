// "Queries in code" on the Database page: their list, and one query with its values, SQL and rows (actions/codequery.js does the work).
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S } from '../store.js';
import { baseName } from '../files.js';
import { otherSchemas } from '../database.js';
import { codeState, connectionId, folderOf, inlined, pretty } from '../codequery.js';

const MOST = 300;
const WHAT = { update: 'changes data', insert: 'adds data', delete: 'deletes data', other: 'changes data' };

export function codeListHtml(p) {
  const st = codeState(p), find = st.find.trim().toLowerCase(), all = st.list || [], list = all.filter((q) => !find || `${q.key} ${q.text}`.toLowerCase().includes(find));
  const active = S.database.kind === 'code' ? st.open : ''; let repo = '';
  return `${list.slice(0, MOST).map((q) => {
    const head = q.repo === repo ? '' : `<div class="hint cq-repo">${esc(q.repo)}</div>`; repo = q.repo;
    return `${head}<div class="sidebar-item${q.id === active ? ' active' : ''}" data-action="cq-select" data-id="${esc(q.id)}" title="${esc(`${baseName(q.file)}, line ${q.line}`)}"><span class="item-name">${esc(q.key.slice(q.repo.length + 1))}</span>${WHAT[q.does] ? `<span class="warn-text cq-tag">${WHAT[q.does]}</span>` : q.native ? '<span class="hint cq-tag">SQL</span>' : ''}</div>`;
  }).join('')}${list.length > MOST ? `<p class="hint">${list.length - MOST} more: type a part of the name above.</p>` : ''}${find && !list.length ? '<p class="hint">None has that in its name or text.</p>' : ''}`;
}
export function codeSectionHtml(p) {
  const st = codeState(p), folder = folderOf(p), title = '<div class="section-title">Queries in code</div>';
  if (st.finding) return `${title}<p class="hint">Reading the code…</p>`;
  const choose = `<button class="btn-ghost small db-new" data-action="cq-folder">${folder || st.list ? 'Other folder…' : 'Choose folder…'}</button>`;
  if (!st.list) return `${title}${st.error ? `<p class="assert-fail">${esc(st.error)}</p>` : ''}${folder ? `<button class="btn-ghost small db-new" data-action="cq-find" title="${esc(folder)}">Find them in ${esc(baseName(folder))}</button>` : ''}${choose}`;
  return `${title}${st.list.length ? `<input type="text" id="cq-filter" class="cq-filter" value="${esc(st.find)}" placeholder="Filter ${st.list.length} ${st.list.length === 1 ? 'query' : 'queries'}" aria-label="Filter the queries" spellcheck="false"/>` : `<p class="hint">No @Query was found in ${esc(baseName(st.root))}.</p>`}
    <div id="cq-list">${codeListHtml(p)}</div>${st.more ? '<p class="hint">The folder is too large to read all of it.</p>' : ''}<button class="btn-ghost small db-new" data-action="cq-find" title="${esc(st.root)}">Read again</button>${choose}`;
}

const PLACE = { LocalDate: '2026-12-31', LocalDateTime: '2026-12-31T18:00', OffsetDateTime: '2026-12-31T18:00Z', ZonedDateTime: '2026-12-31T18:00Z', Instant: '2026-12-31T18:00Z', Date: '2026-12-31T18:00', Timestamp: '2026-12-31T18:00', LocalTime: '18:00', Boolean: 'true', boolean: 'true', UUID: '00000000-0000-0000-0000-000000000000' };
function valueHtml(item, p, i) {
  const v = item.values[p.key], id = `cq-v-${i}`, off = v.none ? 'disabled' : '', bad = item.problem?.param === p.key ? ' cq-bad' : '';
  const input = p.options && !p.many ? `<select id="${id}" class="mono grow${bad}" ${off}>${p.options.map((o) => `<option ${o === v.text ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
    : `<input type="text" id="${id}" class="mono grow${bad}" value="${esc(v.text)}" ${off} spellcheck="false" autocomplete="off" placeholder="${esc(p.many ? (p.options ? p.options.slice(0, 3).join(', ') : 'several, with commas between them') : PLACE[p.type] || '')}"/>`;
  return `<div class="spec-row cq-value"><label class="mono" for="${id}">${esc(p.name)}</label>${input}<span class="hint cq-type" title="${esc(p.type)}">${esc(p.many ? `${p.type}, several` : p.type || 'any')}</span>${p.primitive ? '<span class="cq-null"></span>' : `<label class="hint cq-null"><input type="checkbox" id="${id}-none" ${v.none ? 'checked' : ''}/> null</label>`}</div>`;
}

// parts of the page that calls it: { busy, identityLine, errorLine, planHtml, queryRowsHtml, pick, row, options }
export function codeQueryHtml(p, item, { busy, identityLine, errorLine, planHtml, queryRowsHtml, pick, row, options }) {
  const st = S.database, q = item.query, r = st.result?.for === item.id ? st.result : null, reads = q.does === 'read', on = p.databases.find((d) => d.id === connectionId(p)), made = item.made, problem = item.problem;
  const verb = { update: 'change', insert: 'add', delete: 'delete' }[q.does], can = !q.problem && q.does !== 'other';
  const schemas = !made || !on ? '' : otherSchemas({ sql: made.sql, file: 'x', schemas: item.schemas }, on).map((x) => `<div class="spec-row wrap db-schema"><span>The code names the schema <b>${esc(x.name)}</b>, but ${esc(on.name)} uses <b>${esc(x.to)}</b>.</span>
      <select data-schema="${esc(x.name)}" id="cq-schema" aria-label="Schema to read for ${esc(x.name)}" class="db-short">${options([['swap', `Read ${x.to} instead`], ['keep', `Read ${x.name}, as written`]], x.swap ? 'swap' : 'keep')}</select></div>`).join('');
  const build = `<button class="btn-ghost small" data-action="cq-build" title="Compiles it with Maven or Gradle, as on the command line. That can download what is missing.">Build the project</button>`;
  const told = !problem ? '' : `<div class="cq-problem">${errorLine(problem.text)}${problem.detail ? `<pre class="log-view small">${esc(problem.detail)}</pre>` : ''}${problem.kind === 'build' && !problem.cannot ? `<div class="spec-row wrap">${build}<span class="hint">Hibernate reads the compiled classes, so the project has to be built once. Your Maven or Gradle can download what it is missing.</span></div>` : ''}</div>`;
  const sql = !made ? '' : `<details class="card cq-sql" id="cq-sql" ${item.showSql ? 'open' : ''}><summary data-action="cq-sql">${reads ? 'SQL' : 'The query for these rows'}${made.hibernate ? `, from the project's own Hibernate ${esc(made.hibernate.split('.').slice(0, 2).join('.'))}` : ''}</summary><pre class="mono">${esc(pretty(inlined(made.sql, made.vars)))}</pre></details>`;
  const stale = made?.stale ? `<div class="spec-row wrap"><span class="warn-text">⚠ The code changed after it was last compiled, so this SQL may be of the older code.</span>${build}</div>` : '';
  return `<div class="cq-head"><h3>${esc(q.key)}</h3><button class="link-btn" data-action="cq-code" title="${esc(q.file)}">${esc(baseName(q.file))}, line ${q.line}</button></div>
    ${verb ? `<p class="warn-text">This query ${WHAT[q.does]}, so it's never run. You can see the rows it would ${verb}.</p>` : q.does === 'other' ? '<p class="warn-text">This query does more than read, and what it would change can\'t be looked up. The app never runs it.</p>' : ''}
    <pre class="mono cq-text">${esc(q.text || q.problem)}</pre>
    ${q.problem && q.text ? errorLine(q.problem) : ''}
    ${row('Connection', 'cq-databaseId', `<select id="cq-databaseId">${pick(p.databases, on?.id || '', 'Choose…')}</select>${p.databases.length ? '' : '<button class="btn-ghost small" data-action="db-new" data-kind="database">+ Connection</button>'}`)}
    ${q.params.length ? `<div class="card cq-values"><div class="hint">Values</div>${q.params.map((x, i) => valueHtml(item, x, i)).join('')}</div>` : ''}
    ${q.paged ? '<p class="hint">The code also passes pages or a sort order. They aren\'t used here: the first rows are shown.</p>' : ''}
    ${!can ? '' : `<div class="spec-row wrap">${st.runId ? busy(st.doing) : `<button class="btn-primary small" data-action="cq-run" ${on ? '' : 'disabled'}>${icon('play')} ${reads ? 'Run' : `Show rows it would ${verb}`}</button>
      ${reads ? `<button class="btn-ghost small" data-action="cq-explain" ${on ? '' : 'disabled'} title="Shows how Postgres would run it, and which index might help. Doesn't run it.">Why is it slow?</button>` : ''}
      <button class="btn-ghost small" data-action="cq-show" title="Needs no database">Show SQL</button>${reads ? '<button class="btn-ghost small" data-action="cq-save" title="Adds its SQL, with these values, to your saved queries">Save as query</button>' : ''}
      <label class="hint" for="db-limit">Show up to</label><select id="db-limit" class="db-short">${options([['50', '50'], ['200', '200'], ['1000', '1,000'], ['5000', '5,000']], String(st.limit))}</select>`}</div>`}
    ${told}${stale}${schemas}${sql}
    ${!r ? '' : r.plan ? planHtml(r, { action: 'cq-explain', identityLine, busy: !!st.runId }) : r.ok ? `${identityLine(r.identity)}<div id="db-rows">${queryRowsHtml(item)}</div>${q.does === 'delete' && r.results[0].rows?.length ? '<p class="hint">Rows that the database would delete along with these aren\'t listed.</p>' : ''}` : r.error ? errorLine(r.error) : ''}`;
}
