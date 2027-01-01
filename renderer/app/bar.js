// The left bar's groups, and the order of their pages, which are hidden and which are pinned (DB.settings.layout.barOrder,
// barHidden, barPins). No DOM here: the VS Code extension groups its own list of the pages with this too.

// A page in none of them is listed under More.
export const GROUPS = [
  { id: 'requests', title: 'Requests', icon: 'requests', pages: ['requests'] },
  { id: 'code', title: 'Code', icon: 'code', pages: ['files', 'search', 'git', 'branches', 'stories', 'releasecheck', 'mdhistory', 'settingscheck', 'vscode'] },
  { id: 'running', title: 'Run', icon: 'run', pages: ['run', 'pipelines', 'commands', 'dashboard', 'localaws', 'hang'] },
  { id: 'data', title: 'Data', icon: 'database', pages: ['database', 'aws', 'jobschedules', 'cloudwatch', 's3', 'sqs', 'ddb'] },
  { id: 'work', title: 'Work', icon: 'work', pages: ['morning', 'projects', 'rally', 'gitlab', 'todos', 'vault', 'meetnotes', 'notes'] },
  { id: 'claude', title: 'Claude', icon: 'chat', pages: ['claude', 'claudesetup', 'knowledge'] },
  { id: 'more', title: 'More', icon: 'more', pages: ['swagger', 'audio', 'performance', 'tools'] },
];
export const groupOf = (id) => GROUPS.find((g) => g.pages.includes(id)) || GROUPS.at(-1);

// pages: [{ id, title, name }] that are shown, in the bar's order → the groups that have any, each with its pages. One that
// is left with a single page of several goes by that page's name.
export function grouped(pages) {
  return GROUPS.map((g) => {
    const own = pages.filter((x) => groupOf(x.id) === g);
    const only = own.length === 1 && g.pages.length > 1 ? own[0] : null;
    return { id: g.id, title: only ? only.title : g.title, icon: only ? only.name : g.icon, pages: own };
  }).filter((g) => g.pages.length);
}

// ids in the order that was chosen. An icon that came later goes after the one it follows by default.
export function inOrder(ids, order = []) {
  const out = (order || []).filter((id, i, all) => ids.includes(id) && all.indexOf(id) === i);
  for (const [i, id] of ids.entries()) if (!out.includes(id)) out.splice(i ? out.indexOf(ids[i - 1]) + 1 : 0, 0, id);
  return out;
}

// id moved to just before another, or to the end.
export function placeBefore(ids, id, before) {
  if (id === before) return ids;
  const rest = ids.filter((x) => x !== id), at = before ? rest.indexOf(before) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, id);
  return rest;
}

// id one step up (-1) or down (1) past its neighbour among those seen; the others in between don't count as a step.
export function step(ids, seen, id, by) {
  const to = seen.indexOf(id) + by;
  if (to < 0 || to >= seen.length) return ids;
  return by < 0 ? placeBefore(ids, id, seen[to]) : placeBefore(ids, id, ids[ids.indexOf(seen[to]) + 1]);
}
