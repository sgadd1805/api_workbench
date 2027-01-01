import { currentProject } from './store.js';
import { codeFolders } from './rally.js';

// The branch compare page's state (views/branches.js draws it, actions/branches.js changes it), one per code folder for
// the session. A side is { folder: the clone it's in ('' = this project's), kind, name }.
const states = new Map();

const fresh = (folder) => ({
  folder,
  refs: null,            // main/gitcompare.js branchesIn(): this repository first, then its other clones
  a: null, b: null,      // compared: b against a
  since: true,           // only what b changed since they split; false: everything that differs
  spaces: true,          // false leaves out changes in spaces only
  result: null,          // compareBranches(): { from, to, split, files, commits, more, behind }
  loading: false, error: '',
  filter: '', list: 'files', // the list shown: 'files' | 'commits'
  diff: null,            // the open file: { file, from, patch, text, truncated, error }
  split: false, picked: new Set(),
  cover: null, coverRun: null, // which changed lines no test runs (coverage.js)
});
export function branchState(folder) {
  if (!states.has(folder)) states.set(folder, fresh(folder));
  return states.get(folder);
}

// The folder that is compared in: the project's, else the one chosen, else the only one a project has. pick: chooses one
let chosen = '';
export function compareFolder(pick) {
  if (pick) chosen = pick;
  const p = currentProject(); if (p) return p.codeFolder || '';
  const l = codeFolders(); return chosen || (l.length === 1 ? l[0].codeFolder : '');
}

export const sideKey = (s) => (s ? [s.folder, s.kind, s.name].join('\n') : '');
export const sideOf = (key) => { const [folder, kind, name] = key.split('\n'); return { folder, kind, name }; };
export function exists(refs, s) {
  const r = s && refs?.find((x) => x.folder === s.folder);
  return !!r && (s.kind === 'commit' || (r[{ local: 'local', remote: 'remote', tag: 'tags' }[s.kind]] || []).some((x) => x.name === s.name));
}

// What to compare at first: the branch you're on against the main one; on the main one, the latest other branch against it.
export function firstSides(refs) {
  const { local, remote } = refs[0], here = local.find((b) => b.current);
  const side = (kind, b) => b && { folder: refs[0].folder, kind, name: b.name };
  const main = ['main', 'master', 'develop', 'trunk'].map((n) => local.find((b) => b.name === n)).find(Boolean);
  const a = side('local', main) || side('remote', remote.find((b) => /\/(main|master)$/.test(b.name))) || side('local', local.find((b) => b !== here));
  const other = here && here.name !== a?.name ? here : local.find((b) => b.name !== a?.name);
  return { a: a || side('local', here), b: side('local', other) || side('remote', remote.find((b) => b.name !== a?.name)) || a };
}
export const filesShown = (st) => { const q = st.filter.toLowerCase(); return (st.result?.files || []).filter((f) => !q || f.path.toLowerCase().includes(q) || f.from?.toLowerCase().includes(q)); };
