// Collects the pages of the Electron app, and the packages they import, in rust/dist (run by app/build.rs).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), dist = path.join(root, 'rust', 'dist');
// Tauri takes no folder named node_modules.
const moved = (rel) => rel.replace(/^(\.\/)?node_modules/, '$1packages');
const copy = (rel) => fs.cpSync(path.join(root, rel), path.join(dist, moved(rel)), { recursive: true, filter: (f) => !/\.(map|d\.ts)$/.test(f) });
if (!fs.existsSync(path.join(root, 'node_modules', '@codemirror'))) { console.error('Run npm ci first: the pages use packages from node_modules'); process.exit(1); }

fs.rmSync(dist, { recursive: true, force: true });
// secrets.js and history.js: the page takes secrets out of History entries with them (app/bridge.js).
for (const rel of ['renderer', 'styles', 'assets', 'main/secrets.js', 'main/history.js']) copy(rel);

const IMPORT_MAP = /(<script type="importmap">)([\s\S]*?)(<\/script>)/;
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const { imports } = JSON.parse(IMPORT_MAP.exec(html)[2]);
const files = [...Object.values(imports), ...[...html.matchAll(/href="(node_modules\/[^"]+)"/g)].map((m) => m[1])];
for (const rel of files) copy(rel);
for (const name of new Set(files.map((f) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f)[1]))) {
  const dir = path.join('node_modules', name), license = fs.readdirSync(path.join(root, dir)).find((f) => /^licen[cs]e/i.test(f));
  if (license) copy(path.join(dir, license));
}

// The calls to the Rust side go to an address of their own, which the pages' policy has to allow. It names the import
// map by its hash.
const hash = (map) => `'sha256-${createHash('sha256').update(map).digest('base64')}'`;
for (const page of ['index.html', 'tools.html', 'notes.html']) {
  const policy = "default-src 'self';";
  let text = fs.readFileSync(path.join(root, page), 'utf8').replaceAll('\r\n', '\n'); // Git on Windows; a browser hashes it this way too
  if (!text.includes(policy)) throw new Error(`${page}: no content security policy with ${policy}`);
  const before = IMPORT_MAP.exec(text)?.[2];
  text = text.replace(policy, `${policy} connect-src 'self' ipc: http://ipc.localhost;`).replaceAll('node_modules/', 'packages/');
  if (before) {
    if (!text.includes(hash(before))) throw new Error(`${page}: the policy doesn't have the import map's hash`);
    text = text.replace(hash(before), hash(IMPORT_MAP.exec(text)[2]));
  }
  fs.writeFileSync(path.join(dist, page), text);
}
fs.appendFileSync(path.join(dist, 'styles', 'app.css'), fs.readFileSync(path.join(root, 'rust', 'app', 'webkit.css')));
