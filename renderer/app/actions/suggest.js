// Tests for the response on screen (suggest.js, views/suggest.js): Claude suggests them, each is tried here on that response, and the
// ticked ones are added to the request's script when the person says so.
import { notify } from '../../shared/notify.js';
import { DB, S, activeTab, findReq, saveDB, uid } from '../store.js';
import { TITLES, chatOn } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { activeVars } from '../vars.js';
import { ensureProjectSpecs } from '../openapi/registry.js';
import { existingOf, operationText, startSuggest, suggestOf, suggestText, timesOf, tryTests, withTests } from '../suggest.js';
import { composeOf } from '../compose.js';
import { renderAll, renderResponsePanel } from '../views/index.js';
import { composeActions } from './compose.js';
import { openSetup } from './chat.js';

const api = () => window.electronAPI;
const call = (op, args) => api().claudeChat(op, args);
const now = () => { const res = activeTab()?.response; return res ? { res, s: suggestOf(res) } : { s: null }; };
const draw = (res) => { if (activeTab()?.response === res) renderResponsePanel(); };

async function ask() {
  if (!chatOn()) return openSetup();
  const { res } = now(), loc = S.req && findReq(S.req.id); if (!res || res.error || !loc) return null;
  const s = startSuggest(res), id = `tests:${uid()}`, mine = () => suggestOf(res) === s && s.id === id && s.state === 'asking', secrets = cachedTokenValues(); s.id = id; draw(res);
  let asked = false;
  try {
    await ensureProjectSpecs(loc.p);
    const r = await api().claudeSections({ requestData: res.requestData, responseData: { status: res.status, statusText: res.statusText, headers: res.headers, body: res.binary ? '(a file, not text)' : res.body }, context: {}, options: DB.settings.aiPrompt, secrets });
    if (!r.ok) throw new Error(r.error); if (!mine()) return null;
    const text = suggestText({ sections: r.sections.map((x) => ({ ...x, title: TITLES[x.key] || x.key })), spec: operationText(loc, res), times: timesOf(loc.r.id, res.status), existing: existingOf(loc.r) });
    const c = await call('clean', { texts: [text], secrets }); if (!c.ok) throw new Error(c.error); if (!mine()) return null;
    [s.sent] = c.texts; asked = true;
    const a = await call('job', { id, settings: DB.settings.chat, job: 'tests', text: s.sent, secrets }); if (!mine()) return null;
    if (!a.ok) throw Object.assign(new Error(a.error), { kind: a.kind, unsent: a.unsent });
    const good = a.answer.tests.filter((t) => t.title.trim() && t.code.trim()).slice(0, 12).map((t) => ({ title: t.title.trim(), why: t.why.trim(), code: t.code.trim().replace(/;$/, ''), on: t.keep }));
    const tried = await tryTests(good, { request: res.requestData, response: { status: res.status, statusText: res.statusText, headers: res.headers, body: res.body, time: res.time }, vars: activeVars(loc.p) }); if (!mine()) return null;
    Object.assign(s, { state: 'done', tests: tried.map((t) => ({ ...t, on: t.on && !t.fails })), more: a.answer.more.filter((m) => m.title.trim() && m.ask.trim()).slice(0, 4) });
  } catch (err) { if (!mine()) return null; Object.assign(s, { state: 'failed', problem: { text: err.message, kind: err.kind || '', unsent: !asked || !!err.unsent } }); }
  draw(res); return null;
}

export const suggestActions = {
  'tests-suggest'() { const { res, s } = now(); if (s && s.state !== 'failed') { s.shown = !s.shown; return draw(res); } return ask(); },
  'tests-again': ask,
  'tests-stop'() { const { res, s } = now(); call('stop', { id: s.id }); Object.assign(s, { id: '', state: 'failed', problem: { text: 'Stopped', kind: 'stopped', unsent: false } }); draw(res); },
  'tests-code'() { const { res, s } = now(); s.code = !s.code; draw(res); },
  'tests-sent'() { const { res, s } = now(); s.view = s.view === 'sent' ? 'tests' : 'sent'; draw(res); },
  'tests-close'() { const { res, s } = now(); s.shown = false; draw(res); },
  'tests-add'() {
    const { s } = now(), r = S.req, { script, added } = withTests(r.scripts.post, s.tests.filter((t) => t.on));
    r.scripts.post = script; s.added = added; saveDB(); renderAll(); notify(added ? 'Added. They run after each send' : 'These tests are there already');
  },
  'tests-show'() { activeTab().editorTab = 'more'; renderAll(); document.getElementById('script-post')?.scrollIntoView({ block: 'center' }); },
  // A case that needs a request of its own is described on that page (compose.js), as if it had been typed there.
  'tests-more'(d) { const { s } = now(), m = s.more[+d.i]; if (!m) return null; composeActions['open-compose'](); const c = composeOf(); if (c.state === 'asking') return null; c.draft = m.ask; return composeActions['compose-send'](); },
};
export function onSuggestChange(el) {
  if (el.dataset?.test === undefined) return false;
  const { res, s } = now(); if (!s) return false;
  s.tests[+el.dataset.test].on = el.checked; draw(res); return true;
}
