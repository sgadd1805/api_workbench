// The Morning page's state and what it says (drawing: views/morning.js; reading: actions/morning.js and failures.js): what failed since
// the last working day ended, merge requests that wait for your review, your Rally stories and your to-dos, for all projects together.
// DB.settings.morning: { auto: opens by itself at the first start of a day; seen: that day; since: 'evening' | 'day' | 'week';
//   every: pipelines of everyone on every branch, not only the default branch's and your own; hidden: [part] }
export const MORNING_DEFAULTS = { auto: true, seen: '', since: 'evening', every: false, hidden: [] };
export const PARTS = [['failed', 'Failed'], ['reviews', 'Waiting for your review'], ['stories', 'Your stories'], ['todos', 'To-do']];

export const morning = {
  at: 0, from: 0,          // when it was last read, and since when it looked
  busy: new Set(),         // what is being read: 'batch' | 'builds' | 'schedules' | 'reviews' | 'stories'
  batch: null, builds: null, schedules: null, // what the readers of failures.js gave
  reviews: null,           // { servers: how many are connected, items: [merge request with server and path], seen, problems: [text] }
  stories: null,           // { state: 'none' (no Rally) | 'choose' | 'error' | 'ok', error, iteration, items, done }
  draft: '',               // a to-do being typed
  all: new Set(),          // the parts whose every row shows
};

const EVENING = 17;
export const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// 17:00 on the last working day before this one: on a Monday, and at the weekend, that's Friday
export function sinceTime(since, now = Date.now()) {
  if (since === 'day') return now - 86400000;
  if (since === 'week') return now - 7 * 86400000;
  const d = new Date(now); d.setHours(EVENING, 0, 0, 0);
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6);
  return d.getTime();
}
export function sinceText(since, now = Date.now()) {
  if (since === 'day') return 'in the last 24 hours';
  if (since === 'week') return 'in the last 7 days';
  const d = new Date(sinceTime(since, now)), y = new Date(now); y.setDate(y.getDate() - 1);
  return `since ${dayOf(d) === dayOf(y) ? 'yesterday' : d.toLocaleDateString([], { weekday: 'long' })} ${EVENING}:00`;
}
export const agoText = (t, now = Date.now()) => { const h = Math.floor((now - t) / 3600000), n = h < 24 ? h : Math.floor(h / 24); return !(h >= 1) ? 'just now' : `${n} ${h < 24 ? 'hour' : 'day'}${n === 1 ? '' : 's'}`; };

// Still broken first, then what has passed since; the newest first in both.
export const failures = (m = morning) => [m.batch, m.builds, m.schedules].flatMap((x) => x?.items || []).sort((a, b) => a.fixed - b.fixed || b.at - a.at);
export const problems = (m = morning) => [m.batch, m.builds, m.schedules].flatMap((x) => x?.problems || []);

const KINDS = { blocked: 0, going: 1, new: 2 };
// Rally's answer → the stories and defects that aren't done, blocked ones first, and tasks for work that isn't in it
export function storyRows({ stories, defects, tasks }, kindOf) {
  const own = [...stories, ...defects], ids = new Set(own.map((x) => x.id)), all = [...own, ...tasks.filter((t) => !ids.has(t.parent?.id))];
  const open = all.filter((x) => kindOf(x) !== 'done');
  return { items: open.map((x, i) => [x, i]).sort(([a, i], [b, j]) => KINDS[kindOf(a)] - KINDS[kindOf(b)] || i - j).map(([x]) => x), done: all.length - open.length };
}
// Whole days until an iteration ends, that day included
export const daysLeft = (end, now = Date.now()) => { const day = (t) => new Date(t).setHours(0, 0, 0, 0); return Math.max(0, Math.round((day(Date.parse(end)) - day(now)) / 86400000) + 1); };

const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// The line below the date. Only what was read is told as nothing.
export function summary({ hidden, since }, m = morning, now = Date.now()) {
  const out = [], bad = failures(m).filter((x) => !x.fixed).length, going = ['batch', 'builds', 'schedules'].some((k) => m.busy.has(k) || !m[k]), span = sinceText(since, now);
  if (!hidden.includes('failed')) {
    const checked = [m.batch, m.builds, m.schedules].reduce((n, x) => n + (x?.checked || 0), 0);
    if (bad) out.push(`${some(bad, 'thing')} failed ${span}`);
    else if (!going && checked) out.push(problems(m).length ? `Nothing that could be checked failed ${span}` : `Nothing failed ${span}`);
  }
  if (!hidden.includes('reviews') && m.reviews?.items.length) out.push(`${some(m.reviews.items.length, 'merge request')} ${m.reviews.items.length === 1 ? 'waits' : 'wait'} for your review`);
  return out.length ? `${out.join(', and ')}.` : m.busy.size ? 'Reading…' : '';
}

// Whether to open it now: at the first start of a day, once there is something it could show
export const opensNow = (s, { used }, now = Date.now()) => s.auto && used && s.seen !== dayOf(now);
