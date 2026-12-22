// main/cleanup.js: what each kind of stored data takes, and that deleting one kind leaves the rest.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createCleanup, sizeOf } = require('../main/cleanup.js');
const { createLocalHistory } = require('../main/localhistory.js');
const { createMeetings } = require('../main/meetings.js');
const runs = require('../main/runs.js'), snaps = require('../main/dbsnapshots.js'), logs = require('../main/logs.js'), otel = require('../main/otel.js');

const made = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-')); made.push(dir);
  const put = (name, text = 'x'.repeat(100)) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const vault = { ready: async () => {}, active: () => false }, told = [];
  runs.setStore({ dir: path.join(dir, 'job-runs'), vault, secrets: async () => [], git: null, changed: (id) => told.push(id) });
  snaps.setStore({ dir: path.join(dir, 'db-snapshots'), vault });
  const history = createLocalHistory({ dir: path.join(dir, 'local-history') }), meetings = createMeetings({ dir: path.join(dir, 'recordings') });
  const cleanup = createCleanup({ dir, use: { pages: async () => {}, logs, traces: otel, runs, snapshots: snaps, versions: () => history, recordings: () => meetings } });
  return { dir, put, cleanup, told, has: (name) => fs.existsSync(path.join(dir, name)) };
}
const run = (id, extra = {}) => JSON.stringify({ version: 1, id, taskId: 'job', state: 'stopped', startedAt: '2026-01-01T00:00:00Z', body: {}, ...extra });

test('sizes add up what is in the folders and count a link as itself', async () => {
  const { dir, put, cleanup } = setup();
  put('file-index/a.json'); put('file-index/b.json'); put('Cache/x/y'); put('elsewhere/big', 'x'.repeat(5000));
  if (process.platform !== 'win32') { fs.mkdirSync(path.join(dir, 'recordings')); fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, 'recordings', 'link')); assert.ok((await sizeOf(path.join(dir, 'recordings'))).bytes < 1000); }
  const { kinds } = await cleanup.sizes();
  assert.deepEqual([kinds.index, kinds.pages, kinds.versions], [{ bytes: 200, files: 2 }, { bytes: 100, files: 1 }, { bytes: 0, files: 0 }]);
});

test('clearing caches and logs leaves everything else', async () => {
  const { put, cleanup, has } = setup();
  const others = ['db.json', 'accounts.json', 'history.json', 'drafts/a.txt', 'specs/s.json', 'proxy-ca/ca.pem', 'job-runs/job/r1.json', 'db-snapshots/s/a.json', 'local-history/0123456789abcdef/index.json', 'recordings/m/meeting.json'];
  for (const f of ['file-index/a.json', ...others]) put(f);
  logs.push('task1', 'one\ntwo\n');
  assert.equal((await cleanup.sizes()).kinds.logs.bytes, 6);
  await cleanup.clear({ kinds: ['pages', 'index', 'logs', 'traces'] });
  assert.equal((await cleanup.sizes()).kinds.logs.bytes, 0);
  assert.equal(has('file-index/a.json'), false);
  for (const f of others) assert.ok(has(f), f);
});

test('deleting snapshots keeps those of recorded runs; deleting runs takes theirs along', async () => {
  const { put, cleanup, has, told } = setup();
  put('job-runs/job/r1.json', run('r1', { setId: 'set', before: 'b1', after: 'a1' })); put('job-runs/job/r1.log'); put('job-runs/job/damaged.json', '{'); put('preflight-runs.json', '[]');
  for (const s of ['b1', 'a1', 'mine']) put(`db-snapshots/set/${s}.json`);
  await cleanup.clear({ kinds: ['snapshots'] });
  assert.deepEqual(['b1', 'a1', 'mine'].map((s) => has(`db-snapshots/set/${s}.json`)), [true, true, false]);
  put('db-snapshots/set/mine.json');
  await cleanup.clear({ kinds: ['runs'] });
  assert.deepEqual([has('job-runs/job'), has('preflight-runs.json'), has('db-snapshots/set/b1.json'), has('db-snapshots/set/mine.json')], [false, false, false, true]);
  assert.deepEqual(told, ['job']);
});

test('an unknown kind, or one the page clears itself, deletes nothing', async () => {
  const { put, cleanup, has } = setup(); put('file-index/a.json');
  for (const kind of ['db', 'history', 'constructor']) await assert.rejects(cleanup.clear({ kinds: ['index', kind] }), /Unknown kind/);
  assert.ok(has('file-index/a.json'));
});
