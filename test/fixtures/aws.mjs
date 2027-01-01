// A small AWS: only what main/aws.js asks for, with made-up answers in AWS's own form. calls: every request that came in.
// It checks each signature by computing it again, as AWS does.
import http from 'node:http';
import crypto from 'node:crypto';
import { s3, sqs, metrics, queryOf } from './awsstore.mjs';
import { dynamo } from './dynamo.mjs';
import { schedules } from './schedules.mjs';

export const KEY = 'ASIAMADEUPKEY0000000', SECRET = 'made/up+secret0000000000000000000000000x', TOKEN = `made-up-session-token${'A'.repeat(120)}==`;
export const PASTED = `export AWS_ACCESS_KEY_ID="${KEY}"\nexport AWS_SECRET_ACCESS_KEY="${SECRET}"\nexport AWS_SESSION_TOKEN="${TOKEN}"\n`;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex'), mac = (k, s, as) => crypto.createHmac('sha256', k).update(s).digest(as);

const CE = (n) => `arn:aws:batch:eu-west-1:123456789012:compute-environment/${n}`;
export async function startAws({ now = Date.now() } = {}) {
  const T = (minutesAgo) => now - minutesAgo * 60e3, calls = [];
  const state = { expired: false, denied: new Set(), throttle: 0, running: true, lines: 60, fresh: [], found: 45, late: [],
    queue: { jobQueueName: 'nightly', state: 'ENABLED', status: 'VALID', computeEnvironmentOrder: [{ order: 2, computeEnvironment: CE('spot') }, { order: 1, computeEnvironment: CE('on-demand') }] },
    compute: ['on-demand', 'spot'].map((n) => ({ computeEnvironmentName: n, computeEnvironmentArn: CE(n), state: 'ENABLED', status: 'VALID', computeResources: { maxvCpus: 64 } })),
    versions: [[40, '1.8.1'], [42, '1.9.0'], [41, '1.8.2']].map(([revision, tag]) => ({ jobDefinitionName: 'orders', revision, status: 'ACTIVE', containerProperties: { image: `registry.example.com:5000/shop/orders:${tag}` } })) };
  const conf = { logDriver: 'awslogs', options: { 'awslogs-group': '/jobs/nightly' } };
  const sum = (n, status, x = {}) => ({ jobId: `job-${n}`, jobName: `orders-export-${n}`, status, createdAt: T(n * 10), startedAt: T(n * 10 - 1), ...x });
  const all = () => [sum(1, state.running ? 'RUNNING' : 'SUCCEEDED', state.running ? {} : { stoppedAt: T(0), container: { exitCode: 0 } }), sum(2, 'FAILED', { stoppedAt: T(15), statusReason: 'Essential container in task exited', container: { exitCode: 3 } }), sum(3, 'PENDING', { jobName: 'invoices', arrayProperties: { size: 3 }, startedAt: undefined }), sum(400, 'SUCCEEDED', { jobName: 'invoices-old', stoppedAt: T(3990) })];
  const detail = (id) => {
    const s = [...all(), sum(31, 'SUCCEEDED', { arrayProperties: { index: 1 }, stoppedAt: T(300) })].find((j) => j.jobId === id); if (!s) return [];
    const base = { ...s, jobQueue: 'arn:aws:batch:eu-west-1:123456789012:job-queue/nightly', jobDefinition: 'arn:aws:batch:eu-west-1:123456789012:job-definition/orders:7', retryStrategy: { attempts: 2 }, parameters: { day: '2026-03-02', apiToken: 'hunter2hunter2' },
      container: { image: 'orders:7', command: ['java', '-jar', 'orders.jar', '--db-password', 'hunter2hunter2'], environment: [{ name: 'DB_PASSWORD', value: 'hunter2hunter2' }, { name: 'MODE', value: 'full' }], logConfiguration: conf } };
    if (id === 'job-1') return [{ ...base, attempts: [], container: { ...base.container, logStreamName: 'orders/default/one' } }];
    if (id === 'job-2') return [{ ...base, container: { ...base.container, exitCode: 3, reason: 'Out of stock', logStreamName: 'orders/default/two-b' }, attempts: ['two-a', 'two-b'].map((x) => ({ container: { exitCode: 3, logStreamName: `orders/default/${x}` } })) }];
    return [{ ...base, container: { ...base.container }, attempts: [] }];
  };
  const answers = {
    '/v1/describecomputeenvironments': (a) => ({ computeEnvironments: state.compute.filter((c) => a.computeEnvironments.includes(c.computeEnvironmentArn)) }),
    // Pages of two, in no order
    '/v1/describejobdefinitions': (a) => { const all = a.status === 'ACTIVE' ? state.versions.filter((v) => v.jobDefinitionName === a.jobDefinitionName) : [], n = +a.nextToken || 0; return { jobDefinitions: all.slice(n, n + 2), ...(all.length > n + 2 && { nextToken: String(n + 2) }) }; },
    '/v1/describejobqueues': (a) => (a.jobQueues ? { jobQueues: [state.queue].filter((q) => a.jobQueues.includes(q.jobQueueName)) } : a.nextToken ? { jobQueues: [{ jobQueueName: 'adhoc', state: 'DISABLED', status: 'VALID' }] } : { jobQueues: [{ jobQueueName: 'nightly', state: 'ENABLED', status: 'VALID' }], nextToken: 'q2' }),
    '/v1/listjobs': (a) => {
      if (a.arrayJobId) return { jobSummaryList: a.jobStatus === 'SUCCEEDED' ? [sum(31, 'SUCCEEDED', { arrayProperties: { index: 1 } }), sum(30, 'SUCCEEDED', { arrayProperties: { index: 0 } })] : a.jobStatus === 'RUNNING' ? [sum(32, 'RUNNING', { arrayProperties: { index: 2 } })] : [] };
      const [f] = a.filters || [];
      let list = f?.name === 'JOB_DEFINITION' ? state.runsOf?.(f.values[0]) || [] : f?.name === 'JOB_NAME' ? all().filter((j) => j.jobName.startsWith(f.values[0].slice(0, -1))) : f ? all().filter((j) => j.createdAt > +f.values[0]) : all().filter((j) => j.status === (a.jobStatus || 'RUNNING'));
      const from = +a.nextToken || 0; list = list.slice(from, from + 2); return { jobSummaryList: list, ...(list.length === 2 && { nextToken: String(from + 2) }) };
    },
    '/v1/describejobs': (a) => ({ jobs: a.jobs.flatMap(detail) }),
  };
  // Pages of 20 lines and, as AWS may do, an empty one before the beginning. A token names the line it is at.
  const logEvents = (a) => {
    if (a.logGroupName !== '/jobs/nightly' || !/one$|two-[ab]$/.test(a.logStreamName)) return null;
    const lines = [...Array.from({ length: state.lines }, (_x, i) => `line ${i}`), ...state.fresh], ev = (i) => ({ timestamp: T(5) + i, message: `\x1b[32m${lines[i]}\x1b[0m\n`, ingestionTime: T(5) });
    const span = (from, to) => lines.slice(from, to).map((_l, i) => ev(from + i));
    if (a.nextToken?.startsWith('f/')) { const n = +a.nextToken.slice(2), to = Math.min(lines.length, n + 20); return { events: span(n, to), nextForwardToken: `f/${to}`, nextBackwardToken: `b/${n}` }; }
    const n = a.nextToken ? +a.nextToken.slice(2) : lines.length;
    if (n === 0) return { events: [], nextForwardToken: 'f/0', nextBackwardToken: 'b/-1' };
    if (n < 0) return { events: [], nextForwardToken: 'f/0', nextBackwardToken: 'b/-1' };
    const from = Math.max(0, n - 20); return { events: span(from, n), nextForwardToken: `f/${n}`, nextBackwardToken: `b/${from}` };
  };
  const GROUPS = ['/aws/batch/job', '/ecs/orders', '/ecs/payments', '/jobs/nightly'].map((logGroupName, i) => ({ logGroupName, storedBytes: 4_200_000 * i, ...(i && { retentionInDays: 30 }) }));
  const logGroups = (a) => { const all = GROUPS.filter((g) => g.logGroupName.includes(a.logGroupNamePattern || '')), n = +a.nextToken || 0; return { logGroups: all.slice(n, n + 3), ...(all.length > n + 3 && { nextToken: String(n + 3) }) }; };
  // Pages of 20, with an empty one first, as AWS may answer. A pattern is words that all have to be there, in quotes or not.
  const filterEvents = (a) => {
    if (!GROUPS.some((g) => g.logGroupName === a.logGroupName)) return null;
    const all = [...Array.from({ length: state.found }, (_x, i) => ({ logStreamName: `web/${i % 2 ? 'b' : 'a'}`, timestamp: T(10) + i * 1000, message: `${i % 9 === 4 ? 'ERROR payment-service timed out' : 'INFO order saved'} ${i}\n`, eventId: `e${i}` })), ...state.late];
    const words = (a.filterPattern || '').split(' ').filter(Boolean).map((w) => w.replace(/^"|"$/g, '')), hits = all.filter((e) => e.timestamp >= a.startTime && e.logStreamName.startsWith(a.logStreamNamePrefix || '') && words.every((w) => e.message.includes(w)));
    if (!a.nextToken) return { events: [], nextToken: '0' };
    const n = +a.nextToken; return { events: hits.slice(n, n + 20), ...(hits.length > n + 20 && { nextToken: String(n + 20) }) };
  };
  const LOGS = { GetLogEvents: logEvents, DescribeLogGroups: logGroups, FilterLogEvents: filterEvents };
  const files = s3(), queues = sqs(state), tables = dynamo(state), timed = schedules(state);
  const server = http.createServer((req, res) => {
    const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => {
      const body = Buffer.concat(parts).toString(), h = req.headers, target = h['x-amz-target'] || '';
      calls.push({ method: req.method, path: req.url, target, body, token: h['x-amz-security-token'], auth: h.authorization });
      const say = (status, o, type) => { res.writeHead(status, { 'content-type': 'application/json', ...(type && { 'x-amzn-errortype': `${type}:http://internal.example/` }) }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); };
      const m = /^AWS4-HMAC-SHA256 Credential=(\w+)\/(\d+)\/([\w-]+)\/(\w+)\/aws4_request, SignedHeaders=([\w;-]+), Signature=(\w+)$/.exec(h.authorization || ''), sts = m?.[4] === 'sts';
      const no = (code, message) => (sts ? say(403, `<ErrorResponse><Error><Code>${code.replace(/Exception$/, '')}</Code><Message>${message}</Message></Error></ErrorResponse>`) : target ? say(400, { __type: code, message }) : say(403, { message }, code));
      if (!m) return no('MissingAuthenticationTokenException', 'Missing');
      if (m[1] !== KEY || h['x-amz-security-token'] !== TOKEN) return no(sts ? 'InvalidClientTokenId' : 'UnrecognizedClientException', 'The security token included in the request is invalid');
      const names = m[5].split(';'), canonical = [req.method, req.url.split('?')[0], queryOf(req.url), ...names.map((n) => `${n}:${h[n]}`), '', m[5], sha(body)].join('\n'), scope = `${m[2]}/${m[3]}/${m[4]}/aws4_request`;
      const key = [m[2], m[3], m[4], 'aws4_request'].reduce((k, s) => mac(k, s), `AWS4${SECRET}`);
      if (mac(key, ['AWS4-HMAC-SHA256', h['x-amz-date'], scope, sha(canonical)].join('\n'), 'hex') !== m[6]) return no('InvalidSignatureException', 'The request signature we calculated does not match the signature you provided.');
      if (state.expired) return no('ExpiredTokenException', 'The security token included in the request is expired');
      if (m[4] === 's3') { if (state.denied.has('s3')) return say(403, '<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>'); const r = files(req, m[3]); res.writeHead(r.status, { 'content-type': 'application/xml', 'content-length': Buffer.byteLength(r.body), ...r.headers }); return res.end(r.body); }
      if (m[4] === 'monitoring') return say(200, metrics(body));
      if (m[4] === 'sqs') { const name = target.replace('AmazonSQS.', ''); if (state.denied.has(name)) return no('AccessDeniedException', 'no'); const r = queues(name, JSON.parse(body)); return say(r.status, r.o); }
      if (m[4] === 'scheduler') { const r = timed.scheduler(req); return say(r.status, r.o, r.type); }
      if (m[4] === 'events') { const r = timed.events(target.replace('AWSEvents.', ''), JSON.parse(body)); return say(r.status, r.o); }
      if (m[4] === 'dynamodb') { const name = target.replace('DynamoDB_20120810.', ''); if (state.denied.has(name)) return no('AccessDeniedException', 'no'); const r = tables(name, JSON.parse(body)); return say(r.status, r.o); }
      const op = sts ? 'sts' : target ? 'log' : req.url.split('/').at(-1);
      if (state.denied.has(op)) return no('AccessDeniedException', `User: x is not authorized to perform: ${op}`);
      if (state.throttle-- > 0) return no('TooManyRequestsException', 'Too many');
      if (sts) return body === 'Action=GetCallerIdentity&Version=2011-06-15' ? say(200, '<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:sts::123456789012:assumed-role/Developer/ana</Arn><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>') : no('InvalidAction', body);
      if (target) { const r = LOGS[target.replace('Logs_20140328.', '')]?.(JSON.parse(body)); return r ? say(200, r) : say(400, { __type: 'ResourceNotFoundException', message: 'The specified log stream does not exist.' }); }
      return answers[req.url] ? say(200, answers[req.url](JSON.parse(body))) : say(404, { message: 'Not found' }, 'UnknownOperationException');
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return { url: `http://127.0.0.1:${server.address().port}`, calls, state, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
