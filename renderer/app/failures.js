// What failed since a time, in every project and without one: AWS Batch jobs, GitLab pipelines and scheduled runs. It only reads, and
// only from the services that are connected. No DOM here (the Morning page shows it: morning.js).
//
// Each reader → { items: [Failure], checked: how many queues, GitLab projects or schedules it could read, problems: [{ kind, placeId, text, signIn? }] }
// Failure: { key, kind: 'batch' | 'build' | 'schedule', placeId, id (job, pipeline or schedule), name, why, at, times: how often it did,
//   fixed: it has passed since, url? }
import { places, GENERAL } from './store.js';
import { signInOf } from './aws.js';

const api = () => window.electronAPI;
const nameOf = (p) => (p.id === GENERAL ? '' : p.name);
const newest = (a, b) => b.at - a.at;
const told = (p, text) => [nameOf(p), text].filter(Boolean).join(': ');
// One that answers with an error or not at all doesn't stop the others.
const asking = (promise) => Promise.resolve(promise).then((r) => r || { ok: false, error: 'No answer' }, (err) => ({ ok: false, error: err.message }));
const none = () => ({ items: [], checked: 0, problems: [] });

// The queue each project has chosen on its AWS Batch page
export async function readBatch(since, from = places()) {
  const out = none(), seen = new Set();
  await Promise.all(from.filter((p) => p.aws.queue).map(async (p) => {
    const at = signInOf(p), problem = (text, signIn) => out.problems.push({ kind: 'batch', placeId: p.id, text: told(p, text), signIn });
    const me = await asking(api().aws('state', at));
    if (!me.ok) { problem(me.error); return; }
    if (!me.ready) { problem(me.expired ? 'the AWS sign-in has expired, so its Batch jobs weren\'t checked' : 'not signed in to AWS, so its Batch jobs weren\'t checked', true); return; }
    const r = await asking(api().aws('failed', { ...at, queue: p.aws.queue, name: p.aws.jobName, since }));
    if (!r.ok) { problem(`Batch jobs weren't checked. ${r.error}`, !!r.signIn); return; }
    out.checked++;
    if (r.more) problem('there are more failed Batch jobs than could be read');
    for (const j of r.jobs) if (!seen.has(j.id)) { seen.add(j.id); out.items.push({ key: `batch ${j.id}`, kind: 'batch', placeId: p.id, id: j.id, name: j.name, where: nameOf(p), why: [j.exitCode == null ? '' : `Exit code ${j.exitCode}`, j.why].filter(Boolean).join(': '), at: j.stopped || j.created, times: 1, fixed: false }); }
  }));
  out.items.sort(newest); return out;
}

// The GitLab project of each place → [{ p, place: { server, path } }], each GitLab project once
export async function gitlabPlaces(from = places()) {
  const seen = new Set(), out = [];
  for (const { p, r } of await Promise.all(from.filter((x) => x.codeFolder || x.gitlab).map(async (p) => ({ p, r: await asking(api().gitlab('find', { folder: p.codeFolder || '' })) })))) {
    const place = !r.ok ? null : p.gitlab && r.servers.some((s) => s.id === p.gitlab.server) ? p.gitlab : r.place, key = place && `${place.server} ${place.path}`;
    if (place && !seen.has(key)) { seen.add(key); out.push({ p, place }); }
  }
  return out;
}

const refName = (ref) => { const mr = /^refs\/merge-requests\/(\d+)\//.exec(ref); return mr ? `merge request !${mr[1]}` : ref; };
// Pipelines of one project → its failures: one for each branch, with the scheduled ones apart, as a push that passes says nothing about those
export function brokenBuilds(list, since) {
  const by = new Map();
  for (const x of list) { const key = `${x.source === 'schedule' ? 'schedule' : ''} ${x.ref}`; by.set(key, [...(by.get(key) || []), x]); }
  return [...by.values()].flatMap((all) => {
    const bad = all.filter((x) => x.status === 'failed' && Date.parse(x.updated) >= since).sort((a, b) => b.id - a.id); if (!bad.length) return [];
    return [{ last: bad[0], name: `${bad[0].source === 'schedule' ? 'Scheduled pipeline' : 'Pipeline'} #${bad[0].id} on ${refName(bad[0].ref)}`, times: bad.length, fixed: all.some((x) => x.status === 'success' && x.id > bad[0].id) }];
  });
}
export async function readBuilds(since, { every = false } = {}, from = places()) {
  const out = none();
  await Promise.all((await gitlabPlaces(from)).map(async ({ p, place }) => {
    const r = await asking(api().gitlab('builds', { ...place, since, every }));
    if (!r.ok) { out.problems.push({ kind: 'build', placeId: p.id, text: `${place.path}: its pipelines weren't checked. ${r.error}` }); return; }
    out.checked++;
    if (r.more) out.problems.push({ kind: 'build', placeId: p.id, text: `${place.path}: it has more pipelines than could be read` });
    for (const { last, ...x } of brokenBuilds(r.list, since)) out.items.push({ ...x, key: `build ${place.server} ${last.id}`, kind: 'build', placeId: p.id, id: last.id, where: place.path, why: last.mine ? 'Started by you' : '', at: Date.parse(last.updated), url: last.url });
  }));
  out.items.sort(newest); return out;
}

const BAD = { failed: 'Failed', interrupted: 'Interrupted: the program that ran it was closed', missed: 'Missed' };
export async function readSchedules(since, from = places()) {
  const out = none(), all = from.flatMap((p) => p.schedules.map((s) => ({ p, s }))); if (!all.length) return out;
  const r = await asking(api().scheduleRuns({ ids: all.map(({ s }) => s.id), all: true }));
  if (!r.ok) { out.problems.push({ kind: 'schedule', placeId: all[0].p.id, text: `Scheduled runs weren't checked. ${r.error}` }); return out; }
  for (const { p, s } of all) {
    const when = (x) => x.endedAt || x.startedAt || x.due, runs = (r.runs[s.id] || []).filter((x) => when(x) >= since), bad = runs.filter((x) => BAD[x.state]);
    if (s.on || runs.length) out.checked++;
    if (!bad.length) continue;
    const [last] = bad, name = (s.kind === 'task' ? p.tasks : p.pipelines).find((x) => x.id === s.targetId)?.name || `A deleted ${s.kind}`;
    out.items.push({ key: `schedule ${s.id}`, kind: 'schedule', placeId: p.id, id: s.id, name, where: nameOf(p), why: last.message || BAD[last.state], at: when(last), times: bad.length, fixed: runs.some((x) => x.state === 'passed' && x.due > last.due) });
  }
  out.items.sort(newest); return out;
}
