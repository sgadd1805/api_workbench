'use strict';
// The knowledge base (knowledge.js runs this in a worker thread): a copy of what was said in the Claude Code sessions of this computer,
// kept after Claude Code deletes them, and a search in it. Claude Code's own files are only read.
//   <dir>/sessions/<id>.json  the copies: { v, id, project, title, cwd, branch, from, to, stamp, messages: [{ who: 'you' | 'claude', at, text }] }.
//                             Credentials are taken out before anything is written. These can't be made again.
//   <dir>/index.db            made from the copies, and made again when it doesn't fit them or can't be read.
//   <dir>/removed.json        ids the person deleted, so that an update doesn't bring them back.
// Must not require Electron.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isMainThread, parentPort, workerData } = require('worker_threads');
const { replaceFile } = require('./fsutil');
const { redactText } = require('./secrets');
const { createSessions, folderOf } = require('./sessions');

const COPY = 1, INDEX = 1;            // the formats; another INDEX makes the index again
const PASSAGE = 1800, LOOK = 400;     // characters in a passage; passages looked at for one search
const PER_SESSION = 3, SHOWN = 30, AROUND = 100;
const OPEN = '\x01', CLOSE = '\x02';  // around each word found

// ---- text
// Cut at the end of a paragraph, line or word where there is one in the last half.
function passages(text, most = PASSAGE) {
  const out = []; let rest = text;
  while (rest.length > most) {
    const part = rest.slice(0, most), at = ['\n\n', '\n', ' '].map((b) => part.lastIndexOf(b)).find((i) => i > most / 2) ?? (/[\ud800-\udbff]$/.test(part) ? most - 1 : most);
    out.push(rest.slice(0, at)); rest = rest.slice(at);
  }
  return [...out, rest].filter((x) => x.trim());
}
// What was typed → FTS5's own language, everything in quotes, so that nothing typed is taken for an operator.
// "words in quotes" stay together, and the last word may go on: [all of them, any of them], or null when there is no word in it.
function matchOf(query) {
  const words = [...String(query ?? '').slice(0, 500).replace(/\0/g, ' ').matchAll(/"([^"]*)"|[^\s"]+/g)].map((m) => ({ text: m[1] ?? m[0], exact: m[1] !== undefined })).filter((w) => /[\p{L}\p{N}_]/u.test(w.text));
  if (!words.length) return null;
  const last = words.at(-1), typing = !last.exact && /[\p{L}\p{N}_]$/u.test(last.text) && !/\s$/.test(query), all = words.map((w) => `"${w.text}"${typing && w === last ? '*' : ''}`);
  return [all.join(' AND '), all.join(' OR ')];
}

// ---- copies
const keyed = (messages) => { const n = new Map(); return messages.map((m) => { const k = `${m.at}|${m.who}`, i = n.get(k) || 0; n.set(k, i + 1); return [`${k}|${i}`, m]; }); };
// What was kept and what is there now, as one: a message that is no longer in Claude Code's file stays.
function joined(old, now) {
  const have = new Set(keyed(now).map(([k]) => k)), gone = keyed(old).filter(([k]) => !have.has(k)).map(([, m]) => m);
  return gone.length ? [...gone, ...now].sort((a, b) => a.at - b.at) : now;
}
const inFolder = (cwd, folder) => { const a = String(cwd).replace(/[\\/]+$/, ''), b = String(folder).trim().replace(/[\\/]+$/, ''); return !!b && (a === b || a.startsWith(`${b}/`) || a.startsWith(`${b}\\`)); };

function createKnowledge({ dir, folder = folderOf, onProgress = () => {} }) {
  const copies = path.join(dir, 'sessions'), file = path.join(dir, 'index.db'), removedFile = path.join(dir, 'removed.json'), sessions = createSessions({ folder });
  const copyOf = (id) => path.join(copies, `${id}.json`);
  const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) { if (err.code === 'ENOENT' || err instanceof SyntaxError) return null; throw err; } };
  const removed = () => { const x = json(removedFile); return new Set(Array.isArray(x) ? x : []); };
  let db = null, updating = null, failed = [];

  // ---- the index
  function connect() {
    let DatabaseSync; try { ({ DatabaseSync } = require('node:sqlite')); } catch { throw new Error('Searching needs SQLite, which this version of Node.js doesn\'t have'); }
    fs.closeSync(fs.openSync(file, 'a', 0o600)); // SQLite would let other users read it
    const d = new DatabaseSync(file);
    try { d.exec('PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)'); } catch (err) { d.close(); throw err; }
    return d;
  }
  const drop = () => { try { db?.close(); } catch { /* closed already */ } db = null; for (const end of ['', '-journal']) fs.rmSync(file + end, { force: true }); };
  // Which copies there are and whether they changed.
  function stampOf() {
    const h = crypto.createHash('sha1').update(`${INDEX}`);
    for (const n of fs.readdirSync(copies).filter((x) => x.endsWith('.json')).sort()) { const st = fs.statSync(path.join(copies, n)); h.update(`\n${n}:${st.size}:${st.mtimeMs}`); }
    return h.digest('hex');
  }
  const meta = (key) => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value;
  const setMeta = (key, value) => db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run(key, String(value));
  function build(stamp) {
    const all = []; failed = failed.filter((f) => !f.copy);
    for (const n of fs.readdirSync(copies)) {
      if (!n.endsWith('.json')) continue;
      const c = json(path.join(copies, n)); if (c && c.id === n.slice(0, -5) && Array.isArray(c.messages)) all.push(c); else failed.push({ id: n.slice(0, -5), error: 'The kept copy can\'t be read', copy: true });
    }
    // A forked session begins with the messages of the one it came from: those are found in the older one only.
    all.sort((a, b) => (a.from || 0) - (b.from || 0) || (a.id < b.id ? -1 : 1));
    db.exec('BEGIN IMMEDIATE');
    try {
      const gone = new Set(); try { for (const { id } of db.prepare('SELECT id FROM sessions WHERE gone = 1').all()) gone.add(id); } catch { /* a new index: the next update finds out */ }
      db.exec(`DROP TABLE IF EXISTS passages; DROP TABLE IF EXISTS sessions;
        CREATE TABLE sessions (id TEXT PRIMARY KEY, project TEXT, title TEXT, cwd TEXT, branch TEXT, start REAL, "end" REAL, stamp TEXT, messages INTEGER, gone INTEGER);
        CREATE VIRTUAL TABLE passages USING fts5(title, body, session UNINDEXED, message UNINDEXED, who UNINDEXED, at UNINDEXED, tokenize = "porter unicode61 tokenchars '_'")`);
      const one = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'), add = db.prepare('INSERT INTO passages VALUES (?, ?, ?, ?, ?, ?)'), seen = new Set();
      for (const c of all) {
        one.run(c.id, c.project || '', c.title || '', c.cwd || '', c.branch || '', c.from || 0, c.to || 0, c.stamp || '', c.messages.length, gone.has(c.id) ? 1 : 0);
        c.messages.forEach((m, i) => {
          if (m.at) { const k = crypto.createHash('sha1').update(`${m.at}|${m.who}|${m.text}`).digest('base64'); if (seen.has(k)) return; seen.add(k); }
          for (const p of passages(String(m.text ?? '').replace(/[\0\x01\x02]/g, ' '))) add.run(c.title || '', p, c.id, i, m.who || '', m.at || 0);
        });
      }
      setMeta('stamp', stamp); db.exec('COMMIT');
    } catch (err) { try { db.exec('ROLLBACK'); } catch { /* rolled back by itself */ } throw err; }
  }
  const held = () => fs.existsSync(copies);
  // The index, as new as the copies. One that is damaged is made again: nothing is lost with it.
  function ready() {
    for (let again = false; ; again = true) try {
      db ||= connect();
      const stamp = stampOf(); if (meta('stamp') !== stamp) build(stamp);
      return db;
    } catch (err) { if (again || !/malformed|not a database|no such (table|column)|corrupt/i.test(err.message)) throw err; drop(); }
  }
  function using(fn) { try { return fn(ready()); } catch (err) { if (!/malformed|not a database|corrupt/i.test(err.message)) throw err; drop(); return fn(ready()); } }

  // ---- updating
  async function update({ known = [], leaveOut = [] }) {
    fs.mkdirSync(copies, { recursive: true, mode: 0o700 });
    const r = await sessions('list'); if (!r.ok) throw new Error(r.error);
    const gone = removed(), was = new Map(using((d) => d.prepare('SELECT id, stamp FROM sessions').all()).map((s) => [s.id, s.stamp])), clean = (s) => redactText(s, known);
    const byId = new Map(); // one id can be in two project folders, when its folder was moved
    for (const s of r.sessions) if (!gone.has(s.id) && !leaveOut.some((f) => inFolder(s.cwd, f))) byId.set(s.id, [...(byId.get(s.id) || []), s]);
    const answer = { added: 0, changed: 0 }, bad = []; let done = 0;
    for (const [id, list] of byId) {
      try {
        const stamp = list.map((s) => { const st = fs.statSync(path.join(r.folder, s.project, `${id}.jsonl`)); return `${s.project}:${st.size}:${st.mtimeMs}`; }).sort().join('|');
        if (was.get(id) !== stamp) {
          const old = json(copyOf(id)); let messages = old?.messages || [];
          for (const s of [...list].reverse()) { // the newest last
            const got = await sessions('open', { project: s.project, id, all: true, whole: true }); if (!got.ok) throw new Error(got.error);
            messages = joined(messages, got.items.filter((x) => x.who === 'you' || x.who === 'claude').map(({ who, at, text }) => ({ who, at, text: clean(text) })));
          }
          if (messages.length) {
            const [s] = list, times = messages.map((m) => m.at).filter(Boolean);
            replaceFile(copyOf(id), JSON.stringify({ v: COPY, id, project: s.project, title: clean(s.title), cwd: s.cwd, branch: s.branch, from: times.length ? times.reduce((a, b) => Math.min(a, b)) : s.at, to: times.length ? times.reduce((a, b) => Math.max(a, b)) : s.at, stamp, messages }), { mode: 0o600 });
            answer[old ? 'changed' : 'added']++;
          }
        }
      } catch (err) { bad.push({ id, title: clean(list[0].title), error: err.message }); }
      if (++done % 5 === 0) { onProgress({ done, total: byId.size }); await new Promise((ok) => { setImmediate(ok); }); } // a search asked meanwhile gets its turn
    }
    failed = [...bad, ...failed.filter((f) => f.copy)];
    using((d) => {
      const here = new Set(r.sessions.map((s) => s.id)), mark = d.prepare('UPDATE sessions SET gone = ? WHERE id = ?');
      d.exec('BEGIN IMMEDIATE');
      try { for (const { id } of d.prepare('SELECT id FROM sessions').all()) mark.run(here.has(id) ? 0 : 1, id); setMeta('updated', Date.now()); d.exec('COMMIT'); } catch (err) { d.exec('ROLLBACK'); throw err; }
    });
    return { ...answer, ...ops.state() };
  }

  const COLUMNS = 'id, project, title, cwd, branch, start AS "from", "end" AS "to", messages, gone';
  const ops = {
    // → { source: Claude Code's folder, sessions: how many, gone: how many of them only as a copy, folders: [{ cwd, n }], updatedAt, failed: [{ id, title?, error }] }
    state() {
      if (!held()) return { source: folder(), sessions: 0, gone: 0, folders: [], updatedAt: 0, failed };
      return using((d) => ({
        source: folder(), ...d.prepare('SELECT count(*) AS sessions, coalesce(sum(gone), 0) AS gone FROM sessions').get(),
        folders: d.prepare('SELECT cwd, count(*) AS n FROM sessions WHERE cwd <> \'\' GROUP BY cwd ORDER BY max("end") DESC').all(), updatedAt: +(meta('updated') || 0), failed,
      }));
    },
    update: (args) => (updating ||= update(args).finally(() => { updating = null; })),
    // → { hits: [{ id, title, cwd, branch, from, to, gone, parts: [{ message, who, at, text }] }], more, partial }. Without a word: the newest sessions.
    // text: the passage around what was found, with \x01 and \x02 around each word of it. partial: no passage had all the words.
    search({ query = '', folder: cwd = '', since = 0, limit = SHOWN }) {
      if (!held()) return { hits: [], more: false, partial: false };
      const most = Math.min(Math.max(1, +limit || SHOWN), LOOK), from = +since || 0, match = matchOf(query);
      if (!match && String(query).trim()) return { hits: [], more: false, partial: false };
      return using((d) => {
        if (!match) { const rows = d.prepare(`SELECT ${COLUMNS} FROM sessions WHERE (? = '' OR cwd = ?) AND "end" >= ? ORDER BY "end" DESC LIMIT ?`).all(cwd, cwd, from, most + 1); return { hits: rows.slice(0, most).map((s) => ({ ...s, parts: [] })), more: rows.length > most, partial: false }; }
        const find = d.prepare(`SELECT p.session, p.message, p.who, p.at, snippet(passages, 1, char(1), char(2), '…', 32) AS text FROM passages p JOIN sessions s ON s.id = p.session
          WHERE passages MATCH ? AND (? = '' OR s.cwd = ?) AND p.at >= ? ORDER BY bm25(passages, 3, 1) LIMIT ${LOOK}`);
        let rows = find.all(match[0], cwd, cwd, from), partial = false;
        if (!rows.length && match[0] !== match[1]) { rows = find.all(match[1], cwd, cwd, from); partial = rows.length > 0; }
        const by = new Map();
        for (const { session, ...part } of rows) { const parts = by.get(session) || []; by.set(session, parts); if (parts.length < PER_SESSION && !parts.some((p) => p.message === part.message)) parts.push(part); }
        const one = d.prepare(`SELECT ${COLUMNS} FROM sessions WHERE id = ?`);
        return { hits: [...by].slice(0, most).map(([id, parts]) => ({ ...one.get(id), parts })), more: by.size > most, partial };
      });
    },
    // → the session, with items: [{ n, who, at, text }] and how many there are before and after them. message: the one to have in the middle.
    open({ id, message = 0, all = false }) {
      const s = held() && typeof id === 'string' ? using((d) => d.prepare(`SELECT ${COLUMNS} FROM sessions WHERE id = ?`).get(id)) : null; if (!s) throw new Error('This session isn\'t in the knowledge base');
      const c = json(copyOf(s.id)); if (!c) throw new Error('The kept copy can\'t be read');
      const list = c.messages.map((m, n) => ({ n, who: m.who, at: m.at, text: m.text })), from = all ? 0 : Math.max(0, (+message || 0) - AROUND), to = all ? list.length : from + AROUND * 2;
      return { session: { ...s }, items: list.slice(from, to), before: from, after: Math.max(0, list.length - to) };
    },
    // Deletes one session's copy for good. Claude Code's own file stays.
    async remove({ id }) {
      if (updating) await updating.catch(() => {});
      if (typeof id !== 'string' || !held() || !using((d) => d.prepare('SELECT 1 AS yes FROM sessions WHERE id = ?').get(id))) throw new Error('This session isn\'t in the knowledge base');
      replaceFile(removedFile, JSON.stringify([...removed().add(id)]), { mode: 0o600 });
      fs.rmSync(copyOf(id), { force: true });
      return ops.state();
    },
    // Deletes all of it.
    async clear() {
      if (updating) await updating.catch(() => {});
      try { db?.close(); } catch { /* closed already */ } db = null; failed = [];
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return ops.state();
    },
  };
  return {
    async ask(op, args = {}) {
      if (!Object.hasOwn(ops, op)) return { ok: false, error: `Unknown operation ${op}` };
      try { return { ok: true, ...await ops[op](args || {}) }; } catch (err) { return { ok: false, error: err.message }; }
    },
    close() { try { db?.close(); } catch { /* closed already */ } db = null; },
  };
}

if (!isMainThread && workerData?.knowledge) {
  const k = createKnowledge({ dir: workerData.knowledge, onProgress: (p) => parentPort.postMessage({ event: 'progress', ...p }) });
  parentPort.on('message', async ({ id, op, args }) => parentPort.postMessage({ id, ...await k.ask(op, args) }));
}

module.exports = { createKnowledge, passages, matchOf };
