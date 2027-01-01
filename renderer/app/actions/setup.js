// Setting things up by asking Claude (setup.js; the card is views/setup.js): making the change that was allowed, correcting it first, taking it back.
import { notify } from '../../shared/notify.js';
import { DB, S, saveDB, choosePlace, general, project } from '../store.js';
import { edited, editFields, makeChange, partOf, setupText } from '../setup.js';
import { spotOf } from '../chats.js';
import { cachedTokenValues } from '../tokens.js';
import { openModal } from '../modal.js';
import { renderAll } from '../views/index.js';
import { planOf, samePlan, undos } from '../views/setup.js';
import { attachSpec } from './specs.js';
import { databaseActions } from './database.js';
import { pipelineActions } from './pipelines.js';
import { setPage } from './core.js';

// Which project a topic sets up: its own, or what belongs to none.
export const setupPlace = (s) => project(s.talk.chat.placeId) || general();
export const isSetupTopic = (s) => s.kind === 'page' && !s.given;

// What Claude is told of the setup, without secrets → text, or '' when it isn't told any
export async function setupFor(s) {
  if (!isSetupTopic(s) || DB.settings.aiPrompt?.setup === false) return '';
  const r = await window.electronAPI.claudeChat('clean', { texts: [setupText(setupPlace(s))], secrets: cachedTokenValues() });
  if (!r.ok) throw new Error(r.error); return r.texts[0];
}
// Why a change can't be asked of the person → text for Claude, or ''
export function setupProblem(s, t) {
  if (!isSetupTopic(s)) return 'The setup can only be changed in a topic of its own. Tell the person to start one with + in the Claude view.';
  return planOf(t, setupPlace(s)).problems.join('\n');
}

const nameOf = (x) => `${x.what.toLowerCase().replace('liquibase', 'Liquibase').replace('api spec', 'API spec').replace(/^change /, 'changing the ')} “${x.name}”`;
export async function changeSetup(s, input, t) {
  const p = setupPlace(s), off = t.off || [], changes = partOf(input.changes, off), { items } = planOf(t, p), done = items.filter((x) => !off.includes(x.key)), left = items.filter((x) => off.includes(x.key));
  const { undo, failed } = await makeChange(p, changes, { attach: async (location) => !!await attachSpec(p, { type: /^https?:/i.test(location) ? 'url' : 'file', location }) });
  undos.set(t.id, undo); saveDB(); renderAll();
  const made = done.filter((x) => x.section !== 'specs' || !failed.includes(x.fields[0].after));
  const at = made.at(-1); t.made = at ? { section: at.section, name: at.name, placeId: p.id } : null; // the last one, such as a schedule, says what the others are for
  const summary = made.map(nameOf).join(', ') || 'nothing', wrong = failed.length ? ` These API specs couldn't be read: ${failed.join(', ')}.` : '';
  return { summary, failed: !made.length, text: `${made.length ? `Done: ${summary}.` : 'Nothing was changed.'}${wrong}${left.length ? ` The person left out: ${left.map(nameOf).join(', ')}.` : ''}${t.edited ? ` The person corrected it first. What was set: ${JSON.stringify(changes)}` : ''}` };
}
// Before it is made: is it still what the card showed? What it would change may have been changed since.
export function stillAsShown(s, t) {
  const p = setupPlace(s), shown = planOf(t, p), now = planOf(t, p, true); if (!now.problems.length && samePlan(shown, now)) {
    const part = partOf(t.input.changes, t.off), rest = planOf({ input: { changes: part } }, p); if (!rest.problems.length) return true;
    notify(`These don't work without the rest. ${rest.problems[0]}`, 'error', 9000); return false;
  }
  notify('The setup has changed since Claude asked. Look at the change again.', 'error', 8000); return false;
}

const callOf = (d) => { const s = spotOf(d.chat), t = s?.talk.chat.items.find((x) => x.who === 'tool' && x.id === d.id); return t ? { s, t } : {}; };
const SHOW = {
  schedules: () => setPage('dashboard'), environments: (p, name) => { S.envId = p.envs.find((e) => e.name === name)?.id || null; setPage('envs'); }, specs: () => setPage('specs'),
  pipelines: (p, name) => pipelineActions['pipeline-select']({ id: p.pipelines.find((x) => x.name === name)?.id }),
};
for (const section of ['tasks', 'logSources']) SHOW[section] = (p, name) => { S.tasks.id = p[section].find((x) => x.name === name)?.id || null; setPage('tasks'); };
for (const [section, kind] of [['databases', 'database'], ['queries', 'query'], ['preflights', 'preflight'], ['dbSnapshots', 'snapshot'], ['changelogs', 'changelog'], ['schemaComparisons', 'schema'], ['permissionChecks', 'permission']]) SHOW[section] = (p, name) => { const x = p[section].find((y) => y.name === name); return x ? databaseActions['db-select']({ kind, id: x.id }) : setPage('database'); };

export function setupActions(redraw) {
  function edit(s, t, values = null) {
    const p = setupPlace(s), { changes } = t.input, fields = editFields(p, changes);
    openModal({ title: 'Edit first', ok: 'Done', wide: true, hint: 'Nothing is made yet: you see the change again before you allow it.', fields: fields.map((f) => ({ ...f, value: values?.[f.key] ?? f.value })), onOk: (v) => {
      const input = { ...t.input, changes: edited(changes, fields, v) }, { problems } = planOf({ input }, p);
      if (problems.length) { notify(problems[0], 'error', 9000); return edit(s, t, v); }
      Object.assign(t, { input, edited: true }); return redraw(s);
    } });
  }
  return {
    'setup-edit'(d) { const { s, t } = callOf(d); if (t?.state === 'asked') edit(s, t); },
    'setup-undo'(d) { const { s, t } = callOf(d), undo = t && undos.get(t.id); if (!undo) return; undos.delete(t.id); undo(); t.undone = true; saveDB(); s.talk.save(); renderAll(); notify('Taken back'); },
    'setup-open'(d) { const { t } = callOf(d); if (!t?.made) return null; const p = project(t.made.placeId) || general(); choosePlace(p); return SHOW[t.made.section](p, t.made.name); },
  };
}
// A tick in the card
export function onSetupTick(el, redraw) {
  const { s, t } = callOf(el.dataset); if (t?.state !== 'asked') return;
  const k = el.dataset.setupItem; t.off = el.checked ? (t.off || []).filter((x) => x !== k) : [...(t.off || []), k]; redraw(s);
}
