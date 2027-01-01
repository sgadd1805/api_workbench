// Fake services: stand-ins for the services a job calls, served by main/mock.js on this computer, and scenarios that say
// which of them fail and how. Page: views/fakes.js, actions/fakes.js.
// p.fakes = { services: [service], scenarios: [scenario], active: scenario id, or '' for no faults }
import { uid } from './store.js';
import { mockRoutes, mockBasePath } from './openapi/mock.js';
import { recordedRoutes } from './recorded.js';

// spec: the location of one of the project's specs, whose examples answer the routes that have no response here.
export const newService = (x = {}) => ({ id: uid(), name: 'New service', port: '', spec: '', routes: [], ...x });
// The same method and path can be there again with another status, where the first one is the usual answer, or with
// conditions (when), where the first one that fits the request is.
export const newRoute = (x = {}) => ({ id: uid(), method: 'GET', path: '/', status: 200, contentType: 'application/json', body: '', when: [], ...x });
export const newScenario = (x = {}) => ({ id: uid(), name: 'New scenario', rules: [], ...x });
// route: 'GET /orders/{id}', or '' for every route without a line of its own. The other fields: main/mock.js.
export const newRule = (x = {}) => ({ serviceId: '', route: '', answer: '', delayMs: 0, percent: 100, first: 0, when: [], ...x });

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const ANSWERS = [['', 'as usual'], ['empty', 'empty body'], ['drop', 'dropped connection'], ['hang', 'no answer (hang)'],
  ...['400', '401', '403', '404', '409', '429', '500', '502', '503', '504'].map((c) => [c, c])];
export const isAnswer = (a) => ANSWERS.some(([v]) => v === a) || /^[2-5]\d\d$/.test(a);
export const RULE_LIMITS = { delayMs: [0, 600000], percent: [0, 100], first: [0, 100000] };
// What was typed or written in a file, as a whole number within the field's limits.
export const ruleNumber = (key, v) => { const [min, max] = RULE_LIMITS[key], n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : key === 'percent' ? 100 : 0; };

// Conditions on the request (what they mean: main/fakewhen.js).
export const FROMS = [['path', 'address part'], ['query', 'query parameter'], ['header', 'header'], ['body', 'body field'], ['text', 'body text']];
export const OPS = [['is', 'is'], ['not', 'is not'], ['in', 'is one of'], ['contains', 'contains'], ['matches', 'matches pattern'], ['more', 'is more than'], ['less', 'is less than'], ['there', 'is there'], ['missing', 'is missing']];
export const needsValue = (c) => c.op !== 'there' && c.op !== 'missing';
export const partsOf = (path) => [...String(path || '').matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
export const newCondition = (path) => { const [part] = partsOf(path); return { from: part ? 'path' : 'body', name: part || '', op: 'is', value: '' }; };
const label = (list, v) => list.find(([k]) => k === v)?.[1] || v;
const conditionText = (c) => [c.from === 'text' ? 'body' : c.from === 'path' || c.from === 'body' ? c.name : `${c.from === 'query' ? 'parameter' : 'header'} ${c.name}`, label(OPS, c.op), needsValue(c) && c.value].filter(Boolean).join(' ');
export const whenText = (when) => (when || []).map(conditionText).join(' and ');
// Why a condition can't hold for any request, or ''. path: the route's, or '' when it's for several.
export function conditionProblem(when, path = '') {
  for (const c of when || []) {
    if (c.from !== 'text' && !String(c.name).trim()) return `Say which ${label(FROMS, c.from)} to look at.`;
    if (c.from === 'path' && path && !partsOf(path).includes(c.name)) return `${path} has no {${c.name}}.`;
    if (!needsValue(c)) continue;
    if (!String(c.value).trim()) return 'Fill in the value to compare with.';
    if ((c.op === 'more' || c.op === 'less') && !Number.isFinite(Number(c.value))) return `${c.value} isn't a number.`;
    if (c.op === 'matches') try { new RegExp(c.value); } catch { return `${c.value} isn't a valid pattern.`; }
  }
  return '';
}

export const mockId = (service) => `fake:${service.id}`;
export const portOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0; };
export const keyOf = (r) => `${r.method} ${pathOf(r.path)}`;
function pathOf(path) { const p = String(path || '').trim().split(/[?#]/)[0]; return p.startsWith('/') ? p : `/${p}`; }

// → routes for main/mock.js: the service's own, then its spec's for the rest. An own response keeps the spec's other statuses,
// and with only conditional ones the spec's example stays the usual answer.
export function serviceRoutes(service, analysis = null) {
  const own = new Map(), bySpec = new Map((analysis ? mockRoutes(analysis) : []).map((r) => [`${r.method} ${r.path}`, r]));
  for (const x of service.routes) {
    const key = keyOf(x), code = String(x.status);
    const r = own.get(key) || own.set(key, { method: x.method, path: pathOf(x.path), defaultCode: bySpec.get(key)?.defaultCode, responses: { ...bySpec.get(key)?.responses } }).get(key);
    if (x.when?.length) { (r.variants ||= []).push({ when: x.when, because: whenText(x.when), code, contentType: x.contentType || null, body: x.body === '' ? null : x.body }); continue; }
    if (!r.mine) r.defaultCode = code;
    if (!r.mine?.has(code)) r.responses[code] = { contentType: x.contentType || null, body: x.body === '' ? null : x.body };
    (r.mine ||= new Set()).add(code);
  }
  return [...[...own.values()].map(({ mine: _mine, ...r }) => r), ...[...bySpec].filter(([key]) => !own.has(key)).map(([, r]) => r)];
}
export const basePathOf = (analysis) => (analysis ? mockBasePath(analysis) : '');

export const activeScenario = (p) => p.fakes.scenarios.find((s) => s.id === p.fakes.active) || null;
export const rulesFor = (scenario, serviceId) => (scenario?.rules || []).filter((r) => r.serviceId === serviceId)
  .map(({ route, answer, delayMs, percent, first, when }) => ({ route, answer, delayMs, percent, first, ...(when?.length && { when, because: whenText(when) }) }));

// New ids for a copied project's fakes: a service is served under its id, so two projects can't share one.
export function renewFakeIds(p) {
  const fresh = (list) => new Map(list.map((x) => [x.id, (x.id = uid())])), services = fresh(p.fakes.services), scenarios = fresh(p.fakes.scenarios);
  p.fakes.active = scenarios.get(p.fakes.active) || '';
  for (const s of p.fakes.services) fresh(s.routes);
  for (const x of p.fakes.scenarios) for (const r of x.rules) r.serviceId = services.get(r.serviceId) || '';
}

const MAX_BODY = 200000;
// Traffic recorded by the proxy → routes with text responses, the latest one first. Headers aren't kept: they can hold tokens.
// → { routes, skipped: responses left out (binary or very large) }
export function routesFromTraffic(exchanges, host) {
  const routes = []; let skipped = 0;
  for (const r of recordedRoutes(exchanges, { host })) {
    if (!METHODS.includes(r.method)) continue;
    const codes = Object.keys(r.responses).sort((a, b) => (b === r.defaultCode) - (a === r.defaultCode));
    for (const code of codes) {
      const x = r.responses[code];
      if (x.bodyBase64 != null || x.body.length > MAX_BODY) { skipped++; continue; }
      routes.push(newRoute({ method: r.method, path: r.path, status: +code, contentType: x.contentType || '', body: x.body }));
    }
  }
  return { routes, skipped };
}
