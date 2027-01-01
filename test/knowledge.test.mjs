// The knowledge base: keeping what was said in Claude Code's sessions and searching it (main/knowledge-worker.js), and its thread (main/knowledge.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createKnowledge, passages, matchOf } = require('../main/knowledge-worker.js');
const { createKnowledgeBase } = require('../main/knowledge.js');

const T = (n) => new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString(), at = (n) => Date.parse(T(n));
const line = (type, content, n, more) => JSON.stringify({ cwd: '/home/me/orders', gitBranch: 'main', type, uuid: `${type}${n}${Math.random()}`, timestamp: T(n), message: { role: type, content }, ...more });
const you = (text, n, more) => line('user', text, n, more), claude = (text, n, more) => line('assistant', [{ type: 'text', text }], n, more);

function start(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-kb-')), from = path.join(root, 'projects'), dir = path.join(root, 'data', 'knowledge'), made = [];
  const create = () => { const k = createKnowledge({ dir, folder: () => from }); made.push(k); return k; };
  t.after(async () => { for (const k of made) await k.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const k = create(), ok = async (op, args) => { const r = await k.ask(op, args); assert.equal(r.ok, true, r.error); return r; };
  return { dir, from, k, ok, create,
    put(project, id, lines) { const d = path.join(from, project); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${id}.jsonl`), `${lines.join('\n')}\n`); },
    drop: (project, id) => fs.rmSync(path.join(from, project, `${id}.jsonl`)),
    copy: (id) => JSON.parse(fs.readFileSync(path.join(dir, 'sessions', `${id}.json`), 'utf8')),
    ids: async (query, more) => (await ok('search', { query, ...more })).hits.map((h) => h.id),
    said: async (id) => (await ok('open', { id, all: true })).items.map((m) => m.text) };
}

test('nothing is made on disk until the first update', async (t) => {
  const s = start(t);
  assert.deepEqual((({ sessions, gone, folders }) => ({ sessions, gone, folders }))(await s.ok('state')), { sessions: 0, gone: 0, folders: [] });
  assert.deepEqual((await s.ok('search', { query: 'x' })).hits, []); assert.equal(fs.existsSync(s.dir), false);
  assert.equal((await s.k.ask('open', { id: 'x' })).ok, false); assert.equal((await s.k.ask('constructor')).ok, false);
});
test('what was said is kept; commands, output, subagents and what was added are not', async (t) => {
  const s = start(t);
  s.put('-a', 'one', [you('<system-reminder>be nice</system-reminder>Why does it hang?', 1), '{broken',
    line('assistant', [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'cat hidden-command' } }], 2),
    line('user', [{ type: 'tool_result', tool_use_id: 't', content: 'hidden-output' }], 3), claude('from a subagent', 4, { isSidechain: true }), claude('A deadlock.', 5)]);
  s.put('-a', 'empty', [JSON.stringify({ type: 'mode' })]);
  const r = await s.ok('update'); assert.deepEqual([r.added, r.changed, r.sessions, r.failed], [1, 0, 1, []]);
  assert.deepEqual(await s.said('one'), ['Why does it hang?', 'Let me look.', 'A deadlock.']);
  for (const w of ['hidden', 'subagent', 'nice']) assert.deepEqual(await s.ids(w), [], w);
  assert.deepEqual((({ title, cwd, branch, from, to }) => [title, cwd, branch, from, to])(s.copy('one')), ['Why does it hang?', '/home/me/orders', 'main', at(1), at(5)]);
  const again = await s.ok('update'); assert.deepEqual([again.added, again.changed], [0, 0]);
});
test('a long message is kept whole', async (t) => {
  const s = start(t), long = `${'word '.repeat(9000)}needle`; s.put('-a', 'one', [you('q', 1), claude(long, 2)]); await s.ok('update');
  assert.equal((await s.said('one'))[1], long); assert.deepEqual(await s.ids('needle'), ['one']);
});
test('a copy stays when the original goes, gets shorter or grows', async (t) => {
  const s = start(t);
  s.put('-a', 'one', [you('first question', 1), claude('first answer', 2)]); s.put('-a', 'two', [you('other', 3), claude('kept words', 4)]); await s.ok('update');
  s.put('-a', 'one', [you('first question', 1), claude('first answer', 2), you('second question', 5)]); assert.equal((await s.ok('update')).changed, 1);
  assert.deepEqual(await s.said('one'), ['first question', 'first answer', 'second question']);
  s.put('-a', 'one', [you('second question', 5), claude('third answer', 6)]); await s.ok('update');
  assert.deepEqual(await s.said('one'), ['first question', 'first answer', 'second question', 'third answer']);
  s.drop('-a', 'two'); const r = await s.ok('update'); assert.deepEqual([r.sessions, r.gone], [2, 1]);
  const [hit] = (await s.ok('search', { query: 'kept words' })).hits; assert.deepEqual([hit.id, hit.gone], ['two', 1]);
  s.put('-a', 'one', [you('second question', 5), claude('third answer', 6), you('more', 7)]); await s.ok('update'); assert.equal((await s.ok('state')).gone, 1, 'also after the index is made again');
  fs.rmSync(s.from, { recursive: true }); assert.deepEqual((({ sessions, gone }) => [sessions, gone])(await s.ok('update')), [2, 2]);
});
test('a fork opens whole, and what it shares is found once; one session in two folders is one', async (t) => {
  const s = start(t), shared = [you('about the retry', 1), claude('three times', 2)];
  s.put('-a', 'older', shared); s.put('-a', 'fork', [...shared, you('and the timeout', 3)]);
  s.put('-a', 'moved', [you('before the move', 4)]); s.put('-b', 'moved', [you('before the move', 4), claude('after the move', 5)]);
  assert.equal((await s.ok('update')).sessions, 3);
  assert.deepEqual(await s.said('fork'), ['about the retry', 'three times', 'and the timeout']); assert.equal((await s.ok('search', { query: '"three times"' })).hits.length, 1);
  assert.deepEqual(await s.said('moved'), ['before the move', 'after the move']);
});
test('credentials are in neither the copy nor the index', async (t) => {
  const s = start(t), token = `ghp_${'a1B2'.repeat(9)}`;
  s.put('-a', 'one', [you(`use ${token} here`, 1), claude('postgres://me:hunter2pass@db/x and the vault word is plumtree77', 2)]);
  await s.ok('update', { known: ['plumtree77'] }); assert.match((await s.said('one'))[1], /REDACTED[\s\S]*REDACTED/);
  for (const f of fs.readdirSync(s.dir, { recursive: true })) { const p = path.join(s.dir, f); if (fs.statSync(p).isFile()) for (const w of [token, 'hunter2pass', 'plumtree77']) assert.equal(fs.readFileSync(p).includes(w), false, `${w} in ${f}`); }
});
test('only the user can read what is kept', { skip: process.platform === 'win32' }, async (t) => {
  const s = start(t); s.put('-a', 'one', [you('q', 1)]); await s.ok('update'); const mode = (...p) => fs.statSync(path.join(s.dir, ...p)).mode & 0o777;
  assert.deepEqual([mode(), mode('index.db'), mode('sessions', 'one.json')], [0o700, 0o600, 0o600]);
});
test('Claude Code\'s own files are only read', async (t) => {
  const s = start(t); s.put('-a', 'one', [you('q', 1), claude('a', 2)]); const f = path.join(s.from, '-a', 'one.jsonl'), was = [fs.readFileSync(f, 'utf8'), fs.statSync(f).mtimeMs, fs.readdirSync(path.join(s.from, '-a'))];
  await s.ok('update'); await s.ok('remove', { id: 'one' }); await s.ok('update'); await s.ok('clear');
  assert.deepEqual([fs.readFileSync(f, 'utf8'), fs.statSync(f).mtimeMs, fs.readdirSync(path.join(s.from, '-a'))], was);
});
test('search: word forms, names, the word being typed, exact words, and anything else that is typed', async (t) => {
  const s = start(t);
  s.put('-a', 'one', [you('The batch had two deadlocks on order_id', 1), claude('The status of the batch is fine', 2)]); s.put('-b', 'two', [you('fine status, no batch', 30, { cwd: 'C:\\work\\shop' })]); await s.ok('update');
  assert.deepEqual(await s.ids('deadlock'), ['one']); assert.deepEqual(await s.ids('order_id'), ['one']); assert.deepEqual(await s.ids('ord'), ['one']); assert.deepEqual(await s.ids('ord '), [], 'a finished word is a whole word');
  assert.deepEqual(await s.ids('"status of the batch"'), ['one']); assert.deepEqual(await s.ids('NETWORK'), []);
  for (const q of ['"', 'a"b (', 'AND', 'NOT *', 'title:batch', '(((', '^', '{x}', 'batch AND', "'; DROP TABLE sessions", '\0', '💥']) await s.ok('search', { query: q });
  assert.deepEqual(await s.ids('((('), [], 'no word in it'); assert.equal((await s.ok('search', { query: '' })).hits.map((h) => h.id).join(), 'two,one');
  const some = await s.ok('search', { query: 'deadlocks zebra' }); assert.deepEqual([some.partial, some.hits.map((h) => h.id)], [true, ['one']]);
  assert.match((await s.ok('search', { query: 'deadlock' })).hits[0].parts[0].text, /two \x01deadlocks\x02 on/);
  assert.deepEqual(await s.ids('status', { folder: 'C:\\work\\shop' }), ['two']); assert.deepEqual(await s.ids('status', { since: at(20) }), ['two']);
  const one = await s.ok('search', { query: 'batch', limit: 1 }); assert.deepEqual([one.hits.length, one.more], [1, true]);
});
test('opening: around a message, or all of it; a made-up id is refused', async (t) => {
  const s = start(t); s.put('-a', 'one', Array.from({ length: 500 }, (_, i) => you(`message ${i}`, i))); await s.ok('update');
  const r = await s.ok('open', { id: 'one', message: 250 }); assert.deepEqual([r.items[0].n, r.items.length, r.before, r.after], [150, 200, 150, 150]);
  const all = await s.ok('open', { id: 'one', message: 250, all: true }); assert.deepEqual([all.items.length, all.before, all.after], [500, 0, 0]);
  for (const id of ['../removed', '..', '', null, { a: 1 }, 'one.json']) for (const op of ['open', 'remove']) assert.equal((await s.k.ask(op, { id })).ok, false);
});
test('a deleted copy leaves no text behind and doesn\'t come back', async (t) => {
  const s = start(t); s.put('-a', 'one', [you('xylophone', 1)]); s.put('-a', 'two', [you('stays', 2)]); await s.ok('update');
  assert.equal((await s.ok('remove', { id: 'one' })).sessions, 1); assert.equal(fs.readFileSync(path.join(s.dir, 'index.db')).includes('xylophone'), false);
  s.put('-a', 'one', [you('xylophone', 1), you('more', 3)]); assert.equal((await s.ok('update')).sessions, 1); assert.deepEqual(await s.ids('xylophone'), []);
  await s.ok('clear'); assert.equal(fs.existsSync(s.dir), false); assert.equal((await s.ok('update')).sessions, 2, 'after deleting everything it starts afresh');
});
test('folders that are left out', async (t) => {
  const s = start(t); s.put('-a', 'in', [you('q', 1, { cwd: '/work/secret/api' })]); s.put('-b', 'near', [you('q', 2, { cwd: '/work/secret-not' })]); s.put('-c', 'win', [you('q', 3, { cwd: 'C:\\x\\y' })]);
  await s.ok('update', { leaveOut: ['/work/secret/', 'C:\\x', ' '] }); assert.deepEqual(await s.ids(''), ['near']);
});
test('a damaged or older index is made again and loses nothing; a damaged copy is named', async (t) => {
  const s = start(t); s.put('-a', 'one', [you('words', 1)]); s.put('-a', 'two', [you('words too', 2)]); await s.ok('update'); await s.k.close(); s.drop('-a', 'one');
  const index = path.join(s.dir, 'index.db'); fs.writeFileSync(index, 'not a database at all'.repeat(100));
  const k = s.create(); assert.equal((await k.ask('search', { query: 'words' })).hits.length, 2); await k.close(); fs.rmSync(index);
  fs.writeFileSync(path.join(s.dir, 'sessions', 'one.json'), '{"id":'); const l = s.create(), r = await l.ask('state'); assert.deepEqual([r.sessions, r.failed.map((f) => f.id)], [1, ['one']]);
});
test('in its thread: how far it is, the app\'s secrets, and going on after a stop', async (t) => {
  const s = start(t), told = []; for (let i = 0; i < 12; i++) s.put('-a', `s${i}`, [you(`plumtree77 number ${i}`, i)]);
  const was = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = path.dirname(s.from);
  const k = createKnowledgeBase({ dir: s.dir, secrets: async (extra) => [...extra, 'plumtree77'], onEvent: (m) => told.push(m) });
  t.after(async () => { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; await k.close(); });
  const [a, b] = await Promise.all([k.ask('update', { secrets: [] }), k.ask('update')]); assert.deepEqual([a.ok, a.sessions, b.sessions], [true, 12, 12]); assert.deepEqual(told.at(-1), { event: 'progress', done: 10, total: 12 });
  assert.equal((await k.ask('search', { query: 'plumtree77' })).hits.length, 0); assert.equal((await k.ask('nope')).ok, false);
  await k.close(); assert.equal((await k.ask('state')).sessions, 12); await k.clear(); assert.equal(fs.existsSync(s.dir), false);
});
test('passages and what is searched for', () => {
  const text = `${'a '.repeat(700)}\n\n${'b '.repeat(900)}😀`; assert.equal(passages(text).join(''), text); assert.ok(passages(text).every((p) => p.length <= 1800)); assert.ok(!passages(text)[0].includes('b'));
  assert.ok(passages('😀'.repeat(2000)).every((p) => !/^[\udc00-\udfff]/.test(p))); assert.deepEqual(passages(' \n'), []);
  assert.deepEqual(matchOf('a "b c" d'), ['"a" AND "b c" AND "d"*', '"a" OR "b c" OR "d"*']); assert.equal(matchOf(' ( '), null); assert.equal(matchOf(undefined), null);
});
