'use strict';
// Which values in db.json are secrets — redacted from History, left out of exports, and sealed on disk as
// { $secret: <ciphertext> } when encryption is on (main/vault.js; main/storage.js seals on save and opens on
// load). encrypt / decrypt are passed in, so this is testable.
//
// Secrets: auth.token / auth.pass, and auth.user for AWS, the access key ID (requests, folders, projects), project.cookies, env.network.passphrase,
// environment variables marked { secret: true }, database passwords (project.databases), the proxy for AWS
// (project.aws.proxy), secrets for Local AWS (project.localAws.items), the client secret of a browser sign-in (tokenSources[].oauth), and the MCP server's token
// (settings.mcp.token).

const isSealed = (v) => v && typeof v === 'object' && typeof v.$secret === 'string';

function walk(db, fn) {
  const auth = (a) => { if (a) { fn(a, 'token'); fn(a, 'pass'); if (a.type === 'aws') fn(a, 'user'); } };
  if (db.settings?.mcp) fn(db.settings.mcp, 'token'); // the MCP server's bearer token
  for (const t of db.tokenSources || []) if (t.oauth) fn(t.oauth, 'clientSecret');
  for (const p of [...(db.projects || []), ...(db.general ? [db.general] : [])]) {
    auth(p.auth); fn(p, 'cookies');
    for (const f of p.folders || []) { auth(f.auth); for (const r of f.requests || []) auth(r.auth); }
    for (const r of p.requests || []) auth(r.auth);
    for (const e of p.envs || []) {
      if (e.network) fn(e.network, 'passphrase');
      for (const v of e.vars || []) if (v.secret) fn(v, 'v');
    }
    for (const d of p.databases || []) fn(d, 'password');
    for (const c of p.cookieJar || []) fn(c, 'value'); // project.cookies: those from before cookies had a site
    if (p.aws) fn(p.aws, 'proxy'); // its address can hold a password
    for (const x of p.localAws?.items || []) if (x.kind === 'secret' || x.secure) fn(x, 'value');
  }
}

// Seals every secret in place: a non-empty value becomes { $secret: encrypt(value) }. → number sealed
function sealSecrets(db, encrypt) {
  let n = 0;
  walk(db, (obj, key) => { if (typeof obj[key] === 'string' && obj[key]) { obj[key] = { $secret: encrypt(obj[key]) }; n++; } });
  return n;
}

// Opens sealed values in place. A value that can't be decrypted (sealed on another computer or for another
// user account) becomes ''. → number that couldn't be opened
function openSecrets(db, decrypt) {
  let failed = 0;
  walk(db, (obj, key) => { if (isSealed(obj[key])) { try { obj[key] = decrypt(obj[key].$secret); } catch { obj[key] = ''; failed++; } } });
  return failed;
}

// Header values that are credentials; redacted in history.json.
const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'api-key', 'x-auth-token', 'x-csrf-token', 'x-amz-security-token']);
const REDACTED = '•••• (redacted)';
// also: more header names, such as the one an API key is sent in.
function redactHeaders(headers, also = []) {
  if (!headers) return headers;
  const names = new Set([...SENSITIVE_HEADERS, ...also.map((k) => k.toLowerCase())]);
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, names.has(k.toLowerCase()) ? REDACTED : v]));
}

// The same, with an asynchronous encrypt / decrypt (main/vault.js uses safeStorage's async API).
async function sealSecretsAsync(db, encrypt) {
  const jobs = [];
  walk(db, (obj, key) => { if (typeof obj[key] === 'string' && obj[key]) jobs.push(encrypt(obj[key]).then((c) => { obj[key] = { $secret: c }; })); });
  await Promise.all(jobs);
  return jobs.length;
}
async function openSecretsAsync(db, decrypt) {
  let failed = 0;
  const jobs = [];
  walk(db, (obj, key) => { if (isSealed(obj[key])) jobs.push(decrypt(obj[key].$secret).then((v) => { obj[key] = v; }, () => { obj[key] = ''; failed++; })); });
  await Promise.all(jobs);
  return failed;
}

// One value: sealed when `encrypt` is given and the value isn't empty. → Promise<string | { $secret }>
const sealValue = async (v, encrypt) => (encrypt && typeof v === 'string' && v ? { $secret: await encrypt(v) } : v);
// One value, opened. → Promise<{ value, failed }>
async function openValue(v, decrypt) {
  if (!isSealed(v)) return { value: v ?? '', failed: false };
  try { return { value: await decrypt(v.$secret), failed: false }; } catch { return { value: '', failed: true }; }
}

const hasSealed = (db) => JSON.stringify(db ?? null).includes('"$secret"');

// Every secret value saved in db.json (see walk), with cookie jars split into their values. → [string]
function secretValues(db) {
  const out = [];
  walk(db || {}, (obj, key) => {
    const v = obj[key];
    if (typeof v !== 'string' || !v) return;
    out.push(v);
    if (key === 'cookies') for (const part of v.split(';')) { const i = part.indexOf('='); if (i > 0) out.push(part.slice(i + 1).trim()); }
  });
  return out;
}

// ---- Free-text redaction (Claude prompts): bodies, log lines, page HTML, anything not a header map.

const HIDDEN = '[REDACTED]';
// A field name that holds a credential: key / sig, password / passwd / passphrase, secret, api key, access /
// private / encryption / signing / master / account / subscription key, credential(s), or ending in token / pass / pwd / otp / cookie / session id / signature / authorization.
// Matched on the name lower-cased with '-' and '_' removed, so client_secret, X-Api-Key and csrfToken all match.
const SECRET_NAME = /(^(key|sig)$|password|passwd|passphrase|secret|apikey|(access|private|encryption|signing|master|account|subscription)\.?key|credential|(token|pass|pwd|otp|cookie|sessionid|sid|signature|authorization)s?$)/;
const isSecretName = (name) => SECRET_NAME.test(String(name).toLowerCase().replace(/[-_ ]/g, ''));
const NAME = '[A-Za-z_][\\w.-]*', QUOTED = '(?:"(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\'|`[^`]*`)';

// Values that look like credentials whatever field they are in.
const SECRET_SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, // JWT
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/g, // Stripe / OpenAI / Anthropic style keys
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abprs])[-_][A-Za-z0-9_-]{10,}/g, // GitHub / GitLab / Slack
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
];

// Replaces the value after each secret-named field `field` finds (named groups: name, and q for a quote).
// Scanning field by field, rather than one replace over name + value, means a harmless field's value isn't
// consumed: in `URL: https://x/?token=abc`, token is still reached. `value(m)` matches the value at the
// start of the rest of the text, and hide(v, m) gives its replacement.
function redactFields(s, field, value, hide) {
  let out = '', last = 0, m;
  field.lastIndex = 0;
  while ((m = field.exec(s))) {
    const end = m.index + m[0].length;
    const v = isSecretName(m.groups.name) && value(m).exec(s.slice(end));
    if (!v || v[0].includes('[REDACTED')) continue; // already removed
    out += s.slice(last, end) + hide(v, m);
    last = field.lastIndex = end + v[0].length;
  }
  return out + s.slice(last);
}
const JSON_FIELD = new RegExp(`(?<q>\\\\?["'])(?<name>[A-Za-z_][\\w. -]*)\\k<q>\\s*:\\s*`, 'g');
const JSON_VALUE = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,{}[\]\s][^,}\]\s]*)/;
const ESCAPED_JSON_VALUE = /^\\"(?:(?!\\").)*\\"/; // inside a JSON string: {\"password\":\"x\"}
const INLINE_FIELD = new RegExp(`(?<![\\w.-])-{0,2}(?<name>${NAME})(?:\\s*(?:[=!]==?|:=|=>|=)\\s*|:\\s*)`, 'g');
const INLINE_VALUE = /^(["']?)((?:Bearer|Basic|Digest|Token)\s+)?(?!\{|\[(?!REDACTED)|(?:null|undefined|true|false)\b|(?:Bearer|Basic|Digest|Token)\s+\{\{[\w .-]{1,100}\}\}(?=[\s"',&]|$))([^\s&;,"'<>)}\]\\]+)\1/i; // the auth scheme is kept
// Quoted text with spaces in it, or in pieces: "a b" + "c"
const LITERALS = new RegExp(`^${QUOTED}(?:\\s*\\+\\s*${QUOTED})*`);
const INLINE = { exec(t) { const q = LITERALS.exec(t), v = INLINE_VALUE.exec(t); return q && q[0].length > (v?.[0].length || 0) ? q : v; } };

// A value that is only a variable, {{name}}, holds no secret: it stays, after a scheme too.
const VARIABLE = /^(\\?["'`])?(?:(?:Bearer|Basic|Digest|Token)\s+)?\{\{[\w .-]{1,100}\}\}\1$/i, isVariable = (v) => VARIABLE.test(v.trim());
// Every quoted text in some code, hidden; its quotes and lines stay.
const hideQuoted = (s) => s.replace(new RegExp(QUOTED, 'g'), (q) => (isVariable(q) ? q : q[0] + q.slice(1, -1).split('\n').map((l) => l && HIDDEN).join('\n') + q[0]));

// An object or a list under a secret name, { … } or [ … ]: every value in it is hidden and the names stay. One that isn't closed goes to the end.
const OPENED = new RegExp(`(?:(["'])(?<quoted>[A-Za-z_][\\w. -]*)\\1\\s*|(?<![\\w.-])(?<name>${NAME})\\s*)(?::=|=>|=|:)\\s*(?=[{[])`, 'g');
const PART = new RegExp(`(\\\\?["'][\\w. $-]+\\\\?["']\\s*:)|(${QUOTED}|\\\\"(?:(?!\\\\").)*\\\\")|([\\w$.-]+\\s*[:=](?![/:]))|([{}[\\],:;=\\s()])|([^{}[\\],;\\s()"'\`]+|["'\`])`, 'g');
const ONLY_VARIABLE = /^\{\{[\w .-]{1,100}\}\}(?=[\s,;&<)"']|$)/, AFTER_GROUP = /[^\s,;:&<>(){}[\]"'`]*/y;
function redactGroups(s) {
  let out = '', last = 0, m;
  OPENED.lastIndex = 0;
  while ((m = OPENED.exec(s))) {
    if (!isSecretName(m.groups.quoted ?? m.groups.name)) continue;
    let depth = 0, part, at = OPENED.lastIndex, json = !!m.groups.quoted; out += s.slice(last, at);
    const variable = ONLY_VARIABLE.exec(s.slice(at, at + 200)); if (variable) { out += variable[0]; last = OPENED.lastIndex = at + variable[0].length; continue; }
    for (PART.lastIndex = at; (part = PART.exec(s));) {
      const [all, key, quoted, name, mark] = part; at = PART.lastIndex;
      if (key || name) { out += all; json = !!key; }
      else if (quoted) out += quoted.length > 2 ? (isVariable(quoted) ? quoted : quoted[0] === '\\' ? `\\"${HIDDEN}\\"` : hideQuoted(quoted)) : quoted;
      else if (mark) { out += mark; if (/[{[]/.test(mark)) depth++; else if (/[}\]]/.test(mark) && !--depth) break; } else out += /^(null|true|false)$/.test(all) ? all : json ? `"${HIDDEN}"` : HIDDEN;
    }
    AFTER_GROUP.lastIndex = at; const [rest] = AFTER_GROUP.exec(s); if (rest) { out += HIDDEN; at += rest.length; } // {a}b
    last = OPENED.lastIndex = at;
  }
  return out + s.slice(last);
}

// XML: <password>x</password>, and the value of an element whose name, key or id says it is a secret: <property name="db.password" value="x"/>.
function redactXml(s) {
  const lines = (v) => v.split('\n').map((l) => l.replace(/\S(?:.*\S)?/, HIDDEN)).join('\n');
  s = s.replace(/<([A-Za-z_][\w:.-]*)((?:\s[^<>]*)?)>([^<>]+)(?=<\/\1\s*>)/g, (all, name, attrs, v) => (isSecretName(name.replace(/^.*:/, '')) && v.trim() && !isVariable(v) ? `<${name}${attrs}>${lines(v)}` : all));
  return s.replace(/(<[A-Za-z][^<>]{0,2000}\s(?:name|key|id)\s*=\s*["'])([^"'<>]{1,300})(["'][^<>]{0,4000}>)(\s*<value>)?([^<>]*)/g, (all, start, name, end, inner = '', v) => {
    if (!isSecretName(name)) return all;
    const hide = (t) => t.replace(/(\s(?:default)?value\s*=\s*)(["'])[^"']+\2/i, `$1$2${HIDDEN}$2`);
    return hide(start) + name + hide(end) + inner + (/\/>$/.test(end) || /^<input/i.test(start) ? v : lines(v));
  });
}

// A secret's name given as a value, and what it holds beside it: { "name": "DB_PASSWORD", "value": "x" }, - name: DB_PASSWORD / value: x.
const LABEL = '["\']?\\b(?:name|key|id)["\']?\\s{0,20}[:=]\\s{0,20}["\']?', HOLDS = '["\']?\\b(?:value|default|defaultValue)["\']?[^\\S\\n]{0,20}[:=][^\\S\\n]{0,20}', HELD = `(?:${QUOTED}|[^\\s,{}"'<>]+)`;
const NAME_FIRST = new RegExp(`(${LABEL})([A-Za-z_][\\w. -]*)(["']?\\s{0,40},?\\s{0,40}${HOLDS})(${HELD})`, 'gi');
const VALUE_FIRST = new RegExp(`(${HOLDS})(${HELD})(\\s{0,40},?\\s{0,40}${LABEL})([A-Za-z_][\\w.-]*)`, 'gi');
const hideHeld = (v) => (/^["'`]/.test(v) ? hideQuoted(v) : HIDDEN);

// Code and commands, where no : or = comes between the name and the value.
const CODE = [
  // setPassword("x"), new PasswordCredentials("me", "x")
  [new RegExp(`(?<![\\w.-])(\\.?${NAME})(\\(\\s*)(${QUOTED}(?:\\s*,\\s*${QUOTED})*)`, 'g'), 1, (m) => m[1] + m[2] + hideQuoted(m[3])],
  // put("password", "x"), getenv("DB_PASSWORD") || "x", config['password'] = 'x', "password" => "x"
  [new RegExp(`(["'\`])([A-Za-z_][\\w. -]*)(\\1\\s*(?:,|=>|\\]\\s*=|[)\\]]\\s*(?:\\|\\||\\?\\?))\\s*)(${QUOTED})(?!\\s*:)`, 'g'), 2, (m) => m[1] + m[2] + m[3] + hideQuoted(m[4])],
  // process.env.DB_PASSWORD || 'x'
  [new RegExp(`(?<![\\w.-])(\\.?${NAME})(\\s*(?:\\|\\||\\?\\?)\\s*)(${QUOTED})`, 'g'), 1, (m) => m[1] + m[2] + hideQuoted(m[3])],
  // variable "db_password" { default = "x" }
  [new RegExp(`(")([A-Za-z_][\\w.-]*)("\\s*\\{[^{}]*?\\bdefault\\s*=\\s*)(${QUOTED})`, 'g'), 2, (m) => m[1] + m[2] + m[3] + hideQuoted(m[4])],
  // --password x, ENV DB_PASSWORD x
  [new RegExp(`((?:^|\\s)(?:--?|ENV[^\\S\\n]+))(${NAME})([^\\S\\n]+)(${QUOTED}|[^\\s=-]\\S*)`, 'g'), 2, (m) => m[1] + m[2] + m[3] + hideHeld(m[4])],
  // spring.datasource.password x, as a whole line of a .properties file; password x in .netrc
  [new RegExp(`(^[^\\S\\n]*)([A-Za-z_]\\w*[._-][\\w.-]*)([^\\S\\n]+)([^\\s:={(]\\S*)(?=[^\\S\\n]*$)`, 'gm'), 2, (m) => m[1] + m[2] + m[3] + HIDDEN],
  [/(\blogin\s+\S+\s+)(password)(\s+)(\S+)/g, 2, (m) => m[1] + m[2] + m[3] + HIDDEN],
  // SQL: PASSWORD 'x', IDENTIFIED BY 'x'
  [/(\b(?:PASSWORD|IDENTIFIED\s+BY)\s+)('(?:[^'\n]|'')*'|"[^"\n]*")/gi, 0, (m) => m[1] + hideQuoted(m[2])],
  // curl -u me:x, jdbc:oracle:thin:me/x@host, _auth=x (.npmrc)
  [/(\s(?:-u|--user)[\s=]+["']?[^\s:"']+:)([^\s"']+)/g, 0, (m) => m[1] + HIDDEN],
  [/(\bjdbc:oracle:\w{1,20}:[^\s/@"']{1,100}\/)([^\s@"']{1,300})(?=@)/gi, 0, (m) => m[1] + HIDDEN],
  // sshpass -p x, mysql -px, redis-cli -a x
  [/(\bsshpass\s+-p\s*|\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]{0,300}?\s-p(?=\S)|\bredis-cli\b[^\n|;&]{0,300}?\s-a\s+)("[^"\n]*"|'[^'\n]*'|[^\s"']+)/g, 0, (m) => m[1] + hideHeld(m[2])],
  [/((?:^|[\s:])_auth\s*=\s*)(\S+)/gm, 0, (m) => m[1] + HIDDEN],
];
const INSERT = /(\bINSERT\s+INTO\s+[^\s(]+\s*\()([^()]*)(\)\s*VALUES\s*)(\([^()]*\)(?:\s*,\s*\([^()]*\))*)/gi;
function redactCode(s) {
  for (const [re, name, hide] of CODE) s = s.replace(re, (...m) => (!name || isSecretName(m[name]) ? hide(m) : m[0]));
  return s.replace(INSERT, (all, start, columns, between, rows) => (columns.split(',').some((c) => isSecretName(c.trim().replace(/^["'`[]|["'`\]]$/g, ''))) ? start + columns + between + hideQuoted(rows) : all));
}

// YAML and .properties: what goes on below a secret-named key. That is every line indented further than the key, the items of a list at its
// own place, and the line after one that ends in \. The number of lines stays.
const KEY = new RegExp(`^([^\\S\\n]*(?:-[^\\S\\n]+)*)["']?(${NAME})["']?[^\\S\\n]*([:=])(?=\\s|$|=?[^\\s:=])[^\\S\\n]*(.*)$`);
function redactBlocks(s) {
  let deeper = -1, list = false, goesOn = false; // deeper: the place of the key whose lines these are
  return s.split('\n').map((l) => {
    if (!l.trim()) { goesOn = false; return l; }
    const lead = /^\s*/.exec(l)[0], hidden = lead + HIDDEN;
    if (goesOn) { goesOn = /\\\r?$/.test(l); return hidden; }
    if (deeper >= 0 && (lead.length > deeper || (list && lead.length === deeper && /^\s*-(\s|$)/.test(l)))) return /^\s*[}\])]+[,;]?\s*$/.test(l) ? l : hidden;
    const m = KEY.exec(l), secret = m && isSecretName(m[2]); deeper = -1; list = false;
    if (!secret) return l;
    goesOn = /\\\r?$/.test(l);
    // Not where the value is code or a block that was gone through already.
    if (m[3] === ':' && !/[{[(,;]\s*$/.test(m[4])) { deeper = m[1].length; list = !m[4].replace(/#.*/, '').trim(); }
    return l;
  }).join('\n');
}
// The lines of a private key whose first line isn't there, as in a diff.
const KEY_END = /^[^\S\n]*-----END [A-Z ]*PRIVATE KEY/, KEY_LINE = /^[^\S\n]*(?:[A-Za-z0-9+/=]{8,76}|\[REDACTED\])[^\S\n]*$/;
function redactKeyLines(s) {
  const long = s.replace(/(?:^[^\S\n]*[A-Za-z0-9+/]{60,76}={0,2}[^\S\n]*(?:\n|$)){3,}/gm, (all) => all.replace(/[^\s]+/g, HIDDEN));
  if (!long.includes('-----END ')) return long;
  // Up from the last line of each key. Looking down from every line instead takes minutes for a long list of ids.
  const lines = long.split('\n');
  for (let i = 0; i < lines.length; i++) if (KEY_END.test(lines[i])) for (let k = i - 1; k >= 0 && KEY_LINE.test(lines[k]); k--) { if (lines[k].includes(HIDDEN)) continue; lines[k] = lines[k].replace(/\S+/, HIDDEN); }
  return lines.join('\n');
}

// text with credentials replaced by [REDACTED]:
// - every known secret value (from secretValues, test-account passwords, cached tokens; 4+ characters);
// - values that look like credentials (private keys, JWTs, well-known API key formats);
// - the scheme's credential after Bearer / Basic / Token / Digest, and passwords in URLs (user:pass@host);
// - values of secret-named fields: JSON ("password": "x"), form and query (token=x), headers, YAML
//   and log lines (Authorization: x), and HTML inputs (type="password", or a secret-looking name).
function redactText(text, known = []) {
  if (text == null || text === '') return text;
  let s = String(text);
  const plain = known.filter((v) => typeof v === 'string' && v.trim().length >= 4);
  const values = [...new Set([...plain, ...plain.map(encodeURIComponent)])].sort((a, b) => b.length - a.length);
  for (const v of values) s = s.split(v).join(HIDDEN);
  for (const re of SECRET_SHAPES) s = s.replace(re, HIDDEN);
  s = redactKeyLines(s);
  s = s.replace(/\b(Bearer|Basic|Token|Digest)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi, (_m, scheme, sp) => scheme + sp + HIDDEN);
  s = s.replace(/(\b[a-z][a-z0-9+.-]{0,40}:\/\/[^\s:/@"'<>]{1,300}:)(?!\d+\/|\{\{[\w.-]{1,100}\}\}@)[^\s@"'<>]{1,300}@/gi, `$1${HIDDEN}@`);
  s = redactGroups(redactXml(s));
  s = s.replace(NAME_FIRST, (all, a, name, b, v) => (isSecretName(name) ? a + name + b + hideHeld(v) : all)).replace(VALUE_FIRST, (all, a, v, b, name) => (isSecretName(name) ? a + hideHeld(v) + b + name : all));
  s = redactCode(s);
  // "name": "value" / 'name': value (null and "" are kept: they hold nothing)
  s = redactFields(s, JSON_FIELD, (m) => (m.groups.q.length > 1 ? ESCAPED_JSON_VALUE : JSON_VALUE),
    (v, m) => (v[0] === 'null' || v[0] === '""' || isVariable(v[0]) ? v[0] : m.groups.q.length > 1 ? `\\"${HIDDEN}\\"` : `"${HIDDEN}"`));
  s = redactBlocks(s);
  // A whole line that is `Name: value` (headers, YAML, .properties) — the rest of the line.
  s = s.replace(new RegExp(`^([^\\S\\n]*(?:-[^\\S\\n]*)?)(${NAME})([^\\S\\n]*[:=][^\\S\\n]*)(\\S.*)$`, 'gm'),
    (m, lead, name, sep, v) => (isSecretName(name) && !v.startsWith(HIDDEN) && !isVariable(v) && !/^(?:[{[].*|[|>][-+\d]*)\s*$/.test(v) ? lead + name + sep + HIDDEN : m));
  // name=value / name: value inside a line (query strings, form bodies, log messages, HTML attributes).
  s = redactFields(s, INLINE_FIELD, () => INLINE, (v) => (v.length > 1 ? v[1] + (v[2] || '') + HIDDEN + v[1] : hideQuoted(v[0])));
  // <input type="password" value="x"> and <input name="csrf_token" value="x">
  s = s.replace(/<input\b[^>]{0,4000}>/gi, (tag) => {
    const name = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] || '';
    if (!/\btype\s*=\s*["']?password\b/i.test(tag) && !isSecretName(name)) return tag;
    return tag.replace(/(\bvalue\s*=\s*)(["'])[\s\S]*?\2/i, `$1$2${HIDDEN}$2`);
  });
  return s;
}

module.exports = { openSecrets, sealSecrets, openSecretsAsync, sealSecretsAsync, sealValue, openValue, isSealed, hasSealed, redactHeaders, redactText, secretValues, isSecretName, REDACTED, SENSITIVE_HEADERS };
