// Fixes from the security review: server data escaped, request-file folder kept inside the code folder,
// git start points checked, credentials kept out of the Tools window's history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

globalThis.window = { electronAPI: { storageSet() {} } };
const require = createRequire(import.meta.url);
const { loggerRows } = await import('../renderer/app/actuator.js');
const { safeRepoSubdir, repoDir } = await import('../renderer/app/repo.js');
const { DB, normalizeDB } = await import('../renderer/app/store.js');
const { applyConfig } = await import('../renderer/app/config.js');
const { redactCredentials } = await import('../renderer/shared/redact.js');
const { checkout } = require('../main/git.js');

test('Actuator: log level names from the server are plain words only', () => {
  const { levels } = loggerRows({ levels: ['OFF', 'INFO', '<img src=x onerror=alert(1)>', 'DEBUG', 42], loggers: {} });
  assert.deepEqual(levels, ['OFF', 'INFO', 'DEBUG']);
  assert.deepEqual(loggerRows({ levels: ['<b>'] }).levels, ['OFF', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'], 'nothing usable: the standard list');
});

test('request-file folder: relative and inside the code folder only', () => {
  for (const ok of ['api-requests', 'tests/http', './api']) assert.equal(safeRepoSubdir(ok), true, ok);
  for (const bad of ['../other', 'a/../../b', '/etc', 'C:\\\\x', '~/x', '..', '']) assert.equal(safeRepoSubdir(bad), false, bad);
  assert.equal(repoDir({ codeFolder: '/work/pets', repo: { dir: '../../home' } }), '/work/pets/api-requests');
  assert.equal(repoDir({ codeFolder: '/work/pets', repo: { dir: 'http' } }), '/work/pets/http');
  Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: {} }); normalizeDB(DB);
  const res = applyConfig({ project: { name: 'P', repoDir: '../../elsewhere', repoSync: true } });
  assert.deepEqual([res.project.repo.dir, res.project.repo.auto], [undefined, true]);
  assert.match(res.warnings[0], /repoDir "..\/..\/elsewhere" was ignored/);
});

test('git: a start point that looks like an option is refused before git runs', async () => {
  await assert.rejects(checkout({ folder: '/nowhere', branch: 'feature/x', create: true, from: '--orphan' }), /not a valid branch or commit to start from/);
  await assert.rejects(checkout({ folder: '/nowhere', branch: '-b' }), /not a valid branch name/);
});

test('Tools history: credentials blanked', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl';
  const cases = [
    ['{"user":"bo","password":"hunter2","id":7,"apiKey":12345}', '{"user":"bo","password":"[redacted]","id":7,"apiKey":"[redacted]"}'],
    ['https://x.test/cb?code=1&access_token=abc123&state=s', 'https://x.test/cb?code=1&access_token=[redacted]&state=s'],
    ['Authorization: Bearer abcdefghijkl', 'Authorization: [redacted] [redacted]'],
    [`token ${jwt} here`, 'token [redacted] here'],
    ['-----BEGIN PRIVATE KEY-----\nMII\n-----END PRIVATE KEY-----', '[redacted]'],
    ['just some text with author: Rae', 'just some text with author: Rae'],
    ['GET http://127.0.0.1:8080/login?api_key=KEY-7777&page=2', 'GET http://127.0.0.1:8080/login?api_key=[redacted]&page=2'],
    ['grant_type=password&username=bo&password=hunter2', 'grant_type=password&username=bo&password=[redacted]'],
  ];
  for (const [input, want] of cases) assert.equal(redactCredentials(input), want, input);
});

// ---- scan of 30 December: text that kept the app busy for seconds, and credentials that got past the hiding
test('redactText is quick on long lists and on text that nearly looks like an address or a tag', () => {
  const { redactText } = require('../main/secrets.js');
  const long = { ids: Array.from({ length: 20000 }, (_, i) => `ORDER${String(i).padStart(9, '0')}`).join('\n'), dots: 'a.'.repeat(100000), dashes: 'a-'.repeat(100000), inputs: '<input '.repeat(30000), names: `<a${' name="x"'.repeat(20000)}` };
  for (const [name, text] of Object.entries(long)) { const from = performance.now(); assert.equal(redactText(text), text, name); const ms = performance.now() - from; assert.ok(ms < 1500, `${name}: ${Math.round(ms)} ms`); }
});

test('the end of a private key is still hidden without its first line, and a list before it stays', () => {
  const { redactText } = require('../main/secrets.js'), end = '-----END RSA PRIVATE KEY-----';
  assert.equal(redactText(`one two\nabcdefgh12\n  abcdefgh34==\n${end}\nabcdefgh56`), `one two\n[REDACTED]\n  [REDACTED]\n${end}\nabcdefgh56`);
});

test('passwords given to sshpass, mysql and redis-cli are hidden', () => {
  const { redactText } = require('../main/secrets.js');
  assert.equal(redactText('sshpass -p LEAK ssh me@host'), 'sshpass -p [REDACTED] ssh me@host');
  assert.equal(redactText('mysql -h db -u me -pLEAK shop'), 'mysql -h db -u me -p[REDACTED] shop');
  assert.equal(redactText("redis-cli -h db -a 'LEAK' ping"), "redis-cli -h db -a '[REDACTED]' ping");
  for (const text of ['mysql -h db -p shop', 'mysql --port 3306', 'mkdir -p out/mysql']) assert.equal(redactText(text), text);
});

test('History goes through only what it keeps of a long response, and hides a secret at the cut', () => {
  const { trimForDisk, MAX_BODY } = require('../main/history.js');
  const body = `${'x '.repeat(MAX_BODY / 2 - 10)}{"password":"${'LEAK'.repeat(20)}"} ${'y '.repeat(20 * 1024 * 1024)}`, from = performance.now();
  const kept = trimForDisk({ id: 'h', url: 'https://a.test', request: {}, response: { status: 200, headers: {}, body } }, []);
  const text = JSON.stringify(kept); assert.doesNotMatch(text, /LEAK/); assert.ok(text.length < MAX_BODY + 2000); assert.ok(performance.now() - from < 1500);
});
