// The Claude Code setup page: what it shows (renderer/app/claudesetup.js, views/claudesetup.js) and what its buttons do with what
// is typed (actions/claudesetup.js). The files themselves are in claudesetup.test.mjs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const calls = []; let data, answers = {}, open = [];
const api = {
  claudeSetup: async (op, args) => { calls.push([op, args]); return op === 'read' ? structuredClone(data) : answers[op] || { ok: true, undo: 'u1' }; },
  openFolders: async () => open,
  claudeChat: async (op, args) => { calls.push([op, args]); return op === 'job' ? { ok: true, answer: { name: 'Refund check!', description: 'Checks refunds.', body: '1. Look.' } } : { ok: true, chats: [], models: [], profiles: [] }; },
};
globalThis.window = { electronAPI: new Proxy(api, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), dispatchEvent() {}, addEventListener() {} };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k === 'length' ? 0 : fakeEl()), set: () => true, apply: () => fakeEl(), construct: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };
const { DB, S, normalizeDB, addProject } = await import('../renderer/app/store.js');
const { joinArgs, splitArgs, setupFolder, shortPath, whenOf, onlyFor, creates, commandOf } = await import('../renderer/app/claudesetup.js');
const { setupActions: A, onSetupInput, onSetupChange, readSetup } = await import('../renderer/app/actions/claudesetup.js');
const { setupPageHtml, setupSideHtml } = await import('../renderer/app/views/claudesetup.js');
const C = S.claudeSetup, skill = (name, scope, more = {}) => ({ id: `skill|${scope}|${name}`, kind: 'skill', scope, name, path: `/home/me/.claude/skills/${name}/SKILL.md`, dir: `/home/me/.claude/skills/${name}`, plugin: '', off: false, broken: false, big: false, seen: 'v1', description: `About ${name}`, hint: '', model: '', tools: [], who: 'both', body: 'Do it.\n', state: 'on', fixed: false, shadowed: '', ...more });
const ops = () => calls.map(([op]) => op).filter((op) => op !== 'read'), sent = (op) => calls.findLast(([o]) => o === op)[1], confirm = (v) => { const m = S.modal; S.modal = null; return m.onOk(v || {}); };
beforeEach(async () => {
  calls.length = 0; answers = { extras: { ok: true, files: [] } }; normalizeDB(DB); DB.projects = []; DB.settings.chat.on = true; S.modal = null;
  const p = addProject('Orders'); p.codeFolder = '/work/orders'; S.projectId = p.id;
  data = { ok: true, own: '/home/me/.claude', home: '/home/me', state: '/home/me/.claude.json', folder: '/work/orders', trash: 'Recycle Bin', problems: [], skills: [skill('mine', 'user'), skill('<b>odd</b>', 'project', { shadowed: 'user' }), skill('jt:fmt', 'plugin'), skill('old', 'user', { state: 'off' })], commands: [], agents: [], docs: [], missing: [], hooks: [], hooksOff: false, plugins: [], rules: [], modes: [], files: [],
    servers: [{ id: 'server|user|pg', key: 'pg', name: 'pg', scope: 'user', state: 'on', fixed: false, off: false, plugin: '', seen: 's1', type: 'stdio', command: 'npx', args: ['pg', '--key', '••••••1'], url: '', env: [{ name: 'PW', value: '••••••2' }], headers: [] }, { id: 'server|project|docs', key: 'docs', name: 'docs', scope: 'project', state: 'ask', fixed: false, off: false, plugin: '', seen: 's2', type: 'stdio', command: 'node', args: ['d.js'], url: '', env: [], headers: [] }] };
  Object.assign(C, { kind: 'skills', filter: 'all', find: '', picked: null, at: '', draft: null, form: null, data: null, error: '', extras: {} }); await readSetup();
});

test('arguments on one line and back', () => {
  for (const args of [[], ['a', 'b c'], ['C:\\x\\', 'it\'s', 'say "hi"', 'it\'s "both"', ''], ['--x=1 2']]) assert.deepEqual(splitArgs(joinArgs(args)), args);
  assert.equal(joinArgs(['-y', 'a b']), '-y "a b"'); assert.deepEqual(splitArgs(' a  "b c"d '), ['a', 'b cd']);
});
test('words: paths, moments and what a hook is for', () => {
  assert.equal(shortPath('/work/orders/.mcp.json'), '.mcp.json'); assert.equal(shortPath('/home/me/.claude/x'), '~/.claude/x'); assert.equal(shortPath('/work/orders2/x'), '/work/orders2/x');
  assert.equal(whenOf({ event: 'PostToolUse', matcher: 'Edit|Write' }), 'After Claude edits a file'); assert.equal(whenOf({ event: 'PostToolUse', matcher: 'Bash' }), 'After Claude used a tool'); assert.equal(whenOf({ event: 'New', matcher: '' }), 'New'); assert.equal(onlyFor('A|B|C'), 'Only for A, B and C');
});
test('the lists: groups, what is not used, and names written as text', () => {
  const html = setupPageHtml(); assert.match(html, /Yours <code>~\/\.claude\/skills/); assert.match(html, /Not used, because yours has the same name/); assert.match(html, /With its plugin/); assert.ok(!html.includes('<b>odd</b>')); assert.match(setupSideHtml(), /Skills<\/span><span class="hint">4/);
  A['ccsetup-filter']({ filter: 'off' }); assert.ok(!setupPageHtml().includes('About mine')); C.filter = 'all'; C.find = 'FMT'; assert.ok(setupPageHtml().includes('jt:fmt') && !setupPageHtml().includes('About mine'));
  for (const kind of ['commands', 'agents', 'docs', 'hooks', 'servers', 'plugins', 'rules', 'files']) { C.kind = kind; assert.match(setupPageHtml(), /class="page-head"/); }
});
test('another project, or none', async () => {
  assert.equal(setupFolder(), '/work/orders'); onSetupChange({ id: 'cs-project', value: '', dataset: {} }); await new Promise((r) => { setTimeout(r, 5); }); assert.equal(setupFolder(), ''); assert.equal(sent('read').folder, '');
  const q = addProject('Other'); q.codeFolder = '/work/other'; S.projectId = q.id; assert.equal(setupFolder(), '/work/other');
  S.projectId = null; open = ['/work/window']; await readSetup(); assert.equal(sent('read').folder, '/work/window'); assert.match(setupSideHtml(), /<option value="\/work\/window" selected>window</); open = []; await readSetup();
});
test('what is typed is saved with the version it was read from, and asked about before it is lost', async () => {
  A['ccsetup-pick']({ id: 'skill|user|mine' }); onSetupInput({ id: 'cs-description', value: 'New', dataset: { cs: 'description' } });
  A['ccsetup-pick']({ id: 'skill|user|old' }); assert.match(S.modal.title, /Leave without saving/); S.modal = null; assert.equal(C.at, 'skill|user|mine');
  answers.save = { ok: false, error: 'The file was changed meanwhile. Look at it again before you save.' }; await A['ccsetup-save'](); assert.equal(sent('save').seen, 'v1'); assert.equal(sent('save').values.description, 'New'); assert.deepEqual([C.draft.values.description, C.draft.changed], ['New', true]);
  answers.save = { ok: true }; await A['ccsetup-save'](); assert.equal(C.draft.changed, false);
  // A read while something is typed leaves it alone.
  onSetupInput({ id: 'cs-body', value: 'typed', dataset: { cs: 'body' } }); data.skills[0].body = 'other'; data.skills[0].seen = 'v2'; await readSetup(); assert.deepEqual([C.draft.values.body, C.draft.seen], ['typed', 'v1']);
});
test('hidden values stay hidden, and go back as they came', async () => {
  C.kind = 'servers'; A['ccsetup-pick']({ id: 'server|user|pg' }); const html = setupPageHtml(); assert.ok(!/•\d/.test(html)); assert.match(html, /data-of="args"/); assert.match(html, /data-of="env-0"/);
  assert.equal(commandOf(data.servers[0]), 'npx pg --key ••••••'); onSetupInput({ id: 'cs-command', value: 'npx2', dataset: { cs: 'command' } }); await A['ccsetup-save'](); assert.deepEqual(sent('server').values.args, ['pg', '--key', '••••••1']);
  answers.reveal = { ok: true, secrets: { '••••••1': 'k e', '••••••2': 'pw' } }; await A['ccsetup-show']({ of: 'args' }); assert.deepEqual(splitArgs(C.draft.values.args), ['pg', '--key', 'k e']); assert.equal(C.draft.values.env[0].value, '••••••2');
});
test('approving and adding a server show the command and wait for a yes', async () => {
  C.kind = 'servers'; A['ccsetup-approve']({ id: 'server|project|docs' }); assert.match(S.modal.html, /node d\.js/); assert.deepEqual(ops(), []); await confirm(); assert.deepEqual([sent('state').id, sent('state').value], ['server|project|docs', 'on']);
  A['ccsetup-new'](); Object.assign(C.form, { name: 'x' }); Object.assign(C.form.values, { command: 'run', args: '"a <b>"' }); assert.equal(creates(), '~/.claude.json'); await A['ccsetup-create'](); assert.match(S.modal.html, /run &quot;a &lt;b&gt;&quot;/); assert.ok(!ops().includes('server')); await confirm(); assert.deepEqual(sent('server').values.args, ['a <b>']);
});
test('deleting asks first', async () => { A['ccsetup-pick']({ id: 'skill|user|mine' }); A['ccsetup-delete'](); assert.match(S.modal.hint, /Recycle Bin/); assert.ok(!ops().includes('remove')); await confirm(); assert.equal(sent('remove').id, 'skill|user|mine'); });
test('Claude fills in the form; only the words and the form are sent, and nothing is saved', async () => {
  A['ccsetup-new'](); A['ccsetup-write'](); await confirm({ text: 'check refunds' }); const { job, text } = sent('job'); assert.equal(job, 'ccfile'); assert.match(text, /Kind: skill/); assert.ok(!text.includes('About mine') && !text.includes('/home/me'));
  assert.deepEqual([C.form.name, C.form.values.description, C.form.values.body], ['refund-check', 'Checks refunds.', '1. Look.']); assert.ok(!ops().includes('create')); assert.equal(creates(), '~/.claude/skills/refund-check/SKILL.md');
});
test('none of its buttons has the name of another page\'s', async () => { const { ACTIONS } = await import('../renderer/app/actions/index.js'); for (const [k, fn] of Object.entries(A)) assert.equal(ACTIONS[k], fn, k); });
