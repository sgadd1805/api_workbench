// main/retention.js: which runs and snapshots the automatic cleanup deletes, and that it deletes nothing before it was turned on.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRetention, choose } = require('../main/retention.js');
const runs = require('../main/runs.js'), pipelines = require('../main/pipelines.js'), snaps = require('../main/dbsnapshots.js');

const DAY = 864e5, NOW = Date.parse('2026-06-01T12:00:00Z'), OLD = new Date(NOW - 30 * DAY);
const made = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function setup({ live = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-')); made.push(dir);
  const vault = { ready: async () => {}, active: () => false }, told = [];
  const put = (name, value, written = OLD) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value)); fs.utimesSync(f, written, written); };
  const create = () => createRetention({ dir, now: () => NOW, use: { runs, pipelines: { remove: pipelines.removeRun }, snapshots: snaps, live: (id) => live.includes(id), changed: (id) => told.push(id) } });
  const retention = create();
  runs.setStore({ dir: path.join(dir, 'job-runs'), vault, secrets: async () => [], git: null, changed: () => {} });
  snaps.setStore({ dir: path.join(dir, 'db-snapshots'), vault });
  pipelines.setStore({ dir: path.join(dir, 'pipeline-runs'), vault, secrets: async () => [], excess: retention.pipelineExcess });
  const ago = (days) => new Date(NOW - days * DAY).toISOString();
  return { dir, put, retention, create, told, has: (name) => fs.existsSync(path.join(dir, name)),
    left: (folder) => { try { return fs.readdirSync(path.join(dir, folder)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).sort(); } catch { return []; } },
    run: (id, days, extra = {}, written) => { put(`job-runs/job/${id}.json`, { version: 1, id, taskId: 'job', task: 'Nightly', state: 'finished', exitCode: 0, startedAt: ago(days), before: null, after: null, pending: false, ...extra, body: { notes: [] } }, written); put(`job-runs/job/${id}.log`, 'x'.repeat(100), written); },
    snap: (id, days, written) => put(`db-snapshots/set/${id}.json`, { version: 1, id, setId: 'set', label: 'a "at":"2000" label', at: ago(days), connection: 'db', counts: [], body: 'x'.repeat(200) }, written) };
}
const none = { last: null, days: null }, limits = (x) => ({ runs: none, pipelines: none, snapshots: none, ...x });
const ids = (p) => p.groups.flatMap((g) => g.gone.map((x) => x.id));
const on = async (r, l) => r.turnOn({ limits: l, seen: ids(await r.plan(l)) });

test('choose: either limit deletes; the latest, the latest good one, pinned and going ones stay', () => {
  const x = (id, days, more) => ({ id, at: NOW - days * DAY, ...more }), gone = (items, l, o) => choose(items, l, { now: NOW, ...o }).gone.map((g) => [g.id, g.why]);
  const five = [x('a', 1), x('b', 2), x('c', 3), x('d', 100), x('e', 200)];
  assert.deepEqual(gone(five, { last: 4, days: 90 }), [['d', 'days'], ['e', 'last']]);
  assert.deepEqual(gone(five, none), []);
  assert.deepEqual(gone([x('a', 100), x('b', 200, { good: true }), x('c', 300, { good: true })], { last: 1, days: 30 }), [['c', 'last']]);
  assert.deepEqual(gone([x('a', 100), x('b', 200)], { last: 1, days: 30 }, { always: false }), [['a', 'days'], ['b', 'last']]);
  const r = choose([x('a', 1), x('b', 2, { pinned: true }), x('c', 3, { going: true }), x('d', 4)], { last: 1 }, { now: NOW });
  assert.deepEqual([r.gone.map((g) => g.id), r.pinned], [['d'], 1]);
});

test('choose: the runs of a repeat count as one and stay or go together', () => {
  const x = (id, days, group, more) => ({ id, at: NOW - days * DAY, group, ...more });
  const items = [x('a', 1), x('r1', 3, 'r'), x('r2', 2, 'r'), x('b', 4), x('s1', 6, 's'), x('s2', 5, 's')];
  assert.deepEqual(choose(items, { last: 3 }, { now: NOW }).gone.map((g) => g.id), ['s2', 's1']);
  items[5].pinned = true;
  assert.deepEqual(choose(items, { last: 3 }, { now: NOW }), { gone: [], pinned: 2 });
});

test('nothing is deleted while it is off, or when its settings are damaged or from a later version', async () => {
  const { retention, run, left, put } = setup();
  run('a', 1); run('b', 500); run('c', 600);
  for (const s of [null, '{', { version: 2, on: true, limits: limits({ runs: { last: 1, days: null } }) }, { version: 1, on: true, limits: { runs: { last: 0 } } }]) {
    if (s) put('retention.json', s);
    assert.equal(retention.settings().on, false);
    assert.equal((await retention.sweep()).count, 0);
  }
  assert.deepEqual(ids(await retention.plan(limits({ runs: { last: 1, days: null } }))), ['b', 'c']); // looking deletes nothing
  assert.deepEqual(left('job-runs/job'), ['a', 'b', 'c']);
});

test('turning it on deletes only what was on the list, later sweeps the rest, in any program', async () => {
  const { retention, create, run, left, told, has } = setup(), l = limits({ runs: { last: 1, days: null } });
  run('a', 1); run('b', 2); run('c', 3);
  await assert.rejects(retention.turnOn({ limits: l }), /seen first/);
  const r = await retention.turnOn({ limits: l, seen: ['c'] });
  assert.deepEqual([r.count, r.settings.on, r.settings.lastRun.count, left('job-runs/job'), told], [1, true, 1, ['a', 'b'], ['job']]);
  assert.equal(has('job-runs/job/c.log'), false);
  await create().sweep();
  assert.deepEqual(left('job-runs/job'), ['a']);
  retention.turnOff(); run('d', 9);
  await create().sweep();
  assert.deepEqual(left('job-runs/job'), ['a', 'd']);
});

test('a run takes its snapshots along; the others count by themselves; a pinned snapshot keeps its run', async () => {
  const { retention, run, snap, left } = setup(), l = limits({ runs: { last: 1, days: null }, snapshots: { last: 1, days: null } });
  run('a', 1, { setId: 'set', before: 'a1', after: 'a2' }); run('b', 2, { setId: 'set', before: 'b1', after: 'b2' }); run('c', 3, { setId: 'set', before: 'c1', after: 'c2' });
  for (const s of ['a1', 'a2', 'b1', 'b2', 'c1', 'c2']) snap(s, 9);
  snap('own1', 1); snap('own2', 2); snap('own3', 3); snap('new', 4, new Date(NOW - 1000)); // new: perhaps about to become a run's
  retention.pin({ kind: 'snapshots', id: 'b2', on: true }); retention.pin({ kind: 'snapshots', id: 'own3', on: true });
  const p = await retention.plan(l);
  assert.deepEqual(p.groups.map((g) => [g.kind, g.name, g.total, g.pinned, g.gone.map((x) => x.id)]), [['runs', 'Nightly', 3, 1, ['c']], ['snapshots', '', 4, 1, ['own2']]]);
  assert.ok(p.groups[0].bytes > 500);
  await on(retention, l);
  assert.deepEqual([left('job-runs/job'), left('db-snapshots/set')], [['a', 'b'], ['a1', 'a2', 'b1', 'b2', 'new', 'own1', 'own3']]);
});

test('a run going on here or in another program stays, one cut short long ago goes', async () => {
  const { retention, run } = setup({ live: ['here'] }), going = { state: 'running', exitCode: null }, recent = new Date(NOW - DAY);
  run('a', 1); run('here', 40, going); run('there', 41, going, recent); run('saving', 42, { pending: true }, recent); run('cut', 43, going); run('repeat', 44, { repeat: { id: 'r', option: 0, n: 1 } }, new Date(NOW - 3600e3));
  assert.deepEqual(ids(await retention.plan(limits({ runs: { last: 1, days: null } }))), ['cut']);
});

test('what is pinned after the list was made stays', async () => {
  const { retention, run, left } = setup(), l = limits({ runs: { last: 1, days: null } });
  run('a', 1); run('b', 2); run('c', 3);
  const seen = ids(await retention.plan(l)); retention.pin({ kind: 'runs', id: 'b', on: true });
  await retention.turnOn({ limits: l, seen });
  assert.deepEqual([left('job-runs/job'), (await retention.pins()).runs], [['a', 'b'], ['b']]);
  retention.pin({ kind: 'runs', id: 'b', on: false }); await retention.sweep();
  assert.deepEqual(left('job-runs/job'), ['a']);
  for (const id of ['../x', '', 'a/b']) assert.throws(() => retention.pin({ kind: 'runs', id, on: true }), /Bad id/);
  assert.throws(() => retention.pin({ kind: '../db', id: 'x', on: true }), /Unknown kind/);
});

test('with a run that can\'t be read no snapshot is deleted, and the run stays', async () => {
  const { retention, run, snap, put, left } = setup(), l = limits({ runs: { last: 1, days: null }, snapshots: { last: 1, days: null } });
  run('a', 1); run('b', 2); put('job-runs/job/bad.json', '{"version":1,'); snap('s1', 1); snap('s2', 2);
  const p = await retention.plan(l);
  assert.deepEqual([ids(p), p.notes.length], [['b'], 1]);
  await on(retention, l);
  assert.deepEqual([left('job-runs/job'), left('db-snapshots/set')], [['a', 'bad'], ['s1', 's2']]);
});

test('pipelines keep their last 30 while it is off, without the pinned ones, and the chosen number after', async () => {
  const { retention, left } = setup();
  const save = (n) => pipelines.save({ id: `r${String(n).padStart(2, '0')}`, pipelineId: 'p', name: 'Check', startedAt: NOW - 1e6 + n, endedAt: NOW, state: 'passed', steps: [] });
  await save(0); retention.pin({ kind: 'pipelines', id: 'r00', on: true });
  for (let i = 1; i <= 32; i++) await save(i);
  assert.deepEqual([left('pipeline-runs/p').length, left('pipeline-runs/p').slice(0, 2)], [31, ['r00', 'r03']]);
  await on(retention, limits({ pipelines: { last: 40, days: null } }));
  for (let i = 33; i <= 50; i++) await save(i);
  assert.equal(left('pipeline-runs/p').length, 41);
  retention.turnOff(); await save(51);
  assert.equal(left('pipeline-runs/p').length, 41); // not back to 30
  await on(retention, limits({ pipelines: { last: 5, days: null } }));
  assert.deepEqual(left('pipeline-runs/p'), ['r00', 'r47', 'r48', 'r49', 'r50', 'r51']);
});

test('the page: the limits, the list with names, and what is pinned', async () => {
  globalThis.window ||= {}; globalThis.document ||= { getElementById: () => null, addEventListener() {}, querySelector: () => null };
  const { kept, retentionHtml, planHtml, limitsText } = await import('../renderer/app/retention.js');
  const { DB } = await import('../renderer/app/store.js'), size = (n) => `${n} B`;
  const l = { runs: { last: 30, days: 90 }, pipelines: { last: 30, days: null }, snapshots: { last: null, days: null } };
  kept.settings = { on: false, limits: l, lastRun: null };
  assert.match(retentionHtml(size), /○ off[\s\S]*retention-plan/);
  assert.deepEqual([limitsText('runs'), limitsText('pipelines', 30)], ['', 'The app keeps the last 30. Pinned runs stay.']);
  kept.settings = { on: true, limits: l, lastRun: null };
  assert.match(retentionHtml(size), /● on[\s\S]*retention-off/); assert.doesNotMatch(retentionHtml(size), /<select/);
  assert.equal(limitsText('runs'), 'Automatic cleanup keeps the last 30, and none older than 90 days. Pinned runs stay.');
  assert.equal(limitsText('snapshots'), '');
  DB.projects.push({ id: 'p', tasks: [{ id: 't', name: 'A <b>' }], pipelines: [], dbSnapshots: [] });
  const gone = (id, why) => ({ id, at: NOW, state: 'finished', exitCode: 0, bytes: 1, why });
  const html = planHtml({ notes: [], groups: [{ kind: 'runs', folder: 't', name: 'Old name', total: 9, pinned: 2, bytes: 2, gone: [gone('a', 'last'), gone('b', 'days')] }, { kind: 'pipelines', folder: 'x', name: '', total: 2, pinned: 0, bytes: 1, gone: [gone('c', 'last')] }] }, l, size);
  assert.match(html, /A &lt;b&gt;/); assert.match(html, /2 of 9/); assert.match(html, /beyond the last 30, or older than 90 days/); assert.match(html, /Deleted pipeline[\s\S]*pipeline deleted/); assert.match(html, /because pinned: 2 of A/);
  DB.projects.pop();
});
