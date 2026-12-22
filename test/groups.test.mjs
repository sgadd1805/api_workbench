// The editor area's tabs and two sides (renderer/app/groups.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {} } };
const { DB, S, LAYOUT_DEFAULTS, addProject, addRequest, activateTab, deleteRequest, restoreTabs } = await import('../renderer/app/store.js');
const { syncGroups, closeKey, closePage, moveKey, focusGroup, showing, liveGroup, restoreGroups } = await import('../renderer/app/groups.js');

function start(n = 3) {
  DB.projects = []; DB.settings.layout = { ...LAYOUT_DEFAULTS };
  Object.assign(S, { tabs: [], req: null, groups: [], focus: 0, page: 'request' });
  const p = addProject('P'), reqs = Array.from({ length: n }, () => addRequest(p, null));
  for (const r of reqs) { activateTab(r.id); syncGroups(); }
  return reqs.map((r) => `r:${r.id}`);
}
const open = (page) => { S.page = page; syncGroups(); };
const strips = () => S.groups.map((g) => g.tabs);
const active = () => S.groups.map((g) => g.active);

test('requests and pages share a strip; closing one shows its neighbour', () => {
  const [a, b, c] = start();
  open('git');
  assert.deepEqual([strips(), active()], [[[a, b, c, 'p:git']], ['p:git']]);
  open('git'); // already open: no second tab
  assert.equal(S.groups[0].tabs.length, 4);
  closeKey('p:git'); syncGroups();
  assert.deepEqual([active(), S.page, `r:${S.req.id}`], [[c], 'request', c]);
  closeKey(a); syncGroups(); // not in front: nothing else moves
  assert.deepEqual([strips(), active()], [[[b, c]], [c]]);
  open('settings'); closeKey(b); closeKey(c); syncGroups();
  assert.deepEqual([S.page, S.req, S.tabs], ['settings', null, []]);
  closePage('settings'); syncGroups();
  assert.deepEqual([S.page, S.groups], ['request', [{ tabs: [], active: null }]]);
});

test('two sides: moving, focusing, and a side without tabs closing', () => {
  const [a, b, c] = start();
  assert.equal(moveKey(c, 1), true); syncGroups();
  assert.deepEqual([strips(), active(), S.focus], [[[a, b], [c]], [b, c], 1]);
  assert.deepEqual([showing('request'), liveGroup(), `r:${S.req.id}`], [true, 1, c]);
  open('database'); // opens on the side in front
  assert.deepEqual([strips()[1], showing('database'), showing('git')], [[c, 'p:database'], true, false]);
  assert.equal(`r:${S.req.id}`, b); // the request on screen is the one the rest of the app works with
  assert.equal(focusGroup(0), false); // it was live beside the page, so nothing has to be drawn again
  assert.deepEqual([S.page, S.focus], ['request', 0]);
  activateTab(c.slice(2)); S.page = 'request'; syncGroups(); // opening a tab goes to the side it's on
  assert.deepEqual([S.focus, active()], [1, [b, c]]);
  assert.equal(focusGroup(0), true); // was a still copy
  closeKey(c); closePage('database'); syncGroups();
  assert.deepEqual([strips(), S.focus], [[[a, b]], 0]);
  closeKey(a); syncGroups();
  assert.equal(moveKey(b, 1), false); // its only tab can't leave a single side
});

test('tabs reorder, and a deleted request leaves its strip', () => {
  const [a, b, c] = start();
  moveKey(c, 0, 0); syncGroups();
  assert.deepEqual(strips(), [[c, a, b]]);
  open('git'); moveKey('p:git', 1); syncGroups();
  deleteRequest(c.slice(2)); syncGroups();
  assert.deepEqual([strips(), S.page], [[[a, b], ['p:git']], 'git']);
});

test('the layout comes back after a restart, without what no longer exists', () => {
  const [a, b] = start(2);
  open('git'); moveKey('p:git', 1); open('history');
  const saved = JSON.parse(JSON.stringify(DB.settings));
  assert.deepEqual(saved.layout.groups[1].tabs, ['p:git']); // which history entry it was isn't kept
  Object.assign(S, { tabs: [], req: null, groups: [], focus: 0, page: 'request' });
  DB.settings = { ...saved, layout: { ...saved.layout, groups: [{ tabs: [a, 'r:gone', b], active: 'r:gone' }, { tabs: ['p:git', 'p:gone', a], active: 'p:git' }, null] } };
  restoreTabs(); restoreGroups(['git']);
  assert.deepEqual([strips(), active(), S.page], [[[a, b], ['p:git']], [a, 'p:git'], 'git']);
  // Damaged, or from before there were groups: the open requests in one strip.
  for (const groups of [null, 'x', [{}]]) {
    DB.settings.layout.groups = groups; S.groups = []; S.page = 'request';
    restoreTabs(); restoreGroups(['git']);
    assert.deepEqual(strips(), [[a, b]]);
  }
});
