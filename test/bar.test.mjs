// The left bar: its groups, their pages, pins, and what hiding and reordering did before there were groups (renderer/app/bar.js, actions/bar.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const el = (more = {}) => new Proxy({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, ...more },
  { get: (t, k) => (k in t ? t[k] : k === 'querySelectorAll' ? () => [] : /^(querySelector|closest|contains)$/.test(String(k)) ? () => null : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
const heard = {}, els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, el({ parentElement: el({ querySelector: () => el() }) })); return els.get(id); };
globalThis.window = { electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: false, error: 'not here' }) }), dispatchEvent: () => true, addEventListener: (name, fn) => { heard[name] = fn; } };
globalThis.document = { getElementById: $, body: el(), createElement: () => el(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: el(), activeElement: el() };
const { GROUPS, grouped, groupOf } = await import('../renderer/app/bar.js');
const { ICONS } = await import('../renderer/app/views/activity.js');
const { ICON_NAMES } = await import('../renderer/shared/icons.js');
const { ACTIONS, wireBar } = await import('../renderer/app/actions/index.js');
const { DB, S, addProject, normalizeDB, viewOpen } = await import('../renderer/app/store.js');
const { showing } = await import('../renderer/app/groups.js');
const { newPipeline } = await import('../renderer/app/pipelines.js');
wireBar();

const L = () => DB.settings.layout;
const inBar = () => [...$('activity-bar').innerHTML.matchAll(/data-(group|icon)="([\w-]+)"/g)].map((m) => m[2]);
const lit = () => [...$('activity-bar').innerHTML.matchAll(/<button class="activity active" data-key="([\w-]+)"/g)].map((m) => m[1]);
const inList = () => ($('page-list').style.display === 'none' ? [] : [...$('page-list').innerHTML.matchAll(/data-icon="([\w-]+)"/g)].map((m) => m[1]));
const group = (id) => ACTIONS['bar-group']({ group: id }), page = (id) => ACTIONS['bar-page']({ id });
beforeEach(() => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { theme: 'dark', zoom: 1 } }); normalizeDB(DB);
  S.projectId = addProject('Shop').id; S.groups = []; S.page = 'request'; S.tasks.id = null; document.documentElement.dataset = {};
});

test('every page is in one group, and each group has a drawing', () => {
  const ids = GROUPS.flatMap((g) => g.pages); assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ICONS.filter((x) => !ids.includes(x.id)).map((x) => x.id), []);
  const has = ICONS.map((x) => x.id);
  for (const g of GROUPS) assert.deepEqual(has.filter((id) => g.pages.includes(id)), g.pages.filter((id) => has.includes(id)), `${g.title}: in the order of ICONS`);
  for (const g of GROUPS) assert.ok(ICON_NAMES.includes(g.icon), g.icon);
  for (const x of ICONS) assert.ok(ICON_NAMES.includes(x.name), x.name);
  assert.equal(groupOf('from a later version').id, 'more');
});

test('groups: empty ones go, one with a single page left goes by its name, a chosen order holds within a group', () => {
  const p = (id) => ({ id, title: `T ${id}`, name: `i-${id}` });
  assert.deepEqual(grouped([p('aws'), p('requests'), p('git'), p('files')]).map((g) => [g.title, g.icon, g.pages.map((x) => x.id)]),
    [['Requests', 'requests', ['requests']], ['Code', 'code', ['git', 'files']], ['T aws', 'i-aws', ['aws']]]);
});

test('a group opens its first page, then the one it was on last; its icon closes the sidebar again', () => {
  group('data'); assert.ok(viewOpen('database')); assert.deepEqual(lit(), ['group-data']);
  assert.deepEqual(inList(), ['database', 'aws', 'jobschedules', 'cloudwatch', 's3', 'sqs', 'ddb']);
  page('aws'); assert.ok(showing('aws') && viewOpen('aws')); assert.deepEqual(lit(), ['group-data']);
  assert.equal($('requests-view').style.display, 'none', 'a page that is only a tab has no other list under the group\'s');
  group('requests'); assert.ok(viewOpen('requests')); assert.deepEqual(inList(), [], 'one page: no list');
  group('data'); assert.ok(viewOpen('aws'));
  group('data'); assert.equal(L().barOpen, false);
  group('data'); assert.ok(viewOpen('aws'), 'open again');
});

test('a page picked again comes to the front and leaves the sidebar open', () => {
  group('running'); assert.ok(viewOpen('run') && showing('tasks'));
  ACTIONS['open-settings'](); assert.equal(showing('tasks'), false);
  page('run'); assert.ok(viewOpen('run') && showing('tasks'));
});

test('Notes is a panel at the side: its group doesn\'t open it by itself', () => {
  group('work'); page('notes'); assert.ok(L().sideOpen && viewOpen('morning'));
  L().sideOpen = false; group('requests'); group('work'); assert.ok(viewOpen('morning')); assert.equal(L().sideOpen, false);
});

test('Pipelines opens on a pipeline, Tasks and logs on a task', () => {
  const p = DB.projects[0]; p.pipelines.push(newPipeline({ name: 'Smoke' })); p.tasks.push({ id: 't1', name: 'API' }); normalizeDB(DB);
  page('pipelines'); assert.equal(S.tasks.id, p.pipelines[0].id); assert.ok(viewOpen('pipelines') && showing('tasks')); assert.match($('other-view').innerHTML, /Smoke/);
  page('run'); assert.equal(S.tasks.id, null); assert.doesNotMatch($('other-view').innerHTML, /Smoke/);
  L().barHidden = ['pipelines']; page('run'); assert.match($('other-view').innerHTML, /Smoke/, 'with that page hidden, they are listed here');
});

test('a pinned page has an icon of its own, which is lit instead of its group\'s', () => {
  ACTIONS['bar-pin-toggle']({ id: 'git' }); assert.deepEqual(inBar(), [...GROUPS.map((g) => g.id), 'git']);
  ACTIONS['bar-pin']({ icon: 'git' }); assert.ok(viewOpen('git')); assert.deepEqual(lit(), ['pin-git']);
  ACTIONS['bar-pin']({ icon: 'git' }); assert.equal(L().barOpen, false);
  ACTIONS['bar-pin-toggle']({ id: 'git' }); assert.deepEqual(inBar(), GROUPS.map((g) => g.id));
});

test('pages hidden and moved before there were groups stay so', () => {
  Object.assign(L(), { barOrder: ['git', ...ICONS.map((x) => x.id).filter((x) => x !== 'git')], barHidden: ['search', 'claude', 'claudesetup', 'knowledge'] }); normalizeDB(DB);
  group('code'); assert.ok(viewOpen('git')); assert.deepEqual(inList(), ['git', 'files', 'branches', 'stories', 'releasecheck', 'mdhistory', 'settingscheck', 'vscode']);
  assert.ok(!inBar().includes('claude'));
});

test('VS Code: pages it has itself aren\'t in the groups; all are reported, and one picked there opens', () => {
  document.documentElement.dataset = { barWithout: 'files search audio' };
  const pick = (id, toggle) => heard['app:open-page']({ detail: { id, toggle } });
  group('code'); assert.ok(viewOpen('git')); assert.deepEqual(inList(), ['git', 'branches', 'stories', 'releasecheck', 'mdhistory', 'settingscheck', 'vscode']);
  const told = JSON.parse($('activity-bar').dataset.pages); assert.deepEqual(told.map((x) => x.id), ICONS.map((x) => x.id)); assert.deepEqual(told.filter((x) => x.on).map((x) => x.id), ['git']);
  pick('git', false); assert.ok(viewOpen('git'), 'open already, and wasn\'t in sight');
  pick('files', true); assert.ok(viewOpen('files')); pick('files', true); assert.equal(L().barOpen, false);
  pick('settings', true); assert.ok(showing('settings')); pick('gone', true);
});
