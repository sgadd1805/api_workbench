// Setting things up by asking Claude: what it is told (setupText), what a change would do (planChange), making it and taking it back.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const store = { answers: [], sent: [], files: [], specs: true };
const api = {
  claudeChat: async (op, args) => {
    if (op === 'clean') return { ok: true, texts: args.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) };
    if (op === 'send') { store.sent.push(structuredClone(args)); return { ok: true, message: store.answers.shift(), sent: args.messages.at(-1) }; }
    return { ok: true, chats: [], models: [] };
  },
  fileIndex: async (_op, o) => { store.files.push(o); return { ok: true, paths: ['db/changelog-master.yaml'], of: 1 }; },
  specsRead: async () => (store.specs ? { ok: true, doc: {}, title: 'Orders', version: '1', operationCount: 0 } : { ok: false, error: 'gone' }),
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800 }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject, addEnv, general } = await import('../renderer/app/store.js');
const { FIELDS, planChange, makeChange, setupText, editFields, edited, partOf } = await import('../renderer/app/setup.js');
const { newTask } = await import('../renderer/app/tasks.js');
const { newPipeline, newStep } = await import('../renderer/app/pipelines.js');
const { newDatabase } = await import('../renderer/app/database.js');
const { chatActions, onChatChange } = await import('../renderer/app/actions/chat.js');
const { allSpots, claudePage, dropSpot, spotAt } = await import('../renderer/app/chats.js');
const { talkHtml, claudePageHtml } = await import('../renderer/app/views/chat.js');
const { CHANGES } = createRequire(import.meta.url)('../main/setuptool.js');

const NOW = new Date(2026, 11, 30, 12, 0).getTime();
let p;
beforeEach(() => {
  Object.assign(store, { answers: [], sent: [], files: [], specs: true }); for (const s of allSpots()) dropSpot(s.key); claudePage.key = null;
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {}, general: undefined }); normalizeDB(DB); DB.settings.chat.on = true; S.modal = null;
  p = addProject('Shop'); S.projectId = p.id; p.codeFolder = '/code/shop';
  p.tasks.push(newTask({ name: 'orders', command: './mvnw spring-boot:run', env: [{ k: 'DB_PASSWORD', v: 'hunter2', on: true }, { k: 'LEVEL', v: 'info', on: true }] }));
  p.databases.push(newDatabase({ name: 'orders-db', host: 'db.test', database: 'orders', password: 'hunter2' }));
  p.pipelines.push(newPipeline({ name: 'Smoke', steps: [newStep('tests', { command: 'npm test' })] }));
  const env = addEnv(p, 'staging'); env.vars.push({ k: 'baseUrl', v: 'https://stage.test', on: true }, { k: 'token', v: 'hunter2', on: true, secret: true });
});
const labels = (x) => Object.fromEntries(x.fields.map((f) => [f.label, f.after])), one = (changes) => { const r = planChange(p, changes, NOW); assert.deepEqual(r.problems, []); assert.equal(r.items.length, 1); return r.items[0]; };

test('Claude\'s tool has the sections and fields that the app reads', () => {
  assert.deepEqual(Object.keys(CHANGES), Object.keys(FIELDS));
  for (const [k, v] of Object.entries(CHANGES)) assert.deepEqual(Object.keys(v.items.properties).sort(), Object.keys(FIELDS[k]).sort(), k);
  for (const [k, v] of Object.entries(CHANGES)) for (const [f, x] of Object.entries(v.items.properties)) if (x.enum) assert.deepEqual(x.enum, FIELDS[k][f], `${k}.${f}`);
});

test('what Claude is told: names and settings, no password and no variable\'s value', () => {
  const text = setupText(p); for (const t of ['Project: Shop', '"orders-db"', './mvnw spring-boot:run', 'npm test', '"baseUrl"', 'token (secret)']) assert.ok(text.includes(t), t);
  assert.doesNotMatch(text, /stage\.test|\/code\/shop/); assert.equal(text.split('hunter2').length, 2, 'only the task\'s variable, which is cleaned before it is sent');
  assert.match(setupText(general()), /^No project/);
});

test('a new changelog, as the card shows it, made and taken back', async () => {
  const c = { changelogs: [{ name: 'Orders', file: 'db/master.yaml', database: 'orders-db' }] }, before = structuredClone(p), x = one(c);
  assert.deepEqual([x.what, x.name, x.isNew, labels(x)], ['New Liquibase changelog', 'Orders', true, { File: 'db/master.yaml', Database: 'orders-db' }]);
  assert.deepEqual(p, before, 'looking changes nothing');
  const { undo } = await makeChange(p, c); assert.equal(p.changelogs[0].file, '/code/shop/db/master.yaml'); assert.equal(p.changelogs[0].databaseId, p.databases[0].id);
  assert.match(planChange(p, c).problems[0], /Nothing would change/);
  p.tasks[0].command = 'changed since'; undo(); assert.equal(p.changelogs.length, 0); assert.equal(p.tasks[0].command, 'changed since');
  assert.equal(p.databases[0].password, 'hunter2');
});

test('a schedule: added, changed, turned off, and a second one for the same pipeline', async () => {
  const c = { schedules: [{ pipeline: 'Smoke', every: 'days', days: ['mon', 'tue', 'wed', 'thu', 'fri'], at: '07:30', environment: 'staging' }] }, x = one(c);
  assert.deepEqual([x.what, x.name], ['New schedule', 'Smoke']); assert.deepEqual(labels(x), { When: 'Weekdays at 07:30', 'Next runs': 'tomorrow 07:30, Fri 07:30, Mon 07:30', Environment: 'staging', 'Tell me': 'Only when it fails' });
  await makeChange(p, c, { now: NOW }); const [s] = p.schedules; assert.deepEqual([s.kind, s.targetId, s.on, s.since, s.days, s.envId], ['pipeline', p.pipelines[0].id, true, NOW, [1, 2, 3, 4, 5], p.envs[0].id]); assert.ok(p.dashboard.some((d) => d.source === 'schedule'));
  const off = one({ schedules: [{ pipeline: 'Smoke', on: false }] }); assert.deepEqual([off.isNew, off.fields], [false, [{ label: 'On', before: 'yes', after: 'no' }]]);
  await makeChange(p, { schedules: [{ pipeline: 'Smoke' }, { pipeline: 'Smoke', every: 'day', at: '18:00' }] }, { now: NOW + 1 }); assert.equal(p.schedules.length, 2); assert.equal(p.schedules[0].since, NOW, 'the first is left as it was');
  for (const [bad, why] of [[{ pipeline: 'Nope' }, /no pipeline "Nope"/], [{ pipeline: 'Smoke', at: '25:00' }, /07:00/], [{ pipeline: 'Smoke', every: 'cron', cron: 'x' }, /five parts/], [{ pipeline: 'Smoke', every: 'days', days: ['someday'] }, /mon, tue/], [{}, /which pipeline or which task/], [{ pipeline: 'Smoke', environment: 'x' }, /no environment/]]) assert.match(planChange(p, { schedules: [bad] }).problems.join(), why);
});

test('several changes at once: steps that are new, stay and go, and commands are pointed out', async () => {
  const c = { tasks: [{ name: 'orders', command: './run.sh' }], pipelines: [{ name: 'Smoke', steps: [{ type: 'task', task: 'orders' }, { type: 'logs', log: 'orders', mode: 'watch' }, { type: 'tests', command: 'npm test' }] }], schedules: [{ pipeline: 'Smoke', at: '07:00' }] };
  const { items, problems } = planChange(p, c, NOW); assert.deepEqual(problems, []); assert.deepEqual(items.map((x) => x.what), ['Change task', 'Change pipeline', 'New schedule']);
  assert.deepEqual(items[0].fields, [{ label: 'Command', before: './mvnw spring-boot:run', after: './run.sh', mono: true }]); assert.match(items[0].warn, /Runs on your computer/); assert.match(items[1].warn, /run on your computer/);
  assert.deepEqual(items[1].fields.map((f) => f.label), ['New step 1', 'New step 2', 'Stays as step 3']); assert.equal(items[1].fields[0].after, 'Start a task: orders, until it is ready');
  assert.deepEqual(one({ pipelines: [{ name: 'Smoke', steps: [{ type: 'tests', command: 'x', cwd: 'web', onFail: 'go' }] }] }).fields.map((f) => [f.label, f.before || f.after]), [['Removed step', 'Tests: npm test'], ['New step 1', 'Tests: x, folder: web, onfail: go on']].map(([a, b]) => [a, b.replace('onfail', 'on fail')]));
  assert.deepEqual(Object.keys(partOf(c, ['tasks:0', 'schedules:0'])), ['pipelines']);
  assert.match(planChange(p, { pipelines: [{ name: 'New', steps: [{ type: 'script' }] }] }).problems[0], /step 1: Choose the script/);
  assert.match(planChange(p, { pipelines: [{ name: 'New', steps: [{ type: 'task', task: 'gone' }] }] }).problems[0], /no task "gone"/);
});

test('secrets: never set, never lost, never shown as changed by mistake', async () => {
  const bad = (changes, why) => assert.match(planChange(p, changes).problems.join(), why);
  bad({ databases: [{ name: 'orders-db', password: 'x' }] }, /can't be set here/); bad({ environments: [{ name: 'staging', variables: { token: 'x' } }] }, /only the person can change/);
  bad({ tasks: [{ name: 'orders', command: 'run --key [REDACTED]' }] }, /can't see/); bad({ settings: [{ name: 'x' }] }, /can't be changed here/); bad({ tasks: [{ name: 'orders', command: { a: 1 } }] }, /has to be a text/); bad({}, /Say what/); bad({ tasks: 'x' }, /list of objects/);
  const c = { tasks: [{ name: 'orders', env: { DB_PASSWORD: '[REDACTED]', LEVEL: 'debug' } }] }; assert.deepEqual(one(c).fields.map((f) => [f.label, f.before, f.after]), [['Variable LEVEL', 'info', 'debug']]);
  await makeChange(p, c); assert.deepEqual(p.tasks[0].env.map((x) => x.v), ['hunter2', 'debug']);
  const moved = one({ databases: [{ name: 'orders-db', host: 'other.test' }] }); assert.match(moved.warn, /password is forgotten/);
  await makeChange(p, { environments: [{ name: 'staging', variables: { token: { secret: true }, more: 'x' } }] }); assert.equal(p.envs[0].vars.find((x) => x.k === 'token').v, 'hunter2');
});

test('changed by hand first', () => {
  const c = { schedules: [{ pipeline: 'Smoke', every: 'day', at: '07:00' }] }, fields = editFields(p, c), values = Object.fromEntries(fields.map((f) => [f.key, f.value]));
  assert.deepEqual(edited(c, fields, values), c); assert.deepEqual(edited(c, fields, { ...values, at: '08:15', on: 'no' }), { schedules: [{ pipeline: 'Smoke', every: 'day', at: '08:15', on: false }] });
  const l = { changelogs: [{ name: 'Orders', file: 'a.yaml' }] }, f = editFields(p, l); assert.deepEqual(f.map((x) => x.key), ['name', 'file', 'database', 'contexts', 'labels', 'table']); assert.deepEqual(edited(l, f, { ...Object.fromEntries(f.map((x) => [x.key, x.value])), contexts: 'a, b' }).changelogs[0].contexts, ['a', 'b']);
});

const says = (text, ...tools) => ({ content: [{ type: 'text', text }, ...tools], stop_reason: tools.length ? 'tool_use' : 'end_turn' });
const wants = (id, changes) => ({ type: 'tool_use', id, name: 'change_setup', input: { changes } });
const last = () => store.sent.at(-1).messages.at(-1).content.map((b) => b.text || b.content).join('\n');
async function askIn(place, text) { chatActions['chat-new']({ place }); const s = spotAt(claudePage.key); s.draft = text; await chatActions['chat-send']({ chat: s.talk.chat.id }); return s; }
const html = (s) => talkHtml(s), ids = (s, id = 't1') => ({ chat: s.talk.chat.id, id });

test('in a topic: nothing is changed before the yes; then it can be shown and undone', async () => {
  store.answers = [says('This one.', wants('t1', { changelogs: [{ name: 'Orders <b>', file: 'db/m.yaml', database: 'orders-db' }] })), says('It is there.')];
  const s = await askIn(p.id, 'add our changelog'); assert.match(last(), /<section name="Setup">\nProject: Shop[\s\S]*\[REDACTED\]/); assert.doesNotMatch(last(), /hunter2/);
  assert.match(html(s), /Add this to Shop\?[\s\S]*Orders &lt;b&gt;[\s\S]*Add it[\s\S]*Edit first…[\s\S]*Don&#39;t add|Don't add/); assert.equal(p.changelogs.length, 0);
  await chatActions['chat-allow'](ids(s)); assert.equal(p.changelogs.length, 1); assert.match(last(), /^Done: new Liquibase changelog “Orders <b>”\.$/);
  assert.match(html(s), /You allowed <b>new Liquibase changelog “Orders &lt;b&gt;”<\/b>[\s\S]*Show it[\s\S]*Undo/);
  chatActions['setup-open'](ids(s)); assert.equal(S.page, 'database');
  chatActions['setup-undo'](ids(s)); assert.equal(p.changelogs.length, 0); assert.match(html(s), /You took back/); assert.doesNotMatch(html(s), /setup-undo/);
  store.answers = [says('Fine.')]; await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'Thanks' }); assert.doesNotMatch(last(), /name="Setup"/, 'told again only when it changed');
  p.name = 'Shop 2'; store.answers = [says('Fine.')]; await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'And now' }); assert.match(last(), /Project: Shop 2/);
});

test('a part left out, a correction by hand, and what no longer fits', async () => {
  const both = { pipelines: [{ name: 'Night', steps: [{ type: 'tests', command: 'npm t' }] }], schedules: [{ pipeline: 'Night', at: '07:00' }] };
  store.answers = [says('Two.', wants('t1', both)), says('Done.')]; const s = await askIn(p.id, 'x'), t = s.talk.chat.items.at(-1), tick = (key, checked) => onChatChange({ dataset: { setupItem: key, ...ids(s) }, checked });
  assert.match(html(s), /Make 2 changes/); tick('pipelines:0', false); assert.match(html(s), /Make 1 change</); await chatActions['chat-allow'](ids(s)); assert.equal(t.state, 'asked', 'the schedule has nothing to run without its pipeline'); assert.equal(p.schedules.length, 0);
  tick('pipelines:0', true); tick('schedules:0', false); await chatActions['chat-allow'](ids(s)); assert.equal(p.pipelines.length, 2); assert.equal(p.schedules.length, 0); assert.match(last(), /The person left out: new schedule “Night”/);
  store.answers = [says('One.', wants('t2', { schedules: [{ pipeline: 'Night', at: '07:00' }] })), says('Done.')]; await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'the schedule too' });
  chatActions['setup-edit'](ids(s, 't2')); const v = Object.fromEntries(S.modal.fields.map((f) => [f.key, f.value])); S.modal.onOk({ ...v, at: '06:45' }); assert.match(html(s), /Every day at 06:45/);
  p.pipelines.pop(); await chatActions['chat-allow'](ids(s, 't2')); assert.equal(p.schedules.length, 0); assert.match(html(s), /can't be done any more/);
  p.pipelines.push(newPipeline({ name: 'Night' })); await chatActions['chat-allow'](ids(s, 't2')); assert.equal(p.schedules.length, 0, 'shown again first'); await chatActions['chat-allow'](ids(s, 't2')); assert.equal(p.schedules[0].at, '06:45'); assert.match(last(), /corrected it first\. What was set: .*06:45/);
});

test('a wrong call goes back to Claude without a card, but not for ever', async () => {
  store.answers = Array.from({ length: 9 }, (_, i) => says('Try.', wants(`w${i}`, { tasks: [{ name: 'a', nope: 1 }] }))); const s = await askIn(p.id, 'x');
  assert.equal(store.sent.length, 4); assert.match(last(), /there is no field "nope"/); assert.match(html(s), /after several tries/); assert.doesNotMatch(html(s), /Add it/);
  store.answers = [says('Ah.')]; await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'Call it b' }); assert.match(last(), /nope[\s\S]*Call it b/);
});

test('without a project, and files are looked up only after a yes', async () => {
  store.answers = [says('Look.', { type: 'tool_use', id: 'f', name: 'find_files', input: { text: 'master' } }), says('Here.')]; let s = await askIn(p.id, 'x'); assert.equal(store.files.length, 0); assert.match(html(s), /Look for files\?/);
  await chatActions['chat-allow'](ids(s, 'f')); assert.equal(store.files[0].folder, '/code/shop'); assert.match(last(), /db\/changelog-master\.yaml/);
  store.answers = [says('Task.', wants('g', { tasks: [{ name: 'tunnel', command: 'ssh -N x' }] })), says('Done.')]; s = await askIn('', 'x'); assert.match(last(), /No project/); assert.match(html(s), /belongs to no project/); await chatActions['chat-allow'](ids(s, 'g')); assert.equal(general().tasks[0].name, 'tunnel'); assert.equal(p.tasks.length, 1);
});

test('an API spec that can\'t be read isn\'t called done, and a setting keeps the setup back', async () => {
  store.specs = false; store.answers = [says('Spec.', wants('s', { specs: [{ location: 'api.yaml' }] })), says('Hm.')]; let s = await askIn(p.id, 'x'); await chatActions['chat-allow'](ids(s, 's')); assert.match(last(), /couldn't be read: \/code\/shop\/api\.yaml/); assert.equal(p.specs.length, 0); assert.match(html(s), /couldn't be made/);
  DB.settings.aiPrompt.setup = false; store.answers = [says('Ok.')]; s = await askIn(p.id, 'y'); assert.doesNotMatch(last(), /name="Setup"/); assert.ok(claudePageHtml());
});
