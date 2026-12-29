// Where the Claude chat is shown: on a response, on the open CloudWatch log group, or on the Claude page. Each place has a Spot, which
// keeps its conversation (chat.js) and what that is about. Doing: actions/chat.js; drawing: views/chat.js.
//
// Spot: { key, kind: 'response' | 'logs' | 'page', shown, talk: createConversation(), draft, view: 'chat' | 'sent',
//         sections: [{ key, title, text }] | null (what Claude is told, without secrets; null = not gathered yet), off: Set of section keys left out,
//         gathering, told: Set of section keys it was told, peek: [from, to] | null (lines shown below the answer),
//         sheet: [[number, text]] (the server log of a response), ids: Map(line number → id in the open log group),
//         res, reqId, envId (response) | placeId, group, seen: Set of the line ids it was told, question (logs) }
import { DB, project, uid } from './store.js';

export const chatOn = () => !!DB.settings.chat?.on;
// How Claude is reached, in the words of every place that asks it: privately, or at Amazon's public address when no private one is filled in.
export const isPrivateWay = () => !!DB.settings.chat.address?.trim();
export const wayName = () => (isPrivateWay() ? 'Private AWS connection' : 'Amazon Bedrock, over the internet');
export const offlineHint = (kind) => (kind !== 'unreachable' ? '' : ` Check ${isPrivateWay() ? 'that your VPN is connected' : 'your internet connection or VPN'}, then try again.`);
export const modelName = (id) => { if (/^arn:.*inference-profile\//.test(id || '') && !/claude-/.test(id)) return `your inference profile ${id.split('/').at(-1)}`; const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id || ''); return m ? `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id || 'Claude'; };

export const TITLES = { request: 'Request', requestBody: 'Request body', response: 'Response', responseBody: 'Response body', spec: 'Spec check', warnings: 'Warnings', timing: 'Timing', logs: 'Server log', lastGood: 'Last response that worked', commits: 'Recent commits',
  page: 'Page', console: 'Console', network: 'Network calls', lines: 'Log lines', sources: 'Logs it can ask to search',
  note: 'Note from the review', changes: 'Changes in the file', output: 'Output', files: 'Source files', fix: 'What Claude suggested' };

const spots = new Map();
export const allSpots = () => [...spots.values()];
export const spotAt = (key) => spots.get(key) || null;
export const spotOf = (chatId) => allSpots().find((s) => s.talk.chat.id === chatId) || null;
export function addSpot(spot) { const s = { shown: true, draft: '', view: 'chat', sections: null, off: new Set(), gathering: false, told: new Set(), peek: null, sheet: [], ids: new Map(), ...spot }; spots.set(s.key, s); prune(); return s; }
export const dropSpot = (key) => spots.delete(key);
// Chats are saved, so only the latest places are held on to.
function prune() { for (const s of allSpots()) { if (spots.size <= 40) return; if (!s.shown && !s.talk.chat.busy) spots.delete(s.key); } }

// A response is known by its object; one from History or the proxy is made anew on each look, so by its id.
const keys = new WeakMap();
export function responseKey(res, slot, id) { if (slot === 'history' || slot === 'proxy') return `${slot}:${id}`; if (!keys.has(res)) keys.set(res, `res:${uid()}`); return keys.get(res); }
export const logsKey = (placeId, group) => `logs:${placeId}:${group}`;

// The Claude page: which chat is open, the earlier ones, and the setup. sessions: Claude Code's, as main/sessions.js lists them (null: not
// read yet); past: the one that is open instead of a chat, { id, project, title, …, items, earlier } (items null: being read);
// find: what their list is narrowed to; every: more than the latest are shown.
export const claudePage = { key: null, list: null, setup: false, profiles: null, files: '', models: [], steps: null, checking: false, other: false, sessions: null, sessionsError: '', past: null, find: '', every: false, filled: null };

// Speaking instead of typing (actions/voice.js), in one chat at a time. chat: its id; state: 'starting' | 'listening' | 'writing'; since: when it began to listen
export const voice = { chat: null, state: '', since: 0 };

// The topics: every chat under the project it belongs to, latest first → [{ id: project id or '', name, folded, topics: [{ id, title, at, open }] }].
// One whose project was deleted, or that never had one, is under "No project".
export function topicGroups() {
  const now = spotAt(claudePage.key), live = allSpots().filter((s) => s.talk.chat.items.length || s === now).map((s) => s.talk.chat), ids = new Set(live.map((c) => c.id));
  const all = [...live, ...(claudePage.list || []).filter((c) => !ids.has(c.id))].sort((a, b) => b.at - a.at);
  return [...DB.projects, { id: '', name: 'No project' }].map(({ id, name }) => ({ id, name, folded: DB.settings.layout.chatFolded.includes(id),
    topics: all.filter((c) => (project(c.placeId)?.id || '') === id).map((c) => ({ id: c.id, title: c.title || 'New topic', at: c.at, open: !claudePage.past && c.id === now?.talk.chat.id })) }));
}
