// Without a project: tasks, logs, AWS, databases and project commands belong to DB.general (renderer/app/store.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const { DB, S, GENERAL, addProject, currentProject, currentPlace, general, places, choosePlace, normalizeDB, rememberPlace, restorePlace } = await import('../renderer/app/store.js');
const { newTask, newLogSource, logIdsFor, taskDef } = await import('../renderer/app/tasks.js');
const { newDatabase, newQuery } = await import('../renderer/app/database.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');
const { awsPageHtml } = await import('../renderer/app/views/aws.js');
const { claudePageHtml } = await import('../renderer/app/views/chat.js');
const { cloudwatchPageHtml } = await import('../renderer/app/views/cloudwatch.js');
const { s3PageHtml } = await import('../renderer/app/views/s3.js');
const { sqsPageHtml } = await import('../renderer/app/views/sqs.js');
const { dynamoPageHtml } = await import('../renderer/app/views/dynamo.js');
const { jobCausePageHtml } = await import('../renderer/app/views/jobcause.js');
const { databasePageHtml } = await import('../renderer/app/views/database.js');
const { timelinePageHtml } = await import('../renderer/app/views/timeline.js');
const { actuatorPageHtml } = await import('../renderer/app/views/actuator.js');
const { commandsHtml } = await import('../renderer/app/views/commands.js');
const { foldersNow } = await import('../renderer/app/projectcommands.js');
const { mergeDB } = await import('../renderer/shared/merge.js');
const { resetEdits, track, undo, redo } = await import('../renderer/app/edits.js');
const { buildBackup, backupContents, restoreBackup } = await import('../renderer/app/backup.js');
const { sealSecrets, openSecrets } = createRequire(import.meta.url)('../main/secrets.js');

const start = () => { Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); delete DB.general; normalizeDB(DB); S.projectId = null; S.commands.here = []; };

test('the pages work with no project, whether or not there are any', () => {
  start();
  for (const some of [false, true]) {
    if (some) addProject('Shop');
    for (const page of [tasksPageHtml, awsPageHtml, cloudwatchPageHtml, s3PageHtml, sqsPageHtml, dynamoPageHtml, jobCausePageHtml, claudePageHtml, databasePageHtml, timelinePageHtml, actuatorPageHtml, commandsHtml]) assert.doesNotMatch(page(), /project first/i);
    assert.match(tasksPageHtml(), /data-action="task-new"/);
  }
  assert.equal(currentProject(), undefined);
  assert.deepEqual(DB.projects.map((p) => p.name), ['Shop'], 'it is not one of the projects');
});

test('what belongs to a project and to none stays apart', () => {
  start();
  const p = addProject('Shop'); p.tasks.push(newTask({ id: 'mine', name: 'shop-api' }));
  general().tasks.push(newTask({ id: 'loose', name: 'batch', cwd: '/work' })); general().logSources.push(newLogSource({ id: 'log', type: 'file', path: '/var/log/a.log' }));
  assert.match(tasksPageHtml(), /batch/); assert.doesNotMatch(tasksPageHtml(), /shop-api/);
  choosePlace(p); assert.equal(currentPlace(), p);
  assert.match(tasksPageHtml(), /shop-api/); assert.doesNotMatch(tasksPageHtml(), /batch/);
  choosePlace(general()); assert.equal(currentPlace(), general()); assert.equal(S.projectId, null);
  assert.deepEqual(places(), [p, general()]);
  assert.deepEqual(logIdsFor(p), ['mine', 'loose', 'log'], 'a request\'s lines are looked for in both');
  assert.deepEqual(logIdsFor(general()), ['loose', 'log']);
  assert.equal(taskDef(general(), general().tasks[0]).cwd, '/work');
});

test('the project in front, or none, is chosen again on the next start', () => {
  start();
  const p = addProject('Shop');
  restorePlace(); assert.equal(S.projectId, null, 'never chosen');
  S.projectId = p.id; rememberPlace(); S.projectId = null; restorePlace(); assert.equal(S.projectId, p.id);
  S.projectId = null; rememberPlace(); S.projectId = p.id; restorePlace(); assert.equal(S.projectId, null);
  DB.settings.layout.projectId = 'deleted'; S.projectId = p.id; restorePlace(); assert.equal(S.projectId, p.id);
});

test('commands come from the folder chosen for it, or else from those open in VS Code', () => {
  start();
  const p = addProject('Shop'); p.codeFolder = '/shop';
  assert.deepEqual(foldersNow(), []); assert.match(commandsHtml(), /data-action="cmd-folder"/); assert.match(commandsHtml(), /data-action="cmd-all"/);
  S.commands.here = ['/open']; assert.deepEqual(foldersNow(), ['/open']);
  general().codeFolder = '/mine'; assert.deepEqual(foldersNow(), ['/mine']);
  DB.settings.commandsAll = true; assert.deepEqual(foldersNow(), ['/shop', '/mine']);
  S.projectId = p.id; assert.deepEqual(foldersNow(), ['/shop']);
});

test('its passwords are sealed on disk, and changes from two windows are merged', () => {
  start();
  general().databases.push(newDatabase({ id: 'd', password: 'hunter2' }));
  const disk = structuredClone(DB); sealSecrets(disk, (s) => `x${s}`);
  assert.deepEqual(disk.general.databases[0].password, { $secret: 'xhunter2' });
  openSecrets(disk, (s) => s.slice(1)); assert.equal(disk.general.databases[0].password, 'hunter2');
  const base = structuredClone(DB), mine = structuredClone(DB), theirs = structuredClone(DB);
  mine.general.tasks.push(newTask({ id: 'a' })); theirs.general.tasks.push(newTask({ id: 'b' }));
  const { db, conflicts } = mergeDB(base, mine, theirs);
  assert.deepEqual(db.general.tasks.map((t) => t.id).sort(), ['a', 'b']); assert.deepEqual(conflicts, []);
});

test('undo: showing it for the first time is no step, a change to it is', () => {
  start(); resetEdits();
  general(); assert.equal(track(), null);
  general().tasks.push(newTask({ id: 'a' })); assert.ok(track());
  assert.equal(undo(), 'what belongs to no project'); assert.deepEqual(general().tasks, []);
  redo(); assert.equal(general().tasks[0].id, 'a');
});

test('backup: it is in there without its passwords, and comes back as it was or beside what is there', () => {
  start();
  addProject('Shop');
  assert.equal(buildBackup().data.general, undefined, 'nothing in it');
  const g = general(); g.databases.push(newDatabase({ id: 'd', password: 'hunter2' })); g.queries.push(newQuery({ id: 'q', databaseId: 'd', sql: 'select 1' })); g.tasks.push(newTask({ id: 't', name: 'batch' }));
  const b = buildBackup();
  assert.equal(b.data.general.databases[0].password, '');
  assert.deepEqual(backupContents(b).projects.map((x) => [x.name, x.exists]), [['Shop', true], ['No project', true]]);
  const pick = { projects: [GENERAL], sameName: 'keep' };

  start(); restoreBackup(b, pick);
  assert.equal(DB.projects.length, 0); assert.equal(general().id, GENERAL); assert.equal(general().tasks[0].name, 'batch');
  assert.equal(general().queries[0].databaseId, general().databases[0].id);
  restoreBackup(b, pick);
  assert.deepEqual(DB.projects.map((p) => p.name), ['Outside projects']); assert.equal(general().tasks.length, 1);
  const { id } = general().tasks[0]; restoreBackup(b, { ...pick, sameName: 'replace' });
  assert.equal(DB.projects.length, 1); assert.equal(general().tasks[0].id, id, 'its recorded runs stay with it');
});
