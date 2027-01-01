'use strict';
// Queries in Java code (@Query of Spring Data), for the Database page: finds them, and says what Postgres is sent for one with the
// person's values. A JPQL query is put into SQL by the project's own Hibernate, in a Java program of its own that has no database
// (main/java/QuerySql.java). One that changes data becomes a query for the rows it would change: nothing here runs it.
// main/db.js then runs the SQL read-only, as it does any. Must not require Electron at load time.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readQueries, readEnums, nativeSql, rowsOf, jpql, jpqlRows, probed, labels, selectOf, bound, quote, nameOf } = require('./springcode');
const { projectOf, classpath, hibernateSettings, jdks, bin, run, failed, isDir } = require('./javaproject');

const SKIP = new Set(['node_modules', 'target', 'build', 'out', 'bin', 'dist', 'generated']), LIMITS = { dirs: 30000, files: 40000, depth: 25, bytes: 2 * 1024 * 1024, atOnce: 24, tried: 4 };
// Libraries without entities of the person's own: not looked into
const KNOWN = '(?i)(spring|hibernate|jackson|netty|tomcat|jakarta|javax|byte-buddy|log4j|logback|slf4j|postgresql|antlr|aspectj|aws|software\\.amazon|guava|kotlin|groovy|micrometer|jaxb|angus|snakeyaml|HikariCP|commons-|httpc|reactor|kafka|bcp|lombok|mapstruct|h2-|liquibase|flyway|caffeine|classmate|jandex|jboss|txw2|istack|swagger|springdoc|opentelemetry|grpc|protobuf|okhttp|okio).*';
const running = new Map();
const fromHome = (f) => String(f || '').trim().replace(/^~(?=$|[\\/])/, () => os.homedir());

async function inTurns(list, work) { let i = 0; await Promise.all(Array.from({ length: LIMITS.atOnce }, async () => { while (i < list.length) await work(list[i++]); })); }
async function javaFiles(root) {
  const out = []; let dirs = [root], seen = 0, more = false;
  for (let depth = 0; dirs.length; depth++) {
    const next = [];
    await inTurns(dirs, async (dir) => {
      if (++seen > LIMITS.dirs) { more = true; return; }
      for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch((err) => { if (dir === root) throw new Error(err.code === 'ENOENT' ? `There is no folder ${root}` : err.message); return []; })) {
        const at = path.join(dir, d.name);
        if (d.isDirectory()) { if (d.name[0] !== '.' && !(SKIP.has(d.name) && !/[\\/]src[\\/]/.test(at)) && !/[\\/]src[\\/](test|testFixtures|integrationTest)$/.test(at)) { if (depth < LIMITS.depth) next.push(at); else more = true; } } else if (d.isFile() && d.name.endsWith('.java')) { if (out.length < LIMITS.files) out.push(at); else more = true; }
      }
    });
    dirs = next;
  }
  return { files: out.sort(), more };
}
const readText = async (file) => ((await fs.promises.stat(file)).size > LIMITS.bytes ? '' : fs.promises.readFile(file, 'utf8'));

// Everything in a folder → { root, queries: [readQueries()' with { file, id }, each param with options: an enum's values], more }
// only: the one file to read queries from, and text: what it says now, where it isn't saved yet
async function find({ root, only = '', text = null }) {
  const dir = path.resolve(fromHome(root)); if (!String(root || '').trim()) throw new Error('Choose the folder of the code');
  const { files, more } = await javaFiles(dir), enums = new Map(), withQuery = [], strings = new Map();
  if (only && !files.includes(only)) files.push(only);
  await inTurns(files, async (file) => {
    let source; try { source = file === only && text !== null ? text : await readText(file); } catch { return; }
    for (const e of readEnums(source)) { if (!enums.has(e.name)) enums.set(e.name, []); enums.get(e.name).push({ ...e, file, pack: /^\s*package\s+([\w.]+)/m.exec(source)?.[1] || '' }); }
    if (/@(?:[\w.]+\.)?(Query|NativeQuery)\b/.test(source) && (!only || file === only)) withQuery.push([file, source]);
    if (/\bstatic\b[^;=]*\bString\b|\binterface\b[^{]*\{[^}]*\bString\s+\w+\s*=/.test(source)) strings.set(path.basename(file, '.java'), source);
  });
  const constant = (name) => { const [field, type] = name.split('.').reverse(), source = type && strings.get(type); if (!source) return null; return readConstant(source, field); };
  const optionsOf = (type, source) => {
    const [name, outer] = type.split('.').reverse(), all = enums.get(name) || [], pack = /^\s*package\s+([\w.]+)/m.exec(source)?.[1] || '';
    const fits = all.filter((e) => !outer || e.outer === outer), named = fits.filter((e) => new RegExp(`import\\s+(?:static\\s+)?${e.pack.replace(/\./g, '\\.')}\\.(?:${e.outer}\\.)?(?:${name}|\\*)\\s*;`).test(source)), near = fits.filter((e) => e.pack === pack);
    return (fits.length === 1 ? fits : named.length === 1 ? named : near.length === 1 ? near : [])[0]?.values || null;
  };
  const queries = withQuery.sort((a, b) => (a[0] < b[0] ? -1 : 1)).flatMap(([file, source]) => readQueries(source, { constant }).map((q) => ({ ...q, file, id: `${file}:${q.key}`, params: q.params.map((p) => { const options = p.type && !p.expr ? optionsOf(p.type, source) : null; return options ? { ...p, options } : p; }) })));
  return { ok: true, root: dir, queries, more };
}
// A constant of another file is read as if a query used it there.
function readConstant(source, field) { const q = readQueries(`${source}\ninterface AwRead { @Query(${field}) void awRead(); }`).find((x) => x.method === 'awRead'); return q && !q.problem ? q.text : null; }

// The query at a line of a file, and the folder of its program
async function at({ file, line, text = null }) {
  const full = path.resolve(fromHome(file)), project = projectOf(full), root = project?.root || path.dirname(full), r = await find({ root, only: full, text });
  const q = r.queries.find((x) => x.line === line) || r.queries.filter((x) => x.line <= line).at(-1) || r.queries[0]; if (!q) throw new Error(`No @Query was found in ${path.basename(full)}`);
  return { ok: true, root, query: { ...q, ...(text !== null && { unsaved: true }) } };
}
// A query that is about to run, as its file has it now
async function again({ query: q }) {
  const source = await readText(q.file).catch(() => null); if (source === null) throw new Error(`${q.file} can't be read`);
  const now = readQueries(source).find((x) => x.key === q.key); if (now && now.text === q.text && JSON.stringify(now.params.map((p) => [p.key, p.type])) === JSON.stringify(q.params.map((p) => [p.key, p.type]))) return { ok: true, query: { ...q, line: now.line } };
  const found = now && (await find({ root: projectOf(q.file)?.root || path.dirname(q.file), only: q.file })).queries.find((x) => x.key === q.key); if (!found) throw new Error(`${q.key} is no longer in ${path.basename(q.file)}`);
  return { ok: true, query: { ...found, id: q.id } };
}
// For the marks in an editor → [{ line, top, does, problem }]
const marks = ({ text }) => ({ ok: true, marks: readQueries(text || '').map((q) => ({ line: q.line, top: q.top, does: q.does, problem: q.does === 'read' && /named query|no text/.test(q.problem) ? q.problem : '' })) });

// ---- what Postgres is sent
// The rest: what Hibernate is asked, all in one go. → { queries: [text], finish(answers: [{ sql, values }]) → { sql, vars, changes, labels } }
function plan(q) {
  const { text, binds } = jpql(q), want = (t) => new RegExp(`:(${binds.map((b) => b.name).join('|') || '-'})\\b`).test(t);
  if (q.does === 'read') return { binds, queries: [text], finish: ([a]) => { const vars = {}, sql = filled(a, vars); return { sql, vars, changes: [], columns: labels(sql, text) }; } };
  const r = jpqlRows(text, q.does); if (r.problem) return { problem: r.problem };
  return { binds, queries: [r.rows, ...r.sets.map((s) => s.probe)], wants: want, finish: ([a, ...probes]) => {
    const vars = {}, sql = filled(a, vars), s = selectOf(sql), names = labels(sql, r.rows);
    if (!r.sets.length) return { sql, vars, changes: [], columns: names };
    const changes = [], first = [];
    r.sets.forEach((set, i) => {
      const got = probes[i]?.sql && probed(filled(probes[i], vars)); if (!got) { changes.push(set.name); first.push('NULL', `'(can''t be worked out)'`); return; }
      const column = names[s.list.findIndex((x) => x.replace(/\s+as\s+\w+$/i, '') === got.column)] || nameOf(got.column); changes.push(column); first.push(got.column, /^null$/i.test(set.value) ? 'NULL' : got.value);
    });
    const titled = changes.flatMap((c) => [`${c} now`, `${c} after`]);
    return { sql: `${sql.slice(0, s.start)} ${first.map((e, i) => `${e} AS ${quote(titled[i])}`).join(', ')}, ${s.list.join(', ')} ${sql.slice(s.from)}`, vars, changes, columns: [...titled, ...names] };
  } };
}
// Hibernate's SQL with its ? as main/db.js takes them
function filled({ sql, values }, vars) {
  let i = 0;
  return sql.replace(/('(?:''|[^'])*'|"(?:""|[^"])*"|\?\?)|\?/g, (m, other, place) => {
    if (other) return other === '??' ? '?' : other;
    const [kind, text] = values[i++] || ['null', null];
    if (kind === 'null') return 'NULL'; const one = bound(vars, text, kind, sql.slice(place + 1)); return kind === 'bytes' ? `CAST(${one} AS bytea)` : one;
  });
}

// Java's .properties, as the helper reads them
const esc = (s) => String(s).replace(/[\\:=#!\n\r\t\u0001-\u001f\u0080-\uffff ]/g, (c) => (c === ' ' ? '\\ ' : /[\\:=#!]/.test(c) ? `\\${c}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
const properties = (o) => Object.entries(o).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${esc(k)}=${esc(v)}\n`).join('');

// The helper, compiled by the JDK that will run it → the folder it is in
async function helper(home, dir) {
  const source = fs.readFileSync(path.join(__dirname, 'java', 'QuerySql.java')), id = crypto.createHash('sha256').update(source).update(home).digest('hex').slice(0, 16), to = path.join(dir, id);
  if (fs.existsSync(path.join(to, 'done'))) return to;
  fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(to, 'QuerySql.java'), source);
  const r = await run(bin(home, 'javac'), { args: ['-nowarn', '-encoding', 'UTF-8', '-d', to, path.join(to, 'QuerySql.java')], env: plainEnv() }); if (r.code !== 0) throw failed('java', `The JDK in ${home} couldn't compile the app's helper`, { detail: r.err.slice(0, 2000) });
  fs.writeFileSync(path.join(to, 'done'), ''); return to;
}
// Options meant for the person's own programs would load an agent, or print more
function plainEnv() { const env = { ...process.env }; for (const k of Object.keys(env)) if (/^(JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH)$/i.test(k)) delete env[k]; return env; }

const PLAIN = { NoHibernate: 'This program doesn\'t use Hibernate, which the app needs to read queries with Java class names.', NoEntities: 'No entity classes were found in the compiled code.' };
// → [{ sql, values: [[kind, text]] } | { error, kind }], version
async function askHibernate({ module, files, queries, binds, q, values, homes, dir, state }) {
  const settings = hibernateSettings(module), input = { entity: q.entity, skip: KNOWN, physical: settings.physical, implicit: settings.implicit }; files.forEach((f, i) => { input[`cp.${i}`] = f; });
  for (const [k, v] of Object.entries(settings.hib)) input[`hib.${k}`] = v;
  queries.forEach((t, i) => { input[`q${i}.text`] = t; });
  for (const b of binds) {
    const p = q.params.find((x) => x.key === b.key), v = values[b.key], list = v === null || v === undefined ? null : Array.isArray(v) ? v : [`${b.before}${v}${b.after}`]; input[`b.${b.name}.type`] = p?.type || ''; if (Array.isArray(v)) input[`b.${b.name}.many`] = 'true';
    if (list) { input[`b.${b.name}.n`] = list.length; list.forEach((x, i) => { input[`b.${b.name}.${i}`] = x; }); }
  }
  const all = (await jdks(homes)).slice(0, LIMITS.tried); if (!all.length) throw failed('java', 'No JDK was found on this computer. Queries with Java class names need the one that the project is built with.'); let old = null;
  for (const home of all) {
    const at = await helper(home, dir), r = await run(bin(home, 'java'), { args: ['-Xshare:auto', '-XX:TieredStopAtLevel=1', '-Duser.language=en', '-cp', at, 'QuerySql'], cwd: module, env: plainEnv(), input: properties(input), running: state });
    const lines = r.out.split(/\r?\n/).filter((l) => l.startsWith('AW ')).map((l) => l.split(' ').slice(1).map((x) => (x[0] === '=' ? Buffer.from(x.slice(1), 'base64').toString('utf8') : null)));
    const bad = lines.find((l) => l[0] === 'failed'); if (bad?.[1] === 'UnsupportedClassVersionError') { old = bad; continue; }
    if (bad) throw failed(bad[1] === 'NoEntities' ? 'build' : 'hibernate', PLAIN[bad[1]] || 'Hibernate couldn\'t start with this project\'s classes.', { detail: PLAIN[bad[1]] ? '' : bad[2] });
    if (!lines.some((l) => l[0] === 'hibernate')) throw failed('java', 'Java ended without an answer.', { detail: r.err.trim().split(/\r?\n/).slice(-12).join('\n') });
    return { version: lines.find((l) => l[0] === 'hibernate')[1] || '', home, answers: queries.map((_t, i) => { const l = lines.find((x) => x[1] === `q${i}`); if (!l || l[0] === 'error') return { error: l?.[3] || 'no answer', kind: l?.[2] }; const values = []; for (let k = 3; k < l.length; k += 2) values.push([l[k], l[k + 1]]); return { sql: l[2], values }; }) };
  }
  throw failed('java', 'The project is compiled for a newer Java than the JDKs found on this computer.', { detail: old[2] });
}
// Classes older than their code: what Hibernate says would be of the old code.
function staleIn(module, files) {
  const classes = files.filter((f) => isDir(f) && /[\\/](target|build)[\\/]classes/.test(f)); let newest = 0; const look = (d, n) => { if (n > 20) return; for (const x of fs.readdirSync(d, { withFileTypes: true })) { const at = path.join(d, x.name); if (x.isDirectory()) look(at, n + 1); else if (x.name.endsWith('.class')) newest = Math.max(newest, fs.statSync(at).mtimeMs); } };
  for (const c of classes.filter((f) => f.startsWith(module + path.sep))) look(c, 0); return newest;
}
async function isStale(module, files) {
  const built = staleIn(module, files), src = path.join(module, 'src', 'main', 'java'); if (!built || !isDir(src)) return false;
  for (const f of (await javaFiles(src)).files) if ((await fs.promises.stat(f).catch(() => null))?.mtimeMs > built + 2000 && /@(?:[\w.]+\.)?(Entity|Table|Column|Embeddable|MappedSuperclass)\b/.test(await readText(f).catch(() => ''))) return true;
  return false;
}

// The SQL of one query with its values → { ok, sql, vars, changes: [column], columns: [name] | null, does, hibernate, stale }
// homes: JDK folders to try first; build: compile the project first
async function toSql({ id, query: q, values = {}, homes = [], mavenSettings = '', build = false, dir = path.join(os.tmpdir(), 'api-workbench-java') }) {
  const state = {}; if (id) running.set(id, state);
  try {
    if (q.problem) throw failed('query', q.problem); if (q.does === 'other') throw failed('query', 'This query does more than read, and what it would change can\'t be looked up. The app never runs it.');
    if (q.native) {
      const r = nativeSql(q, values); if (q.does === 'read') return { ok: true, ...r, changes: [], columns: null, does: q.does };
      const rows = rowsOf(r.sql, q.does); if (rows.problem) throw failed('query', `${rows.problem}. The app never runs it.`); return { ok: true, sql: rows.sql, vars: r.vars, changes: rows.changes, upsert: !!rows.upsert, columns: null, does: q.does };
    }
    const p = plan(q); if (p.problem) throw failed('query', `${p.problem}. The app never runs it.`);
    const project = projectOf(q.file); if (!project) throw failed('build', 'No pom.xml or build.gradle was found above this file.', { cannot: true });
    const files = await classpath(project, { build, home: (await jdks(homes))[0] || '', mavenSettings, keep: path.join(dir, 'classpaths.json'), running: state }), own = files.some((f) => isDir(f) && f.startsWith(project.module + path.sep));
    if (!own) throw failed('build', 'This project isn\'t compiled yet.');
    const binds = p.binds, got = await askHibernate({ module: project.module, files, queries: p.queries, binds, q, values, homes, dir, state });
    const [first] = got.answers; if (first.error) { const wrong = /^\u0001(.*?)\u0001(.*?)\u0001([\s\S]*)$/.exec(first.error); if (wrong) { const b = binds.find((x) => x.name === wrong[1]), name = q.params.find((x) => x.key === b?.key)?.name || wrong[1]; throw failed('value', `The value of ${name} isn't a valid ${wrong[2]}: ${wrong[3]}`, { param: b?.key }); } throw failed('hibernate', 'Hibernate refused this query.', { detail: first.error }); }
    return { ok: true, ...p.finish(got.answers), does: q.does, hibernate: got.version, stale: await isStale(project.module, files).catch(() => false) };
  } finally { if (id) running.delete(id); }
}
function cancel(id) { const s = running.get(id); if (!s) return false; s.canceled = true; s.stop?.(); return true; }

const OPS = { find, at, again, marks, sql: toSql, cancel: ({ id }) => cancel(id) };
async function springQuery({ op, ...args }) {
  if (!Object.hasOwn(OPS, op)) return { ok: false, error: 'Unknown request' };
  try { return await OPS[op](args); } catch (err) { return { ok: false, error: err.message, kind: err.kind || '', detail: err.detail || '', param: err.param || '' }; }
}
function register(ipcMain) {
  const { app } = require('electron');
  ipcMain.handle('spring-query', (_e, opts) => { const { dir: _dir, ...rest } = opts || {}; return springQuery({ ...rest, ...(rest.op === 'sql' && { dir: path.join(app.getPath('userData'), 'java-helper') }) }); });
}

module.exports = { springQuery, find, at, marks, toSql, cancel, plan, register };
