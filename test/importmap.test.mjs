// index.html's import map: every package the file editor (renderer/app/codeeditor.js) and the terminal (xterm.js) need, where node_modules has it,
// and the hash that lets the page's policy accept it. After updating a package, copy what these tests say is right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const script = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1], { imports } = JSON.parse(script);
const PER_FILE = '@codemirror/legacy-modes';

test('the import map holds each package the editor uses, and those they use', () => {
  const need = {};
  const entry = (e) => (typeof e === 'string' ? e : e && (entry(e.import) || entry(e.default) || entry(e['.'])));
  const add = (name) => {
    if (need[name]) return;
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    need[name] = `./node_modules/${name}/${(entry(pkg.exports) || pkg.module || pkg.main).replace(/^\.\//, '')}`;
    for (const d of Object.keys(pkg.dependencies || {})) add(d);
  };
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const name of Object.keys(dependencies)) if (/^@(codemirror|lezer|xterm)\//.test(name) && name !== PER_FILE) add(name);
  need[`${PER_FILE}/`] = `./node_modules/${PER_FILE}/`;
  assert.deepEqual(Object.fromEntries(Object.entries(imports).sort()), Object.fromEntries(Object.entries(need).sort()));
  for (const file of Object.values(imports)) assert.ok(fs.existsSync(path.join(root, file)), file);
});

test('everything the editor imports is in the map', () => {
  const code = ['codeeditor', 'mdlive', 'mdrender', 'xterm'].map((f) => fs.readFileSync(path.join(root, `renderer/app/${f}.js`), 'utf8')).join('\n');
  for (const [, name] of code.matchAll(/(?:from|import\()\s*'([^.'][^']*)'/g)) assert.ok(imports[name], name);
  for (const [, file] of code.matchAll(/old\('([^']+)'/g)) assert.ok(fs.existsSync(path.join(root, imports[`${PER_FILE}/`], 'mode', file)), file);
});

test('the page\'s policy accepts the import map', () => {
  const hash = `sha256-${crypto.createHash('sha256').update(script.replaceAll('\r\n', '\n')).digest('base64')}`;
  assert.ok(html.includes(`'${hash}'`), `script-src needs '${hash}'`);
});
