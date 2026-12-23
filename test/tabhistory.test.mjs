// Tab history (renderer/app/tabhistory.js) and how its list reads (renderer/app/views/tabhistory.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {} } };
const { DB, S, LAYOUT_DEFAULTS, addProject, addRequest, activateTab, deleteRequest } = await import('../renderer/app/store.js');
const { syncGroups, closeKey, currentKey } = await import('../renderer/app/groups.js');
const { noteVisit, noteClosed, noteMoved, lastClosed, tabHistory, clearTabHistory } = await import('../renderer/app/tabhistory.js');
const { described, narrowed, tabHistoryListHtml } = await import('../renderer/app/views/tabhistory.js');
const { withOwnSettings } = await import('../renderer/shared/merge.js');

let reqs;
const show = (r) => { activateTab(r.id); S.page = 'request'; syncGroups(); noteVisit(currentKey()); };
const page = (name) => { S.page = name; syncGroups(); noteVisit(currentKey()); };
const close = (...keys) => { noteClosed(keys); keys.forEach(closeKey); syncGroups(); const k = currentKey(); if (k) noteVisit(k); };
const keys = () => tabHistory().map((e) => e.key);
beforeEach(() => {
  DB.projects = []; DB.settings = { layout: { ...LAYOUT_DEFAULTS } };
  Object.assign(S, { tabs: [], req: null, groups: [], focus: 0, page: 'request' });
  const p = addProject('Shop');
  reqs = ['a', 'b', 'c'].map((name) => Object.assign(addRequest(p, null), { name, url: `https://x.test/${name}` }));
});
const key = (i) => `r:${reqs[i].id}`;

test('tabs are listed once each, the one last in front first', () => {
  show(reqs[0]); show(reqs[1]); page('git'); show(reqs[0]);
  assert.deepEqual(keys(), [key(0), 'p:git', key(1)]);
  assert.deepEqual(tabHistory(currentKey()).map((e) => e.key), ['p:git', key(1)], 'not the one in front');
  page('history'); assert.ok(!keys().includes('p:history'), 'which entry it showed isn\'t kept');
});

test('closed tabs stay, and are reopened last closed first', () => {
  reqs.forEach(show);
  close(key(0)); close(key(1));
  assert.deepEqual(tabHistory().filter((e) => !e.open).map((e) => e.key), [key(1), key(0)]);
  assert.equal(lastClosed(), key(1));
  show(reqs[1]); assert.equal(lastClosed(), key(0), 'open again');
  show(reqs[0]); assert.equal(lastClosed(), null);
  close(key(0), key(1)); assert.equal(lastClosed(), key(1), 'closed together');
});

test('it survives a restart, and a deleted request is passed over', () => {
  reqs.forEach(show); close(key(0)); close(key(1));
  DB.settings = JSON.parse(JSON.stringify(DB.settings));
  deleteRequest(reqs[1].id);
  assert.equal(lastClosed(), key(0)); assert.ok(!keys().includes(key(1)));
});

test('files: a new name is followed, and a text without one isn\'t kept', () => {
  noteVisit('f:/a/x.js'); noteVisit('f:/a/y.js'); noteMoved('f:/a/x.js', 'f:/a/z.js');
  noteVisit('f:/data/untitled/Untitled-1'); noteClosed(['f:/data/untitled/Untitled-1']);
  assert.deepEqual(keys(), ['f:/a/y.js', 'f:/a/z.js']); assert.equal(lastClosed(), null);
});

test('the last 100 are kept, and all can be cleared', () => {
  for (let i = 0; i < 130; i++) noteVisit(`f:/a/${i}.js`);
  assert.equal(keys().length, 100); assert.equal(keys()[0], 'f:/a/129.js');
  clearTabHistory(); assert.deepEqual(keys(), []); assert.equal(lastClosed(), null);
});

test('each window keeps its own when the data is shared', () => {
  const mine = { settings: { tabHistory: [{ key: 'p:git', at: 1 }] } };
  assert.deepEqual(withOwnSettings({ settings: { theme: 'dark', tabHistory: [] } }, mine).settings, { theme: 'dark', ...mine.settings });
});

test('the list says what each tab is, escaped, and narrows by every word', () => {
  reqs[0].name = '<b>'; show(reqs[0]); page('git'); noteVisit('f:/src/app/main.js'); noteVisit('p:from-a-newer-version');
  const items = tabHistory().map(described).filter(Boolean);
  assert.deepEqual(items.map((x) => x.title), ['main.js', 'Git graph', '<b>']);
  assert.deepEqual(narrowed(items, 'SHOP x.test').map((x) => x.key), [key(0)]); assert.deepEqual(narrowed(items, 'shop main'), []);
  const html = tabHistoryListHtml(items, 0, ''); assert.ok(html.includes('&lt;b&gt;') && !html.includes('<b>'));
  assert.match(tabHistoryListHtml([], 0, 'None'), /None/);
});
