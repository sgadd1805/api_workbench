// Tags and labels of tasks and pipelines, and Claude running them by name or tag: in a chat after a yes, and as an MCP client.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// Stands in for main/tasks.js: a command says what happens to the task.
const store = { answers: [], sent: [], started: [] }; let onState, onLines, n = 0;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), state = (id, s, more = {}) => onState({ id, state: s, startedAt: api.at.get(id), ...more });
const api = {
  at: new Map(),
  claudeChat: async (op, args) => {
    if (op === 'clean') return { ok: true, texts: args.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) };
    if (op === 'send') { store.sent.push(structuredClone(args)); return { ok: true, message: store.answers.shift(), sent: args.messages.at(-1) }; }
    return { ok: true, chats: [], models: [] };
  },
  onTaskState: (fn) => { onState = fn; }, onLogLines: (fn) => { onLines = fn; }, taskStates: async () => [], logsLines: async () => [], logsRunning: async () => [],
  taskStart: async ({ id, name, command }) => {
    if (command === 'refused') return { ok: false, error: 'Folder not found: /x' };
    store.started.push(name); const startedAt = 1000 + ++n; api.at.set(id, startedAt); state(id, 'starting'); onLines({ id, lines: [{ n: ++n, text: `hello from ${name} token hunter2` }] });
    setTimeout(() => { if (command === 'service') state(id, 'ready'); if (command === 'job') state(id, 'stopped', { exitCode: 0 }); if (command === 'broken') state(id, 'failed', { exitCode: 3 }); }, 10);
    return { ok: true, id, startedAt };
  },
  taskStop: async (id) => { state(id, 'stopped', { exitCode: null }); return { ok: true }; },
  pipelineStepStart: async (def) => api.taskStart({ ...def, command: 'job' }), logsClear: async () => {},
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800 }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject, general } = await import('../renderer/app/store.js');
const { newTask, initTasks } = await import('../renderer/app/tasks.js');
const { newPipeline, newStep, runs } = await import('../renderer/app/pipelines.js');
const { wantedOf } = await import('../renderer/app/runnables.js');
const { runAll } = await import('../renderer/app/actions/runnables.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { planChange } = await import('../renderer/app/setup.js');
const { chatActions } = await import('../renderer/app/actions/chat.js');
const { onTaskInput } = await import('../renderer/app/actions/tasks.js');
const { allSpots, claudePage, dropSpot, spotAt } = await import('../renderer/app/chats.js');
const { talkHtml } = await import('../renderer/app/views/chat.js');
const { tasksPageHtml, taskListHtml } = await import('../renderer/app/views/tasks.js');
const { callTool } = await import('../renderer/app/mcp.js');
const { createRpcHandler } = createRequire(import.meta.url)('../main/mcp.js');
initTasks();

let p;
beforeEach(() => {
  Object.assign(store, { answers: [], sent: [], started: [] }); for (const s of allSpots()) dropSpot(s.key); claudePage.key = null; runs.clear();
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {}, general: undefined }); normalizeDB(DB); DB.settings.chat.on = true; S.tasks.id = null; S.tasks.tag = '';
  p = addProject('Shop'); S.projectId = p.id;
  p.tasks.push(newTask({ name: 'orders', command: 'service', tags: ['local'], label: 'The <orders> service' }), newTask({ name: 'load', command: 'job', tags: ['data', 'local'] }), newTask({ name: 'bad', command: 'broken', tags: ['data'] }));
  p.pipelines.push(newPipeline({ name: 'Smoke', tags: ['local'], steps: [newStep('tests', { command: 'npm test' })] }));
  general().tasks.push(newTask({ name: 'tunnel', command: 'service', tags: ['vpn'] }));
});
const names = (r) => r.list.map((x) => x.item.name);

test('found by name or tag, the project\'s own first, and those of no project too', () => {
  assert.deepEqual(names(wantedOf(p, { tag: '#Local' })), ['orders', 'load', 'Smoke']); assert.deepEqual(names(wantedOf(p, { name: 'smoke' })), ['Smoke']); assert.deepEqual(names(wantedOf(p, { tag: 'vpn' })), ['tunnel']);
  general().tasks.push(newTask({ name: 'load', command: 'other' })); assert.equal(wantedOf(p, { name: 'load' }).list[0].item.command, 'job');
  assert.match(wantedOf(p, { name: 'nope' }).problem, /no task or pipeline "nope"[\s\S]*- load \(task, tags: data, local\)/); assert.doesNotMatch(wantedOf(p, { name: 'nope' }, false).problem, /load/);
  assert.match(wantedOf(p, { tag: '!' }).problem, /Nothing has the tag/); assert.match(wantedOf(p, {}).problem, /either/); assert.match(wantedOf(p, { name: 'a', tag: 'b' }).problem, /either/);
  p.pipelines.push(newPipeline({ name: 'load' })); assert.match(wantedOf(p, { name: 'load' }).problem, /say which with kind/); assert.equal(wantedOf(p, { name: 'load', kind: 'pipeline' }).list[0].kind, 'pipeline');
  p.tasks.push(newTask({ name: 'load' })); assert.match(wantedOf(p, { name: 'load', kind: 'task' }).problem, /rename/);
});

test('one after another: a service once it is ready, a job once it has ended, and one that fails stops nothing', async () => {
  const r = await runAll([...wantedOf(p, { tag: 'data' }).list, ...wantedOf(p, { tag: 'local' }).list.slice(0, 1), ...wantedOf(p, { name: 'orders' }).list]).done;
  assert.deepEqual(r.map((x) => x.state), ['passed', 'failed', 'ready', 'ready']); assert.match(r[1].message, /Exit code 3/); assert.match(r[3].message, /already running/); assert.deepEqual(store.started, ['load', 'bad', 'orders']);
  p.tasks[0].command = 'refused'; api.taskStop(p.tasks[0].id); assert.deepEqual((await runAll(wantedOf(p, { name: 'orders' }).list).done).map((x) => [x.state, x.message]), [['failed', 'Folder not found: /x']]);
});

test('one that goes on and on is left running, and Stop ends it and starts no more', async () => {
  p.tasks[1].command = 'long'; let r = await runAll(wantedOf(p, { name: 'load' }).list, { taskMs: 30 }).done; assert.equal(r[0].state, 'running'); assert.match(r[0].lines[0].text, /hello from load/);
  api.taskStop(p.tasks[1].id); const stop = new AbortController(), go = runAll(wantedOf(p, { tag: 'data' }).list, { signal: stop.signal }); await wait(30); stop.abort(); r = await go.done; assert.deepEqual(r.map((x) => x.state), ['stopped', 'skipped']);
});

test('fields, lists and the filter: names, labels and tags escaped', () => {
  S.tasks.id = p.tasks[0].id; assert.match(tasksPageHtml(), /id="task-label" value="The &lt;orders&gt; service"[\s\S]*id="task-tags" value="local"/);
  onTaskInput({ id: 'task-tags', value: 'Local, #Night run, local' }); assert.deepEqual(p.tasks[0].tags, ['local', 'night-run']);
  S.tasks.tag = 'data'; let html = taskListHtml(); assert.match(html, />load</); assert.doesNotMatch(html, />orders<|>Smoke</); S.tasks.tag = 'gone'; html = taskListHtml(); assert.match(html, />orders</); assert.match(html, />Smoke</);
  S.tasks.id = p.pipelines[0].id; S.pipelines.tab = 'steps'; assert.match(tasksPageHtml(), /id="pl-tags" value="local"/);
});

test('in api-client.json, and set by asking Claude', () => {
  const { config } = exportConfig(p); assert.deepEqual([config.tasks[0].label, config.tasks[1].tags, config.pipelines[0].tags, 'label' in config.tasks[1]], ['The <orders> service', ['data', 'local'], ['local'], false]);
  const q = applyConfig({ project: { name: 'B' }, tasks: [{ name: 'a', label: 'x', tags: ['Big One'] }], pipelines: [{ name: 'b', tags: ['x'] }] }).project; assert.deepEqual([q.tasks[0].label, q.tasks[0].tags, q.pipelines[0].tags], ['x', ['big-one'], ['x']]);
  const { items, problems } = planChange(p, { pipelines: [{ name: 'Smoke', tags: ['nightly'] }], tasks: [{ name: 'bad', tags: [] }] }); assert.deepEqual(problems, []);
  assert.deepEqual(items.map((x) => [x.name, x.fields[0].label, x.fields[0].before, x.fields[0].after, x.warn]), [['bad', 'Tags', 'data', '', ''], ['Smoke', 'Tags', 'local', 'nightly', '']]);
});

const says = (text, input) => ({ content: [{ type: 'text', text }, ...(input ? [{ type: 'tool_use', id: 'r1', name: 'run_task', input }] : [])], stop_reason: input ? 'tool_use' : 'end_turn' });
const last = () => store.sent.at(-1).messages.at(-1).content.map((b) => b.text || b.content).join('\n---\n');
async function askIn(place, text) { chatActions['chat-new']({ place }); const s = spotAt(claudePage.key); s.draft = text; await chatActions['chat-send']({ chat: s.talk.chat.id }); return s; }

test('in a chat: the card says what runs, nothing runs before the yes, and Claude gets the outcome', async () => {
  store.answers = [says('These.', { tag: 'local' }), says('Good.')]; const s = await askIn(p.id, 'run what is tagged local'), ids = { chat: s.talk.chat.id, id: 'r1' };
  assert.match(last(), /<section name="Tasks and pipelines">[\s\S]*tunnel \(task, tags: vpn\)/); assert.match(last(), /"tags":\["data","local"\]/); assert.deepEqual(store.started, []);
  assert.match(talkHtml(s), /Run these 3 tagged “local”\?[\s\S]*The &lt;orders&gt; service[\s\S]*Tests, npm test[\s\S]*Run all 3[\s\S]*Don&#39;t run|Don't run/);
  p.tasks[1].command = 'broken'; await chatActions['chat-allow'](ids); assert.deepEqual(store.started, [], 'changed since it was shown'); assert.match(talkHtml(s), /broken/);
  await chatActions['chat-allow'](ids); assert.equal(store.started.length, 3);
  assert.match(last(), /## orders \(task\): ready[\s\S]*## load \(task\): failed\. .*Exit code 3[\s\S]*hello from load[\s\S]*## Smoke \(pipeline\): passed\n1\. Tests: passed/); assert.match(talkHtml(s), /You allowed running what is tagged <b>local<\/b>.*orders ready, load failed, Smoke passed/);
});

test('in a chat: a name that isn\'t there goes back without a card, a no runs nothing, Stop ends it', async () => {
  store.answers = [says('This.', { name: 'nope' }), says('Sorry.', { name: 'load' }), says('Ok.')]; let s = await askIn(p.id, 'run it'); assert.match(last(), /There is no task or pipeline "nope"/); assert.match(talkHtml(s), /Run this task\?/);
  await chatActions['chat-refuse']({ chat: s.talk.chat.id, id: 'r1' }); assert.deepEqual(store.started, []);
  p.tasks[1].command = 'long'; store.answers = [says('This.', { name: 'load' }), says('Ok.')]; s = await askIn(p.id, 'run it'); talkHtml(s); const done = chatActions['chat-allow']({ chat: s.talk.chat.id, id: 'r1' }); await wait(20);
  assert.match(talkHtml(s), /chat-run-stop/); chatActions['chat-run-stop']({ id: 'r1' }); await done; assert.match(last(), /stopped by the person/);
  DB.settings.aiPrompt.setup = false; store.answers = [says('Hm.')]; await askIn(p.id, 'x'); assert.doesNotMatch(last(), /name="Tasks and pipelines"/);
});

test('MCP: listed and read always, run only when that is allowed, without secrets', async () => {
  const handle = (runsOn) => createRpcHandler({ callTool, allowRuns: () => runsOn }), ask = (h, method, params) => h({ jsonrpc: '2.0', id: 1, method, params });
  const has = async (on) => (await ask(handle(on), 'tools/list')).result.tools.some((t) => t.name === 'run_task'); assert.deepEqual([await has(false), await has(true)], [false, true]);
  assert.match((await ask(handle(false), 'tools/call', { name: 'run_task', arguments: { name: 'load' } })).result.content[0].text, /turned off/); await assert.rejects(callTool('run_task', { name: 'load' }), /turned off/); assert.deepEqual(store.started, []);
  const l = await callTool('list_tasks', { tag: 'local' }); assert.deepEqual(l.tasks.map((t) => [t.name, t.kind, t.state]), [['orders', 'task', 'stopped'], ['load', 'task', 'stopped'], ['Smoke', 'pipeline', 'not run since the app started']]);
  DB.settings.mcp = { allowRuns: true }; p.envs.push({ id: 'e', name: 'e', vars: [{ k: 't', v: 'hunter2', secret: true, on: true }] });
  const r = await callTool('run_task', { tag: 'data' }); assert.equal(r.finished, true); assert.match(r.result, /load \(task\): passed[\s\S]*bad \(task\): failed/); assert.doesNotMatch(r.result, /hunter2/);
  const g = await callTool('get_task', { name: 'bad' }); assert.equal(g.state, 'failed'); assert.match(g.lines.at(-1), /hello from bad token \[redacted\]/);
  p.pipelines.push(newPipeline({ name: 'Asks', steps: [newStep('script', { file: 'x.sh', ask: 'DB_PASSWORD' })] })); assert.match((await callTool('run_task', { name: 'Asks' })).result, /failed\. It asks for DB_PASSWORD/);
});
