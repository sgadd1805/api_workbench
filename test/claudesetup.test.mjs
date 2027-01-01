// What Claude Code is set up with: reading and changing its files (main/claudesetup.js). The formats are as Claude Code 2.1.358 wrote them.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const { createClaudeSetup, topOf, withTop, toolsOf, hideServer } = createRequire(import.meta.url)('../main/claudesetup.js');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-setup-'))); after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10 }));
let n = 0, home, repo, cc, trashed;
const at = (...p) => path.join(...p), write = (file, x) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof x === 'string' ? x : `${JSON.stringify(x, null, 2)}\n`); return file; };
const json = (...p) => JSON.parse(fs.readFileSync(at(...p), 'utf8')), md = (top, body = 'Do it.') => `---\n${top}\n---\n\n${body}\n`;
beforeEach(() => {
  const d = at(root, String(++n)); home = at(d, 'home'); repo = at(d, 'repo'); trashed = []; fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(at(repo, '.git'), { recursive: true });
  cc = createClaudeSetup({ env: {}, home, managed: at(d, 'org'), trash: async (p) => { trashed.push(p); fs.rmSync(p, { recursive: true }); } });
});
const plugin = (dir = at(home, '.claude', 'plugins', 'cache', 'team', 'java-tools', '1.2.0')) => {
  write(at(dir, '.claude-plugin', 'plugin.json'), { name: 'java-tools', version: '1.2.0', description: 'Java' }); write(at(dir, 'skills', 'mvn', 'SKILL.md'), md('description: Build')); write(at(dir, 'commands', 'hi.md'), 'Say hi'); write(at(dir, 'agents', 'checker.md'), md('name: checker\ndescription: Checks'));
  write(at(dir, 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } }); write(at(dir, '.mcp.json'), { mcpServers: { docs: { command: 'docs-server' } } });
  write(at(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'java-tools@team': [{ scope: 'user', installPath: dir, version: '1.2.0' }] } });
};

test('the fields at the top of a file: read, changed one by one, and the rest kept as written', () => {
  const s = '---\n# mine\nname: a\ndescription: >\n  Two\n  lines\nx-own: [1, 2]\n---\n\nBody\n';
  assert.equal(topOf(s).fields.description, 'Two lines\n'); assert.equal(withTop(s, { description: 'Now: this' }), '---\n# mine\nname: a\ndescription: \'Now: this\'\nx-own: [1, 2]\n---\n\nBody\n');
  assert.equal(withTop(s, { description: undefined, model: 'opus' }, 'New\n'), '---\n# mine\nname: a\nx-own: [1, 2]\nmodel: opus\n---\nNew\n');
  assert.equal(withTop('Only text', { description: 'x' }), '---\ndescription: x\n---\nOnly text'); assert.equal(withTop('---\r\nname: a\r\n---\r\nB\r\n', { name: 'b' }), '---\r\nname: b\r\n---\r\nB\r\n');
  assert.equal(topOf('---\ndescription: Use when: always\n---\nB').fields.description, 'Use when: always'); assert.equal(topOf('---\na: [\n---\nB').broken, true); assert.deepEqual(topOf('---\n---\nB'), { fields: {}, body: 'B', broken: false });
  assert.deepEqual(toolsOf('Read, Bash(git add *) Edit'), ['Read', 'Bash(git add *)', 'Edit']);
});
test('nothing there yet, and no project', async () => {
  const x = await cc.read(); assert.deepEqual([x.skills, x.commands, x.agents, x.docs, x.hooks, x.servers, x.plugins, x.rules, x.problems], [[], [], [], [], [], [], [], [], []]);
  assert.deepEqual(x.missing.map((m) => m.scope), ['user']); assert.deepEqual(fs.readdirSync(home), []);
});
test('skills: yours, the project\'s and a plugin\'s; the same name twice; on, off and back', async () => {
  execFileSync('git', ['init', '-q', repo]);
  plugin(); write(at(home, '.claude', 'skills', 'review', 'SKILL.md'), md('description: Mine')); write(at(repo, '.claude', 'skills', 'review', 'SKILL.md'), md('description: Theirs')); write(at(repo, '.claude', 'skills', 'deploy', 'SKILL.md'), md('description: Go\ndisable-model-invocation: true'));
  let x = await cc.read({ folder: repo }); const of = (name, scope) => x.skills.find((s) => s.name === name && (!scope || s.scope === scope));
  assert.deepEqual(x.skills.map((s) => [s.name, s.scope, s.who, s.shadowed]), [['review', 'user', 'both', ''], ['deploy', 'project', 'you', ''], ['review', 'project', 'both', 'user'], ['java-tools:mvn', 'plugin', 'both', '']]);
  assert.match(x.problems[0].text, /review is there twice/); const start = of('deploy').id;
  const { undo } = await cc.state({ folder: repo, kind: 'skills', id: start, value: 'off' }); assert.deepEqual(json(repo, '.claude', 'settings.local.json'), { skillOverrides: { deploy: 'off' } });
  assert.equal(execFileSync('git', ['status', '--short', '-uall'], { cwd: repo, encoding: 'utf8' }).includes('settings.local'), false); // the person's own, so out of Git
  x = await cc.read({ folder: repo }); assert.equal(of('deploy').state, 'off'); await cc.undo({ undo }); assert.deepEqual(json(repo, '.claude', 'settings.local.json'), {}); await assert.rejects(cc.undo({ undo }), /undone/);
  await cc.state({ kind: 'skills', id: of('review', 'user').id, value: 'name-only' }); assert.deepEqual(json(home, '.claude', 'settings.json'), { skillOverrides: { review: 'name-only' } });
  // Your own settings say name-only, so "on" for this project has to be written down.
  await cc.state({ folder: repo, kind: 'skills', id: of('review', 'project').id, value: 'on' }); assert.deepEqual(json(repo, '.claude', 'settings.local.json'), { skillOverrides: { review: 'on' } });
  await assert.rejects(cc.state({ folder: repo, kind: 'skills', id: of('java-tools:mvn').id, value: 'off' }), /plugin/);
});
test('make, save, copy and delete a skill, a command and a subagent', async () => {
  const { id } = await cc.create({ kind: 'skill', scope: 'user', name: 'refund-check', values: { description: 'Use when: a refund', who: 'you', body: 'Look.' } });
  const file = at(home, '.claude', 'skills', 'refund-check', 'SKILL.md'); assert.equal(fs.readFileSync(file, 'utf8'), '---\nname: refund-check\ndescription: \'Use when: a refund\'\ndisable-model-invocation: true\n---\n\nLook.\n');
  await assert.rejects(cc.create({ kind: 'skill', scope: 'user', name: 'refund-check', values: {} }), /already/); for (const name of ['../x', 'a/b', 'CON', 'con', '', 'synced']) await assert.rejects(cc.create({ kind: 'skill', scope: 'user', name, values: {} }), /A name has/);
  let s = (await cc.read()).skills[0]; assert.equal(s.body, 'Look.\n');
  await cc.save({ kind: 'skill', id, seen: s.seen, values: { description: 'New', who: 'both', tools: ['Read', 'Bash(git diff *)'], body: 'Look twice.\n' } });
  assert.equal(fs.readFileSync(file, 'utf8'), '---\nname: refund-check\ndescription: New\nallowed-tools: Read, Bash(git diff *)\n---\n\nLook twice.\n'); await assert.rejects(cc.save({ kind: 'skill', id, seen: s.seen, values: {} }), /changed meanwhile/);
  write(at(path.dirname(file), 'scripts', 'a.sh'), 'x'); assert.deepEqual((await cc.extras({ id })).files, [at('scripts', 'a.sh')]);
  await cc.copy({ folder: repo, kind: 'skill', id, scope: 'project' }); assert.ok(fs.existsSync(at(repo, '.claude', 'skills', 'refund-check', 'scripts', 'a.sh')));
  await cc.remove({ kind: 'skill', id }); assert.deepEqual(trashed, [path.dirname(file)]);
  await cc.create({ folder: repo, kind: 'command', scope: 'project', name: 'git:tidy', values: { body: 'Tidy' } }); assert.equal(fs.readFileSync(at(repo, '.claude', 'commands', 'git', 'tidy.md'), 'utf8'), '\nTidy\n'); assert.equal((await cc.read({ folder: repo })).commands[0].name, 'git:tidy');
  await assert.rejects(cc.create({ kind: 'agent', scope: 'user', name: 'a', values: {} }), /when to use/); await assert.rejects(cc.create({ kind: 'command', scope: 'project', name: 'a', values: {} }), /project first/);
  const a = await cc.create({ kind: 'agent', scope: 'user', name: 'tester', values: { description: 'Tests', tools: ['Read'], model: 'haiku', body: 'T' } }); assert.match(fs.readFileSync(a.path, 'utf8'), /tools: Read\n|model: haiku/);
  const off = await cc.state({ kind: 'agents', id: a.id, value: 'off' }); assert.deepEqual(json(home, '.claude', 'settings.json'), { permissions: { deny: ['Agent(tester)'] } }); assert.ok(off.undo); assert.equal((await cc.read()).agents[0].state, 'off');
  await cc.state({ kind: 'agents', id: a.id, value: 'on' }); assert.deepEqual(json(home, '.claude', 'settings.json'), {});
});
test('a file whose top can\'t be read is shown, and not written over', async () => {
  const f = write(at(home, '.claude', 'skills', 'odd', 'SKILL.md'), '---\na: [\n---\nB'), x = await cc.read(); assert.match(x.problems[0].text, /YAML/);
  await assert.rejects(cc.save({ kind: 'skill', id: x.skills[0].id, seen: x.skills[0].seen, values: { body: 'C' } }), /repair/); assert.equal(fs.readFileSync(f, 'utf8'), '---\na: [\n---\nB');
});
test('CLAUDE.md files, rules and AGENTS.md', async () => {
  write(at(repo, 'CLAUDE.md'), '# A\nb\n'); write(at(repo, 'AGENTS.md'), 'x'); write(at(repo, '.claude', 'rules', 'api', 'x.md'), md('paths: ["src/**"]')); write(at(home, '.claude', 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'), 'memory', 'MEMORY.md'), 'm');
  let x = await cc.read({ folder: repo }); assert.deepEqual(x.docs.map((d) => [path.basename(d.path), d.scope, d.lines, d.note]), [['CLAUDE.md', 'project', 2, ''], ['AGENTS.md', 'project', 1, 'Not read, because there is a CLAUDE.md'], ['x.md', 'project', 2, 'Only for src/**'], ['MEMORY.md', 'memory', 1, '']]);
  assert.deepEqual(x.missing.map((m) => path.basename(m.path)), ['CLAUDE.md', 'CLAUDE.local.md']); write(at(repo, 'CLAUDE.md'), '@AGENTS.md\n'); x = await cc.read({ folder: repo }); assert.equal(x.docs[1].note, 'Read through CLAUDE.md');
  await cc.make({ path: x.missing[0].path }); assert.equal(fs.readFileSync(at(home, '.claude', 'CLAUDE.md'), 'utf8'), ''); await assert.rejects(cc.make({ path: at(home, 'other.md') }), /can't be made/); fs.unlinkSync(at(repo, 'CLAUDE.md')); assert.equal((await cc.read({ folder: repo })).docs.find((d) => /AGENTS/.test(d.path)).note, '');
});
test('keys and tokens stay out of the page, and are kept on a save', () => {
  const raw = { type: 'stdio', command: 'npx', args: ['-y', 'pg', '--api-key', 'abc123', '--token=t0ps', 'postgres://me:pw@db:5432/x?sslmode=require', '--verbose'], env: { PGHOST: 'localhost', AWS_PROFILE: 'dev', DB_PASSWORD: 'hunter2', API: '${API}', NEUTRAL: 'zzz' } };
  const { shown, secrets } = hideServer(raw), text = JSON.stringify(shown); for (const s of ['abc123', 't0ps', ':pw@', 'hunter2', 'zzz']) assert.ok(!text.includes(s), s);
  assert.deepEqual(shown.env.filter((e) => !e.value.startsWith('•')).map((e) => e.name), ['PGHOST', 'AWS_PROFILE', 'API']); assert.equal(Object.keys(secrets).length, 5); assert.deepEqual(hideServer(raw), { shown, secrets });
  const h = hideServer({ type: 'http', url: 'https://x.test/mcp?token=abc', headers: { Authorization: 'Bearer abc', Accept: 'text/plain' } }).shown; assert.ok(!JSON.stringify(h).includes('abc')); assert.equal(h.headers[1].value, 'text/plain');
});
test('MCP servers: every place, add, save without the secrets, off for one project, approve, delete with undo', async () => {
  const state = write(at(home, '.claude.json'), { numStartups: 4, mcpServers: { pg: { type: 'stdio', command: 'pg', args: [], env: { PW: 'hunter2', PGHOST: 'localhost' }, own: 1 } }, projects: { [repo]: { hasTrust: true, mcpServers: { loc: { type: 'http', url: 'https://l.test' } } } } }); fs.chmodSync(state, 0o600);
  write(at(repo, '.mcp.json'), { mcpServers: { docs: { command: 'docs' } } }); plugin(); const sub = at(repo, 'sub'); fs.mkdirSync(sub);
  let x = await cc.read({ folder: repo }); const of = (name) => x.servers.find((s) => s.name === name); assert.deepEqual(x.servers.map((s) => [s.name, s.scope, s.state]), [['pg', 'user', 'on'], ['loc', 'local', 'on'], ['docs', 'project', 'ask'], ['java-tools:docs', 'plugin', 'on']]);
  assert.deepEqual((await cc.read({ folder: sub })).servers.map((s) => s.name), ['pg', 'loc', 'java-tools:docs']); assert.ok(!JSON.stringify(x).includes('hunter2')); assert.deepEqual(Object.values((await cc.reveal({ id: of('pg').id })).secrets), ['hunter2']);
  const pg = of('pg'), values = { type: 'stdio', command: 'pg2', args: ['-v'], env: [...pg.env, { name: 'X', value: 'y' }] }; const saved = await cc.server({ id: pg.id, seen: pg.seen, values });
  assert.deepEqual(json(home, '.claude.json').mcpServers.pg, { own: 1, type: 'stdio', command: 'pg2', args: ['-v'], env: { PW: 'hunter2', PGHOST: 'localhost', X: 'y' } }); if (process.platform !== 'win32') assert.equal(fs.statSync(state).mode & 0o777, 0o600);
  await assert.rejects(cc.server({ id: pg.id, seen: pg.seen, values }), /changed meanwhile/);
  // Claude Code writes its file between the change and its undo: only the change is taken back.
  const now = json(home, '.claude.json'); now.numStartups = 5; write(state, now); await cc.undo({ undo: saved.undo }); assert.deepEqual([json(home, '.claude.json').numStartups, json(home, '.claude.json').mcpServers.pg.command], [5, 'pg']);
  await cc.state({ folder: repo, kind: 'servers', id: pg.id, value: 'off' }); await cc.state({ folder: repo, kind: 'servers', id: of('java-tools:docs').id, value: 'off' }); assert.deepEqual(json(home, '.claude.json').projects[repo].disabledMcpServers, ['pg', 'plugin:java-tools:docs']); await assert.rejects(cc.state({ kind: 'servers', id: pg.id, value: 'off' }), /project first/);
  await cc.state({ folder: repo, kind: 'servers', id: of('docs').id, value: 'on' }); assert.deepEqual(json(repo, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['docs'] }); await cc.state({ folder: repo, kind: 'servers', id: of('docs').id, value: 'off' }); assert.deepEqual(json(repo, '.claude', 'settings.local.json'), { enabledMcpjsonServers: [], disabledMcpjsonServers: ['docs'] });
  x = await cc.read({ folder: repo }); assert.deepEqual(x.servers.map((s) => s.state), ['off', 'on', 'off', 'off']);
  const added = await cc.server({ folder: repo, scope: 'project', name: 'web', values: { type: 'http', url: 'https://w.test', headers: [] } }); assert.deepEqual(json(repo, '.mcp.json').mcpServers.web, { type: 'http', url: 'https://w.test' }); await assert.rejects(cc.server({ folder: repo, scope: 'project', name: 'web', values: { type: 'http', url: 'https://w.test' } }), /already/); await assert.rejects(cc.server({ scope: 'user', name: 'f', values: { type: 'http', url: 'file:///x' } }), /http/);
  const gone = await cc.dropServer({ folder: repo, id: added.id }); assert.deepEqual(Object.keys(json(repo, '.mcp.json').mcpServers), ['docs']); await cc.undo(gone); assert.ok(json(repo, '.mcp.json').mcpServers.web); await assert.rejects(cc.dropServer({ folder: repo, id: of('java-tools:docs').id }), /can't be changed/);
  assert.ok(!fs.existsSync(`${state}.lock`)); assert.equal(json(home, '.claude.json').projects[repo].hasTrust, true);
});
test('Claude Code\'s own lock is waited for, and a stale one taken', async () => {
  const lock = at(home, '.claude.json.lock'), add = (name) => cc.server({ scope: 'user', name, values: { type: 'stdio', command: 'a' } }); fs.mkdirSync(lock); let done = false; const p = add('a').then(() => { done = true; });
  await new Promise((r) => { setTimeout(r, 150); }); assert.equal(done, false); fs.rmdirSync(lock); await p; fs.mkdirSync(lock); fs.utimesSync(lock, 1, 1); await add('b'); assert.deepEqual(Object.keys(json(home, '.claude.json').mcpServers), ['a', 'b']);
});
test('hooks and permissions: add, change, move and take out', async () => {
  const s = write(at(home, '.claude', 'settings.json'), '{\n    "model": "opus"\n}'); await cc.saveHook({ scope: 'user', event: 'PostToolUse', matcher: 'Edit|Write', command: 'mvn -q test', timeout: '30' });
  assert.equal(fs.readFileSync(s, 'utf8'), JSON.stringify({ model: 'opus', hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'mvn -q test', timeout: 30 }] }] } }, null, 4));
  let [h] = (await cc.read()).hooks; assert.deepEqual([h.event, h.matcher, h.what], ['PostToolUse', 'Edit|Write', 'mvn -q test']); await cc.saveHook({ id: h.id, event: 'Stop', matcher: '', command: 'echo', timeout: '' }); assert.deepEqual(json(s).hooks, { Stop: [{ hooks: [{ type: 'command', command: 'echo' }] }] }); await assert.rejects(cc.dropHook({ id: h.id }), /isn't there/);
  [h] = (await cc.read()).hooks; const { undo } = await cc.dropHook({ id: h.id }); assert.deepEqual(json(s), { model: 'opus' }); await cc.undo({ undo }); assert.ok(json(s).hooks.Stop);
  await cc.addRule({ scope: 'user', which: 'allow', rule: 'Bash(npm test *)' }); await assert.rejects(cc.addRule({ scope: 'user', which: 'allow', rule: 'Bash(npm test *)' }), /already/); const [r] = (await cc.read()).rules; assert.equal(r.rule, 'Bash(npm test *)'); await cc.dropRule({ id: r.id }); assert.deepEqual(json(s).permissions, { allow: [] });
});
test('plugins go on and off; what the organization decides stays; broken JSON is left alone', async () => {
  plugin(); let [p] = (await cc.read()).plugins; assert.deepEqual([p.on, p.there, p.has], [true, true, { skills: 1, commands: 1, agents: 1, hooks: 1, servers: 1 }]); await cc.state({ kind: 'plugins', id: p.id, value: 'off' }); assert.deepEqual(json(home, '.claude', 'settings.json'), { enabledPlugins: { 'java-tools@team': false } });
  const x = await cc.read(); assert.deepEqual([x.plugins[0].on, x.skills[0].off, x.servers[0].off], [false, true, true]);
  write(at(path.dirname(home), 'org', 'managed-settings.json'), { enabledPlugins: { 'java-tools@team': true } }); [p] = (await cc.read()).plugins; assert.deepEqual([p.on, p.fixed], [true, true]); await assert.rejects(cc.state({ kind: 'plugins', id: p.id, value: 'off' }), /organization/);
  write(at(home, '.claude', 'settings.json'), '{ "a": "s3cret", }'); const y = await cc.read(); assert.match(y.problems[0].text, /isn't valid JSON/); assert.ok(!JSON.stringify(y).includes('s3cret')); await assert.rejects(cc.addRule({ scope: 'user', which: 'deny', rule: 'Read' }), /Repair it first/); assert.equal(fs.readFileSync(at(home, '.claude', 'settings.json'), 'utf8'), '{ "a": "s3cret", }');
});
test('a linked settings file stays linked', { skip: process.platform === 'win32' }, async () => {
  const f = write(at(home, 'dotfiles', 's.json'), {}); fs.mkdirSync(at(home, '.claude')); fs.symlinkSync(f, at(home, '.claude', 'settings.json')); await cc.addRule({ scope: 'user', which: 'ask', rule: 'Bash' }); assert.ok(fs.lstatSync(at(home, '.claude', 'settings.json')).isSymbolicLink()); assert.deepEqual(json(f), { permissions: { ask: ['Bash'] } });
});
