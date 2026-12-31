// The Claude Code setup page (views/claudesetup.js, actions/claudesetup.js): what is shown of what main/claudesetup.js read, and in
// which words. No DOM here.
import { DB, GENERAL, S, currentPlace } from './store.js';

const C = S.claudeSetup;
export const KINDS = [['skills', 'Skills', 'layers'], ['commands', 'Slash commands', 'commands'], ['agents', 'Subagents', 'chat'], ['docs', 'CLAUDE.md and rules', 'book'], ['hooks', 'Hooks', 'pipeline'], ['servers', 'MCP servers', 'plugins'], ['plugins', 'Plugins', 'tools'], ['rules', 'Permissions', 'lock'], ['files', 'Settings files', 'gear']];
export const titleOf = (kind) => KINDS.find(([k]) => k === kind)[1];
export const ONE = { skills: 'skill', commands: 'command', agents: 'subagent' };

// ---- the project looked at: the one that's open or, in VS Code, the window's folder (C.here), until another is chosen here
export function setupPlaces() {
  const here = currentPlace(), all = [here, ...DB.projects].filter((p, i, a) => p.codeFolder && a.findIndex((x) => x.codeFolder === p.codeFolder) === i);
  return [...all.map((p) => ({ folder: p.codeFolder, name: p.name || p.codeFolder })), ...C.here.filter((f) => !all.some((p) => p.codeFolder === f)).map((f) => ({ folder: f, name: f.split(/[\\/]/).filter(Boolean).at(-1) || f }))];
}
export function setupFolder() {
  const here = currentPlace(), p = C.picked;
  return p && p.for === here.id && (!p.folder || setupPlaces().some((x) => x.folder === p.folder)) ? p.folder : here.codeFolder || (here.id === GENERAL && C.here[0]) || '';
}
export const placeName = () => setupPlaces().find((p) => p.folder === setupFolder())?.name || '';

// ---- words
const base = (p) => p.replace(/[\\/]+$/, '');
export function shortPath(p, d = C.data) {
  const under = (root) => root && (p === base(root) || p.startsWith(`${base(root)}/`) || p.startsWith(`${base(root)}\\`));
  if (!d) return p; if (under(d.folder)) return p.slice(base(d.folder).length + 1) || '.'; return under(d.home) ? `~${p.slice(base(d.home).length)}` : p;
}
export const SCOPE = { user: 'Yours', synced: 'From claude.ai', project: 'This project', local: 'This project, only you', plugin: 'From plugins', managed: 'Your organization', memory: 'What Claude Code noted itself', state: 'Claude Code\'s own file' };
const LONG = { ...SCOPE, user: 'Yours, in every project', project: 'This project, shared with the team' };
export const scopeName = (kind, scope) => (ONE[kind] ? SCOPE : LONG)[scope];
const ORDER = ['user', 'synced', 'project', 'local', 'plugin', 'managed', 'memory', 'state'];

export const STATES = [['on', 'On'], ['name-only', 'Name only'], ['user-invocable-only', 'Only when you type it'], ['off', 'Off']];
export const STATE_HINT = { 'name-only': 'Claude sees its name, but not when to use it', 'user-invocable-only': 'Claude doesn\'t know of it, and you can start it' };
export const WHO = [['both', 'Claude and you'], ['you', 'Only you'], ['claude', 'Only Claude']];

// [event, when it runs, what its matcher is about: '' where it has none]
export const EVENTS = [['PreToolUse', 'Before Claude uses a tool', 'tool'], ['PostToolUse', 'After Claude used a tool', 'tool'], ['PostToolUseFailure', 'After a tool failed', 'tool'], ['PermissionRequest', 'When Claude asks for permission', 'tool'], ['UserPromptSubmit', 'When you send a message', ''], ['Stop', 'When Claude is done', ''],
  ['SubagentStart', 'When a subagent starts', 'subagent'], ['SubagentStop', 'When a subagent is done', 'subagent'], ['Notification', 'When Claude Code notifies you', 'kind'], ['SessionStart', 'When a session starts', 'kind'], ['SessionEnd', 'When a session ends', 'kind'], ['PreCompact', 'Before a long session is summed up', 'kind'], ['PostCompact', 'After a long session was summed up', 'kind']];
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export function whenOf({ event, matcher }) {
  const tools = matcher.split('|'), edits = matcher && tools.every((t) => EDITS.has(t)); if (edits && event === 'PreToolUse') return 'Before Claude edits a file'; if (edits && event === 'PostToolUse') return 'After Claude edits a file';
  return EVENTS.find(([e]) => e === event)?.[1] || event;
}
export const onlyFor = (matcher) => (!matcher || matcher === '*' ? '' : /^[\w-]+(\|[\w-]+)*$/.test(matcher) ? `Only for ${matcher.split('|').join(', ').replace(/, ([^,]*)$/, ' and $1')}` : `Only for ${matcher}`);
export const RULES = [['deny', 'Never'], ['ask', 'Asks first'], ['allow', 'Without asking']];
export const MODES = { default: 'asks before it changes anything', acceptEdits: 'edits files without asking', plan: 'plans, and changes nothing', auto: 'decides by itself what to ask about', dontAsk: 'refuses what isn\'t allowed, without asking', bypassPermissions: 'does everything without asking' };

// ---- lists
const isOff = (x) => x.off || x.state === 'off';
export const FILTERS = [['all', 'All', () => true], ['user', 'Yours', (x) => ['user', 'synced'].includes(x.scope)], ['project', 'This project', (x) => x.scope === 'project'], ['plugin', 'From plugins', (x) => x.scope === 'plugin'], ['off', 'Turned off', isOff]];
export const itemsOf = (kind, d = C.data) => (d ? d[kind] : []);
export const countOf = (kind, d = C.data) => (kind === 'files' ? itemsOf(kind, d).filter((f) => f.there).length : itemsOf(kind, d).length);
export function shownItems(kind = C.kind, d = C.data) {
  const words = C.find.toLowerCase().split(/\s+/).filter(Boolean), pass = ONE[kind] ? FILTERS.find(([f]) => f === C.filter)[2] : () => true;
  return itemsOf(kind, d).filter((x) => pass(x) && words.every((w) => `${x.name} ${x.description}`.toLowerCase().includes(w)));
}
export const groupsOf = (items) => ORDER.map((scope) => ({ scope, items: items.filter((x) => x.scope === scope) })).filter((g) => g.items.length);
export const picked = () => (C.at && itemsOf(C.kind).find((x) => x.id === C.at)) || null;
export const canChange = (x) => (C.kind === 'servers' ? ['user', 'project', 'local'] : ['user', 'project']).includes(x.scope);

// ---- arguments on one line: those with a space or a quote stand in quotes, and a backslash is only a backslash (C:\tools\x)
export const joinArgs = (args) => args.map((a) => (a && !/[\s'"]/.test(a) ? a : !a.includes('"') ? `"${a}"` : a.split(/(")/).filter(Boolean).map((p) => (p === '"' ? '\'"\'' : `"${p}"`)).join(''))).join(' ');
export function splitArgs(line) {
  const out = []; let now = null, quote = '';
  for (const c of line) { if (quote) { if (c === quote) quote = ''; else now += c; } else if (c === '"' || c === '\'') { quote = c; now ??= ''; } else if (/\s/.test(c)) { if (now !== null) out.push(now); now = null; } else now = (now ?? '') + c; }
  return now === null ? out : [...out, now];
}

// ---- hidden values: main sends ••••••1 for the first one
export const isHidden = (s) => /•{6}\d+/.test(s);
export const masked = (s) => String(s).replace(/•{6}\d+/g, '••••••');
export const withSecrets = (s, secrets) => String(s).replace(/•{6}\d+/g, (k) => (Object.hasOwn(secrets, k) ? secrets[k] : k));
export const commandOf = (s) => masked(s.type === 'stdio' ? [s.command, joinArgs(s.args)].filter(Boolean).join(' ') : s.url);

// ---- what is being changed
export const draftOf = (x, kind = C.kind) => ({ id: x.id, seen: x.seen, changed: false, values: structuredClone(kind === 'servers' ? { type: x.type, command: x.command, args: joinArgs(x.args), url: x.url, env: x.env, headers: x.headers } : { description: x.description, hint: x.hint, model: x.model, who: x.who, tools: x.tools, body: x.body }) });
export const newForm = (kind) => ({ kind, scope: 'user', name: '', values: kind === 'servers' ? { type: 'stdio', command: '', args: '', url: '', env: [], headers: [] } : { description: '', hint: '', model: '', who: 'both', tools: [], body: '' } });
export const isDirty = () => !!(C.draft?.changed || C.form?.changed);
export function creates(f = C.form, d = C.data) {
  const sep = d.own.includes('\\') ? '\\' : '/', name = f.name.trim() || 'name', dir = f.scope === 'user' ? d.own : `${base(d.folder)}${sep}.claude`;
  if (f.kind === 'servers') return shortPath(f.scope === 'project' ? `${base(d.folder)}${sep}.mcp.json` : d.state);
  return shortPath(f.kind === 'skills' ? [dir, 'skills', name, 'SKILL.md'].join(sep) : `${[dir, f.kind, ...name.split(':')].join(sep)}.md`);
}
