'use strict';
// AWS Batch jobs and their CloudWatch logs. It only reads: CALLS is every request that can be made, and none of them changes anything.
//
// Signing in, per project: temporary credentials pasted into the app, which stay in this process's memory only (never on disk, never told
// to the page) and are gone when the app closes; a profile from ~/.aws; or the AWS_… environment variables the app was started with.
// A profile that needs more than keys (single sign-on, a role, credential_process) is resolved by the AWS command line, which knows how.
// Must not require Electron at load time (tests run it in plain Node).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { get, cleanUrl } = require('./connections');
const { isSecretName } = require('./secrets');
const { clean } = require('./runs');
const { cleanLog } = require('./gitlab');

const JSON11 = { 'content-type': 'application/x-amz-json-1.1' };
const CALLS = {
  GetCallerIdentity: { service: 'sts', path: '/', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: () => 'Action=GetCallerIdentity&Version=2011-06-15' },
  DescribeJobQueues: { service: 'batch', path: '/v1/describejobqueues', headers: { 'content-type': 'application/json' } },
  ListJobs: { service: 'batch', path: '/v1/listjobs', headers: { 'content-type': 'application/json' } },
  DescribeJobs: { service: 'batch', path: '/v1/describejobs', headers: { 'content-type': 'application/json' } },
  GetLogEvents: { service: 'logs', path: '/', headers: { ...JSON11, 'x-amz-target': 'Logs_20140328.GetLogEvents' } },
};
const STATUSES = ['SUBMITTED', 'PENDING', 'RUNNABLE', 'STARTING', 'RUNNING', 'SUCCEEDED', 'FAILED'];
const HOUR = 3600e3, SINCE = { day: 24 * HOUR, week: 7 * 24 * HOUR };
const LOG_LINES = 5000, LOG_PAGES = 6; // a log is read back until it has so many lines, or after so many questions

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

const awsFiles = (env) => ({ config: env.AWS_CONFIG_FILE || path.join(os.homedir(), '.aws', 'config'), credentials: env.AWS_SHARED_CREDENTIALS_FILE || path.join(os.homedir(), '.aws', 'credentials') });
// The profiles of both files; for the same setting the credentials file wins. → Map name → settings
function readProfiles(env = process.env) {
  const out = new Map(), files = awsFiles(env);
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

const run = (exe, args, env) => new Promise((resolve, reject) => { execFile(exe, args, { env, timeout: 60_000, windowsHide: true, maxBuffer: 1e6 }, (err, out, said) => (err ? reject(Object.assign(err, { said: String(said || '') })) : resolve(out))); });
async function fromCommandLine(profile, env, exec) {
  let out;
  try { out = await exec('aws', ['configure', 'export-credentials', '--profile', profile, '--format', 'process'], env); } catch (err) {
    if (err.code === 'ENOENT') throw fail(`The profile ${profile} needs the AWS command line (version 2), which isn't installed or isn't on PATH. You can paste temporary credentials instead.`);
    const said = clean(err.said).trim().split('\n').at(-1) || (err.killed ? 'it took too long' : err.message.split('\n')[0]);
    throw fail(/sso|token has expired|expired/i.test(said) ? `The sign-in of the profile ${profile} has expired. Run: aws sso login --profile ${profile}` : `The AWS command line couldn't sign in with the profile ${profile}: ${said}`, { signIn: true });
  }
  let c; try { c = JSON.parse(out); } catch { throw fail('The AWS command line answered something unexpected'); }
  return { key: c.AccessKeyId, secret: c.SecretAccessKey, token: c.SessionToken || '', expires: Date.parse(c.Expiration || '') || 0 };
}

// ---- asking AWS

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mac = (key, s, as) => crypto.createHmac('sha256', key).update(s).digest(as);
// Signature Version 4. → the headers to send
function sign({ method = 'POST', url, headers, body = '', service, region, creds, now = new Date() }) {
  const u = new URL(url), at = now.toISOString().replace(/[-:]|\.\d+/g, ''), day = at.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  const all = { ...headers, host: u.host, 'x-amz-date': at, ...(creds.token && { 'x-amz-security-token': creds.token }) }, names = Object.keys(all).sort();
  const query = [...u.searchParams].map((kv) => kv.map(encodeURIComponent).join('=')).sort().join('&');
  const canonical = [method, u.pathname, query, ...names.map((n) => `${n}:${String(all[n]).trim().replace(/ +/g, ' ')}`), '', names.join(';'), sha(body)].join('\n');
  const key = [day, region, service, 'aws4_request'].reduce((k, s) => mac(k, s), `AWS4${creds.secret}`);
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${creds.key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${mac(key, ['AWS4-HMAC-SHA256', at, scope, sha(canonical)].join('\n'), 'hex')}` };
}

// The region becomes part of the address the credentials are sent to, so nothing else may be in it.
function regionOf(text) {
  const r = String(text || '').trim();
  if (!r) throw fail('Choose the region, such as eu-west-1', { signIn: true });
  if (!/^[a-z]{2}(-[a-z]+){1,3}-\d{1,2}$/.test(r)) throw fail(`${r.slice(0, 40)} is not a region: they look like eu-west-1`, { signIn: true });
  return r;
}
// AWS_ENDPOINT_URL is how the AWS tools are pointed at a stand-in.
const endpoint = (service, region, env) => (env.AWS_ENDPOINT_URL ? cleanUrl(env.AWS_ENDPOINT_URL) : `https://${service}.${region}.amazonaws.com${region.startsWith('cn-') ? '.cn' : ''}`);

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
  if (/^AccessDenied|^UnauthorizedOperation|^NotAuthorized/.test(code)) return fail(`Your AWS role isn't allowed to do this. It needs ${CALLS[op].service}:${op}.${said ? ` AWS says: ${said}` : ''}`, { denied: true });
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

function createAws({ env = process.env, exec = run, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const pasted = new Map();  // project id → { creds, who, expired }. Expired ones are thrown away, which is remembered.
  const resolved = new Map(); // profile → credentials the command line gave
  const fresh = (c) => !c.expires || c.expires - now() > 60e3;

  const fromEnv = () => (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY ? { key: env.AWS_ACCESS_KEY_ID, secret: env.AWS_SECRET_ACCESS_KEY, token: env.AWS_SESSION_TOKEN || '', expires: 0 } : null);
  async function fromProfile(name) {
    const p = readProfiles(env).get(name);
    if (!p || name.startsWith('-')) throw fail(`There is no profile ${name || '(none chosen)'} in ${awsFiles(env).config}`, { signIn: true });
    if (p.aws_access_key_id && p.aws_secret_access_key && !p.role_arn) return { key: p.aws_access_key_id, secret: p.aws_secret_access_key, token: p.aws_session_token || '', expires: 0 };
    const had = resolved.get(name); if (had && fresh(had)) return had;
    const c = await fromCommandLine(name, env, exec); resolved.set(name, c); return c;
  }
  async function credentials({ project, source, profile }) {
    if (source === 'profile') return fromProfile(profile);
    if (source === 'env') { const c = fromEnv(); if (!c) throw fail('The app was started without AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY', { signIn: true }); return c; }
    const s = pasted.get(project);
    if (s?.creds && !fresh(s.creds)) expire(project);
    const c = pasted.get(project)?.creds; if (!c) throw s ? fail('The AWS credentials have expired', { expired: true, signIn: true }) : fail('Sign in to AWS first', { signIn: true });
    return c;
  }
  const expire = (project) => pasted.set(project, { creds: null, who: null, expired: true });
  const homeRegion = ({ source, profile, region }) => text(region) || (source === 'profile' && readProfiles(env).get(profile)?.region) || env.AWS_REGION || env.AWS_DEFAULT_REGION || '';

  // at: { project, source, profile, region, caFile, proxy }
  async function call(at, op, args = {}, { creds = null, region = '' } = {}) {
    const c = CALLS[op], where = regionOf(region || homeRegion(at)), url = endpoint(c.service, where, env) + c.path, body = c.body ? c.body() : JSON.stringify(args), used = creds || await credentials(at);
    for (let i = 0; ; i++) {
      const { host: _host, ...headers } = sign({ url, headers: c.headers, body, service: c.service, region: where, creds: used, now: new Date(now()) });
      const r = await get({ caFile: at.caFile, proxy: at.proxy }, url, { headers: { ...headers, 'content-length': Buffer.byteLength(body) }, body });
      if (r.status === 200) { if (op === 'GetCallerIdentity') return r.body.toString('utf8'); try { return JSON.parse(r.body.toString('utf8')); } catch { throw fail('This is not AWS\'s answer: is there a proxy or sign-in page in between?'); } }
      const err = explain(op, r.status, errorOf(r));
      if (err.busy && i < 3) { await wait(500 * 2 ** i); continue; }
      if (err.expired && at.source === 'profile') { resolved.delete(at.profile); err.message = `The credentials of the profile ${at.profile} have expired: sign in again with your usual command`; }
      if (err.expired && at.source === 'pasted' && !creds && pasted.get(at.project)?.creds === used) expire(at.project);
      throw err;
    }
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
      const mine = pasted.get(at.project), profiles = [...readProfiles(env)].map(([name, p]) => ({ name, region: p.region || '' }));
      return { profiles, env: !!fromEnv(), region: homeRegion(at), ready: at.source === 'pasted' ? !!mine?.creds : at.source === 'profile' ? profiles.some((p) => p.name === at.profile) : at.source === 'env' && !!fromEnv(), expired: at.source === 'pasted' && !!mine?.expired, who: mine?.creds && at.source === 'pasted' ? mine.who : null, expires: mine?.creds?.expires || 0 };
    },
    // Asks AWS whether they work before anything is kept. Without new text, pasted ones already here are checked again.
    async signIn({ text: pastedText = '', ...at }) {
      const creds = at.source === 'pasted' ? (String(pastedText).trim() ? parseCredentials(pastedText) : await credentials(at)) : await credentials(at);
      if (!fresh(creds)) throw fail('These credentials have already expired: get new ones', { expired: true });
      const who = await whoIs(at, creds);
      if (at.source === 'pasted') pasted.set(at.project, { creds, who, expired: false }); else pasted.delete(at.project);
      return { who, region: regionOf(homeRegion(at)) };
    },
    async signOut({ project }) { pasted.delete(project); resolved.clear(); return {}; },

    async queues(at) {
      const out = []; let nextToken;
      for (let i = 0; i < 10; i++) { const r = await call(at, 'DescribeJobQueues', nextToken ? { nextToken } : {}); out.push(...(r.jobQueues || []).map((q) => ({ name: q.jobQueueName, enabled: q.state !== 'DISABLED', status: q.status || '' }))); nextToken = r.nextToken; if (!nextToken) break; }
      return { queues: out.sort((a, b) => a.name.localeCompare(b.name)) };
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
  };
  const ask = async (op, args = {}) => { if (!Object.hasOwn(ops, op)) throw fail(`Unknown operation ${op}`); return ops[op]({ ...args, project: String(args.project || ''), profile: text(args.profile, 200), caFile: text(args.caFile, 4000), proxy: text(args.proxy, 1000) }); };
  // The secrets held now, for redaction (main/claude.js knownSecrets).
  ask.held = () => [...[...pasted.values()].map((s) => s.creds), ...resolved.values(), fromEnv()].filter(Boolean).flatMap((c) => [c.secret, c.token]).filter(Boolean);
  return ask;
}

let shared = null;
const aws = () => (shared ||= createAws());
function register(ipcMain) {
  ipcMain.handle('aws', async (_e, { op, ...args } = {}) => {
    try { return { ok: true, ...await aws()(op, args) }; } catch (err) { return { ok: false, error: err.message, signIn: !!err.signIn, expired: !!err.expired, denied: !!err.denied, missing: !!err.missing }; }
  });
}

module.exports = { createAws, parseCredentials, readProfiles, sign, detailOf, CALLS, heldSecrets: () => aws().held(), register };
