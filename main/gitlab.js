'use strict';
// GitLab, gitlab.com or your own: merge requests with their diffs and discussions, pipelines with job logs, and issues.
// It only reads (every call is a GET), so a token with the scope read_api is enough. The servers are in main/connections.js.
const { cleanUrl, get } = require('./connections');

const PER = 50, LOG_BYTES = 3e6, MOST_PAGES = 20;

// git@host:group/project.git, ssh://git@host:22/group/project.git, https://host/group/project.git → { host, path }
function fromRemote(url) {
  const u = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)(:\d+)?\/(.+)$/i.exec(url), s = !u && /^(?:[^@/\s]+@)?([^:/\\\s]{2,}):(?!\/\/)(.+)$/.exec(url);
  if (!u && !s) return null;
  const tidy = (p) => p.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return u ? { host: u[2].toLowerCase() + (/^http/i.test(u[1]) ? u[3] || '' : ''), path: tidy(u[4]) } : { host: s[1].toLowerCase(), path: tidy(s[2]) };
}
// The server a remote is on, and the project's path there. ssh uses other ports, and sometimes ssh.<host> or altssh.<host>.
function placeOf(remote, servers) {
  const r = fromRemote(remote); if (!r) return null;
  for (const s of servers) {
    const u = new URL(s.url), under = u.pathname.replace(/^\/+|\/+$/g, '');
    if (![u.host, u.hostname, `ssh.${u.hostname}`, `altssh.${u.hostname}`].includes(r.host)) continue;
    return { server: s.id, path: under && r.path.startsWith(`${under}/`) ? r.path.slice(under.length + 1) : r.path };
  }
  return null;
}

// GitLab's diffs come per file and without the lines git puts above them.
function patchOf(d) {
  if (d.too_large || (d.collapsed && !d.diff)) return null;
  const a = d.old_path, b = d.new_path;
  return [`diff --git a/${a} b/${b}`, ...(d.new_file ? [`new file mode ${d.b_mode || '100644'}`] : d.deleted_file ? [`deleted file mode ${d.a_mode || '100644'}`] : []), ...(d.renamed_file ? [`rename from ${a}`, `rename to ${b}`] : []),
    ...(/^@@/.test(d.diff) ? [`--- ${d.new_file ? '/dev/null' : `a/${a}`}`, `+++ ${d.deleted_file ? '/dev/null' : `b/${b}`}`] : []), d.diff || ''].join('\n');
}
function fileOf(d) {
  let added = 0, removed = 0;
  for (const l of (d.diff || '').split('\n')) if (l[0] === '+') added++; else if (l[0] === '-') removed++;
  const patch = patchOf(d);
  return { path: d.new_path, from: d.renamed_file ? d.old_path : '', status: d.new_file ? 'A' : d.deleted_file ? 'D' : d.renamed_file ? 'R' : 'M', added: patch == null ? null : added, removed: patch == null ? null : removed, patch };
}

const person = (u) => (u ? { name: u.name || u.username || '', user: u.username || '' } : null);
const people = (list) => (list || []).map(person);
const pipelineOf = (p) => p && { id: p.id, status: p.status, ref: p.ref, sha: p.sha, source: p.source, name: p.name || '', created: p.created_at, updated: p.updated_at, url: p.web_url };
const mrOf = (m) => ({ iid: m.iid, title: m.title, state: m.state, draft: !!(m.draft ?? m.work_in_progress), author: person(m.author), from: m.source_branch, to: m.target_branch, created: m.created_at, updated: m.updated_at, labels: m.labels || [], comments: m.user_notes_count || 0, url: m.web_url });
const issueOf = (i) => ({ iid: i.iid, title: i.title, state: i.state, author: person(i.author), assignees: people(i.assignees), created: i.created_at, updated: i.updated_at, due: i.due_date || '', milestone: i.milestone?.title || '', labels: i.labels || [], comments: i.user_notes_count || 0, url: i.web_url });
const noteOf = (n) => ({ author: person(n.author), at: n.created_at, body: n.body || '', system: !!n.system, resolvable: !!n.resolvable, resolved: !!n.resolved, file: n.position?.new_path || n.position?.old_path || '', line: n.position?.new_line || n.position?.old_line || 0 });
const jobOf = (j) => ({ id: j.id, name: j.name, stage: j.stage, status: j.status, started: j.started_at, finished: j.finished_at, seconds: j.duration, mayFail: !!j.allow_failure, why: j.failure_reason || '', url: j.web_url });

// A job's log as text: no colours, no marks where a section starts, and of a line that was written over only what was left.
// Newer runners put a time before each line; with a + the line goes on where the one before stopped.
const cleanLog = (text) => text.replace(/\r?\n\d{4}-\d\d-\d\dT[\d:.]+Z \d\d[OE]\+/g, '').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z \d\d[OE] ?/gm, '').replace(/section_(?:start|end):\d+:[^\r\n]*\r?/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r+\n/g, '\n').replace(/^.*\r(?=[^\n])/gm, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');

const WHY = { 401: 'GitLab does not accept the token: it may have expired or been revoked', 403: 'The token is not allowed to see this. It needs the scope read_api, and you need access to the project.', 429: 'GitLab asks to wait a moment: too many questions in a short time' };

function createGitlab({ store, remotes = async () => [] }) {
  const base = (c) => `${c.url}/api/v4`;
  async function raw(c, path, opts = {}) {
    const r = await get(c, base(c) + path, { ...opts, headers: c.token ? { 'private-token': c.token } : {} });
    if (r.status >= 200 && r.status < 300) return r;
    let said = ''; try { const j = JSON.parse(r.body.toString('utf8')); said = String(j.error_description || (typeof j.message === 'string' ? j.message : '') || j.error || ''); } catch { /* a page, not an answer */ }
    const why = r.status === 401 && !c.token ? 'This needs a token: add one to the server' : r.status === 404 ? `Not found${c.token ? ', or your token may not see it' : '. A project that is not public needs a token.'}` : WHY[r.status] || `GitLab answered ${r.status}${said ? `: ${said}` : ''}`;
    throw Object.assign(new Error(why), { status: r.status });
  }
  const parse = (r) => { try { return JSON.parse(r.body.toString('utf8')); } catch { throw new Error('This is not GitLab\'s answer: is the address right, or is there a sign-in page in between?'); } };
  const query = (o) => { const q = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null && v !== false)).toString(); return q ? `?${q}` : ''; };
  const one = async (c, path, q = {}) => parse(await raw(c, path + query(q)));
  async function page(c, path, q = {}) { const r = await raw(c, path + query({ per_page: PER, ...q })), list = parse(r); if (!Array.isArray(list)) throw new Error('GitLab answered something unexpected'); return { list, next: Number(r.headers['x-next-page']) || 0, total: r.headers['x-total'] == null ? null : Number(r.headers['x-total']) }; }
  // Every page, up to a point. more: there was more.
  async function every(c, path, q = {}) { const out = []; let at = 1; for (let i = 0; at && i < MOST_PAGES; i++) { const p = await page(c, path, { per_page: 100, ...q, page: at }); out.push(...p.list); at = p.next; } return { list: out, more: !!at }; }

  const number = (n) => { if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Bad number'); return n; };
  const at = (path) => { if (typeof path !== 'string' || !path || path.length > 500) throw new Error('No project'); return `/projects/${encodeURIComponent(path)}`; };
  const words = (s) => String(s || '').trim().slice(0, 200);
  // What a list can be narrowed to. mine: what is yours or waits for you.
  const listed = ({ state = '', search = '', labels = '', page: n = 1, mine = '', source = '' }, me) => ({ source_branch: words(source), state: /^\w+$/.test(state) ? state : '', search: words(search), labels: words(labels), page: number(n), order_by: 'updated_at',
    ...(mine && me ? { author: { author_username: me }, assigned: { assignee_username: me }, review: { reviewer_username: me } }[mine] : {}) });

  // A pipeline by its number in the project. GitLab can be asked for it since 19.6; an older one ignores the question and lists its newest, so the
  // list, newest first, is halved until the number is found. Child pipelines have numbers too, but are in a list of their own there.
  async function byNumber(c, path, n) {
    const where = `${at(path)}/pipelines`, has = (list) => list.find((p) => p.iid === n);
    const asked = await page(c, where, { per_page: 100, 'iids[]': n }), hit = has(asked.list); if (hit || !asked.list.length) return hit || null;
    for (const source of ['', 'parent_pipeline']) {
      const read = async (i) => (await page(c, where, { per_page: 100, page: i, source })).list, first = source ? await read(1) : asked.list, top = first[0]?.iid || 0; if (has(first)) return has(first);
      for (let low = 2, high = Math.ceil((top - n + 1) / 100); low <= high;) {
        const mid = (low + high) >> 1, list = await read(mid); if (has(list)) return has(list);
        if (list.length && list.at(-1).iid > n) low = mid + 1; else if (!list.length || list[0].iid < n) high = mid - 1; else break;
      }
    }
    return null;
  }

  const ops = {
    servers: async () => ({ servers: await store.list('gitlab') }),
    // Checks the address and the token before keeping them.
    async connect({ id = '', url, token = '', caFile = '', proxy = '', clearToken = false }) {
      const clean = cleanUrl(String(url || '')).replace(/\/api\/v\d+$/, ''), old = id ? await store.find(id).catch(() => null) : null;
      const c = { url: clean, caFile: String(caFile), proxy: String(proxy), token: clearToken ? '' : String(token).trim() || (old?.url === clean ? old.token : '') };
      let user = '';
      if (c.token) user = (await one(c, '/user')).username || ''; else await page(c, '/projects', { per_page: 1, simple: true });
      return { server: await store.put({ ...c, id, kind: 'gitlab', user, clearToken }) };
    },
    async keep({ id, url, caFile, proxy }) { return { server: await store.keep({ id: id || '', kind: 'gitlab', url: url || '', caFile, proxy }) }; }, // from a setup file, without contacting it
    async disconnect({ id }) { await store.remove(id); return {}; },
    // Which project on which server a folder's repository is.
    async find({ folder }) {
      const servers = await store.list('gitlab'), urls = await remotes(String(folder || ''));
      for (const r of [...urls].sort((x, y) => (y.name === 'origin') - (x.name === 'origin'))) { const p = placeOf(r.url, servers); if (p) return { place: p, servers }; }
      return { place: null, servers, hosts: [...new Set(urls.map((r) => fromRemote(r.url)?.host).filter(Boolean))] };
    },
    async project({ c, path }) { const p = await one(c, at(path)); return { project: { name: p.name_with_namespace, path: p.path_with_namespace, url: p.web_url, branch: p.default_branch } }; },

    async mrs({ c, path, ...q }) { const r = await page(c, `${at(path)}/merge_requests`, { scope: 'all', ...listed(q, c.user) }); return { list: r.list.map(mrOf), next: r.next, total: r.total }; },
    // Open merge requests of every project that wait for the token's owner to review them. seen: how many more they have reviewed already.
    async reviews({ c }) {
      if (!c.user) return { list: [], seen: 0, more: false };
      const r = await page(c, '/merge_requests', { scope: 'all', state: 'opened', reviewer_username: c.user, order_by: 'updated_at' }), list = []; let seen = 0;
      for (let i = 0; i < r.list.length; i += 8) {
        await Promise.all(r.list.slice(i, i + 8).map(async (m, k) => {
          // How far the review is: only this says it, and older servers don't. Then the merge request is listed.
          const all = await one(c, `/projects/${number(m.project_id)}/merge_requests/${number(m.iid)}/reviewers`).catch(() => null), mine = Array.isArray(all) ? all.find((x) => x.user?.username === c.user) : null;
          if (mine && !['unreviewed', 'review_started', 'unapproved'].includes(mine.state || 'unreviewed')) { seen++; return; }
          list[i + k] = { ...mrOf(m), path: String(m.references?.full || '').replace(/!\d+$/, ''), asked: mine?.created_at || m.created_at };
        }));
      }
      return { list: list.filter(Boolean), seen, more: !!r.next };
    },
    // Merge requests the token's owner opened, in every project, that changed since a time.
    async mine({ c, since }) {
      if (!c.user) return { list: [], more: false };
      const r = await every(c, '/merge_requests', { scope: 'all', author_username: c.user, updated_after: new Date(+since || 0).toISOString(), order_by: 'updated_at' });
      return { list: r.list.map((m) => ({ ...mrOf(m), path: String(m.references?.full || '').replace(/!\d+$/, ''), merged: m.merged_at || '', closed: m.closed_at || '' })), more: r.more };
    },
    // Pipelines that changed since a time: those of the default branch and the token owner's own, or everyone's on every branch.
    async builds({ c, path, since, every: all = false }) {
      const where = `${at(path)}/pipelines`, q = { updated_after: new Date(+since || 0).toISOString() };
      if (all) { const r = await every(c, where, q); return { list: r.list.map(pipelineOf), branch: '', more: r.more }; }
      const branch = (await one(c, at(path))).default_branch || '', none = { list: [], more: false };
      const [main, mine] = await Promise.all([branch ? every(c, where, { ...q, ref: branch }) : none, c.user ? every(c, where, { ...q, username: c.user }) : none]);
      const own = new Set(mine.list.map((p) => p.id));
      return { list: [...new Map([...main.list, ...mine.list].map((p) => [p.id, { ...pipelineOf(p), mine: own.has(p.id) }])).values()].sort((a, b) => b.id - a.id), branch, more: main.more || mine.more };
    },
    async mr({ c, path, iid }) {
      const m = await one(c, `${at(path)}/merge_requests/${number(iid)}`);
      return { item: { ...mrOf(m), text: m.description || '', sha: m.sha || '', assignees: people(m.assignees), reviewers: people(m.reviewers), milestone: m.milestone?.title || '', merged: m.merged_at || '', mergedBy: person(m.merge_user || m.merged_by), closed: m.closed_at || '', conflicts: !!m.has_conflicts, can: m.detailed_merge_status || m.merge_status || '', files: m.changes_count || '', pipeline: pipelineOf(m.head_pipeline || m.pipeline) } };
    },
    async mrFiles({ c, path, iid }) {
      const where = `${at(path)}/merge_requests/${number(iid)}`;
      try { const r = await every(c, `${where}/diffs`); return { files: r.list.map(fileOf), more: r.more }; } catch (err) {
        if (err.status !== 404) throw err;
        const m = await one(c, `${where}/changes`); return { files: (m.changes || []).map(fileOf), more: !!m.overflow }; // before GitLab 15.7
      }
    },
    async mrCommits({ c, path, iid }) { const r = await every(c, `${at(path)}/merge_requests/${number(iid)}/commits`); return { commits: r.list.map((x) => ({ hash: x.id, subject: x.title, author: x.author_name, date: x.committed_date || x.created_at, url: x.web_url || '' })), more: r.more }; },
    async mrPipelines({ c, path, iid }) { return { list: (await page(c, `${at(path)}/merge_requests/${number(iid)}/pipelines`)).list.map(pipelineOf) }; },
    async talk({ c, path, iid, what }) { const r = await every(c, `${at(path)}/${what === 'issue' ? 'issues' : 'merge_requests'}/${number(iid)}/discussions`); return { threads: r.list.map((d) => (d.notes || []).map(noteOf)).filter((n) => n.length), more: r.more }; },

    async pipelines({ c, path, page: n = 1, ref = '', status = '', mine = false }) { const r = await page(c, `${at(path)}/pipelines`, { page: number(n), ref: words(ref), status: /^\w+$/.test(status) ? status : '', username: mine ? c.user : '' }); return { list: r.list.map(pipelineOf), next: r.next }; },
    async pipeline({ c, path, id }) {
      const where = `${at(path)}/pipelines/${number(id)}`, [p, jobs] = await Promise.all([one(c, where), every(c, `${where}/jobs`)]);
      return { item: { ...pipelineOf(p), seconds: p.duration, by: person(p.user), finished: p.finished_at || '', jobs: jobs.list.map(jobOf).sort((a, b) => a.id - b.id) } };
    },
    // The pipeline a build number stands for. kind: 'iid' counts per project (CI_PIPELINE_IID), 'id' is the pipeline's own (CI_PIPELINE_ID), 'job' is the job that built it (CI_JOB_ID).
    async build({ c, path, number: n, kind = 'iid' }) {
      number(n); const what = { iid: `no pipeline number ${n}`, id: `no pipeline with the ID ${n}`, job: `no job with the ID ${n}` }[kind]; if (!what) throw new Error('Bad kind of number');
      const none = () => Object.assign(new Error(`GitLab has ${what} in ${path}${c.token ? ', or your token may not see it' : ''}`), { status: 404 }), or404 = (err) => { throw err.status === 404 ? none() : err; };
      const p = kind === 'iid' ? await byNumber(c, path, n) : kind === 'id' ? await one(c, `${at(path)}/pipelines/${n}`).catch(or404) : (await one(c, `${at(path)}/jobs/${n}`).catch(or404)).pipeline;
      if (!p) throw none();
      const made = await one(c, `${at(path)}/repository/commits/${encodeURIComponent(p.sha)}`).catch(() => null); // only for its title
      return { build: { ...pipelineOf(p), number: n, title: made?.title || '' } };
    },
    async log({ c, path, id }) {
      const where = `${at(path)}/jobs/${number(id)}`, [job, r] = await Promise.all([one(c, where), raw(c, `${where}/trace`, { last: LOG_BYTES, follow: 1 }).catch((err) => { if (err.status === 404) return null; throw err; })]);
      return { job: jobOf(job), text: r ? cleanLog(r.body.toString('utf8')) : '', cut: !!r?.cut };
    },

    async issues({ c, path, ...q }) { const r = await page(c, `${at(path)}/issues`, { scope: 'all', ...listed(q, c.user), ...(q.mine === 'review' ? { reviewer_username: '' } : {}) }); return { list: r.list.map(issueOf), next: r.next, total: r.total }; },
    async issue({ c, path, iid }) { const i = await one(c, `${at(path)}/issues/${number(iid)}`); return { item: { ...issueOf(i), text: i.description || '', closed: i.closed_at || '' } }; },
  };
  const FREE = new Set(['servers', 'connect', 'keep', 'disconnect', 'find']);
  return async (op, args = {}) => {
    if (!Object.hasOwn(ops, op)) throw new Error(`Unknown operation ${op}`);
    return ops[op](FREE.has(op) ? args : { ...args, c: await store.find(args.server) });
  };
}

// The remotes of a folder's repository. An address can hold a password, so only the page's own question sees the result.
const remotes = async (folder) => {
  const { run } = require('./gitrepo');
  const text = await run(folder, ['config', '--get-regexp', '^remote\\..*\\.url$'], { okCodes: [0, 1, 128] }).catch(() => '');
  return text.split('\n').flatMap((l) => { const m = /^remote\.(.+)\.url (.+)$/.exec(l); return m ? [{ name: m[1], url: m[2] }] : []; });
};
let shared = null;
const gitlab = () => (shared ||= createGitlab({ store: require('./connections').connections(), remotes }));
function register(ipcMain) {
  ipcMain.handle('gitlab', async (_e, { op, ...args } = {}) => {
    try { return { ok: true, ...await gitlab()(op, args) }; } catch (err) { return { ok: false, error: err.message, status: err.status || 0 }; }
  });
}

module.exports = { createGitlab, fromRemote, placeOf, fileOf, cleanLog, gitlab, register };
