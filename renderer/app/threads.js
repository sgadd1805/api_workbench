// "Why does it hang?": reads thread dumps of a Java program and says what is stuck in it. No DOM. Taking the dumps is main/threaddump.js, doing is
// actions/hang.js, drawing views/hang.js.
//
// Dump: { at: ms | 0, threads: [Thread], virtual: it runs virtual threads, which a dump doesn't list, cycles: [[thread name]] that Java itself calls a deadlock }
// Thread: { key, name, state, cpu: ms used | null, elapsed: ms | null, frames: [Frame], wait: { id, type } | null, owner: name | '', holds: [id], vm: one of Java's own without a stack }
// Frame: { cls, method, file, line, text }
// Look: { dumps: how many, seconds, total, stuck: how many threads, findings: [Finding], groups: [{ kind, frame, threads }], idle: [Thread], virtual, threads: those of the last dump }
//   Each thread there has { kind, app: the first Frame of the project's own code | null, short: its name shortened, held: it did the same in every dump }
// Finding: { kind, level: 'bad' | 'warn', label, title, lines: [[text | Frame]], names: [threads it is about] }

// ---- reading a dump
const HEAD = /^"(.*)"(?:\s+#\d+)?(?:\s+\[\d+\])?(?:\s+(?:daemon|prio=|os_prio=|cpu=|tid=|virtual))/;
const ms = (m) => (m ? Number(m[1]) * (m[2] === 's' ? 1000 : 1) : null);
function frameOf(text) {
  const m = /^(?:[\w.@+-]*\/)*([^\s(]+)\.([^.\s(]+)\(([^)]*)\)$/.exec(text); if (!m) return null;
  const at = /^(?:[^/)]*\/)?([^:]+?)(?::(\d+))?$/.exec(m[3]), file = at && /\.\w+$/.test(at[1]) ? at[1] : '';
  return { cls: m[1], method: m[2], file, line: file && at[2] ? +at[2] : 0, text };
}
function readThread(head, body) {
  const t = { key: /\btid=(\S+)/.exec(head)?.[1] || head, name: HEAD.exec(head)[1], state: '', cpu: ms(/\bcpu=([\d.]+)(ms|s)\b/.exec(head)), elapsed: ms(/\belapsed=([\d.]+)(ms|s)\b/.exec(head)), frames: [], wait: null, owner: '', holds: [], vm: false, virtual: false };
  let waitsIn = '';
  for (const raw of body) {
    const l = raw.trim(); let m;
    if ((m = /^java\.lang\.Thread\.State: (\w+)/.exec(l))) t.state = m[1];
    else if ((m = /^at (.+)$/.exec(l))) { const f = frameOf(m[1]); if (f) t.frames.push(f); }
    else if (/^Carrying virtual thread/.test(l)) t.virtual = true;
    else if ((m = /^- (waiting to lock|waiting to re-lock in wait\(\)|waiting on|parking to wait for)\s+<([^>]+)>(?: \(a (.+?)\))?/.exec(l))) { if (!t.wait) t.wait = { id: m[2], type: m[3] || '' }; if (m[1] === 'waiting on') waitsIn = m[2]; }
    else if ((m = /^- (?:locked |)<([^>]+)>/.exec(l)) && m[1] !== waitsIn) t.holds.push(m[1]); // Object.wait() gives its lock back while it waits
  }
  t.vm = !t.state && !t.frames.length;
  return t;
}
// Java's own words on a deadlock: "A": waiting to lock …, which is held by "B"
function cyclesIn(lines) {
  const out = []; let now = null, name = '';
  for (const l of lines) {
    if (/^Found (one|a total of \d+) Java-level deadlock/.test(l)) { now = l.startsWith('Found one') ? [] : null; if (now) out.push(now); continue; }
    if (/^Java stack information/.test(l)) now = null;
    if (!now) continue;
    const m = /^"(.*)":$/.exec(l), held = /which is held by "(.*)"/.exec(l);
    if (m) name = m[1]; else if (held && name) { now.push([name, held[1]]); name = ''; }
  }
  return out.filter((c) => c.length);
}
function readOne(text) {
  const lines = text.split(/\r?\n/), threads = [], end = lines.findIndex((l) => /^Found one Java-level deadlock/.test(l)), cycles = end < 0 ? [] : cyclesIn(lines.slice(end));
  let head = '', body = [];
  const flush = () => { if (head) threads.push(readThread(head, body)); head = ''; body = []; };
  for (const l of end < 0 ? lines : lines.slice(0, end)) { if (HEAD.test(l)) { flush(); head = l; } else if (head) { if (/^\S/.test(l)) flush(); else body.push(l); } }
  flush();
  const at = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/m.exec(text.slice(0, 200));
  for (const c of cycles) for (const [a, b] of c) { const t = threads.find((x) => x.name === a); if (t) t.owner ||= b; }
  return { at: at ? Date.parse(`${at[1]}T${at[2]}`) || 0 : 0, threads, cycles: cycles.map((c) => c.map(([a]) => a)), virtual: threads.some((t) => t.virtual || t.name === 'VirtualThread-unparker') };
}
// text: what jstack or jcmd printed, or a log that holds several, one after another → [Dump]
export function readDumps(text) {
  const from = [...text.matchAll(/^(?:\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\r?\n)?Full thread dump /gm)].map((m) => m.index);
  const parts = from.length ? from.map((at, i) => text.slice(at, from[i + 1])) : [text];
  return parts.map(readOne).filter((d) => d.threads.length);
}
// What Spring Boot's /actuator/threaddump answers → Dump
export function readActuator(json, at = 0) {
  if (!Array.isArray(json?.threads)) return null;
  const id = (x) => (x ? `${x.className}@${x.identityHashCode}` : '');
  const threads = json.threads.map((t) => {
    const frames = (t.stackTrace || []).map((f) => { const own = f.nativeMethod ? 'Native Method' : f.fileName ? `${f.fileName}${f.lineNumber > 0 ? `:${f.lineNumber}` : ''}` : 'Unknown Source'; return { cls: String(f.className), method: String(f.methodName), file: !f.nativeMethod && /\.\w+$/.test(f.fileName || '') ? f.fileName : '', line: f.lineNumber > 0 ? f.lineNumber : 0, text: `${f.className}.${f.methodName}(${own})` }; });
    const name = String(t.threadName);
    return { key: `${t.threadId}`, name, state: String(t.threadState || ''), cpu: null, elapsed: null, frames, wait: t.lockInfo ? { id: id(t.lockInfo), type: String(t.lockInfo.className || '') } : null, owner: t.lockOwnerId > 0 ? String(t.lockOwnerName || '') : '', holds: [...(t.lockedMonitors || []), ...(t.lockedSynchronizers || [])].map(id), vm: false };
  });
  return { at, threads, cycles: [], virtual: threads.some((t) => t.name === 'VirtualThread-unparker') };
}

// ---- what a thread does
const LIBRARY = /^(java|javax|jakarta|jdk|sun|com\.sun|kotlin|kotlinx|scala|groovy|clojure|org\.(springframework|apache|hibernate|postgresql|eclipse|jboss|codehaus|slf4j|aspectj|quartz|h2|hsqldb|mariadb|mongodb|flywaydb|jooq|mybatis|xerial|redisson|glassfish|thymeleaf|junit|mockito|opentest4j|ehcache|wildfly|xnio|reactivestreams|elasticsearch|opensearch|infinispan|graalvm|bouncycastle|yaml|json|gradle)|io\.(netty|undertow|micrometer|lettuce|grpc|projectreactor|reactivex|vertx|micronaut|quarkus|smallrye|opentelemetry|swagger|jsonwebtoken|github\.resilience4j|kubernetes|confluent|r2dbc|sentry)|reactor|rx|com\.(zaxxer|mysql|microsoft|fasterxml|google|rabbitmq|mchange|amazonaws|ibm|datastax|github\.(benmanes|jknack)|netflix|squareup|jcraft|ctc|lmax|hazelcast|intellij|newrelic|datadog|dynatrace|appdynamics)|software\.amazon|ch\.qos|net\.(bytebuddy|sf|ttddyy|logstash|javacrumbs)|redis\.clients|okhttp3|okio|retrofit2|feign|graphql|liquibase|lombok|oracle|datadog|co\.elastic)\./;
const MADE = /\$\$|\$Proxy\d*\b|\$HibernateProxy|\$Lambda|^LambdaForm|\.\$/;
export const ownFrame = (t, packages = []) => t.frames.find((f) => !MADE.test(`${f.cls}.${f.method}`) && (packages.length ? packages.some((p) => f.cls === p || f.cls.startsWith(/[.$]$/.test(p) ? p : `${p}.`)) : !LIBRARY.test(f.cls))) || null;
const at = (re) => (t) => t.frames.find((f) => re.test(`${f.cls}.${f.method}`));
const DB_POOL = at(/^(com\.zaxxer\.hikari\.pool\.HikariPool\.getConnection|org\.apache\.tomcat\.jdbc\.pool\.ConnectionPool\.borrowConnection|org\.apache\.(?:commons|tomcat)\.dbcp\.(?:dbcp2\.)?PoolingDataSource\.getConnection|com\.mchange\.v2\.resourcepool\.BasicResourcePool\.awaitAvailable|oracle\.ucp\..*\.borrowConnection\w*|io\.agroal\.pool\.ConnectionPool\.\w*[aA]cquire\w*)$/);
const HTTP_POOL = at(/^org\.apache\.(http|hc)\..*(leaseConnection|getPoolEntryBlocking)$|^okhttp3\..*ConnectionPool\.\w*wait/);
const PARKED = at(/^(jdk\.internal\.misc\.Unsafe|sun\.misc\.Unsafe)\.park$|^java\.lang\.Object\.wait0?$/);
const JDBC = [['Postgres', /^org\.postgresql\./], ['MySQL', /^com\.mysql\./], ['MariaDB', /^org\.mariadb\./], ['Oracle', /^oracle\.(jdbc|net)\./], ['SQL Server', /^com\.microsoft\.sqlserver\./], ['DB2', /^com\.ibm\.db2\./], ['H2', /^org\.h2\./]];
const PEERS = [...JDBC, ['Redis', /^(redis\.clients|io\.lettuce|org\.redisson)\./], ['MongoDB', /^com\.mongodb\./], ['Kafka', /^org\.apache\.kafka\./], ['RabbitMQ', /^com\.rabbitmq\./], ['a web service', /^(java\.net\.http|jdk\.internal\.net\.http|sun\.net\.www\.protocol\.http|org\.apache\.(http|hc)|okhttp3|software\.amazon\.awssdk\.http|org\.eclipse\.jetty\.client|reactor\.netty\.http)\./], ['a mail server', /^(com\.sun|org\.eclipse\.angus)\.mail\./], ['an LDAP server', /^com\.sun\.jndi\.ldap\./]];
const peerOf = (t, list = PEERS) => list.find(([, re]) => t.frames.some((f) => re.test(f.cls)))?.[0] || '';
const READS = at(/^(java\.net\.SocketInputStream\.(socketRead0?|read)|java\.net\.Socket\$SocketInputStream\.read|sun\.nio\.ch\.(NioSocketImpl\.(park|implRead|read|connect)|SocketDispatcher\.read\w*|SocketChannelImpl\.(read|connect))|java\.net\.PlainSocketImpl\.socketConnect|java\.net\.\w*SocketImpl\.connect0?|sun\.nio\.ch\.Net\.connect0?|java\.net\.Inet\w*AddressImpl\.lookupAllHostAddr)$/);
const HTTP_CALL = at(/^jdk\.internal\.net\.http\.HttpClientImpl\.send$|^okhttp3\.internal\.connection\.RealCall\.execute$|^reactor\.core\.publisher\.Blocking\w+\.blockingGet$/);
const IDLE = at(/^(java\.util\.concurrent\.(ThreadPoolExecutor\.getTask|ForkJoinPool\.(awaitWork|deactivate)|DelayQueue\.take|ScheduledThreadPoolExecutor\$DelayedWorkQueue\.(take|poll))|java\.util\.TimerThread\.mainLoop|java\.lang\.ref\.(ReferenceQueue\.remove\w*|Reference\.waitForReferencePendingList)|org\.apache\.tomcat\.util\.net\.(NioEndpoint\$Poller|Acceptor|Nio2Endpoint\$\w*Acceptor)\.run|org\.apache\.catalina\.core\.StandardServer\.await|org\.springframework\.boot\..*\.await|sun\.nio\.ch\.\w*(Selector\w*\.(select|doSelect|lockAndDoSelect)|ServerSocketChannelImpl\.(accept|implAccept)|NioSocketImpl\.accept)|java\.net\.ServerSocket\.\w*[aA]ccept|io\.netty\..*EventLoop\.(run|select|epollWait)|org\.eclipse\.jetty\.util\.thread\.(QueuedThreadPool\.idleJobPoll|QueuedThreadPool\$Runner\.idleJobPoll|ReservedThreadExecutor\$ReservedThread\.reservedWait)|org\.jboss\.threads\.EnhancedQueueExecutor\$PoolThreadNode\.waitForTask|sun\.misc\.Signal\w*|java\.util\.concurrent\.(LinkedBlockingQueue|LinkedBlockingDeque|ArrayBlockingQueue|PriorityBlockingQueue|LinkedTransferQueue)\.(take|takeFirst))$/);
const SLEEPS = at(/^java\.lang\.Thread\.sleep\w*$/);
const RESULT = at(/^java\.util\.concurrent\.(FutureTask\.get|CompletableFuture\.(get|join|waitingGet|timedGet)|CountDownLatch\.await|CyclicBarrier\.\w+|Semaphore\.\w*acquire\w*|ForkJoinTask\.(get|join|invoke\w*)|ExecutorCompletionService\.take)$|^java\.lang\.Thread\.join$/);
const WORKS = at(/^(java\.util\.concurrent\.(ThreadPoolExecutor\.runWorker|ForkJoinTask\.doExec)|(javax|jakarta)\.servlet\.http\.HttpServlet\.service|org\.eclipse\.jetty\.util\.thread\.\w+(\$Runner)?\.runJob|org\.jboss\.threads\..*\.(run|doRunTask)|org\.springframework\.transaction\.interceptor\.\w+\.invoke)$/);
const OURS = at(/^sun\.management\.ThreadImpl\.dumpThreads0$/); // the request for this dump
const SYNC = /ReentrantLock\$|ReentrantReadWriteLock\$|StampedLock/;
const TX = at(/^org\.springframework\.(transaction\.interceptor\.TransactionAspectSupport\.invokeWithinTransaction|transaction\.support\.TransactionTemplate\.execute|jdbc\.core\.JdbcTemplate\.execute)$/);
const NESTED = at(/AbstractPlatformTransactionManager\.handleExistingTransaction$/);
const GC = /^(GC Thread|G1 |ParGC|PS |CMS |Gang worker|Concurrent Mark|Z(Worker|Director|Driver|Gen)|XWorker|Shenandoah|VM Thread)/;
export const KINDS = { lock: 'waits for a lock', pool: 'waits for a connection', answer: 'waits for an answer', result: 'waits for another thread', sleep: 'sleeps', run: 'runs', wait: 'waits', idle: 'idle' };
function kindOf(t) {
  if (!t.frames.length || t.virtual || OURS(t)) return 'idle';
  if (PARKED(t) || SLEEPS(t)) { if (DB_POOL(t) || HTTP_POOL(t)) return 'pool'; }
  if (t.state === 'BLOCKED' || t.owner || (t.wait && SYNC.test(t.wait.type) && PARKED(t))) return 'lock';
  if (HTTP_CALL(t)) return 'answer';
  if (IDLE(t)) return 'idle';
  if (READS(t)) return t.app || WORKS(t) ? 'answer' : 'idle'; // a client that listens for what may come
  if (SLEEPS(t)) return t.app ? 'sleep' : 'idle';
  if (RESULT(t)) return t.app || WORKS(t) ? 'result' : 'idle';
  if (t.state === 'RUNNABLE') return t.app || !/^(java|jdk|sun)\./.test(t.frames.at(-1).cls) || WORKS(t) ? 'run' : 'idle';
  return t.app ? 'wait' : 'idle';
}

// ---- what is stuck
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const many = (n, what, more = `${what}s`) => `${WORDS[n] || n} ${n === 1 ? what : more}`;
const list = (names, most = 6) => { const l = names.slice(0, most), rest = names.length - l.length; if (rest) return `${l.join(', ')} and ${rest} more`; return l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] || ''; };
const REQUESTS = /^(https?-.*-exec-)\d+$|^(XNIO-\d+ task-)\d+$|^(executor-thread-)\d+$|^(qtp\d+-)\d+/;
const poolName = (name) => { const m = REQUESTS.exec(name); return m ? m.slice(1).find(Boolean) : ''; };
const seen = (f) => `${f.cls}.${f.method}`;
const stackOf = (t) => t.frames.map((f) => f.text).join('\n');
// What it is doing, as the end of a sentence: [text | Frame]
function doing(t) {
  const where = t.app ? [' in ', t.app] : t.frames[0] ? [' in ', t.frames[0]] : [];
  const what = { lock: t.owner ? `waits for a lock that ${t.owner} holds` : 'waits for a lock', pool: DB_POOL(t) ? 'waits for a database connection' : 'waits for a connection', answer: `waits for ${peerOf(t) || 'another computer'} to answer`, result: 'waits for what another thread does', sleep: 'sleeps', run: 'runs', wait: 'waits', idle: 'waits for work' }[t.kind];
  return [what, ...where];
}
// Threads that do the same, the most first → [{ kind, frame, threads }]
function together(threads) {
  const by = new Map();
  for (const t of threads) { const f = t.app || t.frames[0], k = `${t.kind} ${t.peer} ${f ? `${seen(f)}:${f.line}` : ''}`; if (!by.has(k)) by.set(k, { kind: t.kind, frame: f, threads: [] }); by.get(k).threads.push(t); }
  return [...by.values()].sort((a, b) => b.threads.length - a.threads.length);
}
const doingAll = (threads) => together(threads).slice(0, 4).map(({ threads: l }) => { const [what, ...where] = doing(l[0]); return [`${list(l.map((t) => t.short))} ${l.length > 1 ? what.replace(/^waits/, 'wait').replace(/^runs/, 'run').replace(/^sleeps/, 'sleep') : what}`, ...where]; });

// dumps of one program, a few seconds apart, the oldest first; packages: the project's own, when it says so
export function look(dumps, { packages = [] } = {}) {
  const all = dumps.map((d) => {
    const threads = d.threads.filter((t) => !t.vm).map((t) => ({ ...t })), count = new Map(), by = new Map(), holder = new Map();
    for (const t of threads) { by.set(t.name, t); for (const id of t.holds) holder.set(id, t); }
    for (const t of threads) {
      const named = by.get(t.owner), h = t.wait && holder.get(t.wait.id); t.by = named && named !== t ? named : h && h !== t && (t.state === 'BLOCKED' || PARKED(t)) ? h : null; t.owner = t.by?.name || t.owner;
      t.app = ownFrame(t, packages); t.kind = kindOf(t); t.peer = t.kind === 'answer' ? peerOf(t) : ''; t.short = t.name;
    }
    // Of a server's threads the end of the name says which, as long as no other busy one ends the same.
    const end = (t) => (t.kind !== 'idle' && REQUESTS.test(t.name) && /[a-z]+-\d+$/i.exec(t.name)?.[0]) || t.name;
    for (const t of threads) count.set(end(t), (count.get(end(t)) || 0) + 1);
    for (const t of threads) if (count.get(end(t)) === 1) t.short = end(t);
    for (const t of threads) if (t.by) t.owner = t.by.short;
    return { ...d, threads, keys: new Map(threads.map((t) => [t.key, t])) };
  });
  const last = all.at(-1), first = all[0], n = all.length, { threads } = last;
  for (const t of threads) {
    const past = all.slice(0, -1).map((d) => d.keys.get(t.key)), was = first.keys.get(t.key), spent = was && t.cpu != null && was.cpu != null ? t.cpu - was.cpu : null, passed = was && t.elapsed != null && was.elapsed != null ? t.elapsed - was.elapsed : 0;
    t.busy = n > 1 && spent != null && passed > 500 ? spent / passed : null;
    // A thread that waits all the time uses no processor; one that is seen in the same place by chance does.
    t.held = past.every((p) => p && p.kind === t.kind && (t.kind === 'run' ? !!t.app && p.app && seen(p.app) === seen(t.app) : stackOf(p) === stackOf(t))) && (t.kind === 'run' || n < 2 || spent == null || spent < 20);
  }
  const findings = [], stuck = new Set(), told = new Set(), add = (kind, level, label, title, lines, about) => { findings.push({ kind, level, label, title, lines, names: about.map((t) => t.name) }); };
  const still = (t) => t.held && t.kind !== 'idle';

  // Round and round: threads that wait for each other
  const circles = [], known = new Set();
  for (const t of threads) {
    const path = []; for (let x = t; x && !known.has(x); x = x.by) { const i = path.indexOf(x); if (i >= 0) { circles.push(path.slice(i)); break; } path.push(x); }
    for (const x of path) known.add(x);
  }
  for (const names of last.cycles) { const l = names.map((x) => threads.find((t) => t.name === x)).filter(Boolean); if (l.length > 1 && !circles.some((c) => c.some((t) => l.includes(t)))) circles.push(l); }
  const inCircle = new Set(circles.flat());
  for (const c of circles) {
    for (const t of c) stuck.add(t);
    const behind = threads.filter((t) => { for (let x = t.by, i = 0; x && i < 50 && !inCircle.has(t); x = x.by, i++) if (c.includes(x)) return true; return false; }); for (const t of behind) { stuck.add(t); told.add(t); }
    add('deadlock', 'bad', 'Deadlock', `${many(c.length, 'thread')} wait for each other and will never go on`, [...c.slice(0, 8).map((t) => [`${t.name} is in `, t.app || t.frames[0], ` and waits for a lock that ${t.by?.short || t.owner || 'another one'} holds`]), ...(behind.length ? [[`${list(behind.map((t) => t.short))} ${behind.length > 1 ? 'wait' : 'waits'} behind them`]] : [])], [...c, ...behind]);
  }
  // Every connection is taken
  const waiting = threads.filter((t) => t.kind === 'pool' && t.held);
  for (const [db, what] of [[true, 'a database connection'], [false, 'a connection to a web service']]) {
    const w = waiting.filter((t) => !!DB_POOL(t) === db); if (!w.length) continue;
    const use = threads.filter((t) => t.kind !== 'pool' && t.kind !== 'idle' && (db ? peerOf(t, JDBC) || TX(t) : READS(t) && peerOf(t) === 'a web service')), own = db ? w.filter((t) => NESTED(t)) : [];
    for (const t of w) { stuck.add(t); told.add(t); } for (const t of use) if (still(t)) { if (t.kind === 'answer') told.add(t); if (t.kind !== 'sleep' && t.kind !== 'run') stuck.add(t); }
    add('pool', 'bad', 'Pool is empty', `${many(w.length, 'thread')} ${w.length > 1 ? 'wait' : 'waits'} for ${what}, and all are in use`, [...together(w).slice(0, 3).map(({ frame, threads: l }) => [`${list(l.map((t) => t.short))} ${l.length > 1 ? 'ask' : 'asks'} for one in `, frame]),
      ...(own.length ? [[`${list(own.map((t) => t.short))} already ${own.length > 1 ? 'have' : 'has'} one, and ${own.length > 1 ? 'need' : 'needs'} a second for a new transaction inside the first`]] : []),
      ...(use.length ? [[`${use.length > 1 ? 'These threads use' : 'This thread uses'} one now:`], ...doingAll(use)] : own.length ? [] : [['No thread that uses one can be seen. Connections may have been taken and not given back']])], [...w, ...use]);
  }
  // One lock, and who waits for it
  const locks = new Map(); for (const t of threads) if (t.kind === 'lock' && t.held && !inCircle.has(t) && !told.has(t)) { const k = t.by ? `t ${t.by.key}` : `l ${t.wait?.id}`; if (!locks.has(k)) locks.set(k, []); locks.get(k).push(t); }
  for (const w of [...locks.values()].sort((a, b) => b.length - a.length)) {
    for (const t of w) stuck.add(t); const h = w[0].by, [what, ...where] = h ? doing(h) : [];
    add('lock', w.length > 3 ? 'bad' : 'warn', 'Lock', `${many(w.length, 'thread')} ${w.length > 1 ? 'wait' : 'waits'} for a lock${h ? ` that ${h.short} holds` : ''}`, [...together(w).slice(0, 3).map(({ frame, threads: l }) => [`${list(l.map((t) => t.short))} ${l.length > 1 ? 'want' : 'wants'} it in `, frame]),
      h ? [`${h.short} ${what}`, ...where, h.kind === 'lock' ? '' : ' and keeps the lock meanwhile'].filter(Boolean) : ['The dump doesn\'t say which thread holds it']], [...w, ...(h ? [h] : [])]);
  }
  // Something else is slow
  const slow = threads.filter((t) => t.kind === 'answer' && t.held && t.app && !told.has(t)), to = new Map(); for (const t of slow) { stuck.add(t); if (!to.has(t.peer)) to.set(t.peer, []); to.get(t.peer).push(t); }
  for (const [peer, w] of to) add('answer', 'warn', 'No answer', `${many(w.length, 'thread')} ${w.length > 1 ? 'wait' : 'waits'} for ${peer || 'another computer'} to answer`, together(w).slice(0, 4).map(({ frame, threads: l }) => [`${list(l.map((t) => t.short))} ${l.length > 1 ? 'ask' : 'asks'} it in `, frame]), w);
  const results = threads.filter((t) => t.kind === 'result' && t.held && t.app && WORKS(t)); for (const t of results) stuck.add(t);
  if (results.length) add('result', 'warn', 'Waiting', `${many(results.length, 'thread')} ${results.length > 1 ? 'wait' : 'waits'} for work that another thread does`, [...together(results).slice(0, 4).map(({ frame, threads: l }) => [`${list(l.map((t) => t.short))} ${l.length > 1 ? 'wait' : 'waits'} in `, frame]), ['When that work needs a free thread of the same pool, it may never start']], results);
  // The processor
  const busy = threads.filter((t) => t.kind === 'run' && t.busy >= 0.7 && t.held).sort((a, b) => b.busy - a.busy); for (const t of busy) stuck.add(t);
  for (const t of busy.slice(0, 5)) add('busy', 'warn', 'Busy', `${t.short} keeps one processor core ${t.busy >= 0.9 ? 'fully busy' : `${Math.round(t.busy * 100)}% busy`}`, [[`${n === 2 ? 'Both' : `All ${WORDS[n]?.toLowerCase() || n}`} times it was in `, t.app, '. This may be a loop that doesn\'t end']], [t]);
  // Java 8 and Actuator don't say how much processor time a thread used: running at one place in the program's own code tells the same, less surely.
  const maybe = n > 1 ? threads.filter((t) => t.kind === 'run' && t.busy == null && t.held && t.app?.line && t.app === t.frames[0]) : []; for (const t of maybe) stuck.add(t);
  for (const t of maybe.slice(0, 5)) add('busy', 'warn', 'Busy', `${t.short} is probably in a loop that doesn't end`, [[`It ran in `, t.app, ` ${n === 2 ? 'both' : `all ${WORDS[n]?.toLowerCase() || n}`} times. How busy it keeps the processor isn't known here`]], [t]);
  const gc = (d) => d.threads.filter((t) => t.vm && GC.test(t.name) && t.cpu != null), was = new Map(gc(dumps[0]).map((t) => [t.key, t.cpu])), passed = gc(dumps.at(-1)).reduce((m, t) => { const b = dumps[0].threads.find((x) => x.key === t.key); return Math.max(m, b ? t.elapsed - b.elapsed : 0); }, 0);
  const cleaning = n > 1 && passed > 500 ? gc(dumps.at(-1)).reduce((m, t) => m + (was.has(t.key) ? t.cpu - was.get(t.key) : 0), 0) / passed : 0;
  if (cleaning >= 0.5) add('memory', 'bad', 'Memory', 'Java is busy freeing memory, so little else gets done', [[`That kept ${cleaning.toFixed(1)} processor cores busy. The memory it may use is probably almost full: look for a leak, or raise -Xmx`]], []);
  // No thread is left for new requests
  const pools = new Map(); for (const t of threads) { const p = poolName(t.name); if (p) { if (!pools.has(p)) pools.set(p, []); pools.get(p).push(t); } }
  for (const [name, l] of pools) if (l.length > 1 && l.every(still)) add('requests', 'bad', 'Requests', `None of the ${l.length} threads that answer requests is free`, [[`They are named ${name}1, ${name}2 and so on. If the service may not start more, every new request waits${name.startsWith('http') ? ' (server.tomcat.threads.max, 200 unless it is set)' : ''}`]], []);

  const ORDER = ['deadlock', 'memory', 'pool', 'requests', 'lock', 'answer', 'result', 'busy']; findings.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const idle = threads.filter((t) => t.kind === 'idle');
  return { dumps: n, seconds: Math.max(0, Math.round((last.at - first.at) / 1000)), total: threads.length, stuck: stuck.size, findings, threads, groups: together(threads.filter((t) => t.kind !== 'idle')), idle, virtual: dumps.some((d) => d.virtual) };
}

// ---- in words
export const shortClass = (f) => f.cls.split('.').pop().replace(/\$\d*/g, '.').replace(/\.$/, '');
export const frameText = (f) => `${shortClass(f)}.${f.method.replace(/^lambda\$(\w+)\$\d+$/, '$1')}${f.line ? `, line ${f.line}` : ''}`;
export const lineText = (parts) => parts.map((x) => (typeof x === 'string' ? x : x ? frameText(x) : 'its code')).join('');
export const findingsText = (l) => l.findings.map((f) => `${f.label}: ${f.title}\n${f.lines.map((x) => `- ${lineText(x)}`).join('\n')}`).join('\n\n') || 'Nothing was found to be stuck.';
export const shownStack = (t, most = 200) => [`"${t.name}" ${t.state}`, ...t.frames.slice(0, most).map((f) => `  at ${f.text}`), ...(t.frames.length > most ? [`  … ${t.frames.length - most} more`] : [])].join('\n');
