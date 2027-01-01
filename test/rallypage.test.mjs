// The Rally ticket's page as the person arranged it: the arranging itself, and what is drawn from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const { layoutOf, added, placed, removed, shown, stepped, toggled, valueText, MOST_EXTRA } = await import('../renderer/app/rallypage.js');
const { DB, normalizeDB } = await import('../renderer/app/store.js');
const { rally } = await import('../renderer/app/rally.js');
const { rallyPageHtml } = await import('../renderer/app/views/rally.js');
const NOTES = { id: 'c_ReviewNotes', name: 'Review <notes>', kind: 'TEXT' }, RISK = { id: 'c_Risk', name: 'Risk', kind: 'INTEGER' };

test('hiding, moving and adding', () => {
  const start = layoutOf();
  assert.deepEqual(shown(toggled(start, 'notes'), 'left'), ['text', 'criteria', 'tasks']); assert.deepEqual(toggled(toggled(start, 'notes'), 'notes'), start);
  assert.deepEqual(stepped(start, 'criteria', -1).left, ['criteria', 'text', 'notes', 'tasks']); assert.equal(stepped(start, 'text', -1), start); assert.equal(stepped(start, 'tasks', 1), start);
  const l = placed(start, 'talk', 'left', 'notes'); assert.deepEqual([l.left, l.right], [['text', 'criteria', 'talk', 'notes', 'tasks'], ['code', 'todos', 'defects']]);
  assert.equal(placed(start, 'talk', 'fields'), start); assert.equal(placed(start, 'owner', 'left'), start); assert.equal(placed(start, 'owner', 'fields', 'owner'), start); assert.deepEqual([start.top, placed(start, 'path', 'left'), placed(start, 'text', 'top')], [['path', 'plan'], start, start]);
  assert.deepEqual(placed(start, 'state', 'fields').fields.at(-1), 'state');
  const more = added(added(start, NOTES), RISK); assert.deepEqual([more.left.at(-1), more.fields.at(-1)], ['c_ReviewNotes', 'c_Risk']); assert.equal(added(more, RISK), more);
  assert.deepEqual(removed(removed(toggled(more, 'c_Risk'), 'c_Risk'), 'c_ReviewNotes'), start);
  let full = start; for (let i = 0; i < MOST_EXTRA + 5; i++) full = added(full, { id: `c_${i}`, name: 'x', kind: 'STRING' }); assert.equal(full.extra.length, MOST_EXTRA);
});

test('what was kept is made whole again', () => {
  const l = layoutOf({ fields: ['owner', 'gone', 'owner', 'text'], left: ['tasks'], right: 'x', hidden: ['talk', 'gone'], extra: [RISK, null, { id: 'owner' }] });
  assert.deepEqual([l.fields.slice(0, 2), l.fields.at(-1), l.fields.length, l.left[0], l.left.length, l.right, l.hidden], [['owner', 'state'], 'c_Risk', 12, 'tasks', 4, ['code', 'todos', 'defects', 'talk'], ['talk']]);
  assert.deepEqual(layoutOf(JSON.parse(JSON.stringify(l))), l);
});

test('values', () => {
  assert.deepEqual([valueText(undefined, 'STRING'), valueText(null, 'BOOLEAN'), valueText(false, 'BOOLEAN'), valueText(true, 'BOOLEAN'), valueText(0, 'INTEGER'), valueText('soon', 'DATE')], [undefined, '', 'No', 'Yes', '0', 'soon']);
  assert.match(valueText('2026-05-04T12:00:00Z', 'DATE'), /2026/);
});

test('the page follows it, with no project open', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { rally: { workspace: { id: 1, name: 'Shop' }, team: null } } }); normalizeDB(DB);
  const none = { priority: '', severity: '', defectState: '', blocked: false, iteration: null, release: '', team: 'Orders', partOf: null, points: 5 };
  Object.assign(rally, { server: { id: 's', url: 'https://r.example' }, user: { name: 'Dana' }, open: { id: 'US1', code: null, item: { ...none, id: 'US1', kind: 'story', name: 'One', state: 'Defined', owner: 'Dana', url: 'https://r.example/1', text: '<b>Why</b>', criteria: '<p>It works</p>', notes: '', tasks: [], defects: [], talk: [], extra: { c_Risk: null, c_ReviewNotes: '<i>Good</i><script>x</script>' } } } });
  const titles = (html) => [...html.matchAll(/<section class="rl-card"><h3>(.*?)(?: <span|<\/h3>)/g)].map((m) => m[1]);
  assert.deepEqual(titles(rallyPageHtml()), ['Description', 'Acceptance criteria', 'To-dos', 'Discussion']);
  const at = DB.settings.rally; at.page = added(added(toggled(toggled(stepped(layoutOf(), 'criteria', -1), 'talk'), 'owner'), NOTES), RISK);
  let html = rallyPageHtml(); assert.deepEqual(titles(html), ['Acceptance criteria', 'Description', 'Review &lt;notes&gt;', 'To-dos']);
  assert.ok(!html.includes('<div class="hint">Owner</div>') && html.includes('<div class="hint">Risk</div><div><span class="hint">Not set</span></div>') && !html.includes('<script>'));
  delete rally.open.item.extra.c_Risk; assert.ok(!rallyPageHtml().includes('Risk')); // this kind of ticket doesn't have it
  at.page = toggled(toggled(at.page, 'todos'), 'text'); assert.match(rallyPageHtml(), /rl-cols rl-one/);
  Object.assign(rally, { customizing: true }); rally.more.fields = [{ ...RISK, custom: true, on: ['story'] }, { id: 'Tags', name: 'Tags', kind: 'COLLECTION', custom: false, on: ['story', 'defect'] }];
  html = rallyPageHtml(); assert.match(html, /id="rc-on-owner"[^>]*data-id="owner" \/>/); assert.match(html, /data-action="rc-add" data-id="Tags"/); assert.doesNotMatch(html, /data-action="rc-add" data-id="c_Risk"/);
});
