const { _electron } = require('playwright'); const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-'))), work = path.join(tmp, 'my shop'), data = path.join(tmp, 'data'); fs.mkdirSync(work); fs.writeFileSync(path.join(work, 'spec.yaml'), 'a: 1\nb: [2\n');
const left = () => cp.execSync(process.platform === 'win32' ? 'powershell -c "(Get-CimInstance Win32_Process | ? { $_.CommandLine -like \'*server-main.js*\' -and $_.Name -like \'node*\' }).Count"' : 'ps ax | grep "[s]erver-main.js" | wc -l').toString().trim();
const t0 = Date.now(), log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
(async () => {
  const app = await _electron.launch({ executablePath: require('electron'), args: [`--user-data-dir=${data}`, path.join(__dirname, '..')] }), page = await app.firstWindow(); page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => log('PAGEERROR', e.message));
  const editor = async () => { for (let i = 0; i < 300; i++) { const f = page.frames().find((x) => /\.localhost:\d+\/(\?|$)/.test(x.url())); if (f && await f.locator('.monaco-workbench .part.statusbar').count().catch(() => 0)) return f; await page.waitForTimeout(200); } throw new Error('no editor: ' + JSON.stringify(await page.evaluate(() => window.electronAPI.vscode('state')))); };
  await page.waitForSelector('#activity-bar button'); await page.locator('[data-group="code"]').click(); await page.locator('.page-row[data-icon="vscode"] .page-open').click();
  await page.locator('[data-action="vscode-install"]').click(); log('download');
  await page.waitForFunction(() => window.electronAPI.vscode('state').then((s) => s.phase === 'running' || s.error), null, { timeout: 180000 }); log(JSON.stringify(await page.evaluate(() => window.electronAPI.vscode('state'))));
  let f = await editor(); log('editor shown');
  await app.evaluate(({ dialog }, w) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [w] }); }, work);
  await page.locator('[data-action="vscode-pick"]').click(); await page.waitForTimeout(2500); f = await editor();
  await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'spec.yaml' }).waitFor(); log('folder', (await page.locator('.vs-bar').innerText()).split('\n')[0], (await page.evaluate(() => window.electronAPI.vscode('state'))).folder === work);
  const manage = f.locator('a', { hasText: 'Manage' }); await manage.first().waitFor({ timeout: 10000 }).catch(() => {});
  if (await manage.count()) { await manage.first().click(); await f.locator('.monaco-button', { hasText: /^Trust$/ }).first().click(); log('trusted'); }
  log('open', JSON.stringify(await page.evaluate((file) => window.electronAPI.vscode('open', { file, line: 2 }), path.join(work, 'spec.yaml')))); await f.locator('.tab', { hasText: 'spec.yaml' }).first().waitFor(); log('file open');
  await page.locator('[data-action="vscode-plugins"]').click(); await page.getByText('From the Open VSX store').click(); await page.waitForTimeout(2000); await page.keyboard.type('redhat.vscode-yaml', { delay: 20 });
  await f.locator('.extension-list-item', { hasText: 'YAML Language Support' }).first().locator('.action-label', { hasText: 'Install' }).first().click();
  const d = f.locator('.monaco-dialog-box'); await d.waitFor(); await d.locator('.monaco-button', { hasText: /Trust/ }).first().click(); log('asked and trusted the publisher');
  for (let i = 0; i < 60 && !fs.readdirSync(path.join(data, 'vscode', 'extensions')).some((n) => n.startsWith('redhat')); i++) await page.waitForTimeout(500);
  await page.evaluate((file) => window.electronAPI.vscode('open', { file, line: 2 }), path.join(work, 'spec.yaml')); log('installed');
  const errs = f.locator('.monaco-editor .squiggly-error'); await errs.first().waitFor({ timeout: 60000 }); log('the YAML plugin marks', await errs.count(), 'error');
  await page.locator('[data-action="vscode-stop"]').click(); await page.locator('[data-action="vscode-start"]').waitFor(); log('stopped, servers', left());
  await page.locator('[data-action="vscode-start"]').click(); f = await editor(); log('started again', (await page.locator('.vs-bar').innerText()).split('\n')[0]);
  await app.close(); await new Promise((r) => setTimeout(r, 2000)); log('closed, servers', left()); console.log('PASS');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
