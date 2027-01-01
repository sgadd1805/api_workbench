// Pipelines: the order the steps run in (renderer/app/pipelines.js), the command lines of scripts and tests and the kept runs
// (main/pipelines.js), api-client.json, backups, and the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import schema from '../docs/api-client.schema.json' with { type: 'json' };

const require = createRequire(import.meta.url), win = process.platform === 'win32';
const main = require('../main/pipelines.js'), { listShells } = require('../main/terminal.js'), tasks = require('../main/tasks.js'), logs = require('../main/logs.js');
const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
const { DB, S, normalizeDB, addProject, addFolder, addRequest, newReq } = await import('../renderer/app/store.js');
const { scriptResult, refusedWrite, stepsForScript, confirmsWhy, argsOf, stateWord, askNames, newPipeline, newStep, startRun, stepWhat, stepName, stepProblem, testCounts, reportOf, duration, runs } = await import('../renderer/app/pipelines.js');
const { applyConfig, exportConfig, riskyChanges } = await import('../renderer/app/config.js');
const { buildBackup, restoreBackup } = await import('../renderer/app/backup.js');
const { validateSchema } = await import('../renderer/app/openapi/schema.js');
const { tasksPageHtml } = await import('../renderer/app/views/tasks.js');
const fresh = () => { Object.assign(DB, { projects: [], features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); };
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-'));

// ---- the order
const describe = (s) => ({ name: s.name, what: '' });
const script = (name, f = {}) => newStep('script', { name, file: 'x.sh', ...f });
const watch = (name, f = {}) => newStep('logs', { name, sourceId: 'l', ...f });
// Steps named in `bad` fail. A watch fails when `watchFails` resolves.
const go = (steps, { bad = [], from = 0, run, watched } = {}) => {
  const order = [];
  const r = startRun({ pipelineId: 'p', name: 'P', steps, from, describe, exec: {
    run: run || (async (s) => { order.push(s.name); return bad.includes(s.name) ? { ok: false, message: 'no' } : { ok: true }; }),
    watch: watched || ((s, _r, signal) => new Promise((res) => { order.push(s.name); signal.addEventListener('abort', () => { order.push(`${s.name}:${signal.reason}`); res({ ok: true }); }); })),
  } });
  return { ...r, order };
};
const states = (run) => run.steps.map((s) => s.state).join(' ');

test('steps run in order; one that fails stops the rest, or not', async () => {
  let r = go([script('a'), script('b'), script('c')]); let run = await r.done;
  assert.deepEqual([run.state, states(run), r.order], ['passed', 'passed passed passed', ['a', 'b', 'c']]);
  run = await go([script('a'), script('b'), script('c')], { bad: ['b'] }).done;
  assert.deepEqual([run.state, states(run), run.steps[1].message], ['failed', 'passed failed skipped', 'no']);
  run = await go([script('a', { onFail: 'go' }), script('off', { off: true }), script('c')], { bad: ['a'] }).done;
  assert.deepEqual([run.state, states(run)], ['failed', 'failed skipped passed'], 'the run still counts as failed');
  run = await go([script('a')], { run: async () => { throw new Error('boom'); } }).done;
  assert.deepEqual([run.state, run.steps[0].message], ['failed', 'boom']);
});

test('a watch covers the steps after it, up to its last one, and ends the run when it fails', async () => {
  const b = script('b'), steps = [watch('w', { until: b.id }), script('a'), b, script('c')];
  const r = go(steps), run = await r.done;
  assert.deepEqual([states(run), r.order], ['passed passed passed passed', ['w', 'a', 'b', 'w:over', 'c']]);
  // The step that runs when a watched line comes is ended
  const failing = (steps2) => go(steps2, { watched: async () => { await new Promise((x) => { setTimeout(x, 20); }); return { ok: false, message: 'ERROR x' }; },
    run: (s, _r, signal) => new Promise((res) => { const t = setTimeout(() => res({ ok: true }), 200); signal.addEventListener('abort', () => { clearTimeout(t); res({ ok: false }); }); }) }).done;
  let bad = await failing([watch('w'), script('a'), script('b')]);
  assert.deepEqual([bad.state, states(bad), bad.steps[1].message], ['failed', 'failed stopped skipped', 'Stopped, as another step failed']);
  bad = await failing([watch('w', { onFail: 'go' }), script('a')]);
  assert.deepEqual([bad.state, states(bad)], ['failed', 'failed passed']);
});

test('run from a step, stop, and the time limit', async () => {
  const a = script('a'), r = go([watch('whole'), watch('early', { until: a.id }), a, script('b')], { from: 3 }), run = await r.done;
  assert.deepEqual([states(run), r.order], ['passed skipped skipped passed', ['whole', 'b', 'whole:over']], 'a watch over the rest still watches');
  const slow = (_s, _r, signal) => new Promise((res) => { signal.addEventListener('abort', () => res({ ok: false, message: 'Stopped' })); });
  const s = go([script('a'), script('b')], { run: slow }); setTimeout(() => s.stop(), 20); const stopped = await s.done;
  assert.deepEqual([stopped.state, states(stopped)], ['stopped', 'stopped skipped']);
  const late = await go([script('a', { timeoutSec: 0.05 }), script('b')], { run: slow }).done;
  assert.deepEqual([late.state, states(late), late.steps[0].message], ['failed', 'failed skipped', 'It took longer than its limit of 0.05 s']);
});

// ---- scripts
const SHELLS = [{ id: 'bash', label: 'bash' }], WIN = [{ id: 'powershell', label: 'PowerShell' }, { id: 'cmd', label: 'Command Prompt' }];
test('which shell runs a script', () => {
  assert.deepEqual(main.scriptShells([{ id: 'zsh', label: 'zsh' }, ...SHELLS]).map((s) => s.id), ['bash', 'zsh']);
  assert.deepEqual(main.scriptShells([...WIN, { id: 'gitbash', label: 'Git Bash' }]), [{ id: 'gitbash', label: 'Git Bash' }]);
  const dir = temp(), file = path.join(dir, 'a b.sh'); fs.writeFileSync(file, '');
  assert.throws(() => main.commandOf({ kind: 'script', file, base: dir }, WIN), /needs Git Bash/);
  assert.throws(() => main.commandOf({ kind: 'script', file: 'none.sh', base: dir }, SHELLS), /Script not found/);
  assert.throws(() => main.commandOf({ kind: 'script', file: '.', base: dir }, SHELLS), /Not a file/);
  const c = main.commandOf({ kind: 'script', file: 'a b.sh', base: dir, args: '--n 5' }, [...WIN, { id: 'gitbash', label: 'Git Bash' }]);
  assert.deepEqual([c.command, c.shell, c.cwd], [`bash '${file.replace(/\\/g, '/')}' --n 5`, 'gitbash', dir]);
});

test('{{variables}} are data: nothing in a value is run', { skip: win }, () => {
  const dir = temp(), file = path.join(dir, 'args.sh'), hurt = path.join(dir, 'hurt');
  fs.writeFileSync(file, 'for a in "$@"; do printf "<%s>" "$a"; done\n');
  const v = `a "b" 'c' $(touch ${hurt}) \`touch ${hurt}\`; touch ${hurt}`;
  const c = main.commandOf({ kind: 'script', file, args: 'x {{v}} "in {{v}}" \'one {{v}}\' p{{v}}', vars: { v } }, SHELLS);
  const out = execFileSync('bash', ['-c', c.command], { env: { ...process.env, ...Object.fromEntries(c.env.map((e) => [e.k, e.v])) } }).toString();
  assert.equal(out, `<x><${v}><in ${v}><one ${v}><p${v}>`); assert.equal(fs.existsSync(hurt), false);
  assert.ok(!c.command.includes('touch'), 'the value is not in the command line');
  assert.throws(() => main.fillIn('{{none}}', {}, 'bash'), /no value/);
  assert.equal(main.fillIn('mvnw test -Dx={{v}}', { v: 'a-1' }, 'cmd').text, 'mvnw test -Dx=a-1');
  for (const bad of ['a&calc', '%PATH%', 'a"b', '$(x)', 'a\nb']) assert.throws(() => main.fillIn('x {{v}}', { v: bad }, 'cmd'), /could take as a command/);
});

const ended = async (id) => { const end = Date.now() + 20000; while (!['stopped', 'failed'].includes(tasks.stateOf(id).state)) { assert.ok(Date.now() < end, 'it never ended'); await new Promise((r) => { setTimeout(r, 50); }); } await new Promise((r) => { setTimeout(r, 200); }); return tasks.stateOf(id); };
test('a script runs with its arguments, and its exit code is known', { skip: !main.scriptShells(listShells()).length }, async () => {
  const dir = temp(); fs.mkdirSync(path.join(dir, 'my scripts'));
  fs.writeFileSync(path.join(dir, 'my scripts', 'load.sh'), 'echo "got $1 and $2 in $(basename "$PWD")"\nexit "$3"\n');
  await main.start({ id: 'step-1', name: 'Load', kind: 'script', file: 'my scripts/load.sh', base: dir, args: '{{date}} "two words" 3', vars: { date: '2026-12-29 & x' } });
  const s = await ended('step-1');
  assert.equal(s.exitCode, 3); assert.ok(logs.linesSince('step-1', 0).some((l) => l.text === `got 2026-12-29 & x and two words in ${path.basename(dir)}`), JSON.stringify(logs.linesSince('step-1', 0)));
});

const run = async (id, def) => { const r = await main.start({ id, name: id, kind: 'script', ...def }); assert.ok(r.ok, r.error); const s = await ended(id); return { ...s, lines: logs.linesSince(id, 0).map((l) => l.text) }; };
test('a script gets its variables, a connection and what was typed; a question ends instead of waiting', { skip: !main.scriptShells(listShells()).length }, async () => {
  const dir = temp(), names = ['REPORT', 'QUOTED', 'DB_HOST', 'DB_NAME', 'PGUSER', 'PGPASSWORD', 'PGOPTIONS', 'PGSSLMODE', 'TYPED'];
  fs.writeFileSync(path.join(dir, 'env.sh'), `${names.map((n) => `echo "${n}=[$${n}]"`).join('\n')}\nread -rp "Name: " x || echo "no answer"\n`);
  const connection = { host: 'db.example.test', database: 'shop', user: 'reader', password: 'pw-from-connection', schema: 'orders', tls: 'off' };
  const r = await run('step-env', { file: 'env.sh', base: dir, connection, vars: { v: '$(echo hurt) "x"' }, env: '# a note\nREPORT={{v}}/out\nQUOTED="two words"\n\n', asked: { TYPED: 'typed-value-1' } });
  for (const l of ['REPORT=[$(echo hurt) "x"/out]', 'QUOTED=[two words]', 'DB_HOST=[db.example.test]', 'DB_NAME=[shop]', 'PGUSER=[reader]', 'PGPASSWORD=[pw-from-connection]', 'PGOPTIONS=[-c default_transaction_read_only=on]', 'PGSSLMODE=[disable]', 'TYPED=[typed-value-1]', 'no answer']) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
  assert.ok(!/typed-value|pw-from/.test(r.lines[0]), 'not in the command line');
  // What was handed over is removed from the kept run, though it is saved nowhere
  main.setStore({ dir: temp(), vault: { ready: async () => {}, active: () => false }, secrets: async () => [] });
  await main.save({ id: 'r', pipelineId: 'pl', name: 'P', startedAt: 1, endedAt: 2, state: 'passed', warnings: 1, steps: [{ id: 's', kind: 'script', name: 'x', state: 'passed', warn: true, lines: r.lines.map((text) => ({ text })) }] });
  const kept = await main.open('pl', 'r'); assert.ok(!/typed-value-1|pw-from-connection/.test(JSON.stringify(kept)));
  assert.deepEqual([kept.steps[0].warn, main.list('pl')[0].warnings], [true, 1]);
  assert.throws(() => main.envRows('A={{none}}', {}), /no value/); assert.throws(() => main.envRows('a b', {}), /NAME=value/);
  await assert.rejects(main.start({ id: 'x', name: 'x', kind: 'script', file: 'env.sh', base: dir, env: 'nope' }), /NAME=value/);
});

test('what a script takes is read from its text', () => {
  const s = main.scanScript(`#!/usr/bin/env bash
# Usage: ./check-stock.sh before|after --host HOST [--strict]
# \${IN_A_COMMENT:-x}
HOST="\${DB_HOST:-}"
PORT="\${DB_PORT:-5432}"
COUNT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    -s|--strict) STRICT=1; shift ;;
    -h|--help) exit 0 ;;
    *) exit 2 ;;
  esac
done
if [[ -z "\${DB_PASSWORD:-}" ]]; then read -rsp "Password: " DB_PASSWORD; fi
echo "\${COUNT:-0} \${BASH_SOURCE[0]}"
`);
  assert.deepEqual(s, { options: [{ name: '--host', value: true }, { name: '--strict', value: false }], choices: ['before', 'after'], env: ['DB_HOST', 'DB_PORT', 'DB_PASSWORD'], secrets: ['DB_PASSWORD'], asks: true, long: false, writes: [], jobs: [], does: [], real: '', dry: '' });
  const p = { databases: [] }, steps = stepsForScript(p, 'checks/check-stock.sh', s);
  assert.deepEqual(steps.map((x) => [x.name, x.args, x.ask, x.databaseId]), [['check-stock.sh before', 'before', 'DB_PASSWORD', ''], ['check-stock.sh after', 'after', 'DB_PASSWORD', '']]);
  assert.deepEqual(stepsForScript({ databases: [{ id: 'd' }] }, 'a.sh', { ...s, choices: [] }).map((x) => [x.name, x.args, x.ask, x.databaseId]), [['', '', '', 'd']]);
  assert.equal(stepsForScript(p, 'a.sh', { ...s, choices: [], asks: false })[0].ask, '', 'one that never asks may well do without');
  assert.deepEqual(main.scanScript('echo hi\n'), { options: [], choices: [], env: [], secrets: [], asks: false, long: false, writes: [], jobs: [], does: [], real: '', dry: '' });
  const writes = (t) => main.scanScript(t).writes, long = (t) => main.scanScript(t).long;
  assert.deepEqual(writes('psql -c "UPDATE $SCHEMA.app_setting SET v=1"\npsql -c "DELETE FROM ${SCHEMA}.new_orders\n WHERE id IN ($IDS)"\npsql -c "UPDATE orders o SET x=1"'), ['UPDATE', 'DELETE']);
  assert.deepEqual(writes('# DELETE FROM orders\necho "UPDATE the README and SET it"\npsql -c "SELECT last_update FROM orders FOR UPDATE"\ncreate_table orders'), []);
  assert.deepEqual([long('while true; do sleep 5; done'), long('sleep "$POLL"'), long('trap restore EXIT'), long('trap - EXIT'), long('echo sleep well\n# sleep 5')], [true, true, true, false, false]);
  assert.deepEqual([stepsForScript(p, 'a.sh', { ...s, long: true })[0].timeoutSec, steps[0].timeoutSec], [0, 600]);
  assert.deepEqual([refusedWrite('ERROR:  cannot execute UPDATE in a read-only transaction'), refusedWrite('psql:a.sql:3: ERROR:  cannot execute DROP TABLE in a read-only transaction'), refusedWrite('UPDATE 3')], ['UPDATE', 'DROP TABLE', '']);
  assert.throws(() => main.scan({ file: 'none.sh', base: temp() }), /not found/);
});

test('a script\'s result: counts, totals, its own words, exit codes and lines', () => {
  const of = (text, code = 0, f = {}) => { const r = scriptResult(newStep('script', f)); for (const t of text.split('\n')) r.add({ text: t }); return r.verdict(code); };
  assert.deepEqual(of('hello'), { ok: true, warn: false, message: '' });
  assert.deepEqual(of('PASS: row 1\n[WARN] row 2\nWARN  c.e.Orders - a log line'), { ok: true, warn: true, message: '1 passed, 1 warning' });
  assert.deepEqual(of('PASS: row 1\nFAIL: row 2\nPASS: 7 passed\nWARN: 0 warned\nFAIL: 1 failed', 1), { ok: false, message: 'Exit code 1. 7 passed, 1 failed' });
  assert.deepEqual(of('health   PASS HTTP 200\nRESULT: all smoke tests PASSED.'), { ok: true, warn: false, message: '1 passed. all smoke tests PASSED.' });
  assert.deepEqual(of('RESULT: look at it', 1, { warnCodes: '1, 3' }), { ok: true, warn: true, message: 'look at it' });
  assert.equal(of('x', 2, { warnCodes: '1' }).message, 'Exit code 2');
  assert.match(of('▶ bash a.sh OutOfMemory\njava.lang.OutOfMemoryError', 0, { failOn: 'OutOfMemory' }).message, /has "OutOfMemory": java\.lang/);
  assert.equal(of('Import started', 0, { mustSay: 'import started, Import finished' }).message, 'It ended without the line "Import finished"');
  assert.equal(of('', null).message, 'It was ended or couldn\'t be started');
});

const SUBMITS = `#!/usr/bin/env bash
# aws batch submit-job in a comment doesn't count
DB_HOST="\${DB_HOST:-}"; SURE=0
case "$1" in
  --host|--db|--queue) [[ $# -lt 2 ]] && exit 1 ;;
esac
case "$1" in
  --host) DB_HOST="$2"; shift 2 ;;
  --i-understand-this-changes-data) SURE=1; shift ;;
esac
[[ -z "\${DB_PASSWORD:-}" ]] && read -rsp "Password: " DB_PASSWORD
psql -c "UPDATE $SCHEMA.orders SET state = 'N'"
"\${AWS[@]}" batch submit-job --job-name x
`;
test('a script that submits jobs or changes data is known, and asks first', () => {
  const s = main.scanScript(SUBMITS);
  assert.deepEqual([s.does, s.writes, s.real, s.options], [['jobs'], ['UPDATE'], '--i-understand-this-changes-data', [{ name: '--host', value: true }, { name: '--i-understand-this-changes-data', value: false }]]);
  assert.deepEqual(main.scanScript('# aws batch submit-job\naws batch list-jobs\npsql -c "SELECT 1"\n').does, []);
  assert.equal(main.scanScript('case $1 in\n --confirm) A=1; shift ;;\nesac').real, '', 'that could as well mean: ask me');
  const [step] = stepsForScript({ databases: [{ id: 'd' }] }, 'a.sh', s);
  assert.deepEqual([step.realArg, step.confirm, step.timeoutSec], ['--i-understand-this-changes-data', true, 0]);
});

test('when a script asks first, and its arguments with and without the one that makes it real', () => {
  const s = main.scanScript(SUBMITS), step = (f) => newStep('script', { file: 'a.sh', ...f });
  assert.match(confirmsWhy(step(), s), /submits AWS Batch jobs/, 'also when the step doesn\'t say so');
  assert.equal(confirmsWhy(step(), { ...s, does: [] }), ''); assert.match(confirmsWhy(step({ confirm: true }), { ...s, does: [] }), /changes data/);
  assert.match(confirmsWhy(step({ args: `--host h ${s.real}` }), { ...s, does: [] }), /makes it change/);
  assert.deepEqual([confirmsWhy(step(), null), confirmsWhy(step({ confirm: true }), null)], ['', 'This step is set to ask first']);
  const knows = (...names) => ({ ...main.scanScript(''), options: [{ name: '--host', value: true }, ...names.map((name) => ({ name, value: false }))] }), some = knows('--yes', '--dry-run');
  assert.deepEqual(argsOf(step({ args: '--yes --host h', realArg: '--yes' }), some), { dry: '--host h', real: '--host h --yes' });
  assert.deepEqual(argsOf(step({ args: '--yes-man --host h', realArg: '--yes' }), some).dry, '--yes-man --host h');
  assert.deepEqual(argsOf(step({ args: 'x' }), some), { dry: null, real: 'x' });
  assert.deepEqual(argsOf(step({ args: '--host h', dryArg: '--dry-run' }), some), { dry: '--host h --dry-run', real: '--host h' });
  const glue = main.scanScript('case $1 in\n --dry-run) DRY=1; shift ;;\nesac\naws glue \\\n  start-job-run --job-name x\n');
  assert.deepEqual([glue.does, glue.dry, glue.real], [['aws'], '--dry-run', '']); assert.equal(confirmsWhy(step(), glue), 'It starts or stops work in AWS');
  assert.equal(confirmsWhy(step({ args: '--dry-run' }), glue), '', 'one that is only a dry run doesn\'t ask');
  assert.equal(stepsForScript({ databases: [] }, 'a.sh', glue)[0].dryArg, '--dry-run');
  fresh(); const p = addProject('Shop'); assert.match(stepProblem(p, step({ realArg: '--yes; rm x' })), /one argument/); assert.equal(stepProblem(p, step({ realArg: '--yes' })), '');
});

test('a dry run is only started, or let through, when the script is sure to have one', () => {
  const step = (f) => newStep('script', { file: 'a.sh', ...f }), deaf = main.scanScript('aws batch submit-job --job-name x\n'), dry = (f, scan) => argsOf(step(f), scan).dry;
  // One that ignores its arguments would submit the job
  for (const f of [{ realArg: '--yes' }, { dryArg: '--dry-run' }, { realArg: '--yes', dryArg: '--dry-run' }, { args: '--yes', realArg: '--yes' }]) assert.equal(dry(f, deaf), null, JSON.stringify(f));
  assert.deepEqual(argsOf(step({ args: '--host h', realArg: '--yes' }), deaf), { dry: null, real: '--host h --yes' });
  for (const a of ['--preview', '--dry-run']) assert.match(confirmsWhy(step({ args: a, dryArg: a }), deaf), /submits/);
  assert.equal(dry({ realArg: '--yes' }, null), null, 'a script that couldn\'t be read');
  const scan = main.scanScript('case "$1" in\n --name) N="$2"; shift 2 ;;\n --verbose) V=1; shift ;;\n --dry-run) D=1; shift ;;\nesac\naws batch submit-job --job-name x\n');
  assert.equal(dry({ realArg: '--verbose' }, scan), null, 'handled, but not what makes it real'); assert.equal(dry({ dryArg: '--verbose' }, scan), null);
  assert.match(confirmsWhy(step({ args: '--verbose', dryArg: '--verbose' }), scan), /submits/);
  assert.equal(dry({ args: '--verbose', dryArg: '--dry-run' }, scan), '--verbose --dry-run'); assert.equal(confirmsWhy(step({ args: '--name {{n}} --dry-run' }), scan), '');
  // The word has to reach the script as an argument of its own
  for (const args of ['--name --dry-run', '"a --dry-run b"', '--dry-run; bash a.sh', '-- --dry-run', '# --dry-run', '--dry-run\nbash a.sh']) assert.match(confirmsWhy(step({ args }), scan), /submits/, args);
  for (const args of ['--name', '#', '--', 'x; bash a.sh', '"x']) assert.equal(dry({ args, dryArg: '--dry-run' }, scan), null, args);
});

test('a time limit waits while a person is asked, and a step that can\'t work keeps the others from starting', async () => {
  const run = async (_s, _r, signal, limit) => { limit.off(); await new Promise((x) => { setTimeout(x, 120); }); const late = signal.aborted; limit.on(); await new Promise((x) => { signal.addEventListener('abort', x); }); return { ok: false, message: String(late) }; };
  const r = await go([script('a', { timeoutSec: 0.05 })], { run }).done; assert.match(r.steps[0].message, /^false\. It took longer/);
  const steps = [script('a'), script('b')], ran = [];
  const x = await startRun({ pipelineId: 'p', name: 'P', steps, describe, exec: { run: async (s) => { ran.push(s.name); return { ok: true }; }, ready: async () => ({ id: steps[1].id, message: 'no' }) } }).done;
  assert.deepEqual([x.state, states(x), x.steps[1].message, ran], ['failed', 'skipped failed', 'no', []]);
});

test('the id of a submitted job, and "!!" lines', () => {
  const r = scriptResult(newStep('script')), id = '0a1b2c3d-1111-2222-3333-444455556666';
  for (const text of ['▶ bash a.sh', '  !! queue not found, skipping', 'WARN: 1 warned', `Submitted jobId=${id} (name=x)`, 'jobId=ffffffff-1111-2222-3333-444455556666']) r.add({ text });
  assert.equal(r.job(), id); assert.deepEqual(r.verdict(0), { ok: true, warn: true, message: '2 warnings' });
  const j = scriptResult(newStep('script')); j.add({ text: `  "jobId": "${id}",` }); assert.equal(j.job(), id);
});

test('a warning is no failure, and shows in the run', async () => {
  const { run: r } = go([script('a'), script('b')], { run: async (s) => ({ ok: true, warn: s.name === 'a', message: '1 warning' }) }); await new Promise((x) => { setTimeout(x, 20); });
  assert.deepEqual([r.state, states(r), r.warnings, stateWord(r), stateWord(r.steps[1])], ['passed', 'passed passed', 1, 'passed with warnings', 'passed']);
  assert.match(reportOf(r), /P: passed with warnings/);
});

test('a script step\'s fields: what is wrong with them, old steps, and the setup file', () => {
  fresh(); const p = addProject('Shop'), why = (f) => stepProblem(p, newStep('script', { file: 'a.sh', ...f }));
  assert.equal(why({ env: 'A=1\n# x\nTOKEN={{t}}', ask: 'DB_PASSWORD', warnCodes: '1', failOn: '/a b/i' }), '');
  assert.match(why({ env: 'A' }), /NAME=value/); assert.match(why({ env: 'DB_PASSWORD=abc' }), /is a password/); assert.match(why({ ask: 'a b' }), /names of variables/);
  assert.match(why({ warnCodes: 'x' }), /numbers/); assert.ok(why({ failOn: '/(/' })); assert.match(why({ databaseId: 'gone' }), /deleted/);
  assert.deepEqual(askNames({ ask: 'A, B,A' }), ['A', 'B']);
  p.pipelines.push({ id: 'old', name: 'Old', steps: [{ id: 's', kind: 'script', name: '', file: 'a.sh', args: '', cwd: '', shell: '', onFail: 'stop', off: false, timeoutSec: 1 }] }); normalizeDB(DB);
  assert.equal(DB.projects[0].pipelines[0].steps[0].env, '');
  fresh();
  const step = { type: 'script', file: 'a.sh', env: ['A=1', 'B={{b}}'], database: 'test db', ask: 'X, Y', warnCodes: '1', failOn: 'boom', mustSay: 'done', confirm: true, realArg: '--yes', dryArg: '--dry-run', totals: [{ find: 'failed', limit: 0 }, { find: '{n} read', op: 'atLeast', limit: 5, take: 'sum', need: false }] }, cfg = { ...FILE, pipelines: [{ name: 'S', steps: [step] }] };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  const { project: q, warnings } = applyConfig(cfg, { codeFolder: '/w' }), [s] = q.pipelines[0].steps;
  assert.deepEqual([warnings.filter((x) => /ipeline/.test(x)), s.env, s.databaseId], [[], 'A=1\nB={{b}}', q.databases[0].id]);
  assert.deepEqual(exportConfig(q).config.pipelines[0].steps, [step]);
  const asObject = { ...cfg, pipelines: [{ name: 'S', steps: [{ ...step, env: { A: 1, B: '{{b}}' }, warnCodes: [1] }] }] };
  assert.deepEqual(validateSchema(schema, asObject, { root: schema }), []);
  assert.ok(!riskyChanges(asObject, { codeFolder: '/w', project: q }).some((c) => c.kind === 'Pipeline'), 'the same, written another way');
});

test('a Compare tables step: its words, what is wrong with it, the setup file and a backup', () => {
  fresh(); const p = addProject('Shop'); p.databases.push({ id: 'd', name: 'test db' }); p.queries.push({ id: 'q1', name: 'Old', databaseId: 'd', sql: 'select 1' }, { id: 'q2', name: 'New', databaseId: 'd', sql: 'select 2' });
  const of = (f) => newStep('compare', { databaseId: 'd', left: 'orders', right: 'new_orders', keys: 'id, line', ...f }), why = (f) => stepProblem(p, of(f));
  assert.deepEqual([stepName(p, of()), stepWhat(p, of()), why()], ['orders and new_orders', 'orders with new_orders, by id, line', '']);
  assert.match(why({ right: ' ' }), /two tables/); assert.match(why({ right: 'orders' }), /different tables/); assert.match(why({ databaseId: '' }), /a database/); assert.match(why({ keys: '' }), /matched by/); assert.match(why({ rows: 'x' }), /is a number/);
  const q = { of: 'queries', databaseId: '', queryId: 'q1', otherId: 'q2', left: '', right: '' };
  assert.deepEqual([why(q), stepWhat(p, of(q))], ['', 'Old with New, by id, line']); assert.match(why({ ...q, otherId: 'q1' }), /different queries/); assert.match(why({ ...q, otherId: 'x' }), /second query: the one it had was deleted/);
  fresh();
  const steps = [{ type: 'compare', database: 'test db', left: 'orders', right: 'new_orders', keys: ['id', 'line'], where: 'id in ({{ids}})', ignore: 'at', rows: 5 }, { type: 'compare', of: 'queries', query: 'Not exported', against: 'Again', keys: 'id' }];
  const cfg = { ...FILE, queries: [...FILE.queries, { name: 'Again', database: 'test db', sql: 'SELECT 2' }], pipelines: [{ name: 'S', steps }] };
  assert.deepEqual(validateSchema(schema, cfg, { root: schema }), []);
  const { project: x } = applyConfig(cfg, { codeFolder: '/w' }), [s, t] = x.pipelines[0].steps;
  assert.deepEqual([s.databaseId, s.keys, s.rows, t.queryId, t.otherId], [x.databases[0].id, 'id, line', '5', x.queries[0].id, x.queries[1].id]);
  assert.deepEqual(exportConfig(x).config.pipelines[0].steps, [{ ...steps[0], keys: 'id, line', rows: '5' }, steps[1]]);
  assert.ok(!riskyChanges(cfg, { codeFolder: '/w', project: x }).some((c) => c.kind === 'Pipeline'));
});

test('earlier runs: without secrets, sealed, and only the last ones', async () => {
  const dir = temp(), sealed = { ready: async () => {}, active: () => true, encrypt: async (s) => Buffer.from(s).toString('base64'), decrypt: async (s) => Buffer.from(s, 'base64').toString() };
  main.setStore({ dir, vault: sealed, secrets: async () => ['s3cr3t-value'] });
  const steps = [{ id: 's', kind: 'script', name: 'Load', state: 'failed', message: 'said s3cr3t-value', ms: 5, lines: [{ n: 1, level: '', text: 'key s3cr3t-value' }, { text: '-----BEGIN PRIVATE KEY-----' }, { text: 'MIIabc' }, { text: '-----END PRIVATE KEY-----' }, { text: 'after' }] }];
  for (let i = 0; i < main.KEEP + 3; i++) await main.save({ id: `r${i}`, pipelineId: 'pl', name: 'P', startedAt: i, endedAt: i + 1, state: 'failed', steps });
  const l = main.list('pl');
  assert.deepEqual([l.length, l[0].id, l[0].failed, l[0].count, l[0].body], [main.KEEP, `r${main.KEEP + 2}`, 1, 1, undefined]);
  assert.ok(!fs.readFileSync(path.join(dir, 'pl', `${l[0].id}.json`), 'utf8').includes('Load'), 'sealed');
  const r = await main.open('pl', l[0].id), text = JSON.stringify(r);
  assert.ok(!text.includes('s3cr3t-value') && !text.includes('MIIabc')); assert.equal(r.steps[0].lines.at(-1).text, 'after');
  await assert.rejects(main.open('../x', 'a'), /Bad run id/); await assert.rejects(main.open('pl', 'zz'), /missing or damaged/);
  main.remove('pl'); assert.deepEqual(main.list('pl'), []);
});

test('how many tests ran', () => {
  const of = (s) => testCounts(s.split('\n').map((text) => ({ text })));
  assert.deepEqual(of('[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s - in A\n[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0\n[ERROR] Tests run: 9, Failures: 1, Errors: 1, Skipped: 0'), { total: 12, failed: 2 });
  assert.deepEqual(of('12 tests completed, 2 failed'), { total: 12, failed: 2 });
  assert.deepEqual(of('Test Suites: 1 passed, 1 total\nTests:       1 failed, 4 passed, 5 total'), { total: 5, failed: 1 });
  assert.deepEqual(of('      Tests  4 passed (4)'), { total: 4, failed: 0 });
  assert.deepEqual(of('===== 1 failed, 7 passed in 0.12s ====='), { total: 8, failed: 1 });
  assert.deepEqual(of('# pass 6\n# fail 0'), { total: 6, failed: 0 });
  assert.equal(of('BUILD SUCCESS'), null);
  assert.deepEqual([duration(1234), duration(72000), duration(null)], ['1.2 s', '1 min 12 s', '']);
});

// ---- settings
const FILE = { version: 1, project: { name: 'Shop' }, folders: [{ name: 'Orders', requests: [{ name: 'List', url: 'http://h' }] }],
  databases: [{ name: 'test db', host: 'h', database: 'd', user: 'u' }], queries: [{ name: 'Not exported', database: 'test db', sql: 'SELECT 1' }],
  tasks: [{ name: 'orders-service', command: './mvnw spring-boot:run' }], logSources: [{ name: 'app.log', type: 'file', path: 'logs/app.log' }],
  pipelines: [{ name: 'Check', steps: [
    { type: 'logs', name: 'No errors', log: 'orders-service', patterns: ['Timeout', '/x \\d/'], until: 3 },
    { type: 'script', file: 'scripts/load.sh', args: '--count 5' }, { type: 'tests', command: './mvnw test', onFail: 'go' },
    { type: 'logs', mode: 'wait', log: 'app.log', text: 'Export finished', timeoutSec: 60 },
    { type: 'db', query: 'Not exported', op: 'atMost', value: 0 }, { type: 'requests', folder: 'Orders' }, { type: 'task', task: 'orders-service', stopAfter: true }] }] };

test('api-client.json: read, reviewed, and written back', () => {
  assert.deepEqual(validateSchema(schema, FILE, { root: schema }), []);
  assert.equal(validateSchema(schema, { ...FILE, pipelines: [{ name: 'x', steps: [{ type: 'shell' }] }] }, { root: schema }).length, 1);
  fresh();
  const before = riskyChanges(FILE, { codeFolder: '/w' }).filter((c) => c.kind === 'Pipeline' || /Pipeline/.test(JSON.stringify(c)));
  assert.equal(before.length, 1); assert.match(JSON.stringify(before), /load\.sh/);
  const { project: p, warnings } = applyConfig(FILE, { codeFolder: '/w' }), pl = p.pipelines[0], [w, , t, l, d, r, k] = pl.steps;
  assert.deepEqual(warnings.filter((x) => /ipeline/.test(x)), []);
  assert.deepEqual([w.sourceId, w.patterns, w.until, l.sourceId, d.queryId, d.value, r.folder, k.taskId, k.stopAfter], [p.tasks[0].id, 'Timeout, /x \\d/', t.id, p.logSources[0].id, p.queries[0].id, '0', p.folders[0].id, p.tasks[0].id, true]);
  assert.deepEqual(exportConfig(p).config.pipelines, [{ name: 'Check', steps: [{ ...FILE.pipelines[0].steps[0], patterns: 'Timeout, /x \\d/' }, ...FILE.pipelines[0].steps.slice(1, 4), { type: 'db', query: 'Not exported', value: '0' }, ...FILE.pipelines[0].steps.slice(5)] }]);
  assert.ok(!riskyChanges(FILE, { codeFolder: '/w', project: p }).some((c) => /Pipeline/.test(JSON.stringify(c))), 'the same file again changes nothing');
  const { id } = pl; applyConfig({ ...FILE, pipelines: [{ name: 'Check', steps: [{ type: 'db', query: 'gone' }] }] }, { project: p });
  assert.deepEqual([p.pipelines.length, pl.id, pl.steps.length], [1, id, 1]); assert.match(stepProblem(p, pl.steps[0]), /deleted/);
});

test('a backup restores a pipeline that points at the restored things', () => {
  fresh(); applyConfig(FILE, { codeFolder: '/w' });
  const b = JSON.parse(JSON.stringify(buildBackup({ specs: {}, accounts: [], files: {}, now: 0 }))), was = DB.projects[0].pipelines[0].id;
  const what = { projects: b.data.projects.map((x) => x.id) };
  for (const mode of ['copy', 'replace']) {
    restoreBackup(structuredClone(b), what, { mode, replace: mode === 'replace' });
    for (const p of DB.projects) { const pl = p.pipelines[0]; assert.deepEqual(pl.steps.map((s) => stepProblem(p, s, pl.steps)), ['', '', '', '', '', '', ''], mode); }
  }
  assert.ok(DB.projects.some((p) => p.pipelines[0].id === was));
});

// ---- the page
test('what a step does and what it still needs, in words', () => {
  fresh(); const { project: p } = applyConfig(FILE, { codeFolder: '/w' }), { steps } = p.pipelines[0];
  assert.equal(stepName(p, steps[1]), 'load.sh'); assert.equal(stepWhat(p, steps[1]), 'scripts/load.sh --count 5');
  assert.equal(stepWhat(p, steps[0]), 'errors, Timeout, /x \\d/ in orders-service, while the next steps run');
  assert.equal(stepWhat(p, steps[5]), 'folder Orders, 1 request'); assert.match(stepWhat(p, steps[4]), /first column .* 0$/);
  for (const k of ['script', 'tests', 'db', 'logs', 'task']) assert.ok(stepProblem(p, newStep(k)), k);
  assert.match(stepProblem(p, steps[0], [steps[0]]), /Put a step after it/);
});

test('the page: steps, a failed run and its report, with names escaped, also without a project', () => {
  fresh(); const p = addProject('Shop'); S.projectId = p.id; addRequest(p, addFolder(p, 'F'), newReq({ name: 'x' }));
  const pl = newPipeline({ name: 'My <b>', steps: Object.keys({ script: 1, tests: 1, requests: 1, db: 1, logs: 1, task: 1 }).map((k) => newStep(k, { name: `<i>${k}` })) });
  p.pipelines.push(pl); S.tasks.id = pl.id; S.pipelines.open = new Set(pl.steps.map((s) => s.id));
  let html = tasksPageHtml();
  assert.ok(!/<b>"|My <b>|<i>/.test(html)); assert.match(html, /My &lt;b&gt;/);
  for (const s of pl.steps) assert.ok(html.includes(`id="pls-${s.id}-name"`), s.kind);
  assert.match(html, /only read, never changed/); assert.match(html, /Choose the script/);
  const run = { id: 'r', pipelineId: pl.id, name: pl.name, startedAt: 1000, endedAt: 3000, state: 'failed', steps: pl.steps.map((s, i) => ({ id: s.id, kind: s.kind, name: s.name, what: '', state: i < 3 ? 'passed' : i === 3 ? 'failed' : 'skipped', message: i === 3 ? 'gave <3>' : '', startedAt: 1000, ms: 9, lines: [], table: i === 3 ? { sql: 'SELECT <1>', connection: 'test', columns: ['a<'], rows: [['<v>'], [null]] } : null })) };
  runs.set(pl.id, { run }); S.pipelines.tab = 'run';
  html = tasksPageHtml();
  assert.match(html, /Run from step 4/); assert.match(html, /gave &lt;3&gt;/); assert.match(html, /SELECT &lt;1&gt;/); assert.match(html, /&lt;v&gt;/); assert.match(html, /NULL/);
  assert.match(reportOf(run), /\| 4 \| <i>db \| Database query \| failed \| 0\.0 s \| gave <3> \|/);
  S.projectId = null; S.tasks.id = null; assert.match(tasksPageHtml(), /data-action="pipeline-new"/);
});
