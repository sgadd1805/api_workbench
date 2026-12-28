// A request described in words: what Claude is told (the API specs, the names of the variables, never their values), and how its answer
// becomes a request that is checked against the spec. Doing is actions/compose.js, drawing views/compose.js, Claude's instructions are in
// main/aijobs.js. Nothing here sends a request.
//
// Compose: { id: of the question under way, state: 'idle' | 'asking' | 'done' | 'failed', view: 'ask' | 'sent', draft, asking, question,
//            problem: { text, kind, unsent } | null, text: what Claude says about it, made: Made | null, warnings: [text], expect: { status, why } | null, test: add a check of that status,
//            into: id of the empty request it was asked from | '' }
// Made: { fields: for store.js newReq(), checks: checkRequest()'s answer, answer: as Claude gave it, specTitle }
import { S, allRequests, currentPlace, newReq } from './store.js';
import { activeVarInfo, resolve } from './vars.js';
import { buildRequest } from './http.js';
import { docList } from './apidocs.js';
import { wordsOf } from './askdb.js';
import { deref, matchOperation, pathParamsFor } from './openapi/spec.js';
import { specAnalysis } from './openapi/registry.js';
import { operationLabel } from './openapi/generate.js';
import { validateRequest } from './openapi/validate.js';

export const MOST = 120 * 1024;
const all = new Map(); // project id, or '' without one → Compose, for this session
export function composeOf(id = S.projectId || '') { if (!all.has(id)) all.set(id, { id: '', state: 'idle', view: 'ask', draft: '', asking: '', question: '', problem: null, text: '', made: null, warnings: [], expect: null, test: false, into: '' }); return all.get(id); }

// The project's specs and the documents opened to read → [{ meta, analysis }]
export const specMetas = () => { const { project, opened } = docList(); return [...project, ...opened]; };
export const specsHere = () => specMetas().map((meta) => ({ meta, analysis: specAnalysis(meta.id) })).filter((x) => x.analysis);
const titleOf = ({ meta, analysis }) => analysis.doc.info?.title || meta.name || 'API';

// The specs as they are told: without x- extensions, and with an object's fields as a list, each with its name last. main/secrets.js goes by a name
// with a value after it, so a field called "token" would otherwise lose its type. Example values of such fields are left out here.
const PRIVATE = /pass|pwd|secret|token|key|credential|auth|pin$|cvv|cvc|card|iban|ssn/i;
const isMap = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const without = ({ example, examples, default: usual, ...rest }) => rest;
const isObjectSchema = (x) => isMap(x.properties) && Object.values(x.properties).every((s) => isMap(s) || typeof s === 'boolean') && (x.type === undefined || typeof x.type === 'string' || Array.isArray(x.type));
function told(x) {
  if (!isMap(x)) return x;
  if (typeof x.name === 'string' && typeof x.in === 'string') { const { name, ...rest } = PRIVATE.test(x.name) ? { ...without(x), ...(isMap(x.schema) && { schema: without(x.schema) }) } : x; return { ...rest, name }; }
  if (!isObjectSchema(x)) return x;
  const must = new Set(Array.isArray(x.required) ? x.required : []), { required, properties, ...rest } = x;
  const fields = Object.entries(properties).map(([field, s]) => ({ ...(PRIVATE.test(field) && isMap(s) ? without(s) : isMap(s) ? s : {}), ...(must.delete(field) && { must: true }), field }));
  return { ...rest, ...(must.size && { otherMust: [...must].map((field) => ({ field })) }), fields };
}
// The walk goes from the outside in, so a field's own fields are written the same way. "must" is the field's place in its object's "required" list.
const plain = (v) => JSON.stringify(v, (k, x) => (k.startsWith('x-') ? undefined : told(x)));
const refsIn = (json) => [...json.matchAll(/"\$ref":"(#[^"]+)"/g)].map((m) => m[1]);

// Every operation in full while there is room, the ones whose names the question uses first; of the rest only method, path and summary.
export function specText(specs, question, most = MOST) {
  const asked = wordsOf(question), found = [];
  specs.forEach(({ analysis }, n) => { for (const op of analysis.operations) {
    const hits = (s) => [...wordsOf(String(s || '').replace(/[/{}_.-]/g, ' '))].filter((w) => asked.has(w)).length;
    found.push({ n, op, score: hits(op.path) * 3 + hits(op.summary) * 3 + hits(op.operationId) * 2 + hits(op.tags.join(' ')) + Math.min(hits(op.description), 3) + (asked.has(op.method.toLowerCase()) ? 1 : 0) });
  } });
  const full = specs.map(() => []), shared = specs.map(() => new Map()), names = specs.map(() => []); let left = most;
  for (const { n, op } of [...found].sort((a, b) => b.score - a.score)) {
    const { doc } = specs[n].analysis, item = deref(doc, doc.paths[op.path]), raw = item[op.method.toLowerCase()];
    const json = plain({ ...raw, ...(item.parameters && { parameters: [...item.parameters, ...(raw.parameters || [])] }) }), more = new Map(), todo = refsIn(json);
    while (todo.length) { const ref = todo.pop(); if (more.has(ref) || shared[n].has(ref)) continue; const s = plain(deref(doc, { $ref: ref })) || '{}'; more.set(ref, s); todo.push(...refsIn(s)); }
    const size = op.key.length + json.length + [...more].reduce((t, [k, v]) => t + k.length + v.length + 3, 0);
    if (size > left) { names[n].push(operationLabel(op)); continue; }
    left -= size; full[n].push(`${op.key}\n${json}`); for (const [k, v] of more) shared[n].set(k, v);
  }
  return specs.map((x, n) => {
    const a = x.analysis, rest = []; for (const s of names[n]) { if (left + 20000 < s.length) break; left -= s.length; rest.push(s); }
    return `Spec ${n + 1}: ${titleOf(x)}\n${full[n].join('\n')}${shared[n].size ? `\nShared parts:\n${[...shared[n]].map(([k, v]) => `${k} ${v}`).join('\n')}` : ''}${a.security.length ? `\nSign-in unless an operation says otherwise: ${plain(a.security)}` : ''}${rest.length ? `\nAlso there, without their details:\n${rest.join('\n')}${rest.length < names[n].length ? `\nand ${names[n].length - rest.length} more` : ''}` : ''}`;
  }).join('\n\n');
}
// What there is besides the spec: the names of the variables, and without a spec the addresses of the requests there are.
export function aroundText(p, specs) {
  const names = Object.keys(activeVarInfo(p)), requests = specs.length ? [] : allRequests(p).filter((r) => r.url && !r.kind).slice(0, 200);
  return `${names.length ? `Variables, by name: ${names.join(', ')}` : 'No variables are set.'}${requests.length ? `\nRequests there are:\n${requests.map((r) => `${r.method} ${r.url.split('?')[0]} (${r.name})`).join('\n')}` : ''}`;
}
const inside = (s) => String(s).replace(/<(\/?)(specs|around|before|question|problems)\b/gi, '‹$1$2');
// before: { question, answer } asked last; wrong: { answer, problems: [text] } when Claude's own request doesn't fit the spec
export const composeText = ({ question, specs, around, before, wrong }) => `<specs>\n${inside(specs || 'There is no API spec here.')}\n</specs>\n<around>\n${inside(around)}\n</around>${before ? `\n<before>\nThe question before this one: ${inside(before.question)}\n${inside(JSON.stringify(before.answer))}\n</before>` : ''}\n<question>\n${inside(question)}\n</question>${wrong ? `\nYou answered with this request, and it doesn't fit the spec. Repair it, or if the question wants it that way, answer the same again.\n${inside(JSON.stringify(wrong.answer))}\n<problems>\n${inside(wrong.problems.join('\n'))}\n</problems>` : ''}`;

// What goes in front of a path of the spec: {{baseUrl}} when it's set, with the spec's own base path when the project's other requests write it out or the variable doesn't hold it.
export function baseFor(p, analysis) {
  const vars = activeVarInfo(p), lead = analysis.basePaths[0] || '', server = analysis.serverUrls[0] || '';
  if (!vars.baseUrl) return /^https?:\/\//i.test(server) ? server : '{{baseUrl}}';
  for (const r of allRequests(p)) { const m = r.url.startsWith('{{baseUrl}}') && matchOperation(analysis, r.method, r.url.slice(11)); if (m) return `{{baseUrl}}${m.base}`; }
  const own = /^(?:[a-z]+:\/\/)?[^/]*(\/[^?#]*)?/i.exec(resolve(String(vars.baseUrl.value), {}))?.[1]?.replace(/\/$/, '') || '';
  return own.endsWith(lead) ? '{{baseUrl}}' : `{{baseUrl}}${lead}`;
}
const tidy = (s) => { if (s.includes('\n')) return s; try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };

// Claude's answer → Made, or null when it has no request
export function makeRequest(answer, p, specs) {
  const url = String(answer.url || '').trim(); if (!url) return null;
  const spec = specs[answer.spec - 1], method = String(answer.method).toUpperCase(), path = /^\//.test(url);
  const op = path && spec ? (spec.analysis.byKey.get(answer.operation) || matchOperation(spec.analysis, method, url)?.op || null) : null;
  const b = answer.body, form = b.fields.map((f) => ({ k: f.name, v: f.file ? '' : f.value, on: true, ...(f.file && { file: true }) }));
  const fields = {
    name: String(answer.title || '').trim().slice(0, 80) || 'New request', method, url: path ? `${spec ? baseFor(p, spec.analysis) : '{{baseUrl}}'}${url}` : url,
    headers: answer.headers.filter((h) => h.name.trim()).map((h) => ({ k: h.name.trim(), v: h.value, on: true })),
    body: { none: { type: 'none', text: '', form: [] }, json: { type: 'json', text: tidy(b.text), form: [] }, text: { type: 'raw', text: b.text, form: [] }, form: { type: 'form', text: '', form }, multipart: { type: 'multipart', text: '', form } }[b.type],
    ...(answer.signedOut && { auth: { type: 'none' } }), spec: op ? { specId: spec.meta.id, opKey: op.key } : null,
  };
  return { fields, answer, specTitle: op ? titleOf(spec) : '', checks: checkRequest(fields, p, op && spec.analysis, op, url) };
}
// → { op: whether there was an operation to check against, missing: [names of variables that aren't set], errors: [text], warnings: [text] }
export function checkRequest(fields, p, analysis, op, path) {
  const wire = buildRequest({ p, f: null, r: newReq(structuredClone(fields)) }), missing = wire.missingVars, out = { op: !!op, missing, errors: [], warnings: [] };
  if (/\[REDACTED\]/.test(JSON.stringify(fields))) out.warnings.push('Credentials were taken out of what Claude got, so fill in what says [REDACTED]');
  if (!op) return out;
  const vars = Object.fromEntries(Object.entries(activeVarInfo(p)).map(([k, v]) => [k, v.value]));
  const url = `http://spec${analysis.basePaths[0] || ''}${resolve(path, vars)}${/[?&]/.test(wire.url) && !path.includes('?') ? wire.url.slice(wire.url.indexOf('?')) : ''}`; // the address in front doesn't matter here
  for (const i of validateRequest(analysis, op, { ...wire, url }, pathParamsFor(analysis, op, url))) {
    if (/^is the unresolved variable/.test(i.message)) continue;
    // The parser quotes the body, which holds the values of variables.
    out[i.level === 'error' ? 'errors' : 'warnings'].push(`${i.where}: ${i.message.replace(/^(is not valid JSON) .*$/s, '$1')}`);
  }
  return out;
}
