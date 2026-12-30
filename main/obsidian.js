'use strict';
// Obsidian vaults: which ones Obsidian knows on this computer, a vault's own settings for new and daily notes, and opening a
// note in Obsidian itself. Only reads Obsidian's files. The notes are ordinary files: projectfiles.js and the file index do the rest.
const fs = require('fs');
const os = require('os');
const path = require('path');

const json = async (file) => { try { const x = JSON.parse(await fs.promises.readFile(file, 'utf8')); return x && typeof x === 'object' ? x : {}; } catch { return {}; } };
const isFolder = (p) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);
const full = (p) => { if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw new Error('Not a file path'); return path.resolve(p); };

// Where Obsidian keeps its list of vaults: also as a Flatpak or Snap on Linux.
function listsAt(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'darwin') return [path.join(home, 'Library', 'Application Support', 'obsidian')];
  if (platform === 'win32') return [path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'obsidian')];
  return [path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'obsidian'), path.join(home, '.var', 'app', 'md.obsidian.Obsidian', 'config', 'obsidian'), path.join(home, 'snap', 'obsidian', 'current', '.config', 'obsidian')];
}
// → { vaults: [{ path, name }] }, the one opened last first; those whose folder is gone are left out
async function known({ dirs = listsAt() } = {}) {
  const found = new Map();
  for (const dir of dirs) for (const v of Object.values((await json(path.join(dir, 'obsidian.json'))).vaults || {})) if (typeof v?.path === 'string' && path.isAbsolute(v.path)) found.set(path.resolve(v.path), Number(v.ts) || 0);
  const out = [];
  for (const [p, ts] of [...found].sort((a, b) => b[1] - a[1])) if (await isFolder(p)) out.push({ path: p, name: path.basename(p), ts });
  return { vaults: out.map(({ path: p, name }) => ({ path: p, name })) };
}

const text = (x, or = '') => (typeof x === 'string' ? x : or);
const folderIn = (x) => text(x).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
// → { there, isVault, newIn: 'root' | 'current' | 'folder', newFolder, daily: { folder, format, template } }. Folders are from the vault, with "/".
async function settings({ folder }) {
  const at = full(folder); if (!await isFolder(at)) return { there: false };
  const own = path.join(at, '.obsidian'), app = await json(path.join(own, 'app.json')), daily = await json(path.join(own, 'daily-notes.json'));
  return { there: true, isVault: await isFolder(own), newIn: ['current', 'folder'].includes(app.newFileLocation) ? app.newFileLocation : 'root', newFolder: folderIn(app.newFileFolderPath),
    daily: { folder: folderIn(daily.folder), format: text(daily.format) || 'YYYY-MM-DD', template: folderIn(daily.template) } };
}

const linkTo = (p) => `obsidian://open?path=${encodeURIComponent(full(p))}`;

function register(ipcMain) {
  const ops = { known: () => known(), settings, open: async ({ path: p }) => { await require('electron').shell.openExternal(linkTo(p)); return {}; } };
  ipcMain.handle('obsidian', async (_e, { op, ...args }) => {
    try { if (!Object.hasOwn(ops, op)) throw new Error(`Unknown operation ${op}`); return { ok: true, ...(await ops[op](args)) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { listsAt, known, settings, linkTo, register };
