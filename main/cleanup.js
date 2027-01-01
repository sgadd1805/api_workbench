'use strict';
// How much each kind of the app's own data takes, and deleting it (the Stored data page). Caches and logs come back by themselves or
// are only on screen; the rest can't be brought back. What is never offered: projects, notes, accounts, specs, unsaved text.
const fs = require('fs');
const path = require('path');

const PAGE_CACHES = ['Cache', 'Code Cache']; // the graphics caches have a fixed size and are the browser's own

// → { bytes, files } of a file or everything below a folder. Links are counted as themselves, not followed.
async function sizeOf(at) {
  const st = await fs.promises.lstat(at).catch(() => null); if (!st) return { bytes: 0, files: 0 };
  if (!st.isDirectory()) return { bytes: st.size, files: 1 };
  const all = { bytes: 0, files: 0 };
  for (const name of await fs.promises.readdir(at).catch(() => [])) { const x = await sizeOf(path.join(at, name)); all.bytes += x.bytes; all.files += x.files; }
  return all;
}
const total = async (dir, names) => { const all = { bytes: 0, files: 0 }; for (const n of names) { const x = await sizeOf(path.join(dir, n)); all.bytes += x.bytes; all.files += x.files; } return all; };

// use: what does the deleting: { pages(), logs, traces, runs, pipelines, snapshots, history, meetings }
function createCleanup({ dir, use }) {
  const listSize = async (name) => { const x = await sizeOf(path.join(dir, name)); return x.bytes > 2 ? x : { bytes: 0, files: 0 }; }; // [] and {} are empty
  const kinds = {
    pages: { size: () => total(dir, PAGE_CACHES), clear: () => use.pages() },
    index: { size: () => total(dir, ['file-index']), clear: async () => { for (const n of await fs.promises.readdir(path.join(dir, 'file-index')).catch(() => [])) await fs.promises.rm(path.join(dir, 'file-index', n), { force: true }); } },
    logs: { size: async () => use.logs.held(), clear: () => use.logs.clearAll() },
    traces: { size: async () => use.traces.held(), clear: () => use.traces.clearAll() },
    history: { size: () => listSize('history.json') }, // these two are cleared by the page, which holds them too
    timings: { size: () => listSize('timings.json') },
    runs: { size: () => total(dir, ['job-runs', 'preflight-runs.json', 'pipeline-runs']), clear: () => { use.runs.clearAll(); use.pipelines?.clearAll(); } },
    snapshots: { size: () => total(dir, ['db-snapshots']), clear: () => use.snapshots.clearAll(use.runs.snapshotsUsed()) },
    versions: { size: () => total(dir, ['local-history']), clear: () => use.versions().clear() },
    mdhistory: { size: () => total(dir, ['md-history.jsonl']), clear: () => use.mdHistory().clear() },
    reads: { size: () => total(dir, ['story-reads']), clear: () => use.stories().clear() },
    chats: { size: () => listSize('chats.json'), clear: () => fs.promises.rm(path.join(dir, 'chats.json'), { force: true }) },
    knowledge: { size: () => total(dir, ['knowledge']), clear: () => use.knowledge().clear() },
    recordings: { size: () => total(dir, ['recordings']), clear: () => use.recordings().clear() },
  };
  return {
    sizes: async () => ({ kinds: Object.fromEntries(await Promise.all(Object.entries(kinds).map(async ([k, x]) => [k, await x.size()]))) }),
    async clear({ kinds: names }) {
      for (const n of names) if (!Object.hasOwn(kinds, n) || !kinds[n].clear) throw new Error(`Unknown kind ${n}`);
      const failed = [];
      for (const n of names) try { await kinds[n].clear(); } catch (err) { failed.push(`${n}: ${err.message}`); }
      if (failed.length) throw new Error(failed.join('. '));
      return {};
    },
  };
}

function register(ipcMain) {
  const { app, session } = require('electron');
  let made = null;
  const cleanup = () => (made ||= createCleanup({ dir: app.getPath('userData'), use: {
    pages: async () => { await session.defaultSession.clearCache(); await session.defaultSession.clearCodeCaches({}); },
    logs: require('./logs'), traces: require('./otel'), runs: require('./runs'), pipelines: require('./pipelines'), snapshots: require('./dbsnapshots'),
    versions: require('./localhistory').localHistory, stories: require('./stories').stories, mdHistory: require('./mdhistory').mdHistory, knowledge: require('./knowledge').knowledge, recordings: require('./meetings').recordings,
  } }));
  const guard = (fn) => async (_e, args) => { try { return { ok: true, ...await fn(args || {}) }; } catch (err) { return { ok: false, error: err.message }; } };
  ipcMain.handle('cleanup-sizes', guard(() => cleanup().sizes()));
  ipcMain.handle('cleanup-clear', guard((args) => cleanup().clear(args)));
}

module.exports = { createCleanup, sizeOf, register };
