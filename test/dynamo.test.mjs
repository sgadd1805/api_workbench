// DynamoDB: main/dynamo.js against the stand-in of fixtures/aws.mjs, and what the page makes of the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startAws, PASTED } from './fixtures/aws.mjs';

globalThis.window = { electronAPI: { storageSet: () => {} } };
const { DB, addProject, general, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { awsState } = await import('../renderer/app/aws.js');
const { cellText, columnsOf, howFor, itemText, itemsText, newTable, searchOf } = await import('../renderer/app/dynamo.js');
const { dynamoPageHtml } = await import('../renderer/app/views/dynamo.js');
const require = createRequire(import.meta.url), { createAws, CALLS } = require('../main/aws.js'), { conditionOf } = require('../main/dynamo.js');

const at = { project: 'p1', source: 'pasted', region: 'eu-west-1' }, orders = { ...at, table: 'shop-orders' }, mine = [{ name: 'customerId', type: 'S', value: 'C-2201' }];
let cloud, ask;
before(async () => { cloud = await startAws(); ask = createAws({ env: { AWS_CONFIG_FILE: '/none', AWS_SHARED_CREDENTIALS_FILE: '/none', AWS_ENDPOINT_URL: cloud.url }, wait: async () => {} }); await ask('signIn', { ...at, text: PASTED }); });
after(() => cloud.stop());
const sent = () => cloud.calls.filter((c) => c.target.startsWith('DynamoDB_')).map((c) => ({ op: c.target.split('.')[1], ...JSON.parse(c.body) }));

test('tables, all of their names, and one table', async () => {
  const r = await ask('ddbTables', at); assert.deepEqual([r.tables.length, r.tables[0], r.next], [103, 'shop-job-runs', '']);
  const { item } = await ask('ddbTable', orders);
  assert.deepEqual([item.items, item.hash, item.range], [120, [{ name: 'customerId', type: 'S' }], [{ name: 'orderKey', type: 'S' }]]); assert.deepEqual(item.indexes, [{ name: 'by-status', hash: [{ name: 'status', type: 'S' }], range: [{ name: 'orderKey', type: 'S' }], part: true, ready: true }]);
  await assert.rejects(ask('ddbTable', { ...at, table: 'none' }), /no table none in eu-west-1/); await assert.rejects(ask('ddbTable', { ...at, table: 'a/b c' }), /not a table's name/);
  cloud.state.denied.add('ListTables'); await assert.rejects(ask('ddbTables', at), /needs dynamodb:ListTables/); cloud.state.denied.clear();
});

test('items by key: pages of 50, in both orders, by a part of the sort key, in an index', async () => {
  const one = await ask('ddbFind', { ...orders, keys: mine }), two = await ask('ddbFind', { ...orders, keys: mine, next: one.next }), three = await ask('ddbFind', { ...orders, keys: mine, next: two.next });
  assert.deepEqual([one.items.length, two.items.length, three.items.length, three.next, one.units], [50, 50, 10, null, 0.5]); assert.equal(new Set([...one.items, ...two.items, ...three.items].map((i) => i.orderKey.S)).size, 110);
  const by = async (how, value, to, more = {}) => (await ask('ddbFind', { ...orders, keys: mine, sort: { name: 'orderKey', type: 'S', how, value, to }, ...more })).items.map((i) => i.orderKey.S);
  assert.equal((await by('begins', '2026-03')).length, 10); assert.equal((await by('between', '2026-03', '2026-05')).length, 20); assert.equal((await by('is', '2026-03-10#100420')).length, 1); assert.equal((await by('before', '2026-02')).length, 10);
  assert.equal((await by('from', '2026-01', '', { last: true }))[0], '2026-11-19#100509');
  assert.equal((await ask('ddbFind', { ...orders, index: 'by-status', keys: [{ name: 'status', type: 'S', value: 'PAID' }] })).items.length, 40);
  await assert.rejects(ask('ddbFind', { ...orders, index: 'by-none', keys: mine }), /no index by-none/);
  await assert.rejects(ask('ddbFind', { ...orders, keys: [] }), /Fill in the key/); await assert.rejects(ask('ddbFind', { ...orders, keys: [{ name: 'customerId', type: 'S', value: '' }] }), /Fill in the value of customerId/); await assert.rejects(by('between', 'a', ''), /Fill in the value of orderKey/);
  assert.equal((await ask('ddbFind', { ...at, table: 'shop-job-runs', keys: [{ name: 'job', type: 'N', value: ' 10 ' }] })).items[0].job.N, '10'); await assert.rejects(ask('ddbFind', { ...at, table: 'shop-job-runs', keys: [{ name: 'job', type: 'N', value: 'ten' }] }), /job is a number/);
});

test('a name or value never becomes part of the condition', () => {
  const c = conditionOf([{ name: 'a = :x OR b', type: 'S', value: ') OR (1' }], { name: 's', type: 'S', how: 'is', value: ':k0' });
  assert.equal(c.KeyConditionExpression, '#k0 = :k0 AND #s = :s'); assert.deepEqual(c.ExpressionAttributeValues, { ':k0': { S: ') OR (1' }, ':s': { S: ':k0' } });
  assert.throws(() => conditionOf(mine, { name: 's', type: 'S', how: '= :s OR', value: 'x' }), /how to compare/); assert.throws(() => conditionOf(mine, { name: 's', type: 'N', how: 'begins', value: '1' }), /Only text/);
});

test('a table is never read whole, a busy one isn\'t asked again, and nothing is written', async () => {
  const few = await ask('ddbFew', { ...orders, next: { customerId: { S: 'x' } } }); assert.deepEqual([few.items.length, few.next, few.more], [25, null, true]);
  const scans = sent().filter((c) => c.op === 'Scan'); assert.ok(scans.length && scans.every((c) => c.Limit === 25 && !c.ExclusiveStartKey)); assert.ok(sent().filter((c) => c.op === 'Query').every((c) => c.Limit === 50));
  const n = sent().length; cloud.state.full = true; await assert.rejects(ask('ddbFind', { ...orders, keys: mine }), /as much as it can take/); cloud.state.full = false; assert.equal(sent().length, n + 1);
  assert.deepEqual(Object.keys(CALLS).filter((c) => CALLS[c].service === 'dynamodb'), ['ListTables', 'DescribeTable', 'Query', 'Scan']);
});

test('items as JSON and cells, numbers as they were written', async () => {
  const { items: [run] } = await ask('ddbFew', { ...at, table: 'shop-job-runs' });
  assert.equal(itemText(run, ['job']), '{\n  "job": 1,\n  "big": 12345678901234567890123456789012345678,\n  "tags": [\n    "a",\n    "b"\n  ],\n  "raw": "AAEC",\n  "gone": null,\n  "ok": true\n}');
  assert.deepEqual(['big', 'tags', 'raw', 'gone', 'ok', 'none'].map((k) => cellText(run[k])), ['12345678901234567890123456789012345678', '[2 items]', '(3 bytes)', 'null', 'true', '']); assert.equal(cellText({ M: { a: { S: '' } } }), '{1 field}');
  assert.equal(itemText({ total: { N: '48.20' }, 'a"b': { M: {} }, l: { L: [] } }), '{\n  "total": 48.20,\n  "a\\"b": {},\n  "l": []\n}'); assert.deepEqual(JSON.parse(itemsText([run, run], ['job'])).map((x) => x.tags), [['a', 'b'], ['a', 'b']]);
  assert.deepEqual(columnsOf([{ b: 1, k: 1 }, { c: 1 }], ['k']), ['k', 'b', 'c']); assert.ok(!howFor('N').some(([v]) => v === 'begins'));
});

test('the page draws what was read, with nothing of it as markup, and searches for what is typed', async () => {
  DB.projects = []; delete DB.general; normalizeDB(DB); const st = awsState(general().id), evil = '<img src=x onerror=1>'; st.me = { ready: true, who: null, region: 'eu-west-1' };
  st.ddb.tables = [evil]; const o = st.ddb.open = newTable(evil), k = { name: evil, type: 'S' }; assert.ok(!dynamoPageHtml().includes('<img'));
  o.item = { name: evil, status: 'ACTIVE', items: 2, bytes: 5, hash: [k], range: [{ ...k, name: `${evil}2` }], indexes: [{ name: evil, hash: [k], range: [], part: true, ready: false }] };
  assert.ok(!dynamoPageHtml().includes('<img')); assert.match(dynamoPageHtml(), /never reads a whole table/);
  Object.assign(o, { how: 'between', values: { [evil]: evil }, sort: evil, to: evil, columns: [evil], list: [{ [evil]: { S: evil }, x: { M: { [evil]: { S: evil } } } }], picked: 0, findError: evil, next: {} }); o.asked = searchOf(o);
  assert.deepEqual([o.asked.keys[0].value, o.asked.sort.how, o.asked.sort.to], [evil, 'between', evil]); assert.ok(!dynamoPageHtml().includes('<img')); o.types = true; assert.ok(!dynamoPageHtml().includes('<img')); assert.match(dynamoPageHtml(), /data-action="ddb-more"/);
});

test('kept tables go with the project\'s config', () => {
  DB.projects = []; const p = addProject('Orders'); applyConfig({ project: { aws: { dynamoTables: ['shop-orders', 'shop-orders'] } } }, { project: p });
  assert.deepEqual(p.aws.dynamoTables, ['shop-orders']); assert.deepEqual(exportConfig(p).config.project.aws, { dynamoTables: ['shop-orders'] });
});
