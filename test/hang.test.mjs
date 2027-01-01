// "Why does it hang?": reading thread dumps (real ones of a small Spring Boot service that was made to hang, shortened), what is found in them,
// finding and asking the programs (main/threaddump.js, with a stand-in for jcmd), the page, and what Claude is given and may answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), T = require('../main/threaddump.js'), { JOBS } = require('../main/aijobs.js'), { buildFix } = require('../main/buildfix.js');
const asked = []; let answer = null, programs = [], dumpOf = () => ({ ok: false, error: 'no' }), web = null, saved = null;
const api = {
  threadDump: async (op, a) => { asked.push([op, a]); return op === 'list' ? { ok: true, programs } : op === 'dump' ? dumpOf(a) : T.threadDump(op, a); },
  buildFix: (op, a) => buildFix({ op, ...a }), projectFile: async (op, { path: p }) => ({ ok: true, text: fs.readFileSync(p, 'utf8'), bom: false, mtimeMs: 1, size: 1 }),
  doFetch: async (r) => { asked.push(['fetch', r]); return web; }, saveTextFile: async (name, text) => { saved = [name, text]; return { ok: true, filePath: name }; },
  claudeChat: async (op, a) => { asked.push([op, a]); return op === 'clean' ? { ok: true, texts: a.texts.map((t) => t.replaceAll('hunter2', '[REDACTED]')) } : op === 'job' ? { ok: true, answer } : { ok: true, chats: [], models: [], profiles: [] }; },
};
const noop = () => {};
globalThis.window = { electronAPI: new Proxy({ storageSet: noop, ...api }, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: true })) }), addEventListener: noop, dispatchEvent: noop };
globalThis.navigator ||= { platform: 'MacIntel' };
const fakeEl = () => new Proxy(function el() {}, { get: (t, k) => (k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === Symbol.toPrimitive ? () => '' : ['querySelectorAll', 'getElementsByClassName'].includes(k) ? () => [] : k === 'contains' ? () => false : k in t && k !== 'name' && k !== 'length' ? t[k] : fakeEl()), set: () => true, apply: () => fakeEl() });
Object.assign(globalThis, { Element: class {}, innerWidth: 1000, innerHeight: 800, CSS: { escape: (s) => s } });
globalThis.document = { getElementById: fakeEl, createElement: fakeEl, body: fakeEl(), addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], documentElement: fakeEl(), activeElement: fakeEl() };

const { DB, S, normalizeDB, addProject, general, currentPlace } = await import('../renderer/app/store.js');
const { readDumps, readActuator, look, findingsText, frameText, fullJson, withVirtual } = await import('../renderer/app/threads.js');
const H = await import('../renderer/app/hang.js');
const { hangActions, onHangInput, onHangChange } = await import('../renderer/app/actions/hang.js');
const { hangPageHtml, hangButtonHtml } = await import('../renderer/app/views/hang.js');
const { newTask } = await import('../renderer/app/tasks.js');

const file = (n) => fs.readFileSync(new URL(`./fixtures/threads/${n}.txt`, import.meta.url), 'utf8'), FIRST = file('first'), SECOND = file('second');
const both = () => [...readDumps(FIRST), ...readDumps(SECOND)], kinds = (l) => l.findings.map((f) => f.kind);
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hang-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// Threads as Java 8 prints them: no number, no processor time
const old = (...threads) => `2026-12-31 10:00:00\nFull thread dump OpenJDK 64-Bit Server VM (25.482-b08 mixed mode):\n\n${threads.map(([name, state, ...body], i) => `"${name}" #${i + 9} prio=5 os_prio=0 tid=0x${i + 1}0 nid=0x5be5 waiting [0x1]\n   java.lang.Thread.State: ${state}\n${body.map((l) => `\t${l}`).join('\n')}\n`).join('\n')}`;
const PARK = 'at sun.misc.Unsafe.park(Native Method)', READ = 'at java.net.SocketInputStream.socketRead0(Native Method)', WORK = 'at java.util.concurrent.ThreadPoolExecutor.runWorker(ThreadPoolExecutor.java:1149)';
const seen = (...threads) => look(readDumps(old(...threads)));

test('a real hang: the deadlock, the empty pool, the lock and the busy loop, each with who and where', () => {
  const l = look(both()); assert.equal(l.dumps, 2); assert.equal(l.seconds, 4); assert.equal(l.stuck, 9);
  assert.deepEqual(kinds(l), ['deadlock', 'pool', 'requests', 'lock', 'busy']); const text = findingsText(l);
  assert.match(text, /Two threads wait for each other and will never go on\n- http-nio-18080-exec-5 is in StockService\.reserve, line 11 and waits for a lock that exec-7 holds\n- http-nio-18080-exec-7 is in StockService\.reprice, line 12 and waits for a lock that exec-5 holds/);
  assert.match(text, /Two threads wait for a database connection, and all are in use\n- exec-2 and exec-6 ask for one in StockService\.slowQuery, line 13\n.*\n- exec-3, exec-9 and exec-10 wait for Postgres to answer in StockService\.slowQuery, line 13/);
  assert.match(text, /One thread waits for a lock that exec-1 holds\n- exec-4 wants it in StockService\.report, line 14\n- exec-1 sleeps in StockService\.pause, line 10 and keeps the lock/);
  assert.match(text, /exec-8 keeps one processor core fully busy/);
  assert.equal(l.groups.flatMap((g) => g.threads).length + l.idle.length, l.total); assert.equal(l.groups[0].threads.length, 3);
});
test('what only passes by is not called stuck: it moved, or used the processor in between', () => {
  const [a, b] = both(), moved = structuredClone(b);
  for (const t of moved.threads) if (/exec-(3|9|10)$/.test(t.name)) t.cpu += 200; // answered many requests, and is by chance at the same place
  for (const t of moved.threads) if (/18080-exec-8$/.test(t.name)) t.frames = t.frames.slice(1);
  const l = look([a, moved]); assert.ok(!kinds(l).includes('busy')); assert.ok(!kinds(l).includes('requests')); assert.equal(l.stuck, 5);
  assert.deepEqual(kinds(look([b])), ['deadlock', 'pool', 'requests', 'lock'], 'a single dump can\'t tell what is busy');
});
test('the dumps of Java 8: locks, chains behind a deadlock, and dumps without the owners', () => {
  const l = seen(['a', 'BLOCKED (on object monitor)', 'at com.acme.A.one(A.java:5)', '- waiting to lock <0x2> (a X)', '- locked <0x1> (a X)'], ['b', 'BLOCKED (on object monitor)', 'at com.acme.A.two(A.java:9)', '- waiting to lock <0x1> (a X)', '- locked <0x2> (a X)', '- locked <0x3> (a X)'],
    ['c', 'BLOCKED (on object monitor)', 'at com.acme.A.three(A.java:12)', '- waiting to lock <0x3> (a X)']);
  assert.deepEqual(kinds(l), ['deadlock']); assert.equal(l.stuck, 3); assert.match(findingsText(l), /- c waits behind them/);
  const w = seen(['w', 'WAITING (parking)', PARK, '- parking to wait for  <0x7> (a java.util.concurrent.locks.ReentrantLock$NonfairSync)', 'at com.acme.B.go(B.java:3)']);
  assert.match(findingsText(w), /One thread waits for a lock\n- w wants it in B\.go, line 3\n- The dump doesn't say which thread holds it/);
  // Object.wait() gives its lock back
  const o = seen(['waits', 'WAITING (on object monitor)', 'at java.lang.Object.wait(Native Method)', '- waiting on <0x9> (a X)', 'at com.acme.C.take(C.java:3)', '- locked <0x9> (a X)'], ['next', 'BLOCKED (on object monitor)', 'at com.acme.C.put(C.java:8)', '- waiting to lock <0x9> (a X)']);
  assert.doesNotMatch(findingsText(o), /that waits holds/);
});
test('slow answers, connections, results and what is idle', () => {
  const l = seen(['pool-1-thread-1', 'RUNNABLE', READ, 'at sun.net.www.protocol.http.HttpURLConnection.getInputStream(HttpURLConnection.java:1)', 'at com.acme.PriceClient.get(PriceClient.java:44)', WORK],
    ['pool-1-thread-2', 'WAITING (parking)', PARK, 'at java.util.concurrent.FutureTask.get(FutureTask.java:191)', 'at com.acme.Batch.all(Batch.java:20)', WORK],
    ['pool-1-thread-3', 'WAITING (parking)', PARK, 'at java.util.concurrent.LinkedBlockingQueue.take(LinkedBlockingQueue.java:442)', 'at java.util.concurrent.ThreadPoolExecutor.getTask(ThreadPoolExecutor.java:1074)', WORK],
    ['AMQP Connection', 'RUNNABLE', READ, 'at com.rabbitmq.client.impl.Frame.readFrom(Frame.java:91)', 'at java.lang.Thread.run(Thread.java:750)']);
  assert.deepEqual(kinds(l), ['answer', 'result']); assert.match(findingsText(l), /waits for a web service to answer\n- pool-1-thread-1 asks it in PriceClient\.get, line 44/); assert.deepEqual(l.idle.map((t) => t.name), ['pool-1-thread-3', 'AMQP Connection']);
  const POOL = [PARK, 'at com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:155)'], TX = 'at org.springframework.transaction.interceptor.TransactionAspectSupport.invokeWithinTransaction(TransactionAspectSupport.java:1)';
  const n = seen(['t1', 'TIMED_WAITING (parking)', ...POOL, 'at org.springframework.transaction.support.AbstractPlatformTransactionManager.handleExistingTransaction(A.java:1)', TX, 'at com.acme.Audit$$EnhancerBySpringCGLIB$$1.log(<generated>)', 'at com.acme.Orders.save(Orders.java:7)', TX]);
  assert.match(findingsText(n), /t1 already has one, and needs a second for a new transaction inside the first/); assert.doesNotMatch(findingsText(n), /not given back/);
  assert.match(findingsText(seen(['t1', 'TIMED_WAITING (parking)', ...POOL, 'at com.acme.Orders.save(Orders.java:7)'])), /not given back/);
  assert.equal(look(readDumps(old(['x', 'RUNNABLE', 'at com.mine.lib.A.b(A.java:1)', 'at com.mine.app.C.d(C.java:2)'])), { packages: ['com.mine.app'] }).threads[0].app.file, 'C.java');
});
test('memory that is nearly full, and virtual threads that a dump leaves out', () => {
  const d = (cpu, at) => readDumps(`Full thread dump X\n\n"main" #1 prio=5 cpu=1.0ms elapsed=${at}s tid=0x1 nid=1 runnable\n   java.lang.Thread.State: RUNNABLE\n\tat com.acme.M.main(M.java:1)\n\n"ForkJoinPool-1-worker-1" #2 daemon prio=5 cpu=1ms elapsed=1.0s tid=0x2 nid=2 [0x1]\n   Carrying virtual thread #21\n\tat java.lang.VirtualThread.runContinuation(java.base@21/VirtualThread.java:1)\n\n"GC Thread#0" os_prio=0 cpu=${cpu}ms elapsed=${at}s tid=0x3 nid=3 runnable\n`)[0];
  const l = look([d(100, 10), d(2900, 13)]); assert.deepEqual(kinds(l), ['memory']); assert.ok(l.unlisted); assert.equal(l.total, 2); assert.equal(l.idle.length, 1); assert.deepEqual(kinds(look([d(100, 10), d(300, 13)])), []);
});
test('what Spring Boot\'s Actuator answers', () => {
  const f = (cls, methodName, fileName, lineNumber) => ({ className: cls, methodName, fileName, lineNumber, nativeMethod: false }), lock = (n) => ({ className: 'java.lang.Object', identityHashCode: n });
  const t = (threadName, threadId, owner, waits, has, line) => ({ threadName, threadId, threadState: 'BLOCKED', lockOwnerId: owner[0], lockOwnerName: owner[1], lockInfo: lock(waits), lockedMonitors: [lock(has)], lockedSynchronizers: [], stackTrace: [f('com.acme.A', 'go', 'A.java', line)] });
  const l = look([readActuator({ threads: [t('a', 1, [2, 'b'], 8, 9, 3), t('b', 2, [1, 'a'], 9, 8, 6)] })]); assert.deepEqual(kinds(l), ['deadlock']); assert.match(findingsText(l), /a is in A\.go, line 3 and waits for a lock that b holds/);
  assert.equal(readActuator({ status: 404 }), null);
});
test('a loop without processor times, as in Java 8 and Actuator: said less surely, and only about the program\'s own code', () => {
  const t = (name, id, cls) => ({ threadName: name, threadId: id, threadState: 'RUNNABLE', stackTrace: [{ className: cls, methodName: 'go', lineNumber: 5 }, { className: 'com.shop.Main', methodName: 'run', lineNumber: 9 }] });
  const d = (at) => readActuator({ threads: [t('worker', 1, 'com.shop.Sums'), t('native', 2, 'java.lang.Foo')] }, at), l = look([d(1000), d(4000), d(7000)]);
  assert.deepEqual(kinds(l), ['busy']); assert.equal(l.stuck, 1); assert.match(findingsText(l), /worker is probably in a loop that doesn't end\n- It ran in Sums\.go, line 5 all three times/); assert.deepEqual(kinds(look([d(1000)])), []);
});

// ---- virtual threads. Platform threads come from the usual dump, virtual ones from Java's other one; the lines are as Java 21 and 25 write them.
const RUN = 'java.base/java.lang.VirtualThread.run(VirtualThread.java:329)', VPARK = ['java.base/java.lang.VirtualThread.park(VirtualThread.java:596)', 'java.base/java.util.concurrent.locks.LockSupport.park(LockSupport.java:219)'];
const ON_LOCK = [...VPARK, 'java.base/java.util.concurrent.locks.ReentrantLock.lock(ReentrantLock.java:322)', 'com.acme.Report.write(Report.java:6)', RUN], NAP = ['java.base/java.lang.VirtualThread.parkNanos(VirtualThread.java:635)', 'java.base/java.lang.Thread.sleep(Thread.java:507)', 'com.acme.Report.hold(Report.java:5)', RUN];
const json = (threads) => ({ threadDump: { time: '2027-01-01T10:00:00.5Z', threadContainers: [{ container: '<root>', threads: threads.map(([tid, stack, more]) => ({ tid: `${tid}`, name: '', stack, ...more })) }] } });
// carried: [number of the virtual thread, ms of processor time so far] of each thread that runs them
const usual = (s, carried = []) => `Full thread dump OpenJDK 64-Bit Server VM (21 mixed mode):\n\n"main" #1 [9] prio=5 os_prio=0 cpu=5.00ms elapsed=${s}.00s tid=0x1 nid=9 waiting on condition  [0x1]\n   java.lang.Thread.State: RUNNABLE\n\tat java.lang.Thread.sleep(java.base@21/Native Method)\n\n"VirtualThread-unparker" #22 [8] daemon prio=5 os_prio=0 cpu=0.1ms elapsed=${s}.00s tid=0x2 nid=8 waiting on condition  [0x1]\n   java.lang.Thread.State: WAITING (parking)\n\tat jdk.internal.misc.Unsafe.park(java.base@21/Native Method)\n${carried.map(([v, cpu], i) => `\n"ForkJoinPool-1-worker-${i + 1}" #${50 + i} [7] daemon prio=5 os_prio=0 cpu=${cpu}.00ms elapsed=${s}.00s tid=0x5${i}  [0x1]\n   Carrying virtual thread #${v}\n\tat jdk.internal.vm.Continuation.run(java.base@21/Continuation.java:248)\n   Mounted virtual thread #${v}\n\tat com.acme.Other.x(Other.java:1)\n`).join('')}`;
const taken = (threads, carried = () => []) => [0, 3, 6].map((s) => Object.assign(withVirtual(readDumps(usual(10 + s, carried(s)))[0], json(threads)), { at: 1e6 + s * 1000 }));
test('virtual threads of Java 25: who holds the lock, a deadlock, permits, and many that do the same are one line', () => {
  const wait = (tid) => [tid, ON_LOCK, { virtual: true, state: 'WAITING', parkBlocker: { object: 'java.util.concurrent.locks.ReentrantLock$NonfairSync@1', owner: '30' } }], both = (tid, name, has, wants) => [tid, ['com.acme.Stock.both(Stock.java:8)', RUN], { virtual: true, name, state: 'BLOCKED', blockedOn: `java.lang.Object@${wants}`, monitorsOwned: [{ depth: 0, locks: [`java.lang.Object@${has}`] }] }];
  const l = look(taken([[1, ['java.base/java.lang.Thread.sleep(Native Method)']], [30, NAP, { virtual: true, state: 'TIMED_WAITING' }], ...[31, 32, 33, 34, 35].map(wait), both(40, 'reserve', 'a', 'b'), both(41, 'reprice', 'b', 'a'), [45, [...VPARK, 'java.base/java.util.concurrent.Semaphore.acquire(Semaphore.java:318)', 'com.acme.Limit.in(Limit.java:3)', RUN], { virtual: true, state: 'WAITING' }]])), text = findingsText(l);
  assert.deepEqual(kinds(l), ['deadlock', 'lock', 'permit']); assert.equal(l.virtual, 9); assert.equal(l.total, 11); assert.equal(l.unlisted, false); assert.equal(l.stuck, 8);
  assert.match(text, /Two virtual threads wait for each other and will never go on\n- reserve is in Stock\.both, line 8 and waits for a lock that reprice holds/);
  assert.match(text, /Five virtual threads wait for a lock that virtual #30 holds\n- 5 virtual threads want it in Report\.write, line 6\n- virtual #30 sleeps in Report\.hold, line 5 and keeps the lock/);
  assert.match(text, /One virtual thread waits for a permit of a semaphore\n- virtual #45 asks for one in Limit\.in, line 3/); assert.equal(l.groups[0].threads.length, 5);
});
test('virtual threads of Java 21, without states: what keeps the others from starting, told from a loop by the processor time', () => {
  const inside = ['com.acme.Report.enter(Report.java:12)', RUN], spin = ['com.acme.Sums.go(Sums.java:5)', RUN];
  const l = look(taken([[30, inside], [31, spin], [32, []], [33, []], [34, ON_LOCK], [60, ['com.acme.Late.run(Late.java:1)', 'java.base/java.lang.Thread.run(Thread.java:1583)']]], (s) => [[30, 4], [31, 100 + s * 1000]])), text = findingsText(l);
  assert.deepEqual(kinds(l), ['start', 'lock', 'lock', 'busy']); assert.equal(l.virtual, 5, 'a usual thread that started in between is none of them'); assert.equal(l.stuck, 5);
  assert.match(text, /Two virtual threads can't start, because no thread is free to run them\n- These keep the threads that could:\n- virtual #30 waits for a lock in Report\.enter, line 12\n- virtual #31 runs in Sums\.go, line 5\n- Up to Java 23/);
  assert.match(text, /virtual #31 keeps one processor core fully busy/); assert.match(text, /From Java 25 on it does/);
  const moved = taken([[32, []]]); moved[2] = Object.assign(withVirtual(readDumps(usual(16))[0], json([[90, []]])), { at: 1e6 + 6000 }); assert.deepEqual(kinds(look(moved)), [], 'another one each time: they do start');
});
test('a usual thread that waits for what a virtual one holds; dumps without them; files that list them', () => {
  const t = usual(10).replace('"main" #1', '"worker" #5').replace('RUNNABLE\n\tat java.lang.Thread.sleep(java.base@21/Native Method)', 'WAITING (parking)\n\tat jdk.internal.misc.Unsafe.park(java.base@21/Native Method)\n\t- parking to wait for  <0x9> (a java.util.concurrent.locks.ReentrantLock$NonfairSync)\n\tat com.acme.A.b(A.java:3)');
  const j = json([[5, [], { name: 'worker', parkBlocker: { object: 'L@1', owner: '30' } }], [30, NAP, { virtual: true, state: 'TIMED_WAITING' }]]); assert.match(findingsText(look([withVirtual(readDumps(t)[0], j)])), /One thread waits for a lock that virtual #30 holds/);
  const none = look(readDumps(usual(10))); assert.equal(none.unlisted, true); assert.equal(none.virtual, 0);
  const saved = readDumps(`${usual(10)}\n${JSON.stringify(j, null, 1)}\n${usual(13)}\n${JSON.stringify(j)}`); assert.equal(saved.length, 2); assert.ok(saved.every((d) => d.listed && d.threads.some((x) => x.name === 'virtual #30')));
  const [alone] = readDumps(JSON.stringify(j, null, 2)); assert.equal(alone.at, Date.parse('2027-01-01T10:00:00.5Z')); assert.equal(look([alone]).virtual, 1);
  const [plain] = readDumps(`123\n2027-01-01T00:51:09.684Z\n25.0.5\n\n#3 "main" TIMED_WAITING 2027-01-01T00:51:09.685Z\n    at java.base/java.lang.Thread.sleep(Thread.java:540)\n\n#32 "" virtual\n${NAP.map((x) => `      ${x}`).join('\n')}\n\n#33 "" virtual\n`); assert.deepEqual(look([plain]).groups.map((g) => g.kind).sort(), ['sleep', 'start']);
  for (const x of ['{"threadDump": {', '{"threadDump": 1}', '{"threadDump": {"threadContainers": [null, {"threads": 2}]}}', '#1 "']) assert.ok(look(readDumps(x).length ? readDumps(x) : [{ at: 0, threads: [], cycles: [] }]));
});
test('odd input gives no threads and no error', () => { for (const x of ['', 'hello', '"a": 1', '"x" #1 prio=5', JSON.stringify({ a: 1 })]) look(readDumps(x).length ? readDumps(x) : [{ at: 0, threads: [], cycles: [], virtual: false }]); assert.equal(readDumps(`${FIRST}\n12:00 INFO something\n${SECOND}`).length, 2); assert.equal(readDumps(FIRST.replaceAll('\n', '\r\n'))[0].threads.length, readDumps(FIRST)[0].threads.length); });

// ---- the programs
test('jcmd\'s list: names, build tools apart, passwords left out', () => {
  const l = T.programs('12 com.acme.orders.OrdersApplication --db.password=hunter2 --port=1\r\n13 C:\\My Work\\orders-1.0.jar\r\n14 org.codehaus.plexus.classworlds.launcher.Launcher spring-boot:run\n15 jdk.jcmd/sun.tools.jcmd.JCmd -l\n16 org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.5\n17 -- process information unavailable\n');
  assert.deepEqual(l.map((x) => [x.pid, x.name, x.tool]), [[12, 'OrdersApplication', false], [13, 'orders-1.0.jar', false], [14, 'Launcher', true], [16, 'GradleDaemon', true]]); assert.doesNotMatch(l[0].main, /hunter2/);
});
test('asking jcmd: only programs it lists, the next JDK when one can\'t, and words when it fails', { skip: process.platform === 'win32' && 'the stand-in is a shell script' }, async () => {
  const jdk = (name, body) => { const f = path.join(dir, name, 'bin', 'jcmd'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `#!/bin/sh\necho "$JAVA_TOOL_OPTIONS $@" >> ${dir}/calls\nif [ "$1" = -l ]; then echo "4242 com.acme.App"; exit 0; fi\n${body}\n`, { mode: 0o755 }); return f; };
  const good = jdk('good', 'echo "4242:"; echo "Full thread dump X"'), bad = jdk('bad', 'echo "com.sun.tools.attach.AttachNotSupportedException: no" >&2; exit 1'); process.env.JAVA_TOOL_OPTIONS = '-agentlib:x';
  const found = await T.findJcmd([path.join(dir, 'good'), path.join(dir, 'none')], { env: { PATH: `.${path.delimiter}${path.join(dir, 'bad', 'bin')}` }, more: async () => [] }); assert.deepEqual(found, [good, bad]);
  assert.match((await T.dump({ pid: 4242, find: async () => [bad, good] })).text, /Full thread dump/);
  assert.equal((await T.threadDump('dump', { pid: 1, find: async () => [good] })).kind, 'gone'); assert.doesNotMatch(fs.readFileSync(`${dir}/calls`, 'utf8'), /^\S* 1 Thread|agentlib/m, 'a process that isn\'t listed is never asked');
  assert.match((await T.threadDump('dump', { pid: 4242, find: async () => [bad] })).error, /AttachNotSupported/);
  const none = await T.threadDump('list', { find: async () => [] }); assert.equal(none.kind, 'jdk'); delete process.env.JAVA_TOOL_OPTIONS;
  assert.equal((await T.threadDump('constructor')).ok, false);
});
test('the virtual threads: asked for only where there are any, and their file is deleted', { skip: process.platform === 'win32' && 'the stand-in is a shell script' }, async () => {
  const f = path.join(dir, 'virtual', 'jcmd'), tell = (usualLine, other) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `#!/bin/sh\ncase "$2$1" in -l) echo "4242 com.acme.App";; Thread.print*) printf 'Full thread dump X\\n${usualLine}\\n';; *) for to; do :; done; echo "$to" >> ${dir}/files; ${other};; esac\n`, { mode: 0o755 }); };
  const files = () => (fs.existsSync(`${dir}/files`) ? fs.readFileSync(`${dir}/files`, 'utf8').trim().split('\n') : []), ask = (virtual = true) => T.dump({ pid: 4242, virtual, find: async () => [f] }), many = JSON.stringify(json([[30, NAP], [31, NAP], [32, []]]));
  tell('"main" #1', 'exit 1'); assert.equal((await ask()).virtual, undefined); tell('"VirtualThread-unparker" #22', `echo '${many}' > "$to"; echo "Created $to"`); assert.equal((await ask(false)).virtual, undefined); assert.equal(files().length, 0);
  const { json: got } = (await ask()).virtual; assert.equal(got.stacks.length, 2); assert.deepEqual(JSON.parse(fullJson(got)), JSON.parse(many)); assert.equal(fs.existsSync(path.dirname(files()[0])), false);
  tell('   Carrying virtual thread #3', 'echo "4242:"; echo "Created $to"'); const far = await ask(); assert.match(far.text, /Full thread dump/); assert.match(far.virtual.error, /in a container/);
  tell('   Carrying virtual thread #3', 'echo no >&2; echo "{" > "$to"; exit 1'); assert.equal((await ask()).virtual.error, 'no'); assert.ok(files().every((x) => !fs.existsSync(path.dirname(x))));
});
test('a dump saved by PowerShell is read too', async () => { const f = path.join(dir, 'd.txt'); fs.writeFileSync(f, Buffer.from(`\uFEFF${FIRST}`, 'utf16le')); assert.equal(readDumps((await T.open({ path: f })).text).length, 1); });

// ---- the page
const page = () => hangPageHtml(), fresh = () => { Object.assign(DB, { projects: [], general: undefined, features: [], notes: [], todos: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); asked.length = 0; };
const chat = (on) => Object.assign(DB.settings.chat, { on, region: 'eu-west-1', model: 'claude-opus-5' });
const realTimeout = globalThis.setTimeout; before(() => { globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms === H.APART ? 0 : ms, ...a); }); after(() => { globalThis.setTimeout = realTimeout; });

test('from a task to what is stuck, and to its code; without a project too', async () => {
  fresh(); const src = path.join(dir, 'app', 'src', 'main', 'java', 'com', 'example', 'orders'); fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'StockService.java'), Array.from({ length: 20 }, (_, i) => (i === 3 ? 'String password = "hunter2";' : `// ${i + 1}`)).join('\n'));
  const p = general(), t = newTask({ name: 'orders-service', command: 'mvn spring-boot:run', cwd: path.join(dir, 'app') }); p.tasks.push(t); S.currentProject = null; S.tasks.id = t.id; assert.equal(currentPlace(), p);
  assert.match(hangButtonHtml(t, true), /Why does it hang\?/); assert.equal(hangButtonHtml(t, false), ''); assert.equal(hangButtonHtml({ command: 'npm start' }, true), '');
  programs = [{ pid: 7, main: 'Launcher', name: 'Launcher', tool: true, task: t.id }, { pid: 8, main: 'com.acme.<b>App', name: 'App', tool: false, task: t.id }, { pid: 9, main: 'x.jar', name: 'x.jar', tool: false, task: '' }];
  let n = 0; dumpOf = ({ pid }) => { assert.equal(pid, 8); return { ok: true, at: 1000 + 4000 * n, text: n++ ? SECOND : FIRST }; };
  await hangActions['hang-task']({}); assert.equal(n, 3); const html = page(); assert.match(html, /Why orders-service hangs/); assert.match(html, /9 threads stuck/); assert.match(html, /Looked 3 times within 8 seconds/); assert.match(html, /Deadlock/); assert.match(html, /once <button[^>]*>Claude chat is set up/);
  assert.match(html, /data-frame="com\.example\.orders\.StockService\.reserve\(StockService\.java:11\)"/); await hangActions['hang-frame']({ frame: 'com.example.orders.StockService.reserve(StockService.java:11)' }); assert.equal(S.file, path.join(src, 'StockService.java'));
  onHangInput({ id: 'hang-filter', value: 'reprice', selectionStart: 7 }); assert.match(page(), /<b>1<\/b><span>waits for a lock/); assert.doesNotMatch(page(), /<span>sleeps/);
  await hangActions['hang-save'](); assert.match(saved[0], /^threads-orders-service-.*\.txt$/); assert.equal(readDumps(saved[1]).length, 3);

  // Claude: nothing is sent by itself; what is left out stays out; only a place it was shown counts
  chat(true); assert.match(page(), /Have Claude explain it/); assert.ok(!asked.some(([op]) => op === 'job'));
  await hangActions['hang-sent'](); assert.match(page(), /StockService\.java/); assert.ok(!asked.some(([op]) => op === 'job')); await hangActions['hang-sent']();
  answer = { title: 'Two locks', text: '<i>x</i>', sure: 'likely', fix: 'Same order', other: '', check: '', place: { file: 'src/main/java/com/example/orders/StockService.java', line: 11 } };
  await hangActions['hang-explain'](); let q = asked.findLast(([op]) => op === 'job')[1]; assert.equal(q.job, 'hang'); assert.match(q.text, /<found>[\s\S]*Two threads wait[\s\S]*<stacks>[\s\S]*<file path="src\/main/); assert.doesNotMatch(q.text, /hunter2/);
  assert.match(page(), /Open StockService\.java, line 11/); assert.doesNotMatch(page(), /<i>x/);
  const { ai } = H.hangOf(p.id); onHangChange({ dataset: { hangPart: ai.parts.at(-1).key }, checked: false }); await hangActions['hang-explain-again'](); q = asked.findLast(([op]) => op === 'job')[1]; assert.doesNotMatch(q.text, /<file path/); assert.equal(ai.answer.place, null);
  assert.deepEqual(JOBS.hang.schema.required, Object.keys(JOBS.hang.schema.properties));

  // Two programs could be the task's
  programs.push({ pid: 10, main: 'Other', name: 'Other', tool: false, task: t.id }); await hangActions['hang-task']({}); assert.match(page(), /can&#39;t be told for sure|can't be told for sure/); assert.match(page(), /com\.acme\.&lt;b&gt;App/); assert.doesNotMatch(page(), /<b>Launcher/); hangActions['hang-tools'](); assert.match(page(), /<b>Launcher/);
  dumpOf = () => ({ ok: false, error: 'It is no longer running.' }); await hangActions['hang-pid']({ pid: '10' }); assert.match(page(), /It is no longer running\./); assert.match(page(), /Look again/);
});
test('through the Actuator with the project\'s sign-in, and a dump from a file', async () => {
  fresh(); const p = addProject('Shop'); S.currentProject = p.id; const place = currentPlace(), h = H.hangOf(place.id); await hangActions['open-hang'](); onHangInput({ id: 'hang-base', value: 'http://127.0.0.1:9/actuator/' });
  web = { ok: true, status: 200, body: JSON.stringify({ threads: [{ threadName: 'main', threadId: 1, threadState: 'RUNNABLE', stackTrace: [] }] }) }; await hangActions['hang-actuator'](); assert.equal(asked.find(([op]) => op === 'fetch')[1].url, 'http://127.0.0.1:9/actuator/threaddump'); assert.match(page(), /Nothing is stuck right now/); assert.match(page(), /Why 127\.0\.0\.1:9 hangs/);
  web = { ok: true, status: 404, body: '' }; await hangActions['hang-again'](); assert.match(page(), /is this endpoint exposed/);
  const f = path.join(dir, 'app.log'); fs.writeFileSync(f, `12:00 INFO up\n${FIRST}\n${SECOND}`);
  const real = window.electronAPI; window.electronAPI = new Proxy(real, { get: (t, k) => (k === 'pickFile' ? async () => f : t[k]) }); await hangActions['hang-file'](); window.electronAPI = real;
  assert.match(page(), /Why app\.log hangs/); assert.match(page(), /Looked 2 times within 4 seconds/); assert.doesNotMatch(page(), /Look again/); assert.equal(h.look.stuck, 9);
});
test('virtual threads on the page: counted, saved with the dump, and a word when they can\'t be listed', async () => {
  fresh(); S.currentProject = null; general(); programs = []; const asks = []; let s = 0, more = { json: { ...json([[30, 0, { name: '<i>x' }], [31, 1], [32, 1], [33, 1], [34, 1]]), stacks: [NAP, ON_LOCK] } };
  dumpOf = (a) => { asks.push(a.virtual); return { ok: true, at: 1000 + 3000 * s, text: usual(10 + 3 * s++), ...(a.virtual && { virtual: more }) }; };
  await hangActions['hang-pid']({ pid: '8' }); assert.match(page(), /It has 2 threads and 5 virtual threads, and goes on running/); assert.match(page(), /4 virtual threads want it in /); assert.match(page(), /&lt;i&gt;x/); assert.equal(page().match(/<pre/g).length, 2, 'the same stack is shown once'); assert.match(page(), /<pre class="jc-lines">&quot;4 virtual threads&quot;/); assert.doesNotMatch(page(), /aren't listed here/);
  await hangActions['hang-save'](); const back = readDumps(saved[1]); assert.equal(back.length, 3); assert.equal(look(back).virtual, 5);
  more = { error: 'Java wrote no file.' }; asks.length = 0; await hangActions['hang-again'](); assert.deepEqual(asks, [true, false, false], 'not asked again after it failed'); assert.match(page(), /aren't listed here, so one that is stuck can't be seen\. Java wrote no file\./);
});
