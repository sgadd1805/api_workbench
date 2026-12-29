// Story changes: epics, how the list is grouped, and which edits by Claude Code belong to a story (renderer/app/stories.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
globalThis.window ||= { electronAPI: {} };
const { DB, normalizeDB } = await import('../renderer/app/store.js');
const S = await import('../renderer/app/stories.js'), { stories: st } = S;
const { buildBackup, backupContents, restoreBackup } = await import('../renderer/app/backup.js');

const branch = (name, o = {}) => ({ branch: name, kind: 'local', main: false, merged: false, top: '', files: 2, read: 0, since: 100, paths: ['a.js'], ...o });
beforeEach(() => {
  DB.epics = []; normalizeDB(DB);
  Object.assign(st, { repo: '/r', edits: null, list: [branch('feature/US1042-refund-reasons'), branch('us1042-more', { paths: ['a.js', 'b.js'] }), branch('spike/search', { paths: ['b.js'] }), branch('origin/fix_DE7', { kind: 'remote', merged: true }), branch('main', { main: true, top: '/r' })] });
});

test('a story is called by its ticket, and by its branch where there is none', () => {
  const [a, , b, c] = st.list;
  assert.deepEqual([S.keyOf(a), S.keyOf(b), S.keyOf(c)], ['US1042', '/r\nspike/search', 'DE7']);
  assert.deepEqual([S.nameFrom(a), S.nameFrom(b), S.nameFrom(c)], ['Refund reasons', 'spike/search', 'Fix']);
});

test('tagging: one epic at a time, every branch of the ticket comes along, and what has no branch is listed too', () => {
  const one = S.addEpic(' Refunds '), two = S.addEpic('Search', 'F9');
  S.tagStory('US1042', one); S.tagStory('US1060', one); S.tagStory('/r\nspike/search', one); S.tagStory('/r\nspike/search', two); S.tagStory('/other\nx', two);
  const g = S.grouped();
  assert.deepEqual(g.epics.map((x) => [x.epic.name, x.rows.map((r) => r.story?.branch || r.key)]), [['Refunds', ['feature/US1042-refund-reasons', 'us1042-more', 'US1060']], ['Search', ['spike/search']]]);
  assert.deepEqual([g.rest.map((r) => r.story.branch), g.merged.map((r) => r.story.branch)], [['main'], ['origin/fix_DE7']]);
  assert.deepEqual(S.taggedHere(), ['US1042', 'US1060', 'spike/search']); // not the other repository's branch
  const putBack = S.removeEpic(one); assert.equal(S.grouped().rest.length, 3); S.tagStory('US1060', two); putBack();
  assert.deepEqual(DB.epics.map((e) => [e.name, e.stories.length]), [['Refunds', 2], ['Search', 2]]);
});

test('files that more than one story changes: two branches of one ticket are one story', () => {
  const rows = st.list.slice(0, 3).map((story) => ({ key: S.keyOf(story), story }));
  assert.deepEqual(S.overlaps(rows), [{ path: 'b.js', keys: ['US1042', 'spike/search'] }]);
});

test('an edit counts for the branch it was made on, and for no other story', () => {
  st.edits = [{ path: 'a.js', branch: 'spike/search', at: 500, title: 'x' }, { path: 'b.js', branch: 'main', at: 50, title: 'early' }, { path: 'c.js', branch: 'main', at: 150, title: 'on main' }, { path: 'd.js', branch: 'feature/US1042-refund-reasons', at: 1, title: 'mine' }];
  assert.deepEqual([...S.claudeIn(st.list[0]).keys()], ['c.js', 'd.js']); assert.deepEqual([...S.claudeIn(st.list[2]).keys()], ['a.js', 'c.js']);
});

test('the next unread file comes after the open one, then from the top', () => {
  const f = (path, read, fold = '') => ({ path, read, fold }), d = { files: [f('a', false), f('b', true), f('c', false), f('t', false, 'tests')] };
  assert.deepEqual([S.nextUnread(d, 'a').path, S.nextUnread(d, 'c').path, S.nextUnread(d, 'gone').path, S.nextUnread({ files: [f('a', true)] }, 'a')], ['c', 'a', 'a', null]);
});

test('a backup holds the epics; restoring adds to the one of the same name and moves nothing', () => {
  S.tagStory('US1', S.addEpic('Refunds')); S.tagStory('US2', S.addEpic('Old')); const b = JSON.parse(JSON.stringify(buildBackup()));
  assert.equal(backupContents(b).epics, 2);
  DB.epics = []; const have = S.addEpic('Refunds'); S.tagStory('US2', have);
  const { summary } = restoreBackup(b, { projects: [], sameName: 'keep', epics: true }, { moved: {}, root: '' });
  assert.deepEqual([DB.epics.map((e) => [e.name, e.stories]), summary.epics], [[['Refunds', ['US2', 'US1']], ['Old', []]], 1]);
});
