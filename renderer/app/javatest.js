// A saved request and its checks as a JUnit 5 test class that sends it with java.net.http (Java 11 or later; Jackson when a check reads
// the body). Credentials never get into the code: they are read from environment variables when the test runs, and variables of the
// app's environment become constants with their value now. Choosing and saving is actions/javatest.js.
import { VAR_SOURCE, parseDynamic, dynamicValue } from '../shared/dynvars.js';
import { isCredentialName, redactCredentials } from '../shared/redact.js';
import { AUTH_LABELS, secretKeys, signsWhileSending } from './auth.js';
import { buildRequest } from './http.js';
import { checksFor, isTaken, javaString } from './javachecks.js';
import { effectiveAuth, activeEnv } from './store.js';
import { relPath } from '../shared/paths.js';
import { cookieHeader } from '../shared/cookies.js';
import { tokenSource } from './tokens.js';

const VAR = () => new RegExp(VAR_SOURCE, 'g');
const words = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[^A-Za-z\d]+/).filter(Boolean);
const cap = (w) => w[0].toUpperCase() + w.slice(1);
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
// In a Java comment \u starts a character even there, and must be a whole one.
const comment = (s) => oneLine(s).replace(/\\/g, '\\\\');
// Environment variables that computers have already: a test would take their value instead of its own
const COMPUTERS = new Set('PATH HOME USER USERNAME USERDOMAIN USERPROFILE LOGNAME HOST HOSTNAME COMPUTERNAME PORT SHELL LANG LANGUAGE TERM TMP TEMP TMPDIR PWD OS TZ MAIL EDITOR DISPLAY'.split(' '));
const upper = (s) => { const n = words(s).join('_').toUpperCase() || 'VALUE'; return /^\d/.test(n) ? `V_${n}` : COMPUTERS.has(n) ? `API_${n}` : n; };

export function classNameFor(name) {
  const n = words(redactCredentials(String(name)).replace(/\{\{|\}\}/g, ' ')).map(cap).join('').slice(0, 60);
  return `${/^[A-Za-z]/.test(n) ? n : `Request${n}`}${/.Test$/.test(n) ? '' : 'Test'}`;
}
const IMPORTED = /^(Test|DisplayName|URI|HttpClient|HttpRequest|HttpResponse|JsonNode|ObjectMapper|JacksonException|JsonProcessingException|Duration|Instant|UUID|Path|Files|ByteArrayOutputStream|URLEncoder|StandardCharsets|Base64|List|Arrays|Objects|Locale|Pattern|Stream|StreamSupport|String|Object|Math|Double|System|Exception)$/;
export const isClassName = (s) => /^[A-Za-z_]\w*$/.test(s) && !isTaken(s) && !IMPORTED.test(s);
export const isPackage = (s) => s === '' || s.split('.').every((x) => /^[A-Za-z_]\w*$/.test(x) && !isTaken(x));

// What the project's build file says → { jackson: 2 | 3, java: number | 0 (not known) }
export function buildHints(text = '') {
  const java = /<(?:java\.version|maven\.compiler\.(?:release|source)|release)>\s*(?:1\.)?(\d+)|(?:sourceCompatibility|languageVersion)\D{0,60}?(?:1[._])?(\d+)/.exec(text);
  const boot = /spring-boot[\w-]*<\/artifactId>\s*<version>\s*(\d+)|org\.springframework\.boot['"]\)?\s*version\s*\(?['"](\d+)/.exec(text);
  return { jackson: /tools\.jackson/.test(text) || Number(boot?.[1] || boot?.[2]) >= 4 ? 3 : 2, java: Number(java?.[1] || java?.[2]) || 0 };
}
// The package and folder of the project's own tests, from the paths of some of them → { root: 'src/test/java', pkg }
export function testPlace(paths = []) {
  const found = paths.map((p) => /^((?:.*\/)?src\/(?:test|integrationTest|it)\/java)\/(?:(.*)\/)?[^/]+\.java$/.exec(p.replace(/\\/g, '/'))).filter(Boolean);
  if (!found.length) return { root: 'src/test/java', pkg: '' };
  const count = new Map(); for (const m of found) count.set(m[1], (count.get(m[1]) || 0) + 1);
  const root = [...count].sort((a, b) => b[1] - a[1])[0][0];
  // What their packages have in common
  const pkg = found.filter((m) => m[1] === root).map((m) => (m[2] || '').split('/')).reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); });
  return { root, pkg: pkg.filter(Boolean).join('.') };
}

// Values that stand in for variables while the request is built: digits, so they pass through JSON, URL encoding and headers unchanged.
let lastMark = 0;
const newMark = () => `90${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}${String(lastMark = (lastMark + 1) % 1e6).padStart(6, '0')}7`;

const DYNAMIC = {
  uuid: () => 'UUID.randomUUID().toString()',
  timestamp: (at) => `String.valueOf(${at}.getEpochSecond())`, timestampMs: (at) => `String.valueOf(${at}.toEpochMilli())`,
  isoNow: (at) => `${at}.toString()`, date: (at) => `${at}.toString().substring(0, 10)`,
};

// opts: { className, pkg, jackson: 2 | 3, java: version or 0, status: what the request answered last }
// → { code, env: [names of environment variables it needs], notes: [what isn't in it], checks: how many are in it }
export function javaTest(loc, { className, pkg = '', jackson = 2, java = 0, status = 0 } = {}) {
  const r = structuredClone(loc.r), { p } = loc, notes = [], imports = new Set(), needs = new Set();
  const env = activeEnv(p), rows = new Map((env?.vars || []).filter((v) => v.on && v.k).map((v) => [v.k, v]));
  const auth = { ...effectiveAuth(loc) };
  const literal = (v) => !VAR().test(v);
  const holdsSecret = (v) => redactCredentials(v) !== v || /\/\/[^/@\s]+:[^/@\s]+@/.test(v);

  // ---- what is secret. Variables marked so, named or valued like a credential, or standing where one belongs
  const secretVars = new Set([...rows.values()].filter((v) => v.secret || isCredentialName(v.k) || holdsSecret(String(v.v ?? ''))).map((v) => v.k));
  const own = new Map(); // credentials typed into the request: the name standing for each → its environment variable
  const envNames = new Set(['JSON', 'BOUNDARY']), envOf = (name) => { let n = upper(name), i = 2; while (envNames.has(n)) n = `${upper(name)}_${i++}`; envNames.add(n); return n; };
  const varEnv = new Map(), envFor = (name) => { if (!varEnv.has(name)) varEnv.set(name, envOf(name)); return varEnv.get(name); };
  const byValue = new Map(); // the same credential in two places is one environment variable
  const hide = (name, value) => {
    const v = String(value ?? ''); if (!v) return v;
    const used = [...v.matchAll(VAR())].map((m) => m[1]);
    if (used.length) for (const n of used) if (!n.startsWith('$')) secretVars.add(n);
    if (used.length && !v.replace(VAR(), '').replace(/^\s*(Bearer|Basic|Token|ApiKey|Digest)\b/i, '').trim()) return v;
    if (used.length && /^[\w-]+=\s*$/.test(v.replace(VAR(), ''))) return v; // a cookie: session={{id}}
    if (!byValue.has(v)) { const key = `aw.own.${own.size}`; own.set(key, envOf(name)); byValue.set(v, key); }
    return `{{${byValue.get(v)}}}`;
  };
  const known = [...[...rows.values()].filter((v) => secretVars.has(v.k)).map((v) => [String(v.v ?? ''), v.k]), ...secretKeys(auth).filter((k) => auth[k] && literal(auth[k])).map((k) => [auth[k], null])].filter(([v]) => v.length >= 6).sort((a, b) => b[0].length - a[0].length);
  // Credentials within a text: known ones, tokens, and values whose name says so
  const hideIn = (text) => {
    let s = String(text ?? '');
    if (!s) return s;
    for (const [v, k] of known) if (s.includes(v)) s = s.split(v).join(k ? `{{${k}}}` : hide('secret', v));
    return s
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, (m) => hide('privateKey', m))
      .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, (m) => hide('token', m))
      .replace(/\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi, (_m, a, b, v) => a + b + hide('token', v))
      .replace(/(\/\/[^/@\s:]+:)([^/@\s]+)(?=@)/g, (_m, a, v) => a + hide('password', v))
      .replace(/"((?:[^"\\]|\\.)*?)"(\s*:\s*)(?:"((?:[^"\\]|\\.)+)"|(-?\d[\d.eE+-]*|\{\{[^{}]+\}\}))/g, (m, k, sep, v, n) => (!isCredentialName(k) ? m : v !== undefined ? `"${k}"${sep}"${hide(k, v)}"` : `"${k}"${sep}${hide(k, n)}`))
      .replace(/<([\w:.-]+)>([^<>]+)<\/\1>/g, (m, k, v) => (isCredentialName(k) && v.trim() ? `<${k}>${hide(k, v)}</${k}>` : m))
      .replace(/([?&;]|^)([^=&#?\s"<{]+)=((?:\{\{[^{}]*\}\}|[^&#\s])+)/gm, (m, pre, k, v) => (isCredentialName(k) ? `${pre}${k}=${hide(k, v)}` : m));
  };
  const hideRow = (row, always = false) => { row.v = always || isCredentialName(row.k) ? withScheme(row.k, row.v) : hideIn(row.v); };
  function withScheme(name, value) { // "Bearer abc" keeps its first word
    const m = /^(\s*(?:Bearer|Basic|Token|ApiKey)\s+)(.+)$/is.exec(value || '');
    return m ? m[1] + hide(name === 'Authorization' ? 'token' : name, m[2]) : hide(name, value);
  }

  r.url = hideIn(r.url);
  for (const h of r.headers) hideRow(h);
  for (const f of r.body?.form || []) if (!f.file) hideRow(f);
  if (r.body) r.body.text = hideIn(r.body.text);
  if (r.graphql) { r.graphql.variables = hideIn(r.graphql.variables); r.graphql.query = hideIn(r.graphql.query); }

  // ---- signing in
  const headerRow = (k) => r.headers.find((h) => h.on && h.k.toLowerCase() === k.toLowerCase());
  const setHeader = (k, v) => { r.headers = r.headers.filter((h) => h.k.toLowerCase() !== k.toLowerCase()); r.headers.push({ k, v, on: true }); };
  const special = new Map(); // names standing for a Java expression
  if (auth.type === 'bearer' && auth.token) setHeader('Authorization', `Bearer ${hide('token', auth.token)}`);
  if (auth.type === 'token') { own.set('aw.source', envOf(tokenSource(auth.sourceId)?.name ? `${tokenSource(auth.sourceId).name} token` : 'token')); setHeader('Authorization', 'Bearer {{aw.source}}'); }
  if (auth.type === 'basic') { special.set('aw.basic', () => { needs.add('basic'); return `basic(${javaOf(marked(auth.user || ''))}, ${javaOf(marked(hide('password', auth.pass || '')))})`; }); setHeader('Authorization', '{{aw.basic}}'); }
  if (auth.type === 'apikey' && auth.name) {
    if (auth.in !== 'query') setHeader(auth.name, hide(auth.name, auth.token));
    else { special.set('aw.key', () => encoded(javaOf(marked(hide(auth.name, auth.token || ''))))); }
  }
  if (signsWhileSending(auth)) notes.push(`${AUTH_LABELS[auth.type]} sign-in, which needs a library in Java`);
  const finalAuth = auth.type === 'apikey' && auth.in === 'query' && auth.name ? { type: 'apikey', in: 'query', name: auth.name, token: '{{aw.key}}' } : { type: 'none' };

  // ---- building it with marks in place of the variables, then writing Java for each mark
  const marks = new Map(), byName = new Map();
  const markFor = (name, enc = false) => { const id = `${enc}|${name}`; if (!byName.has(id)) { const m = newMark(); byName.set(id, m); marks.set(m, { name, enc }); } return byName.get(id); };
  const marked = (text, enc = false) => String(text ?? '').replace(VAR(), (_m, name) => markFor(name, enc));
  if (r.body?.type === 'form') for (const f of r.body.form) { f.k = marked(f.k, true); f.v = marked(f.v, true); }
  const text = JSON.stringify([r, finalAuth]), names = new Set([...text.matchAll(VAR())].map((m) => m[1]));
  const wire = buildRequest({ ...loc, r: { ...r, auth: finalAuth }, p: { ...p, cookieJar: [] } }, { env: { vars: [], network: null }, vars: Object.fromEntries([...names].map((n) => [n, markFor(n)])) });

  const constants = new Map(), locals = new Map(), taken = new Set();
  const encoded = (j) => { needs.add('encode'); return `encode(${j})`; };
  const envVar = (n) => { needs.add('env'); return `env(${javaString(n)})`; };
  const used = new Set(); // environment variables that are really in the code
  const secretJava = (n) => { used.add(n); return envVar(n); };
  function javaFor(name) {
    if (special.has(name)) return special.get(name)();
    if (own.has(name)) return secretJava(own.get(name));
    if (name.startsWith('$') && !rows.has(name)) {
      if (!locals.has(name)) {
        const d = parseDynamic(name), value = dynamicValue(name);
        if (value === undefined) return javaString(`{{${name}}}`);
        const offset = d.offsetMs / 1000, at = `Instant.now()${offset ? `.${offset < 0 ? 'minus' : 'plus'}Seconds(${Math.abs(offset)}${Math.abs(offset) > 0x7fffffff ? 'L' : ''})` : ''}`;
        if (d.name === 'uuid') imports.add('java.util.UUID'); else if (DYNAMIC[d.name]) imports.add('java.time.Instant');
        const base = `sent${words(d.name).map(cap).join('')}`; let id = base, i = 2; while (taken.has(id)) id = `${base}${i++}`;
        taken.add(id); locals.set(name, { id, java: DYNAMIC[d.name]?.(at) || javaString(value) });
      }
      return locals.get(name).id;
    }
    const row = rows.get(name);
    if (secretVars.has(name) || !row) { if (!row) unknown.add(name); return secretJava(envFor(name)); }
    if (!constants.has(name)) constants.set(name, { id: envFor(name), value: String(row.v ?? '') });
    return constants.get(name).id;
  }
  const unknown = new Set();
  // Text with marks → [string | { name, enc }]
  const split = (s) => { const out = []; let last = 0; if (marks.size) for (const m of s.matchAll(new RegExp([...marks.keys()].join('|'), 'g'))) { if (m.index > last) out.push(s.slice(last, m.index)); out.push(marks.get(m[0])); last = m.index + m[0].length; } if (last < s.length) out.push(s.slice(last)); return out; };
  const piece = (x) => (typeof x === 'string' ? javaString(x) : x.enc ? encoded(javaFor(x.name)) : javaFor(x.name));
  function javaOf(s) { const list = split(s); return list.length ? list.map(piece).join(' + ') : '""'; }
  // An address: what java.net.URI refuses is encoded, as the app does when it sends
  const uriSafe = (s) => s.replace(/%(?![\da-f]{2})/gi, '%25').replace(/[^\w\-.~:/?#[\]@!$&'()*+,;=%]+/g, encodeURIComponent);
  function urlJava(s) {
    const list = split(s.replace(/#[^#]*$/, ''));
    return list.map((x, i) => {
      if (typeof x === 'string') return javaString(uriSafe(x));
      const v = rows.get(x.name)?.v, j = piece(x);
      return i && v !== undefined && uriSafe(String(v)) !== String(v) ? encoded(j) : j;
    }).join(' + ') || '""';
  }
  function bodyJava(s) {
    const list = split(s), lines = s.split('\n');
    const block = lines.length > 1 && !(java && java < 15) && !lines.filter((l) => l.trim()).every((l) => /^\s/.test(l));
    if (!block) return lines.length === 1 ? javaOf(s) : lines.map((l, i) => javaOf(i < lines.length - 1 ? `${l}\n` : l)).join('\n                    + ');
    const args = list.filter((x) => typeof x !== 'string').map(piece), format = args.length > 0;
    const esc = list.map((x) => (typeof x !== 'string' ? '%s' : (format ? x.replace(/%/g, '%%') : x).replace(/\\/g, '\\\\').replace(/"""/g, '\\"""').replace(/\r/g, '\\r').replace(/[^\n\x20-\x7e\t]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))).join('')
      .replace(/[ \t](?=\n|$)/g, (c) => (c === '\t' ? '\\t' : '\\s'));
    const pad = ' '.repeat(16);
    return `"""\n${esc.split('\n').map((l) => (l ? pad + l : l)).join('\n')}${/"$/.test(esc) ? '\\\n' + pad : ''}"""${format ? `.formatted(${args.join(', ')})` : ''}`;
  }

  // ---- the request
  const lines = [], headers = Object.entries(wire.headers);
  const multipart = !!wire.bodyParts?.length;
  lines.push(`.uri(URI.create(${urlJava(wire.url)}))`);
  for (const [k, v] of headers) {
    if (/^(connection|content-length|expect|host|upgrade|transfer-encoding)$/i.test(k)) { notes.push(`the header ${k}, which java.net.http sets itself`); continue; }
    if (/^accept-encoding$/i.test(k)) continue; // java.net.http doesn't unpack what comes back
    if (multipart && /^content-type$/i.test(k)) continue;
    lines.push(`.header(${javaOf(k)}, ${javaOf(v)})`);
  }
  const jar = !headerRow('Cookie') && p.cookieJar?.length ? cookieHeader(p.cookieJar, buildRequest(loc).url) : '';
  if (jar) { needs.add('env'); lines.push('// .header("Cookie", env("COOKIE")) // the app also sends its cookies for this site'); notes.push('the cookies the app has for this site (the code has a line for them)'); }
  if (wire.timeoutMs) { imports.add('java.time.Duration'); lines.push(`.timeout(Duration.ofSeconds(${wire.timeoutMs / 1000 % 1 ? Math.ceil(wire.timeoutMs / 1000) : wire.timeoutMs / 1000}))`); }
  let publisher = 'noBody()';
  const pathOf = (f) => { imports.add('java.nio.file.Path'); return `Path.of(${javaOf(relPath(p.codeFolder, f).replace(/\\/g, '/'))})`; };
  if (multipart) {
    needs.add('multipart'); lines.push('.header("Content-Type", "multipart/form-data; boundary=" + BOUNDARY)');
    publisher = `ofByteArrays(List.of(\n                    ${[...wire.bodyParts.map((x) => (x.file != null ? `file(${javaOf(x.name)}, ${pathOf(x.file)}, ${javaOf(x.contentType)})` : `part(${javaOf(x.name)}, ${javaOf(x.value ?? '')})`)), '("--" + BOUNDARY + "--\\r\\n").getBytes(StandardCharsets.UTF_8)'].join(',\n                    ')}))`;
  } else if (wire.bodyFile) publisher = `ofFile(${pathOf(wire.bodyFile)})`;
  else if (wire.body) publisher = `ofString(${bodyJava(wire.body)})`;
  lines.push(`.method(${javaString(wire.method)}, HttpRequest.BodyPublishers.${publisher})`);

  // ---- the checks
  const secretValues = known.map(([v]) => v), made = checksFor({ assertions: loc.r.assertions, scripts: [p.scripts?.post, loc.r.scripts?.post] }, { secrets: secretValues, jackson });
  for (const n of made.needs) needs.add(n);
  const checks = []; let count = 0;
  for (const g of made.groups) {
    if (g.lines) { if (g.title) checks.push(`// ${comment(g.title)}`); checks.push(...g.lines); count++; } else {
      checks.push(`// TODO Not turned into Java, because ${comment(g.why)}${g.title ? `: ${comment(g.title)}` : ''}`);
      notes.push(`${g.title ? `the check “${g.title}”` : 'a check'}, because ${g.why}`);
    }
  }
  if (!count) {
    const want = loc.r.snapshot?.status || status;
    needs.add(want ? 'assertEquals' : 'assertTrue');
    checks.push(want ? `assertEquals(${want}, response.statusCode()); // the status it had in the app` : 'assertTrue(response.statusCode() / 100 == 2, "status " + response.statusCode());');
  }
  if (loc.r.snapshot) notes.push('the comparison with the saved snapshot');
  if ([p.scripts?.pre, loc.r.scripts?.pre].some((x) => x?.trim())) notes.push('the script before sending');
  const net = env?.network || {};
  if (net.insecure || net.caFile || net.certFile || net.pfxFile || net.proxy) notes.push('the environment\'s certificate and proxy settings');
  if (unknown.size) notes.push(`a value for ${[...unknown].map((n) => `{{${n}}}`).join(', ')}, which the active environment doesn't have (the test reads it from an environment variable)`);

  // ---- helpers, only those in use
  if (needs.has('looseBody')) needs.add('body');
  const j3 = jackson === 3, textual = j3 ? 'isString' : 'isTextual', textOf = j3 ? 'stringValue' : 'textValue', helpers = [];
  const HELPERS = [
    ['env', [], ['assertNotNull'], `/** A credential, which isn't written down here: set it as an environment variable (or with -D) before running the test. */
    private static String env(String name) {
        String value = System.getProperty(name, System.getenv(name));
        assertNotNull(value, "Set the environment variable " + name + " to run this test");
        return value;
    }`],
    ['basic', ['java.nio.charset.StandardCharsets', 'java.util.Base64'], [], `private static String basic(String user, String password) {
        return "Basic " + Base64.getEncoder().encodeToString((user + ":" + password).getBytes(StandardCharsets.UTF_8));
    }`],
    ['encode', ['java.net.URLEncoder', 'java.nio.charset.StandardCharsets'], [], `private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }`],
    ['multipart', ['java.nio.charset.StandardCharsets', 'java.util.List', ...(multipart && wire.bodyParts.some((x) => x.file != null) ? ['java.io.ByteArrayOutputStream', 'java.nio.file.Files'] : [])], [], [multipart && wire.bodyParts.some((x) => x.file == null) && `private static byte[] part(String name, String value) {
        return ("--" + BOUNDARY + "\\r\\nContent-Disposition: form-data; name=\\"" + name + "\\"\\r\\n\\r\\n" + value + "\\r\\n").getBytes(StandardCharsets.UTF_8);
    }`, multipart && wire.bodyParts.some((x) => x.file != null) && `private static byte[] file(String name, Path path, String type) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(("--" + BOUNDARY + "\\r\\nContent-Disposition: form-data; name=\\"" + name + "\\"; filename=\\"" + path.getFileName()
                + "\\"\\r\\nContent-Type: " + type + "\\r\\n\\r\\n").getBytes(StandardCharsets.UTF_8));
        out.write(Files.readAllBytes(path));
        out.write("\\r\\n".getBytes(StandardCharsets.UTF_8));
        return out.toByteArray();
    }`].filter(Boolean).join('\n\n    ')],
    ['looseBody', [j3 ? 'tools.jackson.core.JacksonException' : 'com.fasterxml.jackson.core.JsonProcessingException'], [], `/** The body as JSON, or as one text when it isn't JSON. */
    private static JsonNode json(String text) {
        try {
            return JSON.readTree(text);
        } catch (${j3 ? 'JacksonException' : 'JsonProcessingException'} e) {
            return JSON.valueToTree(text);
        }
    }`],
    ['value', [], [], `/** A text, number or boolean of the body as a Java value, null for null, and anything else as it is. */
    private static Object value(JsonNode node) {
        if (node.${textual}()) return node.${textOf}();
        if (node.isBoolean()) return node.booleanValue();
        if (node.isNumber()) {
            double number = node.doubleValue();
            if (number == Math.rint(number) && Math.abs(number) < 1e15) return (long) number;
            return number;
        }
        return node.isNull() ? null : node.isMissingNode() ? "(not in the body)" : node;
    }`],
    ['number', [], [], `private static double number(JsonNode node) {
        return node.isNumber() ? node.doubleValue() : Double.NaN; // NaN fails every comparison
    }`],
    ['text', [], ['assertTrue'], `private static String text(JsonNode node) {
        assertTrue(node.${textual}(), () -> "expected a text, got " + node);
        return node.${textOf}();
    }`],
    ['length', [], ['assertTrue'], `private static int length(JsonNode node) {
        assertTrue(node.isArray() || node.${textual}(), () -> "expected a list or a text, got " + node);
        return node.isArray() ? node.size() : node.${textOf}().length();
    }`],
    ['stream', ['java.util.stream.Stream', 'java.util.stream.StreamSupport'], ['assertTrue'], `private static Stream<JsonNode> stream(JsonNode node) {
        assertTrue(node.isArray(), () -> "expected a list, got " + node);
        return StreamSupport.stream(node.spliterator(), false);
    }`],
    ['includes', ['java.util.Objects'], ['assertTrue'], `private static boolean includes(JsonNode node, Object part) {
        if (node.${textual}()) return node.${textOf}().contains(String.valueOf(part));
        assertTrue(node.isArray(), () -> "expected a list or a text, got " + node);
        for (JsonNode item : node) if (Objects.equals(value(item), part)) return true;
        return false;
    }`],
    ['truthy', [], [], `/** Whether JavaScript would take it as true: there, and not null, false, 0 or "". */
    private static boolean truthy(JsonNode node) {
        if (node.isMissingNode() || node.isNull()) return false;
        if (node.isBoolean()) return node.booleanValue();
        if (node.isNumber()) return node.doubleValue() != 0;
        return !node.${textual}() || !node.${textOf}().isEmpty();
    }`],
    ['filled', [], [], `private static boolean filled(String text) {
        return text != null && !text.isEmpty();
    }`],
  ];
  if (needs.has('includes')) needs.add('value');
  const asserts = new Set(['assertEquals', 'assertNotEquals', 'assertTrue', 'assertFalse'].filter((x) => needs.has(x)));
  for (const [name, imp, uses, code] of HELPERS) if (needs.has(name)) { imp.forEach((x) => imports.add(x)); uses.forEach((x) => asserts.add(x)); helpers.push(code); }
  for (const [need, what] of [['Arrays', 'java.util.Arrays'], ['Objects', 'java.util.Objects'], ['Pattern', 'java.util.regex.Pattern'], ['Locale', 'java.util.Locale']]) if (needs.has(need)) imports.add(what);
  for (const x of ['java.net.URI', 'java.net.http.HttpClient', 'java.net.http.HttpRequest', 'java.net.http.HttpResponse']) imports.add(x);
  if (needs.has('body')) for (const x of ['JsonNode', 'ObjectMapper']) imports.add(`${j3 ? 'tools' : 'com.fasterxml'}.jackson.databind.${x}`);
  imports.add('org.junit.jupiter.api.DisplayName').add('org.junit.jupiter.api.Test');

  // ---- the class
  const title = redactCredentials(oneLine(loc.r.name || `${wire.method} request`)), method = (() => { const m = words(title).map((w, i) => (i ? cap(w) : w.toLowerCase())).join('').slice(0, 60); return /^[a-z]/.test(m) && !isTaken(m) && !HELPERS.some(([h]) => h === m) && !['part', 'file', 'json'].includes(m) ? m : `sends${cap(m || 'request')}`; })();
  const fields = [...constants.values()].map((c) => `private static final String ${c.id} = setting(${javaString(c.id)}, ${javaString(c.value)});`);
  if (fields.length) helpers.unshift(`/** Another value can be given as an environment variable (or with -D), such as another server's address. */
    private static String setting(String name, String otherwise) {
        String value = System.getProperty(name, System.getenv(name));
        return value != null ? value : otherwise;
    }`);
  if (needs.has('multipart')) fields.push('private static final String BOUNDARY = "----api-test-boundary-7d1f";');
  if (needs.has('body')) fields.push('private static final ObjectMapper JSON = new ObjectMapper();');
  const order = [...imports].sort((a, b) => (a < b ? -1 : 1));
  const steps = [
    ...[...locals.values()].map((l) => `String ${l.id} = ${l.java};`), ...(locals.size ? [''] : []),
    'HttpClient client = HttpClient.newBuilder()', ...(env?.network?.http2 ? [] : ['        .version(HttpClient.Version.HTTP_1_1)']), `        .followRedirects(HttpClient.Redirect.${wire.redirect === 'manual' ? 'NEVER' : 'NORMAL'})`, '        .build();',
    'HttpRequest request = HttpRequest.newBuilder()', ...lines.map((l) => `        ${l}`), '        .build();', '',
    ...(needs.has('elapsedMs') ? ['long started = System.nanoTime();'] : []),
    'HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());',
    ...(needs.has('elapsedMs') ? ['long elapsedMs = (System.nanoTime() - started) / 1_000_000;'] : []),
    ...(needs.has('body') ? [`JsonNode body = ${needs.has('looseBody') ? 'json(response.body())' : 'JSON.readTree(response.body())'};`] : []), '',
    ...checks,
  ];
  // The lines inside a text block or a list have their place already
  const code = `${pkg ? `package ${pkg};\n\n` : ''}${[...asserts].sort().map((x) => `import static org.junit.jupiter.api.Assertions.${x};\n`).join('')}
${order.map((x) => `import ${x};\n`).join('')}
class ${className} {
${fields.map((f) => `    ${f}\n`).join('')}${fields.length ? '\n' : ''}    @Test
    @DisplayName(${javaString(title)})
    void ${method}() throws Exception {
${steps.map((s) => (s ? `        ${s}` : '')).join('\n')}
    }
${helpers.map((h) => `\n    ${h}\n`).join('')}}
`;
  return { code, env: [...used], notes: [...new Set(notes)], checks: count };
}
