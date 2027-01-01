// A small GitLab: only what main/gitlab.js asks for, with made-up answers in GitLab's own form. calls: every request that came in.
import http from 'node:http';

const u = (name, username) => ({ id: 1, name, username });
const ana = u('Ana Ruiz', 'ana'), ben = u('Ben Okafor', 'ben');
const T = (h) => `2026-03-02T${String(h).padStart(2, '0')}:15:00.000Z`;
export const TOKEN = 'glpat-made-up';

export async function startGitlab({ prefix = '', newDiffs = true, token = TOKEN, byIids = true, builds = [] } = {}) {
  const calls = [], state = { running: true, log: 'section_start:1:prepare\r\x1b[0KPreparing\n\x1b[32;1m$ mvn test\x1b[0;m\nTests run: 41\n' };
  const web = () => `http://127.0.0.1:${server.address().port}${prefix}/shop/orders`;
  const mr = (iid, x = {}) => ({ iid, title: `Refund ${iid}`, state: 'opened', draft: false, author: ana, source_branch: `feature/refund-${iid}`, target_branch: 'main', created_at: T(8), updated_at: T(9), labels: [], user_notes_count: 0, web_url: `${web()}/-/merge_requests/${iid}`, ...x });
  const pipeline = (id, status, x = {}) => ({ id, status, ref: 'main', sha: 'abcdef1234567890', source: 'push', created_at: T(9), updated_at: T(10), web_url: `${web()}/-/pipelines/${id}`, ...x });
  const text = 'Adds **refunds** to orders.\n\n# Why\n\nSee [the notes](/uploads/abc/notes.txt), [the board](/shop/orders/-/boards) and #12.\n\n```sh\n# not a heading\n```\n\n| Case | Result |\n|---|---|\n| Paid | refunded |\n\n<img src=x onerror=alert(1)>';
  const full = () => ({ ...mr(7, { title: 'Refund a paid order | part 1', labels: ['backend', 'a|b'], user_notes_count: 2 }), description: text, sha: 'c1', assignees: [ana], reviewers: [ben], milestone: { title: 'March' }, detailed_merge_status: 'not_approved', has_conflicts: false, changes_count: '4', head_pipeline: pipeline(901, state.running ? 'running' : 'success') });
  const diffs = [
    { old_path: 'src/Refund.java', new_path: 'src/Refund.java', a_mode: '0', b_mode: '100644', new_file: true, renamed_file: false, deleted_file: false, diff: '@@ -0,0 +1,3 @@\n+class Refund {\n+  int cents;\n+}\n' },
    { old_path: 'src/Order.java', new_path: 'src/PaidOrder.java', a_mode: '100644', b_mode: '100644', new_file: false, renamed_file: true, deleted_file: false, diff: '@@ -1,3 +1,3 @@\n class Order {\n-  int total;\n+  long total;\n }\n' },
    { old_path: 'data/big.json', new_path: 'data/big.json', a_mode: '100644', b_mode: '100644', new_file: false, renamed_file: false, deleted_file: false, collapsed: true, too_large: true, diff: '' },
    { old_path: 'old.txt', new_path: 'old.txt', a_mode: '100644', b_mode: '0', new_file: false, renamed_file: false, deleted_file: true, diff: '@@ -1 +0,0 @@\n-gone\n' }];
  const note = (author, body, x = {}) => ({ author, body, created_at: T(10), system: false, resolvable: false, ...x });
  const threads = [{ notes: [note(ana, 'requested review from @ben', { system: true })] }, { notes: [note(ben, 'Can this be negative?\n\n# Really', { resolvable: true, resolved: false, position: { new_path: 'src/Refund.java', new_line: 2 } }), note(ana, 'No.', { resolvable: true, resolved: false })] }, { notes: [note(ben, 'Looks good')] }];
  const job = (id, name, stage, status, x = {}) => ({ id, name, stage, status, started_at: T(9), finished_at: T(10), duration: 65.2, allow_failure: false, web_url: `${web()}/-/jobs/${id}`, ...x });
  const jobs = () => [job(53, 'deploy', 'deploy', state.running ? 'created' : 'success', { duration: null }), job(52, 'test 10', 'test', 'success'), job(51, 'test 2', 'test', state.running ? 'running' : 'success'), job(50, 'lint', 'build', 'failed', { failure_reason: 'script_failure', allow_failure: true })];
  const issue = (iid) => ({ iid, title: `Order ${iid} is refunded twice`, state: 'opened', author: ben, assignees: [ana], created_at: T(8), updated_at: T(9), labels: ['bug'], user_notes_count: 1, web_url: `${web()}/-/issues/${iid}`, description: 'Press *Refund* two times.' });
  const P = '/projects/shop%2Forders';
  const answer = (path, q) => {
    const m = (re) => re.exec(path);
    // Builds by number, in a project of their own. byIids: GitLab 19.6 and later can be asked for a number. builds: [{ id, iid, sha, child, … }], newest first
    const B = '/projects/shop%2Fbuilds', hit = m(/^\/projects\/shop%2Fbuilds\/(pipelines|jobs|repository\/commits)\/(\w+)$/);
    if (path === `${B}/pipelines`) return { page: builds.filter((b) => (byIids && q.get('iids[]') ? b.iid === Number(q.get('iids[]')) : !!b.child === (q.get('source') === 'parent_pipeline'))).map((b) => pipeline(b.id, 'success', b)) };
    if (hit) { const b = builds.find((x) => (hit[1] === 'pipelines' ? x.id : hit[1] === 'jobs' ? x.id * 10 : x.sha) === (hit[1] === 'repository/commits' ? hit[2] : Number(hit[2]))); return !b ? null : hit[1] === 'pipelines' ? pipeline(b.id, 'success', b) : hit[1] === 'jobs' ? { ...job(b.id * 10, 'image', 'build', 'success'), pipeline: pipeline(b.id, 'success', b) } : { id: b.sha, title: `Commit of ${b.iid}` }; }
    if (path === '/user') return ana;
    if (path === '/projects') return [{}];
    if (path === P) return { name_with_namespace: 'Shop / orders', path_with_namespace: 'shop/orders', web_url: web(), default_branch: 'main' };
    if (path === `${P}/merge_requests`) { const all = q.get('author_username') || q.get('search') ? [mr(7)] : Array.from({ length: 60 }, (_, i) => mr(60 - i, i === 1 ? { draft: true, title: 'Draft: later' } : {})); return { page: all }; }
    if (path === '/merge_requests') return { page: [[7, 1, 'shop/orders'], [3, 2, 'shop/team/billing'], [9, 1, 'shop/orders']].map(([iid, id, at]) => mr(iid, { project_id: id, created_at: T(8), references: { full: `${at}!${iid}` } })) };
    if (path === '/projects/1/merge_requests/7/reviewers') return [{ user: ben, state: 'approved', created_at: T(8) }, { user: ana, state: 'unreviewed', created_at: T(9) }];
    if (path === '/projects/1/merge_requests/9/reviewers') return [{ user: ana, state: 'approved', created_at: T(8) }];
    if (path === `${P}/merge_requests/7`) return full();
    if (path === `${P}/merge_requests/7/diffs`) return newDiffs ? { page: diffs } : null;
    if (path === `${P}/merge_requests/7/changes`) return { changes: diffs, overflow: true };
    if (path === `${P}/merge_requests/7/commits`) return [{ id: 'c1c1c1c1c1', title: 'Add refunds', author_name: 'Ana Ruiz', committed_date: T(8) }];
    if (path === `${P}/merge_requests/7/pipelines`) return [pipeline(901, 'running'), pipeline(900, 'failed')];
    if (path === `${P}/merge_requests/7/discussions` || path === `${P}/issues/12/discussions`) return { page: path.includes('issues') ? threads.slice(2) : threads };
    if (path === `${P}/pipelines`) return [pipeline(901, state.running ? 'running' : 'success', { name: 'Build' }), pipeline(900, 'failed')];
    if (m(/\/pipelines\/90\d$/)) return pipeline(901, state.running ? 'running' : 'success', { duration: 130, user: ana });
    if (m(/\/pipelines\/90\d\/jobs$/)) return { page: jobs() };
    if (m(/\/jobs\/\d+$/)) return jobs().find((j) => path.endsWith(`/${j.id}`));
    if (path === `${P}/jobs/50/trace`) return { sendTo: `http://localhost:${server.address().port}/storage/50` }; // object storage, on another host
    if (m(/\/jobs\/\d+\/trace$/)) return { text: state.log };
    if (path === `${P}/issues`) return { page: [issue(12)] };
    if (path === `${P}/issues/12`) return issue(12);
    return null;
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), sent = req.headers['private-token'];
    calls.push({ method: req.method, path: decodeURI(url.pathname), query: url.search, token: sent || '', host: req.headers.host });
    const json = (code, x, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(x)); };
    if (url.pathname === '/storage/50') { res.end('lint failed\n'); return; }
    if (!url.pathname.startsWith(`${prefix}/api/v4/`)) { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>Sign in</html>'); return; }
    if (token && sent !== token) { json(401, { message: '401 Unauthorized' }); return; }
    const r = answer(url.pathname.slice(`${prefix}/api/v4`.length), url.searchParams);
    if (!r) return json(404, { message: '404 Not found' });
    if (r.sendTo) { res.writeHead(302, { location: r.sendTo }); return res.end(); }
    if (r.text != null) return res.end(r.text);
    if (!r.page) return json(200, r);
    const per = Number(url.searchParams.get('per_page') || 20), n = Number(url.searchParams.get('page') || 1), last = Math.ceil(r.page.length / per);
    return json(200, r.page.slice((n - 1) * per, n * per), { 'x-next-page': n < last ? String(n + 1) : '', 'x-total': String(r.page.length) });
  });
  await new Promise((done) => server.listen(Number(process.env.GITLAB_PORT) || 0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}${prefix}`, calls, state, stop: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)); } };
}
if (process.argv[1] === import.meta.filename) console.log((await startGitlab()).url);
