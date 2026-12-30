'use strict';
// Runs inside the VS Code page (main/vscode.js puts it there): opens the files the app sends, and runs the commands of its Plugins menu, one JSON line each.
// It adds the Markdown files opened there to the app's Markdown history (a line each, as main/mdhistory.js writes them).
const fs = require('fs');
const net = require('net');
const vscode = require('vscode');
const { followMarkdown } = require('./mdwatch');

exports.activate = (context) => {
  const { API_WORKBENCH_LINK: link = '', API_WORKBENCH_MD_HISTORY: history } = process.env, [host, port] = link.split(':');
  if (history) context.subscriptions.push(followMarkdown({ vscode, state: context.workspaceState, note: (file) => fs.appendFile(history, `${JSON.stringify({ path: file.replace(/^[a-z]:/, (d) => d.toUpperCase()), at: Date.now() })}\n`, { mode: 0o600 }, () => {}) }));
  if (!port) return;
  let socket = null, timer = null, over = false, seen = Date.now();
  // A plain socket: VS Code sends http requests through the proxy that is set, also those to this computer.
  const connect = () => {
    let text = '', body = false;
    socket = net.connect(+port, '127.0.0.1', () => socket.write(`GET /api-workbench/link HTTP/1.1\r\nHost: ${link}\r\n\r\n`));
    socket.setEncoding('utf8');
    socket.on('data', (part) => {
      seen = Infinity;
      text += part;
      if (!body) { const at = text.indexOf('\r\n\r\n'); if (at < 0) return; body = true; text = text.slice(at + 4); }
      const lines = text.split('\n'); text = lines.pop();
      for (const line of lines) if (line.trim()) open(JSON.parse(line));
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (seen === Infinity) seen = Date.now();
      if (over) return;
      // The app is gone without having stopped the editor (it crashed): end the editor, which started this process.
      if (Date.now() - seen > 30000) return process.kill(process.ppid);
      timer = setTimeout(connect, 2000);
    });
  };
  const open = async ({ file, line, command }) => {
    if (command) return vscode.commands.executeCommand(command).then(undefined, (err) => vscode.window.showErrorMessage(err.message));
    const at = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
    try { await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false, selection: at }); } catch (err) { vscode.window.showErrorMessage(`${file}: ${err.message}`); }
  };
  if (host) connect();
  context.subscriptions.push({ dispose() { over = true; clearTimeout(timer); socket?.destroy(); } });
};
