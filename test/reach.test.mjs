// What runs may reach (renderer/app/reach.js): reading addresses, its editor, what a run was refused, in pipelines, and in api-client.json.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Ajv from 'ajv/dist/2020.js';

const els = new Map(), el = (id) => els.get(id) || els.set(id, { id, innerHTML: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, focus() {}, querySelectorAll: () => [], querySelector: () => null, setAttribute() {}, append() {} }).get(id);
globalThis.document = { getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, body: el('body'), createElement: () => el('new'), documentElement: el('html') };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const asked = [];
globalThis.window = { addEventListener() {}, electronAPI: new Proxy({ netPlaces: async (q) => { asked.push(q); return { ok: true, places: { 'pay.example.com': [{ path: '/code/app.yml', file: 'app.yml', line: 4, name: 'pay.url' }], '10.0.0.9': [] } }; } }, { get: (t, k) => t[k] || (async () => ({ ok: true })) }) };

const { DB, S, addProject, normalizeDB, general } = await import('../renderer/app/store.js');
const { readAddress, addressProblem, addressText, covers, limitNew, lookIn, networkFor, placesOf, reachOf, triedText } = await import('../renderer/app/reach.js');
const { newTask, taskDef } = await import('../renderer/app/tasks.js');
const { newStep, newPipeline } = await import('../renderer/app/pipelines.js');
const { applyConfig, exportConfig, riskyChanges } = await import('../renderer/app/config.js');
const { reachActions, onReachField } = await import('../renderer/app/actions/reach.js');
const { reachHtml, reachShown, blockedHtml, runNetHtml } = await import('../renderer/app/views/reach.js');

let p;
beforeEach(() => {
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { theme: 'dark', zoom: 1 } }); normalizeDB(DB);
  p = addProject('Orders'); S.projectId = p.id; S.groups = []; S.page = 'request'; S.tasks.reach = null; S.tasks.id = null;
});
const net = { refused: [{ host: 'pay.example.com', port: 443, tries: 12, by: 'java 21, <b>Job' }, { host: '10.0.0.9', port: 8443, tries: 1, by: 'curl' }], passed: [{ ip: '10.0.0.40', port: 443, by: 'up.exe', at: 1e12 }], programs: [{ name: 'java 21, Job', how: 'java' }, { name: 'curl', how: 'proxy' }, { name: 'x.exe', how: 'watched' }], problem: '' };

test('an address is read as it is typed or pasted', () => {
  for (const [h, port, want] of [['https://Api.example.com/v1?x=1', '', 'api.example.com:443'], ['http://u:p@api.example.com:81/x', '', 'api.example.com:81'], ['api.example.com:8443', '', 'api.example.com:8443'], ['jdbc:postgresql://db.example.com:5432/orders', '', 'db.example.com:5432'],
    ['*.example.com', 'any', '*.example.com'], ['LOCALHOST', '8080', 'This computer:8080'], ['127.0.0.1', '', 'This computer'], ['2001:db8::1', '443', '[2001:db8::1]:443'], ['[2001:db8::1]:443', '', '[2001:db8::1]:443'], ['This computer', '', 'This computer']]) assert.equal(addressText(readAddress(h, port)), want, h);
  assert.equal(addressProblem(readAddress('10.0.0.1')), ''); for (const bad of ['', 'a b', 'a*b', '*']) assert.ok(addressProblem(readAddress(bad)), bad);
  assert.match(addressProblem(readAddress('x', '70000')), /port/);
});

test('only what uses the list is limited; what is new uses it once the list is set up', () => {
  const t = newTask(); assert.equal(taskDef(p, t).network, null); assert.equal(limitNew(p, newTask()).onlyListed, false);
  t.onlyListed = true; assert.deepEqual(taskDef(p, t).network, { allow: [{ host: 'local', port: '' }], stop: true });
  p.reach = reachOf(p); assert.equal(limitNew(p, newTask()).onlyListed, true); assert.equal(limitNew(p, newStep('script')).onlyListed, true); assert.ok(!('onlyListed' in limitNew(p, newStep('db'))));
  assert.ok(covers(p, 'localhost', 1)); assert.ok(!covers(p, 'x.example.com', 443)); p.reach.hosts.push({ host: '*.example.com', port: '443' }); assert.ok(covers(p, 'x.example.com', 443)); assert.ok(!covers(p, 'x.example.com', 80));
  assert.equal(networkFor(p, {}), null);
  assert.equal(lookIn({ codeFolder: '/code/' }, '/code/app'), '/code'); assert.equal(lookIn({ codeFolder: '/code' }, '/code2'), '/code2'); assert.equal(lookIn({ codeFolder: 'C:\\code' }, 'C:\\code\\a'), 'C:\\code'); assert.equal(lookIn({}, ''), '');
});

test('the editor: nothing changes before Save, and a wrong address can\'t be saved', async () => {
  const t = newTask({ name: 'Export', command: './run.sh' }), pl = newPipeline({ name: 'Nightly', steps: [newStep('script', { file: 'load.sh' }), newStep('db')] }); p.tasks.push(t); p.pipelines.push(pl); S.tasks.id = t.id;
  p.databases.push({ id: 'd', name: 'Test DB', host: 'db.example.com', port: '5432' });
  reachActions['reach-open'](); const d = S.tasks.reach; assert.ok(reachShown(p)); assert.deepEqual([...d.use], [t.id]);
  let html = reachHtml(p); for (const x of ['This computer', 'Nightly: load.sh', './run.sh', 'Add from my database', 'A tunnel or proxy']) assert.ok(html.includes(x), x);
  const field = (key, i, value, change) => onReachField({ id: `reach-${key}-${i}`, value, dataset: { reach: key, i: String(i) } }, change);
  reachActions['reach-add'](); field('host', 1, 'a b'); assert.match(el('reach-save').innerHTML, /disabled/);
  field('host', 1, 'https://sqs.example.com/x', true); assert.deepEqual(d.hosts[1], { host: 'sqs.example.com', port: '443', note: '' }); field('note', 1, 'Queue');
  onReachField({ id: `reach-use-${pl.steps[0].id}`, checked: true, dataset: { reachUse: pl.steps[0].id } }, true); onReachField({ id: 'reach-stop', value: '', dataset: {} }, true);
  assert.equal(p.reach, null); assert.equal(t.onlyListed, false);
  await new Promise((r) => { setTimeout(r, 5); }); reachActions['reach-save']();
  assert.deepEqual(p.reach, { hosts: [{ host: 'local', port: '', note: '' }, { host: 'sqs.example.com', port: '443', note: 'Queue' }], stop: false, newOn: true });
  assert.ok(t.onlyListed && pl.steps[0].onlyListed && !('onlyListed' in pl.steps[1])); assert.equal(S.tasks.reach, null);
  reachActions['reach-allow']({ host: '10.0.0.9', port: '8443' }); reachActions['reach-allow']({ host: '10.0.0.9', port: '8443' });
  assert.equal(p.reach.hosts.length, 3); assert.match(p.reach.hosts[2].note, /^Added from a blocked run, /);
});

test('what was refused, with the setting it comes from', async () => {
  placesOf('/code', 'pay.example.com'); placesOf('/code', '10.0.0.9'); await new Promise((r) => { setTimeout(r, 10); });
  assert.deepEqual(asked, [{ root: '/code', hosts: ['pay.example.com', '10.0.0.9'] }]);
  p.reach = reachOf(p); p.reach.hosts.push({ host: '10.0.0.9', port: '', note: '' });
  const html = runNetHtml(p, { steps: [{ id: 's', name: 'Export', state: 'failed', net }] }, () => '/code');
  for (const x of ['pay.example.com:443', 'pay.url', 'app.yml, line 4', 'Open setting', 'on the list now', 'Not found in the code folder', 'Export reached an address', 'Some data may already have been sent', '&lt;b&gt;Job', 'so the run was stopped']) assert.ok(html.includes(x), x);
  assert.equal(triedText(net), '2 addresses refused'); assert.equal(triedText({ refused: [1] }), '1 address refused'); assert.equal(triedText(null), '');
  assert.match(blockedHtml(p, newTask(), '/code'), /It can reach any address/); assert.match(blockedHtml(p, newTask({ onlyListed: true }), '/code'), /Start it, and/);
});

test('in api-client.json: there and back, and a looser limit is listed for review', () => {
  p.reach = { hosts: [{ host: 'local', port: '', note: '' }, { host: 'sqs.example.com', port: '443', note: 'Queue' }], stop: false, newOn: true };
  p.tasks.push(newTask({ name: 'Export', onlyListed: true }), newTask({ name: 'Free' })); p.pipelines.push(newPipeline({ name: 'Nightly', steps: [newStep('tests', { command: './mvnw test', onlyListed: true })] }));
  const { config } = exportConfig(p), schema = JSON.parse(fs.readFileSync(new URL('../docs/api-client.schema.json', import.meta.url))), valid = new Ajv({ strict: false }).compile(schema);
  assert.ok(valid(config), JSON.stringify(valid.errors));
  assert.deepEqual(config.project.reach, { addresses: [{ host: 'local' }, { host: 'sqs.example.com', port: 443, note: 'Queue' }], gotPast: 'report', newRuns: true });
  assert.deepEqual(config.tasks.map((t) => t.onlyListed), [true, undefined]); assert.equal(config.pipelines[0].steps[0].onlyListed, true);
  assert.deepEqual(riskyChanges(config, { project: p }).filter((x) => x.what !== 'Log'), []);
  const { project } = applyConfig(structuredClone(config), { project: null }), q = project || DB.projects.at(-1);
  assert.deepEqual(q.reach, p.reach); assert.deepEqual(q.tasks.map((t) => t.onlyListed).slice(0, 1), [true]); assert.equal(q.pipelines[0].steps[0].onlyListed, true);
  // A file that says nothing of it, such as a change by Claude, leaves the limit where it was.
  applyConfig({ version: 1, tasks: [{ name: 'Export', command: 'x' }, { name: 'New' }], pipelines: [{ name: 'Nightly', steps: [{ type: 'tests', command: './mvnw test' }, { type: 'script', file: 'a.sh' }] }] }, { project: p });
  assert.equal(p.tasks[0].onlyListed, true); assert.equal(p.tasks.at(-1).onlyListed, true); assert.deepEqual(p.pipelines[0].steps.map((s) => s.onlyListed), [true, true]);
  const risky = riskyChanges({ version: 1, project: { name: 'Orders', reach: { addresses: [{ host: '*.example.com' }], gotPast: 'stop' } }, tasks: [{ name: 'Export', onlyListed: false }] }, { project: p });
  assert.ok(risky.some((x) => x.field === 'what runs may reach' && x.after === '*.example.com')); assert.ok(risky.some((x) => x.name === 'Export' && x.field === 'can reach any address' && x.after === 'true'));
  assert.ok(general());
});
