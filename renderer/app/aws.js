// AWS Batch and CloudWatch logs: their state, one per project for the session (asking AWS: main/aws.js; drawing: views/aws.js and
// views/cloudwatch.js; doing: actions/aws.js and actions/cloudwatch.js).
// Project.aws: { source: how to sign in, '' | 'pasted' | 'profile' | 'env'; profile; region ('' = the profile's or the environment's);
//   filesDir: the folder with the AWS config and credentials files ('' = ~/.aws); queue; jobName: what job names begin with;
//   logGroups: names of the log groups kept in the list; caFile, proxy: only when the company network needs them }.
// Credentials are never here: main/aws.js holds them in memory.
export const AWS_DEFAULTS = { source: '', profile: '', region: '', filesDir: '', queue: '', jobName: '', logGroups: [], caFile: '', proxy: '' };

// How a project (or none) signs in, as main/aws.js is asked
export const signInOf = (p) => ({ project: p.id, source: p.aws.source, profile: p.aws.profile, region: p.aws.region, filesDir: p.aws.filesDir, caFile: p.aws.caFile, proxy: p.aws.proxy });

const states = new Map();
const fresh = () => ({
  me: null,                          // main/aws.js state(): { ready, expired, who, region, expires, profiles: [{ name, region, sso }], files, env }
  read: {},                          // the pages ('aws', 'cloudwatch') that have asked for what they show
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
export const sizeText = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} kB`);

export const SHOW = [['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['RUNNING', 'Running'], ['RUNNABLE', 'Waiting for a place to run'], ['PENDING', 'Waiting for other jobs'], ['STARTING', 'Starting'], ['SUBMITTED', 'Submitted'], ['FAILED', 'Failed'], ['SUCCEEDED', 'Succeeded']];
export const isOver = (status) => status === 'SUCCEEDED' || status === 'FAILED';
export const STYLE = { SUCCEEDED: 'success', FAILED: 'failed', RUNNING: 'running', STARTING: 'running' }; // as a GitLab status is drawn
export const jobWord = (status) => String(status || '').toLowerCase();
// Newest first; a job that is listed twice keeps its latest state.
export const mergeJobs = (a, b) => [...new Map([...a, ...b].map((j) => [j.id, j])).values()].sort((x, y) => y.created - x.created);
const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
export const logText = (lines, times) => lines.map(([at, t]) => (times ? `${at ? clock(at) : '--:--:--'}  ${t}` : t)).join('\n');
