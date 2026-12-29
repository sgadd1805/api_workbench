'use strict';
// Runs inside the VS Code page (main/vscode.js puts it there): opens the files the app sends, and runs the commands of its Plugins menu, one JSON line each.
const net = require('net');
const vscode = require('vscode');

exports.activate = (context) => {
  const { API_WORKBENCH_LINK: link = '' } = process.env, [host, port] = link.split(':');
  if (!port) return;
  let socket = null, timer = null, over = false;
  // A plain socket: VS Code sends http requests through the proxy that is set, also those to this computer.
  const connect = () => {
    let text = '', body = false;
    socket = net.connect(+port, '127.0.0.1', () => socket.write(`GET /api-workbench/link HTTP/1.1\r\nHost: ${link}\r\n\r\n`));
    socket.setEncoding('utf8');
    socket.on('data', (part) => {
      text += part;
      if (!body) { const at = text.indexOf('\r\n\r\n'); if (at < 0) return; body = true; text = text.slice(at + 4); }
      const lines = text.split('\n'); text = lines.pop();
      for (const line of lines) if (line.trim()) open(JSON.parse(line));
    });
    socket.on('error', () => {});
    socket.on('close', () => { if (!over) timer = setTimeout(connect, 2000); });
  };
  const open = async ({ file, line, command }) => {
    if (command) return vscode.commands.executeCommand(command).then(undefined, (err) => vscode.window.showErrorMessage(err.message));
    const at = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
    try { await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false, selection: at }); } catch (err) { vscode.window.showErrorMessage(`${file}: ${err.message}`); }
  };
  if (host) connect();
  context.subscriptions.push({ dispose() { over = true; clearTimeout(timer); socket?.destroy(); } });
};
