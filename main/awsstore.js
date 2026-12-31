'use strict';
// S3 files and SQS queues, for main/aws.js, which signs in, asks and says what went wrong. Its CALLS lists every request there is.
//
// S3: listing and reading only. SQS: numbers and settings are only read, but AWS has no way to look at a message without receiving it: that adds
// one to its receive count, and a queue with a redrive policy moves a message that was received too often. So sqsLook receives from
// dead-letter queues alone, where nothing follows from the count, hides what it got for HIDE seconds, and is only asked for by a click.
// Must not require Electron at load time.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { enc } = require('./awssign');

const START = 1_000_000;                    // bytes of a file that are read to show it
const HIDE = 15, LOOK_FOR = 10_000, MOST = 100, MOST_CHARS = 20e6; // seconds; ms, messages and characters of one look
const AT_ONCE = 8;                          // queues whose numbers are asked for at the same time

const fail = (message, more = {}) => Object.assign(new Error(message), more);
const text = (v, most = 2048) => { const s = String(v ?? '').trim(); return /^(undefined|null)$/.test(s) ? '' : s.slice(0, most); };

// ---- S3's XML
const unescaped = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_m, hex, dec, name) => (name ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : +dec)));
const tag = (xml, name) => { const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml); return m ? unescaped(m[1]) : ''; };
const parts = (xml, name) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);
// With encoding-type=url a space is a +
const keyOf = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };

// The bucket becomes part of the address the request goes to.
function bucketOf(name) {
  const b = text(name, 300); if (!b) throw fail('Choose a bucket');
  if (!/^\w[\w.-]{1,253}\w$/.test(b)) throw fail(`${b.slice(0, 60)} is not a bucket's name`);
  return b;
}
// A web address can't hold these, so another file would be read.
function keyFor(key) {
  const k = String(key ?? ''); if (!k) throw fail('Choose a file');
  if (k.split('/').some((x) => x === '.' || x === '..')) throw fail('This file has . or .. as a part of its name, which can\'t be read here');
  return k;
}
// other: a stand-in's address (LocalStack), which has the bucket in its path. So do names with a dot, which a certificate doesn't cover.
function s3Url({ region, bucket, key = '', query = {}, other, endpoint }) {
  const host = endpoint('s3', region, other), inHost = bucket && !other && /^[a-z0-9-]+$/.test(bucket), q = Object.entries(query).filter(([, v]) => v !== '').map(([k, v]) => `${enc(k)}=${enc(String(v))}`).join('&');
  return `${inHost ? host.replace('://', `://${bucket}.`) : host}/${bucket && !inHost ? `${bucket}/` : ''}${key.split('/').map(enc).join('/')}${q ? `?${q}` : ''}`;
}

// The start of a gzipped file, unpacked as far as it goes, and no further than most bytes.
const unzipped = (buf, most) => new Promise((resolve) => {
  const z = zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH }), out = []; let n = 0, over = false;
  const done = () => { if (over) return; over = true; resolve({ body: Buffer.concat(out).subarray(0, most), more: n > most }); z.destroy(); };
  z.on('data', (d) => { out.push(d); n += d.length; if (n > most) done(); }); z.on('end', done); z.on('error', done); z.end(buf);
});
// → the text, or null when it isn't one. cut: the last line isn't whole.
function textOf(buf, cut) {
  const wide = buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : '';
  if (!wide && buf.includes(0)) return null;
  let s = new TextDecoder(wide || 'utf-8').decode(buf);
  if (!wide && (s.match(/\ufffd/g) || []).length > 3 + s.length / 100) s = new TextDecoder('windows-1252').decode(buf); // an older export
  if (cut) { const end = s.lastIndexOf('\n'); s = end > 0 ? s.slice(0, end + 1) : s.replace(/\ufffd+$/, ''); }
  return s;
}

// ---- SQS
const nameOf = (urlOrArn) => String(urlOrArn || '').split(/[/:]/).at(-1);
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
function queueOf(url, a) {
  const redrive = json(a.RedrivePolicy || ''), n = (k) => +a[k] || 0;
  return { url, name: nameOf(url), fifo: a.FifoQueue === 'true' || url.endsWith('.fifo'), waiting: n('ApproximateNumberOfMessages'), working: n('ApproximateNumberOfMessagesNotVisible'), delayed: n('ApproximateNumberOfMessagesDelayed'),
    hide: n('VisibilityTimeout'), keep: n('MessageRetentionPeriod'), delay: n('DelaySeconds'), failedTo: redrive?.deadLetterTargetArn ? { arn: redrive.deadLetterTargetArn, name: nameOf(redrive.deadLetterTargetArn), after: +redrive.maxReceiveCount || 0 } : null };
}
const messageOf = (m) => {
  const a = m.Attributes || {};
  return { id: m.MessageId, body: String(m.Body ?? ''), sent: +a.SentTimestamp || 0, first: +a.ApproximateFirstReceiveTimestamp || 0, times: +a.ApproximateReceiveCount || 0, group: a.MessageGroupId || '', from: nameOf(a.DeadLetterQueueSourceArn),
    attributes: Object.entries(m.MessageAttributes || {}).map(([k, v]) => [k, v.StringValue ?? `(${v.DataType || 'binary'})`]) };
};
async function each(list, fn) { const left = [...list.entries()]; await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let x = left.shift(); x; x = left.shift()) await fn(x[1], x[0]); })); }

// send, call: main/aws.js's. → operations for its page, by name
function storeOps({ send, call, homeRegion, regionOf, otherAddress, endpoint, now }) {
  const regions = new Map(); // bucket → where it is
  const downloads = new Map(); // id → { bytes, total, stop: AbortController }

  // A bucket answers only where it is, and says where that is when asked elsewhere. That is a name to look up, not an address to go to.
  async function s3(at, op, { bucket = '', key = '', query = {}, headers = {}, ...opts }) {
    for (let again = false; ; again = true) {
      const region = regionOf((bucket && regions.get(bucket)) || homeRegion(at)), url = s3Url({ region, bucket, key, query, other: otherAddress(at), endpoint });
      try { return await send(at, op, { url, region, headers: { 'accept-encoding': 'identity', ...headers }, opts: { raw: true, ...opts } }); } catch (err) {
        if (bucket && !again && err.region && err.region !== region) { regions.set(bucket, regionOf(err.region)); continue; }
        if (err.code === 'NoSuchBucket') throw fail(`There is no bucket ${bucket}`, { missing: true });
        if (err.code === 'NoSuchKey') throw fail('This file is no longer there', { missing: true });
        if (err.code === 'InvalidObjectState') throw fail('This file is in archive storage. It has to be restored in AWS before anyone can read it.');
        throw err;
      }
    }
  }

  const attributes = async (at, QueueUrl) => queueOf(QueueUrl, (await call(at, 'GetQueueAttributes', { QueueUrl, AttributeNames: ['All'] })).Attributes || {});
  // queue: its address, its ARN or just its name
  async function queueUrl(at, queue) {
    const q = text(queue); if (!q) throw fail('Choose a queue');
    if (/^https?:\/\/[^/\s]+\/(?:queue\/)?\d+\/[\w-]+(\.fifo)?$/.test(q)) return q;
    const [, owner, name] = /^arn:[\w-]+:sqs:[\w-]+:(\d+):(.+)$/.exec(q) || [null, '', q];
    if (!/^[\w-]{1,80}(\.fifo)?$/.test(name)) throw fail(`${name.slice(0, 60)} is not a queue's name`);
    return (await call(at, 'GetQueueUrl', { QueueName: name, ...(owner && { QueueOwnerAWSAccountId: owner }) })).QueueUrl;
  }
  const gone = (at, queue) => (err) => { throw /QueueDoesNotExist|NonExistentQueue/.test(err.code || '') ? fail(`There is no queue ${nameOf(queue)} in ${homeRegion(at)}`, { missing: true }) : err; };
  // sources: the queues whose failed messages it gets; null when the role may not ask
  async function queue(at, which) {
    const url = await queueUrl(at, which).catch(gone(at, which));
    const [q, sources] = await Promise.all([attributes(at, url).catch(gone(at, url)), call(at, 'ListDeadLetterSourceQueues', { QueueUrl: url }).then((r) => (r.queueUrls || r.QueueUrls || []).map((u) => ({ url: u, name: nameOf(u) })), (err) => { if (err.signIn) throw err; return null; })]);
    return { ...q, sources, canLook: !!sources?.length && !q.failedTo };
  }

  return {
    async s3Buckets({ next, ...at }) {
      const r = await s3(at, 'ListBuckets', { query: { 'max-buckets': 1000, 'continuation-token': text(next, 5000) } }), xml = r.body.toString('utf8');
      const buckets = parts(xml, 'Bucket').map((b) => ({ name: tag(b, 'Name'), region: tag(b, 'BucketRegion') }));
      for (const b of buckets) if (b.region) regions.set(b.name, b.region);
      return { buckets, next: tag(xml.replace(/<Buckets>[\s\S]*<\/Buckets>/, ''), 'ContinuationToken') };
    },
    // One folder of a bucket: what is between slashes. prefix: the folder and, after it, what names begin with.
    async s3List({ bucket, prefix, next, ...at }) {
      const b = bucketOf(bucket), p = String(prefix ?? ''), r = await s3(at, 'ListObjectsV2', { bucket: b, query: { 'list-type': 2, delimiter: '/', 'encoding-type': 'url', 'max-keys': 1000, prefix: p, 'continuation-token': text(next, 5000) } }), xml = r.body.toString('utf8');
      return { folders: parts(xml, 'CommonPrefixes').map((x) => keyOf(tag(x, 'Prefix'))), next: tag(xml, 'NextContinuationToken'),
        files: parts(xml, 'Contents').map((x) => ({ key: keyOf(tag(x, 'Key')), size: +tag(x, 'Size') || 0, changed: Date.parse(tag(x, 'LastModified')) || 0, storage: tag(x, 'StorageClass') })).filter((f) => !(f.key === p && p.endsWith('/'))) };
    },
    // The start of a file, to show it. text: null when it isn't text.
    async s3File({ bucket, key, ...at }) {
      const b = bucketOf(bucket), k = keyFor(key); let r;
      try { r = await s3(at, 'GetObject', { bucket: b, key: k, headers: { range: `bytes=0-${START - 1}` } }); } catch (err) { if (err.code !== 'InvalidRange') throw err; return { text: '', size: 0, type: '', cut: false }; } // an empty file has no first byte
      const size = +(/\/(\d+)$/.exec(r.headers['content-range'] || '')?.[1] ?? r.body.length), zip = r.body[0] === 0x1f && r.body[1] === 0x8b; let cut = size > r.body.length, { body } = r;
      if (zip) { const u = await unzipped(body, START); body = u.body; cut ||= u.more; }
      return { text: textOf(body, cut), size, zip, cut, type: String(r.headers['content-type'] || '').split(';')[0], changed: Date.parse(r.headers['last-modified'] || '') || 0 };
    },
    // Writes a whole file to a place the person chose. It gets its name once it is complete.
    async s3Save({ bucket, key, to, id, ...at }) {
      const b = bucketOf(bucket), k = keyFor(key), stop = new AbortController(), d = { bytes: 0, total: 0, stop }, part = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}-${Date.now()}.part`); downloads.set(id, d);
      try {
        await s3(at, 'GetObject', { bucket: b, key: k, into: part, signal: stop.signal, onStart: (n) => { d.total = n; }, onBytes: (n) => { d.bytes += n; } });
        await fs.promises.rename(part, to); return { filePath: to };
      } catch (err) { await fs.promises.rm(part, { force: true }).catch(() => {}); if (stop.signal.aborted) return { stopped: true }; throw err; } finally { downloads.delete(id); }
    },
    async s3Progress({ id }) { const d = downloads.get(id); return d ? { bytes: d.bytes, total: d.total } : { over: true }; },
    async s3Stop({ id }) { downloads.get(id)?.stop.abort(); return {}; },

    // Queues by the start of their name, with their numbers where the role may see them.
    async sqsQueues({ find, next, ...at }) {
      const QueueNamePrefix = text(find, 80), NextToken = text(next, 5000), r = await call(at, 'ListQueues', { MaxResults: 50, ...(QueueNamePrefix && { QueueNamePrefix }), ...(NextToken && { NextToken }) });
      const urls = r.QueueUrls || [], out = urls.map((url) => ({ url, name: nameOf(url) })); let problem = '';
      await each(urls, async (url, i) => { if (problem) return; try { const q = await attributes(at, url); out[i] = { url, name: q.name, waiting: q.waiting, working: q.working, failedTo: q.failedTo?.name || '' }; } catch (err) { if (err.signIn) throw err; if (!/QueueDoesNotExist|NonExistentQueue/.test(err.code || '')) problem = err.message; } });
      return { queues: out, next: r.NextToken || '', problem };
    },
    async sqsQueue({ queue: which, ...at }) { return { item: await queue(at, which) }; },
    // How long the oldest message has waited, in seconds, from CloudWatch, which knows it to the minute. null: it has no number for this queue.
    async sqsAge({ queue: which, ...at }) {
      const end = now(), args = { Namespace: 'AWS/SQS', MetricName: 'ApproximateAgeOfOldestMessage', 'Dimensions.member.1.Name': 'QueueName', 'Dimensions.member.1.Value': nameOf(which), StartTime: new Date(end - 15 * 60e3).toISOString(), EndTime: new Date(end).toISOString(), Period: 60, 'Statistics.member.1': 'Maximum' };
      const points = parts(await call(at, 'GetMetricStatistics', args), 'member').filter((x) => x.includes('<Timestamp>')).sort((a, b) => Date.parse(tag(b, 'Timestamp')) - Date.parse(tag(a, 'Timestamp')));
      return { seconds: points.length ? +tag(points[0], 'Maximum') || 0 : null };
    },
    // Receives what is in a dead-letter queue, each message once, and gives nothing back to AWS: they show again after HIDE seconds.
    async sqsLook({ queue: which, ...at }) {
      const q = await queue(at, which), found = new Map(), until = now() + LOOK_FOR; let empty = 0, chars = 0, problem = '';
      if (!q.canLook) throw fail(q.failedTo ? 'Looking at messages here could move them to the dead-letter queue, so it isn\'t done' : 'Messages are only shown for dead-letter queues');
      while (empty < 2 && found.size < MOST && chars < MOST_CHARS && now() < until) {
        let r; try { r = await call(at, 'ReceiveMessage', { QueueUrl: q.url, MaxNumberOfMessages: Math.min(10, MOST - found.size), VisibilityTimeout: HIDE, WaitTimeSeconds: 1, MessageSystemAttributeNames: ['All'], MessageAttributeNames: ['All'] }); } catch (err) { if (!found.size) throw err; problem = err.message; break; }
        empty = r.Messages?.length ? 0 : empty + 1;
        for (const m of r.Messages || []) { found.set(m.MessageId, messageOf(m)); chars += String(m.Body ?? '').length; }
      }
      return { messages: [...found.values()].sort((a, b) => b.sent - a.sent), about: q.waiting + q.working, at: now(), problem };
    },
  };
}

module.exports = { storeOps, s3Url, textOf, HIDE };
