const { find } = require('../main/whisperfind.js'), whisper = require('../main/whisper.js'), { spawnSync } = require('child_process'), fs = require('fs');
(async () => {
  const win = process.platform === 'win32'; let r;
  for (let i = 0; i < 3; i++) {
    const began = Date.now(); r = await find({ language: 'en-US' }); console.log('FOUND', Date.now() - began, 'ms', JSON.stringify(r, null, 1));
    if (r.ready.length) break;
    for (const s of r.steps) { if (!s.command) continue; const c = s.command.replace('sudo apt install', 'sudo apt install -y').replace('winget install', 'winget install --accept-source-agreements --accept-package-agreements'); console.log('RUN', c); const x = win ? spawnSync('powershell', ['-NoProfile', '-Command', c], { stdio: 'inherit' }) : spawnSync('bash', ['-c', c], { stdio: 'inherit' }); console.log('EXIT', x.status); }
  }
  if (!r.ready.length) process.exit(1);
  let bad = 0;
  for (const { settings, name } of r.ready) for (const memory of [true, false]) try { console.log('CHECK', name, memory, await whisper.check(settings, { memory })); } catch (e) { bad++; console.log('FAILED', name, memory, e.message); }
  const pcm = fs.readFileSync('jfk.wav').subarray(44);
  console.log('HEARD', JSON.stringify(await whisper.hear(r.ready[0].settings, pcm)));
  process.exit(bad ? 1 : 0);
})();
