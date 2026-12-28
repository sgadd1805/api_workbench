'use strict';
// For "Fix it with Claude" on a task that failed (renderer/app/buildfix.js): finds the source files that the output of a build names, and
// makes the command that runs one test again. Nothing is changed or run here.
// Must not require Electron at load time (tests run it in plain Node).
const fs = require('fs');
const os = require('os');
const path = require('path');

const SKIP = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'bin', 'obj', 'coverage', 'venv', '__pycache__', 'vendor']);
const CODE = 'java|kts?|groovy|scala|[cm]?[jt]sx?|vue|py|go|rs|cs|rb|php|swift|sql|graphqls?|proto|ya?ml|properties|xml|gradle|json';
const MAX_ENTRIES = 60000, MAX_FILES = 8, MAX_NAMED = 400;
const slash = (p) => p.split(path.sep).join('/');

// Every code file below root → [path from root, with /]. Links aren't followed, so nothing outside is found.
async function listCode(root) {
  const out = [], ends = new RegExp(`\\.(${CODE})$`, 'i'), dirs = ['']; let seen = 0;
  while (dirs.length && seen < MAX_ENTRIES) {
    const dir = dirs.shift();
    for (const e of await fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])) {
      seen++;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!e.name.startsWith('.') && !SKIP.has(e.name)) dirs.push(rel); } else if (e.isFile() && ends.test(e.name)) out.push(rel);
    }
  }
  return out;
}

// What the output names → [{ file: a path or a file's name, in: its package as a path | '', type: a class instead of a file, line }], in order
function named(lines) {
  const out = [], add = (x) => { if (out.length < MAX_NAMED) out.push({ file: '', in: '', type: '', line: 0, ...x }); };
  const at = new RegExp(`((?:(?<!\\w)[A-Za-z]:)?[\\w.@+\\-/\\\\]*[\\w\\-]\\.(?:${CODE}))(?::\\[?|\\()(\\d+)`, 'g');
  for (const raw of lines) {
    const l = raw.slice(0, 2000), frame = /\bat\s+(?:[\w.\-]+\/)*([\w$.]+)\.[\w$<>]+\(([\w$]+\.\w+):(\d+)\)/.exec(l);
    if (frame) { add({ file: frame[2], in: frame[1].split('.').slice(0, -1).join('/'), line: +frame[3] }); continue; }
    for (const m of l.matchAll(at)) add({ file: m[1].replace(/\\/g, '/'), line: +m[2] });
    // Surefire's and Gradle's own words for a test: "OrderTest.total:37 expected …", "OrderTest > total() FAILED"
    const test = /^\s*(?:\[ERROR\]\s+)?(?:Failures?:\s*|Errors?:\s*)?((?:[a-z][\w]*\.)*[A-Z][\w$]*)(?:\.[\w$]+(?:\([^)]*\))?:(\d+)|\s+>\s.*\bFAILED\b|\.[\w$]+\s.*<<< (?:FAILURE|ERROR)!)/.exec(l);
    if (test) { const parts = test[1].split('.'); add({ type: parts.pop().split('$')[0], in: parts.join('/'), line: +test[2] || 0 }); }
  }
  return out;
}

// root: the folder the files have to be in; cwd: where the command ran; lines: its output
// → { files: [{ path (from root), full, lines: [number] }] }, the first named first, and the class a test is for after its test
async function find({ root, cwd, lines }) {
  const top = await fs.promises.realpath(path.resolve(root || cwd));
  if (top === path.parse(top).root || top === await fs.promises.realpath(os.homedir()).catch(() => '')) throw new Error('This task runs in your home folder. Set the folder of its code in the task\'s settings first.');
  const base = await fs.promises.realpath(path.resolve(cwd || top)), all = await listCode(top), known = new Set(all), byName = new Map(), found = new Map();
  for (const p of all) { const n = p.slice(p.lastIndexOf('/') + 1); if (!byName.has(n)) byName.set(n, []); byName.get(n).push(p); }
  const inTop = (p) => { const rel = slash(path.relative(top, p)); return known.has(rel) ? rel : ''; };
  const one = (list, dir) => { const l = (list || []).filter((p) => !dir || `/${p}`.includes(`/${dir}/`)); return l.length === 1 ? l[0] : ''; };
  const pick = (x) => {
    if (x.type) { for (const ext of ['java', 'kt', 'groovy', 'scala']) { const p = one(byName.get(`${x.type}.${ext}`), x.in); if (p) return p; } return ''; }
    if (x.file.includes('/')) {
      const there = inTop(path.resolve(base, x.file)); if (there) return there;
      // A path that starts elsewhere (in a container, or cut at a space in a folder's name): the longest end of it that is a file here
      for (let parts = x.file.split('/').filter((s) => s && s !== '.'); parts.length > 1; parts = parts.slice(1)) { const end = parts.join('/'), p = known.has(end) ? end : one(all.filter((f) => f.endsWith(`/${end}`)), ''); if (p) return p; }
      return '';
    }
    return one(byName.get(x.file), x.in) || inTop(path.resolve(base, x.file));
  };
  const add = (p, line) => { if (!found.has(p)) { if (found.size >= MAX_FILES) return; found.set(p, new Set()); } if (line) found.get(p).add(line); };
  for (const x of named(lines)) { const p = pick(x); if (p) add(p, x.line); }
  for (const p of [...found.keys()]) {
    const m = /^(.*?)(?:Tests?|IT|Spec)\.(\w+)$/.exec(p.slice(p.lastIndexOf('/') + 1)), of = m?.[1] && one(byName.get(`${m[1]}.${m[2]}`), '');
    if (of) add(of, 0);
  }
  if (!found.size) for (const n of ['pom.xml', 'build.gradle', 'build.gradle.kts', 'package.json']) { const p = inTop(path.join(base, n)); if (p) { add(p, 0); break; } }
  return { files: [...found].map(([p, l]) => ({ path: p, full: path.join(top, p), lines: [...l].sort((a, b) => a - b) })) };
}

const NAME = /^[A-Za-z_]\w*$/; // Claude chose these words and they go into a command line, so nothing else gets through
const LAUNCH = /^\s*((?:\.[\\/]|(?:\.\.[\\/])+)?(mvnw?|gradlew?)(?:\.cmd|\.bat)?)(?=\s|$)/;
// The task's own options that the test needs too (settings file, profiles, properties, offline …), as they were written → text, or null when they move the build elsewhere
function keptOptions(rest, maven) {
  const words = rest.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || [], out = [], takesNext = maven ? /^(-s|--settings|-gs|--global-settings|-P|--activate-profiles|-D|--define|-t|--toolchains)$/ : /^(-I|--init-script|-P|-D|-g|--gradle-user-home)$/;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (maven ? /^(-f|--file|-pl|--projects|-rf|--resume-from)/.test(w) : /^(-p|--project-dir|-b|--build-file|-c|--settings-file|--tests|-x|--exclude-task)(=|$)/.test(w)) return null;
    if (/^-D(test|it\.test|skipTests|skipITs|maven\.test\.skip|failIfNoTests|surefire\.\w+)(=|$)/.test(w)) continue;
    if (takesNext.test(w)) { if (words[i + 1]) out.push(w, words[++i]); } else if (/^(-[PDs]\S|--settings=|--global-settings=|--init-script=|-o$|--offline$|-B$|--batch-mode$|--no-daemon$|-nsu$|-ntp$|--no-transfer-progress$)/.test(w)) out.push(w);
  }
  return out.map((w) => ` ${w}`).join('');
}
// command: the task's; file: the test's, from root; test: { type, method } → { command }, '' when there is no safe way to run just that one
function testCommand({ command, root, cwd, file, test }) {
  const m = LAUNCH.exec(command || ''), none = { command: '' };
  if (!m || /[;&|<>\n`$]/.test(command) || !NAME.test(test?.type || '') || (test.method && !NAME.test(test.method))) return none;
  if (!/(^|\/)src\/\w*test\w*\//i.test(file) || path.posix.basename(file).replace(/\.\w+$/, '') !== test.type || /IT$/.test(test.type)) return none; // *IT runs in another phase
  const maven = m[2].startsWith('mvn'), marks = maven ? ['pom.xml'] : ['build.gradle', 'build.gradle.kts'], top = path.resolve(root), from = path.resolve(cwd || root);
  let dir = path.dirname(path.join(top, file));
  while (!marks.some((x) => fs.existsSync(path.join(dir, x)))) { const up = path.dirname(dir); if (dir === top || up === dir) return none; dir = up; }
  const rel = slash(path.relative(from, dir)); if (rel && (rel.startsWith('..') || !/^[\w\-./]+$/.test(rel) || rel.startsWith('-'))) return none;
  const kept = keptOptions(command.slice(m[0].length), maven); if (kept === null) return none;
  if (maven) return { command: `${m[1]}${kept}${rel ? ` -pl ${rel} -am` : ''} -Dtest=${test.type}${test.method ? `#${test.method}` : ''} -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false test` };
  return { command: `${m[1]}${kept} ${rel ? `:${rel.split('/').join(':')}:` : ''}test --tests ${test.type}${test.method ? `.${test.method}` : ''}` };
}

const OPS = { find, test: async (o) => testCommand(o) };
async function buildFix({ op, ...args }) {
  try { if (!Object.hasOwn(OPS, op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...await OPS[op](args) }; } catch (err) { return { ok: false, error: err.code === 'ENOENT' ? 'The task\'s folder was not found' : err.message }; }
}

module.exports = { buildFix, find, named, testCommand };
