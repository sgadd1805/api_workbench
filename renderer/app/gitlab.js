// GitLab's state, one per project for the session (reading: main/gitlab.js; drawing: views/gitlab.js; doing: actions/gitlab.js).
const states = new Map();

const list = (query) => ({ items: null, next: 0, total: null, loading: false, error: '', query });
const fresh = () => ({
  servers: null, place: null,       // where this project is: { server, path }; hosts: what its remotes name when no server fits
  hosts: [], error: '',
  // Merge requests start with your own (without a token there is no "you", and main/gitlab.js then reads everyone's).
  tab: 'mrs', lists: { mrs: list({ state: 'opened', mine: 'author', search: '' }), pipelines: list({ ref: '', status: '' }), issues: list({ state: 'opened', mine: '', search: '' }) },
  open: null,                       // what the page shows: { kind: 'mr' | 'issue', iid, tab, item, talk, files, commits, runs, error } or { kind: 'pipeline', id, item, log, error }
  diff: null, filter: '', split: false, picked: new Set(), // the open file of a merge request, as in branches.js
});
export function gitlabState(projectId) { if (!states.has(projectId)) states.set(projectId, fresh()); return states.get(projectId); }

export const forgetServers = () => { for (const st of states.values()) st.servers = null; };
export const filesOf = (st) => { const q = st.filter.toLowerCase(); return (st.open?.files?.files || []).filter((f) => !q || f.path.toLowerCase().includes(q) || f.from.toLowerCase().includes(q)); };
export const TOO_LARGE = 'GitLab leaves this file\'s changes out: they are too large. "Open in GitLab" may show them.';

const GOING = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'canceling']);
export const isGoing = (status) => GOING.has(status);
export const statusWord = (s) => ({ waiting_for_resource: 'waiting', success: 'passed', opened: 'open' })[s] || String(s || '').replace(/_/g, ' ');
// Jobs by stage, in the order they were made.
export function stagesOf(jobs) { const by = new Map(); for (const j of jobs) by.set(j.stage, [...(by.get(j.stage) || []), j]); return [...by].map(([name, all]) => ({ name, jobs: all.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) })); }
export function took(seconds) { if (seconds == null) return ''; const s = Math.round(seconds), m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : m ? `${m} min ${s % 60} s` : `${s} s`; }
// Why it can't be merged yet, in words.
const CAN = { mergeable: 'Ready to merge', can_be_merged: 'Ready to merge', not_approved: 'Needs approval', draft_status: 'Draft', ci_must_pass: 'Its pipeline has to pass', ci_still_running: 'Its pipeline is still running', discussions_not_resolved: 'Has open threads', conflict: 'Has conflicts', cannot_be_merged: 'Has conflicts', need_rebase: 'Needs a rebase', requested_changes: 'Changes were requested', blocked_status: 'Blocked by another merge request' };
export const canMerge = (m) => (m.state !== 'opened' ? '' : m.conflicts ? 'Has conflicts' : CAN[m.can] || '');
// Files put into a text are written /uploads/…, which counts from the project's page. site: the page the text is on.
export const withUploads = (text, site) => String(text || '').replace(/(\]\(<?)(\/uploads\/)/g, (_m, a, b) => a + site.split('/-/')[0] + b);
