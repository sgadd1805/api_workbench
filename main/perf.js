'use strict';
// The performance monitor: how busy this computer is, and which task or terminal it is. A reading is taken every few seconds while the
// page (renderer/app/perf.js) wants them. Processor and memory come from Node; disk, network and processes from the system:
//   Linux: /proc; macOS: ioreg, netstat, ps and vm_stat; Windows: one PowerShell that stays open and answers a line per question.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { redactText, isSecretName } = require('./secrets');

const KEEP_MS = 3_600_000, EVERY = { 1: 5000, 2: 2000 }, DRIVES_EVERY = 30_000; // 1: only the status bar shows it; 2: the page or its popover, with processes
const read = (file) => fs.promises.readFile(file, 'utf8');
const out = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 8000, maxBuffer: 16e6, env: { ...process.env, LC_ALL: 'C' } }, (err, text) => (err && !text ? reject(err) : resolve(text))));

// ---- reading what the systems say. Counters only go up; the difference between two readings is what counts.
// Processes: [{ pid, ppid, group, cpu: seconds used so far, mem: bytes, at: when it started (ms) | 0, name, uid (not on Windows), mine: the user's own }]

const PART = /^(loop|ram|zram|dm-|md|sr|fd|nbd)|^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+)\d+$|^(nvme\d+n\d+|mmcblk\d+)p\d+$/;
function linuxDisk(text) {
  const all = { read: 0, write: 0 };
  for (const line of text.split('\n')) { const f = line.trim().split(/\s+/); if (f.length > 9 && !PART.test(f[2])) { all.read += f[5] * 512; all.write += f[9] * 512; } }
  return all;
}
const INNER = /^(lo|docker|br-|veth|virbr|cni|flannel|cali|ifb|dummy|tun|tap|utun|awdl|llw|bridge|gif|stf|anpi|ap\d)/; // traffic inside this computer, or counted again on the real card
function linuxNet(text) {
  const all = { down: 0, up: 0 };
  for (const line of text.split('\n')) { const m = /^\s*([^:\s]+):\s*(.+)$/.exec(line); if (!m || INNER.test(m[1])) continue; const f = m[2].split(/\s+/); all.down += +f[0]; all.up += +f[8]; }
  return all;
}
const linuxFree = (text) => { const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] || 0) * 1024; return kb('MemAvailable') || kb('MemFree') + kb('Buffers') + kb('Cached'); };
// /proc/<pid>/stat. The name is in brackets and can hold anything, brackets too.
function linuxProcess(text, { tick = 100, page = 4096, boot = 0 } = {}) {
  const f = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return { pid: parseInt(text, 10), ppid: +f[1], group: +f[2], cpu: (+f[11] + +f[12]) / tick, mem: Math.max(0, +f[21]) * page, name: text.slice(text.indexOf('(') + 1, text.lastIndexOf(')')), at: boot ? boot + (f[19] / tick) * 1000 : 0 };
}

const macDisk = (text) => { const sum = (k) => [...text.matchAll(new RegExp(`"Bytes \\(${k}\\)"=(\\d+)`, 'g'))].reduce((n, m) => n + +m[1], 0); return { read: sum('Read'), write: sum('Write') }; };
// netstat -ibn: one row of each card has <Link#…>; with no hardware address that row is one column short.
function macNet(text) {
  const all = { down: 0, up: 0 };
  for (const line of text.split('\n')) { const f = line.trim().split(/\s+/); if (!/^<Link#/.test(f[2] || '') || INNER.test(f[0])) continue; all.up += +f.at(-2) || 0; all.down += +f.at(-5) || 0; }
  return all;
}
// What Activity Monitor calls used: the apps' own memory, wired and compressed. Files kept in memory count as free.
function macFree(text, total) {
  const page = Number(/page size of (\d+)/.exec(text)?.[1] || 4096), n = (k) => Number(new RegExp(`^"?${k}"?:\\s+(\\d+)`, 'm').exec(text)?.[1] || 0);
  return Math.max(0, total - (n('Anonymous pages') - n('Pages purgeable') + n('Pages wired down') + n('Pages occupied by compressor')) * page);
}
// 1-02:03:04.56, 02:03:04 or 3:04.56 → seconds
const clock = (t) => { const [, d, rest] = /^(?:(\d+)-)?(.+)$/.exec(t); return rest.split(':').reduce((n, x) => n * 60 + Number(x), 0) + (d ? d * 86400 : 0); };
// ps -axwwo pid=,ppid=,pgid=,time=,rss=,etime=,uid=,comm= (the last is a path, and can have spaces)
const psProcesses = (text, now = Date.now()) => text.split('\n').flatMap((line) => { const f = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.+?)\s*$/.exec(line); return f ? [{ pid: +f[1], ppid: +f[2], group: +f[3], cpu: clock(f[4]), mem: f[5] * 1024, at: now - clock(f[6]) * 1000, uid: +f[7], name: path.posix.basename(f[8]) }] : []; });

// Drives: [{ name, at: where it's mounted, total, free }], those in or plugged into this computer. Network drives are left out: asking one that is gone can hang.
// /proc/self/mounts → [{ at }]. A disk mounted in several places counts once, at the shortest.
function linuxMounts(text) {
  const by = new Map([['/', '/']]);
  for (const line of text.split('\n')) {
    const [dev, to, type] = line.split(' '); if (!to) continue;
    const at = to.replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
    if (at === '/') { by.delete('/'); by.set(dev, '/'); continue; }
    if (!dev.startsWith('/dev/') || /^\/dev\/loop/.test(dev) || /^(squashfs|iso9660|udf)$/.test(type) || /^\/boot(\/|$)/.test(at)) continue;
    if (!by.has(dev) || at.length < by.get(dev).length) by.set(dev, at);
  }
  return [...by.values()].map((at) => ({ at }));
}
// mount: "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)". Volumes of one APFS disk share its room, so it counts once. Opened disk images are read-only.
function macMounts(text) {
  const seen = new Set();
  return text.split('\n').flatMap((line) => {
    const m = /^(\/dev\/(disk\d+)\S*) on (.+) \(([^()]*)\)$/.exec(line); if (!m) return [];
    const [, dev, disk, at, words] = m, is = words.split(', '), key = is[0] === 'apfs' ? disk : dev;
    if (!is.includes('local') || (at !== '/' && (!at.startsWith('/Volumes/') || is.includes('read-only'))) || seen.has(key)) return [];
    seen.add(key); return [{ at }];
  });
}
const roomOf = async ({ at }, name) => { const d = await fs.promises.statfs(at).catch(() => null); return d && d.blocks ? [{ name, at, total: d.blocks * d.bsize, free: d.bavail * d.bsize }] : []; };

const WINDOWS_SCRIPT = `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
$me=(Get-Process -Id $PID).SessionId
function Processes {Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,CreationDate,Name,SessionId|ForEach-Object{,@($_.ProcessId,$_.ParentProcessId,(([double]$_.KernelModeTime+[double]$_.UserModeTime)/1e7),[double]$_.WorkingSetSize,$(if($_.CreationDate){([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0}),$_.Name,($_.SessionId -eq $me))}}
while ($null -ne ($q=[Console]::In.ReadLine())) {
$r=@{}
if ($q -eq 'drives') {$r.drives=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2 or DriveType=3'|Where-Object{$_.Size}|ForEach-Object{,@($_.DeviceID,$_.VolumeName,[double]$_.Size,[double]$_.FreeSpace)})}
elseif ($q -eq 'processes') {$r.processes=@(Processes)}
elseif ($q -like 'about *') {$f=($q.Substring(6).Split(',')|ForEach-Object{'ProcessId='+$_}) -join ' or '
$r.about=@(Get-CimInstance Win32_Process -Filter $f -Property ProcessId,CommandLine|ForEach-Object{,@($_.ProcessId,$_.CommandLine)})}
else {
$d=Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
$n=Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface
$r=@{read=[double]$d.DiskReadBytesPersec;write=[double]$d.DiskWriteBytesPersec;down=[double]($n|Measure-Object BytesReceivedPersec -Sum).Sum;up=[double]($n|Measure-Object BytesSentPersec -Sum).Sum}
if ($q -eq 'all') {$r.processes=@(Processes)}}
[Console]::Out.WriteLine(($r|ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }`;
function windowsAnswer(line) {
  // Windows' own PowerShell can write a list as { value: [...], Count }.
  const r = JSON.parse(line, (_k, v) => (v && Array.isArray(v.value) && 'Count' in v ? v.value : v));
  if (r.drives) return r.drives.map(([at, name, total, free]) => ({ name: name || '', at, total, free }));
  if (r.about) return new Map(r.about.map(([pid, command]) => [pid, command || '']));
  const processes = r.processes && r.processes.map(([pid, ppid, cpu, mem, at, name, mine]) => ({ pid, ppid, group: 0, cpu, mem, at, name: name || '', mine: !!mine }));
  // A parent's number can have been given to a newer process: that one isn't the parent.
  if (processes) { const born = new Map(processes.map((p) => [p.pid, p.at])); for (const p of processes) if (p.at && born.get(p.ppid) > p.at) p.ppid = 0; }
  return { disk: { read: r.read || 0, write: r.write || 0 }, net: { down: r.down || 0, up: r.up || 0 }, processes: processes || null };
}

// ---- one source per system: take(processes?) → { free, disk: { read, write } | null, net: { down, up } | null, processes | null };
// drives(); about(pids) → Map pid → its command line
const maybe = (p) => p.catch(() => null);
function linuxSource() {
  let fixed = null;
  const numbers = async () => (fixed ||= { tick: Number(await out('getconf', ['CLK_TCK']).catch(() => 100)) || 100, page: Number(await out('getconf', ['PAGESIZE']).catch(() => 4096)) || 4096, boot: Number(/^btime (\d+)/m.exec(await read('/proc/stat'))?.[1] || 0) * 1000 });
  const processes = async () => { const n = await numbers(); return (await Promise.all((await fs.promises.readdir('/proc')).filter((x) => /^\d+$/.test(x)).map((pid) => Promise.all([read(`/proc/${pid}/stat`), fs.promises.stat(`/proc/${pid}`)]).then(([t, s]) => ({ ...linuxProcess(t, n), uid: s.uid, mine: s.uid === process.getuid() }), () => null)))).filter(Boolean); };
  return { stop() {}, processes,
    async drives() { return (await Promise.all(linuxMounts(await read('/proc/self/mounts')).map((m) => roomOf(m, '')))).flat(); },
    async about(pids) { return new Map(await Promise.all(pids.map(async (pid) => [pid, (await read(`/proc/${pid}/cmdline`).catch(() => '')).replace(/\0+$/, '').replace(/\0/g, ' ')]))); },
    async take(all) { const [mem, disk, net, list] = await Promise.all([maybe(read('/proc/meminfo')), maybe(read('/proc/diskstats')), maybe(read('/proc/net/dev')), all ? maybe(processes()) : null]); return { free: mem ? linuxFree(mem) : os.freemem(), disk: disk && linuxDisk(disk), net: net && linuxNet(net), processes: list }; } };
}
function macSource() {
  return { stop() {},
    async drives() {
      const root = (await Promise.all((await fs.promises.readdir('/Volumes').catch(() => [])).map(async (n) => ((await fs.promises.readlink(`/Volumes/${n}`).catch(() => '')) === '/' ? n : '')))).find(Boolean);
      return (await Promise.all(macMounts(await out('/sbin/mount', [])).map((m) => roomOf(m, m.at === '/' ? root || 'Macintosh HD' : path.posix.basename(m.at))))).flat();
    },
    async about(pids) { return new Map((await out('/bin/ps', ['-wwo', 'pid=,command=', '-p', pids.join(',')])).split('\n').flatMap((line) => { const m = /^\s*(\d+)\s+(.*)$/.exec(line); return m ? [[+m[1], m[2]]] : []; })); },
    async take(all) {
    const [mem, disk, net, list] = await Promise.all([maybe(out('/usr/bin/vm_stat', [])), maybe(out('/usr/sbin/ioreg', ['-c', 'IOBlockStorageDriver', '-r', '-w0'])), maybe(out('/usr/sbin/netstat', ['-ibn'])), all ? maybe(out('/bin/ps', ['-axwwo', 'pid=,ppid=,pgid=,time=,rss=,etime=,uid=,comm='])) : null]);
    return { free: mem ? macFree(mem, os.totalmem()) : os.freemem(), disk: disk && macDisk(disk), net: net && macNet(net), processes: list && psProcesses(list).map((p) => ({ ...p, mine: p.uid === process.getuid() })) };
  } };
}
function windowsSource() {
  let shell = null, waiting = null, text = '', failed = 0;
  const end = () => { shell = null; text = ''; const w = waiting; waiting = null; w?.(null); };
  function open() {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { text += d; const i = text.indexOf('\n'); if (i < 0) return; const line = text.slice(0, i); text = text.slice(i + 1); const w = waiting; waiting = null; try { w?.(windowsAnswer(line)); } catch { w?.(null); } });
    child.stdin.on('error', () => {});
    const gone = () => { if (shell === child) { failed++; end(); } };
    child.on('error', gone); child.on('exit', gone);
    return child;
  }
  const ask = (question) => { shell ||= open(); return new Promise((resolve) => { waiting = resolve; shell.stdin.write(`${question}\n`); }); }; // one at a time: createPerf waits for each
  return {
    async drives() { return failed > 3 ? null : ask('drives'); },
    async processes() { const r = failed > 3 ? null : await ask('processes'); if (r) failed = 0; return r; },
    // Twenty at a time: Windows refuses a question with too many parts.
    async about(pids) { const all = new Map(); for (let i = 0; i < pids.length && failed <= 3; i += 20) for (const [k, v] of (await ask(`about ${pids.slice(i, i + 20).join(',')}`)) || []) all.set(k, v); return all; },
    stop() { const s = shell; end(); s?.kill(); },
    async take(all) {
      const free = os.freemem(), none = { free, disk: null, net: null, processes: null };
      if (failed > 3) return none; // not allowed here, or not there
      const r = await ask(all ? 'all' : 'few');
      if (r) failed = 0;
      return { ...none, ...r };
    },
  };
}
const sourceHere = () => (process.platform === 'win32' ? windowsSource() : process.platform === 'darwin' ? macSource() : linuxSource());

// Only the processes, for main/netguard.js: list() → as above, or null
function processSource() {
  if (process.platform === 'win32') { const s = windowsSource(); return { list: async () => (await s.processes())?.processes || null, stop: () => s.stop() }; }
  if (process.platform === 'darwin') return { list: async () => psProcesses(await out('/bin/ps', ['-axwwo', 'pid=,ppid=,pgid=,time=,rss=,etime=,uid=,comm='])), stop() {} };
  const s = linuxSource(); return { list: () => s.processes(), stop() {} };
}

// ---- from two readings to numbers

// Which of the roots each process belongs to: the nearest one above it, or the one whose group it's in when its parent is gone.
// roots: [{ key, pid }] → Map pid → key
function owners(processes, roots) {
  const by = new Map(processes.map((p) => [p.pid, p])), root = new Map(roots.map((r) => [r.pid, r.key])), known = new Map();
  const find = (p) => {
    const seen = [];
    for (let x = p; x; x = by.get(x.ppid)) {
      if (known.has(x.pid)) { const k = known.get(x.pid); for (const s of seen) known.set(s, k); return k; }
      if (seen.includes(x.pid)) break;
      seen.push(x.pid);
      if (root.has(x.pid)) { const k = root.get(x.pid); for (const s of seen) known.set(s, k); return k; }
    }
    return null; // not kept: its group decides for each by itself
  };
  const result = new Map();
  for (const p of processes) { const k = find(p) ?? root.get(p.group); if (k != null) result.set(p.pid, k); }
  return result;
}

// → p → the processor seconds it used between two readings. One that began since the last reading has used all of it since then.
function spending(before, now) {
  const was = new Map((before || []).map((p) => [p.pid, p]));
  return (p) => { const old = was.get(p.pid); return !before ? 0 : old && old.cpu <= p.cpu ? p.cpu - old.cpu : p.cpu; };
}

// Processes the system can't do without: ending one stops, restarts or signs out of the computer.
const VITAL = { win32: /^(system|registry|memory compression|secure system|(smss|csrss|wininit|winlogon|services|lsass|lsaiso|svchost|fontdrvhost|dwm)(\.exe)?)$/i, darwin: /^(kernel_task|launchd|windowserver|loginwindow)$/i };
const isVital = (p, platform) => p.pid <= (platform === 'win32' ? 4 : 1) || (platform === 'linux' && (p.pid === 2 || p.ppid === 2)) || !!VITAL[platform]?.test(p.name);
// What to paste in a terminal to end it: [asking it to, without asking]. Windows has only the second. Dashes there, as Git Bash takes /PID for a path.
function killCommands(p, platform, uid) {
  if (isVital(p, platform)) return [];
  if (platform === 'win32') return [`taskkill -F -PID ${p.pid}`];
  const sudo = uid && p.uid !== uid ? 'sudo ' : '';
  return [`${sudo}kill ${p.pid}`, `${sudo}kill -9 ${p.pid}`];
}
const TOP = 15;
// The processes worth listing (Linux's own threads aren't): the first few by each thing the page sorts by, of all and of the user's own.
// → [{ pid, name, mine, owner: key of its task, terminal or this app | '', cpu: % of the whole computer | null, used: processor seconds, mem, since, kill }]
function busiest({ before, now, seconds, cores, roots, platform = process.platform, uid = process.getuid?.() }) {
  const spentBy = spending(before, now), own = owners(now, roots), picked = new Set();
  const all = now.filter((p) => p.pid > 0 && !(platform === 'linux' && (p.pid === 2 || p.ppid === 2))).map((p) => ({ pid: p.pid, name: p.name, mine: !!p.mine, owner: own.get(p.pid) || '', cpu: before && seconds > 0 ? Math.min(100, (spentBy(p) / seconds / cores) * 100) : null, used: p.cpu, mem: p.mem, since: p.at, kill: killCommands(p, platform, uid) }));
  const orders = [(a, b) => b.cpu - a.cpu || b.used - a.used, (a, b) => b.used - a.used, (a, b) => b.mem - a.mem, (a, b) => (a.since || Infinity) - (b.since || Infinity) || 0];
  for (const list of [all, all.filter((p) => p.mine)]) for (const by of orders) for (const p of [...list].sort(by).slice(0, TOP)) picked.add(p);
  return [...picked];
}
// A command line as it can be shown: passwords and tokens given in it are left out.
function shownCommand(text) {
  const s = redactText(String(text || '').slice(0, 2000)).replace(/(^|\s)(--?)([\w.-]+)([= ]+)("[^"]*"|'[^']*'|[^\s-]\S*)/g, (m, lead, dash, name, sep) => (isSecretName(name.split('.').at(-1)) ? `${lead}${dash}${name}${sep}[REDACTED]` : m));
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}

// → [{ key, cpu: % of the whole computer, mem, count, since }], and one with key 'else' for what is left
function usage({ before, now, seconds, cores, roots, total, used }) {
  const spentBy = spending(before, now), own = owners(now, roots), rows = new Map(roots.map((r) => [r.key, { key: r.key, cpu: 0, mem: 0, count: 0, since: 0 }])), rest = { key: 'else', cpu: 0, mem: 0, count: 0, since: 0 };
  for (const p of now) {
    const row = rows.get(own.get(p.pid)) || rest;
    if (before && seconds > 0) row.cpu += Math.min(100, (spentBy(p) / seconds / cores) * 100);
    row.mem += p.mem; row.count++;
  }
  for (const r of roots) { const p = now.find((x) => x.pid === r.pid); if (p) rows.get(r.key).since = p.at; }
  const mine = [...rows.values()].filter((r) => r.count), sum = (k) => mine.reduce((n, r) => n + r[k], 0);
  rest.cpu = Math.max(0, total - sum('cpu')); rest.mem = Math.max(0, used - sum('mem')); // shared memory is counted once
  if (!before) for (const r of [...mine, rest]) r.cpu = null; // it takes two readings
  return [...mine, rest];
}
const rate = (was, now, seconds) => (was != null && now >= was && seconds > 0 ? (now - was) / seconds : null);

// roots(): what to tell apart; onSample(sample). Everything that touches the system can be given, for the tests.
function createPerf({ roots = () => [], onSample = () => {}, source = sourceHere, cpus = os.cpus, totalmem = os.totalmem, folder = () => os.homedir(), now = Date.now } = {}) {
  let level = 0, from = null, timer = null, last = null, busy = false, cards = [], commands = new Map(), drives = null, drivesAt = -Infinity;
  const samples = [];
  const times = () => { let idle = 0, all = 0; for (const c of cpus()) for (const [k, v] of Object.entries(c.times)) { all += v; if (k === 'idle') idle += v; } return { idle, all }; };
  // Their command lines, asked once for each: a number can go to another process, so when it started counts too (macOS says that to the second).
  async function withCommands(list, from) {
    const known = (p) => { const c = commands.get(p.pid); return c && Math.abs(c.since - p.since) < 3000 ? c : null; };
    const fresh = list.filter((p) => !known(p)), got = fresh.length && from.about ? await maybe(from.about(fresh.map((p) => p.pid))) : null;
    commands = new Map(list.map((p) => [p.pid, known(p) || { since: p.since, text: got?.get(p.pid) == null ? '' : shownCommand(got.get(p.pid)) }]));
    return list.map((p) => ({ ...p, command: commands.get(p.pid).text }));
  }
  async function tick() {
    clearTimeout(timer);
    if (busy || !level) return;
    busy = true;
    const mine = from, detail = level > 1;
    try {
      const at = now(), t = times(), r = await mine.take(detail);
      if (from !== mine) return;
      const seconds = last ? (at - last.at) / 1000 : 0, spent = last ? t.all - last.t.all : 0;
      if (last && seconds > 0) {
        const s = { at, cpu: spent > 0 ? Math.max(0, 100 * (1 - (t.idle - last.t.idle) / spent)) : 0, mem: totalmem() - r.free,
          read: r.disk && rate(last.r.disk?.read, r.disk.read, seconds), write: r.disk && rate(last.r.disk?.write, r.disk.write, seconds),
          down: r.net && rate(last.r.net?.down, r.net.down, seconds), up: r.net && rate(last.r.net?.up, r.net.up, seconds) };
        samples.push(s); while (samples[0].at < at - KEEP_MS) samples.shift();
        cards = r.processes ? usage({ before: last.r.processes, now: r.processes, seconds, cores: cpus().length, roots: roots(), total: s.cpu, used: s.mem }) : [];
        const mostly = r.processes ? await withCommands(busiest({ before: last.r.processes, now: r.processes, seconds, cores: cpus().length, roots: roots() }), mine) : [];
        if (detail && mine.drives && at - drivesAt >= DRIVES_EVERY) { drives = (await maybe(mine.drives())) || drives; drivesAt = at; }
        if (from !== mine) return;
        const disk = detail ? await fs.promises.statfs(folder()).catch(() => null) : null;
        onSample({ sample: s, rows: cards, processes: mostly, drives: detail ? drives : null, room: disk ? disk.bavail * disk.bsize : null });
      }
      last = { at, t, r };
    } catch { /* the next one may do */ } finally {
      busy = false;
      if (level) timer = setTimeout(tick, last && samples.length ? EVERY[level] : 1000); // two readings make the first number
    }
  }
  return {
    watch(to) {
      to = [0, 1, 2].includes(to) ? to : 0;
      const more = to > level; level = to;
      if (!to) { clearTimeout(timer); from?.stop(); from = null; last = null; } else { from ||= source(); if (more) tick(); }
      return { samples, cores: cpus().length, total: totalmem() };
    },
    tick,
  };
}

function register(ipcMain) {
  const { app } = require('electron');
  const { broadcast } = require('./windows');
  let folder = '';
  const roots = () => [{ key: 'app', pid: process.pid }, ...require('./tasks').processes().map((x) => ({ key: `task:${x.id}`, pid: x.pid })), ...require('./terminal').processes().map((x) => ({ key: `terminal:${x.id}`, pid: x.pid }))];
  const perf = createPerf({ roots, onSample: (s) => broadcast('perf-sample', s), folder: () => folder || os.homedir() });
  ipcMain.handle('perf-watch', (_e, { level, folder: f } = {}) => { folder = typeof f === 'string' && path.isAbsolute(f) ? f : ''; return perf.watch(level); });
  app.on('before-quit', () => perf.watch(0));
}

module.exports = { createPerf, processSource, linuxDisk, linuxNet, linuxFree, linuxProcess, macDisk, macNet, macFree, psProcesses, linuxMounts, macMounts, windowsAnswer, owners, usage, busiest, killCommands, shownCommand, register };
