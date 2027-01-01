// The GitLab build a Batch run used, by the number in its image's tag: what the card on the AWS Batch page shows, and what Find the cause goes by
// (jobcause.js). GitLab and the repository are only read. Open.build: { state: 'reading' | 'done', error, missing, folder, now, was, last: the last
// run that passed, lastError, found: main/suspects.js, fetching }.
import { currentPlace, currentProject } from '../store.js';
import { awsState } from '../aws.js';
import { imageName, imageOf, jobKey, moves, numberIn, settingsFor } from '../jobcause.js';
import { lastPassed, compare } from './jobcause.js';
import { onJobRead, rerender } from './aws.js';
import { openInGitlab } from './gitlab.js';

const api = () => window.electronAPI;
// The GitLab project of a code folder → { place, url }
async function placeOf(p, folder) {
  if (!folder) throw new Error('The folder of this job\'s code isn\'t set');
  const r = await api().gitlab('find', { folder }); if (!r.ok) throw new Error(r.error);
  const own = p.gitlab && folder === p.codeFolder && r.servers.some((s) => s.id === p.gitlab.server) ? p.gitlab : null, place = own || r.place;
  if (!place) throw new Error(r.hosts?.length ? `The repository in that folder is on ${r.hosts.join(', ')}, which the GitLab page isn't connected to` : 'The repository in that folder has no remote on a GitLab');
  return { place: { server: place.server, path: place.path }, url: r.servers.find((s) => s.id === place.server)?.url || '' };
}
async function buildOf(place, set, job) {
  const image = job.images[0]; if (!image) throw new Error('AWS doesn\'t say which image was used');
  const number = moves(image) ? 0 : numberIn(imageOf(image).tag, set.buildPattern || ''); if (!number) throw new Error(`The image ${imageName(image)} has no build number in its tag`);
  const r = await api().gitlab('build', { ...place, number, kind: set.buildKind || 'iid' }); if (!r.ok) throw new Error(r.error);
  if (job.started && Date.parse(r.build.created) > job.started) throw new Error(`Build ${number} was only made after this run started, so ${number} must be another kind of number`);
  return r.build;
}
// The builds of a run and of the last one that passed → { now, was: null when it isn't known, wasError }
export async function buildsOf(p, set, job, last) {
  const { place } = await placeOf(p, set.folder), now = await buildOf(place, set, job); if (!last) return { now, was: null, wasError: '' };
  try { return { now, was: await buildOf(place, set, last), wasError: '' }; } catch (err) { return { now, was: null, wasError: err.message }; }
}
export function openPipeline(p, folder, b) { return p === currentProject() && p.codeFolder === folder ? openInGitlab(p, 'pipeline', b.id, b.url) : window.open(b.url, '_blank', 'noopener'); }

// For the card of the job that is open. Only once it is set that its tags hold a build number: nothing is asked before.
export async function readBuild(p, st, o, { again = false } = {}) {
  const { item } = o, key = jobKey(item.name), set = settingsFor(p, key), image = item.images[0] || '';
  if (item.kind === 'nodes' || !image || set.findBy !== 'build') { o.build = null; return rerender(st); }
  if (o.build && !again && o.build.image === image && !!o.build.started === !!item.started) return null;
  const b = o.build = { image, started: item.started, state: 'reading', error: '', folder: set.folder }, mine = () => o.build === b;
  const show = (x) => { if (mine()) { Object.assign(b, x); if (st.open === o) rerender(st); } };
  show({});
  try {
    const { place } = await placeOf(p, set.folder), now = await buildOf(place, set, item); show({ now });
    let last = null, lastError = ''; try { last = (await lastPassed(p, st, { job: item, key }, mine)).item || null; } catch (err) { lastError = err.message; }
    if (!mine()) return null;
    let was = null; if (last) try { was = await buildOf(place, set, last); } catch (err) { lastError = err.message; }
    if (!mine()) return null;
    if (!was || was.sha === now.sha) return show({ state: 'done', last, lastError, was });
    const r = await api().gitRepo('suspects', { folder: set.folder, by: 'build', builds: [was, now], times: [last.started, item.started || item.created] });
    return show({ state: 'done', last, lastError, was, ...(r.ok ? { found: r } : { error: r.error, missing: r.missing }) });
  } catch (err) { return show({ state: 'done', error: err.message }); }
}
onJobRead((p, st, o) => { readBuild(p, st, o); });

// What the settings being edited find for this run, before they are saved. draft.build: { state, build, url, path, error }
export async function tryBuild(p, c, draw) {
  const d = c.draft; if (!d) return; if (d.findBy !== 'build') { d.build = null; draw(); return; }
  const b = d.build = { state: 'reading', error: '' }; draw();
  try { const at = await placeOf(p, d.folder.trim()); Object.assign(b, { url: at.url, path: at.place.path }); b.build = await buildOf(at.place, d, c.job); } catch (err) { b.error = err.message; }
  b.state = 'done'; if (c.draft === d && d.build === b) draw();
}

const on = (fn) => (d) => { const p = currentPlace(), st = awsState(p.id), o = st.open; return o?.build ? fn(p, st, o, o.build, d) : null; };
export const jobBuildActions = {
  'jb-again': on((p, st, o) => readBuild(p, st, o, { again: true })),
  'jb-pipeline': on((p, _st, _o, b) => openPipeline(p, b.folder, b.now)),
  'jb-compare': on((_p, _st, _o, b) => compare(b.folder, { kind: 'commit', name: b.found.was.name }, { kind: 'commit', name: b.found.now.name })),
  'jb-commit': on((_p, _st, _o, b, d) => { const x = b.found?.commits.find((y) => y.hash === d.id); return x?.parent ? compare(b.folder, { kind: 'commit', name: x.parent.slice(0, 10) }, { kind: 'commit', name: x.hash.slice(0, 10) }) : null; }),
  'jb-fetch': on(async (p, st, o, b) => {
    if (b.fetching) return; b.fetching = true; rerender(st);
    const r = await api().gitRepo('fetch', { folder: b.folder }); b.fetching = false; if (o.build !== b) return;
    if (!r.ok) { b.error = r.error; rerender(st); return; }
    await readBuild(p, st, o, { again: true });
  }),
};
