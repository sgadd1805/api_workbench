// The Setup as JSON page (views/setupjson.js): its editor, and making what an edited text says (setupjson.js).
import { notify } from '../../shared/notify.js';
import { DB, GENERAL, currentPlace, project, saveDB } from '../store.js';
import { APP, makePlan, planText, setupCfg, textOf, withFile } from '../setupjson.js';
import { lineOf, readJson, suggestions } from '../jsonat.js';
import { validateSchema } from '../openapi/schema.js';
import { ensureProjectSpecs, specAnalysis } from '../openapi/registry.js';
import { CONFIG_FILE } from '../config.js';
import { renderAll, renderPage, pageEl } from '../views/index.js';
import { J, texts, dirty, footHtml } from '../views/setupjson.js';
import { keepingPlace } from '../views/keep.js';
import { showing } from '../groups.js';
import { setPage } from './core.js';
import { attachSpec } from './specs.js';
import { applyServers, settingsApplied, setupServers } from './config.js';
import { onCommandKey } from './menubar.js';

const api = () => window.electronAPI, now = () => texts.get(J.id);
let schema = null, editor = null, servers = [], timer = 0;
function draw() { const el = showing('setupjson') && pageEl('setupjson'); if (el) keepingPlace(el, () => renderPage('setupjson')); }
function drawFoot() { const el = document.getElementById('sj-foot') || pageEl('setupjson')?.querySelector('#sj-foot'); if (el && now()) el.innerHTML = footHtml(now()); }

// ---- the text
// What is set now, unless there are edits: those stay, and what was changed elsewhere since comes together with them in the review.
function fresh(id, t) {
  const shown = setupCfg(id, servers), text = textOf(shown); if (dirty(t) || t.was === text) return;
  Object.assign(t, { shown, was: text }); put(t, text);
}
function put(t, text) {
  t.text = text; t.issue = issueOf(t);
  if (t.view && t.view.state.doc.toString() !== text) t.view.dispatch({ changes: { from: 0, to: t.view.state.doc.length, insert: text } });
}
// What is wrong with the text: that it isn't JSON, or what the app doesn't know and didn't write itself
function issueOf(t) {
  if (t.text === t.was) return null;
  const r = readJson(t.text); if (r.error) return { line: r.line, text: r.error };
  if (!r.value || typeof r.value !== 'object' || Array.isArray(r.value)) return { line: 1, text: 'the text has to be one { … }' };
  const told = (v) => validateSchema(schema, v, { root: schema }), old = new Set(told(t.shown).map((e) => `${e.path} ${e.message}`)), e = told(r.value).find((x) => !old.has(`${x.path} ${x.message}`));
  return e ? { line: lineOf(t.text, e.path), text: `${e.path || 'the whole text'} ${e.message}` } : null;
}
function edited(t) { t.text = t.view.state.doc.toString(); clearTimeout(timer); t.issue = null; timer = setTimeout(() => { t.issue = issueOf(t); if (t === now() && !t.review) drawFoot(); }, 350); if (t === now()) { drawFoot(); dot(); } }
function dot() { const on = document.querySelector('.sj-scope.on'); if (on && !!on.querySelector('.sj-dot') !== dirty(now())) { if (dirty(now())) on.insertAdjacentHTML('beforeend', '<span class="sj-dot" title="Edited, not made yet"></span>'); else on.querySelector('.sj-dot').remove(); } }

async function open(id) {
  if (![APP, GENERAL].includes(id) && !project(id)) id = GENERAL;
  J.id = id; let t = texts.get(id); if (!t) texts.set(id, t = { shown: null, was: '', text: '', view: null, top: null, review: null, issue: null, done: null });
  draw();
  try {
    schema ||= (await import('../../../docs/api-client.schema.json', { with: { type: 'json' } })).default;
    editor ||= await import('../codeeditor.js'); servers = await setupServers();
  } catch (err) { t.error = `The editor couldn't be loaded: ${err.message}`; return draw(); }
  fresh(id, t);
  t.view ||= editor.makeEditor({ path: CONFIG_FILE, text: t.text, eol: '\n', wrap: !!DB.settings.editorWrap, on: { change: () => edited(t), place() {}, key: onCommandKey, suggest: (text, pos) => suggestions(schema, text, pos) } });
  return draw();
}
const forget = () => { for (const id of texts.keys()) if (id !== APP && id !== GENERAL && !project(id)) { texts.get(id).view?.destroy(); texts.delete(id); } };

// ---- what the edits would do
const same = (a, b) => { const of = (plan) => JSON.stringify([plan.problems, plan.items.map((x) => ({ ...x, fields: x.fields.filter((f) => f.label !== 'Next runs') }))]); return of(a) === of(b); };
const planOf = (id, t, off = []) => planText(id, t.shown, readJson(t.text).value, { servers, off, analysisOf: specAnalysis });
async function review() {
  const id = J.id, t = now(); t.issue = issueOf(t); if (t.issue || !dirty(t)) return drawFoot();
  servers = await setupServers(); if (project(id)) await ensureProjectSpecs(project(id));
  try { t.review = { plan: planOf(id, t), off: [] }; } catch (err) { return notify(`This text can't be read as a setup: ${err.message}`, 'error', 9000); }
  t.done = null; return draw();
}
export function onSetupJsonChange(el) {
  const key = el.dataset?.sjItem, t = now(); if (key === undefined || !t?.review) return false;
  const r = t.review; r.off = el.checked ? r.off.filter((x) => x !== key) : [...r.off, key]; r.plan = planOf(J.id, t, r.off); draw(); return true;
}
const sourceAt = (location) => ({ type: /^https?:/i.test(location) ? 'url' : 'file', location });
async function make() {
  const id = J.id, t = now(), { off, plan: seen } = t.review; if (t.making) return;
  t.making = true; draw();
  try {
    servers = await setupServers(); let plan = planOf(id, t, off);
    if (!same(plan, seen)) { t.review.plan = plan; return notify('The setup was changed in the meantime: look at the list again', 'info', 8000); }
    const backServers = await applyServers(plan.servers); servers = await setupServers();
    plan = planOf(id, t, off); // nothing waits between this and the change
    const n = seen.items.filter((x) => !off.includes(x.key)).length, undos = [makePlan(id, plan)], p = project(id), added = [];
    if (plan.specs.length && p) {
      for (const location of plan.specs) { const m = await attachSpec(p, sourceAt(location)); if (m) added.push(m.id); }
      if (added.length) { await ensureProjectSpecs(p); const again = planText(id, setupCfg(id, servers), plan.cfg, { servers, analysisOf: specAnalysis }); if (!again.problems.length) undos.push(makePlan(id, again)); } // requests that name an operation of a new spec
    }
    const read = []; for (const location of plan.docs) { const m = await attachSpec({ specs: DB.settings.apiDocs ||= [] }, sourceAt(location)); if (m) read.push(m.id); }
    if (id === APP) settingsApplied();
    Object.assign(t, { review: null, was: t.text }); // the edits are made: what is set now is shown next
    t.done = { text: `Made ${n} change${n === 1 ? '' : 's'}`, undo: async () => {
      for (const undo of undos.reverse()) undo(); if (p) p.specs = p.specs.filter((s) => !added.includes(s.id)); if (read.length) DB.settings.apiDocs = DB.settings.apiDocs.filter((s) => !read.includes(s.id));
      await backServers(); servers = await setupServers(); if (id === APP) settingsApplied();
    } };
    after(id, t); if (plan.warnings.length) notify(plan.warnings.join(' · '), 'info', 9000);
  } catch (err) { notify(`Not everything could be changed: ${err.message}`, 'error', 10000); } finally { t.making = false; draw(); }
}
function after(id, t) { saveDB(); fresh(id, t); renderAll(); api().alertsCheck?.(); }

export const setupJsonActions = {
  'open-setupjson'(d = {}) { forget(); setPage('setupjson'); return open(d.id || J.id || currentPlace().id); },
  'setupjson-app'() { setPage('setupjson'); return open(APP); },
  'setupjson-project'() { setPage('setupjson'); return open(currentPlace().id); },
  'sj-scope'(d) { const t = now(); if (t) t.focused = false; return open(d.id); },
  'sj-review': () => review(),
  'sj-back'() { now().review = null; draw(); },
  'sj-make': () => make(),
  'sj-undo'() { const t = now(); t.was = ''; t.text = ''; fresh(J.id, t); draw(); },
  async 'sj-take-back'() { const id = J.id, t = now(), { undo } = t.done; t.done = null; await undo(); t.done = { text: 'Taken back' }; after(id, t); },
  'sj-line'() { const { view, issue } = now(); if (!issue) return; const at = view.state.doc.line(Math.min(issue.line, view.state.doc.lines)).from; view.dispatch({ selection: { anchor: at } }); editor.showAt(view, at); view.focus(); },
  async 'sj-load'() {
    const file = await api().openTextFile(); if (!file.ok) { if (!file.canceled) notify(file.error, 'error'); return; }
    const id = J.id, t = now(), r = readJson(file.content); if (r.error) return notify(`Line ${r.line}: ${r.error}`, 'error', 9000);
    if (dirty(t)) notify('Your edits were replaced by the file', 'info', 6000);
    let got; try { got = withFile(id, r.value, servers); } catch (err) { return notify(err.message, 'error', 9000); }
    t.shown = setupCfg(id, servers); t.was = textOf(t.shown); t.done = null; put(t, textOf(got.cfg)); draw();
    if (!dirty(t)) notify(id === APP || !r.value.settings ? 'The file says nothing new' : 'The file says nothing new for this project', 'info', 6000); else if (got.warnings.length) notify(got.warnings.join(' · '), 'error', 9000);
  },
  // Folders of this computer mean nothing elsewhere, so a project's file is without them.
  async 'sj-save'() {
    const t = now(), r = readJson(t.text); if (r.error) return notify(`Line ${r.line}: ${r.error}`, 'error', 8000);
    const cfg = r.value, { project: pr } = cfg, had = pr && (pr.codeFolder || pr.aws?.caFile || pr.aws?.filesDir || pr.aws?.proxy);
    if (pr) { delete pr.codeFolder; for (const k of ['caFile', 'filesDir', 'proxy']) delete pr.aws?.[k]; }
    const saved = await api().saveTextFile(CONFIG_FILE, textOf(cfg)); if (!saved.ok) { if (!saved.canceled) notify(saved.error, 'error'); return; }
    notify(`Saved ${saved.filePath}${had ? ', without what is only about this computer' : ''}`, 'info', 7000);
  },
};
export function followSetupJson() { const t = now(); if (!showing('setupjson') || !t?.view || t.review) return; fresh(J.id, t); if (t.wrap !== !!DB.settings.editorWrap) { t.wrap = !!DB.settings.editorWrap; editor.setWrap(t.view, t.wrap); } }
