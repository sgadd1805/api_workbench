// Rally's state for the session (reading: main/rally.js; drawing: views/rally.js; doing: actions/rally.js). Where to look is kept in
// DB.settings.rally: { workspace: { id, name }, team: { id, name } | null, mine, page: rallypage.js }.
import { DB, currentProject } from './store.js';

export const rally = {
  server: undefined,            // undefined: not read yet, null: none is set up, else { id, url, user, unreadable }
  user: null, workspaces: [], iterations: [], error: '',
  iteration: null,              // the chosen one's id, '' = any
  list: { items: null, loading: false, error: '', at: 0 }, filter: '',
  open: null,                   // the ticket on the page: { id, item, error, code: { branches, commits } | null, refs: gitRepo('overview') | null }
  customizing: false,           // the ticket's page shows its Customize panel
  more: { workspace: 0, fields: null, reading: false, error: '', filter: '' }, // the workspace's fields that can be added there
  folder: '',                   // the code folder to check against, chosen while no project with one is open
  titles: new Map(),            // ticket → { item | null when there's none, at }, for the to-do list
};

export const currentIteration = (list, now = Date.now()) => list.find((i) => Date.parse(i.start) <= now && now <= Date.parse(i.end)) || null;
export const isTicket = (text) => /^[a-z]{1,5}\d+$/i.test(text.trim());
// How far it is: 'blocked' | 'done' | 'going' | 'new'
export const stateKind = (x) => (x.blocked ? 'blocked' : /^(completed|accepted|closed|fixed|released?)/i.test(x.state) ? 'done' : /progress|develop/i.test(x.state) ? 'going' : 'new');
export const stateWord = (s) => (s === 'In-Progress' ? 'In progress' : s || 'No state');

export function branchName(item) {
  const words = item.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  let slug = ''; for (const w of words) { if ((slug + w).length > 40) break; slug += `-${w}`; }
  return `${item.kind === 'defect' ? 'fix' : 'feature'}/${item.id}${slug}`;
}
export const names = (text, id) => new RegExp(`(?<![a-z0-9])${id}(?![a-z0-9])`, 'i').test(text);
export const commitsNaming = (commits, id) => commits.filter((c) => names(c.subject, id));
// The to-do list says which tickets it shows; whoever reads them listens (actions/rally.js).
let listener = () => {};
export const onTicketsShown = (fn) => { listener = fn; };
export const ticketsShown = (ids) => { if (rally.server) queueMicrotask(() => listener(ids)); };
export const titleOf = (id) => rally.titles.get(id)?.item || null;
export const codeFolders = () => [...new Map(DB.projects.filter((p) => p.codeFolder).map((p) => [p.codeFolder, p])).values()];
// Whose code a ticket is looked up in: the project's, else the chosen one or the only one there is
export const codeFolderFor = () => { if (currentProject()?.codeFolder) return currentProject().codeFolder; const l = codeFolders(); return (l.find((p) => p.codeFolder === rally.folder) || (l.length === 1 ? l[0] : null))?.codeFolder || ''; };
