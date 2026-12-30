// Schedules and the Dashboard: when something is due (renderer/app/schedules.js), who runs it (main/schedules.js), starting it
// (renderer/app/actions/schedules.js), what panels show (renderer/app/dashboard.js), and the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url), main = require('../main/schedules.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-')); main.setDir(dir);
const calls = [], noop = () => {};
const el = () => ({ innerHTML: '', hidden: false, dataset: {}, style: {}, classList: { toggle: noop, add: noop, remove: noop }, querySelector: () => null, querySelectorAll: () => [], appendChild: noop, append: noop, remove: noop, setAttribute: noop, addEventListener: noop });
globalThis.document = { hidden: false, documentElement: el(), body: el(), activeElement: null, getElementById: (id) => (id === 'statusbar' || id === 'status-bar' ? el() : null), querySelector: () => null, querySelectorAll: () => [], createElement: el, addEventListener: noop };
globalThis.window = { addEventListener: noop, dispatchEvent: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), electronAPI: new Proxy({
  storageSet: noop, scheduleRuns: async ({ ids, page }) => ({ ok: true, runs: main.list(ids, page) }), scheduleClaim: async (o) => { const claimed = main.claim(o); calls.push([o.state || 'running', claimed]); return { ok: true, claimed }; }, scheduleFinish: async (o) => { main.finish(o); return { ok: true }; },
}, { get: (t, k) => t[k] || (() => Promise.resolve({ ok: false, error: 'no' })) }) };
globalThis.navigator ||= { platform: 'MacIntel' };
globalThis.localStorage ||= { getItem: () => null, setItem: noop };

const sch = await import('../renderer/app/schedules.js');
const { DB, S, normalizeDB, addProject, choosePlace } = await import('../renderer/app/store.js');
const { firstPanels, shaped, ticks, labelText, numberText } = await import('../renderer/app/dashboard.js');
const { inEnv } = await import('../renderer/app/envview.js');
const { buildBackup, restoreBackup } = await import('../renderer/app/backup.js');
const { checkSchedules } = await import('../renderer/app/actions/schedules.js');
const { dashboardPageHtml, resultHtml } = await import('../renderer/app/views/dashboard.js');
const fresh = () => { Object.assign(DB, { projects: [], general: undefined, features: [], notes: [], tokenSources: [], settings: { sidebarWidth: 240, openTabs: [], activeTab: null } }); normalizeDB(DB); };
const at = (...a) => new Date(...a).getTime(), make = (f) => ({ ...sch.SCHEDULE_DEFAULTS, id: 's', targetId: 't', ...f });
const show = (list) => list.map((t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; });

test('when a schedule runs next', () => {
  const now = at(2026, 11, 29, 10, 7); // a Tuesday
  assert.deepEqual(show(sch.nextTimes(make({ at: '09:00' }), now, 2)), ['12/30 9:00', '12/31 9:00']);
  assert.deepEqual(show(sch.nextTimes(make({ every: 'days', days: [1, 5], at: '7:30' }), now, 3)), ['1/1 7:30', '1/4 7:30', '1/8 7:30']);
  assert.deepEqual(show(sch.nextTimes(make({ every: 'minutes', minutes: 30, from: '09:00', to: '11:00' }), now, 3)), ['12/29 10:30', '12/29 11:00', '12/30 9:00']);
  assert.deepEqual(show(sch.nextTimes(make({ every: 'cron', cron: '*/20 8-9 * * mon-fri' }), now, 3)), ['12/30 8:00', '12/30 8:20', '12/30 8:40']);
  assert.deepEqual(show(sch.nextTimes(make({ every: 'cron', cron: '0 6 1 * 0' }), now, 2)), ['1/1 6:00', '1/3 6:00'], 'either day, as cron does');
  assert.deepEqual(show(sch.nextTimes(make({ every: 'cron', cron: '0 0 29 2 *' }), now, 1)), ['2/29 0:00']);
  assert.deepEqual(['1 2 3', '61 * * * *', '* * * * 8', '5-1 * * * *', '*/0 * * * *', '0 0 30 2 *'].map((cron) => !!sch.scheduleProblem(make({ every: 'cron', cron }))), Array(6).fill(true));
  assert.ok(sch.scheduleProblem(make({ every: 'days', days: [] })) && sch.scheduleProblem(make({ every: 'minutes', minutes: 0 })) && sch.scheduleProblem(make({ every: 'minutes', from: '12:00', to: '11:00' })) && sch.scheduleProblem(make({ at: '' })));
  assert.equal(sch.scheduleProblem(make({})), '');
});

test('it is due once, also after the app was closed', () => {
  const s = make({ at: '09:00', since: at(2026, 11, 20) }), nine = at(2026, 11, 29, 9), later = at(2026, 11, 29, 12);
  assert.deepEqual(sch.dueNow(s, 0, nine + 5000), { due: nine, missed: false });
  assert.equal(sch.dueNow(s, nine, nine + 5000), null);
  assert.deepEqual(sch.dueNow(s, at(2026, 11, 25, 9), later), { due: nine, missed: true }, 'only the latest of several');
  assert.equal(sch.dueNow({ ...s, since: nine + 1 }, 0, later), null, 'made after it');
  assert.equal(sch.dueNow({ ...s, on: false }, 0, later), null);
  assert.deepEqual([make({}), make({ every: 'days' }), make({ every: 'days', days: [6, 0] }), make({ every: 'days', days: [2] }), make({ every: 'days', days: [1, 3] }), make({ every: 'minutes', from: '08:00' })].map(sch.whenText),
    ['Every day at 09:00', 'Weekdays at 09:00', 'Weekends at 09:00', 'Tuesdays at 09:00', 'Mon, Wed at 09:00', 'Every 30 minutes, 08:00 to 23:59']);
  assert.deepEqual([nine + 60000, at(2026, 11, 30, 9), at(2026, 11, 28, 9), at(2027, 0, 1, 9)].map((t) => sch.timeText(t, nine)), ['in 1 min', 'tomorrow 09:00', 'yesterday 09:00', 'Fri 09:00']);
});

test('a run is claimed once, and one whose program is gone reads as interrupted', () => {
  assert.deepEqual([main.claim({ id: 'a', due: 5, page: 'p' }), main.claim({ id: 'a', due: 5, page: 'q' })], [true, false]);
  assert.equal(main.list(['a'], 'p').a[0].state, 'running');
  assert.equal(main.list(['a'], 'q').a[0].state, 'interrupted', 'the page was loaded again');
  main.finish({ id: 'a', due: 5, state: 'failed', message: 'no' });
  assert.deepEqual([main.list(['a'], 'q').a[0].state, main.list(['a'], 'q').a[0].message], ['failed', 'no']);
  for (let i = 10; i < 40; i++) main.claim({ id: 'a', due: i, state: 'skipped' });
  assert.equal(fs.readdirSync(path.join(dir, 'a')).length, main.KEEP);
  fs.writeFileSync(path.join(dir, 'a', '99.json'), JSON.stringify({ due: 99, state: 'running', pid: 2 ** 22 + 5 }));
  assert.equal(main.list(['a'], 'p').a[0].state, 'interrupted');
  assert.throws(() => main.claim({ id: '../x', due: 5 })); assert.throws(() => main.claim({ id: 'x', due: 'y' }));
  main.tidy([]); assert.ok(fs.existsSync(path.join(dir, 'a')), 'it may still be brought back');
  main.tidy([], Date.now() + 40 * 86400000); assert.ok(!fs.existsSync(path.join(dir, 'a')));
});

test('what is due is started once, skipped or held', async () => {
  fresh(); const p = addProject('Shop'), due = at(2026, 11, 29, 9), wait = () => new Promise((r) => { setTimeout(r, 60); });
  const put = (f) => { p.schedules = [make({ since: due - 86400000 * 3, ...f })]; calls.length = 0; };
  put({ id: 'gone' }); await checkSchedules(due + 1000); await wait();
  assert.deepEqual([calls, S.dashboard.ran.gone.state, S.dashboard.ran.gone.message], [[['running', true]], 'failed', 'The pipeline it runs was deleted']);
  await checkSchedules(due + 20000); assert.equal(calls.length, 1, 'not again');
  put({ id: 'late', missed: 'skip' }); await checkSchedules(due + 3600000); assert.deepEqual(calls, [['missed', true]]);
  put({ id: 'late2' }); await checkSchedules(due + 3600000); await wait(); assert.deepEqual(calls, [['running', true]]);
  // The one before is still going, in another program
  const going = (id) => { fs.mkdirSync(path.join(dir, id)); fs.writeFileSync(path.join(dir, id, `${due - 86400000}.json`), JSON.stringify({ due: due - 86400000, state: 'running', pid: process.ppid })); };
  going('busy'); put({ id: 'busy' }); await checkSchedules(due + 1000); assert.deepEqual(calls, [['skipped', true]]);
  going('hold'); put({ id: 'hold', busy: 'wait', missed: 'skip' }); await checkSchedules(due + 1000); assert.deepEqual(calls, []);
  main.finish({ id: 'hold', due: due - 86400000, state: 'passed' });
  await checkSchedules(due + 3600000); await wait(); assert.deepEqual(calls, [['running', true]], 'as soon as that ended, however late');
});

test('panels: numbers, limits, charts and what cannot be drawn', () => {
  const res = { columns: ['day', 'n'], rows: [['2026-12-28', '4'], ['2026-12-29', '12'], ['2026-12-30', null]] };
  assert.deepEqual(shaped({ as: 'number', y: 'N', limitOp: 'below', limit: '5' }, res), { value: '4', past: true });
  assert.deepEqual(shaped({ as: 'bar', limitOp: 'above', limit: '10' }, res).points.map((x) => [x.label, x.value, x.past]), [['2026-12-28', 4, false], ['2026-12-29', 12, true]]);
  assert.throws(() => shaped({ as: 'number', y: 'zz' }, res), /no column "zz"/); assert.throws(() => shaped({ as: 'line', y: 'day' }, res), /no numbers/);
  assert.deepEqual([ticks(0, 100), ticks(0, 0), ticks(3, 3.4), ticks(-5, 5)], [[0, 25, 50, 75, 100], ticks(0, 1), ticks(3, 3.4), ticks(-5, 5)]);
  assert.ok(ticks(3, 3.4)[0] <= 3 && ticks(3, 3.4).at(-1) >= 3.4);
  assert.equal(labelText('hello'), 'hello'); assert.match(labelText('2026-12-28 00:00:00+00'), /28/); assert.equal(numberText('0012'), '0012'); assert.equal(numberText('x<y'), 'x<y');
  for (const as of ['number', 'table', 'bar', 'line']) {
    const html = resultHtml({ id: 'x', as, limitOp: 'above', limit: '5' }, { columns: ['<a>', '<b>'], rows: [['<i>', '3'], ['<u>', '9']] });
    assert.ok(!/<[iuab]>/.test(html) && !html.includes('NaN'), as);
    assert.ok(!resultHtml({ id: 'x', as }, { columns: ['a'], rows: [] }).includes('NaN'), as);
  }
  assert.ok(!resultHtml({ as: 'bar' }, { columns: ['a', 'b'], rows: [['x', '-4'], ['y', '0']] }).includes('NaN'));
});

test('the page shows everything, escaped, also outside projects', () => {
  fresh(); assert.match(dashboardPageHtml(), /Nothing is scheduled yet/);
  const p = addProject('<Shop>'); choosePlace(p); p.tasks.push({ id: 't', name: '<b>Import</b>', kind: 'shell' });
  p.schedules.push(make({ kind: 'task', id: 'x1' }), make({ id: 'x2', on: false, targetId: 'none' }));
  p.dashboard.push(...[{ source: 'query', queryId: 'none' }, { source: 'logs' }, { source: 'requests' }, { source: 'task', taskId: 't' }, { source: 'later' }].map((x, i) => ({ id: `d${i}`, w: 4, ...x })));
  const html = dashboardPageHtml();
  assert.ok(!html.includes('<b>Import') && !html.includes('<Shop>') && !html.includes('undefined'));
  for (const text of ['Every day at 09:00', '(deleted)', 'Its query was deleted', 'newer version', '1 on, 1 off']) assert.ok(html.includes(text), text);
});

test('schedules come along switched off, pointing at the restored task', () => {
  fresh(); const p = addProject('Shop'); p.tasks.push({ id: 't1', name: 'Import', kind: 'shell', command: 'x' });
  p.queries.push({ id: 'q1', name: 'Open', sql: 'select 1' });
  p.schedules.push(make({ id: 'sc', kind: 'task', targetId: 't1' })); p.dashboard.push({ id: 'pn', source: 'query', queryId: 'q1', w: 4 });
  const b = JSON.parse(JSON.stringify(buildBackup({ includeSecrets: false }))); fresh();
  restoreBackup(b, { projects: b.projects?.map((x) => x.id) || b.data?.projects.map((x) => x.id), settings: true, tokenSources: true, features: true, notes: true });
  const r = DB.projects[0]; assert.ok(r, 'restored');
  assert.deepEqual([r.schedules[0].on, r.schedules[0].targetId === r.tasks[0].id, r.dashboard.at(-1).queryId === r.queries[0].id], [false, true, true]);
  assert.deepEqual(r.dashboard.slice(0, firstPanels().length), firstPanels());
});

test('another environment for one run leaves the active one alone', () => {
  fresh(); const p = addProject('Shop'), a = { id: 'a', name: 'Dev', vars: [] }, b = { id: 'b', name: 'QA', vars: [] }; p.envs.push(a, b); p.activeEnv = a.id;
  const v = inEnv(p, 'b'); assert.deepEqual([v.activeEnv, p.activeEnv, v.name, v.envs === p.envs], ['b', a.id, 'Shop', true]);
});

test('how a run ended is kept without the credentials in it', async () => {
  const electron = require.resolve('electron'), handlers = {}, before = require.cache[electron];
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: () => dir }, session: { defaultSession: {} } } };
  try {
    main.register({ handle: (name, fn) => { handlers[name] = fn; } }); const due = Date.now();
    assert.equal((await handlers['schedule-claim'](null, { id: 'secret', due })).claimed, true);
    assert.deepEqual(await handlers['schedule-finish'](null, { id: 'secret', due, state: 'failed', message: 'login failed for app with password=LEAK' }), { ok: true });
    const said = JSON.stringify((await handlers['schedule-runs'](null, { ids: ['secret'] })).runs); assert.match(said, /login failed/); assert.doesNotMatch(said, /LEAK/);
  } finally { main.setDir(dir); if (before) require.cache[electron] = before; else delete require.cache[electron]; }
});
