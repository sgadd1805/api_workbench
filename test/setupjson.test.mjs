// The Setup as JSON page's engine (setupjson.js): a text that isn't edited changes nothing, an edited one changes only what it says, what a text can't
// say stays, and it can be taken back. And what is suggested while typing (jsonat.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
globalThis.window = { electronAPI: {} };

const { DB, GENERAL, normalizeDB, addProject, addEnv, addRequest, addFolder, allRequests, general } = await import('../renderer/app/store.js');
const { applyConfig, exportApp, exportConfig, isAppOnly, riskyChanges } = await import('../renderer/app/config.js');
const { APP, setupCfg, planText, makePlan, withFile, textOf } = await import('../renderer/app/setupjson.js');
const { kept, settleLimits, waiting, wantedLimits, retentionHtml } = await import('../renderer/app/retention.js');
const { lineOf, readJson, suggestions } = await import('../renderer/app/jsonat.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const schema = read('../docs/api-client.schema.json'), EXAMPLE = read('../docs/examples/api-client.json');
const servers = [{ id: 'g1', kind: 'gitlab', url: 'https://gitlab.example.com' }], clone = structuredClone;

const MORE = { version: 1,
  project: { docsUrl: 'https://docs.example.com', tests: { command: './mvnw test' }, gitlab: { server: 'https://gitlab.example.com', project: 'shop/orders' }, springQueries: { folder: 'service', database: 'orders-db' },
    settingsCheck: { service: 'orders', environments: [{ name: 'test', profiles: ['test'], database: 'orders-db' }, { name: 'prod', profiles: ['prod'] }], meantToDiffer: ['spring.datasource.url'] },
    releaseCheck: { releases: ['ship-*', 'release/*'], settingsFiles: ['config/*.yml'] },
    dashboard: [{ show: 'query', query: 'open', as: 'number', limit: { above: 100 } }, { show: 'logs', log: 'pet-service', width: 12 }] },
  databases: [{ name: 'orders-db', host: 'localhost', port: 5432, database: 'orders', user: 'reader' }],
  queries: [{ name: 'open', database: 'orders-db', sql: 'SELECT 1' }, { name: 'old', database: 'orders-db', sql: 'SELECT 2' }],
  pipelines: [{ name: 'Check', steps: [{ type: 'script', file: 'check.sh' }] }],
  schedules: [{ pipeline: 'Check', every: 'days', days: ['mon', 'tue'], at: '07:00' }, { task: 'pet-service', every: 'minutes', minutes: 30, on: false }],
  alerts: [{ batch: 'nightly', jobs: 'orders-' }, { gitlab: 'https://gitlab.example.com', project: 'shop/orders', branch: 'main' }] };
const SETTINGS = { version: 1, settings: { theme: 'dark', zoom: 1.1, leftBar: { hidden: ['audio'] }, statusBar: { performance: false }, mavenSettings: '/m2/s.xml', jdkHome: '/jdk', terminal: { shell: 'bash' }, localHistory: { on: true, days: 10 }, files: { autoSave: true, markdown: 'read', scrollSpeed: 3 },
  morning: { auto: false }, projectCommands: { everyProject: true }, copyFolders: ['/copies'], vaults: ['/notes', { path: '/work', name: 'Job' }], rally: { workspace: { id: 1, name: 'Shop' }, mine: true }, audio: { baud: 200 }, localAws: { floci: '/floci' }, chat: { profile: 'work', region: 'eu-west-1' }, knowledge: { leaveOut: ['/private'] }, otel: { autoStart: true } },
  todos: [{ text: 'Call the bank' }, { text: 'Ship it', tickets: ['US1'], done: true }], notes: [{ title: 'Everywhere', body: 'x', global: true }], tokenSources: [{ name: 'Login', method: 'POST', url: 'https://auth.test/token', tokenPath: 'access_token' }] };

let p;
beforeEach(() => {
  Object.assign(DB, { projects: [], features: [], notes: [], todos: [], tokenSources: [], settings: {}, general: undefined }); normalizeDB(DB);
  applyConfig(clone(EXAMPLE), { codeFolder: '/code/pets', servers }); p = DB.projects[0];
  const r = applyConfig(clone(MORE), { project: p, servers }); assert.deepEqual(r.warnings, []);
  p.specs.push({ id: 'sp1', title: 'Pets', version: '1', operationCount: 3, source: { type: 'file', location: '/code/pets/src/main/resources/openapi.yaml' }, importedAt: 1 });
  p.databases[0].password = 'hunter2'; p.envs[1].vars.find((v) => v.k === 'clientSecret').v = 'hunter2';
});
const edit = (id, fn) => { const shown = setupCfg(id, servers), to = clone(shown); fn(to); return planText(id, shown, to, { servers, at: 5000 }); };
const told = (plan) => { assert.deepEqual(plan.problems, []); return plan.items.map((x) => `${x.what}: ${x.name}`); };

test('a text that wasn\'t edited changes nothing, for a project, for none and for the app', () => {
  applyConfig(clone(SETTINGS)); applyConfig({ ...clone(MORE), project: {}, schedules: [MORE.schedules[0]] }, { project: general(), servers });
  for (const id of [p.id, GENERAL, APP]) {
    const was = JSON.stringify(DB), cfg = setupCfg(id, servers); assert.deepEqual(validateSchema(schema, cfg, { root: schema }), [], id);
    const plan = planText(id, cfg, JSON.parse(textOf(cfg)), { servers }); assert.deepEqual(told(plan), [], id); assert.deepEqual(plan.warnings, []);
    assert.equal(JSON.stringify(DB), was, 'looking changes nothing'); makePlan(id, plan); assert.deepEqual(JSON.parse(JSON.stringify(DB)), JSON.parse(was), id);
  }
});

test('the new parts of a file come back as they were written', () => {
  const { config } = exportConfig(p, { servers });
  for (const k of ['docsUrl', 'tests', 'gitlab', 'springQueries', 'releaseCheck', 'dashboard']) assert.deepEqual(config.project[k], MORE.project[k], k);
  assert.deepEqual(config.project.settingsCheck.environments, MORE.project.settingsCheck.environments); assert.deepEqual(config.alerts, MORE.alerts);
  assert.deepEqual(config.schedules.map((s) => [s.pipeline || s.task, s.every, s.on]), [['Check', 'days', true], ['pet-service', 'minutes', false]]);
  assert.ok(!JSON.stringify(setupCfg(p.id, servers)).includes('hunter2'));
  applyConfig({ ...clone(SETTINGS) }); const app = exportApp().config; for (const [k, v] of Object.entries(SETTINGS.settings)) assert.deepEqual(typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).map((x) => [x, app.settings[k][x]])) : app.settings[k], v, k);
  assert.deepEqual(app.todos, SETTINGS.todos); assert.equal(app.notes[0].title, 'Everywhere');
});

test('the options of a task\'s repeat runs, and the record of earlier ones stays', () => {
  const t = p.tasks[0], repeat = { options: [{ name: 'More', jvmOpts: '-Xmx2g', env: { THREADS: '8' } }, { command: '--fast' }], times: 5, order: 'blocks', onFail: 'go', limitMin: 30, reset: 'clean' };
  makePlan(p.id, edit(p.id, (c) => { c.tasks.push({ name: 'clean', command: 'x' }); c.tasks[0].repeat = repeat; })); assert.deepEqual(exportConfig(p).config.tasks[0].repeat, repeat);
  assert.deepEqual(validateSchema(schema, setupCfg(p.id, servers), { root: schema }), []); t.repeats.push({ id: 'x1', at: 1 }); const first = t.repeat.options.map((o) => o.id);
  const plan = edit(p.id, (c) => { c.tasks[0].repeat.options[0].env.THREADS = '9'; }); assert.deepEqual(told(plan), ['Change task: pet-service']); makePlan(p.id, plan);
  assert.equal(exportConfig(p).config.tasks[0].repeat.options[0].env.THREADS, '9'); assert.deepEqual([t.repeats.length, t.repeat.options.length, t.repeat.options[0].id, t.repeat.options[2].id], [1, 3, first[0], first[2]]);
  t.repeat.vary.push({ id: 'v9', kind: 'env', name: 'DB_PASSWORD' }); t.repeat.options[1].values.v9 = 'hunter2'; assert.ok(!JSON.stringify(setupCfg(p.id)).includes('hunter2')); makePlan(p.id, edit(p.id, (c) => { c.tasks[0].command = 'y'; })); assert.equal(t.repeat.options[1].values.v9, 'hunter2');
});

test('how a job\'s GitLab build is found can be set, and its code folder on this computer stays', () => {
  const set = { job: 'nightly', findBy: 'build', buildNumber: 'job', buildPattern: 'b(\\d+)' }; makePlan(p.id, edit(p.id, (c) => { c.project.jobCauses = [...(c.project.jobCauses || []), set]; }));
  const c = p.jobCauses.find((x) => x.job === 'nightly'); assert.deepEqual([c.findBy, c.buildKind, c.buildPattern], ['build', 'job', 'b(\\d+)']); c.folder = '/code/other'; p.jobCauses.push({ ...c, job: 'only-here', findBy: 'tag', buildKind: 'iid', buildPattern: '', folder: '/code/more' }); assert.ok(!JSON.stringify(exportConfig(p).config).includes('/code/')); assert.equal(setupCfg(p.id, servers).project.jobCauses.find((x) => x.job === 'only-here').codeFolder, '/code/more');
  assert.deepEqual(validateSchema(schema, setupCfg(p.id, servers), { root: schema }), []); makePlan(p.id, edit(p.id, (x) => { delete x.project.jobCauses.find((j) => j.job === 'nightly').buildNumber; }));
  const now = p.jobCauses.find((x) => x.job === 'nightly'); assert.deepEqual([now.buildKind, now.folder, p.jobCauses.find((x) => x.job === 'only-here').folder], ['iid', '/code/other', '/code/more']);
  makePlan(p.id, edit(p.id, (x) => { x.project.jobCauses = x.project.jobCauses.filter((j) => j.job !== 'nightly'); })); assert.ok(!p.jobCauses.some((x) => x.job === 'nightly'));
});

test('limits of automatic cleanup wait until their list was seen, and can be taken back', () => {
  const none = { last: null, days: null }, inForce = { runs: { last: 30, days: 90 }, pipelines: { last: 30, days: 90 }, snapshots: { last: 20, days: null } }; kept.settings = { on: true, seen: true, limits: inForce, lastRun: null };
  try {
    assert.deepEqual(setupCfg(APP).settings.cleanup, { runs: { last: 30, days: 90 }, pipelines: { last: 30, days: 90 }, snapshots: { last: 20 } }); assert.deepEqual(validateSchema(schema, setupCfg(APP), { root: schema }), []);
    const was = JSON.stringify(DB); makePlan(APP, edit(APP, () => {})); assert.equal(JSON.stringify(DB), was); assert.ok(!waiting());
    const plan = edit(APP, (c) => { c.settings.cleanup.runs.last = 5; delete c.settings.cleanup.runs.days; }); assert.deepEqual([told(plan).length, plan.items[0].fields.map((f) => f.label), plan.warnings], [1, ['Automatic cleanup: recorded runs'], []]); assert.match(plan.items[0].warn, /once you have seen/);
    const back = makePlan(APP, plan); assert.ok(waiting()); assert.deepEqual(wantedLimits(), { ...inForce, runs: { last: 5, days: null } }); assert.deepEqual(kept.settings.limits, inForce); assert.match(retentionHtml(String), /come from the JSON setup/);
    makePlan(APP, edit(APP, (c) => { c.settings.cleanup.snapshots = {}; })); assert.deepEqual(wantedLimits(), { ...inForce, runs: { last: 5, days: null }, snapshots: none });
    makePlan(APP, edit(APP, (c) => { c.settings.cleanup.snapshots = { last: 20 }; })); back(); assert.ok(!waiting()); assert.equal(DB.settings.cleanup, undefined);
    makePlan(APP, edit(APP, (c) => { delete c.settings.cleanup; })); assert.ok(!waiting(), 'taken out of the text, what counts stays');
    const r = applyConfig({ version: 1, settings: { cleanup: { runs: { last: 0 }, pipelines: { last: 7, days: 90 } } } }); assert.equal(r.warnings.length, 2); assert.deepEqual(wantedLimits(), { ...inForce, pipelines: { last: 7, days: 90 } });
    kept.settings.limits = wantedLimits(); settleLimits(DB.settings); assert.equal(DB.settings.cleanup, undefined);
  } finally { kept.settings = null; }
});

test('preflight rules about AWS and the step that runs them', () => {
  const check = { name: 'Safe to export', queue: 'nightly-jobs', jobDefinition: 'orders-export', rules: [{ name: 'On', aws: 'queue' }, { aws: 'compute', some: 'block' }, { aws: 'version', op: 'number', value: '{{v}}' }] };
  const plan = edit(p.id, (c) => { c.preflights = [...(c.preflights || []), check]; c.pipelines[0].steps.push({ type: 'preflight', preflight: 'Safe to export' }); }); assert.deepEqual(told(plan).sort(), ['Change pipeline: Check', 'New preflight check: Safe to export']); makePlan(p.id, plan);
  const f = p.preflights.find((x) => x.name === 'Safe to export'), id = f.id; assert.equal(p.pipelines[0].steps.at(-1).preflightId, id); assert.deepEqual(exportConfig(p).config.preflights.find((x) => x.name === f.name), check); assert.deepEqual(validateSchema(schema, setupCfg(p.id, servers), { root: schema }), []);
  makePlan(p.id, edit(p.id, (c) => { c.preflights.find((x) => x.name === f.name).queue = 'other'; })); assert.deepEqual([p.preflights.find((x) => x.name === f.name).queue, p.preflights.find((x) => x.name === f.name).id, p.pipelines[0].steps.at(-1).preflightId], ['other', id, id]);
});

test('a step of every kind can be added to a pipeline and changed', async () => {
  const { KINDS } = await import('../renderer/app/pipelines.js');
  for (const type of Object.keys(KINDS)) {
    const plan = edit(p.id, (c) => { c.pipelines[0].steps.push({ type, name: `a ${type}` }); }); assert.deepEqual(told(plan), ['Change pipeline: Check'], type); makePlan(p.id, plan);
    const next = edit(p.id, (c) => { c.pipelines[0].steps.at(-1).timeoutSec = 7; }); assert.deepEqual(told(next), ['Change pipeline: Check'], type); makePlan(p.id, next); assert.equal(p.pipelines[0].steps.at(-1).timeoutSec, 7, type);
  }
  const plan = edit(p.id, (c) => { c.pipelines[0].steps.push({ type: 'batch', jobName: 'orders-', queue: 'nightly' }); }); assert.match(JSON.stringify(plan.items[0].fields), /orders-\* has succeeded, in nightly/);
});

test('what the app remembers of test plans, meetings, coverage, documents and epics', () => {
  const settings = { layout: { projectOrder: 'name' }, testPlan: { folder: 'QA', name: '{{id}} QA', format: 'Templates/Plan.md', useFormat: true }, meetingNotes: { folder: '' }, coverage: { '/code/orders': './mvnw verify' }, audio: { meetings: { device: 'mic1', computer: false } } };
  const epics = [{ name: 'Refunds', rally: 'F210', stories: ['US1', { repository: '/code/orders', branch: 'spike' }] }, { name: 'Later', stories: [] }];
  const plan = edit(APP, (c) => { for (const [k, v] of Object.entries(settings)) c.settings[k] = { ...c.settings[k], ...v }; c.epics = epics; }); assert.deepEqual(told(plan), ['Change: App settings', 'New epic: Refunds', 'New epic: Later']); assert.match(plan.items[0].warn, /runs on your computer/);
  const was = JSON.stringify(setupCfg(APP)), back = makePlan(APP, plan), now = setupCfg(APP); for (const k of ['testPlan', 'meetingNotes', 'coverage', 'audio']) assert.deepEqual(now.settings[k], settings[k], k);
  assert.equal(now.settings.layout.projectOrder, 'name'); assert.deepEqual(now.epics, epics); assert.deepEqual(DB.epics[0].stories, ['US1', '/code/orders\nspike']); assert.deepEqual([DB.settings.vaultFolders, DB.settings.testPlan.like, DB.settings.audio.micId, DB.settings.audio.meetComputer], [{ meeting: '', testplan: 'QA' }, true, 'mic1', false]);
  assert.deepEqual(validateSchema(schema, now, { root: schema }), []); assert.ok(isAppOnly({ version: 1, epics }));
  assert.deepEqual(riskyChanges({ settings: { coverage: { '/code/orders': 'rm x' } } }, {}).map((x) => x.before), ['./mvnw verify']);
  const id = DB.epics[0].id; makePlan(APP, edit(APP, (c) => { c.epics[1].stories = ['US1']; c.epics[0].stories.shift(); delete c.settings.coverage; delete c.settings.testPlan.useFormat; }));
  assert.deepEqual([DB.epics[0].id, DB.epics.map((e) => e.stories), setupCfg(APP).settings.coverage, DB.settings.testPlan.like], [id, [['/code/orders\nspike'], ['US1']], undefined, false]);
  makePlan(APP, edit(APP, (c) => { delete c.epics; })); assert.deepEqual(DB.epics, []); back(); assert.equal(JSON.stringify(setupCfg(APP)), was);
});

test('documents of the Swagger viewer: one that is known stays as it is, a new one has to be read', () => {
  const doc = { id: 'd1', title: 'Pets', version: '1', operationCount: 3, source: { type: 'url', location: 'https://a.example.com/openapi.json' }, importedAt: 1 }; DB.settings.apiDocs = [clone(doc)];
  assert.deepEqual(setupCfg(APP).settings.swaggerDocs, [doc.source.location]); const plan = edit(APP, (c) => { c.settings.swaggerDocs.push('/code/b.yaml'); }); assert.deepEqual([plan.docs, told(plan)], [['/code/b.yaml'], ['Change: App settings']]); makePlan(APP, plan); assert.deepEqual(DB.settings.apiDocs, [doc]);
  assert.deepEqual(withFile(APP, { settings: { swaggerDocs: ['https://b.example.com/x'] } }).cfg.settings.swaggerDocs, ['https://b.example.com/x']);
  assert.deepEqual(applyConfig({ version: 1, settings: { swaggerDocs: [doc.source.location, 'c.json'] } }).docs, ['c.json']); makePlan(APP, edit(APP, (c) => { delete c.settings.swaggerDocs; })); assert.deepEqual(DB.settings.apiDocs, []);
});

test('how AWS is signed in to, and the connection of a note\'s queries, which are this computer\'s own', () => {
  const [d] = p.databases, other = addProject('Other'); other.databases = [{ ...clone(d), id: 'o1' }]; other.noteDatabases = { '/n/a.md': 'o1' };
  makePlan(p.id, edit(p.id, (c) => { c.project.aws = { ...c.project.aws, signIn: 'env' }; c.project.noteDatabases = { '/n/a.md': d.name }; }));
  assert.deepEqual([p.aws.source, p.noteDatabases, other.noteDatabases], ['env', { '/n/a.md': d.id }, {}]); const shown = setupCfg(p.id, servers); assert.deepEqual([shown.project.aws.signIn, shown.project.noteDatabases], ['env', { '/n/a.md': d.name }]); assert.deepEqual(validateSchema(schema, shown, { root: schema }), []);
  const out = exportConfig(p).config; assert.deepEqual([out.project.aws?.signIn, out.project.noteDatabases], [undefined, undefined]);
  makePlan(p.id, edit(p.id, (c) => { c.project.aws.profile = 'work'; delete c.project.aws.signIn; delete c.project.noteDatabases; })); assert.deepEqual([p.aws.source, p.aws.profile, p.noteDatabases, setupCfg(p.id, servers).project.aws.signIn], ['profile', 'work', {}, undefined]);
  assert.deepEqual(riskyChanges({ project: { aws: { signIn: 'env' } } }, { project: p }).map((x) => x.after), ['env']);
  DB.settings.noteDatabases = { '/n/old.md': [p.id, d.id] }; normalizeDB(DB); assert.deepEqual([p.noteDatabases, DB.settings.noteDatabases], [{ '/n/old.md': d.id }, undefined]);
});

test('permissions checks, the release check and job schedules can be added, changed and taken out, also without a project', () => {
  for (const id of [p.id, GENERAL]) {
    const place = () => (id === GENERAL ? general() : p); place();
    makePlan(id, edit(id, (c) => { (c.databases ||= []).push({ name: 'test', host: 'localhost', database: 'orders' }, { name: 'prod', host: 'localhost', database: 'orders' }); }));
    const before = clone(setupCfg(id, servers)), undo = makePlan(id, edit(id, (c) => {
      c.permissionChecks = [{ name: 'Roles', environments: [{ database: 'test', role: 'app' }, { database: 'prod' }], ignore: ['tmp_*'] }]; (c.project ||= {}).releaseCheck = { releases: ['ship-*'] };
      c.project.aws = { ...c.project.aws, closeMinutes: 30 }; (c.preflights ||= []).push({ name: 'Near', jobDefinition: 'orders', rules: [{ aws: 'schedule', value: '15', level: 'block' }] });
    }));
    const q = place(), check = q.permissionChecks[0]; assert.deepEqual(check.sides.map((s) => [q.databases.find((d) => d.id === s.databaseId)?.name, s.role]), [['test', 'app'], ['prod', '']]);
    assert.deepEqual([check.ignore, q.releaseCheck.releases, q.aws.closeMinutes, q.preflights.at(-1).rules.map((r) => [r.aws, r.value, r.level])], ['tmp_*', 'ship-*', '30', [['schedule', '15', 'block']]]);
    const back = makePlan(id, edit(id, (c) => { c.permissionChecks[0].environments[1].role = 'reader'; c.project.releaseCheck.settingsFiles = ['config/*.yml']; c.project.aws.closeMinutes = '45'; c.preflights.at(-1).rules[0].value = '20'; }));
    assert.deepEqual([q.permissionChecks[0].id, q.permissionChecks[0].sides.map((s) => s.role), q.releaseCheck.settingsFiles, q.aws.closeMinutes, q.preflights.at(-1).rules[0].value], [check.id, ['app', 'reader'], 'config/*.yml', '45', '20']); back();
    const gone = makePlan(id, edit(id, (c) => { delete c.permissionChecks; delete c.project.releaseCheck; delete c.project.aws.closeMinutes; c.preflights.pop(); }));
    assert.deepEqual([q.permissionChecks.length, q.releaseCheck, q.aws.closeMinutes, q.preflights.some((x) => x.name === 'Near')], [0, null, '', false]); gone();
    assert.equal(q.permissionChecks[0].name, 'Roles'); undo(); assert.deepEqual(setupCfg(id, servers), before);
  }
});

test('a file that is only about the app makes no project', () => {
  assert.ok(isAppOnly(SETTINGS)); const r = applyConfig(clone(SETTINGS)); assert.equal(r.project, null); assert.equal(DB.projects.length, 1);
  assert.ok(!isAppOnly(EXAMPLE)); assert.ok(!isAppOnly({ version: 1 }));
});

test('what starts programs by itself or decides where things go is asked about first', () => {
  const was = DB.settings.mavenSettings, list = riskyChanges({ ...clone(SETTINGS), schedules: [{ pipeline: 'Check', every: 'day', at: '03:00' }], project: { tests: { command: 'rm x' } } }, { project: p, servers }).map((x) => x.field);
  for (const f of ['runs by itself', 'test command', 'mavenSettings', 'jdkHome', 'profile', 'folders left out']) assert.ok(list.includes(f), f); assert.equal(DB.settings.mavenSettings, was);
  DB.settings.chat.on = true; const r = applyConfig({ version: 1, settings: { chat: { profile: 'other' } } }); assert.equal(DB.settings.chat.on, false); assert.match(r.warnings[0], /Claude chat was turned off/);
  applyConfig({ version: 1, settings: { chat: { on: true }, proxy: { allowLan: true } } }); assert.equal(DB.settings.chat.on, false); assert.ok(!DB.settings.proxy?.allowLan);
});

test('changed, new, removed and renamed things; ids, secrets and history stay; Undo', () => {
  const ids = Object.fromEntries(['databases', 'queries', 'tasks', 'pipelines', 'schedules', 'watches', 'envs'].map((k) => [k, p[k].map((x) => x.id)])), was = JSON.parse(JSON.stringify(DB)), req = allRequests(p).find((r) => r.name === 'List pets'), object = p;
  const plan = edit(p.id, (c) => {
    c.queries = c.queries.filter((q) => q.name !== 'old'); c.queries[0].sql = 'SELECT 3'; c.schedules[0].at = '06:30'; c.environments[1].variables.petId = '2';
    c.pipelines[0].name = 'Check all'; c.schedules[0].pipeline = 'Check all'; c.tasks.push({ name: 'web', command: 'npm start' }); c.folders.find((f) => f.name === 'Pets').requests[0].query = { limit: 50 };
  });
  assert.deepEqual(told(plan).sort(), ['Change environment: staging', 'Change pipeline: Check all', 'Change query: open', 'Change request: Pets / List pets', 'New schedule: Check all', 'New task: web', 'Remove query: old', 'Remove schedule: Check'].sort());
  assert.match(plan.items.find((x) => x.name === 'web').warn, /your computer/); assert.ok(plan.items.find((x) => x.what === 'New schedule').fields.some((f) => f.label === 'Next runs'));
  const undo = makePlan(p.id, plan); assert.equal(DB.projects[0], object, 'the same project object');
  assert.deepEqual([p.queries.map((q) => q.sql), p.queries[0].id, p.pipelines[0].id, p.schedules[0].id], [['SELECT 3'], ids.queries[0], ids.pipelines[0], ids.schedules[0]]);
  assert.equal(p.schedules[0].targetId, p.pipelines[0].id); assert.equal(p.schedules[0].since, 5000); assert.deepEqual(p.watches.map((w) => w.id), ids.watches);
  assert.equal(p.databases[0].password, 'hunter2'); const staging = p.envs.find((e) => e.name === 'staging'); assert.equal(staging.vars.find((v) => v.k === 'clientSecret').v, 'hunter2'); assert.equal(staging.vars.find((v) => v.k === 'petId').v, '2');
  assert.equal(allRequests(p).find((r) => r.name === 'List pets').id, req.id);
  p.tasks[0].command = 'changed since'; undo(); assert.equal(p.tasks[0].command, 'changed since'); was.projects[0].tasks[0].command = 'changed since'; assert.deepEqual(JSON.parse(JSON.stringify(DB)), was);
});

test('a database that points elsewhere loses its password, and only then', () => {
  const plan = edit(p.id, (c) => { c.databases[0].host = 'db.example.com'; }); assert.match(plan.items[0].warn, /saved password is forgotten/); makePlan(p.id, plan)(); assert.equal(p.databases[0].password, 'hunter2');
  makePlan(p.id, edit(p.id, (c) => { c.databases[0].schema = 'x'; })); assert.equal(p.databases[0].password, 'hunter2');
  makePlan(p.id, edit(p.id, (c) => { c.databases[0].host = 'db.example.com'; })); assert.equal(p.databases[0].password, '');
});

test('a renamed thing keeps what was entered for it, and a moved request stays the same one', () => {
  const plan = edit(p.id, (c) => { c.databases[0].name = 'orders'; for (const q of c.queries) q.database = 'orders'; c.project.springQueries.database = 'orders'; c.project.settingsCheck.environments[0].database = 'orders'; });
  const id = p.databases[0].id; makePlan(p.id, plan); assert.deepEqual([p.databases.length, p.databases[0].name, p.databases[0].id, p.databases[0].password, p.queries[0].databaseId], [1, 'orders', id, 'hunter2', id]);
  const r = allRequests(p).find((x) => x.name === 'Get pet'); makePlan(p.id, edit(p.id, (c) => { const f = c.folders.find((x) => x.name === 'Pets'); c.requests = f.requests.filter((x) => x.name === 'Get pet'); f.requests = f.requests.filter((x) => x.name !== 'Get pet'); c.features[0].requests = c.features[0].requests.map((x) => x.replace('Pets/Get pet', 'Get pet')); }));
  assert.ok(p.requests.some((x) => x.id === r.id)); assert.equal(allRequests(p).filter((x) => x.name === 'Get pet').length, 1); assert.ok(DB.features[0].requestIds.includes(r.id));
});

test('left out of the review: that one stays as it is', () => {
  const shown = setupCfg(p.id, servers), to = clone(shown); to.queries[0].sql = 'SELECT 3'; to.queries.splice(1, 1); to.tasks[0].command = 'x';
  const all = planText(p.id, shown, to, { servers }), off = all.items.filter((x) => x.section === 'queries').map((x) => x.key); assert.equal(off.length, 2);
  makePlan(p.id, planText(p.id, shown, to, { servers, off })); assert.deepEqual([p.queries.map((q) => q.sql), p.tasks[0].command], [['SELECT 1', 'SELECT 2'], 'x']);
});

test('specs: a new one is for the caller to read, one that was taken out goes', () => {
  assert.deepEqual(edit(p.id, (c) => { c.specs.push('https://x.test/api.json'); }).specs, ['https://x.test/api.json']);
  const plan = edit(p.id, (c) => { delete c.specs; }); assert.deepEqual(told(plan), ['Remove API spec: src/main/resources/openapi.yaml']); makePlan(p.id, plan); assert.equal(p.specs.length, 0);
});

test('the app\'s settings, to-dos and servers', () => {
  applyConfig(clone(SETTINGS)); DB.settings.chat.on = true; DB.settings.openTabs = ['x']; const layout = DB.settings.layout;
  const plan = edit(APP, (c) => { c.settings.theme = 'light'; delete c.settings.mavenSettings; c.settings.vaults = ['/notes']; c.settings.chat.region = 'us-east-1'; c.todos.shift(); c.settings.servers.push({ type: 'rally', url: 'https://rally.example.com' }); });
  assert.deepEqual(told(plan), ['Change: App settings', 'Remove to-do: Call the bank', 'New server: https://rally.example.com']);
  assert.deepEqual(plan.servers, { add: [{ type: 'rally', url: 'https://rally.example.com' }], change: [], remove: [] }); assert.match(plan.warnings.join(), /Claude chat is turned off/);
  const undo = makePlan(APP, plan), s = DB.settings; assert.deepEqual([s.theme, s.mavenSettings || '', s.vaults.length, s.chat.on, s.openTabs, DB.todos.length, DB.projects.length], ['light', '', 1, false, ['x'], 1, 1]); assert.equal(s.layout.view, layout.view);
  undo(); assert.deepEqual([s.theme, s.mavenSettings, s.chat.on, DB.todos.length], ['dark', '/m2/s.xml', true, 2]);
  assert.deepEqual(edit(APP, (c) => { delete c.settings.servers; }).servers.remove, servers);
  assert.deepEqual(edit(APP, (c) => { c.settings.servers[0].caFile = '/ca.pem'; }).servers, { add: [], change: [{ id: 'g1', caFile: '/ca.pem' }], remove: [] });
  const none = edit(APP, (c) => { delete c.settings; }); assert.deepEqual(none.problems, []); assert.equal(none.state.settings.openTabs[0], 'x');
  assert.match(edit(APP, (c) => { c.tasks = []; }).problems[0], /belongs to a project/); assert.match(edit(p.id, (c) => { c.settings = {}; }).problems[0], /App settings/);
});

test('two of the same name can\'t be told apart once one is edited', () => {
  addFolder(p, 'Twice'); const f = p.folders.at(-1); f.requests.push(clone(allRequests(p)[0]), clone(allRequests(p)[0])); f.requests.forEach((r, i) => { r.id = `t${i}`; r.url = `/${i}`; });
  assert.deepEqual(told(edit(p.id, (c) => { c.tasks[0].command = 'x'; })), ['Change task: pet-service']);
  assert.match(edit(p.id, (c) => { c.folders.find((x) => x.name === 'Twice').requests[0].url = '/new'; }).problems[0], /two of request/);
});

test('a feature group that also has another project\'s requests keeps those', () => {
  const q = addProject('Other'); const r = addRequest(q, null, { name: 'Theirs' }) || q.requests[0]; DB.features[0].requestIds.push(r.id || q.requests[0].id); const theirs = q.requests[0].id;
  makePlan(p.id, edit(p.id, (c) => { c.tasks[0].command = 'y'; })); assert.ok(DB.features[0].requestIds.includes(theirs)); assert.equal(DB.features[0].requestIds.length, 4);
  makePlan(p.id, edit(p.id, (c) => { delete c.features; })); assert.deepEqual(DB.features.map((f) => f.requestIds), [[theirs]]);
});

test('a file put into the text adds to it', () => {
  const { cfg } = withFile(p.id, { version: 1, tasks: [{ name: 'web', command: 'npm start' }], specs: ['b.yaml'], settings: { theme: 'light' } }, servers); assert.deepEqual(cfg.tasks.map((t) => t.name), ['pet-service', 'web']); assert.equal(cfg.specs.length, 2); assert.equal(p.tasks.length, 1);
  assert.deepEqual(told(planText(p.id, setupCfg(p.id, servers), cfg, { servers })), ['New API spec: b.yaml', 'New task: web']);
  assert.equal(withFile(APP, { settings: { zoom: 1.2 } }, servers).cfg.settings.zoom, 1.2); assert.equal(DB.settings.zoom, 1);
});

// ---- while typing
const at = (text) => { const pos = text.indexOf('|'); return suggestions(schema, text.replace('|', ''), pos); }, labels = (text) => at(text)?.options.map((o) => o.label) || [];
test('names and values that fit where the caret is', () => {
  assert.ok(labels('{ |').includes('schedules')); assert.ok(!labels('{ "schedules": [], "|" }').includes('schedules'));
  const a = at('{ "alerts": [ { "gitlab": "x", "b|" } ] }').options.find((o) => o.label === 'branch'); assert.equal(a.insert, '"branch": '); assert.match(a.detail, /branch/i);
  assert.ok(labels('{ "schedules": [{ "every": "|" }] }').includes('minutes')); assert.ok(labels('{ "environments": [{ "active": | }] }').includes('true'));
  assert.deepEqual(labels('{ "databases": [{ "name": "orders" }], "queries": [{ "name": "a", "database": "|" }] }'), ['orders']); assert.deepEqual(labels('|'), []);
  assert.ok(labels('{ "settings": { "theme": "d|').includes('dark'), 'also in a text that isn\'t finished');
});
test('the line of a mistake', () => {
  for (const [text, line, error] of [['{\n  "a": 1,\n}', 3, /comma too many/], ['{\n  "a": 1\n  "b": 2 }', 3, /comma is missing/], ['{\n  "a: 1\n}', 2, /isn't closed/], ['{\n  // x\n}', 2, /comments/], ['{ "a": yes }', 1, /needs quotes/], ['{\n "a": [1\n', 2, /isn't closed/]]) { const r = readJson(text); assert.equal(r.line, line, text); assert.match(r.error, error, text); }
  assert.deepEqual(readJson('{"a":1}'), { value: { a: 1 } }); const t = '{\n "tasks": [\n  { "name": "a" },\n  { "name": "b",\n    "command": 1 }\n ]\n}'; assert.equal(lineOf(t, 'tasks[1].command'), 5); assert.equal(lineOf(t, 'tasks[1].nothing'), 4);
});
