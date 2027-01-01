// The Projects page: a code folder's branch and changes (main/git.js brief), each project's runs and next schedule, and the rows.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const noop = () => {}, { brief } = createRequire(import.meta.url)('../main/git.js');
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: false, error: 'no' })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const { DB, S, GENERAL, addProject, general, normalizeDB, rememberPlace } = await import('../renderer/app/store.js');
const { overview, runsOf, nextOf, rowsShown, summary, gitText } = await import('../renderer/app/projects.js');
const { projectsPageHtml } = await import('../renderer/app/views/projects.js');
const { newTask, initTasks } = await import('../renderer/app/tasks.js');
const { newPipeline, runs } = await import('../renderer/app/pipelines.js');
const { SCHEDULE_DEFAULTS } = await import('../renderer/app/schedules.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-')); after(() => fs.rmSync(root, { recursive: true, force: true }));
const fresh = () => { Object.assign(DB, { projects: [], general: undefined, features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); S.projectId = null; runs.clear(); Object.assign(overview, { git: new Map(), jobs: [], pipelines: new Map(), scheduled: {}, errors: [], at: 1, filter: '', open: new Set() }); };

test('a code folder: branch, changed files, commits to push and pull, as of the last fetch', async () => {
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe' });
  const far = path.join(root, 'far'), near = path.join(root, 'near'); fs.mkdirSync(far); git(far, 'init');
  assert.deepEqual(await brief(far), { branch: 'main', detached: false, changes: 0, ahead: 0, behind: 0 }, 'no commit yet');
  git(far, 'commit', '--allow-empty', '-m', 'one'); git(root, 'clone', far, near);
  git(near, 'commit', '--allow-empty', '-m', 'mine'); git(far, 'commit', '--allow-empty', '-m', 'theirs');
  fs.writeFileSync(path.join(near, 'a b.txt'), 'x');
  assert.deepEqual(await brief(near), { branch: 'main', detached: false, changes: 1, ahead: 1, behind: 0 }, 'nothing is fetched');
  git(near, 'fetch'); assert.equal((await brief(near)).behind, 1);
  git(near, 'checkout', '--detach'); const d = await brief(near); assert.ok(d.detached); assert.match(d.branch, /^commit [0-9a-f]{7}$/);
  await assert.rejects(brief(path.join(root, 'gone')), /isn't there/);
  const plain = path.join(root, 'plain'); fs.mkdirSync(plain); await assert.rejects(brief(plain), /^Error: Not a Git repository$/);
  assert.deepEqual([gitText({ changes: 1, ahead: 2, behind: 0 }), gitText({ changes: 0, ahead: 0, behind: 3 }), gitText({ changes: 0, ahead: 0, behind: 0 })], ['1 changed file, 2 to push', '3 to pull', 'no changes']);
});

test('runs of tasks, pipelines and schedules together, newest first and none twice', () => {
  fresh(); const p = addProject('Shop'), at = (m) => Date.UTC(2027, 0, 1, 6, m);
  p.tasks.push(newTask({ id: 't', name: 'Import', record: true }), newTask({ id: 'u', name: 'Clean' })); p.pipelines.push(newPipeline({ id: 'pl', name: 'Nightly' }));
  const plan = (id, kind, targetId) => ({ ...SCHEDULE_DEFAULTS, id, kind, targetId, every: 'day', at: '06:00' });
  p.schedules.push(plan('s1', 'task', 't'), plan('s2', 'task', 'u'), plan('s3', 'pipeline', 'pl'), plan('s4', 'task', 'deleted'));
  const job = (id, m, state, more) => ({ id, taskId: 't', state, startedAt: new Date(at(m)).toISOString(), endedAt: new Date(at(m) + 2000).toISOString(), ...more });
  overview.jobs = [job('j2', 5, 'failed', { exitCode: 3 }), job('j1', 1, 'finished', { exitCode: 0 }), { ...job('x', 9, 'finished'), taskId: 'of another project' }];
  overview.pipelines.set('pl', [{ id: 'r2', state: 'running', startedAt: at(4) }, { id: 'r1', state: 'passed', warnings: 1, startedAt: at(2), endedAt: at(3) }]);
  overview.scheduled = Object.fromEntries(['s1', 's2', 's3'].map((id) => [id, { state: 'passed', startedAt: at(0), endedAt: at(0) + 500 }]));
  assert.deepEqual(runsOf(p).map((r) => [r.id, r.kind, r.state, r.word, r.why]), [['j2', 'task', 'failed', 'failed', 'exit code 3'], ['r2', 'pipeline', 'interrupted', 'interrupted', ''], ['r1', 'pipeline', 'passed', 'passed with warnings', ''], ['j1', 'task', 'passed', 'passed', ''], ['s2', 'schedule', 'passed', 'passed', '']]);
  runs.set('pl', { run: { id: 'r2', state: 'running', startedAt: at(4), steps: [{ state: 'passed' }, { state: 'running' }] } });
  const live = runsOf(p).filter((r) => r.id === 'r2'); assert.equal(live.length, 1, 'the one still going isn\'t listed twice'); assert.deepEqual([live[0].state, live[0].why], ['running', 'step 2 of 2']);
  assert.equal(nextOf(p, Date.now()).name, 'Import'); p.schedules.forEach((s) => { s.on = false; }); assert.equal(nextOf(p), null);
  assert.equal(summary(), '1 project. The last run of 1 failed.');
});

test('the rows: order, filter, and what belongs to no project', () => {
  fresh(); assert.equal(summary(), 'No projects yet.'); assert.match(projectsPageHtml(), /Add your first project/);
  const [a, b, c] = ['Orders', 'Billing', 'Web'].map(addProject), names = () => rowsShown().map((p) => p.name);
  assert.deepEqual(names(), ['Orders', 'Billing', 'Web'], 'none was used yet');
  general(); assert.equal(names().length, 3, 'nothing in it'); general().tasks.push(newTask({ id: 'loose', name: 'sweep' }));
  for (const p of [b, c]) { S.projectId = p.id; rememberPlace(); DB.settings.layout.projectUsed[p.id] = p === b ? 1 : 2; }
  assert.deepEqual(names(), ['Web', 'Billing', 'Orders', 'No project']);
  S.projectId = null; rememberPlace(); assert.deepEqual(names(), ['Web', 'Billing', 'Orders', 'No project'], 'always last');
  DB.settings.layout.projectOrder = 'name'; assert.deepEqual(names(), ['Billing', 'Orders', 'Web', 'No project']);
  a.codeFolder = '/work/orders'; overview.git.set(a.codeFolder, { branch: 'fix/Refund', changes: 0, ahead: 0, behind: 0 });
  overview.filter = 'refund'; assert.deepEqual(names(), ['Orders']); overview.filter = 'nothing'; assert.match(projectsPageHtml(), /No project fits/);
  DB.projects = [a]; S.projectId = a.id; rememberPlace(); assert.deepEqual(Object.keys(DB.settings.layout.projectUsed), [a.id], 'deleted ones are forgotten');
});

test('the page: names are escaped, the current project has no Switch, a folder that can\'t be read says why', async () => {
  fresh(); const a = addProject('A <b>'), b = addProject('B'); a.codeFolder = '/gone'; overview.git.set('/gone', { error: 'This folder isn\'t there' });
  let tell; Object.assign(window.electronAPI, { onTaskState: (fn) => { tell = fn; }, onLogLines: noop, taskStates: async () => [] }); initTasks();
  a.tasks.push(newTask({ id: 'api', name: 'api' }), newTask({ id: 'web', name: 'web' })); tell({ id: 'api', state: 'ready', port: 8080, startedAt: Date.now() }); tell({ id: 'web', state: 'failed', exitCode: 1 });
  S.projectId = a.id; overview.open = new Set([a.id, b.id]); const html = projectsPageHtml();
  assert.doesNotMatch(html, /A <b>/); assert.match(html, /This folder isn&#39;t there/); assert.match(html, /failed: Exit code 1<\/span>, 1 running/); assert.match(html, /port 8080/);
  assert.equal(html.match(/data-action="projects-switch"/g).length, 1); assert.match(html, new RegExp(`projects-switch" data-id="${b.id}"`)); assert.match(html, new RegExp(`projects-folder" data-id="${b.id}"`));
  assert.match(html, /list-stop" data-id="api"/); assert.match(html, /list-start" data-id="web"/); assert.match(html, /1 has tasks running/i);
  assert.ok(!rowsShown().some((p) => p.id === GENERAL));
});
