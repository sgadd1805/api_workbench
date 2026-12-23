'use strict';
// Persists the renderer's whole DB object as one JSON file in userData. Its secrets (auth tokens and
// passwords, cookie jars, certificate passphrases, variables marked secret — see main/secrets.js) are sealed
// with the operating system's protection when encryption is on (main/vault.js; the default), and opened again
// on load, so the renderer only ever sees plain values. The file is also readable by your user account only.
// Turning encryption off or on rewrites the file (and accounts.json and the proxy's CA key) the other way.
// Somebody else's saves (the VS Code extension shares this file) are merged, not overwritten: see `known` below.
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { replaceFile } = require('./fsutil');
const { openSecretsAsync, sealSecretsAsync, hasSealed } = require('./secrets');
const vault = require('./vault');
const { windows, alive } = require('./windows');

const DB_PATH = path.join(app.getPath('userData'), 'db.json');
const wantsEncryption = (db) => db?.settings?.encryptSecrets !== false;

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// The VS Code extension can share this folder, so db.json may change while the app runs. What this process knows:
//   digest  of the file as it last read or wrote it: another one means somebody else saved
//   disk    the data in that file, secrets opened
//   seen    the page's last copy, before anything merged in here reached it
//   rev     goes up with each merge. A save carries the rev the page has taken in, so one sent before the page got
//           the merged data isn't mistaken for the page having deleted what the merge added.
const known = { digest: null, disk: null, seen: null, rev: 0 };

// Everything that reads and then writes db.json goes one after another, in the order it was asked for.
let queue = Promise.resolve(), busy = 0;
function inOrder(fn) {
  busy++;
  const done = queue.then(fn).finally(() => { busy--; });
  queue = done.catch(() => {});
  return done;
}

const readFile = () => { try { return fs.readFileSync(DB_PATH, 'utf8'); } catch { return null; } };
// Write to a temp file and rename, so a crash mid-write can't leave a truncated db.json.
function writeFile(text) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  replaceFile(DB_PATH, text, { mode: 0o600 });
}
// data with its secrets sealed (when encryption is on), as a copy → JSON
async function sealed(data) {
  const out = structuredClone(data);
  if (out.db && vault.active()) await sealSecretsAsync(out.db, vault.encrypt);
  return JSON.stringify(out);
}

// → { data, digest }, data as saved with its secrets opened ({} when there's nothing to read)
async function read() {
  let text = readFile(), data;
  if (text === null) return { data: {}, digest: null }; // a first start
  try { data = JSON.parse(text) || {}; } catch { return { data: {}, digest: null }; }
  let digest = sha256(text);
  if (!data.db) return { data, digest };
  await vault.ready();
  vault.setEnabled(wantsEncryption(data.db));
  const wasSealed = hasSealed(data.db);
  const unreadable = wasSealed ? await openSecretsAsync(data.db, vault.decrypt) : 0; // e.g. db.json copied from another computer or user account
  // Bring the file in line with the setting now (plain secrets from an older version get sealed, a rotated
  // OS key gets used, and so on), unless somebody saved meanwhile.
  if (wasSealed !== vault.active() || unreadable || vault.takeRekey()) {
    text = await sealed(data);
    if (sha256(readFile() ?? '') === digest) {
      writeFile(text);
      if (known.digest === digest) known.digest = sha256(text);
      digest = sha256(text);
    }
  }
  if (unreadable) data.secretsUnreadable = unreadable;
  return { data, digest };
}

const load = () => inOrder(async () => (await read()).data);

// For the page: what it gets is what its next save is compared with.
const open = () => inOrder(async () => {
  const { data, digest } = await read();
  Object.assign(known, { digest, disk: data.db ?? null, seen: data.db ?? null, rev: 0 });
  watch();
  return data;
});

// What somebody else saved since, taken into `known`. → whether there was anything
const UNREADABLE = `unreadable:${crypto.randomUUID()}`;
async function takeOutside() {
  const text = readFile();
  if (text === null || sha256(text) === known.digest) return false;
  let db;
  try { db = JSON.parse(text)?.db; } catch { return false; }
  if (!Array.isArray(db?.projects)) return false;
  // A secret that doesn't open here isn't one they cleared: the page's own value stays.
  await openSecretsAsync(db, (s) => vault.decrypt(s).catch(() => UNREADABLE));
  Object.assign(known, { digest: sha256(text), disk: db });
  return true;
}

// Saves the page's data. If somebody else saved since, or the page hasn't got the last merge yet, both sides' changes
// are merged and the page gets the result: → { rev, base (the data it sent), db, conflicts }, else true.
// onlyTake: the page asks for what changed outside; nothing is written unless it has changes of its own.
const save = ({ db: mine, rev = known.rev }, { onlyTake = false } = {}) => inOrder(async () => {
  const { mergeDB, withOwnSettings, same } = await import('../renderer/shared/merge.js');
  await vault.ready();
  const base = rev === known.rev ? known.disk : known.seen;
  let merging = rev !== known.rev, db = mine, conflicts = [], changed = false;
  for (let tries = 0; ; tries++) {
    // From here on the page is behind, also if this save fails: its next one is still compared with `base`.
    if (await takeOutside()) { if (!merging) known.seen = base; merging = true; known.rev++; }
    if (onlyTake && !merging) return true;
    if (merging) ({ db, conflicts } = mergeDB(base, mine, known.disk, { unreadable: UNREADABLE }));
    if (onlyTake && same(db, withOwnSettings(known.disk, db))) break;
    changed = vault.setEnabled(wantsEncryption(db)) || changed;
    const text = await sealed({ db });
    // Saved by somebody else while this was being sealed: merge that too. (A file that can't be read is replaced.)
    const now = tries < 5 ? readFile() : null;
    if (now !== null && sha256(now) !== known.digest) { await pause(40); continue; }
    writeFile(text);
    known.digest = sha256(text);
    break;
  }
  known.seen = mine;
  known.disk = db;
  if (changed) { await require('./accounts').resave(); await require('./proxy').resealCaKey?.(); await require('./connections').connections().reseal().catch(() => {}); }
  return merging ? { rev: ++known.rev, base: mine, db, conflicts } : true;
});

// Tells the page when somebody else saved; it answers with storage-sync.
let watcher = null;
function watch() {
  if (watcher) return;
  let timer = null;
  const check = () => {
    const text = readFile();
    if (text !== null && sha256(text) !== known.digest) alive(windows.main)?.webContents.send('storage-changed');
  };
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    watcher = fs.watch(path.dirname(DB_PATH), { persistent: false }, (_event, name) => {
      if (name && name !== path.basename(DB_PATH)) return;
      clearTimeout(timer);
      timer = setTimeout(check, 300);
    });
    watcher.on('error', () => {});
  } catch { /* no watching on this file system: the next save finds the change */ }
}

function register(ipcMain) {
  ipcMain.handle('storage-get', () => open());
  ipcMain.handle('storage-set', (_e, data) => save(data));
  ipcMain.handle('storage-sync', (_e, data) => save(data, { onlyTake: true }));
  // Quitting waits for the last save (sealing secrets and merging take a moment).
  app.on('will-quit', (e) => { if (busy) { e.preventDefault(); queue.then(() => app.quit()); } });
  // Settings → Privacy: whether secrets are encrypted, and with what (main/vault.js).
  ipcMain.handle('secrets-status', () => vault.statusAsync());
}

module.exports = { load, register };
