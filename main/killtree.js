'use strict';
// Ends a program that was started with its own group (detached), and what it started.
const { spawn } = require('child_process');

function killTree(proc, signal = 'SIGTERM') {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-proc.pid, signal); } catch { try { proc.kill(signal); } catch {} } }
}

module.exports = { killTree };
