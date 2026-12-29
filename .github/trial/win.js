const { spawn, execFileSync } = require('child_process'), path = require('path');
const { chromium } = require('playwright-core');
const server = path.join(process.env.RUNNER_TEMP, 'server'), here = __dirname;
const main = path.join(server, 'out', 'server-main.js');
const common = ['--accept-server-license-terms', '--server-data-dir', path.join(here, 'data'), '--extensions-dir', path.join(here, 'ext'), '--telemetry-level', 'off'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function go(name, exe, env) {
  console.log('==', name, execFileSync(exe, ['-p', 'process.version'], { env }).toString().trim());
  if (name === 'own node') console.log(execFileSync(exe, [main, ...common, '--install-extension', 'redhat.java', '--install-extension', 'PKief.material-icon-theme'], { env, encoding: 'utf8' }).slice(-300));
  const port = name === 'own node' ? 8131 : 8132;
  const p = spawn(exe, [main, ...common, '--host', '127.0.0.1', '--port', String(port), '--connection-token', 'trial'], { env });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 60 && !/available at|listening/i.test(out); i++) await wait(500);
  const b = await chromium.launch({ channel: 'chrome' }), page = await b.newPage({ viewport: { width: 1300, height: 800 } });
  const hosts = {}; page.on('request', (r) => { const h = new URL(r.url()).host; hosts[h] = (hosts[h] || 0) + 1; });
  const work = '/' + path.join(here, 'work').replace(/\\/g, '/'), t = Date.now();
  await page.goto(`http://127.0.0.1:${port}/?tkn=trial&folder=${encodeURIComponent(work)}`);
  const row = page.locator('.monaco-list-row', { hasText: 'App.java' });
  await row.waitFor({ timeout: 40000 }); console.log('editor after ms', Date.now() - t);
  await wait(3000);
  await page.keyboard.press('F1'); await wait(800); await page.keyboard.type('Manage Workspace Trust', { delay: 20 }); await wait(1200); await page.keyboard.press('Enter'); await wait(1500);
  await page.locator('.workspace-trust-editor .monaco-button', { hasText: /^Trust$/ }).first().click({ timeout: 8000 }).then(() => console.log('trusted'), (e) => console.log('trust:', e.message.slice(0, 200)));
  await wait(1500); await page.goto(`http://127.0.0.1:${port}/?folder=${encodeURIComponent(work)}`); await row.waitFor({ timeout: 40000 }); await wait(2000);
  await row.dblclick();
  const ok = await page.locator('.squiggly-error').first().waitFor({ timeout: 50000 }).then(() => true, () => false);
  console.log('java plugin marks the error:', ok, 'after ms', Date.now() - t, JSON.stringify(hosts));
  if (!ok) { console.log('PAGE', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 1500)); const fs = require('fs'); const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])); for (const f of walk(path.join(here, 'data')).filter((f) => /remoteexthost\.log$|client\.log|Java.*\.log$|\.metadata.\.log$/.test(f))) console.log('LOG', f, fs.readFileSync(f, 'utf8').slice(-2500)); }
  await page.screenshot({ path: `${name.replace(' ', '-')}.png` });
  await b.close(); p.kill(); console.log(out.slice(-600)); return ok;
}
(async () => {
  let ok = false, ok2 = false;
  console.log(execFileSync(path.join(server, 'node.exe'), [main, ...common, '--install-extension', 'redhat.java', '--install-extension', 'PKief.material-icon-theme'], { encoding: 'utf8' }).slice(-200));
  ok2 = await go('electron node', require('electron'), { ...process.env, ELECTRON_RUN_AS_NODE: '1' }).catch((e) => { console.log(e.message); });
  console.log({ ok, ok2 }); process.exit(ok || ok2 ? 0 : 1);
})();
