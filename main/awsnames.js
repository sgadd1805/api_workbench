'use strict';
// The names of AWS queues, tables, buckets, secrets, parameters and topics that a program's code and settings files use, for the Local AWS page,
// and which builds use version 1 of AWS's Java library. Goes by the text and only reads. Only names leave this file, never another value.
// Must not require Electron at load time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSettings } = require('./settingsfiles');
const { placeholders } = require('./codesettings');

const SKIP = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'bin', 'venv', '__pycache__', 'coverage', 'vendor']);
const LIMITS = { dirs: 30000, depth: 20, files: 30000, bytes: 1024 * 1024, atOnce: 24, found: 200 };
const SETTINGS = /(\.(properties|ya?ml)|(^|\.)env(\.[\w-]+)?)$/i, CODE = /\.(java|kt|kts|groovy|scala|js|mjs|cjs|ts|tsx|py|go|cs|rb|php|sh)$/i, BUILD = /^(pom\.xml|build\.gradle(\.kts)?|libs\.versions\.toml)$/i;
const OLD = /com\.amazonaws['":<\s/]{1,40}[^\n]{0,80}aws-java-sdk|<groupId>\s*com\.amazonaws\s*<\/groupId>\s*<artifactId>\s*aws-java-sdk/;

// What a name of each kind may look like. Others, such as half of one that is put together as the code runs, are left out.
const VALID = { queue: /^[\w-]{1,80}(\.fifo)?$/, topic: /^[\w-]{1,256}(\.fifo)?$/, table: /^[\w.-]{3,255}$/, bucket: /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, secret: /^[\w/+=.@-]{1,512}$/, parameter: /^\/?[\w.-]+(\/[\w.-]+)*$/ };
const ACCOUNT = String.raw`(?:\d{12}|\$\{[^}]*\})`, REGION = String.raw`(?:[a-z]{2}(?:-[a-z]+){1,3}-\d|\$\{[^}]*\})`;
const ANYWHERE = [
  ['queue', new RegExp(String.raw`https?://(?:sqs\.${REGION}|${REGION}\.queue)\.amazonaws\.com(?:\.cn)?/${ACCOUNT}/([\w.-]+)`, 'g')],
  ['queue', new RegExp(String.raw`arn:aws[\w-]*:sqs:${REGION}:${ACCOUNT}:([\w.-]+)`, 'g')], ['topic', new RegExp(String.raw`arn:aws[\w-]*:sns:${REGION}:${ACCOUNT}:([\w.-]+)`, 'g')],
  ['table', new RegExp(String.raw`arn:aws[\w-]*:dynamodb:${REGION}:${ACCOUNT}:table/([\w.-]+)`, 'g')], ['parameter', new RegExp(String.raw`arn:aws[\w-]*:ssm:${REGION}:${ACCOUNT}:parameter(/[\w./-]+)`, 'g')],
  ['secret', new RegExp(String.raw`arn:aws[\w-]*:secretsmanager:${REGION}:${ACCOUNT}:secret:([\w/+=.@-]+?)(?:-[A-Za-z0-9]{6})?(?=["'\s,;]|$)`, 'gm')],
  ['bucket', /arn:aws[\w-]*:s3:::([a-z0-9.-]+)/g], ['bucket', /\bs3[an]?:\/\/([a-z0-9][a-z0-9.-]+)/g],
];
const Q = String.raw`["']([^"'\n]{1,300})["']`;
const IN_CODE = [
  ['queue', new RegExp(String.raw`@SqsListener\s*\(\s*(?:(?:value|queueNames)\s*=\s*)?\{?\s*${Q}`, 'g')], ['queue', new RegExp(String.raw`\.queueName\(\s*${Q}`, 'g')], ['queue', new RegExp(String.raw`\bQueueName\s*[:=]\s*${Q}`, 'g')],
  ['table', new RegExp(String.raw`\.tableName\(\s*${Q}`, 'g')], ['table', new RegExp(String.raw`\bTableName\s*[:=]\s*${Q}`, 'g')], ['table', new RegExp(String.raw`@DynamoDBTable\s*\(\s*tableName\s*=\s*${Q}`, 'g')],
  ['bucket', new RegExp(String.raw`\.bucket\(\s*${Q}`, 'g')], ['bucket', new RegExp(String.raw`\bBucket(?:Name)?\s*[:=]\s*${Q}`, 'g')], ['secret', new RegExp(String.raw`\.secretId\(\s*${Q}`, 'g')], ['secret', new RegExp(String.raw`\bSecretId\s*[:=]\s*${Q}`, 'g')],
  ['topic', new RegExp(String.raw`@SnsListener\s*\(\s*${Q}`, 'g')], ['parameter', new RegExp(String.raw`[gG]et[_]?[pP]arameter\([^;\n]{0,120}?["'](/[^"'\n]{1,300})["']`, 'g')],
];
// By the name of a setting: orders.queue-name, app.sqs.orders, S3_BUCKET. A topic only where the name says SNS, as Kafka has topics too.
const keyKind = (key) => {
  const k = key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[_.]/g, '-');
  if (/(rabbit|amqp|jms|activemq|kafka|artemis)/.test(k)) return '';
  if (/(^|-)queue(-?(name|url|arn))?(\[\d+\])?$/.test(k) || (/(^|-)sqs-/.test(k) && /(name|url|arn|queue)$/.test(k))) return 'queue';
  if (/(^|-)bucket(-?name)?(\[\d+\])?$/.test(k)) return 'bucket';
  if (/dynamo/.test(k) && /table(-?name)?(\[\d+\])?$/.test(k)) return 'table';
  if (/(^|-)sns-/.test(k) && /(topic|name|arn)$/.test(k)) return 'topic';
  if (/(^|-)(secret-(name|id|arn)|secretsmanager-(name|secret))$/.test(k)) return 'secret';
  return '';
};
// 'orders-${env:dev}' → 'orders-dev'; '' where a part isn't known
function plainName(text) {
  let s = String(text).trim(); const all = placeholders(s).filter((x) => !x.inner); if (!all.length) return s;
  for (const x of all.reverse()) { if (x.fallback === null) return ''; s = s.slice(0, x.at) + plainName(x.fallback) + s.slice(x.end); }
  return s;
}
const lineAt = (text, at) => { let n = 1; for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) n++; return n; };

// → [{ kind, name, line }]
function namesIn(text, file) {
  const out = [], code = CODE.test(file), put = (kind, name, line) => { const n = plainName(name); if (n && VALID[kind].test(n)) out.push({ kind, name: n, line }); };
  for (const [kind, re] of [...ANYWHERE, ...(code ? IN_CODE : [])]) for (const m of text.matchAll(re)) { const url = /[:/]/.test(m[1]) && ANYWHERE.some(([, r]) => new RegExp(r.source).test(m[1])); if (!url) put(kind, m[1], lineAt(text, m.index)); }
  if (code) return out;
  let docs = []; try { docs = parseSettings(text, file); } catch { /* not a settings file after all, or a template */ }
  for (const doc of docs) for (const [key, { value, line }] of doc) {
    if (/^spring\.config\.import(\[\d+\])?$/.test(key)) { // optional:aws-secretsmanager:/orders/database;/orders/mail
      for (const part of String(value).split(',')) { const m = /aws-(secretsmanager|parameterstore):(.+)$/.exec(part.trim()); if (m) for (const n of m[2].split(';')) if (!/\/$/.test(n)) put(m[1] === 'secretsmanager' ? 'secret' : 'parameter', n.split('?')[0], line); }
      continue;
    }
    const kind = keyKind(key); if (kind && !/[:\s]/.test(plainName(value))) put(kind, value, line);
  }
  return out;
}

async function inTurns(list, work) { let i = 0; await Promise.all(Array.from({ length: LIMITS.atOnce }, async () => { while (i < list.length) await work(list[i++]); })); }
async function walk(root) {
  const files = [], builds = []; let dirs = [[root, 0]], seen = 0;
  while (dirs.length) {
    const next = [];
    await inTurns(dirs, async ([dir, depth]) => {
      if (++seen > LIMITS.dirs) return;
      for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch((err) => { if (dir === root) throw new Error(err.code === 'ENOENT' ? `There is no folder ${root}` : err.message); return []; })) {
        const at = path.join(dir, d.name);
        if (d.isDirectory()) { if (d.name[0] !== '.' && !SKIP.has(d.name) && depth < LIMITS.depth && !/[\\/]src[\\/](test|testFixtures|integrationTest)$/.test(at)) next.push([at, depth + 1]); }
        else if (d.isFile() && BUILD.test(d.name)) builds.push(at);
        else if (d.isFile() && files.length < LIMITS.files && (SETTINGS.test(d.name) || CODE.test(d.name))) files.push(at);
      }
    });
    dirs = next;
  }
  return { files: files.sort(), builds };
}
const textOf = async (f) => { try { return (await fs.promises.stat(f)).size > LIMITS.bytes ? '' : await fs.promises.readFile(f, 'utf8'); } catch { return ''; } };
const inside = (dir, file) => file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

// tasks: [{ id, cwd }] → { found: [{ kind, name, path, file, line }], old: ids of the tasks whose build has version 1 of AWS's Java library }
async function look({ root, tasks = [] }) {
  if (typeof root !== 'string' || !root.trim()) return { found: [], old: [] };
  const dir = path.resolve(root.trim().replace(/^~(?=$|[\\/])/, () => os.homedir())), { files, builds } = await walk(dir), found = new Map(), old = [];
  await inTurns(files, async (f) => {
    for (const x of namesIn(await textOf(f), path.basename(f))) {
      const key = `${x.kind} ${x.name}`, had = found.get(key), one = { ...x, path: f, file: path.relative(dir, f).split(path.sep).join('/') };
      if (!had || one.path < had.path || (one.path === had.path && one.line < had.line)) found.set(key, one);
    }
  });
  await inTurns(builds, async (f) => { if (OLD.test(await textOf(f))) old.push(path.dirname(f)); });
  return { found: [...found.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line)).slice(0, LIMITS.found),
    old: tasks.filter((t) => { const cwd = path.resolve(dir, t.cwd || '.'); return old.some((d) => inside(d, cwd) || inside(cwd, d)); }).map((t) => t.id) };
}

module.exports = { look, namesIn, plainName };
