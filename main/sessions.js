'use strict';
// The Claude Code sessions saved on this computer: <config folder>/projects/<project>/<session id>.jsonl, one JSON entry per line.
// Read only, and nothing of them is sent anywhere. The entries' format is internal to Claude Code and changes between its versions,
// so whatever isn't recognised is passed over.
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const PART = 64 * 1024, MOST = 2 * 1024 * 1024, ITEMS = 300, TEXT = 20_000, RESULT = 4000;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…(${(s.length - n).toLocaleString('en-US')} more characters)` : s);
const parse = (line) => { try { const x = JSON.parse(line); return x && typeof x === 'object' ? x : null; } catch { return null; } };
const folderOf = (env = process.env, home = os.homedir()) => path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');

// ---- one entry
// The text between two marks, or null. Marks are looked up once each, so text full of unclosed ones takes no longer.
function between(text, open, close) {
  const from = text.indexOf(open); if (from < 0) return null;
  const to = text.indexOf(close, from + open.length); return to < 0 ? null : text.slice(from + open.length, to);
}
const ADDED = /<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics)>/g;
function withoutAdded(text) {
  const unclosed = new Set(); let out = '', at = 0;
  ADDED.lastIndex = 0;
  for (let m; (m = ADDED.exec(text));) {
    const close = `</${m[1]}>`, end = unclosed.has(m[1]) ? -1 : text.indexOf(close, ADDED.lastIndex);
    if (end < 0) { unclosed.add(m[1]); continue; }
    out += text.slice(at, m.index); at = ADDED.lastIndex = end + close.length;
  }
  return out + text.slice(at);
}
// What a person typed, without what Claude Code puts around or in place of it. '' when they typed nothing.
function typed(text) {
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (command) return `${command[1].trim()} ${between(text, '<command-args>', '</command-args>')?.trim() || ''}`.trim();
  if (/^\s*<(local-command-|bash-stdout|bash-stderr|task-notification)/.test(text)) return '';
  const shell = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/.exec(text); if (shell) return `! ${shell[1].trim()}`;
  return withoutAdded(text).trim();
}
const blocksOf = (x) => { const c = x.message?.content; return typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c.filter((b) => b && typeof b === 'object') : []; };
const ofPerson = (x) => x.type === 'user' && !x.isMeta && !x.isSidechain && !x.isCompactSummary;
const promptOf = (x) => (ofPerson(x) ? blocksOf(x).filter((b) => b.type === 'text').map((b) => typed(String(b.text ?? ''))).filter(Boolean).join('\n') : '');
const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b?.type === 'text' ? b.text : b?.type ? `(${b.type})` : '')).join('\n') : '');
// The one thing that says most about a step: the command, the file, what was looked for.
function about(input) {
  if (!input || typeof input !== 'object') return '';
  for (const k of ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'skill', 'prompt']) if (typeof input[k] === 'string' && input[k]) return input[k];
  const rest = JSON.stringify(input); return rest === '{}' ? '' : rest;
}

// ---- the list: the start and the end of each file are enough
async function readPart(fh, from, length) { const buf = Buffer.alloc(length), { bytesRead } = await fh.read(buf, 0, length, from); return buf.toString('utf8', 0, bytesRead); }
async function describe(file, size) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const got = { cwd: '', branch: '', first: '', named: '', made: '', summary: '', at: 0 };
    const take = (x) => {
      if (!got.cwd && typeof x.cwd === 'string') got.cwd = x.cwd;
      if (typeof x.gitBranch === 'string' && x.gitBranch) got.branch = x.gitBranch;
      if (x.type === 'custom-title') got.named = String(x.customTitle || ''); else if (x.type === 'ai-title') got.made = String(x.aiTitle || x.title || ''); else if (x.type === 'summary') got.summary = String(x.summary || '');
      if (!got.first) got.first = promptOf(x);
      const at = Date.parse(x.timestamp); if (at > got.at) got.at = at;
    };
    const each = (lines) => { for (const l of lines) { const x = parse(l); if (x) take(x); } };
    // The first question can come after long entries, or be long itself.
    let head = Math.min(PART, size);
    for (;;) {
      const lines = (await readPart(fh, 0, head)).split('\n'); if (head < size) lines.pop();
      each(lines); if (got.first || head >= size || head >= MOST) break;
      head = Math.min(head * 4, size, MOST);
    }
    if (head < size) each((await readPart(fh, Math.max(head, size - PART), PART)).split('\n').slice(size - PART > head ? 1 : 0));
    return got.first || got.named || got.made || got.summary ? { title: cut1(got.named || got.made || got.summary || got.first), first: cut1(got.first), cwd: got.cwd, branch: got.branch === 'HEAD' ? '' : got.branch, at: got.at } : null;
  } finally { await fh.close(); }
}
const cut1 = (s) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > 200 ? `${one.slice(0, 200)}…` : one; };

// ---- one session
async function readSession(file, most = TEXT) {
  const items = [], steps = new Map(), seen = new Set();
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    const x = parse(line); if (!x || x.isSidechain || (x.type !== 'user' && x.type !== 'assistant')) continue;
    if (x.uuid) { if (seen.has(x.uuid)) continue; seen.add(x.uuid); }
    const at = Date.parse(x.timestamp) || 0;
    if (x.type === 'user') {
      for (const b of blocksOf(x)) if (b.type === 'tool_result') { const s = steps.get(b.tool_use_id); if (s) { s.result = cut(resultText(b.content), RESULT); s.failed = !!b.is_error; } }
      if (x.isCompactSummary) { items.push({ who: 'note', text: 'The conversation so far was summed up here to make room', at }); continue; }
      const text = promptOf(x), pictures = ofPerson(x) ? blocksOf(x).filter((b) => b.type === 'image').length : 0;
      if (text || pictures) items.push({ who: 'you', text: cut([text, pictures && `(${pictures === 1 ? 'a picture' : `${pictures} pictures`})`].filter(Boolean).join('\n'), most), at });
    } else for (const b of blocksOf(x)) {
      if (b.type === 'text' && String(b.text ?? '').trim()) items.push({ who: 'claude', text: cut(String(b.text), most), at });
      else if (b.type === 'tool_use') { const s = { who: 'step', name: String(b.name || ''), what: cut(about(b.input), RESULT), result: '', failed: false, at }; steps.set(b.id, s); items.push(s); }
    }
  }
  return items;
}

function createSessions({ folder = folderOf } = {}) {
  const known = new Map(); // file → { stamp, session }: a file that hasn't changed isn't read again
  const names = async (dir) => fs.promises.readdir(dir, { withFileTypes: true }).catch((err) => { if (err.code === 'ENOENT') return []; throw err; });
  const ops = {
    // → { folder, sessions: [{ id, project, title, first, cwd, branch, at }] }, newest first. What subagents did is kept apart by Claude Code, and isn't a session.
    async list() {
      const dir = folder(), files = [];
      for (const p of await names(dir)) if (p.isDirectory()) for (const f of await names(path.join(dir, p.name)).catch(() => [])) if (f.isFile() && f.name.endsWith('.jsonl') && !f.name.startsWith('agent-')) files.push({ project: p.name, id: f.name.slice(0, -6), file: path.join(dir, p.name, f.name) });
      const sessions = [], here = new Set(files.map((f) => f.file)); for (const k of known.keys()) if (!here.has(k)) known.delete(k);
      const next = async () => {
        for (let f; (f = files.pop());) try {
          const st = await fs.promises.stat(f.file), stamp = `${st.size}:${st.mtimeMs}`; let k = known.get(f.file);
          if (k?.stamp !== stamp) { const d = await describe(f.file, st.size); known.set(f.file, k = { stamp, session: d && { id: f.id, project: f.project, ...d, at: d.at || st.mtimeMs } }); }
          if (k.session) sessions.push(k.session);
        } catch { /* deleted meanwhile, or not readable */ }
      };
      await Promise.all(Array.from({ length: 8 }, next));
      return { folder: dir, sessions: sessions.sort((a, b) => b.at - a.at) };
    },
    // → { items, earlier: how many came before them }. Item: { who: 'you' | 'claude' | 'note', text, at } | { who: 'step', name, what, result, failed, at }
    // whole: nothing that was said is cut short.
    async open({ project, id, all, whole }) {
      for (const x of [project, id]) if (typeof x !== 'string' || !x || x === '.' || x === '..' || /[\\/\0]/.test(x)) throw new Error('No such session');
      const items = await readSession(path.join(folder(), project, `${id}.jsonl`), whole ? Infinity : TEXT).catch((err) => { throw err.code === 'ENOENT' ? new Error('This session is no longer there') : err; });
      const from = all ? 0 : Math.max(0, items.length - ITEMS);
      return { items: items.slice(from), earlier: from };
    },
  };
  return async (op, args = {}) => {
    if (!Object.hasOwn(ops, op)) return { ok: false, error: `Unknown operation ${op}` };
    try { return { ok: true, ...await ops[op](args) }; } catch (err) { return { ok: false, error: err.message }; }
  };
}

function register(ipcMain) {
  const sessions = createSessions();
  ipcMain.handle('claude-sessions', (_e, { op, ...args } = {}) => sessions(op, args));
}

module.exports = { createSessions, folderOf, register };
