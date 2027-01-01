// GitLab: main/connections.js and main/gitlab.js against a small stand-in server, and what the page makes of the answers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startGitlab, TOKEN } from './fixtures/gitlab.mjs';
import { parsePatch } from '../renderer/app/gitpatch.js';
import { stagesOf, canMerge, took } from '../renderer/app/gitlab.js';
import { mergeRequestMd, within } from '../renderer/app/gitlabmd.js';

const require = createRequire(import.meta.url);
const { createConnections, cleanUrl, get } = require('../main/connections.js');
const { createGitlab, fromRemote, placeOf, cleanLog } = require('../main/gitlab.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitlab-')), file = path.join(root, 'connections.json');
const vault = { on: true, ready: async () => {}, active: () => vault.on, encrypt: async (s) => Buffer.from(s).toString('base64'), decrypt: async (s) => { if (vault.broken) throw new Error('x'); return Buffer.from(s, 'base64').toString(); } };
const store = createConnections({ file, vault });
let lab, ask, P, remotes = [];
before(async () => { lab = await startGitlab(); ask = createGitlab({ store, remotes: async () => remotes }); const { server } = await ask('connect', { url: `${lab.url}/`, token: ` ${TOKEN} ` }); P = { server: server.id, path: 'shop/orders' }; });
after(async () => { await lab.stop(); fs.rmSync(root, { recursive: true, force: true }); });

test('a token is checked, sealed on disk, and never told to the page', async () => {
  const [s] = (await ask('servers')).servers;
  assert.deepEqual([s.url, s.user, s.hasToken, 'token' in s], [lab.url, 'ana', true, false]);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await assert.rejects(ask('connect', { url: lab.url, token: 'wrong' }), /does not accept the token/);
  assert.equal((await ask('servers')).servers.length, 1);
  assert.equal((await ask('connect', { id: s.id, url: lab.url, token: '' })).server.user, 'ana'); // kept
  const other = await startGitlab();
  try { await assert.rejects(ask('connect', { id: s.id, url: other.url, token: '' }), /needs a token/); assert.ok(other.calls.every((c) => !c.token)); } finally { await other.stop(); } // but not for another address
  vault.on = false; await store.reseal(); assert.ok(fs.readFileSync(file, 'utf8').includes(TOKEN));
  vault.on = true; await store.reseal(); assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN));
  vault.broken = true; const before = fs.readFileSync(file, 'utf8');
  await assert.rejects(ask('mrs', P), /enter it again/); await store.reseal(); assert.equal(fs.readFileSync(file, 'utf8'), before); assert.equal((await ask('servers')).servers[0].unreadable, true);
  vault.broken = false;
});

test('a server from a setup file is kept without asking it anything, and keeps its token when its proxy changes', async () => {
  const calls = lab.calls.length, [s] = (await ask('servers')).servers, { server } = await ask('keep', { url: 'https://gitlab.example.com/' });
  assert.deepEqual([server.url, server.hasToken, (await ask('keep', { url: 'https://gitlab.example.com' })).server.id], ['https://gitlab.example.com', false, server.id]);
  assert.equal((await store.find('https://gitlab.example.com/')).id, server.id, 'also by its address');
  const kept = (await ask('keep', { id: s.id, caFile: '/ca.pem' })).server; assert.deepEqual([kept.caFile, kept.hasToken, kept.user, kept.url], ['/ca.pem', true, 'ana', lab.url]);
  await ask('keep', { id: s.id, caFile: '' }); await ask('disconnect', { id: server.id }); assert.equal(lab.calls.length, calls);
  await assert.rejects(ask('keep', { url: 'http://gitlab.example.com' }), /https/); await assert.rejects(ask('keep', { id: 'gone' }), /no longer/);
});

test('addresses', () => {
  assert.deepEqual(['gitlab.com', ' https://git.example.com/gitlab/ ', 'http://localhost:8080'].map(cleanUrl), ['https://gitlab.com', 'https://git.example.com/gitlab', 'http://localhost:8080']);
  assert.throws(() => cleanUrl('http://git.example.com'), /read your token/); assert.throws(() => cleanUrl('https://a:b@git.example.com'), /out of the address/); assert.throws(() => cleanUrl('ftp://x'), /https/);
});

test('which project a remote is', async () => {
  assert.deepEqual(['git@git.example.com:shop/team/orders.git', 'ssh://git@git.example.com:2222/shop/orders.git', 'https://me:pw@git.example.com:8443/shop/orders.git/', 'C:\\work\\orders', '/srv/git/orders.git', '../orders'].map(fromRemote),
    [{ host: 'git.example.com', path: 'shop/team/orders' }, { host: 'git.example.com', path: 'shop/orders' }, { host: 'git.example.com:8443', path: 'shop/orders' }, null, null, null]);
  const servers = [{ id: 'a', url: 'https://git.example.com:8443/gitlab' }, { id: 'b', url: 'https://gitlab.com' }];
  assert.deepEqual(['https://git.example.com:8443/gitlab/shop/orders.git', 'git@git.example.com:shop/orders.git', 'git@altssh.gitlab.com:x/y.git', 'git@github.com:x/y.git'].map((r) => placeOf(r, servers)), [{ server: 'a', path: 'shop/orders' }, { server: 'a', path: 'shop/orders' }, { server: 'b', path: 'x/y' }, null]);
  remotes = [{ name: 'fork', url: 'git@127.0.0.1:ana/orders.git' }, { name: 'origin', url: 'git@127.0.0.1:shop/orders.git' }]; assert.equal((await ask('find', { folder: '/x' })).place.path, 'shop/orders');
  remotes = [{ name: 'origin', url: 'https://u:secret@elsewhere.example/a/b.git' }]; const none = await ask('find', { folder: '/x' }); assert.deepEqual([none.place, none.hosts], [null, ['elsewhere.example']]);
});

test('lists: pages, and what is yours', async () => {
  const one = await ask('mrs', { ...P, state: 'opened' }), two = await ask('mrs', { ...P, state: 'opened', page: one.next });
  assert.deepEqual([one.list.length, one.next, one.total, two.list.length, two.next, one.list[1].draft], [50, 2, 60, 10, 0, true]);
  await ask('mrs', { ...P, mine: 'review', state: 'opened&x=1', search: 'a&b' });
  const q = new URLSearchParams(lab.calls.at(-1).query); assert.deepEqual([q.get('reviewer_username'), q.get('state'), q.get('x'), q.get('search')], ['ana', null, null, 'a&b']);
  assert.deepEqual((await ask('issues', { ...P, state: 'opened' })).list.map((i) => i.title), ['Order 12 is refunded twice']);
});

test('the page starts with your own merge requests, and everyone\'s are a click away', async () => {
  globalThis.window = { electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: true }) }) }; globalThis.navigator ||= { platform: 'MacIntel' };
  const { gitlabState } = await import('../renderer/app/gitlab.js'), { gitlabSideHtml } = await import('../renderer/app/views/gitlab.js'), { DB, S, normalizeDB } = await import('../renderer/app/store.js');
  Object.assign(DB, normalizeDB({ projects: [{ id: 'p', name: 'Shop', codeFolder: '/x' }] })); S.projectId = 'p';
  const st = gitlabState('p'), l = st.lists.mrs; Object.assign(st, { servers: [{ id: P.server, url: lab.url, user: 'ana' }], place: P });
  await ask('mrs', { ...P, ...l.query }); assert.equal(new URLSearchParams(lab.calls.at(-1).query).get('author_username'), 'ana');
  assert.equal(st.lists.issues.query.mine, ''); // issues stay everyone's
  l.items = []; assert.match(gitlabSideHtml(), /value="author" selected[^]*None of yours[^]*data-action="gitlab-everyone"/);
  l.loading = true; assert.doesNotMatch(gitlabSideHtml(), /None/); l.loading = false;
  st.servers[0].user = ''; assert.doesNotMatch(gitlabSideHtml(), /gl-mine|gitlab-everyone/); st.servers[0].user = 'ana'; // no token: nobody is "you"
  l.query.mine = ''; assert.doesNotMatch(gitlabSideHtml(), /gitlab-everyone/);
});

test('a merge request: files as git patches, commits, discussion; and the older way to get the files', async () => {
  const { item } = await ask('mr', { ...P, iid: 7 }); assert.deepEqual([item.from, item.reviewers[0].name, canMerge(item), item.pipeline.status], ['feature/refund-7', 'Ben Okafor', 'Needs approval', 'running']);
  const { files, more } = await ask('mrFiles', { ...P, iid: 7 });
  assert.deepEqual(files.map((f) => [f.path, f.status, f.added, f.removed]), [['src/Refund.java', 'A', 3, 0], ['src/PaidOrder.java', 'R', 1, 1], ['data/big.json', 'M', null, null], ['old.txt', 'D', 0, 1]]); assert.equal(more, false);
  assert.deepEqual(files.slice(0, 2).map((f) => { const p = parsePatch(f.patch); return [p.kind, p.renamed, p.hunks.length, p.hunks[0].lines.length]; }), [['new', false, 1, 3], ['changed', true, 1, 4]]);
  assert.equal(files[2].patch, null); assert.equal(parsePatch(files[3].patch).kind, 'deleted');
  const talk = await ask('talk', { ...P, iid: 7, what: 'mr' }); assert.deepEqual([talk.threads.length, talk.threads[1][0].file, talk.threads[1][0].line, talk.threads[0][0].system], [3, 'src/Refund.java', 2, true]);
  const old = await startGitlab({ newDiffs: false, prefix: '/gitlab' });
  try { const { server } = await ask('connect', { url: `${old.url}/api/v4`, token: TOKEN }), r = await ask('mrFiles', { ...P, server: server.id, iid: 7 }); assert.deepEqual([server.url, r.files.length, r.more], [old.url, 4, true]); await ask('disconnect', { id: server.id }); } finally { await old.stop(); }
});

test('pipelines, and logs, which may be kept on another host that must not get the token', async () => {
  const { item } = await ask('pipeline', { ...P, id: 901 });
  assert.deepEqual(stagesOf(item.jobs).map((s) => [s.name, s.jobs.map((j) => j.name)]), [['build', ['lint']], ['test', ['test 2', 'test 10']], ['deploy', ['deploy']]]);
  assert.equal((await ask('log', { ...P, id: 51 })).text, 'Preparing\n$ mvn test\nTests run: 41\n');
  assert.equal((await ask('log', { ...P, id: 50 })).text, 'lint failed\n');
  const there = lab.calls.filter((c) => c.path === '/storage/50'); assert.deepEqual(there.map((c) => c.token), ['']);
  assert.ok(lab.calls.every((c) => c.method === 'GET'));
});
test('the end of a long answer', async () => {
  lab.state.log = `${'x'.repeat(99)}\n`.repeat(5000); const c = await store.find(P.server), url = `${c.url}/api/v4/projects/shop%2Forders/jobs/51/trace`, r = await get(c, url, { last: 1000, headers: { 'private-token': TOKEN } });
  assert.deepEqual([r.body.length, r.cut], [1000, true]);
});
test('a log is cleaned of colours, section marks, times and overwritten lines', () => {
  assert.equal(cleanLog('section_start:1:a\r\x1b[0K\x1b[36;1mGo\x1b[0;m\r\n10%\r50%\r100%\nend\x07'), 'Go\n100%\nend');
  assert.equal(cleanLog('2026-01-01T10:00:00.123456Z 00O one\n2026-01-01T10:00:01.123456Z 00O+ more\n2026-01-01T10:00:02.123456Z 01E two\n'), 'one more\ntwo\n');
});

test('what can go wrong is said', async () => {
  await assert.rejects(ask('mr', { ...P, iid: 99 }), /Not found, or your token may not see it/);
  await assert.rejects(ask('mr', { ...P, iid: '../1' }), /Bad number/); await assert.rejects(ask('constructor'), /Unknown operation/); await assert.rejects(ask('mrs', { ...P, server: 'x' }), /no longer set up/);
  await assert.rejects(get({ url: '' }, `${lab.url}/api/v4/projects/shop%2Forders/jobs/50/trace`, { headers: { 'private-token': TOKEN } }), /sends this on/);
  await assert.rejects(get({ url: '' }, 'http://127.0.0.1:1/'), /refuses the connection/);
  await assert.rejects(ask('connect', { url: `${lab.url}/wrong`, token: TOKEN }), /not GitLab's answer/);
});

test('a merge request as Markdown', async () => {
  const [{ item }, files, commits, talk] = await Promise.all([ask('mr', { ...P, iid: 7 }), ask('mrFiles', { ...P, iid: 7 }), ask('mrCommits', { ...P, iid: 7 }), ask('talk', { ...P, iid: 7, what: 'mr' })]);
  const all = { item, project: 'shop/orders', files, commits, talk, diffs: true, at: new Date(2026, 2, 3, 9, 5) }, md = mergeRequestMd(all);
  for (const has of ['# Refund a paid order \\| part 1\n', `[!7](${lab.url}/shop/orders/-/merge_requests/7) in shop/orders`, '**Author:** Ana Ruiz (`@ana`)', '`feature/refund-7` into `main`', '**Status:** open. Needs approval', '**Saved:** 2026-03-03 09:05', '\n### Why\n', '\n# not a heading\n',
    `(${lab.url}/shop/orders/uploads/abc/notes.txt)`, `(${lab.url}/shop/orders/-/boards)`, '- `c1c1c1c` Add refunds (Ana Ruiz, 2026-03-02)', '| Renamed | `src/Order.java` → `src/PaidOrder.java` | 1 | 1 |', '```diff\n@@ -0,0 +1,3 @@', 'GitLab says it is too large', '### Ben Okafor on `src/Refund.java:2`, open', '> #### Really', '> Looks good']) assert.ok(md.includes(has), has);
  assert.ok(!md.includes('requested review'));
  const short = mergeRequestMd({ ...all, diffs: false, talk: null }); assert.ok(!short.includes('## Diffs') && !short.includes('## Discussion'));
});
test('someone else\'s Markdown can\'t swallow what comes after it', () => { assert.equal(within('a\n```\n# b'), 'a\n```\n# b\n```'); assert.equal(within('####### x\n~~~\n```\n~~~\n# y'), '####### x\n~~~\n```\n~~~\n### y'); });
test('times', () => assert.deepEqual([null, 5, 65.2, 3700].map(took), ['', '5 s', '1 min 5 s', '1 h 1 min']));

test('the pipeline a build number stands for, also on a GitLab that can\'t be asked for one', async () => {
  // 950 pipelines: every tenth is a child pipeline, which the plain list leaves out, and some were deleted.
  const builds = Array.from({ length: 950 }, (_, i) => 950 - i).filter((n) => n < 400 || n > 420).map((n) => ({ id: n * 7, iid: n, sha: `${n}abcdef`, child: n % 10 === 0 }));
  for (const byIids of [true, false]) {
    const g = await startGitlab({ byIids, builds });
    try {
      const { server } = await ask('connect', { url: g.url, token: TOKEN }), at = { server: server.id, path: 'shop/builds' }, iid = async (number) => (await ask('build', { ...at, number })).build;
      for (const n of [949, 851, 750, 421, 399, 1, 500, 10]) { const b = await iid(n); assert.deepEqual([b.id, b.number, b.sha, b.ref, b.title], [n * 7, n, `${n}abcdef`, 'main', `Commit of ${n}`]); }
      g.calls.length = 0; await iid(3); assert.ok(g.calls.length <= 8, `${g.calls.length} questions`); assert.ok(g.calls.every((c) => c.method === 'GET'));
      for (const n of [410, 951, 99999]) await assert.rejects(iid(n), /no pipeline number \d+ in shop\/builds/);
      assert.equal((await ask('build', { ...at, number: 700, kind: 'id' })).build.sha, '100abcdef'); assert.equal((await ask('build', { ...at, number: 7000, kind: 'job' })).build.id, 700);
      await assert.rejects(ask('build', { ...at, number: 701, kind: 'id' }), /no pipeline with the ID 701/); await assert.rejects(ask('build', { ...at, number: 701, kind: 'job' }), /no job with the ID 701/);
      await assert.rejects(ask('build', { ...at, number: '7/../8' }), /Bad number/); await assert.rejects(ask('build', { ...at, number: 7, kind: 'x' }), /Bad kind/);
    } finally { await g.stop(); }
  }
});
