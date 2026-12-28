// The settings.xml Maven runs with: where -s goes in a command line (main/maven.js), and that tasks and Project Commands use it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const require = createRequire(import.meta.url);
const { withSettings, usesMaven } = require('../main/maven.js');
const tasks = require('../main/tasks.js');
const logs = require('../main/logs.js');
const { DB, addProject, general, normalizeDB } = await import('../renderer/app/store.js');
const { newTask, taskDef } = await import('../renderer/app/tasks.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');
const { settingsPageHtml } = await import('../renderer/app/views/settings.js');
const { onSettingsInput } = await import('../renderer/app/actions/layout.js');
const { applyConfig, exportConfig, riskyChanges } = await import('../renderer/app/config.js');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maven-')));
const file = path.join(dir, 'settings.xml'); fs.writeFileSync(file, '<settings/>');
const S = `-s '${file}'`, unix = (command) => withSettings(command, { settings: file, shell: 'bash' });

test('-s goes into each Maven call, and nowhere else', { skip: process.platform === 'win32' }, () => {
  for (const [command, want] of [
    ['mvn clean install', `mvn ${S} clean install`], ['mvn', `mvn ${S}`],
    ['./mvnw spring-boot:run', `./mvnw ${S} spring-boot:run`], ['"/opt/my maven/bin/mvn" test', `"/opt/my maven/bin/mvn" ${S} test`],
    ['cd api && mvn test; ../mvnw verify', `cd api && mvn ${S} test; ../mvnw ${S} verify`],
    ['JAVA_HOME=/jdk time mvn test 2>&1 | tee mvn.log', `JAVA_HOME=/jdk time mvn ${S} test 2>&1 | tee mvn.log`],
    ['(cd api; mvn test)', `(cd api; mvn ${S} test)`], ['mvn \\\n  test', `mvn ${S} \\\n  test`],
    ['mvn -gs global.xml test', `mvn ${S} -gs global.xml test`],
  ]) assert.equal(unix(command), want);
  for (const same of ['./gradlew bootRun', 'java -jar target/app.jar', 'echo mvn test', 'echo "a && mvn test"', '# mvn test', 'which mvn', 'cat mvn.log', '', 'echo $(date) mvn',
    'mvn -s mine.xml test', 'mvn test --settings mine.xml', 'mvn --settings=mine.xml test', 'mvn -Drev=$(git rev-parse HEAD) -s mine.xml test', 'mvn \\\n -s mine.xml test']) assert.equal(unix(same), same);
  assert.equal(unix('mvn -s mine.xml test && mvn verify'), `mvn -s mine.xml test && mvn ${S} verify`);
  assert.equal(withSettings('mvn test', { settings: '' }), 'mvn test');
  assert.deepEqual([usesMaven('./mvnw test'), usesMaven('java -jar a.jar')], [true, false]);
});

test('the file is quoted for its shell, found from ~ or the folder, and has to be there', { skip: process.platform === 'win32' }, () => {
  const odd = path.join(dir, "it's ’mine’.xml"); fs.writeFileSync(odd, '');
  assert.equal(withSettings('mvn test', { settings: odd, shell: 'zsh' }), `mvn -s '${odd.replace("'", "'\\''")}' test`);
  assert.equal(withSettings('mvn test', { settings: odd, shell: 'pwsh' }), `mvn -s '${odd.replace("'", "''").replaceAll('’', '’’')}' test`);
  assert.equal(withSettings('C:\\tools\\mvn.cmd test', { settings: file, shell: 'cmd' }), `C:\\tools\\mvn.cmd -s "${file}" test`);
  assert.equal(withSettings('mvn test', { settings: 'settings.xml', cwd: dir }), `mvn ${S} test`);
  const home = process.env.HOME; process.env.HOME = dir;
  try { assert.equal(withSettings('mvn test', { settings: '~/settings.xml' }), `mvn ${S} test`); } finally { process.env.HOME = home; }
  assert.throws(() => unix('mvn test') && withSettings('mvn test', { settings: '/no/such.xml' }), /settings file was not found: \/no\/such\.xml/);
  assert.throws(() => withSettings('mvn test', { settings: dir }), /not found/);
  assert.equal(withSettings('java -jar a.jar', { settings: '/no/such.xml' }), 'java -jar a.jar', 'only Maven needs it');
});

test('a task runs Maven with the file; one that is missing stops nothing that runs', { skip: process.platform === 'win32' }, async () => {
  fs.writeFileSync(path.join(dir, 'mvnw'), '#!/bin/sh\necho "args: $*"\nsleep 30\n', { mode: 0o755 });
  const def = { id: 'mvn-1', name: 'Api', command: './mvnw test', cwd: dir, env: [], shell: 'sh', mavenSettings: file, readyLog: '^args' };
  const until = async (fn) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 30)); };
  assert.equal(tasks.start(def).ok, true); await until(() => tasks.stateOf('mvn-1').state === 'ready');
  assert.ok(logs.linesSince('mvn-1').some((l) => l.text === `args: -s ${file} test`));
  const again = await tasks.launch({ ...def, mavenSettings: '/no/such.xml' }, { again: true });
  assert.match(again.error, /not found: \/no\/such\.xml/); assert.equal(tasks.stateOf('mvn-1').state, 'ready');
  tasks.stop('mvn-1'); await until(() => tasks.stateOf('mvn-1').state === 'stopped');
});

test('the app\'s own choice, or the task\'s, with and without a project', () => {
  Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); delete DB.general; normalizeDB(DB);
  const p = addProject('Shop'); p.codeFolder = '/shop';
  const def = (place, mavenSettings) => taskDef(place, newTask({ command: 'mvn test', mavenSettings })).mavenSettings;
  assert.equal(def(p, ''), '');
  assert.equal(onSettingsInput({ id: 'set-maven', value: ' /etc/maven/work.xml ' }), true);
  assert.deepEqual([def(p, ''), def(general(), ''), def(p, '.mvn/settings.xml'), def(p, '~/x.xml'), def(p, 'C:\\x.xml'), def(general(), '/x.xml')], ['/etc/maven/work.xml', '/etc/maven/work.xml', '/shop/.mvn/settings.xml', '~/x.xml', 'C:\\x.xml', '/x.xml']);
  assert.match(settingsPageHtml(), /id="set-maven"[^>]*value="\/etc\/maven\/work\.xml"/); assert.match(settingsPageHtml(), /data-action="maven-clear"/);
  general().tasks.push(newTask({ name: 'batch' }));
  assert.match(tasksPageHtml(), /id="task-mavenSettings"[^>]*empty = \/etc\/maven\/work\.xml/);
});

test('api-client.json carries a task\'s file, and a change to it is shown before it is applied', () => {
  const cfg = { project: { name: 'Shop' }, tasks: [{ name: 'api', command: './mvnw test', mavenSettings: '.mvn/settings.xml' }] };
  const p = applyConfig(cfg, { codeFolder: '/shop' }).project;
  assert.equal(p.tasks[0].mavenSettings, '.mvn/settings.xml');
  assert.equal(exportConfig(p).config.tasks[0].mavenSettings, '.mvn/settings.xml');
  cfg.tasks[0].mavenSettings = 'other.xml';
  assert.match(JSON.stringify(riskyChanges(cfg, { project: p })), /mavenSettings.*other\.xml/);
});
