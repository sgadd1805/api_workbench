// Which repository and branch a folder is in, for every line that names them (the status bar, below a Claude chat).
// A folder is asked about when a line about it is drawn and what is known is old; onRepoChange hears of an answer that differs.
import { relPath } from '../shared/paths.js';

const known = new Map(); // folder → { at: when it was asked, asked: the question on its way, answered, top, branch ('HEAD': on none), head }
const listeners = [];
export const onRepoChange = (fn) => listeners.push(fn);
const tell = () => { for (const fn of listeners) fn(); };

// → { top, branch, head }, or null for no folder. All are '' outside a repository, and until git has answered once (answered).
export function repoAt(folder, maxAge = 30000) {
  if (!folder) return null;
  if (!known.has(folder)) known.set(folder, { at: 0, asked: null, answered: false, top: '', branch: '', head: '' });
  const k = known.get(folder);
  if (Date.now() - k.at > maxAge) {
    const asked = k.asked = {}; k.at = Date.now();
    window.electronAPI.gitInfo(folder).catch(() => null).then((r) => {
      if (k.asked !== asked) return; // the branch was switched meanwhile, so it was asked again
      const { top = '', branch = '', head = '' } = r?.ok ? r : {}, same = k.answered && k.top === top && k.branch === branch && k.head === head;
      Object.assign(k, { asked: null, answered: true, top, branch, head }); if (!same) tell();
    });
  }
  return k;
}
// The app switched the branch there: what was known is shown until git has answered again.
export function forgetBranch(folder) { const k = known.get(folder); if (k) { k.at = 0; tell(); } }

const nameOf = (path) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
// A folder inside a repository is named with the repository's own folder, which tells worktrees apart: orders-fix/service
export function folderLabel(folder, top = '') {
  const inside = top ? relPath(top, folder) : folder;
  return inside === folder ? nameOf(folder) : `${nameOf(top)}/${inside}`;
}
export const branchText = ({ branch, head }) => (branch !== 'HEAD' ? branch : head ? `at ${head}` : 'on no branch');
