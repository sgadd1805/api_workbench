// Merging what another program saved (renderer/shared/merge.js), and the page's side of it (store.js, edits.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeDB, updateInPlace, same } from '../renderer/shared/merge.js';

const answers = [];
globalThis.window = { electronAPI: { storageSet: () => answers.shift(), storageSync: () => answers.shift() } };
const { DB, S, normalizeDB, addProject, addRequest, newReq, activateTab, findReq, flushDB, syncDB, onOutsideChange } = await import('../renderer/app/store.js');
const { track, undo, resetEdits, canUndo, outsideChange } = await import('../renderer/app/edits.js');

const req = (id, more = {}) => ({ id, name: id, url: `http://x/${id}`, headers: [], ...more });
const sample = () => ({ settings: { theme: 'dark', openTabs: ['a'] }, features: [], notes: [], projects: [
  { id: 'p', name: 'Shop', envs: [{ id: 'e', name: 'dev', vars: [{ k: 'token', v: '1', on: true }, { k: 'host', v: 'h', on: true }] }],
    folders: [{ id: 'f', name: 'Orders', requests: [req('c')] }], requests: [req('a'), req('b')] }] });
// Both sides start from sample(); each function edits its copy. → { db, conflicts }
function both(mine, theirs) {
  const m = sample(), t = sample(); mine(m, m.projects[0]); theirs(t, t.projects[0]);
  return mergeDB(sample(), m, t);
}
const ids = (list) => list.map((x) => x.id);

test('edits of different things are all kept: requests, fields of one request, variables, notes', () => {
  const { db, conflicts } = both(
    (d, p) => { p.requests[0].url = 'http://x/mine'; p.envs[0].vars[0].v = '2'; d.notes.push({ id: 'n1' }); p.requests.push(req('m')); },
    (d, p) => { p.requests[0].name = 'theirs'; p.requests[1].url = 'http://x/theirs'; p.envs[0].vars[1].v = 'h2'; d.notes.push({ id: 'n2' }); p.requests.push(req('t')); d.settings.theme = 'light'; });
  const p = db.projects[0];
  assert.deepEqual([p.requests[0].url, p.requests[0].name, p.requests[1].url], ['http://x/mine', 'theirs', 'http://x/theirs']);
  assert.deepEqual(p.envs[0].vars.map((v) => v.v), ['2', 'h2']);
  assert.deepEqual([ids(db.notes).sort(), ids(p.requests).sort(), db.settings.theme], [['n1', 'n2'], ['a', 'b', 'm', 't'], 'light']);
  assert.deepEqual(conflicts, []);
});

test('the same field changed on both sides: this one\'s stays and the item is named', () => {
  const r = both((d, p) => { p.requests[0].url = 'mine'; }, (d, p) => { p.requests[0].url = 'theirs'; });
  assert.deepEqual([r.db.projects[0].requests[0].url, r.conflicts], ['mine', ['a']]);
});

test('deletes hold, except of something the other side changed', () => {
  const gone = both(() => {}, (d, p) => { p.requests.shift(); });
  assert.deepEqual(ids(gone.db.projects[0].requests), ['b']);
  assert.deepEqual(ids(both((d, p) => { p.requests.shift(); }, () => {}).db.projects[0].requests), ['b']);
  assert.deepEqual(ids(both((d, p) => { p.requests[0].url = 'mine'; }, (d, p) => { p.requests.shift(); }).db.projects[0].requests), ['a', 'b']);
  assert.equal(both((d) => { d.projects = []; }, (d, p) => { p.folders[0].requests[0].url = 'theirs'; }).db.projects.length, 1);
});

test('a request moved on one side and edited on the other is in one place, with the edit', () => {
  const move = (d, p) => p.folders[0].requests.push(p.requests.shift()), edit = (d, p) => { p.requests[0].url = 'edited'; };
  for (const r of [both(move, edit), both(edit, move)]) {
    const p = r.db.projects[0];
    assert.deepEqual([ids(p.requests), ids(p.folders[0].requests), p.folders[0].requests[1].url], [['b'], ['c', 'a'], 'edited']);
  }
});

test('reordering is kept from whichever side did it, new items stay beside their neighbour', () => {
  const add = (d, p) => p.requests.splice(1, 0, req('n')), reorder = (d, p) => p.requests.reverse();
  assert.deepEqual(ids(both(add, reorder).db.projects[0].requests), ['b', 'a', 'n']);
  assert.deepEqual(ids(both(reorder, add).db.projects[0].requests), ['b', 'a', 'n']);
});

test('open tabs and layout stay each window\'s own; a secret that couldn\'t be opened counts as unchanged', () => {
  assert.deepEqual(both(() => {}, (d) => { d.settings.openTabs = ['b']; d.settings.layout = { view: 'git' }; }).db.settings, { theme: 'dark', openTabs: ['a'] });
  const base = sample(); base.projects[0].auth = { type: 'bearer', token: 'tok' };
  const theirs = structuredClone(base); theirs.projects[0].auth.token = '?'; theirs.projects[0].name = 'Renamed'; theirs.projects.push({ id: 'q', auth: { token: '?' } });
  const { db } = mergeDB(base, structuredClone(base), theirs, { unreadable: '?' });
  assert.deepEqual([db.projects[0].name, db.projects[0].auth.token, db.projects[1].auth.token], ['Renamed', 'tok', '']);
});

test('updateInPlace keeps the objects others point at, also when they move', () => {
  const db = sample(), a = db.projects[0].requests[0], want = sample();
  want.projects[0].folders[0].requests.push({ ...want.projects[0].requests.shift(), url: 'new' });
  updateInPlace(db, want);
  assert.ok(same(db, want));
  assert.equal(db.projects[0].folders[0].requests[1], a);
  assert.equal(a.url, 'new');
});

test('the page takes a merge in: typing since then stays, the open tab keeps its request, undo leaves it alone', async () => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  const p = addProject('Shop'), a = addRequest(p, null, newReq({ name: 'one' })), b = addRequest(p, null, newReq({ name: 'two' }));
  activateTab(a.id); resetEdits(); onOutsideChange((take) => outsideChange(take));
  b.url = 'http://x/before'; flushDB(); track();
  a.name = 'edited'; flushDB(); track();
  const sent = structuredClone(DB), merged = structuredClone(DB);
  merged.projects[0].requests[1].name = 'theirs'; merged.projects[0].requests.push(newReq({ name: 'added' }));
  answers.push(Promise.resolve({ rev: 1, base: sent, db: merged, conflicts: [] }));
  const done = syncDB();
  a.url = 'http://x/typed'; // while the answer is on its way
  await done;
  assert.deepEqual(p.requests.map((r) => r.name), ['edited', 'theirs', 'added']);
  assert.deepEqual([a.url, S.req === a, findReq(a.id).r === a], ['http://x/typed', true, true]);
  track();
  undo(); assert.equal(a.url, '');
  undo(); assert.equal(a.name, 'one');
  assert.equal(canUndo(), false, 'the step on the request changed outside is gone');
  assert.equal(p.requests.length, 3);
});
