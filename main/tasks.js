'use strict';
// Task runner: start / stop / restart local services under test (Spring Boot via Maven or Gradle,
// a built jar, or any command), with JDK, profile, JVM options and env vars; detect when they're
// ready (a log line, or a health URL answering); their output goes to main/logs.js.
//
// Task (renderer): { id, name, command, cwd, javaHome, profile, jvmOpts, env: [Row], readyLog, readyUrl, preflight, pass,
//   mavenSettings: the settings.xml its Maven calls run with (main/maven.js),
//   totals: the numbers in its log that decide whether a run that ended with exit code 0 was good (renderer/shared/jobtotals.js),
//   network: what it may reach, where that is limited (main/netguard.js),
//   noInput: nothing can be typed into it, so a question ends at once instead of waiting for ever (main/pipelines.js) }
// With record on, a start goes through launch(): main/runs.js saves the run, with snapshots before and after it when
// snapshots (the id of a set) is chosen; recording carries what those need.
// localAws: what main/localaws.js starts, where its AWS calls go to a stand-in on this computer. It gets that one's address and made-up keys.
// preflight: the id of a check that must pass first; pass: { runId, confirm } from it (main/preflight.js).
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const logs = require('./logs');
const { shellCommand, listShells } = require('./terminal');
const { broadcast } = require('./windows');
const preflight = require('./preflight');
const runs = require('./runs');
const maven = require('./maven');
const db = require('./db');
const { buildFix } = require('./buildfix');
const localAws = require('./localaws');
const netguard = require('./netguard');

const DEFAULT_READY_LOG = 'Started \\S+ in [\\d.]+ seconds|Tomcat started on port|Netty started on port|Jetty started on port';
let totalsJudge = null; // renderer/shared/jobtotals.js, loaded by launch() for a task that has totals
const launching = new Map(); // task id → { snapshotId, canceled } while a recorded run is being prepared
const running = new Map(); // task id → { proc, state, startedAt, readyAt, port, def, readyTimer }

const notify = (payload) => broadcast('task-state', payload);
const stateOf = (id) => {
  if (launching.has(id)) return { id, state: 'starting', preparing: true };
  const t = running.get(id);
  return t ? { id, state: t.state, pid: t.proc?.pid, startedAt: t.startedAt, readyAt: t.readyAt, port: t.port, exitCode: t.exitCode, cwd: t.def.cwd, ...(t.totals?.length && { totals: t.totals, problem: t.problem }), ...(t.net && { net: t.net }), ...(t.cut && { problem: t.problem || 'It is being stopped' }) } : { id, state: 'stopped' };
};
function setState(id, state, extra = {}) {
  const t = running.get(id); if (!t) return;
  Object.assign(t, { state }, extra);
  if (state === 'ready') t.readyAt = Date.now();
  notify(stateOf(id));
}

// Suggest commands from what's in the folder: Maven / Gradle wrappers or builds, built jars.
function detect(folder) {
  const has = (f) => fs.existsSync(path.join(folder, f));
  const win = process.platform === 'win32';
  const out = [];
  if (has('mvnw') || has('mvnw.cmd')) out.push({ name: 'Spring Boot (Maven wrapper)', command: win ? 'mvnw.cmd spring-boot:run' : './mvnw spring-boot:run' });
  else if (has('pom.xml')) out.push({ name: 'Spring Boot (Maven)', command: 'mvn spring-boot:run' });
  if (has('gradlew') || has('gradlew.bat')) out.push({ name: 'Spring Boot (Gradle wrapper)', command: win ? 'gradlew.bat bootRun' : './gradlew bootRun' });
  else if (has('build.gradle') || has('build.gradle.kts')) out.push({ name: 'Spring Boot (Gradle)', command: 'gradle bootRun' });
  for (const dir of ['target', 'build/libs']) {
    let jars = [];
    try { jars = fs.readdirSync(path.join(folder, dir)).filter((f) => f.endsWith('.jar') && !/-(plain|sources|javadoc)\.jar$/.test(f)); } catch {}
    for (const jar of jars) out.push({ name: `Run ${jar}`, command: `java -jar ${path.join(dir, jar)}` });
  }
  return out;
}

// Environment for the child: JAVA_HOME (and its bin first on PATH), Spring profile, JVM options
// (JAVA_TOOL_OPTIONS is read by every JVM, whether started by java, Maven or Gradle), extra vars.
function childEnv(def) {
  const env = { ...process.env, TERM: 'dumb', NO_COLOR: '1' };
  if (def.javaHome) { env.JAVA_HOME = def.javaHome; env.PATH = path.join(def.javaHome, 'bin') + path.delimiter + (env.PATH || ''); }
  if (def.profile) env.SPRING_PROFILES_ACTIVE = def.profile;
  if (def.jvmOpts) env.JAVA_TOOL_OPTIONS = [env.JAVA_TOOL_OPTIONS, def.jvmOpts].filter(Boolean).join(' ');
  for (const r of def.env || []) if (r.on && r.k) env[r.k] = r.v;
  return def.standIn ? localAws.envFor(env, def.standIn) : env;
}

const PORT_LOG = /(?:Tomcat|Netty|Jetty|Undertow)[^\n]*?started on port[s]?[^\d]*(\d{2,5})|port\(s\)?:?\s*(\d{2,5})/i;

// The command as it runs, → { shell, command } or { error }
function commandOf(def) {
  const shell = def.shell || listShells()[0]?.id;
  try { return { shell, command: maven.withSettings(def.command || '', { settings: def.mavenSettings, shell, cwd: def.cwd }) }; } catch (err) { return { error: err.message }; }
}

// What a limited task's programs tried to reach, kept with the task's state until it starts again.
const guarded = new Set(); // the limited runs that are going
const where = ({ host, ip, port }) => `${(host || ip).includes(':') ? `[${host || ip}]` : host || ip}:${port}`;
async function guardFor(def) {
  if (!def.network) return null;
  let timer = null;
  const say = (text) => logs.addLine(logs.source(def.id), text, 'system'), mine = () => running.get(def.id)?.guard === guard;
  const show = () => { timer = null; if (!mine()) return; running.get(def.id).net = guard.found(); notify(stateOf(def.id)); };
  // Its own stand-in is always within reach, and nothing else on this computer that isn't on the list.
  const network = def.standIn ? { ...def.network, allow: [...(def.network.allow || []), { host: 'local', port: new URL(def.standIn.url).port }] } : def.network;
  const guard = await netguard.begin(network, childEnv(def), {
    changed: () => { timer ||= setTimeout(show, 200); },
    refusedOne: (x) => say(`⛔ refused ${where(x)}${x.by ? `, asked for by ${x.by}` : ''}: it isn't on the list of what this run may reach`),
    gotPast: (x) => {
      say(`⚠ ${x.by || 'a program'} connected to ${where(x)}, which isn't on the list and couldn't be blocked${def.network.stop ? ': the run is stopped' : ''}`);
      if (def.network.stop && mine() && running.get(def.id).proc) { running.get(def.id).cut = where(x); show(); stopProcess(def.id); }
    },
  });
  guarded.add(guard);
  const { end } = guard;
  guard.end = async () => { await end(); clearTimeout(timer); show(); if (guarded.delete(guard) && !guarded.size) netguard.idle(); };
  return guard;
}

// run: the recorded run it belongs to; guard: what limits its connections (both from launch below).
function start(def, allowed = null, run = null, guard = null) {
  if (def.network && !guard) return { ok: false, error: `${def.name} was not started: its connections can't be limited here` };
  if (running.get(def.id)?.proc) return { ok: false, error: `${def.name} is already running` };
  const cwd = def.cwd || os.homedir();
  if (!fs.existsSync(cwd)) return { ok: false, error: `Folder not found: ${cwd}` };
  const { shell, command, error } = commandOf(def);
  if (error) return { ok: false, error };
  allowed ||= preflight.consume(def);
  if (!allowed.ok) return allowed;
  const [exe, args, extra] = shellCommand(shell, command), judge = def.totals?.length ? totalsJudge(def.totals) : null;
  logs.source(def.id, def.name);
  logs.tap(def.id, run || judge ? (line) => { run?.add(line); judge?.add(line); } : null);
  logs.addLine(logs.source(def.id), `▶ ${command}   (in ${cwd}${def.profile ? `, profile ${def.profile}` : ''})`, 'system');
  if (allowed.note) logs.addLine(logs.source(def.id), allowed.note, 'system');
  if (def.standIn) for (const l of [def.standIn.note, ...def.standIn.problems]) logs.addLine(logs.source(def.id), l, 'system');
  let proc;
  try { proc = spawn(exe, args, { cwd, env: guard?.env || childEnv(def), detached: process.platform !== 'win32', windowsHide: true, ...(def.noInput && { stdio: ['ignore', 'pipe', 'pipe'] }), ...extra }); }
  catch (err) { return { ok: false, error: err.message }; }
  const t = { proc, state: 'starting', startedAt: Date.now(), readyAt: null, port: null, exitCode: null, def, guard, net: guard?.found() };
  running.set(def.id, t);
  if (proc.pid) guard?.watch(proc.pid);
  let readyRe = null;
  try { readyRe = new RegExp(def.readyLog || DEFAULT_READY_LOG); } catch {}
  const onData = (stream) => (d) => {
    logs.push(def.id, d, stream);
    const text = d.toString();
    if (!t.port) { const m = PORT_LOG.exec(text); if (m) t.port = Number(m[1] || m[2]); }
    if (t.state === 'starting' && readyRe?.test(text)) setState(def.id, 'ready');
  };
  proc.stdout.on('data', onData('stdout'));
  proc.stderr.on('data', onData('stderr'));
  proc.on('error', (err) => { logs.push(def.id, `[failed to start: ${err.message}]\n`, 'stderr'); setState(def.id, 'failed'); });
  proc.on('close', async (code, signal) => {
    clearInterval(t.readyTimer);
    if (running.get(def.id) !== t) return;
    if (guard) await guard.end(); // it still counts as running until what it tried is known
    t.proc = null;
    logs.endInput(def.id);
    logs.addLine(logs.source(def.id), `■ exited ${signal ? `(${signal})` : `with code ${code}`}`, 'system');
    // One that was stopped by hand didn't get to its totals. With another exit code, that is why it failed.
    const { totals = [], problem: bad = '' } = (!t.stopping && judge?.result()) || {}; let problem = code === 0 ? bad : '';
    if (problem) logs.addLine(logs.source(def.id), `■ failed, though its exit code is 0: ${problem}`, 'system');
    logs.tap(def.id, null);
    const good = code === 0 && !problem;
    run?.finish({ state: t.cut ? 'failed' : t.stopping ? 'stopped' : good ? 'finished' : 'failed', exitCode: code, signal, totals, problem });
    if (t.cut) problem = `It connected to ${t.cut}, which isn't on the list of what it may reach`;
    setState(def.id, !t.cut && (t.stopping || good) ? 'stopped' : 'failed', { exitCode: code, totals, problem });
  });
  // Health URL: poll until it answers (any status below 500).
  if (def.readyUrl) {
    t.readyTimer = setInterval(async () => {
      if (t.state !== 'starting') return clearInterval(t.readyTimer);
      try {
        const res = await fetch(def.readyUrl, { signal: AbortSignal.timeout(1500) });
        if (res.status < 500) { clearInterval(t.readyTimer); setState(def.id, 'ready'); }
      } catch {}
    }, 1000);
  }
  notify(stateOf(def.id));
  return { ok: true, ...stateOf(def.id) };
}

// SIGTERM the process tree (Spring shuts down gracefully), SIGKILL after 10 s if it's still there.
function stop(id) {
  const l = launching.get(id);
  if (l) { l.canceled = true; db.cancel(l.snapshotId); return { ok: true, ...stateOf(id) }; }
  return stopProcess(id);
}
function stopProcess(id) {
  const t = running.get(id);
  if (!t?.proc) return { ok: true, ...stateOf(id) };
  t.stopping = true;
  setState(id, 'stopping');
  const proc = t.proc;
  logs.killTree(proc, 'SIGTERM');
  setTimeout(() => { if (t.proc === proc) logs.killTree(proc, 'SIGKILL'); }, 10000);
  return { ok: true, ...stateOf(id) };
}

function waitStopped(id, ms = 15000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => (!running.get(id)?.proc || Date.now() - t0 > ms ? resolve() : setTimeout(tick, 100));
    tick();
  });
}

// A guarded task's check is settled before the running one is stopped.
async function restart(def, guard = null) {
  const allowed = preflight.consume(def);
  if (!allowed.ok) return allowed;
  stopProcess(def.id); await waitStopped(def.id);
  await runs.whenSettled(def.id); // it may have been recorded until now
  return start(def, allowed, null, guard);
}

// Start or restart, as asked for from the app. A recorded task's snapshot is taken after its check has passed and
// before the process starts, so what the job changed is the difference to the one taken after it.
async function launch(def, { again = false } = {}) {
  if (launching.has(def.id)) return { ok: false, error: `${def.name} is already starting` };
  if (def.totals?.length) {
    const shared = await import('../renderer/shared/jobtotals.js'), why = shared.totalsProblem(def.totals); totalsJudge = shared.totalsJudge;
    if (why) return { ok: false, error: `${def.name}'s job result: ${why}` };
    if (launching.has(def.id)) return { ok: false, error: `${def.name} is already starting` };
  }
  if (!again && running.get(def.id)?.proc) return { ok: false, error: `${def.name} is already running` };
  const { error } = commandOf(def); // before a running one is stopped or a snapshot is taken
  if (error) return { ok: false, error };
  const l = { snapshotId: crypto.randomUUID(), canceled: false };
  const canceled = () => { if (l.canceled) throw new Error('Canceled'); };
  let run = null, guard = null, started = false;
  launching.set(def.id, l);
  try {
    // Never without it: the program would call the real AWS.
    if (def.localAws) { notify(stateOf(def.id)); def = { ...def, standIn: await localAws.ready(def.localAws).catch((err) => { throw new Error(`${def.name} was not started, because Local AWS isn't running: ${err.message}`); }) }; canceled(); }
    guard = await guardFor(def);
    if (!def.record) {
      if (!again) await runs.whenSettled(def.id);
      canceled();
      launching.delete(def.id);
      const res = again ? await restart(def, guard) : start(def, null, null, guard);
      started = res.ok; return res;
    }
    const allowed = preflight.consume(def);
    if (!allowed.ok) return allowed;
    notify(stateOf(def.id));
    if (again) { stopProcess(def.id); await waitStopped(def.id); }
    await runs.whenSettled(def.id);
    canceled();
    run = await runs.begin(def, { allowed, snapshotId: l.snapshotId });
    canceled();
    if (def.preflight && Date.now() - allowed.at > preflight.PASS_MS) throw Object.assign(new Error(`${def.name} was not started: its snapshot took so long that the preflight check is out of date. Run the check again.`), { needsPreflight: true });
    launching.delete(def.id);
    const res = start(def, allowed, run, guard);
    if (!res.ok) throw Object.assign(new Error(res.error), res);
    started = true;
    return { ...res, runId: run.id };
  } catch (err) {
    if (run) { logs.tap(def.id, null); await run.discard().catch(() => {}); }
    return { ok: false, error: err.message === 'Canceled' ? `${def.name} was not started: canceled` : err.message, ...(err.needsPreflight && { needsPreflight: true }), ...(err.startingData && { startingData: err.startingData }) };
  } finally {
    if (!started) await guard?.end();
    if (launching.get(def.id) === l) launching.delete(def.id);
    notify(stateOf(def.id));
  }
}

const processes = () => [...running].flatMap(([id, t]) => (t.proc?.pid && t.proc.exitCode == null ? [{ id, pid: t.proc.pid }] : [])); // for main/perf.js
function stopAll() { for (const id of new Set([...launching.keys(), ...running.keys()])) stop(id); }

function register(ipcMain) {
  ipcMain.handle('task-detect', (_e, folder) => (folder && fs.existsSync(folder) ? detect(folder) : []));
  ipcMain.handle('task-start', (_e, def) => launch(def));
  ipcMain.handle('task-stop', (_e, id) => stop(id));
  ipcMain.handle('task-restart', (_e, def) => launch(def, { again: true }));
  // A command for the Terminal, which types it into a shell of its own.
  ipcMain.handle('maven-command', (_e, { command, ...how }) => { try { return { ok: true, command: maven.withSettings(command, how) }; } catch (err) { return { ok: false, error: err.message }; } });
  ipcMain.handle('build-fix', (_e, args) => buildFix(args));
  ipcMain.handle('task-states', () => [...new Set([...running.keys(), ...launching.keys()])].map(stateOf));
  // Don't leave servers running after the app quits.
  require('electron').app.on('before-quit', stopAll);
}

module.exports = { processes, detect, childEnv, start, stop, restart, launch, stateOf, DEFAULT_READY_LOG, register };
