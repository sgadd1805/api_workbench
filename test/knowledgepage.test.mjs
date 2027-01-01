// The Knowledge page (views/knowledge.js, actions/knowledge.js): off, searching, reading, and its settings.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const el = (more = {}) => new Proxy({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, ...more },
  { get: (t, k) => (k in t ? t[k] : k === 'querySelectorAll' ? () => [] : /^(querySelector|closest|contains)$/.test(String(k)) ? () => null : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const asked = [], answers = {};
const api = { knowledge: async (op, args) => { asked.push([op, args]); const a = answers[op]; return typeof a === 'function' ? a(args) : a || { ok: false, error: 'not here' }; } };
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: false, error: 'not here' })) }), dispatchEvent: () => true, addEventListener() {} };
const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, el({ parentElement: el({ querySelector: () => el() }) })); return els.get(id); };
globalThis.document = { getElementById: $, body: el(), createElement: () => el(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: el(), activeElement: el() };
const { DB, S, normalizeDB } = await import('../renderer/app/store.js');
const { knowledge: K, sinceOf, wordsIn } = await import('../renderer/app/knowledge.js');
const { knowledgePageHtml: page, markedHtml } = await import('../renderer/app/views/knowledge.js');
const { ACTIONS, onKnowledgeChange } = await import('../renderer/app/actions/index.js');

const state = { ok: true, source: '/h/.claude/projects', sessions: 2, gone: 1, folders: [{ cwd: '/w/<shop>', n: 2 }], updatedAt: 1e12, failed: [] };
const hit = { id: 'a"1', title: '<b>Title</b>', cwd: '/w/<shop>', branch: 'main', from: 1e12, to: 1e12, gone: 1, parts: [{ message: 4, who: 'you', at: 1e12, text: '<i>two</i> \x01deadlocks\x02' }] };
beforeEach(() => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB); asked.length = 0; for (const k of Object.keys(answers)) delete answers[k];
  Object.assign(K, { state: null, error: '', busy: null, query: '', folder: '', days: '', rows: 30, found: null, open: null }); S.modal = null;
});

test('off until it is turned on, and nothing is read before that', async () => {
  assert.equal(DB.settings.knowledge.on, false); answers.state = { ...state, sessions: 0 }; await ACTIONS['open-knowledge'](); assert.deepEqual(asked.map(([op]) => op), ['state']);
  assert.match(page(), /Turn on/); assert.match(page(), /can be missed/); assert.doesNotMatch(page(), /kb-query/);
  answers.update = state; answers.search = { ok: true, hits: [], more: false, partial: false }; await ACTIONS['knowledge-on']();
  assert.equal(DB.settings.knowledge.on, true); assert.equal(asked.at(-1)[0] === 'search' || asked.at(-1)[0] === 'update', true); assert.match(page(), /kb-query/); assert.match(page(), /2 sessions, 1 no longer in Claude Code/);
});
test('results: text from a session is text, and what was found is marked', () => {
  DB.settings.knowledge.on = true; K.state = state; K.found = { hits: [hit], more: true, partial: true }; const html = page();
  assert.match(html, /&lt;b&gt;Title&lt;\/b&gt;/); assert.match(html, /&lt;i&gt;two&lt;\/i&gt; <mark>deadlocks<\/mark>/); assert.match(html, /data-id="a&quot;1" data-n="4"/); assert.match(html, /Kept copy/); assert.match(html, /No passage has every word/); assert.match(html, /Show 30 more/);
  assert.doesNotMatch(html, /<shop>|<b>Title/); assert.equal(markedHtml('<\x01x\x02>'), '&lt;<mark>x</mark>&gt;');
  K.state = { ...state, folders: [{ cwd: '/a/x/shop', n: 1 }, { cwd: 'C:\\y\\shop', n: 2 }, { cwd: '/z', n: 3 }] }; assert.match(page(), />x\/shop \(1\)<[\s\S]*>y\/shop \(2\)<[\s\S]*>z \(3\)</);
  K.found = { hits: [] }; assert.match(page(), /Nothing found/); K.state = { ...state, sessions: 0 }; assert.match(page(), /No Claude Code sessions were found in \/h/);
  K.state = { ...state, failed: [{ id: 'x', title: '<u>', error: 'no' }] }; assert.match(page(), /1 session couldn(&#39;|')t be read[\s\S]*&lt;u&gt;: no/);
});
test('reading one: the message is marked, no links or markup from it, and no resume command for a kept copy', async () => {
  DB.settings.knowledge.on = true; answers.open = { ok: true, session: { ...hit }, items: [{ n: 3, who: 'claude', at: 0, text: '<img src=x> [here](https://x.example)' }, { n: 4, who: 'you', at: 1e12, text: '<script>' }], before: 3, after: 1 };
  await ACTIONS['knowledge-open']({ id: 'a"1', n: '4' }); assert.deepEqual(asked.at(-1), ['open', { id: 'a"1', message: 4, all: false }]); const html = page();
  assert.match(html, /class="ai-you kb-here" data-n="4"/); assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<img|<script|<a /); assert.match(html, /Show 3 earlier messages/); assert.match(html, /Show 1 later message</); assert.doesNotMatch(html, /knowledge-resume/);
  K.open.session.gone = 0; assert.match(page(), /knowledge-resume/); ACTIONS['knowledge-back'](); assert.match(page(), /kb-query/);
  answers.open = { ok: false, error: 'gone' }; await ACTIONS['knowledge-open']({ id: 'z', n: '' }); assert.equal(K.open, null);
});
test('deleting asks first, and says when it is the last copy; settings', async () => {
  DB.settings.knowledge.on = true; K.state = state; K.open = { id: 'a', session: hit, items: [] }; answers.remove = { ...state, sessions: 1 }; answers.search = { ok: true, hits: [] }; answers.update = state; answers.clear = { ok: true };
  ACTIONS['knowledge-remove'](); assert.match(S.modal.hint, /last copy/); assert.equal(asked.length, 0); await S.modal.onOk(); assert.deepEqual(asked[0], ['remove', { id: 'a' }]); assert.equal(K.state.sessions, 1);
  ACTIONS['knowledge-settings'](); S.modal.onOk({ keep: 'on', leave: ' /a \n\n/a\n/b' }); assert.deepEqual(DB.settings.knowledge, { on: true, leaveOut: ['/a', '/b'] }); assert.deepEqual(asked.at(-1)[1].leaveOut, ['/a', '/b']);
  ACTIONS['knowledge-settings'](); S.modal.onOk({ keep: 'off', leave: '' }); assert.equal(DB.settings.knowledge.on, false);
  K.state = state; ACTIONS['knowledge-clear'](); assert.match(S.modal.hint, /gone for good/); S.modal.onOk(); await new Promise((r) => { setTimeout(r, 5); }); assert.ok(asked.some(([op]) => op === 'clear')); assert.equal(K.state, null);
});
test('filters, and the words that were found', () => { assert.deepEqual(wordsIn({ hits: [{ ...hit, parts: [{ message: 4, text: 'a \x01Dead\x02 \x01lock\x02 \x01dead\x02' }] }] }, hit.id, 4), ['dead', 'lock']); assert.deepEqual(wordsIn(null, 'x', 1), []); DB.settings.knowledge.on = true; assert.equal(onKnowledgeChange({ id: 'kb-days', value: '7' }), true); assert.equal(K.days, '7'); assert.equal(onKnowledgeChange({ id: 'else' }), false); assert.equal(sinceOf('7', 8 * 86400e3), 86400e3); assert.equal(sinceOf(''), 0); });
