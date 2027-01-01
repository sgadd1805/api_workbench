// "JUnit test…" in the Code menu: a dialog that shows the request as a JUnit test (javatest.js makes it), to copy or to save with
// the project's tests. Reads the build file and the names of the tests that are there for its first suggestions.
import { copyText, esc } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { joinPath } from '../../shared/paths.js';
import { kindOf, tabFor } from '../store.js';
import { openModal } from '../modal.js';
import { javaTest, classNameFor, isClassName, isPackage, buildHints, testPlace } from '../javatest.js';
import { openFile } from './files.js';

const api = () => window.electronAPI;
const BUILD_FILES = ['pom.xml', 'build.gradle.kts', 'build.gradle'];

async function lookAround(folder) {
  if (!folder) return { ...buildHints(), ...testPlace() };
  const [builds, tests] = await Promise.all([
    Promise.all(BUILD_FILES.map((f) => api().projectFile('read', { path: joinPath(folder, f) }).catch(() => null))),
    api().fileIndex('find', { folder, query: 'src/test/java', limit: 200 }).catch(() => null)]);
  return { ...buildHints(builds.map((b) => (b?.ok && b.text) || '').join('\n')), ...testPlace(tests?.ok ? tests.paths : []) };
}

export async function openJavaTest(loc) {
  if (!['http', 'graphql'].includes(kindOf(loc.r))) return notify('Only HTTP and GraphQL requests can become a Java test', 'error');
  const folder = loc.p.codeFolder || '', hints = await lookAround(folder);
  show(loc, folder, hints, { className: classNameFor(loc.r.name), pkg: hints.pkg, root: hints.root, jackson: String(hints.jackson), to: folder ? 'project' : 'copy' });
}

const fileOf = (v) => [v.root.trim().replace(/[\\/]+$/, ''), ...v.pkg.trim().split('.'), `${v.className.trim()}.java`].filter(Boolean).join('/');
const wrong = (v) => (!isClassName(v.className.trim()) ? 'This class name can\'t be used in Java.' : !isPackage(v.pkg.trim()) ? 'This package name can\'t be used in Java.' : '');

function show(loc, folder, hints, first) {
  const status = tabFor(loc.r.id)?.response?.status || 0;
  const make = (v) => javaTest(loc, { className: v.className.trim(), pkg: v.pkg.trim(), jackson: Number(v.jackson), java: hints.java, status });
  const keys = ['className', 'pkg', 'root', 'jackson', 'to'];
  openModal({
    title: 'JUnit test from this request', wide: true, ok: 'Create',
    fields: [
      { key: 'className', label: 'Class', value: first.className, hint: 'The test calls the running service. A name that ends in IT keeps it out of “mvn test”.' },
      { key: 'pkg', label: 'Package', value: first.pkg, placeholder: 'com.example.orders' },
      { key: 'jackson', label: 'Jackson, which reads the body', type: 'select', value: first.jackson, options: [{ value: '2', label: 'Jackson 2 (com.fasterxml.jackson; Spring Boot 2 and 3)' }, { value: '3', label: 'Jackson 3 (tools.jackson; Spring Boot 4)' }] },
      { key: 'to', label: 'Where to', type: 'radio', inline: true, value: first.to, options: [{ value: 'copy', label: 'Copy' }, ...(folder ? [{ value: 'project', label: 'Save in the project' }] : []), { value: 'file', label: 'Save as…' }] },
      ...(folder ? [{ key: 'root', label: 'Folder of the tests', value: first.root, when: ['to', 'project'] }] : []),
      { key: 'about', label: 'What to know', type: 'note' },
      { key: 'code', label: 'The test', type: 'note' },
    ],
    follow(get, put) {
      const v = { ...first, ...Object.fromEntries(keys.filter((k) => k !== 'root' || folder).map((k) => [k, get(k)])) }, bad = wrong(v);
      if (bad) { put('about', `<span class="assert-fail">${bad}</span>`); put('code', ''); return; }
      const t = make(v);
      const lines = [
        ...(v.to === 'project' ? [`It will be saved as <code>${esc(fileOf(v))}</code>.`] : []),
        t.checks ? `${t.checks} ${t.checks === 1 ? 'check is' : 'checks are'} in it.` : 'The request has no checks that can go in, so the test only looks at the status.',
        ...(t.env.length ? [`Credentials are not in the code. Set ${t.env.map((x) => `<code>${esc(x)}</code>`).join(', ')} as ${t.env.length === 1 ? 'an environment variable' : 'environment variables'} before you run it.`] : []),
        ...(hints.java && hints.java < 11 ? [`<span class="warn-text">The test needs Java 11, and the project's build file says ${hints.java}.</span>`] : [])];
      put('about', `${lines.join('<br>')}${t.notes.length ? `<br><span class="warn-text">Not in the test:</span><ul>${t.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`);
      put('code', `<pre>${esc(t.code)}</pre>`);
    },
    async onOk(values) {
      const v = { ...first, ...values }, again = () => show(loc, folder, hints, v), bad = wrong(v);
      if (bad) { notify(bad, 'error'); return again(); }
      const { code } = make(v);
      if (v.to === 'copy') { copyText(code); return notify('Copied as a JUnit test'); }
      if (v.to === 'file') {
        const r = await api().saveTextFile(`${v.className.trim()}.java`, code);
        return r.ok ? notify(`Saved ${r.filePath}`) : r.canceled ? again() : notify(`Not saved: ${r.error}`, 'error');
      }
      // create refuses a file that is there, so nobody's test is replaced
      const path = joinPath(folder, fileOf(v)), made = await api().projectFile('create', { path });
      if (!made.ok) { notify(`Not saved: ${made.error}. Choose another class name.`, 'error'); return again(); }
      const r = await api().projectFile('write', { path, text: code, bom: false, seen: null });
      if (!r.ok) return notify(`Not saved: ${r.error}`, 'error');
      openFile(path); notify(`Saved ${fileOf(v)}`);
    },
  });
}
