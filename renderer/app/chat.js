// The Claude chat without its looks: one conversation, what Claude is told, and what it may ask the app to do. Asking Claude is
// main/chat.js, which also removes the secrets; running what was allowed is `run`, given by the page.
//
// chat: { id, title, at, placeId: the project it is a topic of | null, items: [Item], messages: [as Bedrock takes them], busy, writing: the answer so far, problem: { text, kind, sso } | null,
//         pending: [content block] | null (what Claude never answered: it goes along with the next try) }
// Item: { who: 'you', text, unsent? } | { who: 'claude', text } | { who: 'note', text }
//     | { who: 'tool', id, name, input, state: 'asked' | 'running' | 'done' | 'failed' | 'refused', summary? }
import { normalizeProject, normalizeRequest, effectiveAuth, activeEnv, uid } from './store.js';

const MAX_TITLE = 80, MOST_WRONG = 4;
export const newChat = () => ({ id: uid(), title: '', at: Date.now(), placeId: null, items: [], messages: [], busy: false, writing: '', problem: null, pending: null });
export const waiting = (chat) => chat.items.filter((x) => x.who === 'tool' && x.state === 'asked');
const running = (chat) => chat.items.some((x) => x.who === 'tool' && x.state === 'running');

// call(op, args) → main/chat.js's answer. run(item) → { text, summary, failed? } does what Claude asked for. settings() → DB.settings.chat.
// secrets() → values only the page knows. check(item) → why a call can't be run, told to Claude, or ''. changed(): the conversation looks different now.
export function createConversation({ call, run, settings, secrets = () => [], changed = () => {}, check = () => '' }, chat = newChat()) {
  let wrongs = 0; // how many answers in a row asked for something that can't be run
  const results = new Map(); // tool call id → its tool_result, until every call of the answer has one
  const note = (text) => chat.items.push({ who: 'note', text });
  const save = () => { if (chat.messages.length) call('save', { chat: { id: chat.id, title: chat.title, at: chat.at, placeId: chat.placeId, items: chat.items, messages: chat.messages }, secrets: secrets() }); };

  // What Claude said, as it can be sent back: a cut-off call can't be run, and an answer can't end in the middle of thinking.
  const keepable = (content, cut) => { const l = content.filter((b) => !(cut && b.type === 'tool_use')); while (l.length && /thinking/.test(l.at(-1).type)) l.pop(); return l; };
  const textOf = (content) => content.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n').trim();

  // Nothing came back: the question is taken out of the conversation and waits for the next try.
  function putBack(content) { chat.messages.pop(); chat.pending = content; }

  async function turn(content) {
    chat.messages.push({ role: 'user', content });
    Object.assign(chat, { at: Date.now(), busy: true, writing: '', problem: null, pending: null }); changed();
    let r; try { r = await call('send', { id: chat.id, settings: settings(), messages: chat.messages, secrets: secrets() }); } catch (err) { r = { ok: false, error: String(err?.message || err), kind: '' }; }
    const partial = chat.writing.trim(); Object.assign(chat, { busy: false, writing: '' });
    if (!r.ok) {
      if (partial) { chat.messages.push({ role: 'assistant', content: [{ type: 'text', text: partial }] }); chat.items.push({ who: 'claude', text: partial }); } else putBack(content);
      if (r.kind === 'stopped') note(partial ? 'You stopped this answer' : 'You stopped before Claude answered'); else chat.problem = { text: r.error, kind: r.kind, sso: !!r.sso };
      const last = chat.items.findLast((x) => x.who === 'you'); if (last && r.unsent) last.unsent = true;
      save(); changed(); return;
    }
    chat.messages[chat.messages.length - 1] = r.sent;
    const { stop_reason: why } = r.message, cut = why === 'max_tokens' || why === 'model_context_window_exceeded', said = keepable(r.message.content, cut || why !== 'tool_use');
    if (why === 'refusal' || !said.length) {
      if (!content.some((b) => b.type === 'tool_result')) chat.messages.pop();
      note(why === 'refusal' ? 'Claude declined to answer this' : 'Claude gave no answer. Try asking in another way.');
    } else {
      chat.messages.push({ role: 'assistant', content: said });
      const text = textOf(said); if (text) chat.items.push({ who: 'claude', text });
      if (why === 'tool_use') for (const b of said) if (b.type === 'tool_use') chat.items.push({ who: 'tool', id: b.id, name: b.name, input: b.input, state: 'asked' });
      if (cut) note(why === 'max_tokens' ? 'The answer was cut off because it got too long' : 'This chat is full. Start a new one to go on.');
    }
    save(); changed();
    // A call that can't be run needs no question to the person.
    let bad = false;
    for (const t of waiting(chat)) { const wrong = badInput(t.name, t.input) || check(t); if (wrong) { bad = true; Object.assign(t, { state: 'failed', summary: wrong }); results.set(t.id, { type: 'tool_result', tool_use_id: t.id, content: wrong, is_error: true }); } }
    wrongs = bad ? wrongs + 1 : 0;
    if (wrongs >= MOST_WRONG) { wrongs = 0; note('Claude didn\'t get this right after several tries. Say it in another way, or do it yourself.'); save(); changed(); return; }
    await answerCalls();
  }
  const takeResults = () => { const l = [...results.values()]; results.clear(); return l; };
  async function answerCalls() { if (results.size && !waiting(chat).length && !running(chat)) await turn(takeResults()); }
  const refused = (t, text) => { t.state = 'refused'; results.set(t.id, { type: 'tool_result', tool_use_id: t.id, content: text }); };
  const call1 = (id) => waiting(chat).find((t) => t.id === id);

  return {
    chat, save,
    // Takes a section of the context out of what goes along with every further question. Thinking is only valid in the conversation it was
    // part of, so it goes too.
    forget(title) {
      const gone = new RegExp(`\\n?<section name="${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">\\n[\\s\\S]*?\\n</section>`, 'g');
      const without = (content) => content.map((b) => (b.type === 'text' && b.text.startsWith('<context>') ? { ...b, text: b.text.replace(gone, '') } : b));
      for (const m of chat.messages) m.content = m.role === 'user' ? without(m.content) : m.content.filter((b) => !/thinking/.test(b.type));
      if (chat.pending) chat.pending = without(chat.pending);
      save();
    },
    // context: contextText() of what changed since the last question, or ''.
    async ask(text, context = '') {
      if (chat.busy || running(chat) || !text.trim()) return false;
      for (const t of waiting(chat)) refused(t, 'The person did not allow this, and wrote the message below instead.');
      chat.title ||= text.trim().split('\n')[0].slice(0, MAX_TITLE);
      chat.items.push({ who: 'you', text: text.trim() });
      await turn([...(chat.pending || []), ...takeResults(), ...(context ? [{ type: 'text', text: context }] : []), { type: 'text', text: text.trim() }]);
      return true;
    },
    async retry() { if (chat.busy || !chat.pending) return; for (const x of chat.items) delete x.unsent; await turn(chat.pending); },
    async allow(id) {
      const t = call1(id); if (!t || chat.busy) return;
      t.state = 'running'; changed();
      let r; try { r = await run(t); } catch (err) { r = { text: String(err?.message || err), summary: String(err?.message || err), failed: true }; }
      Object.assign(t, { state: r.failed ? 'failed' : 'done', summary: r.summary });
      results.set(t.id, { type: 'tool_result', tool_use_id: t.id, content: r.text, ...(r.failed && { is_error: true }) });
      changed(); await answerCalls();
    },
    async refuse(id) { const t = call1(id); if (!t || chat.busy) return; refused(t, 'The person did not allow this.'); changed(); await answerCalls(); },
    stop() { if (chat.busy) call('stop', { id: chat.id }); },
    onEvent(e) { if (e.id !== chat.id || !chat.busy) return; if (e.type === 'text') { chat.writing += e.text; changed(); } },
  };
}

// ---- what Claude is told
// sections: [{ key, text }] from main/claude.js, already without secrets. The tags can't be closed from inside.
const inside = (s) => String(s).replace(/<(\/?)(context|section|instructions)\b/gi, '‹$1$2');
export function contextText(sections, { titles = {}, instructions = '' } = {}) {
  const parts = sections.filter((s) => s.text).map((s) => `<section name="${titles[s.key] || s.key}">\n${inside(s.text)}\n</section>`);
  return [parts.length ? `<context>\n${parts.join('\n')}\n</context>` : '', instructions.trim() ? `The person's standing wishes for your answers: ${instructions.trim()}` : ''].filter(Boolean).join('\n\n');
}
// An answer without the lines that are shown elsewhere → { text, next: [at most 2 questions], notes: [[line number, text], at most 3] }
export function answerParts(answer) {
  const next = [], notes = [], text = answer.split('\n').filter((l) => {
    const q = /^\s*>>\s+(.+)$/.exec(l), n = /^\s*@(\d{1,6})\s+(.+)$/.exec(l);
    if (q) next.push(q[1].trim()); if (n) notes.push([+n[1], n[2].trim()]); return !q && !n;
  }).join('\n').trim();
  return { text, next: next.slice(0, 2), notes: notes.slice(0, 3) };
}
const CITED = /\[lines? (\d+)(?:\s*[-–]\s*(\d+))?\]/g;
// Which lines the answers speak of → Map(line number → note, or '' for one that is only referred to)
export function markedLines(chat) {
  const out = new Map();
  for (const x of chat.items) if (x.who === 'claude') {
    for (const [, a, b] of x.text.matchAll(CITED)) for (let n = +a; n <= Math.min(+(b || a), +a + MOST); n++) if (!out.get(n)) out.set(n, '');
    for (const [n, t] of answerParts(x.text).notes) out.set(n, t);
  }
  return out;
}

// ---- what Claude may ask for
const READS = new Set(['GET', 'HEAD', 'OPTIONS']), METHODS = new Set([...READS, 'POST', 'PUT', 'PATCH', 'DELETE']);
export const onlyReads = (input) => READS.has(input.method);
const parsed = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u : null; } catch { return null; } };
export function badInput(name, i) {
  const str = (...keys) => keys.every((k) => typeof i?.[k] === 'string');
  if (name === 'find_log_groups') return str('text') ? '' : 'The text to look for is missing';
  if (name === 'find_files') return str('text') && i.text.trim() ? '' : 'The text to look for is missing';
  if (name === 'change_setup') return i?.changes && typeof i.changes === 'object' ? '' : 'The changes are missing';
  if (name === 'run_task') return ['name', 'kind', 'tag'].some((k) => i?.[k] !== undefined && typeof i[k] !== 'string') || !i?.name?.trim() === !i?.tag?.trim() ? 'Give either a name or a tag' : '';
  if (name === 'search_logs') return !str('where', 'text') || !i.where.trim() ? 'Say which log to search' : Number.isInteger(i.minutes) && i.minutes >= 1 && i.minutes <= 10080 ? '' : 'minutes has to be a whole number from 1 to 10080';
  if (name !== 'send_request') return `There is no tool ${name}`;
  if (!str('method', 'url') || !METHODS.has(i.method)) return 'The method or the address is missing';
  const u = parsed(i.url); if (!u) return 'The address has to be a full one, with http:// or https://';
  if (u.username || u.password) return 'The address must not hold a name or password';
  return /\{\{|%7B%7B/i.test(`${i.url}${i.body || ''}${i.content_type || ''}`) ? 'Variables such as {{name}} can\'t be used' : '';
}

// The request to send for Claude → { loc, signedIn }. base: the request it asks about as it was sent, { loc, url }, or null. Only the same
// server gets that request's headers and sign-in; another one gets neither, nor cookies or a client certificate. Redirects aren't followed:
// they could lead away from the address the person allowed.
export function requestFor(input, base) {
  const same = !!base && parsed(base.url)?.origin === parsed(input.url).origin;
  const headers = same ? base.loc.r.headers.filter((h) => h.on && !/^(content-(type|length)|host)$/i.test(h.k)).map((h) => ({ ...h })) : [];
  if (input.body) headers.push({ k: 'Content-Type', v: input.content_type || 'application/json', on: true });
  const env = base && activeEnv(base.loc.p), r = normalizeRequest({ id: uid(), name: 'Asked by Claude', method: input.method, url: input.url, headers, body: input.body ? { type: 'raw', text: input.body, form: [] } : undefined,
    auth: same ? structuredClone(effectiveAuth(base.loc)) : { type: 'none' }, options: { followRedirects: false } });
  if (same) return { loc: { p: base.loc.p, f: null, r }, signedIn: r.auth.type !== 'none' };
  const network = env && { ...env.network, certFile: '', keyFile: '', pfxFile: '', passphrase: '' };
  return { loc: { p: normalizeProject({ id: uid(), name: '', correlation: false, envs: env ? [{ id: 'env', name: env.name, network }] : [], activeEnv: 'env' }), f: null, r }, signedIn: false };
}
const cap = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…(${s.length - n} more characters)` : s);
export function responseResult(res) {
  if (res.error) return { text: `No response: ${res.error}`, summary: `No response: ${res.error}`, failed: true };
  const headers = Object.entries(res.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  return { text: `HTTP ${res.status} ${res.statusText || ''} in ${res.time} ms\n${headers}\n\n${res.binary ? '(a file, not text)' : cap(res.body || '(no body)', 20_000)}`, summary: `${res.status} ${res.statusText || ''}`.trim() };
}

// ---- log lines. They are numbered through the whole chat, so that Claude's [lines 12-18] says which.
const MOST = 300, MOST_CHARS = 40_000, BUCKETS = 12;
const two = (n) => String(n).padStart(2, '0');
export const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
// lines: [[when in ms | null, text]], oldest first. first: the number of the first line. more: AWS had more than were read.
export function logResult({ where, text, minutes, lines, first, more = false, now = Date.now() }) {
  const from = now - minutes * 60_000, size = (minutes * 60_000) / BUCKETS, times = lines.map((l) => l[0]).filter((t) => t != null);
  const counts = times.length ? Array.from({ length: BUCKETS }, (_, i) => { const a = from + i * size, n = times.filter((t) => t >= a && (i === BUCKETS - 1 || t < a + size)).length; return `${clock(a)} ${n}`; }).join(', ') : '';
  const shown = []; let chars = 0;
  for (const [at, t] of lines.slice(-MOST).reverse()) { const l = `${at == null ? '' : `${clock(at)} `}${t.replace(/\s*\n\s*/g, ' ⏎ ')}`; if ((chars += l.length) > MOST_CHARS && shown.length) break; shown.unshift(l.slice(0, 4000)); }
  const count = `${lines.length}${more ? ' or more' : ''} line${lines.length === 1 && !more ? '' : 's'}`;
  return { count, shown: shown.length, next: first + shown.length, text: [`${count} in ${where}${text ? ` with "${text}"` : ''}, last ${minutes} minutes.`, ...(counts ? [`How many from each time on: ${counts}`] : []),
    ...(shown.length < lines.length ? [`Only the latest ${shown.length} are shown.`] : []), ...shown.map((l, i) => `${first + i}| ${l}`)].join('\n') };
}
// Lines of a server log from the context → the same, numbered. Headings ('# name') aren't lines.
export function numberLines(text, first) { let n = first; const out = text.split('\n').map((l) => (l.startsWith('# ') || !l.trim() ? l : `${n++}| ${l}`)); return { text: out.join('\n'), next: n }; }
// What holds numbered lines: results, and the context (never what the person typed).
const numbered = (chat) => chat.messages.filter((m) => m.role === 'user').flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_result' ? [String(b.content)] : b.type === 'text' && b.text.startsWith('<context>') ? [b.text] : [])));
export const nextLine = (chat) => 1 + Math.max(0, ...numbered(chat).flatMap((t) => [...t.matchAll(/^(\d+)\| /gm)].map((m) => +m[1])));
// The lines a citation means, as they were given to Claude → { where, lines: [text] } | null
export function citedLines(chat, from, to = from) {
  for (const t of numbered(chat)) {
    const lines = [...t.matchAll(/^(\d+)\| (.*)$/gm)].filter((m) => +m[1] >= from && +m[1] <= to).map((m) => m[2]);
    if (lines.length) return { where: /^\d+(?: or more)? lines? in (.+?)(?: with "|, last )/m.exec(t)?.[1] || '', lines };
  }
  return null;
}
