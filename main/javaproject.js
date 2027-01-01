'use strict';
// A Java program's folder: the JDKs of this computer, what its build tool puts on its classpath, and its settings for Hibernate.
// Maven and Gradle are started offline here, unless the person asked for a build. Must not require Electron at load time.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findJcmd } = require('./threaddump');
const { replaceFile } = require('./fsutil');
const { withSettings } = require('./maven');
const { parseSettings, conditionOf } = require('./settingsfiles');
const { placeholders } = require('./codesettings');

const WIN = process.platform === 'win32', LATE_MS = 120_000, BUILD_MS = 15 * 60_000;
const BUILD_FILES = ['pom.xml', 'build.gradle', 'build.gradle.kts'], ROOT_FILES = ['settings.gradle', 'settings.gradle.kts'];
const is = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }, isDir = (file) => { try { return fs.statSync(file).isDirectory(); } catch { return false; } };
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const failed = (kind, message, more) => Object.assign(new Error(message), { kind, ...more });

// Runs a program. line: a command line for the shell instead of args. → { code, out, err }; running: where its process is kept, to stop it
function run(cmd, { args = null, cwd, env = process.env, input = '', timeout = LATE_MS, running = null } = {}) {
  return new Promise((resolve, reject) => {
    const own = !WIN, child = args ? spawn(cmd, args, { cwd, env, windowsHide: true, detached: own }) : spawn(cmd, { cwd, env, shell: true, windowsHide: true, detached: own });
    let out = '', err = '', late = false; const add = (s, x) => (s.length < 64e6 ? s + x : s);
    const stop = () => { try { if (WIN) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }); else process.kill(-child.pid, 'SIGKILL'); } catch { /* it has ended */ } };
    const timer = setTimeout(() => { late = true; stop(); }, timeout);
    if (running) { running.stop = () => { running.canceled = true; stop(); }; if (running.canceled) stop(); }
    child.stdout.setEncoding('utf8').on('data', (x) => { out = add(out, x); }); child.stderr.setEncoding('utf8').on('data', (x) => { err = add(err, x); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); if (running?.canceled) reject(failed('canceled', 'Canceled')); else if (late) reject(failed('late', `${path.basename(cmd.split(' ')[0])} took too long`)); else resolve({ code, out, err }); });
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}

// ---- where the program is
// The folder with the build file nearest to a file, and the one that holds all of its modules → { module, root, tool: 'maven' | 'gradle' } | null
function projectOf(from) {
  let dir = isDir(from) ? from : path.dirname(from), module = '', tool = '', root = '';
  for (; ; dir = path.dirname(dir)) {
    const has = BUILD_FILES.find((f) => is(path.join(dir, f)));
    if (!module && has) { module = root = dir; tool = has === 'pom.xml' ? 'maven' : 'gradle'; } else if (module && tool === 'maven' && has === 'pom.xml' && modulesIn(dir).some((m) => root === m || root.startsWith(m + path.sep))) root = dir;
    if (module && tool === 'gradle' && ROOT_FILES.some((f) => is(path.join(dir, f)))) { root = dir; break; }
    if (path.dirname(dir) === dir || fs.existsSync(path.join(dir, '.git'))) break;
  }
  return module ? { module, root, tool } : null;
}
const modulesIn = (dir) => [...read(path.join(dir, 'pom.xml')).replace(/<!--[\s\S]*?-->/g, '').matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)].map((m) => path.resolve(dir, m[1].replace(/[\\/]pom\.xml$/, '')));
// Every Maven module below a folder → [folder]
function mavenModules(root, out = []) { if (out.length > 500 || out.includes(root) || !is(path.join(root, 'pom.xml'))) return out; out.push(root); for (const m of modulesIn(root)) mavenModules(m, out); return out; }
const artifactOf = (dir) => /<artifactId>\s*([^<]+?)\s*<\/artifactId>/.exec(read(path.join(dir, 'pom.xml')).replace(/<!--[\s\S]*?-->|<parent>[\s\S]*?<\/parent>/g, ''))?.[1] || '';

// ---- Java
const jdks = async (homes) => (await findJcmd(homes)).map((file) => path.dirname(path.dirname(file)));
const bin = (home, name) => path.join(home, 'bin', WIN ? `${name}.exe` : name);

// ---- the classpath
// A folder's name in a command for the shell. sh reads $(…), `…` and \ in double quotes too.
const quoted = (s) => (WIN || !/["$`\\]/.test(s) ? `"${s}"` : `'${s.replaceAll("'", "'\\''")}'`);
// A wrapper that comes with the project first. → a command for the shell
function toolOf({ root, module, tool }) {
  const names = tool === 'maven' ? (WIN ? ['mvnw.cmd', 'mvnw.bat'] : ['mvnw']) : WIN ? ['gradlew.bat'] : ['gradlew'];
  for (const dir of [module, root]) for (const n of names) if (is(path.join(dir, n))) { const f = path.join(dir, n); let runs = true; if (!WIN) try { fs.accessSync(f, fs.constants.X_OK); } catch { runs = false; } return `${runs ? '' : 'sh '}${quoted(f)}`; }
  return tool === 'maven' ? 'mvn' : 'gradle';
}
const CLASSPATH = 'org.apache.maven.plugins:maven-dependency-plugin:build-classpath';
const gradleScript = (marker) => `allprojects { p ->
  p.afterEvaluate {
    if (p.plugins.hasPlugin('java')) {
      def files = p.sourceSets.main.runtimeClasspath
      p.tasks.create('awClasspath') { doLast { files.files.each { println '${marker}' + it.absolutePath } } }
    }
  }
}
`;
const tail = (text) => { const lines = text.split(/\r?\n/).filter((l) => l.trim()), bad = lines.filter((l) => /^\[ERROR\]|^\* What went wrong|^> |error:|^e: /i.test(l)).map((l) => l.replace(/^\[ERROR\]\s*/, '')).filter((l) => l && !/^(->|To see the full|Re-run Maven|For more information|\[Help|After correcting|mvn <args>|> (Run with|Get more help))/.test(l)); return (bad.length ? bad.slice(0, 12) : lines.slice(-12)).join('\n').slice(0, 3000); };
const MISSING = /offline mode|No cached version|has not been downloaded|could not be resolved|Could not (find|resolve|transfer)|PluginResolution|No plugin found|no such host/i;

// A module that the program is built with is read from its own classes: a jar of it may be older, or not there.
function ownClasses(files, project) {
  const mods = project.tool === 'maven' ? mavenModules(project.root).filter((d) => d !== project.module).map((d) => [artifactOf(d), path.join(d, 'target', 'classes')]) : [];
  return files.flatMap((f) => {
    if (!/\.jar$/i.test(f)) return [f];
    const m = mods.find(([id, dir]) => id && path.basename(f).startsWith(`${id}-`) && path.basename(path.dirname(path.dirname(f))) === id && isDir(dir)); if (m) return [m[1]];
    const g = project.tool === 'gradle' && /^(.*)[\\/]build[\\/]libs[\\/][^\\/]+\.jar$/.exec(f); if (!g || !f.startsWith(project.root + path.sep)) return [f];
    const own = ['java', 'kotlin', 'groovy'].map((l) => path.join(g[1], 'build', 'classes', l, 'main')).concat(path.join(g[1], 'build', 'resources', 'main')).filter(isDir); return own.length ? own : [f];
  });
}
const known = new Map(); // module → { stamp, files }; also in `keep`, since a program of several modules may have to be built for it
function stampOf(project) {
  const files = []; for (let d = project.module; ; d = path.dirname(d)) { files.push(...[...BUILD_FILES, ...ROOT_FILES, 'gradle.properties', path.join('gradle', 'libs.versions.toml')].map((f) => path.join(d, f))); if (d === project.root || path.dirname(d) === d) break; }
  if (project.tool === 'maven') files.push(...mavenModules(project.root).map((d) => path.join(d, 'pom.xml')));
  return files.map((f) => { try { const s = fs.statSync(f); return `${f}:${s.size}:${s.mtimeMs}`; } catch { return ''; } }).join('|');
}
// → [folder or jar]. build: compile it first, online too, as the person asked
async function classpath(project, { build = false, home = '', mavenSettings = '', tmp = os.tmpdir(), keep = '', running = null } = {}) {
  const stamp = stampOf(project), kept = () => { try { return keep ? JSON.parse(read(keep)) : {}; } catch { return {}; } }, had = known.get(project.module) || kept()[project.module]; if (!build && had?.stamp === stamp && had.files.every((f) => fs.existsSync(f))) return had.files;
  const dir = fs.mkdtempSync(path.join(tmp, 'aw-classpath-')), env = { ...process.env, ...(home && { JAVA_HOME: home }) }, cmd = toolOf(project), timeout = build ? BUILD_MS : LATE_MS; let files = [], r;
  try {
    if (project.tool === 'maven') {
      const to = path.join(dir, 'classpath.txt'), several = project.root !== project.module;
      const args = (goals, all) => `${cmd} -B ${build ? '' : '-o '}${all ? `-pl ${quoted(path.relative(project.root, project.module).split(path.sep).join('/'))} -am ` : ''}${goals} ${CLASSPATH} -DincludeScope=runtime "-Dmdep.outputFile=${to}" -DskipTests`;
      const at = (all) => ({ cwd: all ? project.root : project.module, env, timeout, running });
      r = await run(withSettings(args(build ? 'compile' : '', build && several), { settings: mavenSettings, shell: WIN ? 'cmd' : '', cwd: project.module }), at(build && several));
      if (r.code === 0 && is(to)) files = [path.join(project.module, 'target', 'classes'), ...read(to).trim().split(path.delimiter).filter(Boolean)];
    } else {
      const script = path.join(dir, 'aw.init.gradle'), marker = 'AW-CLASSPATH '; fs.writeFileSync(script, gradleScript(marker));
      const name = path.relative(project.root, project.module).split(path.sep).filter(Boolean).map((x) => `:${x}`).join(''), on = { cwd: project.root, env, timeout, running }, go = (task) => run(`${cmd} ${build ? '' : '--offline '}--console=plain --no-configuration-cache -q -I "${script}" ${quoted(task)}`, on);
      r = build ? await go(`${name}:classes`) : { code: 0 }; if (r.code === 0) r = await go(`${name}:awClasspath`);
      if (r.code === 0) files = r.out.split(/\r?\n/).filter((l) => l.startsWith(marker)).map((l) => l.slice(marker.length));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const what = project.tool === 'maven' ? 'Maven' : 'Gradle';
  if (!files.length) {
    const said = `${r.out || ''}\n${r.err || ''}`;
    if (r.code === 127 || /is not recognized as|command not found|: not found/.test(r.err || '')) throw failed('tool', `${what} wasn't found. Put it on your PATH, or add its wrapper (${project.tool === 'maven' ? 'mvnw' : 'gradlew'}) to the project.`);
    throw failed(!build && MISSING.test(said) ? 'build' : 'tool', !build && MISSING.test(said) ? `${what} doesn't have all it needs on this computer yet.` : `${what} ${build ? 'couldn\'t build the project' : 'couldn\'t say what the project needs'}.`, { detail: tail(said) });
  }
  files = ownClasses([...new Set(files)], project).filter((f) => fs.existsSync(f));
  known.set(project.module, { stamp, files });
  if (keep) try { fs.mkdirSync(path.dirname(keep), { recursive: true, mode: 0o700 }); replaceFile(keep, JSON.stringify(Object.fromEntries(Object.entries({ ...kept(), [project.module]: { stamp, files } }).slice(-50)))); } catch { /* asked again next time */ }
  return files;
}

// ---- its settings for Hibernate
// From application.yml and .properties, without those of a profile → { hib: { 'hibernate.default_schema': … }, physical, implicit }
function hibernateSettings(module) {
  const all = new Map(), dir = path.join(module, 'src', 'main', 'resources');
  for (const d of [dir, path.join(dir, 'config'), path.join(module, 'config')]) for (const n of ['application.yml', 'application.yaml', 'application.properties']) {
    const text = read(path.join(d, n)); if (!text) continue;
    try { for (const doc of parseSettings(text, n)) if (!conditionOf(doc)) for (const [k, x] of doc) all.set(k, x.value); } catch { /* Spring couldn't read it either */ }
  }
  const fill = (v, deep = 0) => { let out = '', last = 0; for (const p of placeholders(v).filter((x) => !x.inner)) { const got = process.env[p.name] ?? all.get(p.name) ?? p.fallback; if (got === null || got === undefined || deep > 5) return null; const t = fill(String(got), deep + 1); if (t === null) return null; out += v.slice(last, p.at) + t; last = p.end; } return out + v.slice(last); };
  const get = (...names) => { for (const n of names) { const v = all.get(n); if (v) return fill(String(v)); } return null; }, hib = {};
  for (const [k, v] of all) { const m = /^spring\.jpa\.properties\.(hibernate\..+)$/.exec(k), t = m && v !== '' && v !== null ? fill(String(v)) : null; if (t !== null) hib[m[1]] = t; }
  const platform = get('spring.jpa.database-platform', 'spring.jpa.databasePlatform'); if (platform) hib['hibernate.dialect'] = platform;
  return { hib, physical: get('spring.jpa.hibernate.naming.physical-strategy', 'spring.jpa.hibernate.naming.physicalStrategy', 'spring.jpa.properties.hibernate.physical_naming_strategy'), implicit: get('spring.jpa.hibernate.naming.implicit-strategy', 'spring.jpa.hibernate.naming.implicitStrategy', 'spring.jpa.properties.hibernate.implicit_naming_strategy') };
}

module.exports = { projectOf, classpath, hibernateSettings, jdks, bin, run, failed, isDir, toolOf };
