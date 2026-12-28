// Tests that Claude suggests for a response: what it is told, and how a test goes into the request's script after the response
// (scripts.js runs that, in the sandbox). Doing is actions/suggest.js, drawing views/suggest.js, Claude's instructions are in main/aijobs.js.
//
// Suggest: { id, state: 'asking' | 'done' | 'failed', shown, view: 'tests' | 'sent', tests: [{ title, why, code, on, fails: it fails on this very response }],
//            more: [{ title, ask }], code: the code shows, added: how many were added (null = not yet), sent: what Claude was told, problem: { text, kind, unsent } | null }
import { runsFor } from './history.js';
import { runScript } from './scripts.js';
import { operationFor } from './openapi/registry.js';
import { specText } from './compose.js';

const all = new WeakMap(); // response → Suggest
export const suggestOf = (res) => all.get(res) || null;
export function startSuggest(res) { const s = { id: '', state: 'asking', shown: true, view: 'tests', tests: [], more: [], code: false, added: null, sent: '', problem: null }; all.set(res, s); return s; }

// The operation's part of the API spec, or ''
export function operationText(loc, res) {
  const m = res.requestData && operationFor(loc, res.requestData.method, res.requestData.url); if (!m) return '';
  return specText([{ meta: m.meta, analysis: { ...m.analysis, operations: [m.op] } }], '');
}
const inside = (s) => String(s).replace(/<(\/?)(exchange|spec|times|existing)\b/gi, '‹$1$2');
// sections: [{ title or key, text }] as main/claude.js gives them, without secrets
export function suggestText({ sections, spec, times, existing }) {
  return `<exchange>\n${inside(sections.map((x) => `${x.title}:\n${x.text}`).join('\n\n'))}\n</exchange>${spec ? `\n<spec>\n${inside(spec)}\n</spec>` : ''}\n<times>\n${times.length ? `Milliseconds, latest first: ${times.join(', ')}` : 'Not known.'}\n</times>\n<existing>\n${inside(existing || 'No tests yet.')}\n</existing>`;
}
export const timesOf = (reqId, status) => runsFor(reqId, 20).filter((r) => r.status === status && r.time > 0).map((r) => Math.round(r.time));
export const existingOf = (r) => [...(r.assertions || []).filter((a) => a.trim()), r.scripts?.post || ''].join('\n').trim();

// One test as it stands in the script. Bruno's test() ignores what the function returns, so there it throws.
export function testCode({ title, code }, script = '') {
  const body = /\bbody\b/.test(code) ? '  const body = response.json();\n' : '', bruno = /^\s*\/\/ From Bruno\b|\bbru\s*\.\s*\w/.test(script);
  return `test(${JSON.stringify(title)}, () => {\n${body}${bruno ? `  if (!(${code})) throw new Error('not so');` : `  return ${code};`}\n});`;
}
const named = (script, title) => script.includes(`test(${JSON.stringify(title)},`);
// → { script: the one with the tests in it, added: how many weren't there yet }
export function withTests(script, tests) {
  const fresh = tests.filter((t) => !named(script, t.title));
  return { script: [script.trimEnd(), ...fresh.map((t) => testCode(t, script))].filter(Boolean).join('\n') + (fresh.length ? '\n' : ''), added: fresh.length };
}
// Tries each test on the response it was suggested for, alone, in the sandbox that has no network → the ones that run, with whether they fail
export async function tryTests(tests, { request, response, vars }) {
  const tried = await Promise.all(tests.map(async (t) => { const r = await runScript(testCode(t), 'post', { request, response, vars }, 2000), x = r.tests[0]; return r.ok && x && !x.error ? { ...t, fails: !x.ok } : null; }));
  return tried.filter(Boolean);
}
