// A request described in words (compose.js, views/compose.js): Claude writes it, it is checked against the spec here, and opens as a
// request like any other. Nothing on this page sends it.
import { notify } from '../../shared/notify.js';
import { DB, S, addRequest, currentPlace, findReq, newReq, saveDB, tabFor, uid } from '../store.js';
import { chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { aroundText, composeOf, composeText, makeRequest, specMetas, specText, specsHere } from '../compose.js';
import { ensureProjectSpecs } from '../openapi/registry.js';
import { renderAll, renderPage } from '../views/index.js';
import { openReq, setPage, withRequestProject } from './core.js';
import { openSetup } from './chat.js';

const call = (op, args) => window.electronAPI.claudeChat(op, args);
const draw = () => renderPage('compose');
const focusBox = () => document.getElementById('compose-text')?.focus();

async function ask(question) {
  if (!chatOn()) return openSetup();
  const c = composeOf(), p = currentPlace(); if (c.state === 'asking' || !question.trim()) return null;
  const id = `request:${uid()}`, mine = () => c.id === id && c.state === 'asking', before = c.made ? { question: c.question, answer: c.made.answer } : null, secrets = cachedTokenValues();
  Object.assign(c, { id, state: 'asking', view: 'ask', problem: null, asking: question.trim(), draft: '' }); draw();
  try {
    await ensureProjectSpecs({ specs: specMetas() }); if (!mine()) return null;
    const specs = specsHere(), told = { question: c.asking, specs: specText(specs, `${c.asking} ${before?.question || ''}`), around: aroundText(p, specs), before }; let wrong = null, answer, made;
    // A request that doesn't fit the spec goes back once, with what is wrong. When a variable has no value yet, that can be the reason, so then it stays.
    for (let go = 0; go < 2; go++) {
      const r = await call('job', { id, settings: DB.settings.chat, job: 'request', text: composeText({ ...told, wrong }), secrets }); if (!mine()) return null;
      if (!r.ok) throw Object.assign(new Error(r.error), { kind: r.kind, unsent: r.unsent && !go });
      answer = r.answer; made = makeRequest(answer, p, specs);
      if (!made?.checks.errors.length || made.checks.missing.length) break;
      wrong = { answer, problems: made.checks.errors };
    }
    Object.assign(c, { state: 'done', question: c.asking, text: answer.text.trim(), made, warnings: answer.warnings.filter((w) => w.trim()), expect: made && answer.expect?.status >= 100 && answer.expect.status < 600 ? answer.expect : null, test: false });
  } catch (err) { if (!mine()) return null; Object.assign(c, { state: 'failed', draft: c.draft || c.asking, problem: { text: err.message, kind: err.kind || '', unsent: !!err.unsent } }); }
  draw(); return null;
}

export const composeActions = {
  async 'open-compose'() { if (!chatOn()) return openSetup(); setPage('compose'); focusBox(); if (await ensureProjectSpecs({ specs: specMetas() })) draw(); return null; },
  'compose-in'(d) { S.projectId = d.id; saveDB(); return composeActions['open-compose'](); },
  // From a new request that is still empty: what Claude writes goes into it.
  'compose-here'() { const loc = S.req && findReq(S.req.id); if (loc) { S.projectId = loc.p.id; composeOf().into = loc.r.id; } return composeActions['open-compose'](); },
  'compose-send': () => ask(composeOf().draft),
  'compose-stop'() { const c = composeOf(), { id } = c; Object.assign(c, { id: '', state: c.question ? 'done' : 'idle', draft: c.draft || c.asking }); call('stop', { id }); draw(); focusBox(); },
  'compose-test'() { const c = composeOf(); c.test = !c.test; draw(); },
  'compose-sent'() { const c = composeOf(); c.view = c.view === 'sent' ? 'ask' : 'sent'; draw(); },
  'compose-open'() {
    const { made: got, test, expect } = composeOf(); if (!got) return null;
    return withRequestProject((p) => {
      const f = structuredClone(got.fields); if (!p.specs.some((s) => s.id === f.spec?.specId)) f.spec = null; // a document opened only to read isn't the project's
      const c = composeOf(p.id), empty = c.into && findReq(c.into), made = newReq({ ...f, ...(test && expect && { assertions: [`status === ${expect.status}`] }) }); c.into = '';
      const r = empty?.p === p && !empty.r.url && !empty.r.body.text ? Object.assign(empty.r, { ...made, id: empty.r.id }) : addRequest(p, null, made);
      S.projectOpen[p.id] = true; saveDB(); openReq(r.id); if (r.body.type !== 'none') { tabFor(r.id).editorTab = 'body'; renderAll(); } notify('Nothing is sent until you press Send');
    });
  },
};
export function onComposeInput(el) { if (el.id !== 'compose-text') return false; composeOf().draft = el.value; return true; }
export function onComposeKey(e) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.target?.id !== 'compose-text') return false;
  ask(e.target.value); return true;
}
