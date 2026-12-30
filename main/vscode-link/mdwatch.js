'use strict';
// Which Markdown files are opened in VS Code, for the app's Markdown history (main/mdhistory.js): in the desktop app's VS Code page
// (extension.js), and in the VS Code extension. Tabs that VS Code brings back at its start aren't opened again.
const path = require('path');

const OPEN = 'api-workbench.openMarkdown'; // the workspace's state: the Markdown files that had a tab last
const MARKDOWN = /\.(md|markdown)$/i;

// state: the workspace's memento; note(path): one was opened; first(paths): the ones open when this runs in the workspace for the first time
// → { dispose }
function followMarkdown({ vscode, state, note, first = () => {} }) {
  let open = state.get(OPEN) || null;
  // Text, or another editor for the file. A preview opened by itself doesn't say which file it shows.
  const now = () => [...new Set(vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((t) => t.input?.uri).filter((u) => u?.scheme === 'file' && MARKDOWN.test(u.fsPath)).map((u) => u.fsPath))];
  function look() {
    const was = open, is = now();
    open = is;
    if (!was) first(is); else for (const p of is) if (!was.includes(p)) note(p);
    if (!was || was.length !== is.length || is.some((p) => !was.includes(p))) state.update(OPEN, is);
  }
  // A tab that goes on under a new name isn't one that was opened.
  const under = (from, p, to) => (p === from ? to : p.startsWith(from + path.sep) ? to + p.slice(from.length) : null);
  const renaming = (e) => { for (const { oldUri, newUri } of e.files) open = open.map((p) => under(oldUri.fsPath, p, newUri.fsPath) || p); };
  const subscriptions = [vscode.window.tabGroups.onDidChangeTabs(look), vscode.window.tabGroups.onDidChangeTabGroups(look), vscode.workspace.onWillRenameFiles(renaming)];
  look();
  return { dispose() { for (const s of subscriptions) s.dispose(); } };
}

module.exports = { followMarkdown };
