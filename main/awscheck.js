'use strict';
// The AWS rules of a preflight check (main/preflight.js): is the Batch job queue on, can its compute environments take jobs, is the
// expected version of the job in place, and does AWS start the same job soon. main/aws.js asks, with calls that only read.
//
// Rule: { name, aws: 'queue' | 'compute' | 'version' | 'schedule', op ('version'): 'number' | 'image', value ('schedule': minutes), level: 'block' | 'warn', allowOverride,
//         some ('compute': when only some of them can take jobs): 'warn' | 'block' | 'pass' }
// Judged from what AWS answered: no requests are made by the functions here, except by checkAws().

const STATES = { CREATING: 'is still being created', UPDATING: 'is being updated', DELETING: 'is being deleted', DELETED: 'was deleted', INVALID: 'is invalid' };
const wrong = (x) => (!x.enabled ? 'is turned off' : x.status && x.status !== 'VALID' ? STATES[x.status] || `is ${x.status}` : x.most === 0 ? 'may use 0 vCPUs' : '');
const why = (x) => `${x.name} ${wrong(x)}${x.enabled && x.why ? `: ${x.why.replace(/\.\s*$/, '')}` : ''}.`;
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// → { ok, found, note }. A queue that is being updated still takes jobs.
function judgeQueue(q) {
  const ok = q.enabled && (!q.status || q.status === 'VALID' || q.status === 'UPDATING');
  return { ok, found: `${q.name}: ${!q.enabled ? 'off' : ok ? 'on' : q.status.toLowerCase()}`, note: ok ? '' : q.enabled ? why(q) : 'A queue that is turned off takes no new jobs.' };
}

// envs: the queue's compute environments, in its order → { ok: all can, some: at least one can, found, note }
function judgeCompute(envs) {
  if (!envs.length) throw new Error('The queue has no compute environments');
  const good = envs.filter((x) => !wrong(x)), bad = envs.filter(wrong);
  return { ok: !bad.length, some: good.length > 0, found: `${good.length} of ${envs.length} can take jobs`,
    note: [...bad.map(why), ...(bad.length && good.length ? [`Jobs can still run on ${list(good.map((x) => x.name))}.`] : [])].join(' ') };
}

// The tag of an image, or its digest: registry:5000/team/app:1.9 → 1.9
function tagOf(image) {
  const [name, digest] = String(image).split('@'), tag = /:([^/:]+)$/.exec(name)?.[1];
  return tag || (digest ? digest.slice(0, 19) : 'latest');
}
// versions: the active ones [{ number, images }], the newest first. A job that names no version gets the newest active one.
function judgeVersion({ op, want, name, versions }) {
  const now = versions[0]; if (!now) throw new Error(`${name} has no active version, or doesn't exist`);
  const uses = now.images.length ? `, with image ${list(now.images)}` : '';
  if (op === 'image') {
    const ok = now.images.some((i) => i === want || tagOf(i) === want || i.split('@')[1] === want), had = versions.find((v) => v.images.some((i) => tagOf(i) === want));
    return { ok, found: `${list([...new Set(now.images.map(tagOf))]) || 'no image'}${ok ? '' : ` (expected ${want})`}`,
      note: ok ? '' : `A job started now would use version ${now.number} of ${name}${uses}.${had ? ` Version ${had.number} has ${want}.` : ''}` };
  }
  if (op !== 'number') throw new Error(`Unknown test "${op}"`);
  if (!/^\d+$/.test(want)) throw new Error(`The version to expect is "${want}", not a number`);
  const ok = now.number === +want;
  return { ok, found: `${now.number}${ok ? '' : ` (expected ${want})`}`,
    note: ok ? '' : `${versions.some((v) => v.number === +want) ? `${name} has version ${want}, but it isn't the newest` : `${name} has no active version ${want}`}. A job started now would use ${now.number}${uses}.` };
}

// c: closeTo()'s of renderer/shared/jobschedules.js, whose words w has. What couldn't be read is never taken for nothing.
function judgeSchedule(c, w, now) {
  const [x] = c.close, [run] = c.going, more = c.close.length > 1 ? ` So do ${c.close.length - 1} more.` : '';
  const when = (s) => `${s.about ? 'about ' : ''}${w.atWords(s.at, now)}, ${w.awayWords(s.at, now)}`, ends = c.ends ? `A run started now would usually end at ${w.clock(c.ends)}.` : '';
  const found = [run && `${run.name} is going since ${w.atWords(run.since, now)}`, x && `next start ${when(x)}`].filter(Boolean).join('; ');
  if (found) return { ok: false, found, note: [x && ends, x && more.trim(), ...c.unsure].filter(Boolean).join(' ') };
  if (c.unsure.length) return { ok: false, found: 'can\'t tell', note: c.unsure.join(' ') };
  return { ok: true, found: c.next ? `next start ${when(c.next)}` : 'AWS has no schedule for it', note: '' };
}

// ask: main/aws.js's; at: how to sign in; resolve(text): fills in {{variables}}, and throws when one has no value
// → { identity: { profile, account, region, name } | null, queue, definition, signIn, rules: [{ name, status, found, note, overridable }] }
async function checkAws({ ask, at, queue, definition, rules, resolve, now = Date.now() }) {
  const asked = new Map(), once = (key, fn) => { if (!asked.has(key)) asked.set(key, fn()); return asked.get(key); };
  const given = (text, what) => { const v = resolve(text); if (!v) throw new Error(`The check names no ${what}`); return v; };
  const theQueue = () => once('queue', async () => (await ask('queue', { ...at, queue: given(queue, 'job queue') })).queue);
  const LOOK = {
    async queue() { return judgeQueue(await theQueue()); },
    async compute() { const q = await theQueue(); return judgeCompute(q.compute.length ? (await ask('compute', { ...at, names: q.compute })).environments : []); },
    async version(rule) {
      const name = given(definition, 'job definition'), want = resolve(rule.value);
      if (!want) throw new Error('The rule has no version to compare with');
      const { versions } = await once('versions', () => ask('versions', { ...at, definition: name }));
      return judgeVersion({ op: rule.op, want, name, versions });
    },
    async schedule(rule) {
      const w = await import('../renderer/shared/jobschedules.js'), name = given(definition, 'job definition'), minutes = resolve(rule.value) || String(w.CLOSE);
      if (!/^\d{1,5}$/.test(minutes)) throw new Error(`The rule's minutes are "${minutes}", not a number`);
      return judgeSchedule(await w.closeTo({ ask: (op, args) => ask(op, { ...at, ...args }), queue: resolve(queue || ''), definition: name, minutes: +minutes, now }), w, now);
    },
  };
  const named = (text) => { try { return resolve(text); } catch { return String(text || '').trim(); } };
  const out = { identity: null, queue: named(queue), definition: named(definition), signIn: false };
  let failed = null;
  try { const { who, region } = await ask('who', at); out.identity = { profile: at.source === 'profile' ? at.profile : '', account: who?.account || '', name: who?.name || '', region }; } catch (err) { failed = err; }
  out.rules = await Promise.all(rules.map(async (rule) => {
    const r = { name: rule.name || 'Unnamed rule', aws: rule.aws, overridable: false };
    try {
      if (failed) throw failed;
      if (!Object.hasOwn(LOOK, rule.aws)) throw new Error(`Unknown AWS rule "${rule.aws}"`);
      const got = await LOOK[rule.aws](rule), level = rule.aws === 'compute' && got.some ? rule.some || 'warn' : rule.level;
      Object.assign(r, { found: got.found, note: got.note, status: got.ok || level === 'pass' ? 'pass' : level === 'warn' ? 'warn' : 'block' });
      r.overridable = r.status === 'block' && !!rule.allowOverride;
    } catch (err) { if (err.signIn) out.signIn = true; Object.assign(r, rule.aws === 'schedule' && rule.level === 'warn' ? { status: 'warn', found: 'can\'t tell', note: err.message } : { status: 'error', found: err.message }); } // this one only blocks when it is set to
    return r;
  }));
  return out;
}

module.exports = { checkAws, judgeQueue, judgeCompute, judgeVersion, tagOf };
