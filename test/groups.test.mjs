// The editor area's tabs and two sides (renderer/app/groups.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { electronAPI: { storageSet() {} } };
const { DB, S, LAYOUT_DEFAULTS, addProject, addRequest, activateTab, deleteRequest, restoreTabs } = await import('../renderer/app/store.js');
const { syncGroups, closeKey, closePage, moveKey, focusGroup, showing, liveGroup, restoreGroups, sides, mainSide, bringHome } = await import('../renderer/app/groups.js');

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

const home = (n) => { const keys = start(n); moveKey(keys.at(-1), { win: 'w1', at: { x: 5, y: 6 } }); syncGroups(); return keys; };
const wins = () => S.groups.map((g) => g.win || '');

test('a tab gets a window of its own, others join it, and it closes with its last tab', () => {
  const [a, b, c] = home(3);
  assert.deepEqual([strips(), wins(), S.focus, S.groups[1].at], [[[a, b], [c]], ['', 'w1'], 1, { x: 5, y: 6 }]);
  assert.equal(moveKey(c, { win: 'w2' }), false); // it has a window to itself already
  assert.equal(moveKey(a, 1, 0), true); syncGroups();
  assert.deepEqual([strips(), active()], [[[b], [a, c]], [b, a]]);
  open('git'); // opens in the window in front
  assert.deepEqual(strips()[1], [a, 'p:git', c]);
  for (const k of [a, c, 'p:git']) moveKey(k, 0);
  syncGroups();
  assert.deepEqual([wins(), S.focus, S.page], [[''], 0, 'git']);
});

test('two sides and windows: a new side goes before the windows', () => {
  const [a, b, c, d] = home(4);
  assert.equal(moveKey(b, 'side'), true); syncGroups();
  assert.deepEqual([strips(), wins(), sides().length, mainSide()], [[[a, c], [b], [d]], ['', '', 'w1'], 2, 1]);
  assert.equal(moveKey(a, 'side'), false); // two at most
  focusGroup(2);
  assert.equal(mainSide(), 1); // where the main window was last
});

test('the main window stays when all its tabs are in windows, and closing a window brings its tabs home', () => {
  const [a, b] = home(2);
  moveKey(a, { win: 'w2' }); syncGroups();
  assert.deepEqual([strips(), active(), wins()], [[[], [b], [a]], [null, b, a], ['', 'w1', 'w2']]);
  focusGroup(0); syncGroups();
  assert.deepEqual([S.focus, S.page, S.tabs.length], [0, 'request', 2]);
  bringHome('w1'); bringHome('w2'); bringHome('gone'); syncGroups();
  assert.deepEqual([strips(), active(), wins(), `r:${S.req.id}`], [[[b, a]], [a], [''], a]);
});

test('windows come back after a restart; without support for them their tabs are in the main window', () => {
  const [a, b, c] = home(3), saved = JSON.parse(JSON.stringify(DB.settings));
  const again = (opts) => { Object.assign(S, { tabs: [], req: null, groups: [], focus: 0, page: 'request' }); DB.settings = JSON.parse(JSON.stringify(saved)); restoreTabs(); restoreGroups([], opts); };
  again({ windows: true });
  assert.deepEqual([strips(), wins(), S.focus, S.groups[1].at], [[[a, b], [c]], ['', 'w1'], 0, { x: 5, y: 6 }]);
  again();
  assert.deepEqual([strips(), wins()], [[[a, b, c]], ['']]);
  saved.layout.groups.shift(); // everything was in windows
  DB.settings = saved; again({ windows: true });
  assert.deepEqual([sides().length, wins()], [1, ['', 'w1']]);
});
