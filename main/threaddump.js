'use strict';
// Thread dumps of the Java programs on this computer, for "Why does it hang?" (renderer/app/threads.js reads them). jcmd, which comes with every
// JDK, lists the programs and takes the dumps. The program goes on running, and nothing in it is changed.
// Must not require Electron at load time (tests run it in plain Node).
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { owners, shownCommand, linuxProcess } = require('./perf');

const WIN = process.platform === 'win32', JCMD = WIN ? 'jcmd.exe' : 'jcmd';
const LIST_MS = 15_000, DUMP_MS = 25_000, MOST_TRIED = 4, MAX_FILE = 60 * 1024 * 1024, MAX_VIRTUAL = 200 * 1024 * 1024;

// Options meant for the user's own programs would make jcmd write other lines, or load an agent into it.
function plainEnv() { const env = { ...process.env, LC_ALL: 'C' }; for (const k of Object.keys(env)) if (/^(JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS)$/i.test(k)) delete env[k]; return env; }
const run = (cmd, args, timeout) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, killSignal: 'SIGKILL', maxBuffer: 256e6, windowsHide: true, env: plainEnv() }, (err, out, errOut) => {
    if (!err) return resolve(out);
    return reject(Object.assign(new Error(String(errOut || out || err.message).trim().split(/\r?\n/).slice(0, 3).join(' ')), { late: !!err.killed }));
  });
});

// ---- finding a JDK
const dirs = async (at) => (await fs.promises.readdir(at).catch(() => [])).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((n) => path.join(at, n));
async function installed(env = process.env, home = os.homedir()) {
  const roots = WIN ? [...[env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean).flatMap((d) => ['Java', 'Eclipse Adoptium', 'Amazon Corretto', 'Microsoft', 'Zulu', 'BellSoft', 'RedHat', 'AdoptOpenJDK', 'OpenJDK', 'SapMachine'].map((n) => path.join(d, n)))]
    : process.platform === 'darwin' ? ['/Library/Java/JavaVirtualMachines', path.join(home, 'Library/Java/JavaVirtualMachines')] : ['/usr/lib/jvm', '/opt/java', '/usr/java'];
  const found = (await Promise.all([...roots, path.join(home, '.jdks'), path.join(home, '.gradle', 'jdks'), path.join(home, '.sdkman', 'candidates', 'java')].map(dirs))).flat();
  if (WIN) found.push(...(await dirs(path.join(home, 'scoop', 'apps'))).map((d) => path.join(d, 'current')));
  if (process.platform === 'darwin') found.push(...(await dirs('/opt/homebrew/opt')).filter((d) => /openjdk/.test(d)), ...(await dirs('/usr/local/opt')).filter((d) => /openjdk/.test(d)));
  return found;
}
// homes: JDK folders to try first → the jcmd programs there are
async function findJcmd(homes = [], { env = process.env, more = installed } = {}) {
  // macOS has a jcmd in /usr/bin that only offers to install Java.
  const onPath = String(env.PATH || env.Path || '').split(path.delimiter).filter((d) => path.isAbsolute(d) && !(process.platform === 'darwin' && d === '/usr/bin'));
  const inHome = (h) => [path.join(h, 'bin', JCMD), path.join(h, 'Contents', 'Home', 'bin', JCMD)], out = [], seen = new Set();
  for (const file of [...[...homes, env.JAVA_HOME, env.JDK_HOME].filter((h) => typeof h === 'string' && path.isAbsolute(h)).flatMap(inHome), ...onPath.map((d) => path.join(d, JCMD)), ...(await more(env)).flatMap(inHome)]) {
    const real = await fs.promises.realpath(file).catch(() => ''); if (!real || seen.has(real)) continue;
    seen.add(real); out.push(file);
  }
  return out;
}

// ---- the programs
const TOOL = /^(org\.codehaus\.plexus\.classworlds|org\.apache\.maven\.wrapper|org\.gradle\.(launcher|wrapper)|org\.jetbrains|com\.intellij|org\.eclipse\.(equinox|jdt)|jdk\.|sun\.tools|com\.sun\.tools|org\.sonarsource|kotlin\.|com\.redhat\.|org\.springframework\.ide)|(gradle|maven)-wrapper\.jar|org\.eclipse\.equinox\.launcher[^/\\]*\.jar|lemminx|language-?server/i;
// jcmd -l → [{ pid, main: what was started, as jcmd says it, name, tool: it belongs to a build tool or an editor }]
function programs(text) {
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^(\d+)\s+(\S.*)$/.exec(line); if (!m || /process information unavailable/.test(m[2])) return [];
    const jar = /^(.*?\.[jw]ar)(?=\s|$)/i.exec(m[2]), full = jar ? jar[1] : m[2].split(/\s/)[0]; if (/sun\.tools\.jcmd\.JCmd$/.test(full)) return [];
    const last = full.split(/[/\\]/).pop();
    return [{ pid: +m[1], main: shownCommand(m[2]), name: jar ? last : last.split('.').pop(), tool: TOOL.test(full) }];
  });
}
// Every process with the one that started it, to know which program belongs to which task. → [{ pid, ppid, group }]
async function family() {
  if (process.platform === 'linux') return (await Promise.all((await fs.promises.readdir('/proc')).filter((n) => /^\d+$/.test(n)).map((n) => fs.promises.readFile(`/proc/${n}/stat`, 'utf8').then((t) => linuxProcess(t), () => null)))).filter(Boolean);
  const text = WIN ? await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId|ForEach-Object{"$($_.ProcessId) $($_.ParentProcessId) 0"}'], LIST_MS) : await run('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], LIST_MS);
  return text.split(/\r?\n/).flatMap((l) => { const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(l); return m ? [{ pid: +m[1], ppid: +m[2], group: +m[3] }] : []; });
}

const USES_VIRTUAL = /^"VirtualThread-un(parker|blocker)"|^\s+Carrying virtual thread /m;
const NO_JDK = 'No JDK was found on this computer. The app needs jcmd, a program that comes with every JDK but not with a JRE.';
// roots: [{ id, pid }] of the tasks that run → { jcmd: [file], programs: [{ …, task: id | '' }] }
async function list({ homes = [], roots = [], find = findJcmd } = {}) {
  const all = (await find(homes)).slice(0, MOST_TRIED); if (!all.length) throw Object.assign(new Error(NO_JDK), { kind: 'jdk' });
  let found, problem;
  for (const file of all) { try { found = programs(await run(file, ['-l'], LIST_MS)); break; } catch (err) { problem ||= err; } }
  if (!found) throw problem;
  let own = new Map(); if (roots.length && found.length) own = owners(await family().catch(() => []), roots.map((r) => ({ key: r.id, pid: r.pid })));
  return { jcmd: all, programs: found.map((p) => ({ ...p, task: own.get(p.pid) || '' })) };
}
// Virtual threads are only in Java's other dump, which the program itself writes to a file. It goes into a folder that only this user can open, and is deleted right away.
// → { json: as Java wrote it, but with each stack once, in stacks, and its number in the threads } | { error }
async function virtualThreads(file, pid) {
  let dir = '';
  try {
    dir = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'threads-'))); const to = path.join(dir, 'dump.json');
    const said = await run(file, [String(pid), 'Thread.dump_to_file', '-format=json', to], DUMP_MS), st = await fs.promises.stat(to).catch(() => null);
    if (!st) return { error: /^Created /m.test(said) ? 'The program wrote them where this app can\'t see them, as one in a container does.' : said.trim().split(/\r?\n/).slice(1, 3).join(' ') || 'Java wrote no file.' };
    if (st.size > MAX_VIRTUAL) return { error: 'There are too many of them to read.' };
    return { json: shorter(JSON.parse(await fs.promises.readFile(to, 'utf8'))) };
  } catch (err) { return { error: err.late ? `Java didn't write them within ${DUMP_MS / 1000} seconds.` : err.message }; } finally { if (dir) await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }
}
// Thousands of them often share a few stacks.
function shorter(json) {
  const stacks = [], known = new Map(), { threadContainers: all = [], ...rest } = json.threadDump;
  const number = (stack) => { const k = stack.join('\n'); if (!known.has(k)) { known.set(k, stacks.length); stacks.push(stack); } return known.get(k); };
  return { threadDump: { ...rest, threadContainers: all.map((c) => ({ ...c, threads: (c.threads || []).map((t) => ({ ...t, stack: number(t.stack || []) })) })) }, stacks };
}
// The number is looked up again first: on Linux and macOS, asking a process that isn't Java for a dump would end it.
// virtual: list the virtual threads too, where there are any. Only Java 21 and later has them.
async function dump({ pid, homes = [], virtual = false, find = findJcmd } = {}) {
  const { jcmd, programs: now } = await list({ homes, find }); if (!Number.isInteger(pid) || !now.some((p) => p.pid === pid)) throw Object.assign(new Error('It is no longer running.'), { kind: 'gone' });
  let problem;
  for (const file of jcmd) {
    try {
      const text = await run(file, [String(pid), 'Thread.print', '-l'], DUMP_MS);
      if (!/^Full thread dump /m.test(text)) throw new Error(text.trim().split(/\r?\n/).slice(0, 3).join(' ') || 'It gave no thread dump.');
      const at = Date.now();
      return { at, text, ...(virtual && USES_VIRTUAL.test(text) && { virtual: await virtualThreads(file, pid) }) };
    } catch (err) {
      if (err.late) throw new Error(`It didn't answer within ${DUMP_MS / 1000} seconds. Java itself may be paused, or so short of memory that it can't.`);
      problem ||= err;
    }
  }
  throw problem;
}
// A dump that was saved, or a log that holds some
async function open({ path: file }) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Not a file path');
  const st = await fs.promises.stat(file); if (!st.isFile()) throw new Error('This is not a file.');
  if (st.size > MAX_FILE) throw new Error('This file is larger than 60 MB.');
  const raw = await fs.promises.readFile(file), wide = raw[0] === 0xff && raw[1] === 0xfe; // what > writes in Windows' own PowerShell
  return { name: path.basename(file), at: st.mtimeMs, text: raw.toString(wide ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '') };
}

const OPS = { list, dump, open };
async function threadDump(op, args) {
  try { if (!Object.hasOwn(OPS, op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...await OPS[op](args) }; } catch (err) { return { ok: false, error: err.message, kind: err.kind || '' }; }
}
function register(ipcMain) {
  ipcMain.handle('thread-dump', (_e, { op, homes, pid, virtual, path: file } = {}) => threadDump(op, { homes: Array.isArray(homes) ? homes : [], pid, virtual: virtual === true, path: file, ...(op === 'list' && { roots: require('./tasks').processes() }) }));
}
module.exports = { threadDump, list, dump, open, programs, findJcmd, register };
