const fs = require('fs'), os = require('os'), path = require('path'), { execSync } = require('child_process');
const main = require('./main/pipelines'), tasks = require('./main/tasks'), logs = require('./main/logs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  console.log('shells', main.scriptShells());
  const dir = path.join(os.tmpdir(), 'my code'); fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  let n = 0;
  const go = async (def) => { const id = `s${++n}`; try { await main.start({ id, name: id, base: dir, ...def }); } catch (e) { return console.log(id, 'refused', e.message); } while (!['stopped', 'failed'].includes(tasks.stateOf(id).state)) await wait(50); await wait(300); console.log(id, 'exit', tasks.stateOf(id).exitCode, JSON.stringify(logs.linesSince(id, 0).map((l) => l.text))); };
  fs.writeFileSync(path.join(dir, 'scripts', 'a.sh'), '#!/usr/bin/env bash\nset -euo pipefail\nprintf "<%s>" "$@"; echo; pwd; which curl grep sed; curl --version | head -1; exit 4\n');
  await go({ kind: 'script', file: 'scripts/a.sh', args: 'x {{v}} "in {{v}}" C:\\\\dir /not/a/path', vars: { v: 'two "w" & $(calc) %PATH%' } });
  await go({ kind: 'script', file: 'scripts\\a.sh' });
  await go({ kind: 'script', file: path.join(dir, 'scripts', 'a.sh'), args: '1' });
  fs.writeFileSync(path.join(dir, 'scripts', 'crlf.sh'), 'set -e\r\nfor i in 1 2; do\r\n  echo "$i"\r\ndone\r\n'); await go({ kind: 'script', file: 'scripts/crlf.sh' });
  fs.writeFileSync(path.join(dir, 'scripts', 'crlf2.sh'), 'set -euo pipefail\r\nX=1\r\necho "[$X]"\r\n'); await go({ kind: 'script', file: 'scripts/crlf2.sh' });
  fs.writeFileSync(path.join(dir, 'mvnw.cmd'), '@echo Tests run: 3, Failures: 0, Errors: 0, Skipped: 0 %*\r\n@exit /b 0\r\n');
  await go({ kind: 'tests', command: './mvnw test -Dd={{d}}', vars: { d: '2026-12-29' } }); await go({ kind: 'tests', command: './mvnw test {{d}}', vars: { d: 'a&calc' } });
  // stop ends what the script started
  fs.writeFileSync(path.join(dir, 'scripts', 'long.sh'), 'node -e "setInterval(()=>{},1e3);require(\'fs\').writeFileSync(process.argv[1],String(process.pid))" "$1" & wait\n');
  const pid = path.join(dir, 'pid'); await main.start({ id: 'long', name: 'long', base: dir, kind: 'script', file: 'scripts/long.sh', args: '{{p}}', vars: { p: pid } });
  for (let i = 0; i < 60 && !fs.existsSync(pid); i++) await wait(100); const child = +fs.readFileSync(pid, 'utf8');
  tasks.stop('long'); await wait(2500); let alive = true; try { process.kill(child, 0); } catch { alive = false; } console.log('stop: child alive?', alive, tasks.stateOf('long').state);
  process.exit(0);
})();
