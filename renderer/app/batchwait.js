// Waiting for an AWS Batch job that somebody else starts (a pipeline's step 'batch', pipelines.js). It only reads. No DOM.
//
// Which job: the newest whose name begins so and that AWS created after `after`, which is when the newest one there was at the pipeline's
// start had been created. Both are AWS's own times, so this computer's clock doesn't matter. going: one that was already going counts too.
import { duration } from './pipelines.js';
import { isOver, jobWord } from './aws.js';

export const EVERY = 10_000; // ms between two looks
const MISSES = 30;           // looks in a row that may go without an answer (a network that is away, a laptop that slept)
const KEPT_LINES = 1000;

const newest = (jobs) => jobs.reduce((a, b) => (!a || b.created > a.created ? b : a), null);
// The time `after` starts from → { ok, after } | { ok: false, error, signIn }
export async function batchMark(ask, { queue, name }) {
  const r = await ask('jobs', { queue, name, show: 'day', next: '' });
  return r.ok ? { ok: true, after: newest(r.jobs)?.created || 0 } : r;
}

// Resolves after ms, or when the signal ends it
const pause = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const over = () => { clearTimeout(timer); signal.removeEventListener('abort', over); resolve(); }, timer = setTimeout(over, ms);
  signal.addEventListener('abort', over);
});

// ask(op, args) → what main/aws.js answers. patient: a sign-in that ends meanwhile can be renewed, so that is waited for.
// seen({ now, lines, job }): what it is at, for the page. tell(what, text): 'start' (nobody has started it yet) or 'signIn'.
// → { ok, message, lines, mark: what a run that goes on from this step looks after }
export async function waitForBatch({ ask, queue, name, after = 0, going = false, patient = true, signal, seen = () => {}, tell = () => {}, every = EVERY }) {
  const lines = []; let job = null, count = 0;
  const add = (text, at = Date.now(), level = '') => { lines.push({ n: ++count, at, text, level }); if (lines.length > KEPT_LINES) lines.shift(); };
  const at = (now) => seen({ now, lines: [...lines], job: job?.id || '' });
  const what = `a job that begins with "${name}" in ${queue}`;
  const done = (ok, message) => ({ ok, message, lines, mark: job && isOver(job.status) ? job.created : after });

  // Asks until there is an answer → it | { ok: false, … } when there won't be one | null when the signal ended it
  const gone = new Promise((r) => { if (signal.aborted) r(null); else signal.addEventListener('abort', () => r(null), { once: true }); });
  let misses = 0, out = false;
  async function answer(op, args) {
    for (;;) {
      if (signal.aborted) return null;
      const r = await Promise.race([Promise.resolve(ask(op, args)).catch((err) => ({ ok: false, error: err.message })), gone]);
      if (!r) return null;
      if (r.ok) { if (out) add('■ Signed in to AWS again'); misses = 0; out = false; return r; }
      const renew = r.signIn && patient;
      if (renew && !out) { out = true; add(`■ ${r.error}. Waiting for a new sign-in`); tell('signIn', r.error); }
      if (!renew && (r.signIn || r.denied || ++misses >= MISSES)) return r;
      at(renew ? 'waiting for you to sign in to AWS again' : `AWS doesn't answer (${r.error}), trying again`);
      await pause(renew ? every * 3 : every, signal);
    }
  }

  // ---- its log, as far as it can be read: that it can't be doesn't fail the step
  let log = null;
  async function readLog(item) {
    const last = item.logs.at(-1); if (!last) return;
    if (log?.stream !== last.stream) { log = { stream: last.stream, newer: '', off: false }; add(`▶ ${last.label}: ${last.group}, ${last.stream}`); }
    for (let more = true; more && !log.off && !signal.aborted;) {
      const r = await ask('log', { group: last.group, stream: last.stream, logRegion: last.region, older: '', newer: log.newer });
      if (!r.ok) { if (r.denied) { log.off = true; add(`■ Its log can't be read. ${r.error}`); } return; }
      for (const [when, text] of r.lines) add(text, when || Date.now(), /\b(FATAL|ERROR|WARN)\b/.exec(text)?.[1] || '');
      log.newer = r.newer || log.newer; more = !!r.more;
    }
  }

  // ---- until there is one
  let early = false;
  for (let first = true; !job; first = false) {
    const r = await answer('jobs', { queue, name, show: 'day', next: '' });
    if (!r) return done(false, 'No job was started');
    if (!r.ok) return done(false, r.error);
    const fit = r.jobs.filter((j) => j.created > after || (first && going && !isOver(j.status)));
    job = newest(fit);
    if (!job) {
      if (first) { add(`Waiting for ${what}`); tell('start', what); }
      at('waiting for you to start the job'); await pause(every, signal);
    } else {
      early = first && !going;
      add(`■ ${job.name}, ${job.id}${fit.length > 1 ? `: the newest of ${fit.length} that fit` : ''}`);
    }
  }

  // ---- until it is over
  let said = '', item = null;
  for (;;) {
    const r = await answer('job', { job: job.id });
    if (!r) return done(false, `${job.name} was still ${jobWord(job.status)}, and goes on in AWS`);
    if (!r.ok) return done(false, `${job.name}: ${r.error}`);
    item = r.item; job = { ...job, status: item.status };
    if (item.status !== said) { said = item.status; add(`■ ${jobWord(said)}${item.why && !isOver(said) ? `: ${item.why}` : ''}`); }
    at(`${job.name} is ${jobWord(said)}`);
    if (isOver(said)) break;
    await readLog(item); at(`${job.name} is ${jobWord(said)}`);
    await pause(every, signal);
  }
  await pause(Math.min(3000, every), signal); await readLog(item); // its last lines can come a moment after its end

  const ok = said === 'SUCCEEDED', took = item.started && item.stopped ? ` after ${duration(item.stopped - item.started)}` : '';
  const why = [];
  if (!ok) {
    if (item.exitCode != null) why.push(`Exit code ${item.exitCode}`);
    for (const x of new Set([item.reason, item.why])) if (x) why.push(x);
    if (item.kind) { const c = await ask('children', { job: job.id, kind: item.kind }), bad = c.ok ? c.jobs.filter((j) => j.status === 'FAILED').length : 0; if (bad) why.push(`${bad} of its ${item.children} jobs failed`); }
  }
  if (early) why.push('It was started before the steps above were done');
  return done(ok, [`${job.name} ${jobWord(said)}${took}`, ...why].join('. '));
}
