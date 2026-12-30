'use strict';
// Log scan: the errors in a log grouped by cause, for a live log (main/logs.js) or a recorded run (main/runs.js).
//
// What counts: an ERROR or FATAL entry, any entry with a stack trace, and entries matching the project's log watch patterns.
// What groups them: the exception that caused it (the last "Caused by") and the first stack frame of the project's own
// code. Without a stack trace: the logger and the message, with ids, times and numbers taken out.
//
// Options (renderer/app/logscan.js scanOptions): { patterns: [{ label, source, flags }], idPattern: a regular expression
//   whose first group that matched (or whole match) is a record's id, packages: [prefix of the project's own packages] }
const LIMITS = { groups: 200, tracked: 5000, ids: 100, variants: 5, example: 80, line: 4000 }; // tracked: groups counted; line: characters of a line that are looked at

// Frames that are never the project's own code, when it doesn't say which packages are.
const LIBRARY = /^(java|javax|jakarta|jdk|sun|com\.sun|kotlin|kotlinx|scala|groovy|org\.(codehaus|springframework|hibernate|apache|eclipse|postgresql|slf4j|junit|mockito|jboss|aspectj|jooq|flywaydb|quartz|glassfish|mybatis)|com\.(zaxxer|fasterxml|mysql|microsoft\.sqlserver|google\.common|github\.benmanes)|ch\.qos|oracle|io\.(netty|micrometer|grpc|lettuce|vertx|opentelemetry|github\.resilience4j)|reactor|feign|okhttp3|okio|net\.(sf\.cglib|bytebuddy)|redis\.clients|software\.amazon)\./;
const GENERATED = /\$\$|\$Proxy\d*\b|\$HibernateProxy/;
const HEADER = /^(\s*)(Caused by:\s+)?(?:Exception in thread "[^"]*"\s+|Uncaught\s+)?((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)(?::\s*(.*)|\s*)$/;
const THROWN = /(Exception|Error|Throwable|Failure|Fault)$/;
const FRAME = /^\s*at\s+(?:async\s+)?([^()\s][^()]*)\(([^()]*)\)/;
const STAMP = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?/;
const LEVELS = /\b(?:FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/;

const LEVEL = /\b(FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/;
// Lines that continue the previous entry: an exception header right after a log line
// ("java.lang.IllegalStateException: boom"), stack frames, "Caused by", "... 12 more", indented lines.
const CONTINUATION = /^(\s+at\s|\s*Caused by:|\s*\.\.\. \d+ more|\s*Suppressed:|\t|\s{4,}\S|[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*)*\.[\w$]*(Exception|Error|Throwable)\b)/;
// What a line of a log is, after the one before it → { text, level, cont: it continues that one }
function lineOf(prev, text, stream = '') {
  const cont = !!prev && CONTINUATION.test(text);
  return { text, level: cont ? prev.level : (LEVEL.exec(text)?.[1].replace('WARNING', 'WARN') || (stream === 'stderr' ? 'STDERR' : '')), cont };
}

const plain = (s) => String(s)
  .replace(new RegExp(STAMP, 'g'), '<time>')
  .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '<id>')
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
  .replace(/\b(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{8,}\b/gi, '<id>')
  .replace(/\d+(?:[.,:]\d+)*/g, '<n>').trim();

// "2026-01-02 10:00:00 ERROR 71 --- [main] c.e.Orders : No stock" → { logger: 'c.e.Orders', message: 'No stock' }
function splitLine(text) {
  const m = LEVELS.exec(text), rest = m ? text.slice(m.index + m[0].length).replace(/^\]/, '') : text;
  const p = /^\s*(?:\d+\s+)?(?:---\s+)?(?:\[[^\]]*\]\s*)*([A-Za-z_$][\w$]*(?:\.[\w$\[\]/]+)+)\s*(?:\[[^\]]*\]\s*)*(?::|-)\s+(.*)$/.exec(rest);
  return p ? { logger: p[1], message: p[2] } : { logger: '', message: rest.replace(/^[\s:-]+/, '') || text };
}

// A log written as one JSON object per line: its message, logger and stack trace.
function fromJson(text) {
  if (!/^\s*\{.*\}\s*$/.test(text)) return null;
  let o; try { o = JSON.parse(text); } catch { return null; }
  const str = (...keys) => keys.map((k) => o[k]).find((v) => typeof v === 'string') || '';
  return { logger: str('logger_name', 'logger', 'loggerName'), message: str('message', 'msg') || text, stack: str('stack_trace', 'stackTrace', 'stack', 'exception').split(/\r?\n/).filter(Boolean) };
}

// The stack trace's exceptions, outermost first: [{ type, message, frames: [{ name, at }] }]
function exceptions(lines) {
  const out = []; let skipping = false;
  for (const text of lines) {
    if (/^\s+Suppressed:/.test(text)) { skipping = true; continue; } // a side effect of closing things, with causes of its own
    const h = HEADER.exec(text);
    if (h && (h[2] || (!h[1] && THROWN.test(h[3])))) {
      if (skipping && h[1]) continue;
      skipping = false; out.push({ type: h[3], message: h[4] || '', frames: [] }); continue;
    }
    const f = !skipping && FRAME.exec(text);
    if (f && out.length) out.at(-1).frames.push({ name: f[1].trim().replace(/^[^\s(]*\//, '').replace(/lambda\$([^$.]+)\$\d+/, '$1'), at: f[2] });
  }
  return out;
}

function ownFrame(list, packages) {
  const own = (f) => (packages.length ? packages.some((p) => f.name.startsWith(p)) : !LIBRARY.test(f.name) && !/^node:|node_modules|^native$/.test(f.at)) && !GENERATED.test(f.name);
  for (const x of list.slice().reverse()) { const f = x.frames.find(own); if (f) return f; }
  return null;
}

// The project's record id pattern, or null without one
function idPatternFrom(idPattern) {
  if (!idPattern) return null;
  try { return new RegExp(idPattern, 'g'); } catch (err) { throw new Error(`The record id pattern isn't a valid regular expression: ${err.message}`); }
}
// The ids in a text: each match's first group that took part, or the whole match
const idsIn = (text, re) => [...text.matchAll(re)].map((m) => m.slice(1).find((x) => x !== undefined) ?? m[0]).filter(Boolean);

// The date and time a log line starts with (at most two words before it, e.g. a pod and a level), or a JSON line's own;
// '' without one. A date later in the line is part of the message.
function stampOf(text) {
  if (/^\s*\{/.test(text)) {
    let o; try { o = JSON.parse(text); } catch { return ''; }
    const v = ['@timestamp', 'timestamp', 'time', 'ts', 'datetime'].map((k) => o?.[k]).find((x) => x !== undefined);
    return typeof v === 'number' && v > 1e11 && v < 1e14 ? new Date(v).toISOString() : STAMP.exec(String(v ?? ''))?.[0] || '';
  }
  const m = STAMP.exec(text);
  return m && /^\s*(?:\S+\s+){0,2}\S?$/.test(text.slice(0, Math.min(m.index, 300))) && m.index < 300 ? m[0] : '';
}

function compile({ patterns = [], idPattern = '', packages = [] } = {}) {
  const ids = idPatternFrom(idPattern);
  const tests = patterns.flatMap(({ label, source, flags }) => { try { return [[label, new RegExp(source, flags)]]; } catch { return []; } });
  return { ids, tests, packages: packages.map((p) => (/[.$]$/.test(p) ? p : `${p}.`)) };
}

// → { add(entry) (→ whether it counts), result() }; an entry is a log line with the lines that continue it: [{ at, level, text }]
function scanner(options) {
  const { ids, tests, packages } = compile(options), groups = new Map();
  let entries = 0, matched = 0, untracked = 0;

  function add(whole) {
    entries++;
    const entry = whole.map((l) => (l.text.length > LIMITS.line && !/^\s*\{/.test(l.text) ? { ...l, text: l.text.slice(0, LIMITS.line) } : l));
    const [first] = entry, json = fromJson(first.text), said = json || splitLine(first.text);
    const found = exceptions(json ? [json.message, ...json.stack] : [said.message, ...entry.slice(1).map((l) => l.text)]);
    const failed = /^(ERROR|FATAL)$/.test(first.level);
    const rule = failed || found.length ? '' : tests.find(([, re]) => re.test(first.text))?.[0];
    if (!failed && !found.length && rule === undefined) return false;
    matched++;
    const cause = found.at(-1), frame = ownFrame(found, packages);
    const message = (cause ? cause.message : said.message).slice(0, LIMITS.line), where = frame ? frame.name : said.logger;
    const key = JSON.stringify(cause && frame ? [cause.type, where] : [cause?.type || '', where, plain(message)]);
    let g = groups.get(key);
    if (!g) {
      if (groups.size >= LIMITS.tracked) { untracked++; return true; }
      g = { type: cause?.type || '', where, source: frame?.at || '', level: first.level, rule: rule || '', count: 0, first: null, last: null, messages: new Set(), ids: new Set(),
        example: json && json.stack.length ? [json.message, ...json.stack] : entry.map((l) => l.text) };
      g.more = Math.max(0, g.example.length - LIMITS.example); g.example = g.example.slice(0, LIMITS.example);
      groups.set(key, g);
    }
    g.count++;
    g.last = { at: first.at, stamp: stampOf(first.text) }; g.first ||= g.last;
    if (g.messages.size < LIMITS.variants) g.messages.add(plain(message).slice(0, 500));
    if (ids) for (const { text } of entry) for (const id of idsIn(text, ids)) g.ids.add(id);
    return true;
  }

  function result() {
    const all = [...groups.values()].sort((a, b) => b.count - a.count);
    return { entries, matched, untracked, total: all.length,
      groups: all.slice(0, LIMITS.groups).map((g) => ({ ...g, messages: [...g.messages], ids: [...g.ids].slice(0, LIMITS.ids), idCount: g.ids.size })) };
  }
  return { add, result };
}

// Calls fn with each entry of some lines.
function entriesOf(lines, fn) {
  let entry = null;
  for (const l of lines) { if (l.cont && entry) entry.push(l); else { if (entry) fn(entry); entry = [l]; } }
  if (entry) fn(entry);
}
function scanLines(lines, options) { const scan = scanner(options); entriesOf(lines, scan.add); return scan.result(); }

module.exports = { lineOf, CONTINUATION, scanner, scanLines, entriesOf, idPatternFrom, idsIn, stampOf, LIMITS };
