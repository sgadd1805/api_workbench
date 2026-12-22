// AWS Batch: its state, one per project for the session (asking AWS: main/aws.js; drawing: views/aws.js; doing: actions/aws.js).
// Project.aws: { source: how to sign in, '' | 'pasted' | 'profile' | 'env'; profile; region ('' = the profile's or the environment's);
//   queue; jobName: what job names begin with; caFile, proxy: only when the company network needs them }.
// Credentials are never here: main/aws.js holds them in memory.
export const AWS_DEFAULTS = { source: '', profile: '', region: '', queue: '', jobName: '', caFile: '', proxy: '' };

const states = new Map();
const fresh = () => ({
  me: null,                          // main/aws.js state(): { ready, expired, who, region, expires, profiles, env }
  queues: null, queuesError: '',
  show: 'day', list: { items: null, next: '', loading: false, error: '' },
  open: null,                        // { id, back: id of the job this one is part of, item, error, children, log: { stream, group, region, lines, older, newer, loading, error }, times }
});
export function awsState(projectId) { if (!states.has(projectId)) states.set(projectId, fresh()); return states.get(projectId); }

export const SHOW = [['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['RUNNING', 'Running'], ['RUNNABLE', 'Waiting for a place to run'], ['PENDING', 'Waiting for other jobs'], ['STARTING', 'Starting'], ['SUBMITTED', 'Submitted'], ['FAILED', 'Failed'], ['SUCCEEDED', 'Succeeded']];
export const isOver = (status) => status === 'SUCCEEDED' || status === 'FAILED';
export const STYLE = { SUCCEEDED: 'success', FAILED: 'failed', RUNNING: 'running', STARTING: 'running' }; // as a GitLab status is drawn
export const jobWord = (status) => String(status || '').toLowerCase();
// Newest first; a job that is listed twice keeps its latest state.
export const mergeJobs = (a, b) => [...new Map([...a, ...b].map((j) => [j.id, j])).values()].sort((x, y) => y.created - x.created);
const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
export const logText = (lines, times) => lines.map(([at, t]) => (times ? `${at ? clock(at) : '--:--:--'}  ${t}` : t)).join('\n');
