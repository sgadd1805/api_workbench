// The Claude chat on the page (renderer/app/actions/chat.js, views/chat.js): asking on a failed response and on a CloudWatch log.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const sent = []; let answers = [], logs = { ok: true, lines: [], next: '' }, asked = [], saved = [], code = null;
const api = {
  claudeSections: async ({ responseData }) => ({ ok: true, sections: [{ key: 'request', text: 'GET http://x.test/orders' }, { key: 'response', text: `HTTP ${responseData.status}` }, { key: 'logs', text: '# orders\nstarted\nERROR timed out after 10000 ms' }] }),
  claudeChat: async (op, args) => {
    if (op === 'clean') return { ok: true, texts: args.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) };
    if (op === 'send') { sent.push(structuredClone(args)); const next = answers.shift(); return next.error ? { ok: false, ...next } : { ok: true, message: next, sent: args.messages.at(-1) }; }
    if (op === 'claudeCode') return code;
    return { ok: true, chats: saved, models: [] };
  },
  aws: async (op, args) => { asked.push([op, args]); return op === 'events' ? logs : { ok: true }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
// The app redraws itself after each step; here that goes nowhere, and the tests ask the views for their HTML.
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800 }); globalThis.CustomEvent = class { constructor(type, x) { Object.assign(this, { type, ...x }); } };
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject, addRequest, activateTab, activeTab } = await import('../renderer/app/store.js');
const { chatActions, onChatChange } = await import('../renderer/app/actions/chat.js');
const { allSpots, dropSpot, modelName, spotAt } = await import('../renderer/app/chats.js');
const { responseHtml } = await import('../renderer/app/views/response.js');
const { cloudwatchPageHtml } = await import('../renderer/app/views/cloudwatch.js');
const { settingsPageHtml } = await import('../renderer/app/views/settings.js');
const { awsState, newLogView } = await import('../renderer/app/aws.js');

const says = (text, ...tools) => ({ content: [{ type: 'text', text }, ...tools], stop_reason: tools.length ? 'tool_use' : 'end_turn' });
const lastText = () => sent.at(-1).messages.at(-1).content.map((b) => b.text || b.content).join('\n---\n');
let p;
beforeEach(() => {
  sent.length = 0; asked = []; answers = []; saved = []; for (const s of allSpots()) dropSpot(s.key);
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB); DB.settings.chat.on = true;
  p = addProject('Shop'); S.projectId = p.id; const r = addRequest(p, null); r.url = 'http://x.test/orders'; activateTab(r.id);
  activeTab().response = { status: 504, statusText: 'Gateway Timeout', headers: {}, body: '{}', time: 10042, requestData: { method: 'GET', url: 'http://x.test/orders' } };
});
const pane = () => responseHtml(activeTab().response, [], null, 'body');

test('off: there is no button, and nothing is asked', async () => {
  DB.settings.chat.on = false;
  assert.doesNotMatch(pane(), /data-action="trace"/); assert.match(settingsPageHtml(), /Claude chat[\s\S]*Off[\s\S]*Set up…/);
  await chatActions.trace({}); assert.equal(sent.length, 0);
});

test('"Why did this fail?" answers on the response, with a note on the log line', async () => {
  assert.match(pane(), /Why did this fail\?/);
  answers = [says('**orders gave up** on payments [line 2].\n@2 This is where it broke\n>> Is payments up?')];
  await chatActions.trace({});
  assert.match(lastText(), /<section name="Server log">\n# orders\n1\| started\n2\| ERROR timed out/); assert.match(lastText(), /Why did this fail\?$/);
  const html = pane();
  assert.match(html, /<b>orders gave up<\/b>/); assert.match(html, /data-action="chat-lines"[^>]*data-from="2"[^>]*>line 2</);
  assert.doesNotMatch(html, /@2 This|&gt;&gt; Is/); assert.match(html, /data-text="Is payments up\?"/);
  assert.match(html, /class="ai-line marked lvl-error" data-line="2">ERROR timed out after 10000 ms<\/div><div class="ai-note">This is where it broke</);
  // a follow-up doesn't send the context again
  answers = [says('Yes.')]; const [s] = allSpots(); s.draft = 'Is payments up?'; await chatActions['chat-send']({ chat: s.talk.chat.id });
  assert.equal(lastText(), 'Is payments up?'); assert.equal(sent.at(-1).messages.length, 3);
  activeTab().response = { ...activeTab().response }; assert.doesNotMatch(pane(), /ai-card/, 'a new response starts without a card');
});

test('a section that is unticked is not sent again', async () => {
  answers = [says('Because.'), says('Still.')]; await chatActions.trace({}); const [s] = allSpots(), { id } = s.talk.chat;
  onChatChange({ dataset: { chatSection: 'logs', chat: id }, checked: false });
  await chatActions['chat-next']({ chat: id, text: 'And now?' });
  const all = JSON.stringify(sent.at(-1).messages); assert.doesNotMatch(all, /timed out/); assert.match(all, /HTTP 504/); assert.doesNotMatch(pane(), /ai-sheet/);
});

test('no VPN: says that nothing was sent, and offers to try again', async () => {
  DB.settings.chat.address = 'https://vpce-1-a.bedrock-runtime.eu-west-1.vpce.amazonaws.com';
  answers = [{ error: 'The private address doesn\'t answer', kind: 'unreachable', unsent: true }, says('Because.')]; await chatActions.trace({});
  const html = pane(); for (const t of ['Can\'t reach Claude privately', 'Nothing was sent, and the app won\'t use the public internet instead', 'Try again', 'Private connection not available', 'Not sent']) assert.ok(html.includes(t), t);
  await chatActions['chat-retry']({ chat: allSpots()[0].talk.chat.id }); assert.match(pane(), /Because\./); assert.match(JSON.stringify(sent.at(-1).messages), /HTTP 504/);
});

test('a log search waits for a yes, and runs with the chat\'s own profile without a project', async () => {
  S.projectId = null; Object.assign(DB.settings.chat, { profile: 'dev', address: 'https://vpce-1-a.bedrock-runtime.eu-west-1.vpce.amazonaws.com' });
  answers = [says('I want to look.', { type: 'tool_use', id: 't1', name: 'search_logs', input: { where: '/ecs/orders', text: 'timed out', minutes: 60 } }), says('Twice. [lines 1-2]')];
  await chatActions['open-claude'](); const s = allSpots().find((x) => x.kind === 'page'); await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'Any timeouts?' });
  assert.equal(asked.filter(([op]) => op === 'events').length, 0);
  logs = { ok: true, next: '', lines: [[Date.now() - 5000, 'timed out pw hunter2', 's', 'a'], [Date.now(), 'timed out again', 's', 'b']] };
  await chatActions['chat-allow']({ chat: s.talk.chat.id, id: 't1' });
  const [, q] = asked.find(([op]) => op === 'events'); assert.deepEqual([q.group, q.filter, q.profile, q.region, q.source], ['/ecs/orders', 'timed out', 'dev', 'eu-west-1', 'profile']);
  assert.match(lastText(), /1\| \d\d:\d\d:\d\d timed out pw \[REDACTED\]/);
});

test('CloudWatch: the lines shown are given once, and those of the answer are marked in the log', async () => {
  const st = awsState(p.id); st.me = { ready: true, source: 'profile', profiles: [] }; const o = st.logs.open = newLogView('/ecs/orders'); o.from = Date.now() - 900_000;
  o.lines = [[Date.now() - 9000, 'started', 's', 'a'], [Date.now() - 5000, 'ERROR out of memory', 's', 'b']];
  assert.match(cloudwatchPageHtml(), /Ask Claude/);
  await chatActions['cw-claude'](); const s = spotAt(`logs:${p.id}:/ecs/orders`); assert.match(cloudwatchPageHtml(), /ai-card/); assert.equal(sent.length, 0);
  answers = [says('It ran out of memory [line 2].\n@2 The heap is full'), says('No.')]; await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'What happened?' });
  assert.match(lastText(), /2 lines in \/ecs\/orders/); assert.match(cloudwatchPageHtml(), /marked" data-line="b">[^<]*ERROR out of memory<\/span><span class="ai-note">The heap is full/);
  o.lines = [...o.lines, [Date.now(), 'restarted', 's', 'c']]; await chatActions['chat-next']({ chat: s.talk.chat.id, text: 'Is it back?' });
  assert.match(lastText(), /3\| [\d:]+ restarted/); assert.doesNotMatch(lastText(), /started\n.*ERROR/);
});

test('names of models', () => { assert.equal(modelName('eu.anthropic.claude-opus-4-8'), 'Claude Opus 4.8'); assert.equal(modelName('claude-sonnet-5'), 'Claude Sonnet 5'); assert.equal(modelName('anthropic.claude-haiku-4-5-20251001-v1:0'), 'Claude Haiku 4.5'); assert.equal(modelName('arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc'), 'your inference profile abc'); });

test('topics: each chat belongs to a project, can be renamed and moved, and outlives its project', async () => {
  const { claudePage, topicGroups } = await import('../renderer/app/chats.js'), { topicsHtml, claudePageHtml } = await import('../renderer/app/views/chat.js'), { deleteProject } = await import('../renderer/app/store.js');
  const names = () => topicGroups().map((g) => [g.name, g.topics.map((t) => t.title)]), now = () => spotAt(claudePage.key).talk.chat;
  saved = [{ id: 'old', title: 'From before', at: 1 }]; claudePage.key = null; const other = addProject('Pay <b>');
  answers = [says('A slow service.')]; await chatActions.trace({});
  assert.deepEqual(names(), [['Shop', ['Why did this fail?']], ['Pay <b>', []], ['No project', ['From before']]], 'an answer on a response is a topic of its project');
  chatActions['chat-new']({ place: other.id }); assert.deepEqual(names()[1], ['Pay <b>', ['New topic']]);
  chatActions['chat-new']({ place: '' }); assert.deepEqual(names().slice(1), [['Pay <b>', []], ['No project', ['New topic', 'From before']]], 'an empty topic isn\'t left behind');
  chatActions['chat-new']({ place: other.id }); answers = [says('Check the pool.')]; const s = spotAt(claudePage.key); s.draft = 'Where to start?'; await chatActions['chat-send']({ chat: now().id });
  chatActions['chat-rename']({ chat: now().id }); S.modal.onOk({ title: ' Time outs ' }); assert.deepEqual(names()[1][1], ['Time outs']);
  assert.match(topicsHtml(), /Pay &lt;b&gt;[\s\S]*Time outs/); assert.match(claudePageHtml(), /Time outs/); assert.doesNotMatch(topicsHtml(), /<b>/);
  chatActions['chat-fold']({ place: other.id }); assert.doesNotMatch(topicsHtml(), /Time outs/); chatActions['chat-fold']({ place: other.id });
  chatActions['chat-move']({ chat: now().id }, { x: 0, y: 0 }); S.menu.items.find((i) => i.label === 'Shop').run(); assert.equal(now().placeId, p.id); assert.equal(names()[0][1].length, 2);
  deleteProject(p.id); assert.deepEqual(names().at(-1)[1].sort(), ['From before', 'Time outs', 'Why did this fail?']);
});

test('the setup is filled in from Claude Code\'s settings, and has to be checked and turned on again', async () => {
  const c = DB.settings.chat, { claudePageHtml } = await import('../renderer/app/views/chat.js'), { claudePage } = await import('../renderer/app/chats.js'), before = sent.length;
  Object.assign(c, { on: true, profile: 'old', region: 'us-east-1', address: '', model: 'claude-sonnet-5' }); await chatActions['chat-setup']();
  code = { ok: true, file: '/home/me/.claude/settings.json', values: { profile: 'dev<b>', region: 'eu-west-1', address: 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com' }, left: ['Its model isn\'t one.'] }; await chatActions['chat-fill']();
  assert.deepEqual([c.on, c.profile, c.region, c.model, claudePage.steps], [false, 'dev<b>', 'eu-west-1', 'claude-sonnet-5', null]);
  const html = claudePageHtml(); assert.match(html, /Filled in the AWS profile, region and private address/); assert.match(html, /\.claude\/settings\.json, which stays as it is/); assert.match(html, /Its model isn&#39;t one|Its model isn't one/); assert.doesNotMatch(html, /dev<b>|Turn on chat</);
  c.on = true; await chatActions['chat-fill'](); assert.equal(c.on, true, 'nothing changed, so it stays on');
  code = { ok: false, error: 'There is no /home/me/.claude/settings.json' }; await chatActions['chat-fill'](); assert.match(claudePageHtml(), /There is no \/home\/me/); assert.equal(sent.length, before);
});

test('speaking: Whisper is chosen first, then what was said is added to the message, and nothing is sent', async () => {
  const calls = []; let text = 'why is it slow'; { api.dictateStart = async () => { calls.push('start'); return { ok: true }; }; api.dictateHear = async (a) => { calls.push(a); return text === null ? { ok: false, error: 'no model' } : { ok: true, text }; }; api.dictateCancel = async () => { calls.push('cancel'); return { ok: true }; }; }
  const { voiceActions, joined } = await import('../renderer/app/actions/voice.js'), { voice } = await import('../renderer/app/chats.js'), { claudePageHtml, footHtml } = await import('../renderer/app/views/chat.js');
  await chatActions['chat-new']({}); const s = allSpots().find((x) => x.kind === 'page'), chat = s.talk.chat.id; s.draft = 'Tell me:';
  assert.match(footHtml(s, 'page'), /data-action="voice-start"[^>]*title="Speak instead of typing, or/);
  voiceActions['voice-start']({ chat }, { x: 1, y: 1 }); assert.deepEqual(calls, []); assert.deepEqual(S.menu.items.map((x) => x.label), ['Set up Whisper, to speak…', 'Listen for an encoded message']); await S.menu.items[0].run(); assert.match(claudePageHtml(), /Speak instead of typing[\s\S]*id="whisper-setup" open[\s\S]*data-action="whisper-test" data-memory="1"/);
  DB.settings.audio.whisper = { kind: 'server', url: '127.0.0.1:8080' };
  await voiceActions['voice-start']({ chat }); assert.equal(voice.state, 'listening'); assert.match(footHtml(s, 'page'), /aria-label="Listening"[\s\S]*voice-cancel[\s\S]*voice-done[\s\S]*data-action="voice-start"[^>]*disabled/);
  await voiceActions['voice-done'](); assert.equal(calls[1].settings.url, '127.0.0.1:8080'); assert.equal(calls[1].pcm, undefined);
  assert.equal(s.draft, 'Tell me: why is it slow'); assert.equal(voice.chat, null); assert.equal(sent.length, 0);
  await voiceActions['voice-start']({ chat }); voiceActions['voice-cancel'](); assert.equal(calls.at(-1), 'cancel'); assert.equal(voice.chat, null);
  text = null; await voiceActions['voice-start']({ chat }); await voiceActions['voice-done'](); assert.equal(s.draft, 'Tell me: why is it slow'); assert.equal(voice.chat, null);
  assert.deepEqual([...joined([Int16Array.of(1, 2), Int16Array.of(3)])], [1, 2, 3]);
});

test('without a private address every place says that it goes over the internet', async () => {
  const c = DB.settings.chat, { claudePageHtml } = await import('../renderer/app/views/chat.js'), { offlineHint, wayName } = await import('../renderer/app/chats.js');
  c.address = ''; assert.match(wayName(), /over the internet/); assert.match(offlineHint('unreachable'), /internet connection/); await chatActions['chat-setup'](); assert.match(claudePageHtml(), /Left empty, Claude is reached over the internet/);
  c.address = 'https://vpce-1.bedrock-runtime.eu-west-1.vpce.amazonaws.com'; assert.equal(wayName(), 'Private AWS connection'); assert.match(offlineHint('unreachable'), /VPN is connected/);
});

test('topics in tabs of their own: beside each other, answered at the same time, and there again after a restart', async () => {
  const { claudePage, topicGroups } = await import('../renderer/app/chats.js'), { topicTabHtml } = await import('../renderer/app/views/chat.js'), { closeTabs, showTab } = await import('../renderer/app/actions/core.js'), { restoreGroups } = await import('../renderer/app/groups.js'), { lastClosed } = await import('../renderer/app/tabhistory.js');
  await import('../renderer/app/actions/index.js');
  Object.assign(S, { groups: [], focus: 0, page: 'request' }); Object.assign(claudePage, { key: null, past: null, setup: false }); saved = [{ id: 'old', title: 'From before', at: 1 }, { id: 'old2', title: 'Another', at: 2 }];
  const tabs = () => S.groups.flatMap((g) => g.tabs).filter((k) => !k.startsWith('r:')), say = (s, text) => chatActions['chat-next']({ chat: s.talk.chat.id, text }), marked = () => topicGroups().flatMap((g) => g.topics).filter((t) => t.open).map((t) => t.title);
  await chatActions['open-claude'](); const a = spotAt(claudePage.key), A = `c:${a.talk.chat.id}`; answers = [says('A.')]; await say(a, 'First'); assert.deepEqual(tabs(), ['p:claude']);
  // a new topic leaves the one that was open in a tab of its own
  chatActions['chat-new']({}); const b = spotAt(claudePage.key), B = `c:${b.talk.chat.id}`; assert.deepEqual(tabs(), [A, 'p:claude']); assert.deepEqual([S.page, marked()], ['claude', ['New topic']]);
  chatActions['chat-new']({}); assert.equal(spotAt(claudePage.key), b, 'an empty one is used again'); assert.equal(tabs().length, 2);
  // two answers under way, each kept by its own topic; the one that isn't on screen says so
  const waits = [], was = api.claudeChat; api.claudeChat = (op, args) => (op === 'send' ? new Promise((done) => waits.push(() => done({ ok: true, message: says(`To ${args.id}`), sent: args.messages.at(-1) }))) : was(op, args));
  try {
    const one = say(a, 'More'), two = say(b, 'Second'); while (waits.length < 2) await new Promise((r) => setTimeout(r)); assert.ok(a.talk.chat.busy && b.talk.chat.busy);
    waits[1](); await two; assert.ok(a.talk.chat.busy); waits[0](); await one;
  } finally { api.claudeChat = was; }
  assert.equal(a.talk.chat.items.at(-1).text, `To ${a.talk.chat.id}`); assert.equal(b.talk.chat.items.at(-1).text, `To ${b.talk.chat.id}`); assert.equal(a.unseen, true);
  // choosing a topic goes to its tab, and one without is shown in the Claude tab or, with Ctrl, in its own
  await chatActions['chat-open']({ id: a.talk.chat.id }); assert.deepEqual([S.page, `c:${S.chat}`, marked()], ['chat', A, ['First']]); assert.match(topicTabHtml(a.talk.chat.id), /First/); assert.equal(a.unseen, false);
  await chatActions['chat-tab']({ chat: b.talk.chat.id }); assert.deepEqual(tabs(), [A, B]);
  api.claudeChat = (op, args) => (op === 'open' ? Promise.resolve({ ok: true, chat: args.id.startsWith('old') ? { id: args.id, title: args.id, items: [{ who: 'you', text: 'Hi' }], messages: [] } : null }) : was(op, args));
  try {
    await chatActions['chat-open']({ id: 'old' }); assert.deepEqual(tabs().toSorted(), [A, B, 'p:claude'].toSorted()); await chatActions['chat-open']({ id: 'old2' }, null, { ctrlKey: true }); assert.ok(tabs().includes('c:old2') && tabs().includes('p:claude'));
    closeTabs(['c:old2']); assert.ok(!tabs().includes('c:old2')); assert.equal(lastClosed(), 'c:old2'); await showTab('c:old2'); assert.equal(S.page, 'chat');
    // a restart: the topic is read again, and one that was deleted meanwhile has no tab
    DB.settings.layout.groups = [{ tabs: ['c:gone', 'c:old'], active: 'c:old' }]; for (const s of allSpots()) dropSpot(s.key); Object.assign(S, { groups: [], page: 'request' }); claudePage.key = null; restoreGroups(['claude']);
    await showTab('c:old'); assert.match(topicTabHtml('old'), /Hi/); await showTab('c:gone'); assert.ok(!tabs().includes('c:gone')); assert.ok(tabs().includes('c:old'));
  } finally { api.claudeChat = was; }
  chatActions['chat-delete']({ id: 'old' }); await S.modal.onOk({}); assert.ok(!tabs().includes('c:old'), 'a deleted topic has no tab');
});
test('below each chat: the folder and branch of its own project', async () => {
  const { footHtml, pastHtml } = await import('../renderer/app/views/chat.js'), { opened } = await import('../renderer/app/chats.js'), { general } = await import('../renderer/app/store.js');
  api.gitInfo = async (folder) => (folder.startsWith('/code/orders') ? { ok: true, top: folder, branch: folder.endsWith('fix') ? 'fix/<totals>' : 'main' } : { ok: false, error: 'not a git repository' });
  const q = addProject('Fix'); p.codeFolder = '/code/orders'; q.codeFolder = '/code/orders-fix';
  const line = async (place) => { await chatActions['chat-new']({ place }); const s = allSpots().findLast((x) => x.kind === 'page'); footHtml(s, 'page'); await new Promise((r) => { setTimeout(r, 0); }); return footHtml(s, 'page').split('data-chat-at=')[1]; };
  const mine = await line(p.id); assert.match(mine, /<span>orders<\/span>/); assert.match(mine, /<\/span> main</); assert.match(mine, /title="\/code\/orders\nBranch: main"/);
  const other = await line(q.id); assert.match(other, /<span>orders-fix<\/span>/); assert.match(other, /fix\/&lt;totals&gt;/); assert.doesNotMatch(other, /<totals>/);
  q.codeFolder = '/elsewhere'; const none = await line(q.id); assert.match(none, /<span>elsewhere<\/span>/); assert.match(none, /No Git branch/); assert.doesNotMatch(none, /⎇/);
  q.codeFolder = ''; opened.folder = '/code/orders'; assert.match(await line(q.id), /No code folder/, 'the open folder may be another project\'s');
  assert.match(await line(''), /open in VS Code/); general().codeFolder = '/code/orders-fix'; assert.match(await line(''), /orders-fix/); opened.folder = '';
  const past = pastHtml({ id: 'x', title: 'T', cwd: '/code/orders', branch: 'old', at: 1, items: [] }).split('class="ai-foot"')[1]; assert.match(past, /<span>orders<\/span>[\s\S]*old</);
});
