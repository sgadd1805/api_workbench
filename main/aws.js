'use strict';
// AWS Batch jobs, CloudWatch logs, S3 files and SQS queues (main/awsstore.js), DynamoDB tables (main/dynamo.js), and what starts by itself (main/awsschedules.js). CALLS is every request that can be made. They only read; the one with an effect
// is ReceiveMessage, which is kept to dead-letter queues and a person's click.
//
// Signing in, per project: temporary credentials pasted into the app, which stay in this process's memory only (never on disk, never told
// to the page) and are gone when the app closes; a profile from ~/.aws, or from another folder with such files; or the AWS_… environment variables the app was started with.
// Or not at all: 'local' is the stand-in on this computer (main/localaws.js), with made-up keys.
// A profile that needs more than keys (single sign-on, a role, credential_process) is resolved by the AWS command line, which knows how,
// and which opens the browser when single sign-on asks for it (ssoSignIn).
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { get, cleanUrl } = require('./connections');
const { isSecretName } = require('./secrets');
const { clean } = require('./runs');
const { cleanLog } = require('./gitlab');
const { sign } = require('./awssign');
const { scanJobLogs } = require('./joblog');
const { storeOps } = require('./awsstore');
const { dynamoOps } = require('./dynamo');
const { scheduleOps } = require('./awsschedules');
const localAws = require('./localaws');

const JSON11 = { 'content-type': 'application/x-amz-json-1.1' };
const JSON10 = { 'content-type': 'application/x-amz-json-1.0' }, FORM = { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' };
const dynamo = (op) => ({ service: 'dynamodb', path: '/', headers: { ...JSON10, 'x-amz-target': `DynamoDB_20120810.${op}` } });
const sqs = (op) => ({ service: 'sqs', path: '/', headers: { ...JSON10, 'x-amz-target': `AmazonSQS.${op}` } });
const rules = (op) => ({ service: 'events', path: '/', headers: { ...JSON11, 'x-amz-target': `AWSEvents.${op}` } });
// needs: what a role is allowed by, where that isn't the request's own name. xml: the answer isn't JSON.
const CALLS = {
  GetCallerIdentity: { service: 'sts', path: '/', xml: true, headers: FORM, body: () => 'Action=GetCallerIdentity&Version=2011-06-15' },
  DescribeJobQueues: { service: 'batch', path: '/v1/describejobqueues', headers: { 'content-type': 'application/json' } },
  DescribeComputeEnvironments: { service: 'batch', path: '/v1/describecomputeenvironments', headers: { 'content-type': 'application/json' } },
  DescribeJobDefinitions: { service: 'batch', path: '/v1/describejobdefinitions', headers: { 'content-type': 'application/json' } },
  ListJobs: { service: 'batch', path: '/v1/listjobs', headers: { 'content-type': 'application/json' } },
  DescribeJobs: { service: 'batch', path: '/v1/describejobs', headers: { 'content-type': 'application/json' } },
  GetLogEvents: { service: 'logs', path: '/', headers: { ...JSON11, 'x-amz-target': 'Logs_20140328.GetLogEvents' } },
  DescribeLogGroups: { service: 'logs', path: '/', headers: { ...JSON11, 'x-amz-target': 'Logs_20140328.DescribeLogGroups' } },
  FilterLogEvents: { service: 'logs', path: '/', headers: { ...JSON11, 'x-amz-target': 'Logs_20140328.FilterLogEvents' } },
  ListBuckets: { service: 's3', needs: 's3:ListAllMyBuckets' },
  ListObjectsV2: { service: 's3', needs: 's3:ListBucket' },
  GetObject: { service: 's3' },
  ListQueues: sqs('ListQueues'),
  GetQueueUrl: sqs('GetQueueUrl'),
  GetQueueAttributes: sqs('GetQueueAttributes'),
  ListDeadLetterSourceQueues: sqs('ListDeadLetterSourceQueues'),
  ReceiveMessage: sqs('ReceiveMessage'),
  ListTables: dynamo('ListTables'),
  DescribeTable: dynamo('DescribeTable'),
  Query: dynamo('Query'),
  Scan: dynamo('Scan'),
  ListSchedules: { service: 'scheduler' },
  GetSchedule: { service: 'scheduler' },
  ListRules: rules('ListRules'),
  ListTargetsByRule: rules('ListTargetsByRule'),
  GetMetricStatistics: { service: 'monitoring', needs: 'cloudwatch:GetMetricStatistics', path: '/', xml: true, headers: FORM, body: (args) => new URLSearchParams({ Action: 'GetMetricStatistics', Version: '2010-08-01', ...args }).toString() },
};
const STATUSES = ['SUBMITTED', 'PENDING', 'RUNNABLE', 'STARTING', 'RUNNING', 'SUCCEEDED', 'FAILED'];
const HOUR = 3600e3, SINCE = { day: 24 * HOUR, week: 7 * 24 * HOUR };
const LOG_LINES = 5000, LOG_PAGES = 6; // a log is read back until it has so many lines, or after so many questions
const FAILED_PAGES = 20; // of 100 jobs
const SEARCH_PAGES = 12; // a search may answer several times with nothing before it finds something

// ---- credentials

const fail = (message, more = {}) => Object.assign(new Error(message), more);
const NAMES = { key: /(?:aws_?)?access_?key_?id/, secret: /(?:aws_?)?secret_?access_?key/, token: /(?:aws_?)?(?:session|security)_?token/, expires: /(?:aws_?)?(?:session_?|credential_?)?expir(?:ation|es|y)/ };
// What was copied from the AWS access portal or printed by a command: export / set / $Env: lines, a profile's lines, JSON, or just the
// three values. → { key, secret, token, expires: ms or 0 }
function parseCredentials(text) {
  const s = String(text || ''), found = {};
  for (const [k, name] of Object.entries(NAMES)) { const m = new RegExp(`(?<![a-z])${name.source}["']?\\s*[=:]\\s*["']?([^\\s"'\`;,}]+)`, 'i').exec(s); if (m) found[k] = m[1]; }
  if (!found.key && !found.secret) for (const w of s.split(/[\s"',;]+/)) {
    if (/^A[KS]IA[A-Z0-9]{12,}$/.test(w)) found.key ||= w; else if (/^[A-Za-z0-9/+]{40}$/.test(w)) found.secret ||= w; else if (/^[A-Za-z0-9/+=_-]{100,}$/.test(w)) found.token ||= w;
  }
  const missing = [[found.key, 'the access key id'], [found.secret, 'the secret access key'], [found.token || !/^ASIA/.test(found.key || 'ASIA'), 'the session token']].filter(([v]) => !v).map(([, n]) => n);
  if (missing.length) throw fail(`Not found in what was pasted: ${missing.join(', ')}`);
  return { key: found.key, secret: found.secret, token: found.token || '', expires: Date.parse(found.expires || '') || 0 };
}

// dir: a folder chosen in the app, before what the environment says and ~/.aws
function awsFiles(env, dir = '') {
  if (dir) { const at = path.resolve(dir.replace(/^~(?=$|[\\/])/, os.homedir())); return { config: path.join(at, 'config'), credentials: path.join(at, 'credentials') }; }
  return { config: env.AWS_CONFIG_FILE || path.join(os.homedir(), '.aws', 'config'), credentials: env.AWS_SHARED_CREDENTIALS_FILE || path.join(os.homedir(), '.aws', 'credentials') };
}
const envFor = (env, dir) => { if (!dir) return env; const f = awsFiles(env, dir); return { ...env, AWS_CONFIG_FILE: f.config, AWS_SHARED_CREDENTIALS_FILE: f.credentials }; };
const usesSso = (p) => !!(p?.sso_session || p?.sso_start_url);
// The profiles of both files; for the same setting the credentials file wins. → Map name → settings
function readProfiles(env = process.env, dir = '') {
  const out = new Map(), files = awsFiles(env, dir);
  for (const kind of ['config', 'credentials']) {
    let text; try { text = fs.readFileSync(files[kind], 'utf8'); } catch { continue; }
    let into = null;
    for (const line of text.replace(/^\ufeff/, '').split(/\r?\n/)) {
      const head = /^\s*\[\s*(.+?)\s*\]/.exec(line);
      if (head) {
        const m = kind === 'credentials' || head[1] === 'default' ? [0, head[1]] : /^profile\s+["']?(.+?)["']?$/.exec(head[1]);
        into = m && (out.get(m[1]) || out.set(m[1], {}).get(m[1])); continue; // others are sso-session and services
      }
      const kv = /^([\w-]+)\s*=\s*(.*?)\s*$/.exec(line); // an indented line belongs to the setting above it
      if (into && kv) into[kv[1].toLowerCase()] = kv[2];
    }
  }
  return out;
}

const run = (exe, args, env, timeout = 60_000) => new Promise((resolve, reject) => { execFile(exe, args, { env, timeout, windowsHide: true, maxBuffer: 1e6 }, (err, out, said) => (err ? reject(Object.assign(err, { said: String(said || '') })) : resolve(out))); });
const noCommandLine = (profile) => fail(`The profile ${profile} needs the AWS command line (version 2), which isn't installed or isn't on PATH. You can paste temporary credentials instead.`);
const lastSaid = (err) => clean(err.said).trim().split('\n').at(-1) || (err.killed ? 'it took too long' : err.message.split('\n')[0]);
async function fromCommandLine(profile, env, exec, sso) {
  let out;
  try { out = await exec('aws', ['configure', 'export-credentials', '--profile', profile, '--format', 'process'], env); } catch (err) {
    if (err.code === 'ENOENT') throw noCommandLine(profile);
    const said = lastSaid(err), over = /sso|token has expired|expired/i.test(said);
    throw fail(over ? `The sign-in of the profile ${profile} has expired. ${sso ? 'Sign in with single sign-on again' : `Run: aws sso login --profile ${profile}`}` : `The AWS command line couldn't sign in with the profile ${profile}: ${said}`, { signIn: true, sso: over && sso });
  }
  let c; try { c = JSON.parse(out); } catch { throw fail('The AWS command line answered something unexpected'); }
  return { key: c.AccessKeyId, secret: c.SecretAccessKey, token: c.SessionToken || '', expires: Date.parse(c.Expiration || '') || 0 };
}

// ---- asking AWS

// The region becomes part of the address the credentials are sent to, so nothing else may be in it.
function regionOf(text) {
  const r = String(text || '').trim();
  if (!r) throw fail('Choose the region, such as eu-west-1', { signIn: true });
  if (!/^[a-z]{2}(-[a-z]+){1,3}-\d{1,2}$/.test(r)) throw fail(`${r.slice(0, 40)} is not a region: they look like eu-west-1`, { signIn: true });
  return r;
}
// AWS_ENDPOINT_URL, or endpoint_url in a profile, is how the AWS tools are pointed at a stand-in such as LocalStack.
const endpoint = (service, region, other) => (other ? cleanUrl(other) : `https://${service}.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}`);

// What went wrong, from any of the forms AWS says it in → { code, said }
function errorOf(r) {
  const text = r.body.toString('utf8'); let j = {}; try { j = JSON.parse(text); } catch { /* XML, or a page in between */ }
  const e = j.Error || j, code = String(r.headers['x-amzn-errortype'] || e.__type || e.code || e.Code || /<Code>([^<]+)/.exec(text)?.[1] || '').split(':')[0].split('#').at(-1);
  return { code, said: String(e.message || e.Message || /<Message>([^<]+)/.exec(text)?.[1] || '').slice(0, 500) };
}
const EXPIRED = /^(ExpiredToken|ExpiredTokenException)$/, UNKNOWN = /^(UnrecognizedClientException|InvalidClientTokenId|InvalidToken|InvalidAccessKeyId)$/, SIGNATURE = /^(SignatureDoesNotMatch|InvalidSignatureException|RequestExpired|RequestTimeTooSkewed)$/;
const BUSY = /Throttl|TooManyRequests|LimitExceeded|ServiceUnavailable|SlowDown/;
function explain(op, status, { code, said }) {
  if (EXPIRED.test(code)) return fail('The AWS credentials have expired', { expired: true, signIn: true });
  if (UNKNOWN.test(code)) return fail('AWS doesn\'t accept these credentials: they may be incomplete, deactivated or from another account type', { signIn: true });
  if (SIGNATURE.test(code)) return fail(/expired|not yet current|skew/i.test(`${code} ${said}`) ? 'AWS says the time is wrong: check this computer\'s clock' : 'The secret access key doesn\'t belong to the access key id', { signIn: true });
  if (/^AccessDenied|^UnauthorizedOperation|^NotAuthorized/.test(code)) return fail(`Your AWS role isn't allowed to do this. It needs ${CALLS[op].needs || `${CALLS[op].service}:${op}`}.${said ? ` AWS says: ${said}` : ''}`, { denied: true });
  if (BUSY.test(code)) return fail('AWS asks to wait a moment: too many questions in a short time', { busy: true });
  return fail(code || said ? `AWS answered: ${said || code}` : `${CALLS[op].service} answered ${status}: is there a proxy or sign-in page in between?`, { code });
}

const NOWHERE = /^(undefined|null)?$/;
const text = (v, most = 512) => { const s = String(v ?? '').trim(); return NOWHERE.test(s) ? '' : s.slice(0, most); };
const id = (v) => { const s = text(v, 200); if (!/^[\w:#-]+$/.test(s)) throw fail('Bad job id'); return s; };

const jobOf = (j) => ({ id: j.jobId, name: j.jobName, status: j.status, why: j.statusReason || '', created: j.createdAt || 0, started: j.startedAt || 0, stopped: j.stoppedAt || 0, exitCode: j.container?.exitCode ?? null,
  children: j.arrayProperties?.size || j.nodeProperties?.numNodes || 0, index: j.arrayProperties?.index ?? j.nodeProperties?.nodeIndex ?? null });

// Every log a job wrote: one per attempt and container → [{ label, group, stream, region, exitCode, why }]. driver: where logs go when not to CloudWatch.
function logsOf(j) {
  const parts = (j.ecsProperties?.taskProperties || []).flatMap((t) => t.containers || []), out = [];
  const put = (label, c, conf) => {
    if (!c?.logStreamName || out.some((x) => x.stream === c.logStreamName)) return;
    const o = conf?.options || {};
    out.push({ label, stream: c.logStreamName, group: o['awslogs-group'] || '/aws/batch/job', region: o['awslogs-region'] || '', exitCode: c.exitCode ?? null, why: c.reason || '' });
  };
  const attempts = j.attempts || [], several = attempts.length > 1 || (attempts.length && !j.stoppedAt), nth = (i) => (several ? `Attempt ${i + 1}` : '');
  attempts.forEach((a, i) => {
    put(nth(i) || 'Log', a.container, j.container?.logConfiguration);
    for (const c of (a.taskProperties || []).flatMap((t) => t.containers || [])) put([nth(i), c.name].filter(Boolean).join(', '), c, parts.find((x) => x.name === c.name)?.logConfiguration);
  });
  // The attempt that is still going isn't among them yet.
  put(nth(attempts.length) || 'Log', j.container, j.container?.logConfiguration);
  for (const c of parts) put([nth(attempts.length), c.name].filter(Boolean).join(', '), c, c.logConfiguration);
  const driver = [j.container, ...parts].map((c) => c?.logConfiguration?.logDriver).find((d) => d && d !== 'awslogs') || '';
  return { logs: out, driver: out.length ? '' : driver };
}
function detailOf(j) {
  const parts = [j.container, ...(j.ecsProperties?.taskProperties || []).flatMap((t) => t.containers || []), ...(j.eksProperties?.podProperties?.containers || [])].filter(Boolean);
  const hidden = (k, v) => (isSecretName(k) ? '[REDACTED]' : clean(v));
  return { ...jobOf(j), ...logsOf(j), queue: String(j.jobQueue || '').split('/').at(-1), definition: String(j.jobDefinition || '').split('/').at(-1), attempts: (j.attempts || j.eksAttempts || []).length, tries: j.retryStrategy?.attempts || 0, eks: !!j.eksProperties,
    kind: j.arrayProperties?.size ? 'array' : j.nodeProperties?.numNodes ? 'nodes' : '', reason: j.container?.reason || '', timeout: j.timeout?.attemptDurationSeconds || 0, dependsOn: (j.dependsOn || []).map((d) => d.jobId).filter(Boolean),
    command: parts.map((c) => clean([...(c.command || []), ...(c.args || [])].join(' '))).filter(Boolean), images: [...new Set(parts.map((c) => c.image).filter(Boolean))],
    parameters: Object.entries(j.parameters || {}).map(([k, v]) => [k, hidden(k, v)]), environment: parts.flatMap((c) => (c.environment || c.env || []).map((e) => [e.name, hidden(e.name, e.value)])) };
}

// The images a job definition names, in whichever of the four forms it has
const imagesOf = (d) => [...new Set([d.containerProperties, ...(d.ecsProperties?.taskProperties || []).flatMap((t) => t.containers || []), ...(d.nodeProperties?.nodeRangeProperties || []).flatMap((n) => [n.container, ...(n.ecsProperties?.taskProperties || []).flatMap((t) => t.containers || []), ...(n.eksProperties?.podProperties?.containers || [])]),
  ...(d.eksProperties?.podProperties?.containers || [])].map((c) => c?.image).filter(Boolean))];

// What is typed to filter by. Words with a dash, dot or slash in them have to be in quotes for CloudWatch; a pattern in its own language stays as it is.
function filterPattern(typed) {
  if (/["{}[\]?%]|(^|\s)-/.test(typed)) return typed;
  return typed.split(/\s+/).filter(Boolean).map((w) => (/^\w+$/.test(w) ? w : `"${w}"`)).join(' ');
}

function createAws({ env = process.env, exec = run, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const pasted = new Map();  // project id → { creds, who, expired }. Expired ones are thrown away, which is remembered.
  const resolved = new Map(); // folder and profile → credentials the command line gave
  const fresh = (c) => !c.expires || c.expires - now() > 60e3;

  const fromEnv = () => (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY ? { key: env.AWS_ACCESS_KEY_ID, secret: env.AWS_SECRET_ACCESS_KEY, token: env.AWS_SESSION_TOKEN || '', expires: 0 } : null);
  async function fromProfile(name, dir) {
    const p = readProfiles(env, dir).get(name), key = `${dir}\n${name}`;
    if (!p || name.startsWith('-')) throw fail(`There is no profile ${name || '(none chosen)'} in ${awsFiles(env, dir).config}`, { signIn: true });
    if (p.aws_access_key_id && p.aws_secret_access_key && !p.role_arn) return { key: p.aws_access_key_id, secret: p.aws_secret_access_key, token: p.aws_session_token || '', expires: 0 };
    const had = resolved.get(key); if (had && fresh(had)) return had;
    const c = await fromCommandLine(name, envFor(env, dir), exec, usesSso(p)); resolved.set(key, c); return c;
  }
  // Never another address when it isn't there.
  const standIn = (project) => { const s = localAws.urlOf(project); if (!s) throw fail('Local AWS isn\'t running', { signIn: true }); return s; };
  async function credentials({ project, source, profile, filesDir }) {
    if (source === 'local') { standIn(project); return { ...localAws.KEYS, token: '', expires: 0 }; }
    if (source === 'profile') return fromProfile(profile, filesDir);
    if (source === 'env') { const c = fromEnv(); if (!c) throw fail('The app was started without AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY', { signIn: true }); return c; }
    const s = pasted.get(project);
    if (s?.creds && !fresh(s.creds)) expire(project);
    const c = pasted.get(project)?.creds; if (!c) throw s ? fail('The AWS credentials have expired', { expired: true, signIn: true }) : fail('Sign in to AWS first', { signIn: true });
    return c;
  }
  const expire = (project) => pasted.set(project, { creds: null, who: null, expired: true });
  const homeRegion = ({ project, source, profile, region, filesDir }) => (source === 'local' ? localAws.urlOf(project)?.region : text(region)) || (source === 'profile' && readProfiles(env, filesDir).get(profile)?.region) || env.AWS_REGION || env.AWS_DEFAULT_REGION || '';

  const otherAddress = ({ project, source, profile, filesDir }) => (source === 'local' && standIn(project).url) || env.AWS_ENDPOINT_URL || (source === 'profile' && readProfiles(env, filesDir).get(profile)?.endpoint_url) || '';

  // at: { project, source, profile, region, filesDir, caFile, proxy }
  // One signed request → its answer, or what went wrong. Without a body it is a GET. opts: for get() in connections.js
  async function send(at, op, { url, region, headers = {}, body = null, creds = null, opts = {} }) {
    const used = creds || await credentials(at);
    for (let i = 0; ; i++) {
      const { host: _host, ...signed } = sign({ method: body == null ? 'GET' : 'POST', url, headers, body: body ?? '', service: CALLS[op].service, region, creds: used, now: new Date(now()) });
      const r = await get({ caFile: at.caFile, proxy: at.proxy }, url, { ...opts, headers: { ...(CALLS[op].service === 's3' && { accept: '*/*' }), ...signed, ...(body != null && { 'content-length': Buffer.byteLength(body) }) }, body });
      if (r.status === 200 || r.status === 206) return r;
      const about = errorOf(r), err = explain(op, r.status, about); err.code ??= about.code;
      if (CALLS[op].service === 's3') err.region = r.headers['x-amz-bucket-region'] || /<Region>([\w-]+)<\/Region>/.exec(r.body.toString('utf8'))?.[1] || '';
      if (err.busy && i < 3) { await wait(500 * 2 ** i); continue; }
      if (err.expired && at.source === 'profile') {
        resolved.delete(`${at.filesDir}\n${at.profile}`); err.sso = usesSso(readProfiles(env, at.filesDir).get(at.profile));
        err.message = `The credentials of the profile ${at.profile} have expired: sign in again${err.sso ? '' : ' with your usual command'}`;
      }
      if (err.expired && at.source === 'pasted' && !creds && pasted.get(at.project)?.creds === used) expire(at.project);
      throw err;
    }
  }
  async function call(at, op, args = {}, { creds = null, region = '' } = {}) {
    const c = CALLS[op], where = regionOf(region || homeRegion(at));
    const r = await send(at, op, { url: endpoint(c.service, where, otherAddress(at)) + c.path, region: where, headers: c.headers, body: c.body ? c.body(args) : JSON.stringify(args), creds }), said = r.body.toString('utf8');
    if (c.xml) return said;
    try { return JSON.parse(said); } catch { throw fail('This is not AWS\'s answer: is there a proxy or sign-in page in between?'); }
  }
  // Whose credentials these are. AWS allows this question to everyone, but its address can be blocked, so Batch is asked then.
  async function whoIs(at, creds) {
    try {
      const said = await call(at, 'GetCallerIdentity', {}, { creds }), arn = /<Arn>([^<]+)|"Arn"\s*:\s*"([^"]+)"/.exec(said), full = arn?.[1] || arn?.[2] || '';
      return { account: full.split(':')[4] || '', name: full.split(':').slice(5).join(':').replace(/^(assumed-role|user)\//, '').split('/')[0] };
    } catch (err) { if (err.signIn) throw err; await call(at, 'DescribeJobQueues', { maxResults: 1 }, { creds }).catch((e) => { if (!e.denied) throw e; }); return null; }
  }

  const page = async (at, args) => { const r = await call(at, 'ListJobs', args); return { jobs: (r.jobSummaryList || []).map(jobOf), next: r.nextToken || '' }; };
  const events = (r) => (r.events || []).map((e) => [e.timestamp || 0, cleanLog(String(e.message ?? '')).replace(/\s+$/, '')]);

  const ops = {
    // How this project can sign in, and whether it is. No credentials are in it.
    async state(at) {
      const s = pasted.get(at.project); if (at.source === 'pasted' && s?.creds && !fresh(s.creds)) expire(at.project);
      const mine = pasted.get(at.project), profiles = [...readProfiles(env, at.filesDir)].map(([name, p]) => ({ name, region: p.region || '', sso: usesSso(p) }));
      return { profiles, files: awsFiles(env, at.filesDir).config, env: !!fromEnv(), region: homeRegion(at), ready: at.source === 'local' ? !!localAws.urlOf(at.project) : at.source === 'pasted' ? !!mine?.creds : at.source === 'profile' ? profiles.some((p) => p.name === at.profile) : at.source === 'env' && !!fromEnv(), expired: at.source === 'pasted' && !!mine?.expired, who: mine?.creds && at.source === 'pasted' ? mine.who : null, expires: mine?.creds?.expires || 0 };
    },
    // Asks AWS whether they work before anything is kept. Without new text, pasted ones already here are checked again.
    async signIn({ text: pastedText = '', ...at }) {
      const creds = at.source === 'pasted' ? (String(pastedText).trim() ? parseCredentials(pastedText) : await credentials(at)) : await credentials(at);
      if (!fresh(creds)) throw fail('These credentials have already expired: get new ones', { expired: true });
      const who = await whoIs(at, creds);
      if (at.source === 'pasted') pasted.set(at.project, { creds, who, expired: false }); else pasted.delete(at.project);
      return { who, region: regionOf(homeRegion(at)) };
    },
    // Single sign-on: the AWS command line opens the browser, and waits until the person is done there.
    async ssoSignIn(at) {
      if (at.profile.startsWith('-') || !usesSso(readProfiles(env, at.filesDir).get(at.profile))) throw fail(`The profile ${at.profile || '(none chosen)'} doesn't use single sign-on`);
      try { await exec('aws', ['sso', 'login', '--profile', at.profile], envFor(env, at.filesDir), 5 * 60_000); } catch (err) { throw err.code === 'ENOENT' ? noCommandLine(at.profile) : fail(`Single sign-on didn't finish: ${lastSaid(err)}`); }
      resolved.delete(`${at.filesDir}\n${at.profile}`); return {};
    },
    async signOut({ project }) { pasted.delete(project); resolved.clear(); return {}; },

    async queues(at) {
      const out = []; let nextToken;
      for (let i = 0; i < 10; i++) { const r = await call(at, 'DescribeJobQueues', nextToken ? { nextToken } : {}); out.push(...(r.jobQueues || []).map((q) => ({ name: q.jobQueueName, enabled: q.state !== 'DISABLED', status: q.status || '' }))); nextToken = r.nextToken; if (!nextToken) break; }
      return { queues: out.sort((a, b) => a.name.localeCompare(b.name)) };
    },
    // ---- for the AWS rules of a preflight check (main/awscheck.js)
    // Whose sign-in this is; nothing that is kept changes.
    async who(at) { const creds = await credentials(at); return { who: await whoIs(at, creds), region: regionOf(homeRegion(at)) }; },
    async queue({ queue, ...at }) {
      const wanted = text(queue), [q] = (await call(at, 'DescribeJobQueues', { jobQueues: [wanted] })).jobQueues || [];
      if (!q) throw fail(`There is no job queue ${wanted} in ${homeRegion(at)}`, { missing: true });
      return { queue: { name: q.jobQueueName, enabled: q.state !== 'DISABLED', status: q.status || '', why: q.statusReason || '', compute: [...(q.computeEnvironmentOrder || [])].sort((a, b) => a.order - b.order).map((x) => x.computeEnvironment) } };
    },
    // names: as the queue gives them, which is by ARN. One that AWS doesn't know any more is among them too.
    async compute({ names, ...at }) {
      const found = (await call(at, 'DescribeComputeEnvironments', { computeEnvironments: names })).computeEnvironments || [];
      return { environments: names.map((n) => {
        const c = found.find((x) => x.computeEnvironmentArn === n || x.computeEnvironmentName === n); if (!c) return { name: n.split('/').at(-1), enabled: true, status: 'DELETED', why: '', most: null };
        return { name: c.computeEnvironmentName, enabled: c.state !== 'DISABLED', status: c.status || '', why: c.status === 'VALID' ? '' : c.statusReason || '', most: c.computeResources?.maxvCpus ?? null };
      }) };
    },
    // The active versions of a job definition, the newest first. AWS doesn't say in which order it gives them, so all are read.
    async versions({ definition, ...at }) {
      const jobDefinitionName = text(definition).split('/').at(-1), versions = []; let nextToken;
      if (/:\d+$/.test(jobDefinitionName)) throw fail('Write the job definition without its version');
      for (let i = 0; i < 50 && (!i || nextToken); i++) {
        const r = await call(at, 'DescribeJobDefinitions', { jobDefinitionName, status: 'ACTIVE', ...(nextToken && { nextToken }) }); nextToken = r.nextToken;
        versions.push(...(r.jobDefinitions || []).map((d) => ({ number: d.revision, images: imagesOf(d) })));
      }
      if (nextToken) throw fail(`${jobDefinitionName} has too many active versions to read`);
      return { versions: versions.sort((a, b) => b.number - a.number) };
    },

    // show: 'day' | 'week' | a status. AWS takes one condition at a time, so with a name the rest is done here, reading on while nothing fits.
    async jobs({ queue, name, show = 'day', next = '', ...at }) {
      const jobQueue = text(queue), wanted = text(name, 128), status = STATUSES.includes(show) ? show : '', since = now() - (SINCE[show] || SINCE.day);
      if (!jobQueue) throw fail('Choose a job queue');
      const ask = { jobQueue, maxResults: 100, ...(wanted ? { filters: [{ name: 'JOB_NAME', values: [wanted.endsWith('*') ? wanted : `${wanted}*`] }] } : status ? { jobStatus: status } : { filters: [{ name: 'AFTER_CREATED_AT', values: [String(since)] }] }) };
      let r = { next: text(next, 5000) }, jobs = [];
      for (let i = 0; i < 5 && !jobs.length && (!i || r.next); i++) { r = await page(at, { ...ask, ...(r.next && { nextToken: r.next }) }); jobs = r.jobs.filter((j) => (status ? j.status === status : j.created >= since)); }
      return { jobs, next: r.next };
    },
    // The jobs of a queue that failed since a time, by when they stopped: one can have been created long before. AWS sorts them by when they were created, so all are read.
    async failed({ queue, name = '', since, ...at }) {
      const jobQueue = text(queue), begins = text(name, 128).replace(/\*$/, '').toLowerCase(), from = Math.max(0, +since || 0), jobs = []; let nextToken = '';
      if (!jobQueue) throw fail('Choose a job queue');
      for (let i = 0; i < FAILED_PAGES && (!i || nextToken); i++) {
        const r = await page(at, { jobQueue, jobStatus: 'FAILED', maxResults: 100, ...(nextToken && { nextToken }) }); nextToken = r.next;
        jobs.push(...r.jobs.filter((j) => (j.stopped || j.created) >= from && j.name.toLowerCase().startsWith(begins)));
      }
      return { jobs, more: !!nextToken };
    },
    // The jobs of an array or the nodes of a parallel job. AWS lists them by one status at a time.
    async children({ job, kind, ...at }) {
      const lists = await Promise.all(STATUSES.map((jobStatus) => page(at, { [kind === 'nodes' ? 'multiNodeJobId' : 'arrayJobId']: id(job), jobStatus, maxResults: 500 })));
      return { jobs: lists.flatMap((l) => l.jobs).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)), more: lists.some((l) => l.next) };
    },
    async job({ job, ...at }) {
      const [j] = (await call(at, 'DescribeJobs', { jobs: [id(job)] })).jobs || [];
      if (!j) throw fail('AWS no longer knows this job: it keeps finished jobs for about a week. Its log may still be in CloudWatch.');
      return { item: detailOf(j) };
    },
    // Lines of a log: the newest, then further back with older, or what was added with newer. The same token again means there is no more.
    async log({ group, stream, logRegion = '', older = '', newer = '', ...at }) {
      const ask = { logGroupName: text(group), logStreamName: text(stream), limit: 10000 }, forward = !!newer; let token = text(newer || older, 2000), lines = [], first = null;
      const past = token;
      for (let i = 0; i < LOG_PAGES; i++) {
        let r; try { r = await call(at, 'GetLogEvents', { ...ask, startFromHead: forward, ...(token && { nextToken: token }) }, { region: text(logRegion) }); } catch (err) {
          if (err.code === 'ResourceNotFoundException') throw fail('CloudWatch has no such log: nothing was written yet, or it was deleted after its retention time', { missing: true });
          throw err;
        }
        first ||= r; lines = forward ? [...lines, ...events(r)] : [...events(r), ...lines];
        const to = forward ? r.nextForwardToken : r.nextBackwardToken, end = !to || to === token;
        token = to || token; if (end) return { lines, ...(forward ? { newer: token } : { older: '', newer: past ? '' : first.nextForwardToken || '' }) };
        if (lines.length >= LOG_LINES) break;
      }
      return { lines, ...(forward ? { newer: token, more: true } : { older: token, newer: past ? '' : first.nextForwardToken || '' }) };
    },

    // CloudWatch's log groups, by a part of their name.
    async logGroups({ find = '', next = '', ...at }) {
      const logGroupNamePattern = text(find), nextToken = text(next, 5000), r = await call(at, 'DescribeLogGroups', { limit: 50, ...(logGroupNamePattern && { logGroupNamePattern }), ...(nextToken && { nextToken }) });
      return { groups: (r.logGroups || []).map((g) => ({ name: g.logGroupName, days: g.retentionInDays || 0, bytes: g.storedBytes || 0 })), next: r.nextToken || '' };
    },
    // Lines of all streams of a group since a time, oldest first: [when, text, stream, id]. next: go on from there, with the same question.
    async events({ group, from, filter = '', stream = '', next = '', ...at }) {
      const logGroupName = text(group), startTime = Math.max(0, Math.floor(+from) || 0), pattern = filterPattern(text(filter, 1024)), logStreamNamePrefix = text(stream); if (!logGroupName) throw fail('Choose a log group');
      const ask = { logGroupName, startTime, limit: 10000, ...(pattern && { filterPattern: pattern }), ...(logStreamNamePrefix && { logStreamNamePrefix }) }, lines = []; let token = text(next, 5000);
      for (let i = 0; i < SEARCH_PAGES && (!i || token) && lines.length < LOG_LINES; i++) {
        let r; try { r = await call(at, 'FilterLogEvents', { ...ask, ...(token && { nextToken: token }) }); } catch (err) {
          if (err.code === 'ResourceNotFoundException') throw fail(`There is no log group ${logGroupName} in ${homeRegion(at)}`, { missing: true });
          throw err;
        }
        for (const e of r.events || []) lines.push([...events({ events: [e] })[0], e.logStreamName || '', e.eventId || '']);
        token = r.nextToken || '';
      }
      return { lines, next: token };
    },
    ...storeOps({ send, call, homeRegion, regionOf, otherAddress, endpoint, now }),
    ...dynamoOps({ call, homeRegion }),
    ...scheduleOps({ send, call, jobs: page, homeRegion, regionOf, otherAddress, endpoint }),
  };
  const ask = async (op, args = {}) => { if (!Object.hasOwn(ops, op)) throw fail(`Unknown operation ${op}`); return ops[op]({ ...args, project: String(args.project || ''), profile: text(args.profile, 200), filesDir: text(args.filesDir, 4000), caFile: text(args.caFile, 4000), proxy: text(args.proxy, 1000) }); };
  // The secrets held now, for redaction (main/claude.js knownSecrets).
  ask.held = () => [...[...pasted.values()].map((s) => s.creds), ...resolved.values(), fromEnv()].filter(Boolean).flatMap((c) => [c.secret, c.token]).filter(Boolean);
  // The keys themselves, for the one other thing that signs requests (main/chat.js). again: not those the command line gave before.
  ask.credentials = (at, { again = false } = {}) => { const a = { project: '', source: 'profile', ...at, profile: text(at.profile, 200), filesDir: text(at.filesDir, 4000) }; if (again) resolved.delete(`${a.filesDir}\n${a.profile}`); return credentials(a); };
  return ask;
}

let shared = null;
const aws = () => (shared ||= createAws());
function register(ipcMain) {
  ipcMain.handle('aws', async (_e, { op, ...args } = {}) => {
    if (op === 's3Save') return { ok: false, error: 'Unknown operation' }; // s3-download asks where first
    try { return { ok: true, ...await aws()(op, args) }; } catch (err) { return { ok: false, error: err.message, signIn: !!err.signIn, expired: !!err.expired, denied: !!err.denied, missing: !!err.missing, sso: !!err.sso }; }
  });
  // A file of S3, written to where the person says. The page never names that place itself.
  ipcMain.handle('s3-download', async (_e, { name, ...args } = {}) => {
    try {
      const { filePath, canceled } = await require('electron').dialog.showSaveDialog({ defaultPath: String(name || '').replace(/[\\/:*?"<>|\p{Cc}]+/gu, '_').slice(0, 200) || 'file' });
      return canceled || !filePath ? { ok: false, canceled: true } : { ok: true, ...await aws()('s3Save', { ...args, to: filePath }) };
    } catch (err) { return { ok: false, error: err.message, signIn: !!err.signIn, expired: !!err.expired, sso: !!err.sso }; }
  });
  ipcMain.handle('job-log-scan', (_e, opts) => { try { return { ok: true, ...scanJobLogs(opts || {}) }; } catch (err) { return { ok: false, error: err.message }; } });
}

module.exports = { createAws, parseCredentials, readProfiles, filterPattern, sign, detailOf, CALLS, heldSecrets: () => aws().held(), aws, register };
