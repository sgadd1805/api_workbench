// Repeat runs: one task run several times with different options, one run after another, and their times, error lines and totals
// side by side. Starting a run and waiting for it is in actions/repeat.js. No DOM: tests run it in plain Node.
//
// Task.repeat, what was last filled in: { vary: [{ id, kind, name }], options: [{ id, name, values: { [vary id]: text } }], times,
//   order: 'turns' (each option once, then again) | 'blocks' (all runs of one, then the next), resetId: a task to run before each run
//   ('' = none), snapshots: id of the snapshot set whose rows must be the same before every run ('' = not checked), onFail: 'go' | 'stop',
//   limitMin: a run is stopped after that long (0 = never) }
//   vary kinds: command, jvmOpts (both added to the task's own), profile, env (name: the variable); an empty value stays as in the task.
//   The first option is the task as it is, and the others are compared with it.
//
// Task.repeats, the record of each time, newest first: { id, at, ended, options: [{ name, what }], times, order, set: the snapshot set's name
//   or '', rows: how many rows it had before the first run, late: [id of a run that was stopped for taking too long], stop: null | { kind: 'data' | 'error' | 'user' | 'failed', n, text } }
//   ended is null while it goes on, and stays so when the app closed meanwhile. Its runs are recorded ones with repeat.id (main/runs.js).
import { uid } from './store.js';
import { isCredentialName, redactCredentials } from '../shared/redact.js';

export const VARY = { command: 'Added to the command', jvmOpts: 'Added to the JVM options', profile: 'Spring profile', env: 'Variable' };
export const MAX_RUNS = 200;
export const varyName = (v) => (v.kind === 'env' ? `Variable ${v.name}` : VARY[v.kind]);
export const newOption = (f = {}) => ({ id: uid(), name: '', values: {}, ...f });
export const newRepeat = (f = {}) => ({ vary: [{ id: uid(), kind: 'command', name: '' }], options: [newOption({ name: 'As it is now' }), newOption()], times: 3, order: 'turns', resetId: '', snapshots: '', onFail: 'go', limitMin: 30, ...f });

const valuesOf = (rep, o) => rep.vary.map((v) => [v, String(o.values[v.id] ?? '').trim()]).filter(([, x]) => x);
// What an option changes, in a few words, without anything that looks like a password
export const optionWhat = (rep, i) => (i ? valuesOf(rep, rep.options[i]).map(([v, x]) => redactCredentials(v.kind === 'env' ? `${v.name}=${x}` : v.kind === 'profile' ? `profile ${x}` : x)).join('  ') : '');
export const optionName = (rep, i) => rep.options[i].name.trim() || optionWhat(rep, i) || `Option ${i + 1}`;

// The task with one of the options filled in, recorded whatever its own settings say
export function optionTask(t, rep, i) {
  const out = { ...t, env: [...(t.env || [])], record: true, snapshots: rep.snapshots };
  for (const [v, x] of i ? valuesOf(rep, rep.options[i]) : []) {
    if (v.kind === 'command') out.command = `${out.command.trimEnd()} ${x}`;
    else if (v.kind === 'jvmOpts') out.jvmOpts = [out.jvmOpts, x].filter(Boolean).join(' ');
    else if (v.kind === 'profile') out.profile = x;
    else out.env = [...out.env.filter((r) => r.k !== v.name), { k: v.name, v: x, on: true }];
  }
  return out;
}

// Why it can't start yet, or ''
export function repeatProblem(p, t, rep) {
  if (!t.command.trim()) return 'The task has no command yet';
  if (rep.options.length < 2) return 'Add an option to compare with the task as it is';
  for (const v of rep.vary) {
    if (v.kind !== 'env') continue;
    if (!/^[A-Za-z_][\w.-]*$/.test(v.name)) return 'Enter the name of the variable';
    if (isCredentialName(v.name)) return `${v.name} looks like a password, so it can't be varied here`;
  }
  const seen = new Map();
  for (let i = 1; i < rep.options.length; i++) {
    const key = JSON.stringify(valuesOf(rep, rep.options[i]).map(([v, x]) => [v.id, x])), name = optionName(rep, i);
    if (key === '[]') return `${name} changes nothing: fill in one of its boxes`;
    if (seen.has(key)) return `${name} is the same as ${seen.get(key)}`;
    seen.set(key, name);
  }
  if (!Number.isInteger(rep.times) || rep.times < 1) return 'Runs of each is a whole number, 1 or more';
  if (rep.times * rep.options.length > MAX_RUNS) return `That is ${rep.times * rep.options.length} runs, and at most ${MAX_RUNS} can go in one`;
  if (!(rep.limitMin >= 0)) return 'The time limit is a number of minutes, or 0 for none';
  if (rep.resetId === t.id) return 'The task can\'t be its own reset';
  if (rep.resetId && !p.tasks.some((x) => x.id === rep.resetId)) return 'Choose what runs before each run: the task it had was deleted';
  if (rep.snapshots && !p.dbSnapshots.some((x) => x.id === rep.snapshots)) return 'Choose the starting data: the snapshot set it had was deleted';
  return '';
}

// Which option each run is for, in order
export const sequence = (count, times, order) => Array.from({ length: count * times }, (_x, k) => (order === 'blocks' ? Math.floor(k / times) : k % count));

// Runs them. rep: a copy of Task.repeat as it was when it began.
// exec: { reset({ option, n }, signal) → { ok, message }, run({ option, n, first }, signal) → { ok: false, message, changed: the starting data did } when it
//   couldn't start, else { ok: true, id, state: as main/runs.js ends it, late: it was stopped by its time limit } }. first: id of the first run
// → { record, stop(), done: promise of the record }. changed() is called whenever the record did.
export function startRepeat({ rep, set = '', exec, changed = () => {}, now = Date.now }) {
  const record = { id: uid(), at: now(), ended: null, options: rep.options.map((_o, i) => ({ name: optionName(rep, i), what: optionWhat(rep, i) })), times: rep.times, order: rep.order, set, late: [], stop: null };
  const ctrl = new AbortController(), order = sequence(rep.options.length, rep.times, rep.order);
  const attempt = async (fn) => { try { return await fn(); } catch (err) { return { ok: false, message: err.message }; } };
  async function all() {
    let first = null;
    for (const [k, option] of order.entries()) {
      const n = k + 1, end = (kind, text) => { record.stop = { kind, n, text }; };
      const byUser = () => ctrl.signal.aborted && (end('user', ''), true);
      if (byUser()) break;
      if (rep.resetId) {
        const r = await attempt(() => exec.reset({ option, n }, ctrl.signal));
        if (byUser()) break;
        if (!r.ok) { end('error', r.message); break; }
      }
      const r = await attempt(() => exec.run({ option, n, first }, ctrl.signal));
      if (!r.ok) { if (!byUser()) end(r.changed ? 'data' : 'error', r.message); break; }
      first ||= r.id;
      if (r.late) record.late.push(r.id);
      if (byUser()) break;
      if (r.state === 'stopped' && !r.late) { end('user', ''); break; }
      if (r.state !== 'finished' && rep.onFail === 'stop') { end('failed', ''); break; }
      changed();
    }
    record.ended = now();
    changed();
    return record;
  }
  return { record, stop: () => ctrl.abort('stop'), done: Promise.resolve().then(all) };
}

// ---- the table

const middle = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const span = (list) => (list.length ? { min: Math.min(...list), max: Math.max(...list) } : null);
const ran = (r) => Date.parse(r.endedAt) - Date.parse(r.startedAt);

// runs: the recorded ones, any order → { totals: [name], rows: one per option: { name, what, done, failed, timed: how many runs its times are
//   of, time: { middle, min, max } | null, against, errors: { min, max } | null, totals: [{ min, max, ok, missing } | null] } }
// Times are of the runs that went well, or of the failed ones when none did; not of one that was stopped.
// against, compared with the first option: null | 'few' (one of them has a single time) | 'close' (their times overlap) | { percent, faster }
export function repeatTable(record, runs) {
  const mine = runs.filter((r) => r.repeat?.id === record.id && r.endedAt && !(r.state === 'stopped' && !record.late.includes(r.id)));
  const totals = [...new Set(mine.flatMap((r) => (r.totals || []).map((t) => t.name)))];
  const rows = record.options.map(({ name, what }, i) => {
    const all = mine.filter((r) => r.repeat.option === i), good = all.filter((r) => r.state === 'finished'), ended = all.filter((r) => r.state === 'failed');
    const times = (good.length ? good : ended).map(ran), t = span(times);
    return { name, what, done: all.length, failed: all.length - good.length, timed: times.length, time: t && { middle: middle(times), ...t }, against: null, errors: span(all.map((r) => r.errors)),
      totals: totals.map((x) => {
        const found = all.flatMap((r) => (r.totals || []).filter((y) => y.name === x)); if (!found.length) return null;
        const values = found.map((y) => y.value).filter((v) => v !== null);
        return { ...span(values), ok: found.every((y) => y.ok), missing: found.length - values.length };
      }) };
  });
  const [base] = rows;
  for (const r of rows.slice(1)) {
    if (!r.time || !base.time) continue;
    r.against = r.timed < 2 || base.timed < 2 ? 'few' : r.time.min <= base.time.max && base.time.min <= r.time.max ? 'close'
      : { percent: Math.round(Math.abs(1 - r.time.middle / base.time.middle) * 100), faster: r.time.middle < base.time.middle };
  }
  return { totals, rows };
}
