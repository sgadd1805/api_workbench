'use strict';
// Which settings.xml Maven runs with: puts `-s <file>` into the Maven calls of a command line. Tasks (main/tasks.js) and Project
// Commands (renderer/app/terminal.js, through 'maven-command') use it. Only the file's path is used here. The file itself, which can
// hold passwords, is never opened. A call that names its own file (-s, --settings) is left alone, and so is what a script runs.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAVEN = /^(?:[\s\S]*[\\/])?(?:mvn|mvnw|mvnd|mvnDebug)(?:\.cmd|\.bat)?$/i;
const OWN_FILE = /^(?:-s|--settings(?:=|$))/;
const BEFORE = new Set(['time', 'exec', 'nohup', 'env', 'command', 'call', 'then', 'else', 'do', '{', '!']); // words a command can follow

// The Maven calls in a command line: [{ end: where its first word ends, own: it names its settings file }]
function mavenCalls(command, shell = '') {
  const unix = !['cmd', 'powershell', 'pwsh'].includes(shell), quotes = shell === 'cmd' ? '"' : '"\'';
  const calls = [], outer = []; let call = null, first = true, i = 0;
  while (i < command.length) {
    const c = command[i];
    if (unix && c === '\\' && /[\r\n]/.test(command[i + 1] || '')) { i += command.startsWith('\r\n', i + 1) ? 3 : 2; continue; } // goes on in the next line
    if (c === '>' || c === '<') { i++; if (command[i] === '&') i++; continue; } // 2>&1
    if (c === '(') { outer.push(call); call = null; first = true; i++; continue; }
    if (c === ')') { call = outer.pop() || null; first = false; i++; continue; } // the arguments after $(…) are still that call's
    if (/[;|&\n]/.test(c)) { if (!(c === '&' && command[i + 1] === '>')) { first = true; call = null; } i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (unix && c === '#') { while (i < command.length && command[i] !== '\n') i++; continue; }
    let word = '';
    while (i < command.length && !/[\s;|&()<>]/.test(command[i])) {
      const q = command[i];
      if (quotes.includes(q)) {
        for (i++; i < command.length && command[i] !== q; i++) { if (unix && q === '"' && command[i] === '\\') i++; word += command[i] ?? ''; }
        i++;
      } else { if (unix && q === '\\') i++; word += command[i] ?? ''; i++; }
    }
    if (call) { if (OWN_FILE.test(word)) call.own = true; } else if (first && MAVEN.test(word)) { call = { end: Math.min(i, command.length), own: false }; calls.push(call); first = false; } else if (first && !BEFORE.has(word) && !/^\w+=/.test(word)) first = false;
  }
  return calls;
}

function quoted(file, shell) {
  if (shell === 'cmd') return `"${file}"`;
  if (shell === 'powershell' || shell === 'pwsh') return `'${file.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
  return `'${file.replace(/'/g, '\'\\\'\'')}'`;
}

const usesMaven = (command, shell) => mavenCalls(String(command || ''), shell).some((x) => !x.own);

// The command with the settings file in it. Throws when Maven would need the file and it isn't there.
// settings: its path; ~ is the home folder, and a relative one is looked for from cwd. '' = the command as it is.
function withSettings(command, { settings = '', shell = '', cwd = '' } = {}) {
  const asked = String(settings || '').trim(); if (!asked) return command;
  const calls = mavenCalls(command, shell).filter((x) => !x.own); if (!calls.length) return command;
  const file = path.resolve(cwd || os.homedir(), asked.replace(/^~(?=$|[\\/])/, () => os.homedir()));
  let there = false; try { there = fs.statSync(file).isFile(); } catch { /* not there */ }
  if (!there) throw new Error(`Maven's settings file was not found: ${file}. Choose another in Settings → Maven, or in the task's settings.`);
  return calls.reduceRight((text, { end }) => `${text.slice(0, end)} -s ${quoted(file, shell)}${text.slice(end)}`, command);
}

module.exports = { withSettings, usesMaven };
