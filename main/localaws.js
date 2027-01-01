'use strict';
// Local AWS: runs a stand-in for AWS on this computer and creates queues, tables, buckets, secrets, parameters and topics in it, with test data.
// The stand-in is a program that the person downloaded (Floci), one of the Python on this computer (moto), or one that already runs here.
//
// This is the one place of the app that creates things through AWS's requests, so it can't reach the real AWS: every request goes to 127.0.0.1,
// signed with made-up keys (KEYS) that no account has. Nothing is downloaded: the stand-in gets no Docker either, which would fetch images.
//
// Def: { id: place id, kind: 'floci' | 'moto' | 'running', program, port, region, keep: what is in it stays when it stops, root: for relative paths, items: [Item] }
// Item: { id, kind, name } and, for a
//   queue: deadLetter: name, tries, file; table: key, keyType: 'S' | 'N' | 'B', sort, sortType, file; bucket: folder;
//   secret: value; parameter: value, secure; topic: queues: 'names, by commas' that get its messages
// Must not require Electron at load time (the command line uses it, through main/tasks.js).
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { sign } = require('./awssign');
const { killTree } = require('./killtree');

const KEYS = { key: 'test', secret: 'test' };
const HOST = '127.0.0.1'; // not localhost: AWS's Java library would put the bucket's name before that, which finds nothing
const DEFAULT_PORT = 4566;
const LIMITS = { start: 60_000, call: 20_000, file: 20 * 1024 * 1024, files: 1000, bytes: 200 * 1024 * 1024, log: 400 };
const fail = (message, more = {}) => Object.assign(new Error(message), more);
const running = new Map(); // place id → { def, url, proc, startedAt, version, results: [{ id, kind, name, state, note }], log: [line], stopping, ready: promise }
let tell = () => {}, home = () => path.join(os.homedir(), '.api-workbench'); // register() gives the app's own

// ---- what is asked of the stand-in

function request(port, { method = 'POST', path: at = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port, method, path: at, agent: false, timeout: LIMITS.call, headers: { ...headers, 'content-length': Buffer.byteLength(body) } }, (res) => {
      const parts = []; res.on('data', (d) => parts.push(d)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') })).on('error', reject);
    });
    req.on('timeout', () => req.destroy(fail('The stand-in didn\'t answer in time'))).on('error', reject).end(body);
  });
}
const SERVICES = {
  sqs: { type: 'application/x-amz-json-1.0', target: 'AmazonSQS' }, dynamodb: { type: 'application/x-amz-json-1.0', target: 'DynamoDB_20120810' },
  secretsmanager: { type: 'application/x-amz-json-1.1', target: 'secretsmanager' }, ssm: { type: 'application/x-amz-json-1.1', target: 'AmazonSSM' }, sns: { version: '2010-03-31' }, s3: {},
};
function client({ port, region }) {
  async function send(service, { method = 'POST', at = '/', headers = {}, body = '' }) {
    const signed = sign({ method, url: `http://${HOST}:${port}${at}`, headers, body, service, region, creds: KEYS });
    return request(port, { method, path: at, headers: signed, body });
  }
  const said = (r) => { let j = {}; try { j = JSON.parse(r.text); } catch { /* XML */ } return { code: String(j.__type || j.code || /<Code>([^<]+)/.exec(r.text)?.[1] || '').split('#').at(-1), message: j.message || j.Message || /<Message>([^<]+)/.exec(r.text)?.[1] || '' }; };
  const check = (r, what) => { if (r.status < 300) return r; const s = said(r); throw fail(`The stand-in refused ${what}: ${(s.message || s.code || `status ${r.status}`).slice(0, 300)}`, { code: s.code, status: r.status }); };
  return {
    async json(service, op, args) { const s = SERVICES[service]; return JSON.parse(check(await send(service, { headers: { 'content-type': s.type, 'x-amz-target': `${s.target}.${op}` }, body: JSON.stringify(args) }), op).text || '{}'); },
    async form(service, op, args) { return check(await send(service, { headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: new URLSearchParams({ Action: op, Version: SERVICES[service].version, ...args }).toString() }), op).text; },
    async s3(method, at, body = '', headers = {}) { return check(await send('s3', { method, at, body, headers }), `${method} ${at}`); },
  };
}
const missing = (err) => /NotFound|NonExistent|DoesNotExist|NoSuch/i.test(err.code || '') || err.status === 404;
const there = async (ask) => { try { return await ask(); } catch (err) { if (missing(err)) return null; throw err; } };

// ---- test data

const fromHome = (f) => f.replace(/^~(?=$|[\\/])/, () => os.homedir());
const fileAt = (def, f) => { const p = fromHome(String(f).trim()); if (!path.isAbsolute(p) && !def.root) throw fail(`${p} isn't a whole path, and there is no code folder to look for it in`); return path.resolve(def.root ? fromHome(def.root) : '/', p); };
// A JSON list, one JSON value a line, or what the AWS command line prints for a scan ({ "Items": [...] }) → [value]
function valuesOf(text) {
  const s = text.replace(/^\ufeff/, '').trim(); if (!s) return [];
  let v; try { v = JSON.parse(s); } catch (err) {
    const lines = s.split(/\r?\n/).filter((l) => l.trim()); if (lines.length < 2) throw err;
    try { return lines.map((l) => JSON.parse(l)); } catch { throw err; }
  }
  return Array.isArray(v) ? v : Array.isArray(v?.Items) ? v.Items : [v];
}
async function readValues(def, file) {
  const at = fileAt(def, file); let st; try { st = await fs.promises.stat(at); } catch { throw fail(`the file ${file} is missing`); }
  if (!st.isFile()) throw fail(`${file} is not a file`);
  if (st.size > LIMITS.file) throw fail(`${file} is larger than 20 MB`);
  const text = await fs.promises.readFile(at, 'utf8'); try { return valuesOf(text); } catch { throw fail(`${file} is not valid JSON`); } // what the parser says repeats the file
}

const TYPES = new Set(['S', 'N', 'B', 'SS', 'NS', 'BS', 'M', 'L', 'NULL', 'BOOL']);
const isTyped = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && TYPES.has(Object.keys(v)[0]);
function typed(v) {
  if (v === null) return { NULL: true };
  if (typeof v === 'string') return { S: v };
  if (typeof v === 'number') return { N: String(v) };
  if (typeof v === 'boolean') return { BOOL: v };
  if (Array.isArray(v)) return { L: v.map(typed) };
  return { M: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typed(x)])) };
}
// An item as DynamoDB takes it. One that is written that way already ({ "id": { "S": "1" } }) stays as it is.
function itemOf(v, it) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw fail(`${it.file} must hold a list of objects`);
  const all = Object.values(v), out = all.length && all.every(isTyped) ? { ...v } : typed(v).M;
  for (const [name, type] of [[it.key, it.keyType], [it.sort, it.sortType]]) {
    if (!name) continue;
    const has = out[name]; if (!has) throw fail(`an item in ${it.file} has no ${name}`);
    const [is] = Object.keys(has); if (is !== (type || 'S')) out[name] = (is === 'N' || is === 'S') && (type || 'S') !== 'B' ? { [type || 'S']: has[is] } : has; // 1 for a text key is "1"
  }
  return out;
}

async function filesIn(dir) {
  const out = []; let bytes = 0;
  const walk = async (d, base) => {
    for (const e of (await fs.promises.readdir(d, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === '.DS_Store' || e.name === 'Thumbs.db') continue;
      const at = path.join(d, e.name), key = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) { await walk(at, key); continue; }
      if (!e.isFile()) continue; // a link could lead anywhere
      bytes += (await fs.promises.stat(at)).size; out.push({ at, key });
      if (out.length > LIMITS.files || bytes > LIMITS.bytes) throw fail(`the folder holds more than ${LIMITS.files.toLocaleString('en-US')} files or 200 MB`);
    }
  };
  await walk(dir, ''); return out;
}

// ---- creating. Each gives back what to say about it; something that is there from an earlier run is left as it is.

const count = (n, what) => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;
const names = (text) => String(text || '').split(',').map((x) => x.trim()).filter(Boolean);
const queueArn = async (aws, name) => { const { QueueUrl } = await aws.json('sqs', 'GetQueueUrl', { QueueName: name }); return (await aws.json('sqs', 'GetQueueAttributes', { QueueUrl, AttributeNames: ['QueueArn'] })).Attributes.QueueArn; };
const KEPT = { state: 'kept', note: 'was there already, so it was left as it is' };
const CREATE = {
  async queue(aws, it, def) {
    if (await there(() => aws.json('sqs', 'GetQueueUrl', { QueueName: it.name }))) return KEPT;
    const values = it.file ? await readValues(def, it.file) : [], fifo = /\.fifo$/.test(it.name), Attributes = {};
    if (fifo) Object.assign(Attributes, { FifoQueue: 'true', ContentBasedDeduplication: 'true' });
    if (it.deadLetter) {
      const arn = await there(() => queueArn(aws, it.deadLetter)); if (!arn) throw fail(`the queue ${it.deadLetter} for failed messages isn't there: add it too`);
      Attributes.RedrivePolicy = JSON.stringify({ deadLetterTargetArn: arn, maxReceiveCount: String(it.tries || 3) });
    }
    const { QueueUrl } = await aws.json('sqs', 'CreateQueue', { QueueName: it.name, Attributes });
    for (const [i, v] of values.entries()) await aws.json('sqs', 'SendMessage', { QueueUrl, MessageBody: typeof v === 'string' ? v : JSON.stringify(v), ...(fifo && { MessageGroupId: 'test', MessageDeduplicationId: `test-${i}` }) });
    return { note: it.file ? count(values.length, 'message') : '' };
  },
  async table(aws, it, def) {
    if (await there(() => aws.json('dynamodb', 'DescribeTable', { TableName: it.name }))) return KEPT;
    if (!it.key) throw fail('a table needs the name of its key');
    const items = it.file ? (await readValues(def, it.file)).map((v) => itemOf(v, it)) : [], keys = [[it.key, it.keyType, 'HASH'], ...(it.sort ? [[it.sort, it.sortType, 'RANGE']] : [])];
    await aws.json('dynamodb', 'CreateTable', { TableName: it.name, BillingMode: 'PAY_PER_REQUEST', KeySchema: keys.map(([AttributeName, , KeyType]) => ({ AttributeName, KeyType })), AttributeDefinitions: keys.map(([AttributeName, t]) => ({ AttributeName, AttributeType: t || 'S' })) });
    for (const Item of items) await aws.json('dynamodb', 'PutItem', { TableName: it.name, Item });
    return { note: it.file ? count(items.length, 'item') : '' };
  },
  async bucket(aws, it, def) {
    const at = `/${encodeURIComponent(it.name)}`; if (await there(() => aws.s3('GET', `${at}?list-type=2&max-keys=1`))) return KEPT;
    let files = []; if (it.folder) { const dir = fileAt(def, it.folder); if (!fs.existsSync(dir)) throw fail(`the folder ${it.folder} is missing`); files = await filesIn(dir); }
    await aws.s3('PUT', at, def.region === 'us-east-1' ? '' : `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${def.region}</LocationConstraint></CreateBucketConfiguration>`);
    for (const f of files) await aws.s3('PUT', `${at}/${f.key.split('/').map(encodeURIComponent).join('/')}`, await fs.promises.readFile(f.at));
    return { note: it.folder ? count(files.length, 'file') : '' };
  },
  async secret(aws, it) {
    if (await there(() => aws.json('secretsmanager', 'DescribeSecret', { SecretId: it.name }))) return KEPT;
    await aws.json('secretsmanager', 'CreateSecret', { Name: it.name, SecretString: it.value || 'made-up', ClientRequestToken: crypto.randomUUID() }); return { note: '' };
  },
  async parameter(aws, it) {
    if (await there(() => aws.json('ssm', 'GetParameter', { Name: it.name }))) return KEPT;
    await aws.json('ssm', 'PutParameter', { Name: it.name, Value: it.value || 'made-up', Type: it.secure ? 'SecureString' : 'String' }); return { note: '' };
  },
  async topic(aws, it) {
    const arn = /<TopicArn>([^<]+)/.exec(await aws.form('sns', 'CreateTopic', { Name: it.name, ...(/\.fifo$/.test(it.name) && { 'Attributes.entry.1.key': 'FifoTopic', 'Attributes.entry.1.value': 'true' }) }))?.[1], to = names(it.queues);
    for (const q of to) { const queue = await there(() => queueArn(aws, q)); if (!queue) throw fail(`the queue ${q} isn't there: add it too`); await aws.form('sns', 'Subscribe', { TopicArn: arn, Protocol: 'sqs', Endpoint: queue }); }
    return { note: to.length ? `to ${to.join(', ')}` : '' };
  },
};
// A queue comes after the one for its failed messages, and a topic after the queues.
function inOrder(items) {
  const queues = new Map(items.filter((x) => x.kind === 'queue').map((x) => [x.name, x])), out = new Set();
  const put = (q, by = []) => { const to = queues.get(q.deadLetter); if (to && !by.includes(to)) put(to, [...by, q]); out.add(q); };
  for (const q of queues.values()) put(q);
  for (const x of items) if (x.kind !== 'topic') out.add(x);
  return [...out, ...items.filter((x) => x.kind === 'topic')];
}
async function create(def, results) {
  const aws = client(def);
  for (const it of inOrder(def.items || [])) {
    const r = { id: it.id, kind: it.kind, name: it.name, state: 'created', note: '' };
    try {
      if (!it.name?.trim()) throw fail('it has no name');
      if (!Object.hasOwn(CREATE, it.kind)) throw fail(`unknown kind ${it.kind}`);
      Object.assign(r, await CREATE[it.kind](aws, it, def));
    } catch (err) { Object.assign(r, { state: 'failed', note: err.message }); }
    results.push(r);
  }
}

// ---- starting and stopping

const answers = (port) => new Promise((resolve) => { const s = net.connect({ host: HOST, port }); const end = (v) => { s.destroy(); resolve(v); }; s.setTimeout(1000, () => end(false)).on('connect', () => end(true)).on('error', () => end(false)); });
const freeFrom = async (port) => { for (let p = port + 1; p < Math.min(port + 50, 65536); p++) if (!(await answers(p))) return p; return 0; };
const dataDir = (id) => path.join(home(), 'local-aws', String(id).replace(/[^\w-]/g, '_'));

// The program's environment: nothing of a real AWS sign-in goes to it.
const withoutAws = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(AWS_|FLOCI_|MOTO_)/i.test(k)));
function programOf(def) {
  const env = withoutAws(process.env), { port, region } = def;
  if (def.kind === 'moto') return { exe: def.program || (process.platform === 'win32' ? 'python' : 'python3'), args: ['-m', 'moto.server', '-H', HOST, '-p', String(port)], env: { ...env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' } };
  if (!def.program) throw fail('Choose the Floci program first', { setup: true });
  const file = fromHome(def.program); if (!fs.existsSync(file)) throw fail(`The Floci program isn't there any more: ${def.program}`, { setup: true });
  const dir = dataDir(def.id); fs.mkdirSync(dir, { recursive: true });
  return { exe: file, args: [], env: { ...env, QUARKUS_HTTP_HOST: HOST, FLOCI_PORT: String(port), FLOCI_BASE_URL: `http://${HOST}:${port}`, FLOCI_DEFAULT_REGION: region, FLOCI_STORAGE_MODE: def.keep ? 'persistent' : 'memory', FLOCI_STORAGE_PERSISTENT_PATH: dir,
    DOCKER_HOST: 'tcp://127.0.0.1:1', FLOCI_DOCKER_DOCKER_HOST: 'tcp://127.0.0.1:1' } }; // no Docker: it would download images
}
// An address of a stand-in that runs already → its port. Only this computer.
function portAt(address) {
  let u; try { u = new URL(/^https?:\/\//i.test(address) ? address : `http://${address}`); } catch { throw fail('Give its address, such as http://127.0.0.1:4566', { setup: true }); }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw fail('It must be an http address on this computer, such as http://127.0.0.1:4566', { setup: true });
  return Number(u.port) || 80;
}
const normal = (def) => ({ ...def, port: def.kind === 'running' ? portAt(String(def.address || '').trim()) : Number(def.port) || DEFAULT_PORT, region: /^[a-z]{2}(-[a-z]+){1,3}-\d{1,2}$/.test(def.region || '') ? def.region : 'us-east-1', items: def.items || [] });
const stateOf = (id) => { const r = running.get(id); return r ? { id, state: r.state, url: r.url, version: r.version, startedAt: r.startedAt, pid: r.proc?.pid || 0, results: r.results, kind: r.def.kind } : { id, state: 'stopped' }; };
const changed = (id) => tell('local-aws-state', stateOf(id));

// One that is left from an app that was ended by force is ended before the next start. Its number could be another program's by now, so what runs under it has to be the same.
const noteOf = (id) => path.join(dataDir(id), 'left.json');
const commandOf = (pid) => new Promise((resolve) => { const [exe, args] = process.platform === 'win32' ? ['tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']] : ['ps', ['-o', 'args=', '-p', String(pid)]]; execFile(exe, args, { windowsHide: true, timeout: 10_000 }, (err, out) => resolve(err ? '' : String(out))); });
const isThere = (pid) => { try { process.kill(pid, 0); return pid !== process.pid; } catch (err) { return err.code === 'EPERM'; } };
async function endLeftOver(def) {
  let note; try { note = JSON.parse(fs.readFileSync(noteOf(def.id), 'utf8')); } catch { return; }
  if (isThere(note.app)) return; // another window's, which goes on
  if (note.port === def.port && Number.isInteger(note.pid) && note.pid > 1 && note.file && await answers(def.port)) {
    const now = await commandOf(note.pid); // Windows tells only the program's name, which for moto is any Python
    if (process.platform === 'win32' ? note.kind === 'floci' && now.toLowerCase().includes(`"${note.file.toLowerCase()}"`) : now.includes(note.file) && (note.kind !== 'moto' || now.includes(`moto.server -H ${HOST} -p ${note.port}`))) {
      killTree({ pid: note.pid, kill() {} }); for (let i = 0; i < 50 && await answers(def.port); i++) await new Promise((r) => { setTimeout(r, 100); });
    }
  }
  fs.rmSync(noteOf(def.id), { force: true });
}
const KIND_NAME = { floci: 'Floci', moto: 'moto' };
// The program, once it answers on its port.
async function launch(def, r) {
  await endLeftOver(def);
  if (await answers(def.port)) throw fail(`Port ${def.port} is in use: another program answers on ${HOST}:${def.port}`, { portInUse: def.port, free: await freeFrom(def.port) });
  const { exe, args, env } = programOf(def), name = KIND_NAME[def.kind];
  const add = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { r.log.push(l.slice(0, 2000)); const v = /floci (\d[\w.-]*) native/.exec(l); if (v) r.version = v[1]; } r.log.splice(0, Math.max(0, r.log.length - LIMITS.log)); };
  const proc = r.proc = spawn(exe, args, { cwd: os.tmpdir(), env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  if (proc.pid) try { fs.mkdirSync(dataDir(def.id), { recursive: true }); fs.writeFileSync(noteOf(def.id), JSON.stringify({ app: process.pid, pid: proc.pid, port: def.port, kind: def.kind, file: path.basename(exe) })); } catch { /* only for the next start */ }
  let over = ''; proc.stdout.on('data', add); proc.stderr.on('data', add);
  proc.on('error', (err) => { over = err.code === 'ENOENT' ? `${exe} was not found` : err.message; });
  proc.on('exit', (code, signal) => { try { fs.rmSync(noteOf(def.id), { force: true }); } catch { /* only for the next start */ } over ||= `it ended ${signal ? `(${signal})` : `with code ${code}`}`; r.ended?.(over); });
  const end = Date.now() + LIMITS.start;
  while (!(await answers(def.port))) {
    if (over) throw fail(/No module named .?moto/.test(r.log.join('\n')) ? 'This Python has no moto. Install it with: pip install "moto[server]"' : /No module named .?(flask|werkzeug)/i.test(r.log.join('\n')) ? 'This Python has moto without its server. Install it with: pip install "moto[server]"' : `${name} didn't start: ${over}`, { log: true });
    if (r.stopping) throw fail('Stopped');
    if (Date.now() > end) throw fail(`${name} didn't answer within a minute`, { log: true });
    await new Promise((res) => { setTimeout(res, 150); });
  }
  if (over) throw fail(`${name} didn't start: ${over}`, { log: true });
}
const lastLogs = new Map(); // place id → the log of a run that is over

async function start(given) {
  const had = running.get(given.id); if (had) { await had.ready; return stateOf(given.id); }
  const def = normal(given), r = { def, url: `http://${HOST}:${def.port}`, proc: null, startedAt: Date.now(), version: '', results: [], log: [], stopping: false, state: 'starting' };
  for (const [id, x] of running) if (x.def.port === def.port && def.kind !== 'running') throw fail(`Port ${def.port} is in use by the Local AWS of another project`, { portInUse: def.port, free: await freeFrom(def.port), other: id });
  running.set(def.id, r); lastLogs.set(def.id, r.log); changed(def.id);
  r.ready = (async () => {
    if (def.kind === 'running') { if (!(await answers(def.port))) throw fail(`Nothing answers on ${r.url}: start your stand-in first`); } else await launch(def, r);
    await create(def, r.results);
    if (r.stopping) throw fail('Stopped');
    r.state = 'running';
    // It ended by itself, or something else ended it.
    r.ended = () => { if (running.get(def.id) === r) { running.delete(def.id); changed(def.id); } };
    if (r.proc && (r.proc.exitCode !== null || r.proc.signalCode)) { r.ended(); throw fail(`${KIND_NAME[def.kind]} ended by itself`, { log: true }); }
  })();
  try { await r.ready; } catch (err) { await end(r); if (running.get(def.id) === r) running.delete(def.id); changed(def.id); throw err; }
  changed(def.id);
  return stateOf(def.id);
}
function end(r) {
  const { proc } = r; r.stopping = true;
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode) return Promise.resolve();
  return new Promise((resolve) => { const hard = setTimeout(() => killTree(proc, 'SIGKILL'), 5000), give = setTimeout(resolve, 8000); proc.once('exit', () => { clearTimeout(hard); clearTimeout(give); resolve(); }); killTree(proc, 'SIGTERM'); });
}
async function stop(id) { const r = running.get(id); if (r) { r.ended = null; await end(r); if (running.get(id) === r) running.delete(id); changed(id); } return stateOf(id); }
// Everything in it goes, and the list is created again.
async function renew(def) {
  if (def.kind === 'running') throw fail('The app didn\'t start this stand-in, so it can\'t empty it');
  await stop(def.id); fs.rmSync(dataDir(def.id), { recursive: true, force: true }); return start(def);
}
// What was put on the list while it runs, or runs again as it failed before.
async function add({ id, root = '', items = [] }) {
  const r = running.get(id); if (r?.state !== 'running') throw fail('Local AWS isn\'t running');
  const results = []; await create({ ...r.def, root, items }, results);
  const again = new Set(results.map((x) => x.id)); r.results = [...r.results.filter((x) => !again.has(x.id)), ...results]; changed(id); return stateOf(id);
}
const stopAll = () => Promise.all([...running.keys()].map(stop));

// ---- for the programs that use it

// The environment of a task that uses it: the address and the made-up keys, and nothing that leads to a real sign-in or address.
function envFor(env, { url, region }) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^AWS_/i.test(k))), none = path.join(home(), 'local-aws', 'no-aws-files');
  return { ...out, AWS_ENDPOINT_URL: url, AWS_ACCESS_KEY_ID: KEYS.key, AWS_SECRET_ACCESS_KEY: KEYS.secret, AWS_REGION: region, AWS_DEFAULT_REGION: region, AWS_EC2_METADATA_DISABLED: 'true', AWS_CONFIG_FILE: none, AWS_SHARED_CREDENTIALS_FILE: none };
}
// Starts it when it isn't running. → { url, region, note, problems: [text] }
async function ready(def) {
  const s = await start(def), r = running.get(def.id), failed = s.results.filter((x) => x.state === 'failed');
  return { url: s.url, region: r.def.region, note: `Local AWS: AWS calls go to ${s.url}, with made-up keys`, problems: failed.map((x) => `Local AWS: the ${x.kind} ${x.name || ''} was not created: ${x.note}`) };
}

// ---- checking a program

async function checksum(file) { const h = crypto.createHash('sha256'); for await (const d of fs.createReadStream(file)) h.update(d); return h.digest('hex'); }
// The list of checksums that Floci publishes with each release, when it's next to the program → 'same' | 'different' | ''
function listed(file, sum) {
  let text; try { text = fs.readFileSync(path.join(path.dirname(file), 'sha256sums.txt'), 'utf8'); } catch { return ''; }
  return text.toLowerCase().includes(sum) ? 'same' : 'different';
}
// Starts it for a moment on a free port, with nothing in it. → { version, sum, listed }
async function check({ kind, program, address }) {
  if (kind === 'running') { const port = portAt(String(address || '').trim()); if (!(await answers(port))) throw fail(`Nothing answers on port ${port}`); return { version: '', sum: '', listed: '' }; }
  const file = kind === 'floci' ? fromHome(String(program || '')) : '', out = { sum: '', listed: '' };
  if (kind === 'floci') {
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw fail('Choose the Floci program first');
    out.sum = await checksum(file); out.listed = listed(file, out.sum);
    if (out.listed === 'different') throw fail('This file isn\'t the one in the sha256sums.txt next to it, so it wasn\'t started. Download both again from the same release.');
  }
  const r = { log: [], version: '', stopping: false }, def = normal({ id: `check-${crypto.randomUUID()}`, kind, program, port: await freeFrom(47000 + Math.floor(Math.random() * 1000)) });
  try { await launch(def, r); } catch (err) { throw fail(err.message, { lines: r.log.slice(-15) }); } finally { await end(r); fs.rmSync(dataDir(def.id), { recursive: true, force: true }); }
  return { ...out, version: r.version };
}

const OPS = {
  start, renew, add, check, stop: ({ id }) => stop(id), states: () => ({ all: [...running.keys()].map(stateOf) }), log: ({ id }) => ({ lines: lastLogs.get(id) || [] }),
  look: (opts) => require('./awsnames').look(opts),
};
function register(ipcMain) {
  const { app } = require('electron'); home = () => app.getPath('userData'); tell = require('./windows').broadcast;
  ipcMain.handle('local-aws', async (_e, { op, ...args } = {}) => {
    try { if (!Object.hasOwn(OPS, op)) throw fail(`Unknown operation ${op}`); return { ok: true, ...await OPS[op](args) }; } catch (err) { return { ok: false, error: err.message, portInUse: err.portInUse || 0, free: err.free || 0, setup: !!err.setup, log: !!err.log, lines: err.lines || [] }; }
  });
  app.on('before-quit', () => { stopAll(); });
}
const urlOf = (id) => (running.get(id)?.state === 'running' ? { url: running.get(id).url, region: running.get(id).def.region } : null);

module.exports = { start, stop, renew, add, check, ready, envFor, stateOf, urlOf, stopAll, valuesOf, itemOf, inOrder, portAt, KEYS, register };
