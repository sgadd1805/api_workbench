'use strict';
// Runs the file index (fileindex-worker.js) in a worker thread and passes questions to it: { op, folder, … }. What it
// says about a folder by itself (how far it is, files that changed) goes to the windows as 'file-index'.
const path = require('path');
const { Worker } = require('worker_threads');

const TOO_LONG = 20000; // a search or a query: an expression can take practically forever on some text

function createIndex(dir, onEvent = () => {}) {
  let worker = null, last = 0;
  const waiting = new Map(); // id → { resolve, timer }
  const folders = new Map(); // opened here: a new worker goes on following them

  function start() {
    const w = new Worker(path.join(__dirname, 'fileindex-worker.js'), { workerData: { dir } });
    w.unref();
    w.on('message', (m) => {
      if (m.event) { onEvent(m); return; }
      const q = waiting.get(m.id); if (!q) return;
      clearTimeout(q.timer); waiting.delete(m.id);
      const { id: _id, ...answer } = m;
      q.resolve(answer);
    });
    const over = (err) => { if (worker === w) stop(`The file index stopped${err?.message ? `: ${err.message}` : ''}`); };
    w.on('error', over); w.on('exit', () => over());
    worker = w;
  }
  function stop(error) {
    const w = worker; worker = null;
    for (const q of waiting.values()) { clearTimeout(q.timer); q.resolve({ ok: false, error, stopped: true }); }
    waiting.clear();
    return w?.terminate();
  }
  function ask(op, args) {
    if (!worker) start();
    const id = ++last, w = worker;
    return new Promise((resolve) => {
      const timer = op === 'search' || op === 'dataview' ? setTimeout(() => {
        stop(op === 'search' ? 'This search took too long. Try a simpler expression, or fewer files.' : 'The queries in this note took too long, so they were stopped.');
        for (const args of folders.values()) ask('open', args);
      }, TOO_LONG) : null;
      waiting.set(id, { resolve, timer });
      w.postMessage({ id, op, args });
    });
  }
  return {
    async ask(op, args) {
      if (op === 'dataview') { const read = await ask('notes', args); if (!read.ok) return read; }
      const r = await ask(op, args);
      if (op === 'open' && r.ok) folders.set(JSON.stringify([args.folder, !!args.vault]), args);
      return r;
    },
    async close() { if (worker) { await ask('close', {}); await stop('Closed'); } },
  };
}

const OPS = new Set(['open', 'find', 'search', 'children', 'names', 'linking', 'tags', 'tagged', 'dataview']);
function register(ipcMain) {
  const { app } = require('electron');
  const { windows, alive } = require('./windows');
  const { localHistory } = require('./localhistory');
  let index = null;
  ipcMain.handle('file-index', (_e, { op, ...args }) => {
    if (!OPS.has(op) || typeof args.folder !== 'string' || !path.isAbsolute(args.folder)) return { ok: false, error: 'No such folder' };
    index ||= createIndex(path.join(app.getPath('userData'), 'file-index'), (m) => {
      if (m.event === 'changed') localHistory().changed(m.folder, m.paths);
      alive(windows.main)?.webContents.send('file-index', m);
    });
    return index.ask(op, args);
  });
}

module.exports = { createIndex, register };
