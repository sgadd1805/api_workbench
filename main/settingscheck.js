'use strict';
// The Settings check page: every setting of a program with its default in the code, its value in the settings files and in a database table,
// for some environments side by side, and which one wins. Only reads. What looks like a secret is compared here and never leaves this file.
// codesettings.js reads the code, settingsfiles.js the files, db.js the table. Must not require Electron at load time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');
const { isSecretName, redactText } = require('./secrets');
const { readCode, placeholders, keyOf, IGNORED } = require('./codesettings');
const { parseSettings, isFor, conditionOf, listOf } = require('./settingsfiles');

const SKIP = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'bin', 'venv', '__pycache__', 'coverage', 'vendor']);
const LIMITS = { dirs: 30000, depth: 20, files: 30000, bytes: 1024 * 1024, atOnce: 24, rows: 5000, text: 2000 };
const SETTINGS = /^application(?:-([\w.-]+?))?\.(properties|ya?ml)$/i, JVM = /\.(java|kt)$/i, CODE = /\.(java|kt|kts|groovy|scala|js|mjs|cjs|ts|tsx|jsx|py|go|cs|rb|php|sh)$/i, HASH = /\.(py|rb|sh)$/i;
const SOURCES = ['table', 'file', 'profile', 'base', 'code'];
// Read by Spring or a library, so it isn't left over when the code doesn't name it
const LIBRARY = /^(spring|server|management|logging|springdoc|eureka|feign|resilience4j|info|debug|trace|ribbon|hystrix|zipkin|security|camel|quarkus|micronaut)(\.|$)/i;
const VARIABLE = /^[A-Z][A-Z0-9_]*$/; // named as a variable of the system is

async function inTurns(list, work) { let i = 0; await Promise.all(Array.from({ length: LIMITS.atOnce }, async () => { while (i < list.length) await work(list[i++]); })); }
const byPath = (a, b) => (a.path < b.path ? -1 : 1);
const serviceOf = (file) => path.dirname(file).replace(/([\\/](src[\\/]main[\\/]resources|config))([\\/]config)?$/, '');
const inside = (dir, file) => file === dir || file.startsWith(dir + path.sep);
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/') || '.';
const fromHome = (f) => f.replace(/^~(?=$|[\\/])/, () => os.homedir());

// → { settings: [{ path, profile, service }], code: [path], more: some weren't looked at }
async function walk(root) {
  const settings = [], code = []; let dirs = [[root, 0]], seen = 0, more = false;
  while (dirs.length) {
    const next = [];
    await inTurns(dirs, async ([dir, depth]) => {
      if (++seen > LIMITS.dirs) { more = true; return; }
      for (const d of await fs.promises.readdir(dir, { withFileTypes: true }).catch((err) => { if (dir === root) throw new Error(err.code === 'ENOENT' ? `There is no folder ${root}` : err.message); return []; })) {
        const at = path.join(dir, d.name);
        if (d.isDirectory()) { if (d.name[0] !== '.' && !SKIP.has(d.name) && !/[\\/]src[\\/](test|testFixtures|integrationTest)$/.test(at)) { if (depth < LIMITS.depth) next.push([at, depth + 1]); else more = true; } continue; }
        const m = d.isFile() && SETTINGS.exec(d.name);
        if (m) settings.push({ path: at, profile: m[1] || '', service: serviceOf(at) });
        else if (d.isFile() && CODE.test(d.name)) { if (code.length < LIMITS.files) code.push(at); else more = true; }
      }
    });
    dirs = next;
  }
  return { settings: settings.sort(byPath), code: code.sort(), more };
}
async function readText(file) {
  const st = await fs.promises.stat(file); if (st.size > LIMITS.bytes) throw new Error('it is larger than 1 MB');
  return fs.promises.readFile(file, 'utf8');
}
// What the parser says, without the lines of the file that it repeats: they can hold a secret.
const why = (err) => (err.reason ? `${err.reason}${err.mark ? `, line ${err.mark.line + 1}` : ''}` : err.code === 'ENOENT' ? 'there is no such file' : String(err.message).split('\n')[0]);

// Spring's order within a layer: a config folder after the resources, and .properties after YAML. The last one wins.
const rank = (f) => { const p = f.path.replace(/\\/g, '/'); return (/\/src\/main\/resources\//.test(p) ? 0 : 4) + (/\/config\/[^/]+$/.test(p) ? 2 : 0) + (/\.properties$/i.test(p) ? 1 : 0); };

// What both ops need of the folder. service: the one that was chosen, where there are several
async function collect({ root, service }) {
  if (typeof root !== 'string' || !root.trim()) throw new Error('Choose the folder of the code');
  const dir = path.resolve(fromHome(root.trim())), found = await walk(dir), services = [...new Set(found.settings.map((f) => f.service))].sort(), warnings = [];
  const only = services.length === 1 ? services[0] : services.find((s) => relative(dir, s) === service) || null;
  const mine = services.length ? found.settings.filter((f) => f.service === only) : [];
  // The other services' code is left out; code that belongs to none is shared.
  const others = services.filter((s) => s !== only && !(only && inside(s, only))), code = found.code.filter((f) => (only && only !== dir && inside(only, f)) || !others.some((s) => s !== dir && inside(s, f)));
  const files = [];
  for (const f of mine) { try { files.push({ ...f, docs: parseSettings(await readText(f.path), path.basename(f.path)) }); } catch (err) { warnings.push(`${relative(dir, f.path)} was not read: ${why(err)}`); } }
  files.sort((a, b) => rank(a) - rank(b) || byPath(a, b));
  const reads = [], prefixes = [], texts = new Map();
  await inTurns(code, async (file) => {
    let got; try { got = readCode(await readText(file), { jvm: JVM.test(file), hash: HASH.test(file) }); } catch { return; }
    for (const r of got.reads) reads.push({ ...r, path: file }); for (const r of got.prefixes) prefixes.push({ ...r, path: file });
    for (const t of got.texts) { const k = keyOf(t.text), old = texts.get(k); if (!old || file < old.path) texts.set(k, { path: file, line: t.line }); }
  });
  const order = (a, b) => byPath(a, b) || a.line - b.line; reads.sort(order); prefixes.sort(order);
  if (found.more) warnings.push('The folder is too large to read all of it, so a setting may be read by code that wasn\'t looked at');
  const profiles = [...new Set([...files.map((f) => f.profile), ...files.flatMap((f) => f.docs.flatMap((d) => conditionOf(d).match(/[^\s()!&|,]+/g) || []))])].filter(Boolean).sort();
  return { dir, service: only, services: services.map((s) => relative(dir, s)), files, reads, prefixes, texts, profiles, warnings };
}

async function look(args) {
  const c = await collect(args);
  return { ok: true, root: c.dir, services: c.services, service: c.service ? relative(c.dir, c.service) : '', files: c.files.length, settings: new Set(c.reads.map((r) => keyOf(r.name))).size, profiles: c.profiles, warnings: c.warnings };
}

// ---- one environment
function activeProfiles(files, asked) {
  const base = files.filter((f) => !f.profile).flatMap((f) => f.docs.filter((d) => !conditionOf(d))), last = (name) => base.map((d) => listOf(d, name)).filter((x) => x.length).at(-1) || [];
  const first = asked.length ? asked : last('spring.profiles.active').filter((x) => !x.includes('${')), out = [];
  const add = (p) => { if (out.includes(p)) return; out.push(p); for (const x of last(`spring.profiles.group.${p}`)) add(x); };
  for (const p of [...last('spring.profiles.include'), ...(first.length ? first : ['default'])]) add(p);
  return out;
}
const PART = '(?:[A-Za-z_][\\w$]*|"(?:[^"]|"")+")', TABLE = new RegExp(`^${PART}(\\.${PART})?$`), COLUMN = new RegExp(`^${PART}$`);
function tableSql(t) {
  if (!TABLE.test(t.table)) throw new Error('The table\'s name can only be a name, or a schema and a name: settings.app_setting');
  for (const k of ['name', 'value']) if (!COLUMN.test(t[k])) throw new Error(`Give the name of the column with the ${k}`);
  return `SELECT (${t.name})::text, (${t.value})::text FROM ${t.table}${t.where ? ` WHERE (${t.where}\n)` : ''}`;
}
// name → { value, line, path, label }; a later document or file replaces an earlier one
function merged(list, root) {
  const out = new Map();
  for (const { path: file, docs } of list) for (const d of docs) for (const [name, x] of d) out.set(keyOf(name), { name, value: x.value, line: x.line, path: file, label: relative(root, file).split('/').pop() });
  return out;
}
async function readEnvironment(c, e, { id, table, sql }) {
  const profiles = activeProfiles(c.files, String(e.profiles || '').split(',').map((x) => x.trim()).filter(Boolean)), warnings = [], failed = {};
  const fits = (f) => ({ path: f.path, docs: f.docs.filter((d) => isFor(d, profiles)) });
  const layers = { base: merged(c.files.filter((f) => !f.profile).map(fits), c.dir), profile: merged(profiles.flatMap((p) => c.files.filter((f) => f.profile === p).map(fits)), c.dir), file: new Map(), table: new Map() };
  if (String(e.profiles || '').trim()) for (const p of profiles) if (!c.profiles.includes(p)) warnings.push(`${e.name}: no settings file is for the profile ${p}`);
  for (const k of [...layers.base.values(), ...layers.profile.values()]) if (/^spring\.config\.import(\[\d+\])?$/.test(k.name) && k.value) warnings.push(`${e.name}: ${k.label} imports more settings, which aren't read here`);
  const extra = String(e.file || '').trim();
  if (extra) { const file = path.resolve(c.dir, fromHome(extra)); try { layers.file = merged([{ path: file, docs: parseSettings(await readText(file), path.basename(file)).filter((d) => isFor(d, profiles)) }], c.dir); } catch (err) { failed.file = true; warnings.push(`${e.name}: ${extra} was not read: ${why(err)}`); } }
  if (table && sql && !e.connection) { failed.table = true; warnings.push(`${e.name}: choose a database connection to read ${table.table}`); }
  else if (table && sql) {
    const r = await db.runQuery({ id, connection: e.connection, sql, vars: {}, limit: LIMITS.rows });
    if (!r.ok) { failed.table = true; if (r.error === 'Canceled') throw new Error('Canceled'); warnings.push(`${e.name}: ${table.table} was not read: ${r.error}`); } else {
      const twice = new Set();
      for (const [name, value] of r.rows) { if (name === null || value === null) continue; const k = keyOf(name.trim()), old = layers.table.get(k); if (old) { if (old.value !== value) twice.add(old.name); continue; } layers.table.set(k, { name: name.trim(), value, line: 0, path: '', label: 'database' }); }
      if (twice.size) warnings.push(`${e.name}: ${table.table} has different values for ${[...twice].slice(0, 3).join(', ')}${twice.size > 3 ? ` and ${twice.size - 3} more` : ''}. The first is shown: narrow it down with "Only rows where"`);
      if (r.truncated) { failed.table = true; warnings.push(`${e.name}: ${table.table} has more than ${LIMITS.rows.toLocaleString('en-US')} rows, so some are missing here. Narrow it down with "Only rows where"`); }
    }
  }
  return { id: e.id, name: e.name, profiles, layers, failed, warnings };
}

// ---- side by side
const glob = (p) => new RegExp(`^${p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
const SEALED = /^(ENC\(.*\)|\{cipher\}.*)$/s;
const secretName = (name) => isSecretName(name.replace(/\[\d+\]/g, '').split('.').pop()) || isSecretName(name.replace(/[.[\]\d]/g, ''));

function compare(c, envs, { order, hide }) {
  const hidden = hide.map((p) => glob(keyOf(p))), names = new Map(), readBy = new Map(), loose = new Map();
  const isHidden = (name) => secretName(name) || hidden.some((re) => re.test(keyOf(name)));
  for (const r of c.reads) { const k = keyOf(r.name); if (!readBy.has(k)) readBy.set(k, []); readBy.get(k).push(r); if (!names.has(k)) names.set(k, r.name); }
  for (const e of envs) for (const s of ['base', 'profile', 'file', 'table']) for (const [k, x] of e.layers[s]) if (!names.has(k) && !/^[A-Z][A-Z0-9_]*$/.test(x.name)) names.set(k, x.name);
  // ORDERS_BATCH_SIZE stands for orders.batch.size
  for (const k of names.keys()) loose.set(k.replace(/[.[\]]/g, ''), k);
  for (const e of envs) for (const s of ['file', 'table']) for (const [k, x] of [...e.layers[s]]) if (VARIABLE.test(x.name)) { const to = loose.get(k); if (to && to !== k) { e.layers[s].delete(k); if (!e.layers[s].has(to)) e.layers[s].set(to, x); } else if (!names.has(k)) names.set(k, x.name); }

  const used = new Set(), groups = new Set(c.reads.concat(c.prefixes).map((r) => keyOf(r.name).split('.')[0]));
  // The default, unless the program can't start without a value
  const fallbackOf = (k) => { const all = readBy.get(k) || []; return all.some((r) => r.need === 'start') ? null : all.find((r) => r.fallback !== null) || null; };
  const raw = (e, source, k) => { if (source !== 'code') return e.layers[source].get(k) || null; const r = fallbackOf(k); return r && { value: r.fallback, line: r.line, path: r.path, label: 'default in the code' }; };
  const winner = (e, k) => { for (const s of order) { if (e.failed[s]) return { unknown: true }; const x = raw(e, s, k); if (x) return { source: s, x }; } return null; };
  // ${…} in a value is filled in, as Spring does. → { text, secret, outside: a variable that isn't in any of the sources }
  function fill(e, text, seen) {
    let out = '', last = 0, secret = false, outside = '';
    for (const p of placeholders(text).filter((x) => !x.inner)) {
      out += text.slice(last, p.at); last = p.end; const k = loose.get(keyOf(p.name)) && !names.has(keyOf(p.name)) ? loose.get(keyOf(p.name)) : keyOf(p.name), w = seen.has(k) || IGNORED.test(p.name) ? null : winner(e, k); if (!seen.has(k)) used.add(k);
      if (isHidden(p.name)) secret = true;
      if (w?.unknown) { outside ||= p.name; out += text.slice(p.at, p.end); continue; }
      const given = w ? w.x.value : p.fallback; if (given === null) { outside ||= p.name; out += text.slice(p.at, p.end); continue; }
      const r = w?.source === 'table' ? { text: given, secret: false, outside: '' } : fill(e, given, new Set([...seen, k])); out += r.text; secret ||= r.secret; outside ||= r.outside;
    }
    return { text: out + text.slice(last), secret, outside };
  }
  const cellOf = (e, source, k) => { if (source !== 'code' && e.failed[source]) return { state: 'unknown' }; const x = raw(e, source, k); if (!x) return { state: 'none' }; const f = source === 'table' ? { text: x.value, secret: false, outside: '' } : fill(e, x.value, new Set([k])); return { state: 'set', source, value: f.text, secret: f.secret, outside: f.outside, label: x.label, path: x.path, line: x.line }; };

  const rows = [...names].filter(([, name]) => !/^spring\.(config|profiles)\./.test(`${name}.`)).map(([k, name]) => {
    const reads = readBy.get(k) || [], layers = order.map((source) => ({ source, cells: envs.map((e) => cellOf(e, source, k)) }));
    const cells = envs.map((_e, i) => { for (const l of layers) { const x = l.cells[i]; if (x.state !== 'none') { x.wins = x.state === 'set'; return x; } } return { state: 'none' }; });
    const all = layers.flatMap((l) => l.cells).filter((x) => x.state === 'set'), sealed = all.some((x) => SEALED.test(x.value));
    const secret = isHidden(name) || sealed || all.some((x) => x.secret || redactText(x.value) !== x.value) || reads.some((r) => r.fallback && redactText(r.fallback) !== r.fallback);
    const fallbacks = [...new Map(reads.filter((r) => r.fallback !== null).map((r) => [r.fallback, r])).values()];
    return { key: k, name, reads, layers, cells, all, sealed, secret, fallbacks, need: reads.some((r) => r.need === 'start') ? 'start' : reads.some((r) => r.need) ? 'empty' : '' };
  });
  // A secret that is repeated inside another value
  const secrets = [...new Set(rows.filter((r) => r.secret).flatMap((r) => r.all.map((x) => x.value)))].filter((v) => v.length >= 6 && !/^(true|false|null|\d{1,7})$/.test(v) && !v.includes('${'));
  for (const r of rows) if (!r.secret && r.all.some((x) => secrets.some((v) => x.value.includes(v)))) r.secret = true;

  const at = (x) => ({ path: x.path, file: relative(c.dir, x.path), line: x.line });
  return rows.map((r) => {
    const base = r.key.replace(/\[.*$/, ''), named = c.texts.get(r.key) || c.texts.get(base), under = c.prefixes.find((p) => { const k = keyOf(p.name); return r.key === k || r.key.startsWith(`${k}.`) || r.key.startsWith(`${k}[`); });
    const read = r.reads[0] || readBy.get(base)?.[0] || under || named || null, isRead = !!read || used.has(r.key);
    const fromTable = envs.some((e) => e.layers.table.has(r.key)), set = r.cells.filter((x) => x.state === 'set'), texts = [...new Set(set.map((x) => x.value))], outside = set.find((x) => x.outside)?.outside || '';
    let status;
    if (!isRead && !LIBRARY.test(r.name) && (fromTable || groups.has(r.key.split('.')[0]))) status = 'unread';
    else if (r.cells.some((x) => x.state === 'unknown')) status = 'unknown';
    else if (!set.length) status = r.need !== 'start' ? 'unset' : VARIABLE.test(r.name) ? 'outside' : 'missing';
    else if (set.length < r.cells.length) status = r.need ? 'missing' : 'different';
    else if (texts.length > 1) status = r.sealed ? 'sealed' : outside ? 'outside' : 'different';
    else status = outside ? 'outside' : 'same';
    const value = (v) => (r.secret ? {} : { value: v.slice(0, LIMITS.text) });
    const shown = (x) => (x.state !== 'set' ? { state: x.state } : { state: 'set', source: x.source, label: x.label, wins: !!x.wins, ...(x.path && at(x)), ...value(x.value) });
    return { name: r.name, status, hidden: r.secret, need: r.need, outside: outside || (status === 'outside' ? r.name : ''), read: read && at(read), readBy: r.reads.length,
      fallbacks: r.fallbacks.map((x) => ({ ...at(x), ...value(x.fallback) })),
      // same: which of the values are equal, also where they aren't shown
      cells: r.cells.map((x) => ({ ...shown(x), ...(x.state === 'set' && { same: texts.indexOf(x.value) }) })), layers: r.layers.map((l) => ({ source: l.source, cells: l.cells.map(shown) })) };
  }).filter((r) => r.status !== 'unset' || r.readBy).sort((a, b) => a.name.localeCompare(b.name));
}

// environments: [{ id, name, profiles: 'a, b', file, connection }], table: { table, name, value, where } | null, order: SOURCES, strongest first, hide: [name with *]
async function check({ id, root, service, environments, table, order, hide }) {
  const list = Array.isArray(environments) ? environments : [], sources = [...new Set((order || []).filter((s) => SOURCES.includes(s)))]; for (const s of SOURCES) if (!sources.includes(s)) sources.push(s);
  if (!list.length) throw new Error('Add an environment to compare');
  const sql = table ? tableSql(table) : ''; if (sql) db.checkStatement(sql);
  const c = await collect({ root, service });
  if (c.services.length > 1 && !c.service) return { ok: false, kind: 'services', services: c.services, error: `There are ${c.services.length} programs in this folder. Choose the one to check.` };
  const envs = await Promise.all(list.map((e, i) => readEnvironment(c, e, { id: `${id}:${i}`, table, sql }))), rows = compare(c, envs, { order: sources, hide: (hide || []).filter(Boolean) });
  return { ok: true, at: Date.now(), root: c.dir, environments: envs.map(({ id: of, name, profiles }) => ({ id: of, name, profiles })), rows, warnings: [...new Set([...c.warnings, ...envs.flatMap((e) => e.warnings)])], files: c.files.length };
}

// op: 'look' what is in the folder | 'check' | 'cancel'
async function settingsCheck({ op, ...args }) {
  try {
    if (op === 'look') return await look(args);
    if (op === 'check') return await check(args);
    if (op === 'cancel') { for (let i = 0; i < 50; i++) db.cancel(`${args.id}:${i}`); return { ok: true }; }
    return { ok: false, error: 'Unknown request' };
  } catch (err) { return { ok: false, error: err.message }; }
}
const register = (ipcMain) => ipcMain.handle('settings-check', (_e, args) => settingsCheck(args || {}));

module.exports = { settingsCheck, register };
