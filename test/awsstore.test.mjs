// S3 files and SQS queues: main/awsstore.js against the stand-in of fixtures/aws.mjs, which checks signatures, and what the pages make of the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startAws, PASTED } from './fixtures/aws.mjs';

const noop = () => {};
globalThis.window = { electronAPI: { storageSet: noop } };
const { DB, addProject, general, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig, exportConfig } = await import('../renderer/app/config.js');
const { awsState, newFolder, newQueueView, placeOf, linkS3, fileRows, prettyText, lastedText, messagesText } = await import('../renderer/app/aws.js');
const { s3PageHtml } = await import('../renderer/app/views/s3.js');
const { sqsPageHtml } = await import('../renderer/app/views/sqs.js');
const require = createRequire(import.meta.url), { createAws, sign } = require('../main/aws.js'), { s3Url, textOf } = require('../main/awsstore.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awsstore-')), at = { project: 'p1', source: 'pasted', region: 'eu-west-1' }, inS3 = { ...at, bucket: 'shop-exports' };
let cloud, ask;
before(async () => { cloud = await startAws(); ask = createAws({ env: { AWS_CONFIG_FILE: path.join(root, 'none'), AWS_SHARED_CREDENTIALS_FILE: path.join(root, 'none'), AWS_ENDPOINT_URL: cloud.url }, wait: async () => {} }); await ask('signIn', { ...at, text: PASTED }); });
after(async () => { await cloud.stop(); fs.rmSync(root, { recursive: true, force: true }); });
const targets = () => cloud.calls.map((c) => c.target.replace('AmazonSQS.', ''));

test('S3 requests are signed as in the AWS documentation\'s example, and go to the bucket\'s own address', () => {
  const h = sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, service: 's3', region: 'us-east-1', creds: { key: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, now: new Date('2013-05-24T00:00:00Z') });
  assert.match(h.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  const endpoint = (s, r, other) => other || `https://${s}.${r}.amazonaws.com`, url = (x) => s3Url({ region: 'eu-west-1', endpoint, ...x });
  assert.equal(url({ bucket: 'shop', key: 'a b/c+d\'é.csv' }), 'https://shop.s3.eu-west-1.amazonaws.com/a%20b/c%2Bd%27%C3%A9.csv');
  assert.equal(url({ bucket: 'shop.old', query: { prefix: 'a/', next: '' } }), 'https://s3.eu-west-1.amazonaws.com/shop.old/?prefix=a%2F');
  assert.equal(url({ bucket: 'shop', other: 'http://localhost:4566' }), 'http://localhost:4566/shop/');
});

test('buckets, and a folder with names that need care', async () => {
  const b = await ask('s3Buckets', at); assert.deepEqual([b.buckets, b.next], [[{ name: 'shop-exports', region: 'eu-west-1' }, { name: 'shop-logs', region: 'eu-central-1' }], 'more==']);
  assert.equal((await ask('s3Buckets', { ...at, next: b.next })).next, '');
  const top = await ask('s3List', inS3); assert.deepEqual([top.folders, top.files.map((f) => f.key)], [['orders/'], ['readme.txt']]);
  const one = await ask('s3List', { ...inS3, prefix: 'orders/', next: null }), two = await ask('s3List', { ...inS3, prefix: 'orders/', next: one.next }), keys = [...one.files, ...two.files].map((f) => f.key);
  assert.deepEqual([one.folders, two.next], [['orders/archive/'], '']); assert.ok(keys.includes('orders/day 1+2.csv') && keys.includes('orders/é&<x>.json') && !keys.includes('orders/'), keys.join());
  assert.deepEqual(one.files.find((f) => f.key.includes('cold')), { key: 'orders/cold.csv', size: 1, changed: Date.parse('2026-03-02T02:13:00Z'), storage: 'GLACIER' });
  assert.deepEqual((await ask('s3List', { ...inS3, prefix: 'orders/da' })).files.map((f) => f.key), ['orders/day 1+2.csv']);
});

test('the start of a file: text, gzipped, large, empty, or not text', async () => {
  const read = (key) => ask('s3File', { ...inS3, key });
  const csv = await read('orders/day 1+2.csv'); assert.deepEqual([csv.text, csv.size, csv.type, csv.cut], ['id;total\n1;48.20\n2;"a;b"\n', 25, 'text/csv', false]);
  assert.equal((await read('orders/é&<x>.json')).text, '{"a":1}');
  const big = await read('orders/big.csv'); assert.deepEqual([big.text.length, big.size, big.cut], [1_000_000, 2_500_000, true]);
  const packed = await read('orders/packed.csv.gz'); assert.deepEqual([packed.text, packed.zip, packed.cut], ['id,total\n1,2\n', true, false]);
  const bomb = await read('orders/bomb.gz'); assert.deepEqual([bomb.text.length, bomb.cut], [1_000_000, true]);
  assert.equal((await read('orders/photo.png')).text, null); assert.equal((await read('orders/empty.txt')).text, '');
  await assert.rejects(read('orders/cold.csv'), /archive storage/); await assert.rejects(read('orders/none'), /no longer there/); await assert.rejects(read('a/../b'), /can't be read here/);
  assert.equal(textOf(Buffer.from('a\nb€').subarray(0, -1), true), 'a\n'); assert.equal(textOf(Buffer.from([0xff, 0xfe, 0x61, 0]), false), 'a'); assert.equal(textOf(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0xe9, 0xe9, 0xe9, 0xe9]), false), 'cafééééé');
});

test('a bucket elsewhere is asked where it is; its answer is never an address to go to', async () => {
  assert.equal((await ask('s3File', { ...at, bucket: 'shop-far', key: 'readme.txt' })).text, 'hello');
  const n = cloud.calls.length; await ask('s3List', { ...at, bucket: 'shop-far' }); assert.equal(cloud.calls.length, n + 1); // it is remembered
  await assert.rejects(ask('s3List', { ...at, bucket: 'shop-evil' }), /not a region/);
  await assert.rejects(ask('s3List', { ...at, bucket: 'nobody' }), /no bucket nobody/); for (const bucket of ['a/b', 'x@evil.example', '..', '']) await assert.rejects(ask('s3List', { ...at, bucket }), /bucket/);
  cloud.state.denied.add('s3'); await assert.rejects(ask('s3Buckets', at), /needs s3:ListAllMyBuckets/); await assert.rejects(ask('s3List', inS3), /needs s3:ListBucket\./); cloud.state.denied.clear();
});

test('a download is whole or not there', async () => {
  const to = path.join(root, 'big.csv'); assert.deepEqual(await ask('s3Save', { ...inS3, key: 'orders/big.csv', to, id: 'd1' }), { filePath: to });
  assert.equal(fs.statSync(to).size, 2_500_000); assert.deepEqual(await ask('s3Progress', { id: 'd1' }), { over: true });
  const gz = path.join(root, 'packed.csv.gz'); await ask('s3Save', { ...inS3, key: 'orders/packed.csv.gz', to: gz, id: 'd2' }); assert.equal(fs.readFileSync(gz)[0], 0x1f); // as it is stored
  fs.writeFileSync(to, 'mine'); await assert.rejects(ask('s3Save', { ...inS3, key: 'orders/none', to, id: 'd3' }), /no longer there/);
  const going = ask('s3Save', { ...inS3, key: 'orders/big.csv', to, id: 'd4' }); await ask('s3Stop', { id: 'd4' }); assert.deepEqual(await going, { stopped: true });
  assert.equal(fs.readFileSync(to, 'utf8'), 'mine'); assert.deepEqual(fs.readdirSync(root).filter((f) => f.endsWith('.part')), []);
  assert.ok(cloud.calls.filter((c) => c.path !== '/' && c.path.startsWith('/shop')).every((c) => c.method === 'GET'));
});

test('queues with their numbers, and one queue', async () => {
  const r = await ask('sqsQueues', at); assert.deepEqual(r.queues[0], { url: 'https://sqs.eu-west-1.amazonaws.com/123456789012/orders', name: 'orders', waiting: 128, working: 3, failedTo: 'orders-dlq' });
  assert.deepEqual((await ask('sqsQueues', { ...at, find: 'pl' })).queues.map((q) => q.name), ['plain.fifo']); assert.deepEqual((await ask('sqsQueues', { ...at, find: 'zz' })).queues, []);
  const { item } = await ask('sqsQueue', { ...at, queue: 'orders' }); assert.deepEqual([item.waiting, item.working, item.hide, item.keep, item.failedTo.after, item.canLook, 'Policy' in item], [128, 3, 300, 345600, 3, false, false]);
  const dlq = (await ask('sqsQueue', { ...at, queue: item.failedTo.arn })).item; assert.deepEqual([dlq.name, dlq.sources.map((s) => s.name), dlq.canLook], ['orders-dlq', ['orders', 'middle'], true]);
  assert.deepEqual([(await ask('sqsAge', { ...at, queue: 'orders' })).seconds, (await ask('sqsAge', { ...at, queue: 'orders-dlq' })).seconds], [8220, null]);
  await assert.rejects(ask('sqsQueue', { ...at, queue: 'none' }), /no queue none in eu-west-1/); await assert.rejects(ask('sqsQueue', { ...at, queue: 'a b' }), /not a queue's name/);
  cloud.state.denied.add('GetQueueAttributes'); const some = await ask('sqsQueues', at); assert.equal(some.queues.length, 4); assert.match(some.problem, /needs sqs:GetQueueAttributes/); cloud.state.denied.clear();
});

test('messages are received from dead-letter queues only, each once', async () => {
  const before = cloud.calls.length;
  for (const queue of ['orders', 'plain.fifo', 'middle']) await assert.rejects(ask('sqsLook', { ...at, queue }), /dead-letter queue/);
  cloud.state.denied.add('ListDeadLetterSourceQueues'); await assert.rejects(ask('sqsLook', { ...at, queue: 'orders-dlq' }), /only shown for dead-letter/); cloud.state.denied.clear();
  assert.ok(!targets().includes('ReceiveMessage') && cloud.calls.length > before);
  const r = await ask('sqsLook', { ...at, queue: 'orders-dlq' }); assert.deepEqual([r.messages.length, r.about, r.messages[0].id, r.messages[0].times, r.messages[0].from], [12, 12, 'm11', 4, 'orders']);
  assert.deepEqual(r.messages[0].attributes, [['traceId', 't1'], ['raw', '(Binary)']]); assert.ok(!JSON.stringify(r).includes('handle-secret'));
  assert.ok([...cloud.state.taken.values()].every((m) => m.times === 4)); // no message twice in one look
  assert.ok(cloud.calls.filter((c) => c.target.endsWith('ReceiveMessage')).every((c) => JSON.parse(c.body).VisibilityTimeout === 15));
  assert.deepEqual([...new Set(targets())].filter((t) => !/^(|Get\w+|List\w+|ReceiveMessage)$/.test(t)), []);
});

test('addresses, tables and times', () => {
  assert.deepEqual(['s3://b-1/a/b.csv', 'shop', 's3a://shop/a/', 'https://x', ''].map(placeOf), [{ bucket: 'b-1', key: 'a/b.csv' }, { bucket: 'shop', prefix: '' }, { bucket: 'shop', prefix: 'a/' }, null, null]);
  assert.equal(linkS3('--in s3://shop/a&amp;b.csv, --x').match(/data-id="([^"]+)"/)[1], 's3://shop/a&amp;b.csv'); assert.equal(linkS3('s3://shop/a&quot; onclick').match(/data-id="([^"]*)"/)[1], 's3://shop/a'); assert.equal(linkS3('no address'), 'no address');
  assert.deepEqual(fileRows('a.csv', 'id;total\n1;"a;b"\n'), [['id', 'total'], ['1', 'a;b']]); assert.deepEqual(fileRows('a.tsv.gz', 'a\tb\n'), [['a', 'b']]); assert.equal(fileRows('a.txt', 'a,b'), null);
  assert.equal(prettyText('not json'), 'not json'); assert.equal(prettyText('{"a":1}'), '{\n  "a": 1\n}'); assert.equal(prettyText('{"id":12345678901234567890,"total":48.20,"s":"a,{\\"b","l":[],"o":[{}, true]}'), '{\n  "id": 12345678901234567890,\n  "total": 48.20,\n  "s": "a,{\\"b",\n  "l": [],\n  "o": [\n    {},\n    true\n  ]\n}');
  assert.deepEqual([45, 300, 8040, 345600, 75600].map(lastedText), ['45 s', '5 min', '2 h 14 min', '4 days', '21 h']);
  assert.deepEqual(JSON.parse(messagesText([{ id: 'x', sent: 0, first: 0, times: 2, group: '', from: 'orders', attributes: [['a', 'b']], body: 'hi' }])), [{ id: 'x', sent: null, firstReceived: null, received: 2, from: 'orders', attributes: { a: 'b' }, body: 'hi' }]);
});

test('the pages draw what was read, with nothing of it as markup', () => {
  DB.projects = []; delete DB.general; normalizeDB(DB); const st = awsState(general().id), evil = '<img src=x onerror=1>';
  st.me = { ready: true, who: null, region: 'eu-west-1' };
  st.s3.buckets = [{ name: 'shop', region: evil }]; st.s3.open = { ...newFolder('shop', `${evil}/`), folders: [`${evil}/${evil}/`], files: [{ key: `${evil}/${evil}.csv`, size: 5, changed: 1, storage: 'STANDARD' }], file: { key: `${evil}.csv`, size: 5, text: `${evil},b\n1,${evil}\n`, type: evil, read: true } };
  assert.ok(!s3PageHtml().includes('<img')); assert.match(s3PageHtml(), /<table>/); st.s3.open.plain = true; assert.ok(!s3PageHtml().includes('<img'));
  const item = { url: `https://x/${evil}`, name: evil, waiting: 4, working: 0, delayed: 0, hide: 30, keep: 60, delay: 0, failedTo: null, sources: [{ url: evil, name: evil }], canLook: true };
  st.sqs.queues = [{ url: evil, name: evil, waiting: 4, working: 1, failedTo: evil }]; st.sqs.open = { ...newQueueView(evil), item, messages: [{ id: 'm', body: evil, sent: 1, first: 1, times: 1, group: evil, from: evil, attributes: [[evil, evil]] }], message: 'm' };
  const html = sqsPageHtml(); assert.ok(!html.includes('<img')); assert.match(html, /data-action="sqs-look"/);
  Object.assign(item, { canLook: false, failedTo: { arn: 'a', name: 'dlq', after: 3 } }); assert.doesNotMatch(sqsPageHtml(), /data-action="sqs-look"/); assert.match(sqsPageHtml(), /one of a message's 3 tries/);
});

test('kept folders and queues go with the project\'s config', () => {
  DB.projects = []; const p = addProject('Orders'); applyConfig({ project: { aws: { s3Places: ['s3://shop/orders', 'shop/orders/'], sqsQueues: ['orders', 'orders'] } } }, { project: p });
  assert.deepEqual([p.aws.s3Places, p.aws.sqsQueues], [['shop/orders/'], ['orders']]); assert.deepEqual(exportConfig(p).config.project.aws, { s3Places: ['shop/orders/'], sqsQueues: ['orders'] });
});
