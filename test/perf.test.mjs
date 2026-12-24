// main/perf.js: what the systems' own words mean, whose process is whose; renderer/app/perf.js: the charts' points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { processesBy, LISTED, runsOf, topOf, inRowOrder, lasting, bytes, ram, percent, take, perf } from '../renderer/app/perf.js';

const require = createRequire(import.meta.url);
const p = require('../main/perf.js');

test('Linux: disks without their partitions, cards without the ones inside, memory, a process with a strange name', () => {
  assert.deepEqual(p.linuxDisk('   8 0 sda 10 0 100 5 20 0 200 5 0 0 0\n   8 1 sda1 10 0 90 5 20 0 190 5 0 0 0\n 259 0 nvme0n1 1 0 10 0 1 0 20 0 0 0 0\n 259 1 nvme0n1p1 1 0 10 0 1 0 20 0 0 0 0\n   7 0 loop0 9 0 999 0 0 0 0 0\n 253 0 dm-0 1 0 99 0 0 0 99 0'), { read: 110 * 512, write: 220 * 512 });
  assert.deepEqual(p.linuxNet('Inter-| Receive\n face |bytes\n    lo: 500 1 0 0 0 0 0 0 500 1 0 0 0 0 0 0\n  eth0:1000 1 0 0 0 0 0 0 300 1 0 0 0 0 0 0\ndocker0: 7 1 0 0 0 0 0 0 7 1 0 0 0 0 0 0\n'), { down: 1000, up: 300 });
  assert.equal(p.linuxFree('MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable:   600 kB\n'), 600 * 1024);
  const stat = `42 (a) R (b) S 7 40 40 0 -1 0 0 0 0 0 150 50 0 0 20 0 1 0 1000 9999 25 ${'0 '.repeat(10)}`;
  assert.deepEqual(p.linuxProcess(stat, { boot: 5000 }), { pid: 42, ppid: 7, group: 40, cpu: 2, mem: 25 * 4096, name: 'a) R (b', at: 15000 });
});

test('macOS: ioreg, netstat, vm_stat and ps', () => {
  assert.deepEqual(p.macDisk('"Statistics" = {"Operations (Write)"=5,"Bytes (Read)"=100,"Bytes (Write)"=70}\n"Statistics" = {"Bytes (Read)"=1,"Bytes (Write)"=2}'), { read: 101, write: 72 });
  assert.deepEqual(p.macNet(`Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                          900     0     5000      900     0     5000     0
en0        1500  <Link#11>   aa:bb:cc:dd:ee:ff     800     0     7000      600     0     3000     0
en0        1500  192.168.1     192.168.1.5         800     -     7000      600     -     3000     -
utun3      1380  <Link#20>                          10     0       99       10     0       99     0
en5        1500  <Link#12>                           1     0       10        1     0       20     0`), { down: 7010, up: 3020 });
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      10.\nPages wired down:   20.\nPages purgeable:    5.\nAnonymous pages:   45.\nPages occupied by compressor:   10.\n';
  assert.equal(p.macFree(vm, 100 * 16384), 30 * 16384);
  assert.deepEqual(p.psProcesses('  501     1   501   1:02.50  2048 01-00:00:10   502 /Applications/My App.app/Contents/MacOS/My App\nbad\n', 1e9), [{ pid: 501, ppid: 1, group: 501, cpu: 62.5, mem: 2048 * 1024, at: 1e9 - 86410_000, uid: 502, name: 'My App' }]);
});

test('Windows: an answer, and a parent number that was given away again', () => {
  const r = p.windowsAnswer('{"read":1,"write":2,"down":3,"up":4,"processes":[[10,4,1.5,100,1000],[11,10,0,50,2000],[12,11,0,50,1500]]}');
  assert.deepEqual([r.disk, r.net, r.processes.map((x) => x.ppid)], [{ read: 1, write: 2 }, { down: 3, up: 4 }, [4, 10, 0]]);
  assert.equal(p.windowsAnswer('{"read":1,"write":2,"down":3,"up":4}').processes, null);
  assert.deepEqual(p.windowsAnswer('{"processes":{"value":[{"value":[10,4,1.5,100,1000,"java.exe",true],"Count":7}],"Count":1}}').processes, [{ pid: 10, ppid: 4, group: 0, cpu: 1.5, mem: 100, at: 1000, name: 'java.exe', mine: true }]);
  assert.deepEqual(p.windowsAnswer('{"drives":[["C:","Windows",1000,250],["E:",null,10,5]]}'), [{ name: 'Windows', at: 'C:', total: 1000, free: 250 }, { name: '', at: 'E:', total: 10, free: 5 }]);
  assert.deepEqual([...p.windowsAnswer('{"about":[[10,"java -jar a.jar"],[11,null]]}')], [[10, 'java -jar a.jar'], [11, '']]);
});

test('drives: each disk once, without disk images, network drives and the parts of the system', () => {
  assert.deepEqual(p.linuxMounts('overlay / overlay rw 0 0\n/dev/sda1 /mnt/data/deep ext4 rw 0 0\n/dev/sda1 /mnt/My\\040disk ext4 rw 0 0\n/dev/loop3 /snap/x squashfs ro 0 0\n/dev/sda2 /boot/efi vfat rw 0 0\nproc /proc proc rw 0 0\nserver:/x /net nfs rw 0 0\n').map((d) => d.at), ['/', '/mnt/My disk']);
  assert.deepEqual(p.linuxMounts('/dev/nvme0n1p2 /home btrfs rw 0 0\n/dev/nvme0n1p2 / btrfs rw 0 0\n').map((d) => d.at), ['/']);
  assert.deepEqual(p.macMounts(`/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect)
/dev/disk5s2 on /Volumes/Backup (old) (apfs, local, nodev, nosuid, journaled, noowners)
/dev/disk6s1 on /Volumes/Some Installer (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by me)
//me@server/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)`).map((d) => d.at), ['/', '/Volumes/Backup (old)']);
});

test('the command that ends a process: for each system, for someone else\'s, and none for what the system needs', () => {
  const x = (pid, name, uid = 501, ppid = 1) => ({ pid, name, uid, ppid });
  assert.deepEqual(p.killCommands(x(42, 'java'), 'darwin', 501), ['kill 42', 'kill -9 42']);
  assert.deepEqual(p.killCommands(x(42, 'mds', 0), 'darwin', 501), ['sudo kill 42', 'sudo kill -9 42']);
  assert.deepEqual(p.killCommands(x(42, 'mds', 501), 'linux', 0), ['kill 42', 'kill -9 42']);
  assert.deepEqual(p.killCommands(x(42, 'java.exe'), 'win32'), ['taskkill -F -PID 42']);
  for (const [y, system] of [[x(1, 'launchd', 0), 'darwin'], [x(90, 'WindowServer', 88), 'darwin'], [x(4, 'System'), 'win32'], [x(700, 'csrss.exe'), 'win32'], [x(900, 'svchost.exe'), 'win32'], [x(1, 'systemd', 0), 'linux'], [x(30, 'kworker/0:1', 0, 2), 'linux']]) assert.deepEqual(p.killCommands(y, system, 501), [], y.name);
});

test('the busiest: the first few by each order, of all and of your own, and whose they are', () => {
  const now = Array.from({ length: 60 }, (_, i) => ({ ...proc(100 + i, 1, i, 1000 - i), at: 1000 + i, name: `p${i}`, mine: i < 20, uid: 501 }));
  const before = now.map((x) => (x.pid === 130 ? { ...x, cpu: x.cpu - 4 } : x));
  const list = p.busiest({ before, now: [{ ...proc(0, 0, 1e6), name: 'idle' }, ...now], seconds: 2, cores: 4, roots: [{ key: 'task:a', pid: 101 }], platform: 'darwin', uid: 501 });
  const of = (pid) => list.find((x) => x.pid === pid);
  assert.equal(of(0), undefined);
  assert.deepEqual(of(130), { pid: 130, name: 'p30', mine: false, owner: '', cpu: 50, used: 30, mem: 970, since: 1030, kill: ['kill 130', 'kill -9 130'] });
  assert.equal(of(101).owner, 'task:a'); assert.ok(of(119), 'the most used of your own'); assert.ok(of(159), 'the most used of all');
  assert.ok(p.busiest({ before: null, now, seconds: 0, cores: 4, roots: [] }).every((x) => x.cpu === null));
  assert.deepEqual(processesBy(list, 'since', true).slice(0, 2).map((x) => x.pid), [100, 101]);
  assert.equal(processesBy(list, 'cpu', true)[0].pid, 130); assert.equal(processesBy(list, 'used', false)[0].pid, 119);
  assert.equal(processesBy(list, 'mem', true).length, LISTED);
});

test('a command line is shown without the passwords given in it', () => {
  assert.equal(p.shownCommand('java -Dspring.datasource.password=hunter2 -jar a.jar --token abc123 --port 8080'), 'java -Dspring.datasource.password=[REDACTED] -jar a.jar --token [REDACTED] --port 8080');
  assert.equal(p.shownCommand('psql postgres://me:pw12@h/db'), 'psql postgres://me:[REDACTED]@h/db');
  assert.equal(p.shownCommand('x'.repeat(500)).length, 401);
});

test('command lines are asked for once, and drives now and then', async () => {
  let at = 0, asked = [], drives = 0; const got = [];
  const x = p.createPerf({ now: () => at, cpus: () => [{ times: { user: at, idle: at } }], totalmem: () => 1000, onSample: (s) => got.push(s), folder: () => '/',
    source: () => ({ stop() {}, async drives() { drives++; return [{ name: 'D', at: '/', total: 10, free: 5 }]; }, async about(pids) { asked.push(pids); return new Map(pids.map((n) => [n, `run ${n}`])); },
      async take() { return { free: 400, disk: null, net: null, processes: [proc(10, 1, at / 1000), ...(at > 3000 ? [proc(11, 1)] : [])] }; } }) });
  x.watch(2); await new Promise((r) => setTimeout(r, 20));
  for (at of [2000, 4000, 40_000]) await x.tick();
  x.watch(0);
  assert.deepEqual(asked, [[10], [11]]); assert.equal(drives, 2);
  assert.deepEqual(got.at(-1).processes.map((r) => r.command).sort(), ['run 10', 'run 11']); assert.equal(got.at(-1).drives[0].free, 5);
});

const proc = (pid, ppid, cpu = 0, mem = 10, group = pid) => ({ pid, ppid, group, cpu, mem, at: 1000 });
test('a process belongs to the nearest root above it, or to its group when its parent is gone', () => {
  const list = [proc(1, 0), proc(100, 1), proc(200, 100), proc(201, 200), proc(202, 1, 0, 10, 200), proc(300, 1), proc(5, 6), proc(6, 5)];
  assert.deepEqual([...p.owners(list, [{ key: 'app', pid: 100 }, { key: 'task:a', pid: 200 }])], [[100, 'app'], [200, 'task:a'], [201, 'task:a'], [202, 'task:a']]);
});
test('usage: shares of the whole computer, new processes, and what is left', () => {
  const roots = [{ key: 'app', pid: 100 }, { key: 'task:a', pid: 200 }, { key: 'task:gone', pid: 999 }];
  const args = { now: [proc(100, 1, 11), proc(200, 100, 6), proc(201, 200, 1), proc(300, 1, 50, 500)], seconds: 2, cores: 4, roots, total: 60, used: 100 };
  const rows = p.usage({ ...args, before: [proc(100, 1, 10), proc(200, 100, 4), proc(300, 1, 50)] });
  assert.deepEqual(rows.map((r) => [r.key, r.cpu, r.mem, r.count, r.since]), [['app', 12.5, 10, 1, 1000], ['task:a', 37.5, 20, 2, 1000], ['else', 10, 70, 1, 0]]);
  assert.ok(p.usage({ ...args, before: null }).every((r) => r.cpu === null));
});

test('readings start and stop with who is looking', async () => {
  let at = 0, busy = 0, taken = 0, stopped = 0; const got = [];
  const x = p.createPerf({ now: () => at, cpus: () => [{ times: { user: busy, idle: at - busy } }], totalmem: () => 1000, onSample: (s) => got.push(s), folder: () => '/',
    source: () => ({ stop() { stopped++; }, async take(all) { taken++; return { free: 400, disk: { read: at * 5, write: 0 }, net: null, processes: all ? [proc(1, 0)] : null }; } }) });
  at = 1000; x.watch(1); await new Promise((r) => setTimeout(r, 20));
  assert.equal(got.length, 0);
  at = 3000; busy = 500; await x.tick();
  assert.deepEqual(got[0].sample, { at: 3000, cpu: 25, mem: 600, read: 5000, write: 0, down: null, up: null }); assert.deepEqual(got[0].rows, []);
  assert.equal(x.watch(0).samples.length, 1); assert.equal(stopped, 1);
  const n = taken; await x.tick(); assert.equal(taken, n);
});

test('chart points: gaps stay gaps, peaks stay, ranges end now', () => {
  const s = (at, cpu) => ({ at, cpu }), v = (x) => x.cpu, now = 200_000;
  assert.deepEqual(runsOf([s(10_000, 1), s(100_000, 2), s(102_000, 9), s(104_000, 3), s(150_000, 4), s(152_000, null)], v, 2, now, 12).map((r) => r.map((x) => x.v)), [[9], [4]]);
  assert.equal(runsOf(Array.from({ length: 1800 }, (_, i) => s(i * 2000, i)), v, 60, 3_600_000, 240).flat().length, 240);
});
test('words and order', () => {
  assert.deepEqual([0, 10_000, 10_001, 45_000, 60_000, 2e6].map(topOf), [10_000, 10_000, 20_000, 50_000, 100_000, 2_000_000]);
  assert.deepEqual([lasting(40_000), lasting(75 * 60_000), lasting(50 * 3_600_000), bytes(11.2e9), bytes(612e6), bytes(2.1e6), bytes(52e3), ram(16 * 1024 ** 3), percent(3.21), percent(34.4), percent(null)], ['40 s', '1 h 15 min', '2 d 2 h', '11.2 GB', '612 MB', '2.1 MB', '52 KB', '16.0 GB', '3.2%', '34%', '…']);
  const rows = [{ key: 'else', cpu: 90 }, { key: 'task:b', cpu: 1, mem: 9 }, { key: 'app', cpu: 5 }, { key: 'terminal:a', cpu: 3, mem: 1 }], order = (by) => inRowOrder(rows, by, (r) => r.key).map((r) => r.key);
  assert.deepEqual([order('cpu'), order('mem')], [['terminal:a', 'task:b', 'app', 'else'], ['task:b', 'terminal:a', 'app', 'else']]);
  take({ sample: { at: 1 }, rows: [], room: null }); take({ sample: { at: 3_700_000 }, rows, room: 5 });
  assert.deepEqual([perf.samples.length, perf.rows, perf.room], [1, rows, 5]);
});
test('the page: how full each drive is, and a command to copy', async () => {
  globalThis.window = { electronAPI: new Proxy({}, { get: () => () => Promise.resolve({ ok: true }) }) };
  globalThis.navigator ||= { platform: 'MacIntel' };
  await import('../renderer/app/views/index.js');
  const { perfDrivesHtml, perfProcessesHtml } = await import('../renderer/app/views/perf.js');
  const row = { pid: 42, name: 'java<b>', mine: true, owner: '', cpu: 12.34, used: 3700, mem: 5e8, since: 1000, kill: ['kill 42', 'kill -9 42'], command: 'java -jar "a".jar' };
  take({ sample: { at: 4_000_000, cpu: 1 }, rows: [], room: null, drives: [{ name: 'Data', at: '/Volumes/Data', total: 1e12, free: 5e10 }], processes: [row, { ...row, pid: 7, mine: false, kill: [] }] });
  assert.match(perfDrivesHtml(), /nearly-full[^]*95% full[^]*950\.0 GB of 1\.0 TB used[^]*50\.0 GB free/);
  const html = perfProcessesHtml();
  assert.match(html, /java&lt;b&gt;[^]*java -jar &quot;a&quot;\.jar[^]*data-action="perf-copy-kill" data-cmd="kill 42"[^]*data-cmd="kill -9 42"[^]*12\.3%[^]*1 h 1 min/);
  assert.doesNotMatch(html, /Part of the system/, 'another user\'s only when asked for');
  perf.everyone = true; assert.match(perfProcessesHtml(), /Part of the system/); perf.everyone = false;
});
