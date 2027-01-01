'use strict';
// Runs the knowledge base (knowledge-worker.js) in a worker thread and passes questions to it: a kept, searchable copy of the Claude
// Code sessions of this computer. Nothing of it is sent anywhere. How far an update is goes to the window as 'knowledge'.
// Must not require Electron at load time.
const path = require('path');
const { Worker } = require('worker_threads');

const OPS = new Set(['state', 'update', 'search', 'open', 'remove', 'clear']);

// secrets(extra): every secret the app knows of. They reach the worker in memory only, to be taken out of what it keeps.
function createKnowledgeBase({ dir, secrets = async (extra) => extra, onEvent = () => {} }) {
  let worker = null, last = 0;
  const waiting = new Map(); // id → resolve

  function start() {
    const w = new Worker(path.join(__dirname, 'knowledge-worker.js'), { workerData: { knowledge: dir } });
    w.unref();
    w.on('message', ({ id, ...m }) => { if (m.event) { onEvent(m); return; } const done = waiting.get(id); waiting.delete(id); done?.(m); });
    const over = (err) => {
      if (worker !== w) return;
      worker = null; for (const done of waiting.values()) done({ ok: false, error: `The knowledge base stopped${err?.message ? `: ${err.message}` : ''}` }); waiting.clear();
    };
    w.on('error', over); w.on('exit', () => over());
    worker = w;
  }
  async function ask(op, args = {}) {
    if (!OPS.has(op)) return { ok: false, error: `Unknown operation ${op}` };
    const { secrets: held, ...rest } = args, known = op === 'update' ? { known: await secrets(Array.isArray(held) ? held : []) } : {};
    if (!worker) start();
    const id = ++last;
    return new Promise((resolve) => { waiting.set(id, resolve); worker.postMessage({ id, op, args: { ...rest, ...known } }); });
  }
  return {
    ask,
    async clear() { const r = await ask('clear'); if (!r.ok) throw new Error(r.error); },
    async close() { const w = worker; worker = null; await w?.terminate(); },
  };
}

let made = null;
function knowledge() {
  const { windows, alive } = require('./windows');
  return (made ||= createKnowledgeBase({
    dir: path.join(require('electron').app.getPath('userData'), 'knowledge'), secrets: (extra) => require('./claude').knownSecrets(extra),
    onEvent: (m) => alive(windows.main)?.webContents.send('knowledge', m),
  }));
}
function register(ipcMain) {
  ipcMain.handle('knowledge', async (_e, { op, ...args } = {}) => { try { return await knowledge().ask(op, args); } catch (err) { return { ok: false, error: err.message }; } });
}

module.exports = { createKnowledgeBase, knowledge, register };
