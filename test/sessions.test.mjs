// Claude Code's saved sessions: reading them (main/sessions.js) and their list below the topics (views/chat.js).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { createSessions, folderOf } = createRequire(import.meta.url)('../main/sessions.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sessions-')); after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T = (n) => new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString();
const base = { cwd: '/home/me/orders', gitBranch: 'main', sessionId: 's' };
const you = (content, n = 0, more = {}) => ({ ...base, type: 'user', uuid: `u${n}`, timestamp: T(n), message: { role: 'user', content }, ...more });
const claude = (content, n = 0, more = {}) => ({ ...base, type: 'assistant', uuid: `c${n}`, timestamp: T(n), message: { role: 'assistant', content }, ...more });
const text = (t) => ({ type: 'text', text: t });
function put(project, id, entries) { const d = path.join(dir, project); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${id}.jsonl`), entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n'); }
const sessions = createSessions({ folder: () => dir });

test('where they are', () => {
  assert.equal(folderOf({}, '/home/me'), path.join('/home/me', '.claude', 'projects')); assert.equal(folderOf({ CLAUDE_CONFIG_DIR: '/x' }, '/home/me'), path.join('/x', 'projects'));
});
test('the list: titles, folder, branch, newest first, and nothing that isn\'t a session', async () => {
  put('-a', 'one', [you('<system-reminder>be nice</system-reminder>Fix the\nretry', 1), claude([text('Done')], 2)]);
  put('-a', 'two', [you('hello', 3), { type: 'ai-title', aiTitle: 'Made up' }, { type: 'custom-title', customTitle: 'My name' }]);
  put('-b', 'three', ['{broken', { type: 'summary', summary: 'Summed up' }, you('caveat', 4, { isMeta: true }), you('<command-name>/review</command-name><command-args>12</command-args>', 5), claude([text('x'.repeat(300_000))], 6), { type: 'ai-title', aiTitle: 'At the end' }]);
  put('-b', 'agent-1', [you('sub', 9)]); put('-b', 'empty', [{ type: 'mode' }]); fs.mkdirSync(path.join(dir, '-b', 'three', 'subagents'), { recursive: true });
  const r = await sessions('list'); assert.equal(r.ok, true);
  assert.deepEqual(r.sessions.map((s) => [s.id, s.project, s.title, s.first]), [['three', '-b', 'At the end', '/review 12'], ['two', '-a', 'My name', 'hello'], ['one', '-a', 'Fix the retry', 'Fix the retry']]);
  assert.deepEqual([r.sessions[2].cwd, r.sessions[2].branch, r.sessions[2].at], ['/home/me/orders', 'main', Date.parse(T(2))]);
  put('-a', 'one', [you('Now something longer', 20)]); assert.equal((await sessions('list')).sessions[0].title, 'Now something longer', 'a changed file is read again');
  fs.rmSync(path.join(dir, '-a', 'two.jsonl')); assert.ok(!(await sessions('list')).sessions.some((s) => s.id === 'two'));
});
test('a first question behind long entries, or long itself, is found', async () => {
  put('-c', 'late', [{ type: 'file-history-snapshot', x: 'y'.repeat(200_000) }, you(`Look at this ${'z'.repeat(100_000)}`, 1), claude([text('q'.repeat(200_000))], 2)]);
  assert.match((await sessions('list')).sessions.find((s) => s.id === 'late').title, /^Look at this z+…$/);
});
test('no folder: no sessions, and no error', async () => { const r = await createSessions({ folder: () => path.join(dir, 'none') })('list'); assert.deepEqual([r.ok, r.sessions], [true, []]); });
test('one session: what was said, the steps with their results, and no side work', async () => {
  put('-d', 'full', [you('Run the tests', 1), claude([{ type: 'thinking', thinking: 'hm' }, text('On it'), { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'npm test', description: 'Tests' } }], 2),
    you([{ type: 'tool_result', tool_use_id: 't', content: [text('1 failed')], is_error: true }], 3), claude([text('sub')], 4, { isSidechain: true }), you('summary', 5, { isCompactSummary: true }),
    you('<local-command-stdout>x</local-command-stdout>', 6), you([text('See'), { type: 'image', source: {} }], 7), claude([text('Fixed')], 8), claude([text('Fixed')], 8), 'null', { type: 'user' }]);
  const r = await sessions('open', { project: '-d', id: 'full' }); assert.equal(r.earlier, 0);
  assert.deepEqual(r.items.map(({ at, ...x }) => x), [{ who: 'you', text: 'Run the tests' }, { who: 'claude', text: 'On it' }, { who: 'step', name: 'Bash', what: 'npm test', result: '1 failed', failed: true },
    { who: 'note', text: 'The conversation so far was summed up here to make room' }, { who: 'you', text: 'See\n(a picture)' }, { who: 'claude', text: 'Fixed' }]);
});
test('a long one starts with its end', async () => {
  put('-d', 'long', Array.from({ length: 500 }, (_, i) => you(`q${i}`, i)));
  const r = await sessions('open', { project: '-d', id: 'long' }); assert.deepEqual([r.items.length, r.earlier, r.items.at(-1).text], [300, 200, 'q499']);
  assert.equal((await sessions('open', { project: '-d', id: 'long', all: true })).items.length, 500);
});
test('only files in the folder can be opened', async () => {
  for (const [project, id] of [['..', 'x'], ['-d', '../-a/one'], ['-d', '..\\x'], ['', 'x'], [null, 'x']]) assert.equal((await sessions('open', { project, id })).error, 'No such session');
  assert.equal((await sessions('open', { project: '-d', id: 'gone' })).error, 'This session is no longer there');
});

test('below the topics, also with the chat off; found by folder; read without running what it holds', async () => {
  const at = Date.now(), api = { claudeChat: async () => ({ ok: true, chats: [], models: [] }), aws: async () => ({ ok: true, profiles: [] }),
    claudeSessions: async (op) => (op === 'list' ? { ok: true, sessions: [{ id: 'one', project: '-a', title: 'Fix <b>retry</b>', first: '', cwd: 'C:\\code\\orders', branch: 'main', at }] } : { ok: true, earlier: 7, items: [{ who: 'you', text: '<img src=x>' }, { who: 'step', name: 'Bash', what: 'ls', result: '<i>', failed: false }, { who: 'step', name: 'Read', what: 'a.js', result: '', failed: true }, { who: 'claude', text: '[x](https://evil.test)' }] }) };
  const fake = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fake()), set: () => true, apply: () => fake() });
  globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
  globalThis.document = { getElementById: fake, createElement: fake, body: fake(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fake(), activeElement: fake() };
  const { DB, normalizeDB } = await import('../renderer/app/store.js'); Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  const { chatActions, onChatInput } = await import('../renderer/app/actions/chat.js'), { claudePageHtml, codeListHtml, topicsHtml } = await import('../renderer/app/views/chat.js');
  await chatActions['open-claude'](); let html = topicsHtml();
  assert.match(claudePageHtml(), /Set up Claude chat/); assert.match(html, /Claude chat is off/); assert.match(html, /Fix &lt;b&gt;retry&lt;\/b&gt;/); assert.match(html, /<small class="hint">orders</);
  onChatInput({ id: 'chat-find', value: 'ORDERS retry' }); assert.match(codeListHtml(), /retry/); onChatInput({ id: 'chat-find', value: 'nope' }); assert.match(codeListHtml(), /Nothing found/); onChatInput({ id: 'chat-find', value: '' });
  chatActions['chat-fold']({ place: 'claude-code' }); assert.doesNotMatch(topicsHtml(), /retry/); chatActions['chat-fold']({ place: 'claude-code' });
  await chatActions['chat-past']({ id: 'one', project: '-a' }); html = claudePageHtml();
  assert.match(html, /&lt;img src=x&gt;/); assert.match(html, /2 steps, some failed/); assert.match(html, /Show 7 earlier/); assert.doesNotMatch(html, /<a |<i>|Set up Claude chat/); assert.match(topicsHtml(), /aria-current/);
  await chatActions['open-claude'](); await chatActions['chat-setup'](); assert.match(claudePageHtml(), /Set up Claude chat/);
  DB.settings.chat.on = true; await chatActions['chat-past']({ id: 'one', project: '-a' }); chatActions['chat-new']({ place: '' }); assert.doesNotMatch(claudePageHtml(), /Copy resume command/, 'a new topic takes its place');
});
test('a message full of marks that never close is read as quickly as any other', async () => {
  const many = '<system-reminder>'.repeat(60000);
  put('-marks', 'open', [you(`${many}`, 1), you(`<command-name>/x</command-name>${'<command-args>'.repeat(60000)}`, 2), you('a<ide_selection>1</ide_selection>b<system-reminder>2<ide_selection>3</system-reminder>c<ide_diagnostics>', 3)]);
  const t = performance.now(), r = await sessions('open', { project: '-marks', id: 'open' });
  assert.ok(performance.now() - t < 2000);
  assert.deepEqual(r.items.slice(1).map((x) => x.text), ['/x', 'abc<ide_diagnostics>']);
});
