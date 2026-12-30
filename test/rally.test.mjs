// Rally: main/rally.js against a small stand-in server, and what the page makes of the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startRally, KEY } from './fixtures/rally.mjs';
import { cleanHtml, hasText } from '../renderer/app/richtext.js';
import { currentIteration, branchName, commitsNaming, stateKind } from '../renderer/app/rally.js';

const require = createRequire(import.meta.url);
const { createConnections } = require('../main/connections.js');
const { createRally } = require('../main/rally.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rally-')), file = path.join(root, 'connections.json');
const store = createConnections({ file, vault: { ready: async () => {}, active: () => true, encrypt: async (s) => Buffer.from(s).toString('base64'), decrypt: async (s) => Buffer.from(s, 'base64').toString() } });
let lab, ask, W;
before(async () => { lab = await startRally(); ask = createRally({ store }); const { server } = await ask('connect', { url: `${lab.url}/slm/webservice/v2.0`, token: KEY }); W = { server: server.id, workspace: 4001 }; });
after(async () => { await lab.stop(); fs.rmSync(root, { recursive: true, force: true }); });
const ids = (list) => list.map((x) => x.id);

test('the key is checked, sealed, and there is one Rally', async () => {
  const { servers } = await ask('servers'); assert.deepEqual([servers.length, servers[0].url, servers[0].user, 'token' in servers[0]], [1, lab.url, 'Dana Reed', false]);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY));
  await assert.rejects(ask('connect', { url: lab.url, token: 'wrong' }), /does not accept the API key/);
  assert.equal((await ask('connect', { url: lab.url, token: '' })).server.id, W.server); assert.equal((await ask('servers')).servers.length, 1);
  await assert.rejects(ask('connect', { url: 'https://elsewhere.example', token: '' }), /API key is needed/); // a kept key is not sent to another address
  await assert.rejects(ask('connect', { url: 'http://rally.example', token: KEY }), /read your token/);
});

test('workspaces, teams and iterations', async () => {
  const s = await ask('start', W); assert.deepEqual([s.user.name, s.user.team, s.user.workspace.id, s.workspaces], ['Dana Reed', { id: 5001, name: 'Orders team' }, 4001, [{ id: 4001, name: 'Shop' }]]);
  const { teams } = await ask('teams', W); assert.equal(teams.length, 250); // two pages
  const { iterations } = await ask('iterations', { ...W, team: 5001 }); assert.equal(iterations.length, 30); assert.equal(currentIteration(iterations).name, 'Iteration 24'); assert.equal(currentIteration([]), null);
});

test('what is mine in an iteration, the whole team\'s, and what is still open', async () => {
  const it = currentIteration((await ask('iterations', { ...W, team: 5001 })).iterations), mine = await ask('items', { ...W, team: 5001, iteration: it, mine: true });
  assert.deepEqual([ids(mine.stories), ids(mine.defects), ids(mine.tasks), mine.tasks[2].parent.id], [['US1042', 'US1038'], ['DE207', 'DE211'], ['TA3101', 'TA3102', 'TA3104'], 'US1051']);
  const team = await ask('items', { ...W, team: 5001, iteration: it, mine: false }); assert.deepEqual([ids(team.stories), team.tasks.length, team.stories[2].blocked], [['US1042', 'US1038', 'US1051'], 0, true]);
  const later = await ask('items', { ...W, iteration: null, mine: true }); assert.deepEqual([ids(later.stories), ids(later.tasks)], [['US1042', 'US1038', 'US1060'], ['TA3102', 'TA3104']]);
  await ask('items', { ...W, iteration: { name: 'Say "hi" \\ (1)', start: 'a', end: 'b' }, mine: false }); // quotes and brackets in a name don't break the query
});

test('one ticket', async () => {
  const { item: s } = await ask('item', { ...W, id: 'us1042' });
  assert.deepEqual([s.name, s.state, s.points, s.partOf, s.release, s.iteration.name, ids(s.tasks), ids(s.defects), s.talk.map((t) => t.who), s.url], ['Refund reasons on orders', 'In-Progress', 5, { id: 'F88', name: 'Easier refunds' }, '1.1', 'Iteration 24', ['TA3101', 'TA3102', 'TA3103'], ['DE207'], ['Tom Becker', 'Dana Reed'], `${lab.url}/#/detail/userstory/101042`]);
  assert.deepEqual([(await ask('item', { ...W, id: 'TA3102' })).item.partOf.id, (await ask('item', { ...W, id: 'DE207' })).item.partOf.id, (await ask('item', { ...W, id: 'F88' })).item.state], ['US1042', 'US1042', 'Developing']);
  await assert.rejects(ask('item', { ...W, id: 'DE1042' }), /DE1042 is not in this workspace/); // the same number with other letters is another ticket
  await assert.rejects(ask('item', { ...W, id: 'US1") OR (Name != "' }), /not a ticket ID/);
});

test('the workspace\'s other fields are found, not known beforehand', async () => {
  const { fields } = await ask('fields', W);
  assert.deepEqual(fields.map((f) => [f.id, f.on.join()]), [['c_Channels', 'story'], ['c_Contact', 'story,defect'], ['c_FoundBy', 'defect'], ['c_Mockup', 'story'], ['c_NeedsTraining', 'story'], ['c_ReviewNotes', 'story'], ['c_RiskScore', 'story'], ['c_TargetDate', 'story'], ['CreationDate', 'story,defect'], ['Resolution', 'defect'], ['Tags', 'story,defect']]); // no hidden ones, none the page has already
  const { extra } = (await ask('item', { ...W, id: 'US1042', extra: ['c_ReviewNotes', 'c_NeedsTraining', 'c_Channels', 'c_Contact', 'c_RiskScore', 'c_Mockup', 'c_FoundBy', 'x,Owner&y'] })).item;
  assert.deepEqual(extra, { c_ReviewNotes: '<b>Ask support</b> to try it<script>x</script>', c_NeedsTraining: true, c_Channels: 'Web, Phone', c_Contact: 'Tom Becker', c_RiskScore: null, c_Mockup: 'Refund dialog' });
  assert.ok(!lab.calls.at(-1).query.fetch?.includes('&')); assert.deepEqual((await ask('item', { ...W, id: 'US1042' })).item.extra, {});
});

test('titles for tagged to-dos', async () => {
  const { items } = await ask('titles', { ...W, ids: ['US1042', 'DE207', 'US1', 'DE1038', ...Array.from({ length: 30 }, (_, i) => `US${2000 + i}`)] }); assert.deepEqual(ids(items).sort(), ['DE207', 'US1042']);
  assert.ok(lab.calls.every((c) => c.method === 'GET'));
});

test('someone else\'s HTML', () => {
  const c = (h, o) => cleanHtml(h, o);
  assert.equal(c('<div onclick="x()" style="a">a <b>b</b></div>'), '<div>a <b>b</b></div>');
  assert.equal(c('a<script>alert(1)</script>b<style>x{}</style><!-- c --><svg/onload=x>d'), 'ab');
  assert.equal(c('<img src=x onerror=alert(1)>'), '');
  assert.equal(c('<img src="/slm/a.png" alt="<b>">', { site: 'https://r.example' }), '<a href="https://r.example/slm/a.png" target="_blank" rel="noopener">&lt;b&gt;</a>');
  assert.equal(c('<a href="java&#115;cript:alert(1)">x</a> <a href=\'https://a.example/?q=1&amp;b="2\'>y</a>'), 'x <a href="https://a.example/?q=1&amp;b=%222" title="https://a.example/?q=1&amp;b=%222" target="_blank" rel="noopener">y</a>');
  assert.equal(c('<b>open <i>both'), '<b>open <i>both</i></b>'); assert.equal(c('</p>x</div>'), 'x'); assert.equal(c('1 < 2 &amp; 3 &lt;b&gt; &nbsp; & "q"'), '1 &lt; 2 &amp; 3 &lt;b&gt; &nbsp; &amp; &quot;q&quot;');
  assert.equal(c('<b <script>alert(1)</script>'), '&lt;b '); assert.ok(!/<(?!\/?b>)/.test(c('<<b>x</b><img src=x onerror=y ')));
  assert.deepEqual([hasText('<div>&nbsp;<br></div>'), hasText('<p>a</p>')], [false, true]);
});

test('branches, commits and states', () => {
  assert.equal(branchName({ id: 'US1042', kind: 'story', name: 'Refund reasons: "ä" on /orders/, and quite a few more words after that' }), 'feature/US1042-refund-reasons-a-on-orders-and-quite-a');
  assert.equal(branchName({ id: 'DE7', kind: 'defect', name: '!!' }), 'fix/DE7');
  const log = ['US1042 Start', 'US10421 Other', 'Merge us1042-x', 'Reviewed by US1042x'].map((subject) => ({ subject })); assert.deepEqual(commitsNaming(log, 'US1042').map((x) => x.subject), ['US1042 Start', 'Merge us1042-x']);
  assert.deepEqual([{ state: 'In-Progress' }, { state: 'Accepted' }, { state: 'Defined', blocked: true }, { state: 'Defined' }].map(stateKind), ['going', 'done', 'blocked', 'new']);
});
