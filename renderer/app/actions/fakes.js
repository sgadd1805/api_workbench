// Fake services page (views/fakes.js): starting and stopping them (main/mock.js), and keeping the running ones in step with
// what's saved, wherever it was changed (this page, a project file, undo, a deleted project).
import { DB, S, currentProject, saveDB, onAfterSave } from '../store.js';
import { notify } from '../../shared/notify.js';
import { newService, newRoute, newScenario, newRule, serviceRoutes, basePathOf, rulesFor, activeScenario, routesFromTraffic, ruleNumber, RULE_LIMITS, portOf, mockId, keyOf, newCondition, whenText } from '../fakes.js';
import { recordedHosts } from '../recorded.js';
import { ensureProjectSpecs, specLoadError } from '../openapi/registry.js';
import { scenarioHtml, fakeHitsHtml, specOf, whenWarning, routePath } from '../views/fakes.js';
import { renderPage, renderStatusBar } from '../views/index.js';
import { showing } from '../groups.js';
import { openModal } from '../modal.js';
import { undoable } from '../undo.js';
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { setPage } from './core.js';

const st = () => S.fakes;
const api = () => window.electronAPI;
const rerender = () => { renderPage('fakes'); renderStatusBar(); };
const save = () => { saveDB(); sync(); };
const HITS = 200;
const PREFIX = mockId({ id: '' });

const find = (id) => { for (const p of DB.projects) { const s = p.fakes?.services.find((x) => x.id === id); if (s) return { p, s }; } return null; };
const wanted = (p, s) => ({ routes: serviceRoutes(s, specOf(p, s)), rules: rulesFor(activeScenario(p), s.id) });
const refresh = (id, html) => { const el = document.getElementById(id), p = currentProject(); if (el && p && showing('fakes')) el.innerHTML = html(p); };

// Sends running services what changed, and stops those that aren't there any more.
function sync() {
  let stopped = false;
  for (const [id, run] of Object.entries(st().running)) {
    const at = find(id);
    if (!at) { api().mockStop(PREFIX + id); delete st().running[id]; stopped = true; continue; }
    const now = wanted(at.p, at.s), changed = {};
    // New rules restart the first-calls counts, so they're sent only when they differ.
    if (at.s.spec && !specOf(at.p, at.s)) delete now.routes; // its spec isn't loaded, or was detached: it keeps the routes it has
    for (const k of Object.keys(now)) { const text = JSON.stringify(now[k]); if (text !== run.sent[k]) { changed[k] = now[k]; run.sent[k] = text; } }
    if (Object.keys(changed).length) api().mockUpdate({ id: PREFIX + id, ...changed });
  }
  if (stopped) renderStatusBar();
}

let wired = null;
const wire = () => (wired ||= (async () => {
  onAfterSave(sync);
  let timer = 0;
  api().onMockHit((h) => {
    if (!h.id.startsWith(PREFIX)) return;
    st().hits.unshift({ ...h, serviceId: h.id.slice(PREFIX.length) }); st().hits.length = Math.min(st().hits.length, HITS);
    timer ||= setTimeout(() => { timer = 0; refresh('fk-hits', fakeHitsHtml); }, 150);
  });
  // The window was reloaded: they're still running.
  for (const m of await api().mockList() || []) if (m.id.startsWith(PREFIX)) st().running[m.id.slice(PREFIX.length)] ||= { url: `http://127.0.0.1:${m.port}${m.basePath}`, sent: {} };
  await Promise.all([...new Set(Object.keys(st().running).map((id) => find(id)?.p).filter(Boolean))].map(ensureProjectSpecs));
  sync();
})());

const starting = new Set();
async function start(p, s) {
  if (st().running[s.id] || starting.has(s.id)) return true;
  if (s.port !== '' && !portOf(s.port)) { notify(`${s.name}: the port must be a number from 1 to 65535`, 'error'); return false; }
  starting.add(s.id);
  try {
    await ensureProjectSpecs(p);
    const spec = specOf(p, s), meta = p.specs.find((x) => x.source.location === s.spec);
    if (s.spec && !spec) { notify(`${s.name}: its spec ${meta ? `can't be read: ${specLoadError(meta.id)}` : "isn't attached to this project"}`, 'error', 8000); return false; }
    const { routes, rules } = wanted(p, s);
    if (!routes.length) { notify(`${s.name} has nothing to answer yet: add a response or choose a spec`, 'error'); return false; }
    const r = await api().mockStart({ id: mockId(s), routes, rules, port: portOf(s.port), basePath: basePathOf(spec) });
    if (!r.ok) { notify(`${s.name}: ${r.error}`, 'error', 7000); return false; }
    st().running[s.id] = { url: r.url, sent: { routes: JSON.stringify(routes), rules: JSON.stringify(rules) } };
    s.port = r.port; save(); // the same address next time, so the code calling it keeps working
    return true;
  } finally { starting.delete(s.id); }
}
async function stop(id) { await api().mockStop(PREFIX + id); delete st().running[id]; }

const rename = (title, value, ok) => openModal({ title, ok: 'Save', fields: [{ key: 'name', label: 'Name', value }], onOk: ({ name }) => { if (name.trim()) ok(name.trim()); } });
// An action on the current project's fakes, then saved and shown.
const change = (fn) => (d) => { const p = currentProject(); if (!p) return; fn(p.fakes, d, p); save(); rerender(); };
const routeOf = (p, id) => { for (const s of p.fakes.services) { const r = s.routes.find((x) => x.id === id); if (r) return { s, r }; } return null; };
// What a condition belongs to, from 'rule-<index>' or 'route-<id>'. → { x: the line or response, path: its route's }
function ownerOf(p, at) {
  const [, kind, id] = /^(rule|route)-(.+)$/.exec(at) || [], x = kind === 'rule' ? activeScenario(p)?.rules[+id] : kind && routeOf(p, id)?.r;
  return x ? { x, path: kind === 'rule' ? routePath(x.route) : x.path } : null;
}

export const fakesActions = {
  async 'open-fakes'() {
    setPage('fakes');
    const p = currentProject();
    await wire();
    if (p) await ensureProjectSpecs(p);
    rerender();
  },
  async 'fakes-start'(d) { const p = currentProject(), s = p?.fakes.services.find((x) => x.id === d.id); if (!s) return; await wire(); await start(p, s); rerender(); },
  async 'fakes-start-all'() { const p = currentProject(); if (!p) return; await wire(); for (const s of p.fakes.services) await start(p, s); rerender(); },
  async 'fakes-stop'(d) { await stop(d.id); rerender(); },
  async 'fakes-stop-all'() { await Promise.all((currentProject()?.fakes.services || []).filter((s) => st().running[s.id]).map((s) => stop(s.id))); rerender(); },
  'fakes-service-add': change((f) => { f.services.push(newService({ name: `Service ${f.services.length + 1}` })); }),
  'fakes-service-delete'(d) {
    const f = currentProject()?.fakes, s = f?.services.find((x) => x.id === d.id); if (!s) return;
    undoable(`Deleted ${s.name}`, () => { f.services = f.services.filter((x) => x !== s); for (const x of f.scenarios) x.rules = x.rules.filter((r) => r.serviceId !== s.id); });
    sync();
  },
  'fakes-route-add': change((f, d) => { const r = newRoute(); f.services.find((s) => s.id === d.id)?.routes.push(r); st().open.push(r.id); }),
  'fakes-route-delete'(d) {
    const s = currentProject()?.fakes.services.find((x) => x.id === d.service), r = s?.routes.find((x) => x.id === d.id); if (!r) return;
    undoable(`Deleted ${keyOf(r)} (${r.status})`, () => { s.routes = s.routes.filter((x) => x !== r); });
    sync();
  },
  'fakes-route-open'(d) { const open = st().open; st().open = open.includes(d.id) ? open.filter((x) => x !== d.id) : [...open, d.id]; },
  'fakes-from-traffic'(d) {
    const s = currentProject()?.fakes.services.find((x) => x.id === d.id), hosts = recordedHosts(S.proxy.exchanges); if (!s) return;
    if (!hosts.length) return notify('No recorded responses yet: run the code through the intercepting proxy first (HTTPS needs "Decrypt HTTPS")', 'error', 8000);
    openModal({ title: `Responses for ${s.name}`, ok: 'Add responses', hint: 'They are saved with the project, and go into an exported project file and backups. If the real service returned personal data, replace it here before you share either.',
      fields: [{ key: 'host', label: 'Recorded from', type: 'select', value: hosts[0].host, options: hosts.map((h) => ({ value: h.host, label: `${h.host} (${h.count} exchanges)` })) }],
      onOk: ({ host }) => {
        const { routes, skipped } = routesFromTraffic(S.proxy.exchanges, host), have = new Set(s.routes.map((r) => `${keyOf(r)} ${r.status}`)), add = routes.filter((r) => !have.has(`${keyOf(r)} ${r.status}`));
        s.routes.push(...add); save(); rerender();
        const kept = routes.length - add.length;
        notify([`Added ${add.length} response${add.length === 1 ? '' : 's'}`, kept && `${kept} already there`, skipped && `${skipped} left out (binary or over 200 KB)`].filter(Boolean).join(', '));
      } });
  },
  'fakes-scenario-add'() { rename('New scenario', '', (name) => change((f) => { const x = newScenario({ name, rules: [newRule({ serviceId: f.services[0]?.id || '' })] }); f.scenarios.push(x); f.active = x.id; })()); },
  'fakes-scenario-rename'() { const x = currentProject() && activeScenario(currentProject()); if (x) rename('Rename scenario', x.name, (name) => { x.name = name; save(); rerender(); }); },
  'fakes-scenario-delete'() {
    const p = currentProject(), x = p && activeScenario(p); if (!x) return;
    undoable(`Deleted ${x.name}`, () => { p.fakes.scenarios = p.fakes.scenarios.filter((y) => y !== x); p.fakes.active = ''; });
    sync();
  },
  'fakes-rule-add': change((f, _d, p) => { activeScenario(p)?.rules.push(newRule({ serviceId: f.services[0]?.id || '' })); }),
  'fakes-rule-delete': change((_f, d, p) => { activeScenario(p)?.rules.splice(+d.index, 1); }),
  'fakes-when-add': change((_f, d, p) => { const o = ownerOf(p, d.at); if (o) (o.x.when ||= []).push(newCondition(o.path)); }),
  'fakes-when-delete': change((_f, d, p) => { ownerOf(p, d.at)?.x.when?.splice(+d.index, 1); }),
  async 'fakes-reset'() { await Promise.all((currentProject()?.fakes.services || []).filter((s) => st().running[s.id]).map((s) => api().mockReset(mockId(s)))); notify('The first calls are counted from the start again'); },
  'fakes-hits-clear'() { st().hits = []; refresh('fk-hits', fakeHitsHtml); },
};

let refreshTimer = 0;
export function onFakesInput(el) {
  const p = currentProject(); if (!p || !el.id?.startsWith('fk-')) return false;
  let m = /^fk-rule-(\d+)-(delayMs|percent|first)$/.exec(el.id);
  if (m && m[2] in RULE_LIMITS) { const r = activeScenario(p)?.rules[+m[1]]; if (r) { r[m[2]] = ruleNumber(m[2], el.value.trim() || (m[2] === 'percent' ? 100 : 0)); saveDB(); } return true; }
  m = /^fk-(.+)-when-(\d+)-(name|value)$/.exec(el.id);
  if (m && el.tagName !== 'SELECT') {
    const o = ownerOf(p, m[1]), c = o?.x.when?.[+m[2]];
    if (c) {
      c[m[3]] = el.value.trim(); saveDB();
      // Only the words about it change, so typing isn't interrupted.
      const say = (id, text) => { const at = document.getElementById(id); if (at) at.textContent = text; };
      say(`fk-${m[1]}-warn`, whenWarning(o.x.when, o.path)); say(`fk-${m[1]}-when`, `only when ${whenText(o.x.when)}`);
    }
    return true;
  }
  m = /^fk-svc-(.+)-(name|port)$/.exec(el.id);
  if (m) { const s = p.fakes.services.find((x) => x.id === m[1]); if (s) { s[m[2]] = m[2] === 'port' ? el.value.trim() : el.value; saveDB(); refreshScenario(); } return true; }
  m = /^fk-route-(.+)-(path|status|contentType|body)$/.exec(el.id);
  if (m) {
    const r = routeOf(p, m[1])?.r;
    if (r) { r[m[2]] = m[2] === 'status' ? (/^[2-5]\d\d$/.test(el.value.trim()) ? +el.value : r.status) : el.value; saveDB(); if (m[2] === 'path') refreshScenario(); }
    return true;
  }
  return el.tagName !== 'SELECT';
}
// The scenario names services and routes. Only that part is redrawn, so typing isn't interrupted.
function refreshScenario() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh('fk-scenario-box', scenarioHtml), 400); }

export function onFakesChange(el) {
  const p = currentProject(); if (!p || !el.id?.startsWith('fk-')) return false;
  if (el.id === 'fk-scenario') { p.fakes.active = el.value; save(); rerender(); return true; }
  let m = /^fk-rule-(\d+)-(serviceId|route|answer)$/.exec(el.id);
  if (m) { const r = activeScenario(p)?.rules[+m[1]]; if (r) { r[m[2]] = el.value; if (m[2] === 'serviceId') r.route = ''; save(); rerender(); } return true; }
  m = /^fk-(.+)-when-(\d+)-(from|name|op)$/.exec(el.id);
  if (m && el.tagName === 'SELECT') {
    const o = ownerOf(p, m[1]), c = o?.x.when?.[+m[2]];
    if (c) { c[m[3]] = el.value; if (m[3] === 'from') c.name = el.value === 'path' ? newCondition(o.path).name : ''; save(); rerender(); }
    return true;
  }
  m = /^fk-svc-(.+)-spec$/.exec(el.id);
  if (m) { const s = p.fakes.services.find((x) => x.id === m[1]); if (s) { s.spec = el.value; save(); rerender(); } return true; }
  m = /^fk-route-(.+)-method$/.exec(el.id);
  if (m) { const at = routeOf(p, m[1]); if (at) { at.r.method = el.value; save(); rerender(); } return true; }
  return true;
}

// Status bar: running services and the scenario they follow, so a forgotten one isn't mistaken for a real failure.
export function fakesStatusItem() {
  const ids = Object.keys(st().running); if (!ids.length) return '';
  const scenarios = [...new Set(ids.map(find).filter(Boolean).map(({ p }) => activeScenario(p)?.name).filter(Boolean))];
  return `<button class="status-item${scenarios.length ? ' warn-text' : ''}" data-action="open-fakes" title="Fake services">${icon('fakes')} ${ids.length} fake service${ids.length === 1 ? '' : 's'}${scenarios.length ? ` · ${esc(scenarios.join(', '))}` : ''}</button>`;
}
