// AWS Batch, CloudWatch logs, S3 files and SQS queues: their state, one per project for the session (asking AWS: main/aws.js; drawing: views/aws.js,
// cloudwatch.js, s3.js and sqs.js; doing: the same names in actions/).
// Project.aws: { source: how to sign in, '' | 'pasted' | 'profile' | 'env'; profile; region ('' = the profile's or the environment's);
//   filesDir: the folder with the AWS config and credentials files ('' = ~/.aws); queue; jobName: what job names begin with; closeMinutes: how soon a scheduled start is close to a run ('' = 60, jobschedules.js);
//   logGroups, s3Places ('bucket/folder/'), sqsQueues, dynamoTables: names of what is kept at the top of those pages' lists; caFile, proxy: only when the company network needs them }.
// Credentials are never here: main/aws.js holds them in memory.
import { csvRows } from '../shared/csv.js';
import { freshDdb } from './dynamo.js';
import { freshSchedules } from './jobschedules.js';

export const AWS_DEFAULTS = { source: '', profile: '', region: '', filesDir: '', queue: '', jobName: '', closeMinutes: '', logGroups: [], s3Places: [], sqsQueues: [], dynamoTables: [], caFile: '', proxy: '' };

// How a project (or none) signs in, as main/aws.js is asked
export const signInOf = (p) => ({ project: p.id, source: p.aws.source, profile: p.aws.profile, region: p.aws.region, filesDir: p.aws.filesDir, caFile: p.aws.caFile, proxy: p.aws.proxy });

// Places whose AWS pages show Local AWS (localaws.js) instead, for this session. The sign-in above stays, and alerts keep using it.
const locals = new Set();
export const showsLocal = (id) => locals.has(id);
export const showLocal = (id, on) => { if (on) locals.add(id); else locals.delete(id); };
export const pageSignIn = (p) => (locals.has(p.id) ? { project: p.id, source: 'local', profile: '', region: '', filesDir: '', caFile: '', proxy: '' } : signInOf(p));

const states = new Map();
// What S3, SQS, DynamoDB (dynamo.js) and Job schedules (jobschedules.js) show. s3.open: newFolder(); sqs.open: newQueueView()
export const freshStores = () => ({ s3: { find: '', typed: {}, buckets: null, next: '', error: '', loading: false, open: null }, sqs: { find: '', typed: {}, queues: null, next: '', error: '', problem: '', loading: false, open: null }, ddb: freshDdb(), sched: freshSchedules() });
const fresh = () => ({
  ...freshStores(),
  me: null,                          // main/aws.js state(): { ready, expired, who, region, expires, profiles: [{ name, region, sso }], files, env }
  read: {},                          // the pages ('aws', 'cloudwatch', 's3', 'sqs', 'ddb', 'jobschedules') that have asked for what they show
  sso: false, signInError: '', busy: '', // single sign-on would help; why signing in failed; what is being waited for
  queues: null, queuesError: '',
  show: 'day', list: { items: null, next: '', loading: false, error: '' },
  logs: { find: '', typed: {}, groups: null, next: '', error: '', loading: false, open: null }, // CloudWatch; open: newLogView()
  open: null,                        // { id, back: id of the job this one is part of, item, error, children, log: { stream, group, region, lines, older, newer, loading, error }, times }
});
export function awsState(projectId) { if (!states.has(projectId)) states.set(projectId, fresh()); return states.get(projectId); }

// An open log group. from: since when (ms), kept while reading on. next: there is more to read. lines: [when, text, stream, id].
// typed: what is in the filter fields and not asked for yet.
export const newLogView = (group, { since = '900', filter = '', stream = '', follow = true, streams = false } = {}) => ({ group, since, filter, stream, follow, streams, from: 0, lines: null, next: '', error: '', loading: false, typed: {} });
export const SINCE = [['300', 'Last 5 minutes'], ['900', 'Last 15 minutes'], ['3600', 'Last hour'], ['10800', 'Last 3 hours'], ['43200', 'Last 12 hours'], ['86400', 'Last 24 hours'], ['604800', 'Last 7 days']];
export const MOST_LINES = 20_000; // on screen; older ones go when following brings new ones
export const LATE = 30_000; // ms: lines can reach CloudWatch out of order, so following asks again for the last bit
// What following brought, put in order after what's there, without the lines that were there.
export function addLines(have, more) {
  const known = new Set(have.map((l) => l[3])), fresh = more.filter((l) => !known.has(l[3])); if (!fresh.length) return have;
  return [...have, ...fresh].sort((a, b) => a[0] - b[0]).slice(-MOST_LINES);
}
const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock(ms)}`; };
export const eventText = (lines, streams) => lines.map(([at, t, stream]) => `${stamp(at)}  ${streams ? `${stream}  ` : ''}${t}`).join('\n');
export const sizeText = (n) => (n < 1e3 ? `${n} B` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} kB`);

export const SHOW = [['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['RUNNING', 'Running'], ['RUNNABLE', 'Waiting for a place to run'], ['PENDING', 'Waiting for other jobs'], ['STARTING', 'Starting'], ['SUBMITTED', 'Submitted'], ['FAILED', 'Failed'], ['SUCCEEDED', 'Succeeded']];
export const isOver = (status) => status === 'SUCCEEDED' || status === 'FAILED';
export const STYLE = { SUCCEEDED: 'success', FAILED: 'failed', RUNNING: 'running', STARTING: 'running' }; // as a GitLab status is drawn
export const jobWord = (status) => String(status || '').toLowerCase();
// Newest first; a job that is listed twice keeps its latest state.
export const mergeJobs = (a, b) => [...new Map([...a, ...b].map((j) => [j.id, j])).values()].sort((x, y) => y.created - x.created);
const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
export const logText = (lines, times) => lines.map(([at, t]) => (times ? `${at ? clock(at) : '--:--:--'}  ${t}` : t)).join('\n');

// ---- S3
// An open folder. begins: what names in it begin with. file: the open file { key, size, changed, text (null: not text), cut, zip, type, read, saving }
export const newFolder = (bucket, prefix = '') => ({ bucket, prefix, begins: '', sort: 'name', typed: {}, folders: [], files: null, next: '', error: '', loading: false, plain: false, file: null });
export const baseName = (key) => key.split('/').filter(Boolean).at(-1) || key;
export const downloadText = (s) => `${sizeText(s.bytes)}${s.total ? ` of ${sizeText(s.total)}` : ''}`;
export const s3Address = (bucket, key) => `s3://${bucket}/${key}`;
// 's3://bucket/a/b.csv', 'bucket' or 'bucket/a/' → { bucket, prefix } of a folder or { bucket, key }, or null
export function placeOf(address) {
  const m = /^(?:s3[an]?:\/\/)?([\w.-]{3,255})(?:\/(.*))?$/i.exec(String(address || '').trim()); if (!m) return null;
  const rest = m[2] || ''; return !rest || rest.endsWith('/') ? { bucket: m[1], prefix: rest } : { bucket: m[1], key: rest };
}
// Addresses in text that is already escaped become links. A quote, comma or bracket ends one, as does a placeholder.
export const linkS3 = (html) => html.replace(/\bs3[an]?:\/\/[\w.-]{3,255}(?:\/(?:&amp;|[^\s"'<>,;&()[\]{}|$*])*)?/g, (a) => `<button class="link-btn mono" data-action="s3-address" data-id="${a}" title="Open it on the S3 files page">${a}</button>`);
// A .csv or .tsv's rows, by the separator its first line has most of; null for other files
export function fileRows(key, text) {
  if (!/\.(csv|tsv)(\.gz)?$/i.test(key)) return null;
  const line = text.slice(0, 5000).split(/\r?\n/)[0], sep = [',', ';', '\t', '|'].map((c) => [c, line.split(c).length]).sort((a, b) => b[1] - a[1])[0][0], rows = csvRows(text, sep);
  return rows.length ? rows : null;
}
// JSON is set out over lines, each value as it was written: 48.20 and very large numbers stay what they are.
export function prettyText(text) {
  if (!/^\s*[[{]/.test(text)) return text;
  try { JSON.parse(text); } catch { return text; }
  const out = [], tokens = text.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g); let depth = 0;
  const line = () => `\n${'  '.repeat(depth)}`;
  tokens.forEach((t, i) => {
    if (t === '{' || t === '[') { depth++; out.push(t, /[}\]]/.test(tokens[i + 1][0]) ? '' : line()); } else if (t === '}' || t === ']') { depth--; out.push(/^[{[]$/.test(tokens[i - 1]) ? '' : line(), t); } else out.push(t === ',' ? `,${line()}` : t === ':' ? ': ' : t);
  });
  return out.join('');
}

// ---- SQS
// An open queue. queue: its address, ARN or name; item: main/awsstore.js queue(); age: seconds, null when not known, undefined before it was asked;
// messages: what the last look brought, message: the id of the one that is shown
export const newQueueView = (queue) => ({ queue, item: null, error: '', age: undefined, ageError: '', agedAt: 0, messages: null, message: '', about: 0, lookedAt: 0, looking: false, lookError: '' });
export function lastedText(seconds) {
  const s = Math.round(seconds), d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  return d ? [`${d} ${d === 1 ? 'day' : 'days'}`, h && `${h} h`].filter(Boolean).join(' ') : h ? [`${h} h`, m && `${m} min`].filter(Boolean).join(' ') : m ? [`${m} min`, s % 60 && `${s % 60} s`].filter(Boolean).join(' ') : `${s} s`;
}
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
export const messagesText = (list) => `${JSON.stringify(list.map((m) => ({ id: m.id, sent: iso(m.sent), firstReceived: iso(m.first), received: m.times, ...(m.group && { group: m.group }), ...(m.from && { from: m.from }), attributes: Object.fromEntries(m.attributes), body: m.body })), null, 2)}\n`;
