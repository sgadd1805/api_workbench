// Fake services page (S.page === 'fakes'; actions/fakes.js): the scenario in use, the services with their responses, and
// the requests they got.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { S, currentProject } from '../store.js';
import { specAnalysis } from '../openapi/registry.js';
import { ANSWERS, METHODS, FROMS, OPS, activeScenario, serviceRoutes, keyOf, needsValue, partsOf, whenText, conditionProblem } from '../fakes.js';

const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
export const specOf = (p, service) => { const meta = service.spec && p.specs.find((s) => s.source.location === service.spec); return meta ? specAnalysis(meta.id) : null; };
const routeKeys = (p, service) => [...new Set(serviceRoutes(service, specOf(p, service)).map((r) => `${r.method} ${r.path}`))];

const PLACEHOLDERS = { query: 'status', header: 'X-Tenant', body: 'customer.id' };
// The conditions of a scenario line or a response. at: 'rule-<index>' or 'route-<id>'; path: its route's, or '' for several.
function whenHtml(when, at, path) {
  return (when || []).map((c, j) => {
    const id = (k) => `fk-${at}-when-${j}-${k}`, parts = partsOf(path), pick = c.from === 'path' && parts.length;
    return `<div class="spec-row wrap fk-when"><span class="hint fk-when-word">${j ? 'and' : 'only when'}</span>
      <select id="${id('from')}" aria-label="Part of the request">${options(FROMS, c.from)}</select>
      ${c.from === 'text' ? '' : pick ? `<select id="${id('name')}" aria-label="Address part">${parts.includes(c.name) ? '' : options([[c.name, c.name || 'Choose…']], c.name)}${options(parts.map((x) => [x, x]), c.name)}</select>`
        : `<input type="text" id="${id('name')}" value="${esc(c.name)}" placeholder="${PLACEHOLDERS[c.from] || 'id'}" class="mono fk-when-name" spellcheck="false" aria-label="Name"/>`}
      <select id="${id('op')}" aria-label="Comparison">${options(OPS, c.op)}</select>
      ${needsValue(c) ? `<input type="text" id="${id('value')}" value="${esc(c.value)}" placeholder="${c.op === 'in' ? '2, 5, 9' : ''}" class="mono fk-when-value" spellcheck="false" aria-label="Value"/>` : ''}
      <button class="btn-ghost small" data-action="fakes-when-delete" data-at="${esc(at)}" data-index="${j}" title="Remove condition" aria-label="Remove condition">✕</button>${j === when.length - 1 ? whenButton(at, '+ And') : ''}</div>`;
  }).join('') + (when?.length ? `<p class="warn-text" id="fk-${at}-warn">${esc(whenWarning(when, path))}</p>` : '');
}
export const whenWarning = (when, path) => { const why = conditionProblem(when, path); return why && `⚠ ${why} Until then, no request fits.`; };
const whenButton = (at, label) => `<button class="btn-ghost small" data-action="fakes-when-add" data-at="${esc(at)}" title="Only for some requests, by address, header or body">${label}</button>`;
const addWhen = (when, at) => (when?.length ? '' : whenButton(at, '+ Only when…'));
export const routePath = (route) => route.replace(/^\S+ /, '');

function ruleHtml(p, rules, r, i) {
  const id = (k) => `fk-rule-${i}-${k}`, service = p.fakes.services.find((s) => s.id === r.serviceId), keys = service ? routeKeys(p, service) : [];
  const unread = service?.spec && !specOf(p, service); // its spec isn't loaded yet, so its routes aren't known
  const gone = service && r.route && !keys.includes(r.route), again = rules.findIndex((x) => x.serviceId === r.serviceId && x.route === r.route && whenText(x.when) === whenText(r.when)) < i;
  const num = (k, cls) => `<input type="text" id="${id(k)}" value="${esc(r[k])}" class="${cls}" inputmode="numeric" aria-label="${{ delayMs: 'Delay in milliseconds', percent: 'Percent of calls', first: 'Only the first calls' }[k]}"/>`;
  return `<div class="db-rule"><div class="spec-row wrap fk-rule"><select id="${id('serviceId')}" aria-label="Service"><option value="">Choose a service…</option>${options(p.fakes.services.map((s) => [s.id, s.name]), r.serviceId)}</select>
      <select id="${id('route')}" aria-label="Route"><option value="">every other route</option>${gone ? `<option value="${esc(r.route)}" selected>${esc(r.route)}${unread ? '' : ' (not there)'}</option>` : ''}${options(keys.map((k) => [k, k]), r.route)}</select>
      <label class="hint" for="${id('answer')}">answers</label><select id="${id('answer')}">${ANSWERS.some(([v]) => v === r.answer) ? '' : options([[r.answer, r.answer]], r.answer)}${options(ANSWERS, r.answer)}</select>
      <span class="hint">after</span>${num('delayMs', 'w-60')}<span class="hint">ms, for</span>${num('percent', 'w-50')}<span class="hint">% of calls, only the first</span>${num('first', 'w-50')}<span class="hint">per address (0 = all)</span>
      ${addWhen(r.when, `rule-${i}`)}<button class="btn-ghost small" data-action="fakes-rule-delete" data-index="${i}" title="Remove line" aria-label="Remove line">✕</button></div>
    ${whenHtml(r.when, `rule-${i}`, routePath(r.route))}
    ${gone && !unread ? `<p class="warn-text">⚠ ${esc(service.name)} has no route ${esc(r.route)}, so this line does nothing.</p>` : again ? '<p class="warn-text">⚠ An earlier line is for the same requests, so this one does nothing.</p>' : ''}</div>`;
}

export function scenarioHtml(p) {
  const s = activeScenario(p);
  return `<div class="spec-row wrap"><label class="hint" for="fk-scenario">Scenario</label><select id="fk-scenario" class="fk-pick"><option value="">No faults</option>${options(p.fakes.scenarios.map((x) => [x.id, x.name]), s?.id || '')}</select>
      <button class="btn-ghost small" data-action="fakes-scenario-add">+ Scenario</button>
      ${s ? `<button class="btn-ghost small" data-action="fakes-scenario-rename">Rename…</button><button class="btn-ghost small danger-text" data-action="fakes-scenario-delete">Delete</button>` : ''}
      ${s?.rules.some((r) => r.first > 0) ? '<button class="btn-ghost small" data-action="fakes-reset" title="Start counting the first calls again, e.g. before the next run">Reset counts</button>' : ''}</div>
    ${s ? `${s.rules.map((r, i) => ruleHtml(p, s.rules, r, i)).join('')}
      <div class="spec-row"><button class="btn-ghost small" data-action="fakes-rule-add">+ Line</button><span class="hint">A line for one route wins over "every other route", and a line with a condition over one without. Changes reach running services at once.</span></div>` : ''}`;
}

function routeHtml(service, r, i) {
  const id = (k) => `fk-route-${r.id}-${k}`, first = service.routes.findIndex((x) => keyOf(x) === keyOf(r) && !x.when?.length) === i;
  return `<details class="fk-route" ${S.fakes.open.includes(r.id) ? 'open' : ''}><summary data-action="fakes-route-open" data-id="${esc(r.id)}"><b>${esc(r.method)}</b> <code>${esc(r.path)}</code> <span class="${r.status < 400 ? 'status-ok' : 'status-err'}">${esc(r.status)}</span>${r.when?.length ? ` <span class="hint" id="${id('when')}">only when ${esc(whenText(r.when))}</span>` : first ? '' : ' <span class="hint">when a scenario asks for this status</span>'}</summary>
    <div class="spec-row wrap"><select id="${id('method')}" aria-label="Method" class="fk-short">${options(METHODS.map((m) => [m, m]), r.method)}</select>
      <input type="text" id="${id('path')}" value="${esc(r.path)}" placeholder="/orders/{id}" class="grow mono" spellcheck="false" aria-label="Path"/>
      <label class="hint" for="${id('status')}">Status</label><input type="text" id="${id('status')}" value="${esc(r.status)}" class="w-50" inputmode="numeric"/>
      <label class="hint" for="${id('contentType')}">Type</label><input type="text" id="${id('contentType')}" value="${esc(r.contentType)}" class="db-column" spellcheck="false"/>
      ${addWhen(r.when, `route-${r.id}`)}<button class="btn-ghost small" data-action="fakes-route-delete" data-service="${esc(service.id)}" data-id="${esc(r.id)}" title="Remove response" aria-label="Remove response">✕</button></div>
    ${whenHtml(r.when, `route-${r.id}`, r.path)}
    <textarea id="${id('body')}" rows="6" class="mono w-full" spellcheck="false" aria-label="Response body" placeholder="Response body">${esc(r.body)}</textarea></details>`;
}

function serviceHtml(p, s) {
  const run = S.fakes.running[s.id], id = (k) => `fk-svc-${s.id}-${k}`, spec = specOf(p, s), fromSpec = spec ? serviceRoutes(s, spec).length - new Set(s.routes.map(keyOf)).size : 0;
  return `<section class="rec-mock"><div class="spec-row wrap"><input type="text" id="${id('name')}" value="${esc(s.name)}" class="db-column" aria-label="Name"/>
      <label class="hint" for="${id('port')}">Port</label><input type="text" id="${id('port')}" value="${esc(s.port)}" placeholder="auto" class="w-60" inputmode="numeric" ${run ? 'disabled' : ''}/>
      <label class="hint" for="${id('spec')}">Spec</label><select id="${id('spec')}" ${run ? 'disabled' : ''}><option value="">none</option>${s.spec && !p.specs.some((x) => x.source.location === s.spec) ? `<option value="${esc(s.spec)}" selected>${esc(s.spec)} (not attached)</option>` : ''}${options(p.specs.map((x) => [x.source.location, x.title]), s.spec)}</select>
      ${run ? `<button class="btn-primary danger small" data-action="fakes-stop" data-id="${esc(s.id)}">${icon('stop')} Stop</button>` : `<button class="btn-primary small" data-action="fakes-start" data-id="${esc(s.id)}">${icon('play')} Start</button>`}
      <button class="btn-ghost small danger-text" data-action="fakes-service-delete" data-id="${esc(s.id)}">Delete</button></div>
    ${run ? `<p class="hint">Answering on <code>${esc(run.url)}</code> <button class="btn-ghost small" data-action="copy-text" data-text="${esc(run.url)}">Copy URL</button></p>` : ''}
    ${s.routes.map((r, i) => routeHtml(s, r, i)).join('')}
    ${fromSpec > 0 ? `<p class="hint">${fromSpec} route${fromSpec === 1 ? ' answers' : 's answer'} with the spec's examples. Add a response to give one your own.</p>` : ''}
    <div class="spec-row"><button class="btn-ghost small" data-action="fakes-route-add" data-id="${esc(s.id)}">+ Response</button>
      <button class="btn-ghost small" data-action="fakes-from-traffic" data-id="${esc(s.id)}" title="Responses the intercepting proxy recorded from the real service">From recorded traffic…</button></div></section>`;
}

export function fakeHitsHtml(p) {
  const names = new Map(p.fakes.services.map((s) => [s.id, s.name])), hits = S.fakes.hits.filter((h) => names.has(h.serviceId));
  return hits.length ? `<h4 class="mt-10 section-title">Requests <button class="btn-ghost small" data-action="fakes-hits-clear">Clear</button></h4><div class="mock-hits">${hits.map((h) => `<div class="mock-hit"><span class="hint">${new Date(h.at).toLocaleTimeString()}</span>
    <span>${esc(names.get(h.serviceId))}</span><b>${esc(h.method)}</b> ${esc(h.url)} → <span class="${typeof h.status === 'number' && h.status < 400 ? 'status-ok' : 'status-err'}">${esc(h.status)}</span>
    <span class="hint">${h.route ? '' : 'no route · '}${h.ms} ms</span>${h.note ? ` <span class="${h.note.startsWith('response chosen ') ? 'hint' : 'warn-text'}">${esc(h.note)}</span>` : ''}</div>`).join('')}</div>` : '';
}

export function fakesPageHtml() {
  const p = currentProject();
  if (!p) return '<p class="hint">Select a project first.</p>';
  const { services } = p.fakes, on = services.filter((s) => S.fakes.running[s.id]).length;
  return `<div class="page-head"><h3>Fake services: ${esc(p.name)}</h3></div>
    <p class="hint">Stand-ins for the services your code calls. They answer on this computer only. Point your code at their addresses, then choose a scenario to make some of them slow or fail.</p>
    <div id="fk-scenario-box">${scenarioHtml(p)}</div>
    <h4 class="mt-10 section-title">Services</h4>
    ${services.map((s) => serviceHtml(p, s)).join('')}
    <div class="spec-row"><button class="btn-ghost small" data-action="fakes-service-add">+ Service</button>
      ${on < services.length ? `<button class="btn-primary small" data-action="fakes-start-all">${icon('play')} Start all</button>` : ''}
      ${on ? `<button class="btn-primary danger small" data-action="fakes-stop-all">${icon('stop')} Stop all</button>` : ''}</div>
    <div id="fk-hits">${fakeHitsHtml(p)}</div>`;
}
