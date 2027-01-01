'use strict';
// Which changed lines no test runs (renderer/app/coverage.js): reads the reports JaCoCo leaves in the build folders and holds them against
// what a branch changes. Reports are only read; making one is the user's own build, whose command commandFor() puts together.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const path = require('path');
const { run, topOf, refArg, DIFF } = require('./gitrepo');
const { reading } = require('./gitcompare');
const { replaceFile } = require('./fsutil');

const JACOCO = '0.8.16'; // for a Maven build that doesn't have the plugin itself
const CODE = /\.(java|kt|groovy|scala)$/i, TESTS = /(^|\/)src\/(test\w*|\w*Test)\//;
const SKIP = new Set(['node_modules', 'dist', 'out', 'bin', 'obj', 'coverage', 'venv', '__pycache__', 'vendor']);
const BUILDS = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'];
const MAX_ENTRIES = 60000, MAX_REPORT = 300 * 1024 * 1024, LATER = 5000;
const dirs = (dir) => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
const statOf = (file) => fs.promises.stat(file).catch(() => null);

// The modules below top and what their builds left → [{ dir: from top, with /, builds: [file name], xml: [{ file, at }], other: when a run left data but no XML | 0 }]
async function modulesIn(top) {
  const out = [], queue = ['']; let seen = 0;
  while (queue.length && seen < MAX_ENTRIES) {
    const dir = queue.shift(), list = await dirs(path.join(top, dir)); seen += list.length;
    const names = new Set(list.map((e) => e.name)), builds = BUILDS.filter((b) => names.has(b));
    if (builds.length) out.push({ dir, builds, ...await leftIn(path.join(top, dir), names) });
    for (const e of list) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name) && !(builds.length && ['src', 'target', 'build'].includes(e.name))) queue.push(dir ? `${dir}/${e.name}` : e.name);
  }
  return out;
}
async function leftIn(dir, names) {
  const xml = []; let other = 0;
  const look = async (folder, ext) => { for (const e of await dirs(folder)) if (e.isFile() && e.name.endsWith(ext)) { const file = path.join(folder, e.name), s = await statOf(file); if (s && ext === '.xml') xml.push({ file, at: s.mtimeMs, size: s.size }); else if (s) other = Math.max(other, s.mtimeMs); } };
  if (names.has('target')) { await look(path.join(dir, 'target'), '.exec'); for (const e of await dirs(path.join(dir, 'target', 'site'))) if (e.isDirectory() && e.name.startsWith('jacoco')) await look(path.join(dir, 'target', 'site', e.name), '.xml'); }
  if (names.has('build')) { await look(path.join(dir, 'build', 'jacoco'), '.exec'); const reports = path.join(dir, 'build', 'reports', 'jacoco'); await look(reports, '.xml'); for (const e of await dirs(reports)) if (e.isDirectory()) await look(path.join(reports, e.name), '.xml'); }
  return { xml, other };
}

const attr = (text, name) => { const m = new RegExp(`\\b${name}="(\\d+)"`).exec(text); return m ? +m[1] : 0; };
// One report, for the files that are asked for. A report can be very large, so only those files' parts of it are taken apart.
// → { ran: when its tests ran, files: Map of path → Map of line → { hit, ways: branches taken, all: branches there are } } | null when it isn't JaCoCo's
function readReport(text, wanted, at = 0) {
  if (!/<report\s+name=|JACOCO\/\/DTD/.test(text.slice(0, 2000))) return null;
  const files = new Map(); let ran = 0;
  for (let i = text.indexOf('<sessioninfo '); i >= 0; i = text.indexOf('<sessioninfo ', i + 1)) ran = Math.max(ran, attr(text.slice(i, text.indexOf('>', i)), 'start'));
  for (let i = text.indexOf('<package name="'); i >= 0;) {
    const open = i + 15, pkg = text.slice(open, text.indexOf('"', open)), next = text.indexOf('</package>', open), end = next < 0 ? text.length : next;
    for (const f of wanted) {
      const slash = f.lastIndexOf('/'), name = f.slice(slash + 1); if (!`/${f.slice(0, Math.max(slash, 0))}`.endsWith(`/${pkg}`)) continue;
      const from = text.indexOf(`<sourcefile name="${name}"`, open); if (from < 0 || from > end) continue;
      const lines = files.get(f) || new Map(), part = text.slice(from, text.indexOf('</sourcefile>', from));
      for (const m of part.matchAll(/<line ([^>]*)>/g)) { const ways = attr(m[1], 'cb'); add(lines, attr(m[1], 'nr'), { hit: attr(m[1], 'ci') > 0, ways, all: ways + attr(m[1], 'mb') }); }
      if (lines.size) files.set(f, lines);
    }
    i = text.indexOf('<package name="', end);
  }
  return { ran: ran || at, files };
}
// What several reports say of a line, such as those of unit and of integration tests: at least what the best one says
function add(lines, n, x) { const was = lines.get(n); lines.set(n, was ? { hit: was.hit || x.hit, ways: Math.max(was.ways, x.ways), all: Math.max(was.all, x.all) } : x); }

// `git diff -U0` of several files → Map of path → [added line numbers]
function addedLines(patch) {
  const out = new Map(); let file = '', left = 0, n = 0;
  for (const l of patch.split('\n')) {
    if (left > 0) { if (l[0] === '+') out.get(file)?.push(n++); if (l[0] === '+' || l[0] === '-') left--; continue; }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (hunk) { left = Number(hunk[1] ?? 1) + Number(hunk[3] ?? 1); n = +hunk[2]; } else if (l.startsWith('+++ ')) { file = l.slice(4).replace(/\t$/, '').replace(/^b\//, ''); if (file !== '/dev/null') out.set(file, []); }
  }
  return out;
}

// a, b, from, to: the sides and the commits of compareBranches(). The build is the one in b's clone.
// → { build: 'maven' | 'gradle' | '', state: 'ok' | 'none' (no report) | 'noxml' (tests left data, but no report that can be read) | 'elsewhere' (to isn't what is checked out) | 'nothing' (no code changed),
//     ran: when the tests ran, later: tests ran again since, without a report, total, untested, partly (counts of changed lines),
//     files: [{ path, state: 'ok' | 'changed' (written since the tests ran) | 'edited' (differs from the commit) | 'absent' (in no report), lines: [[line, 'yes' | 'part' | 'no', ways, all]] }] }
async function coverage({ a, b, from, to, spaces = true }) {
  const top = await topOf(b.folder), modules = await modulesIn(top), build = buildOf(modules), none = { build, ran: 0, later: false, total: 0, untested: 0, partly: 0, files: [] };
  if (!build) return { ...none, state: 'none' };
  const [x, y] = [from, to].map((name) => refArg({ kind: 'commit', name })), globs = ['--', '*.java', '*.kt', '*.groovy', '*.scala'], loose = { literal: false, ...await reading(top, [a, b]) };
  const [patch, head, differs] = await Promise.all([run(top, [...DIFF, '-U0', ...(spaces ? [] : ['-w']), x, y, ...globs], loose), run(top, ['rev-parse', '-q', '--verify', 'HEAD'], { okCodes: [0, 1] }), run(top, ['--no-optional-locks', 'diff', '--no-ext-diff', '--name-only', '-z', y, ...globs], loose)]);
  const added = new Map([...addedLines(patch)].filter(([f, l]) => CODE.test(f) && !TESTS.test(f) && l.length)); if (!added.size) return { ...none, state: 'nothing' };
  if (head.trim() !== to) return { ...none, state: 'elsewhere' };
  const xml = modules.flatMap((m) => m.xml.map((r) => ({ ...r, dir: m.dir }))), other = Math.max(0, ...modules.map((m) => m.other));
  if (!xml.length) return { ...none, state: other ? 'noxml' : 'none' };
  const wanted = [...added.keys()], reports = [];
  for (const r of xml) if (r.size <= MAX_REPORT) { const got = readReport(await fs.promises.readFile(r.file, 'utf8').catch(() => ''), wanted, r.at); if (got) reports.push({ ...r, ...got }); }
  if (!reports.length) return { ...none, state: 'none' };
  const edited = new Set(differs.split('\0')), ran = Math.max(...reports.map((r) => r.ran)), files = [];
  for (const [file, numbers] of added) {
    const about = reports.filter((r) => r.files.has(file)), own = about.filter((r) => !r.dir || file.startsWith(`${r.dir}/`));
    const use = own.length ? own : about; // a report of all modules together can lie in a module of its own
    if (!use.length) { files.push({ path: file, state: 'absent', lines: [] }); continue; }
    if (edited.has(file)) { files.push({ path: file, state: 'edited', lines: [] }); continue; }
    const written = (await statOf(path.join(top, file)))?.mtimeMs || 0, fresh = use.filter((r) => r.ran >= written);
    if (!fresh.length) { files.push({ path: file, state: 'changed', lines: [] }); continue; }
    const lines = new Map(); for (const r of fresh) for (const [n, l] of r.files.get(file)) add(lines, n, l);
    files.push({ path: file, state: 'ok', lines: numbers.filter((n) => lines.has(n)).map((n) => { const l = lines.get(n); return [n, !l.hit ? 'no' : l.ways < l.all ? 'part' : 'yes', l.ways, l.all]; }) });
  }
  const all = files.flatMap((f) => f.lines), count = (k) => all.filter((l) => l[1] === k).length;
  return { build, state: 'ok', ran, later: modules.some((m) => m.other > Math.max(0, ...xml.map((r) => r.at)) + LATER), total: all.length, untested: count('no'), partly: count('part'), files };
}

// ---- the command that makes a report
const buildOf = (modules) => (!modules.length ? '' : modules[0].builds.includes('pom.xml') ? 'maven' : 'gradle'); // the uppermost one's
// Switches the reports on for one run, so that no build file has to change
const INIT = `// Written by API Workbench: turns on JaCoCo's XML reports for one run, without changing the build files.
allprojects { p ->
    p.plugins.withId('java') { p.pluginManager.apply('jacoco') }
    p.afterEvaluate { p.tasks.withType(JacocoReport).configureEach { r -> r.reports { xml.required.set(true) } } }
}
`;
// dir: the app's own folder, for that file → { command, cwd } ('' when there is no Maven or Gradle build)
async function commandFor({ folder, dir }, win = process.platform === 'win32') {
  const top = await topOf(folder).catch(() => folder), below = await modulesIn(folder), modules = below.length ? below : await modulesIn(top), build = buildOf(modules); if (!build) return { command: '', cwd: '' };
  const base = below.length ? folder : top, cwd = path.join(base, modules[0].dir);
  const wrapper = (unix, windows, plain) => { for (let d = cwd; ; d = path.dirname(d)) { if (fs.existsSync(path.join(d, win ? windows : unix))) return win ? (d === cwd ? windows : `"${path.join(d, windows)}"`) : `${path.relative(cwd, d) || '.'}/${unix}`; if (path.relative(top, d) === '' || path.dirname(d) === d) return plain; } };
  if (build === 'maven') {
    const poms = await Promise.all(modules.filter((m) => m.builds.includes('pom.xml')).slice(0, 200).map((m) => fs.promises.readFile(path.join(base, m.dir, 'pom.xml'), 'utf8').catch(() => '')));
    const plugin = `org.jacoco:jacoco-maven-plugin:${JACOCO}`, has = poms.some((t) => t.includes('jacoco-maven-plugin'));
    return { command: `${wrapper('mvnw', 'mvnw.cmd', 'mvn')} ${has ? 'test jacoco:report' : `${plugin}:prepare-agent test ${plugin}:report`}`, cwd };
  }
  const file = path.join(dir, 'coverage.init.gradle');
  if (await fs.promises.readFile(file, 'utf8').catch(() => '') !== INIT) replaceFile(file, INIT, { mode: 0o600 });
  return { command: `${wrapper('gradlew', 'gradlew.bat', 'gradle')} -I "${file}" test jacocoTestReport`, cwd };
}

module.exports = { coverage, commandFor, readReport, addedLines };
