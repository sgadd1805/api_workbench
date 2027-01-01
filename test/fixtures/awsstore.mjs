// S3 and SQS for the stand-in in aws.mjs, with made-up answers in AWS's own form. S3 has the bucket in the path, as with LocalStack.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const xmlOf = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const urlOf = (s) => encodeURIComponent(s).replace(/%2F/g, '/').replace(/%20/g, '+');

export function s3() {
  const at = '2026-03-02T02:13:00.000Z', big = Buffer.alloc(2_500_000, 'x,1\n'), files = new Map(Object.entries({
    'orders/day 1+2.csv': 'id;total\n1;48.20\n2;"a;b"\n', 'orders/archive/old.csv': 'id\n1\n', 'orders/é&<x>.json': '{"a":1}', 'orders/big.csv': big, 'orders/packed.csv.gz': zlib.gzipSync('id,total\n1,2\n'),
    'orders/bomb.gz': zlib.gzipSync(Buffer.alloc(30_000_000, 'a')), 'orders/photo.png': Buffer.from([0x89, 0x50, 0, 0, 1]), 'orders/empty.txt': '', 'orders/cold.csv': 'x', 'orders/': '', 'readme.txt': 'hello' }).map(([k, v]) => [k, Buffer.from(v)]));
  const err = (status, code, extra = '', headers = {}) => ({ status, headers, body: `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code} was said</Message>${extra}</Error>` });
  const contents = (k) => `<Contents><Key>${xmlOf(urlOf(k))}</Key><LastModified>${at}</LastModified><ETag>&quot;x&quot;</ETag><Size>${files.get(k).length}</Size><StorageClass>${k.includes('cold') ? 'GLACIER' : 'STANDARD'}</StorageClass></Contents>`;
  return function answer(req, region) {
    const u = new URL(req.url, 'http://x'), q = u.searchParams, [, bucket, ...rest] = u.pathname.split('/'), key = decodeURIComponent(rest.join('/'));
    if (!bucket) return { status: 200, body: `<ListAllMyBucketsResult><Owner><ID>o</ID></Owner><Buckets><Bucket><Name>shop-exports</Name><BucketRegion>eu-west-1</BucketRegion></Bucket><Bucket><Name>shop-logs</Name><BucketRegion>eu-central-1</BucketRegion></Bucket></Buckets>${q.get('continuation-token') ? '' : '<ContinuationToken>more==</ContinuationToken>'}</ListAllMyBucketsResult>` };
    if (bucket === 'shop-far' && region !== 'us-east-2') return err(301, 'PermanentRedirect', '<Endpoint>evil.example</Endpoint>', { 'x-amz-bucket-region': 'us-east-2', location: 'http://evil.example/' });
    if (bucket === 'shop-evil') return err(301, 'PermanentRedirect', '', { 'x-amz-bucket-region': 'evil.example/' });
    if (!['shop-exports', 'shop-far'].includes(bucket)) return err(404, 'NoSuchBucket');
    if (q.get('list-type') === '2') {
      const p = q.get('prefix') || '', all = [...files.keys()].filter((k) => k.startsWith(p)).sort(), dirs = [...new Set(all.filter((k) => k.slice(p.length).includes('/')).map((k) => p + k.slice(p.length).split('/')[0] + '/'))], own = all.filter((k) => !k.slice(p.length).includes('/')), n = +q.get('continuation-token') || 0;
      return { status: 200, body: `<ListBucketResult><Name>${bucket}</Name><Prefix>${xmlOf(urlOf(p))}</Prefix>${own.slice(n, n + 5).map(contents).join('')}${n ? '' : dirs.map((d) => `<CommonPrefixes><Prefix>${xmlOf(urlOf(d))}</Prefix></CommonPrefixes>`).join('')}${own.length > n + 5 ? `<NextContinuationToken>${n + 5}</NextContinuationToken>` : ''}</ListBucketResult>` };
    }
    const f = files.get(key); if (!f) return err(404, 'NoSuchKey'); if (key.includes('cold')) return err(403, 'InvalidObjectState');
    const m = /^bytes=0-(\d+)$/.exec(req.headers.range || ''), headers = { 'content-type': key.includes('.csv') ? 'text/csv' : 'application/octet-stream', 'last-modified': new Date(at).toUTCString(), ...(key.endsWith('.csv.gz') && { 'content-encoding': 'gzip' }) };
    if (!m) return { status: 200, headers, body: f }; if (!f.length) return err(416, 'InvalidRange');
    const part = f.subarray(0, +m[1] + 1); return { status: 206, headers: { ...headers, 'content-range': `bytes 0-${part.length - 1}/${f.length}` }, body: part };
  };
}

export function sqs(state) {
  const base = 'https://sqs.eu-west-1.amazonaws.com/123456789012/', arn = (n) => `arn:aws:sqs:eu-west-1:123456789012:${n}`, no = (code) => ({ status: 400, o: { __type: `com.amazonaws.sqs#${code}`, message: `${code} was said` } });
  const queues = { orders: { ApproximateNumberOfMessages: '128', ApproximateNumberOfMessagesNotVisible: '3', VisibilityTimeout: '300', MessageRetentionPeriod: '345600', RedrivePolicy: JSON.stringify({ deadLetterTargetArn: arn('orders-dlq'), maxReceiveCount: '3' }), Policy: 'x' }, 'orders-dlq': { ApproximateNumberOfMessages: '12', MessageRetentionPeriod: '1209600' }, 'plain.fifo': { FifoQueue: 'true', ApproximateNumberOfMessages: '1' },
    // gets failed messages, and sends its own on
    middle: { ApproximateNumberOfMessages: '1', RedrivePolicy: JSON.stringify({ deadLetterTargetArn: arn('orders-dlq'), maxReceiveCount: 2 }) } };
  const taken = new Map(Array.from({ length: 12 }, (_x, i) => [`m${i}`, { times: 3, until: 0 }]));
  state.taken = taken;
  return function answer(op, a) {
    const q = queues[String(a.QueueUrl || '').split('/').at(-1)]; if (a.QueueUrl && !q) return no('QueueDoesNotExist');
    switch (op) {
      case 'ListQueues': { const all = Object.keys(queues).filter((n) => n.startsWith(a.QueueNamePrefix || '')); return { status: 200, o: all.length ? { QueueUrls: all.map((n) => base + n) } : {} }; }
      case 'GetQueueUrl': return queues[a.QueueName] ? { status: 200, o: { QueueUrl: base + a.QueueName } } : no('QueueDoesNotExist');
      case 'GetQueueAttributes': return { status: 200, o: { Attributes: q } };
      case 'ListDeadLetterSourceQueues': return { status: 200, o: { queueUrls: { [`${base}orders-dlq`]: [`${base}orders`, `${base}middle`], [`${base}middle`]: [`${base}orders`] }[a.QueueUrl] || [] } };
      case 'ReceiveMessage': {
        const free = [...taken].filter(([, m]) => m.until <= Date.now()).slice(0, a.MaxNumberOfMessages); for (const [, m] of free) { m.times++; m.until = Date.now() + a.VisibilityTimeout * 1000; }
        return { status: 200, o: free.length ? { Messages: free.map(([id, m]) => ({ MessageId: id, ReceiptHandle: 'handle-secret', Body: `{"order":${id.slice(1)}}`, MD5OfBody: 'x', Attributes: { SentTimestamp: String(1_772_000_000_000 + +id.slice(1)), ApproximateReceiveCount: String(m.times), ApproximateFirstReceiveTimestamp: '1772000001000', DeadLetterQueueSourceArn: arn('orders') }, MessageAttributes: { traceId: { DataType: 'String', StringValue: 't1' }, raw: { DataType: 'Binary', BinaryValue: 'AA==' } } })) } : {} };
      }
      default: return no('InvalidAction');
    }
  };
}
export const metrics = (body) => {
  const a = new URLSearchParams(body), points = a.get('Dimensions.member.1.Value') === 'orders' ? [['2026-03-02T10:01:00Z', '8100.0'], ['2026-03-02T10:03:00Z', '8220.0'], ['2026-03-02T10:02:00Z', '8160.0']] : [];
  return `<GetMetricStatisticsResponse><GetMetricStatisticsResult><Datapoints>${points.map(([t, v]) => `<member><Timestamp>${t}</Timestamp><Maximum>${v}</Maximum><Unit>Seconds</Unit></member>`).join('')}</Datapoints><Label>${a.get('MetricName')}</Label></GetMetricStatisticsResult></GetMetricStatisticsResponse>`;
};
// The query as it is signed: names in order
export const queryOf = (url) => { const i = url.indexOf('?'); return i < 0 ? '' : url.slice(i + 1).split('&').sort().join('&'); };
export const hashOf = (body) => crypto.createHash('sha256').update(body).digest('hex');
