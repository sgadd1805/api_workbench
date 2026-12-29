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
  await page.getByText('Yes, I trust the authors').click({ timeout: 4000 }).catch(() => {});
  await row.dblclick();
  const ok = await page.locator('.squiggly-error').first().waitFor({ timeout: 70000 }).then(() => true, () => false);
  console.log('java plugin marks the error:', ok, 'after ms', Date.now() - t, JSON.stringify(hosts));
  await page.screenshot({ path: `${name.replace(' ', '-')}.png` });
  await b.close(); p.kill(); console.log(out.slice(-600)); return ok;
}
(async () => {
  let ok = false, ok2 = false;
  ok = await go('own node', path.join(server, 'node.exe'), process.env).catch((e) => { console.log(e.message); });
  ok2 = await go('electron node', require('electron'), { ...process.env, ELECTRON_RUN_AS_NODE: '1' }).catch((e) => { console.log(e.message); });
  console.log({ ok, ok2 }); process.exit(ok || ok2 ? 0 : 1);
})();
