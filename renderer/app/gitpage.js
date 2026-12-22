// The Git page's state (views/gitpage.js draws it, actions/gitpage.js changes it), one per code folder for the session.
const pages = new Map();

const fresh = (folder) => ({
  folder,
  overview: null,        // main/gitrepo.js overview(): branches, tags, stashes, files, the operation under way
  log: null,             // { commits, more, connected }
  error: '', busy: '',   // busy: what's running, e.g. 'Push'
  scope: 'all', limit: 300, query: '', file: '', // what the graph shows: all branches or the current one; a search; one file's history
  sel: 'wip',            // 'wip' (the working tree) or a commit id
  commit: null,          // the selected commit's detail
  diff: null,            // the open file: { file, from, area, hash, conflict, patch, text, truncated, error }
  picked: new Set(),     // lines chosen in the diff: 'hunk:line'
  split: false,          // side-by-side diff
  copies: null,          // main/gitcopies.js copies(): worktrees and other clones; copiesAt: when they were read
  copiesAt: 0,
  message: '', amend: false,
  refFilter: '', closed: new Set(['tags']), // sections of the branch list that are folded
});

export function gitPage(folder) {
  if (!pages.has(folder)) pages.set(folder, fresh(folder));
  return pages.get(folder);
}

export const conflicted = (o) => o?.files.filter((f) => f.conflict) || [];
export const unstagedFiles = (o) => o?.files.filter((f) => f.unstaged) || [];
export const stagedFiles = (o) => o?.files.filter((f) => f.staged) || [];
export const currentBranch = (o) => o?.local.find((b) => b.current) || null;
// The other worktree a local branch is open in, or null: git has a branch in one worktree at a time.
export const openElsewhere = (page, branch) => page.copies?.list.find((c) => !c.clone && !c.missing && c.branch === branch && c.path !== page.copies.current) || null;
// Paths git needs to be told about a file: a rename is two.
export const pathsOf = (f) => (f.from ? [f.from, f.path] : [f.path]);
// The lines chosen in one hunk, or null for none.
export function pickedIn(page, hunk) {
  const lines = [...page.picked].map((k) => k.split(':').map(Number)).filter(([h]) => h === hunk).map(([, l]) => l);
  return lines.length ? new Set(lines) : null;
}
