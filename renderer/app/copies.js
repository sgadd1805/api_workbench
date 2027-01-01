// The copies of a repository on this computer (its worktrees and other clones, main/gitcopies.js): which one a folder
// belongs to, and moving a project's paths to another one.
import { joinPath, relPath } from '../shared/paths.js';

const known = new Map(); // copy's path → { name, branch, detached, head, changes, … }

// Takes in what main/gitcopies.js listed. Copies whose folders have the same name are told apart by the one above.
export function noteCopies(list) {
  const parts = (c) => c.path.split(/[\\/]/).filter(Boolean);
  const names = list.map((c) => c.name);
  for (const c of list) {
    if (names.indexOf(c.name) !== names.lastIndexOf(c.name)) c.name = parts(c).slice(-2).join('/');
    c.repo = list[0].path;
    known.set(c.path, c);
  }
}
// How many copies there are of the repository a folder is in.
export const copyCount = (folder) => { const c = copyOf(folder); return c ? [...known.values()].filter((x) => x.repo === c.repo && !x.missing).length : 0; };
export const forgetCopy = (path) => known.delete(path);
// The Git page's overview is newer than the list for the copy it's about.
export function noteBranch(o) {
  const c = known.get(o.repo);
  if (c) Object.assign(c, { branch: o.branch, detached: o.detached, head: o.head, changes: o.files.length });
}

const holds = (root, folder) => root === folder || relPath(root, folder) !== folder;
// The copy a folder is in (a worktree can lie inside another copy: the nearest one counts), or null.
export function copyOf(folder) {
  let best = null;
  if (folder) for (const c of known.values()) if (holds(c.path, folder) && c.path.length > (best?.path.length || 0)) best = c;
  return best;
}
export const branchLabel = (c) => c.branch || (c.head ? `at ${c.head.slice(0, 7)}` : '');
export const inCopy = (folder, path) => copyOf(folder)?.path === path || holds(path, folder);

// Points a project at another copy: its code folder, and the files it names inside the old one (request bodies, .proto
// files, certificates, specs, task folders, log files). from: the old copy's folder, in every way it may be written.
export function movePaths(p, from, to) {
  const move = (x) => {
    for (const root of from) { if (x === root) return to; const rel = relPath(root, x); if (rel !== x) return joinPath(to, rel); }
    return x;
  };
  const set = (o, k) => { if (o && typeof o[k] === 'string' && o[k]) o[k] = move(o[k]); };
  set(p, 'codeFolder');
  for (const r of [...p.requests, ...p.folders.flatMap((f) => f.requests)]) {
    set(r.body, 'file');
    for (const x of r.body?.form || []) if (x.file) set(x, 'v');
    set(r.grpc, 'protoFile');
    if (r.grpc?.includeDirs) r.grpc.includeDirs = r.grpc.includeDirs.split(/[\n,]/).map((d) => d.trim()).filter(Boolean).map(move).join(', ');
  }
  for (const e of p.envs) for (const k of ['caFile', 'certFile', 'keyFile', 'pfxFile']) set(e.network, k);
  for (const d of p.databases || []) set(d, 'caFile');
  for (const c of p.changelogs || []) set(c, 'file');
  if (p.codeQueries) set(p.codeQueries, 'folder');
  if (p.settingsCheck) { set(p.settingsCheck, 'codeFolder'); for (const e of p.settingsCheck.environments) set(e, 'file'); }
  for (const x of p.localAws?.items || []) { set(x, 'file'); set(x, 'folder'); }
  for (const s of p.specs || []) if (s.source?.type === 'file') set(s.source, 'location');
  for (const t of p.tasks || []) set(t, 'cwd');
  for (const s of p.logSources || []) if (s.type === 'file') set(s, 'path');
  for (const s of (p.pipelines || []).flatMap((x) => x.steps)) { set(s, 'cwd'); set(s, 'file'); }
}
