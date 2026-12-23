// The cookie jar in real sends: redirects, other sites, scripts, refused cookies, and where jar values must not end up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import '../cli/node-api.mjs';
import { DB, normalizeDB, addProject, addRequest, newReq, findReq } from '../renderer/app/store.js';
import { send } from '../renderer/app/http.js';
import { retarget, HELD_WARNING } from '../renderer/app/cookies.js';
import { applyConfig } from '../renderer/app/config.js';
import { buildBackup } from '../renderer/app/backup.js';
import { exportNative } from '../renderer/app/collection.js';
import { cookieHeader, typedCookies } from '../renderer/shared/cookies.js';

const { secretValues, sealSecrets, openSecrets } = createRequire(import.meta.url)('../main/secrets.js');
const fresh = (name = 'P') => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB); return addProject(name); };

// One server under two names: 127.0.0.1 and localhost are different sites.
async function twoSites(t, handler) {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.headers.host.split(':')[0], req.url, req.headers.cookie || '']); handler(req, res, server.address().port); });
  await new Promise((r) => server.listen(0, r)); // both address families: localhost may be either
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  return { seen, a: `http://127.0.0.1:${port}`, b: `http://localhost:${port}` };
}

test('a login that redirects to another site: each hop gets its own cookies, and all are kept', async (t) => {
  const { seen, a, b } = await twoSites(t, (req, res, port) => {
    if (req.url === '/login') { res.writeHead(302, { Location: '/step', 'Set-Cookie': ['sid=A; Path=/', 'gone=; Max-Age=0; Path=/'] }); return res.end(); }
    if (req.url === '/step') { res.writeHead(302, { Location: `http://localhost:${port}/home`, 'Set-Cookie': 'step=1; Path=/' }); return res.end(); }
    res.writeHead(200, { 'Set-Cookie': 'home=B; Path=/' }); res.end('ok');
  });
  const p = fresh();
  p.cookieJar = [...typedCookies('127.0.0.1', 'gone=1'), ...typedCookies('localhost', 'mine=B')];
  const login = addRequest(p, null, newReq({ url: `${a}/login` }));
  const res = await send(findReq(login.id));
  assert.equal(res.status, 200, res.error);
  assert.deepEqual(seen, [['127.0.0.1', '/login', 'gone=1'], ['127.0.0.1', '/step', 'sid=A'], ['localhost', '/home', 'mine=B']]);
  assert.equal(cookieHeader(p.cookieJar, a), 'sid=A; step=1');
  assert.equal(cookieHeader(p.cookieJar, b), 'mine=B; home=B');
});

test('a Cookie header set by hand is sent instead of the jar, and stays on its own site', async (t) => {
  const { seen, a } = await twoSites(t, (req, res, port) => {
    if (req.url === '/x') res.writeHead(302, { Location: '/y' }); else if (req.url === '/y') res.writeHead(302, { Location: `http://localhost:${port}/z` }); else res.writeHead(200);
    res.end();
  });
  const p = fresh();
  p.cookieJar = [...typedCookies('127.0.0.1', 'jar=1'), ...typedCookies('localhost', 'jar=2')];
  await send(findReq(addRequest(p, null, newReq({ url: `${a}/x`, headers: [{ k: 'cookie', v: 'mine=1', on: true }] })).id));
  assert.deepEqual(seen.map((x) => x[2]), ['mine=1', 'mine=1', '']);
});

test('a request a script points at another site gets that site\'s cookies', async (t) => {
  const { seen, a, b } = await twoSites(t, (_req, res) => res.end('{}'));
  const p = fresh();
  p.cookieJar = [...typedCookies('127.0.0.1', 'sid=A'), ...typedCookies('localhost', 'sid=B')];
  const res = await send(findReq(addRequest(p, null, newReq({ url: `${a}/x`, scripts: { pre: `request.url = ${JSON.stringify(b + '/x')};`, post: '' } })).id));
  assert.equal(res.error, undefined);
  assert.deepEqual(seen, [['localhost', '/x', 'sid=B']]);
  assert.deepEqual(retarget(p, { cookie: 'typed=1' }, a, b), { cookie: 'typed=1' });
});

test('refused cookies and older ones without a site are reported', async (t) => {
  const { seen, a, b } = await twoSites(t, (_req, res) => { res.setHeader('Set-Cookie', 'x=1; Domain=bank.test'); res.end(); });
  const p = fresh();
  p.cookies = 'old=1';
  const r = addRequest(p, null, newReq({ url: a })); addRequest(p, null, newReq({ url: b }));
  const res = await send(findReq(r.id));
  assert.equal(seen[0][2], '');
  assert.equal(p.cookies, 'old=1');
  assert.ok(res.warnings.some((w) => w.includes('"x"') && w.includes('bank.test')), res.warnings.join());
  assert.ok(res.warnings.includes(HELD_WARNING));
});

test('api-client.json: cookies by site, or a plain string when there is one host', () => {
  fresh();
  const requests = [{ name: 'a', url: 'https://a.test/' }];
  let { project: p, warnings } = applyConfig({ project: { name: 'One', cookies: 'a=1' }, requests });
  assert.deepEqual([cookieHeader(p.cookieJar, 'https://a.test/'), p.cookies, warnings], ['a=1', '', []]);
  ({ project: p, warnings } = applyConfig({ project: { name: 'Sites', cookies: { 'a.test': 'a=1', '.b.test': 'b=2', '{{x}}': 'c=3' } }, requests }));
  assert.deepEqual([cookieHeader(p.cookieJar, 'https://a.test/'), cookieHeader(p.cookieJar, 'https://x.b.test/')], ['a=1', 'b=2']);
  assert.equal(warnings.length, 1);
  ({ project: p, warnings } = applyConfig({ project: { name: 'Two', cookies: 'a=1' }, requests: [...requests, { name: 'b', url: 'https://b.test/' }] }));
  assert.deepEqual([p.cookieJar, p.cookies, warnings.length], [[], 'a=1', 1]);
});

test('jar values are secrets: sealed on disk, hidden from prompts, and left out of exports', () => {
  const p = fresh();
  p.cookieJar = typedCookies('a.test', 'sid=TOPSECRET');
  assert.ok(secretValues(DB).includes('TOPSECRET'));
  assert.ok(!JSON.stringify(buildBackup()).includes('TOPSECRET'));
  assert.ok(JSON.stringify(buildBackup({ includeSecrets: true })).includes('TOPSECRET'));
  assert.ok(!exportNative(p, { includeSecrets: true }).includes('TOPSECRET'));
  const db = structuredClone(DB);
  sealSecrets(db, (s) => Buffer.from(s).toString('base64'));
  assert.ok(!JSON.stringify(db).includes('TOPSECRET'));
  openSecrets(db, (s) => Buffer.from(s, 'base64').toString());
  assert.deepEqual(db.projects[0].cookieJar, p.cookieJar);
});
