// Morning page (morning.js, views/morning.js): reading what it shows, opening what is picked, and opening by itself once a day.
// It asks only the services that are connected, and only while the page is shown.
import { on } from '../../shared/bus.js';
import { DB, S, saveDB, places, choosePlace, currentPlace } from '../store.js';
import { showing } from '../groups.js';
import { morning, sinceTime, storyRows, opensNow, failures, dayOf, PARTS } from '../morning.js';
import { readBatch, readBuilds, readSchedules, gitlabPlaces } from '../failures.js';
import { rally, currentIteration, stateKind } from '../rally.js';
import { addTodo } from '../todos.js';
import { openMenu } from '../views/menu.js';
import { renderPage, pageEl } from '../views/index.js';
import { renderSideView } from '../views/activity.js';
import { keepingPlace } from '../views/keep.js';
import { settings } from '../views/morning.js';
import { startRally } from './rally.js';
import { openInGitlab } from './gitlab.js';
import { awsActions, onAwsReload } from './aws.js';
import { reveal as revealSchedule } from './schedules.js';
import { setPage } from './core.js';
import { day } from '../dayend.js';
import { dayActions, onDayChange, onDayInput, readDay, readDayIfOld, showDay } from './dayend.js';

const OLD = 10 * 60_000, LOOK = 60_000;
const api = () => window.electronAPI;
export function rerenderMorning() { const el = showing('morning') && pageEl('morning'); if (el) keepingPlace(el, () => renderPage('morning')); }
const keep = (change) => { DB.settings.morning = { ...settings(), ...change }; saveDB(); };

async function readReviews() {
  const s = await api().gitlab('servers'); if (!s.ok) return { servers: 0, items: [], seen: 0, more: false, problems: [s.error] };
  const out = { servers: s.servers.length, items: [], seen: 0, more: false, problems: [] };
  await Promise.all(s.servers.map(async (x) => {
    const host = x.url.replace(/^https?:\/\//, '');
    if (x.unreadable) { out.problems.push(`${host}: its token was encrypted on another computer or for another user. Enter it again on the GitLab page.`); return; }
    if (!x.user) { out.problems.push(`${host}: it has no token, so it can't say which merge requests wait for you.`); return; }
    const r = await api().gitlab('reviews', { server: x.id });
    if (!r.ok) { out.problems.push(`${host}: ${r.error}`); return; }
    out.items.push(...r.list.map((m) => ({ ...m, server: x.id }))); out.seen += r.seen; out.more ||= r.more;
  }));
  out.items.sort((a, b) => a.draft - b.draft || Date.parse(a.asked) - Date.parse(b.asked)); return out; // who has waited longest first
}
async function readStories() {
  await startRally();
  if (rally.error) return { state: 'error', error: rally.error };
  if (!rally.server) return { state: 'none' };
  const at = DB.settings.rally; if (!at?.workspace) return { state: 'choose' };
  const iteration = currentIteration(rally.iterations);
  const r = await api().rally('items', { server: rally.server.id, workspace: at.workspace.id, team: at.team?.id, iteration, mine: true });
  if (!r.ok) return { state: 'error', error: r.error };
  for (const x of [...r.stories, ...r.defects, ...r.tasks]) rally.titles.set(x.id, { item: x, at: Date.now() });
  return { state: 'ok', iteration, ...storyRows(r, stateKind) };
}

const FAILED = (from, s) => ({ batch: () => readBatch(from), builds: () => readBuilds(from, { every: s.every }), schedules: () => readSchedules(from) });
const LOST = { reviews: (error) => ({ servers: 1, items: [], seen: 0, more: false, problems: [error] }), stories: (error) => ({ state: 'error', error }) };
let round = 0;
// only: some of its parts. What is there stays until the new answer comes.
async function read(only = null) {
  const s = settings(), from = sinceTime(s.since), mine = ++round, hides = (x) => s.hidden.includes(x);
  const all = { ...(!hides('failed') && FAILED(from, s)), ...(!hides('reviews') && { reviews: readReviews }), ...(!hides('stories') && { stories: readStories }) };
  const jobs = Object.entries(all).filter(([k]) => !only || only.includes(k));
  if (!only) Object.assign(morning, { at: Date.now(), from });
  for (const [k] of jobs) morning.busy.add(k);
  rerenderMorning();
  await Promise.all(jobs.map(async ([k, run]) => {
    const asked = (latest[k] = mine); let got;
    try { got = await run(); } catch (err) { got = LOST[k]?.(err.message) || { items: [], checked: 0, problems: [{ kind: { batch: 'batch', builds: 'build', schedules: 'schedule' }[k], placeId: '', text: err.message }] }; }
    if (latest[k] !== asked) return; // asked again meanwhile
    morning[k] = got; morning.busy.delete(k); rerenderMorning();
  }));
}
const latest = {};
const stale = () => Date.now() - morning.at > OLD || dayOf(morning.at) !== dayOf(Date.now());
const readIfOld = () => { if (!showing('morning') || document.hidden) return; if (day.shown) readDayIfOld(); else if (!morning.busy.size && stale()) read(); };

// At the first start of a day it is in front. Called before the first drawing.
export function morningFirst(now = Date.now()) {
  const used = DB.projects.length > 0 || DB.todos.length > 0 || !!DB.settings.rally;
  if (!opensNow(settings(), { used }, now)) return false;
  keep({ seen: dayOf(now) }); day.shown = false; S.page = 'morning'; return true;
}
export function initMorning() {
  setInterval(readIfOld, LOOK);
  document.addEventListener('visibilitychange', readIfOld);
  // Signed in or connected from this page or elsewhere: what was missing is read.
  const again = (...parts) => {
    const its = { stories: 'stories', reviews: 'mrs' }[parts[0]]; if (its && day.at) { if (day.shown && showing('morning')) readDay([its]); else day.at = 0; }
    if (morning.at) { if (showing('morning')) read(parts); else morning.at = 0; } };
  onAwsReload(() => again('batch'));
  on('connected', (what) => (what === 'rally' ? again('stories') : again('reviews', 'builds')));
}

const place = (id) => places().find((p) => p.id === id);
export const morningActions = {
  ...dayActions,
  'open-morning'() { day.shown = false; setPage('morning'); if (stale()) read(); },
  'open-day-end'() { showDay(true); setPage('morning'); rerenderMorning(); },
  'day-show'(d) { showDay(d.v === 'end'); rerenderMorning(); if (!day.shown && stale()) read(); },
  'morning-refresh'() { if (day.shown) readDay(); else read(); },
  'morning-all'(d) { morning.all.add(d.part); rerenderMorning(); },
  'morning-menu'(_d, el) {
    const s = settings();
    openMenu([{ label: 'Open at the first start of each day', hint: s.auto ? 'on' : 'off', run: () => { keep({ auto: !s.auto }); } }, { head: 'GitLab pipelines' },
      ...[[false, 'Default branch and your own'], [true, 'Everyone\'s, on every branch']].map(([every, label]) => ({ label, hint: every === s.every ? 'now' : '', run: () => { keep({ every }); read(['builds']); } })), { head: 'Shown on this page' },
      ...PARTS.map(([id, label]) => { const off = s.hidden.includes(id); return { label, hint: off ? 'hidden' : 'shown', run: () => { keep({ hidden: off ? s.hidden.filter((x) => x !== id) : [...s.hidden, id] }); if (off) read(); else rerenderMorning(); } }; })], el);
  },
  'morning-failure'(d) {
    const x = failures().find((y) => y.key === d.key), p = x && place(x.placeId); if (!p) return null;
    if (x.kind === 'build') return openInGitlab(p, 'pipeline', x.id, x.url);
    if (x.kind === 'schedule') { const s = p.schedules.find((y) => y.id === x.id); return s ? revealSchedule(p, s) : null; }
    choosePlace(p); awsActions['open-aws'](); return awsActions['aws-open']({ id: x.id });
  },
  // In the app if one of the projects here is that GitLab project, else in the browser
  async 'morning-review'(d) {
    const x = morning.reviews?.items.find((m) => m.server === d.server && m.path === d.path && m.iid === +d.iid); if (!x) return null;
    const at = (await gitlabPlaces([currentPlace(), ...places()])).find((y) => y.place.server === x.server && y.place.path.toLowerCase() === x.path.toLowerCase());
    if (at) return openInGitlab(at.p, 'mr', x.iid, x.url);
    return window.open(x.url, '_blank', 'noopener');
  },
  'morning-sign-in'(d) { const p = place(d.id); if (!p) return null; choosePlace(p); awsActions['open-aws'](); return awsActions['aws-sign-in'](); },
};

export function onMorningInput(el) { if (onDayInput(el)) return true; if (el.id !== 'mn-todo') return false; morning.draft = el.value; return true; }
export function onMorningChange(el) {
  if (onDayChange(el)) return true;
  if (el.id !== 'mn-since') return el.id === 'mn-todo';
  keep({ since: el.value }); Object.assign(morning, { batch: null, builds: null, schedules: null }); read(['batch', 'builds', 'schedules']); return true;
}
export function onMorningKey(e) {
  if (e.key !== 'Enter' || e.target.id !== 'mn-todo') return false;
  if (addTodo(e.target.value)) { morning.draft = ''; e.target.value = ''; saveDB(); rerenderMorning(); renderSideView(); }
  return true;
}
