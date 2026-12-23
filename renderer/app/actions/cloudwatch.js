// CloudWatch logs: finding log groups, reading and searching one, and following it. Signing in is actions/aws.js.
import { $ } from '../../shared/html.js';
import { notify } from '../../shared/notify.js';
import { currentProject, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { LATE, addLines, eventText, newLogView } from '../aws.js';
import { renderPage } from '../views/index.js';
import { scrollable } from '../autoscroll.js';
import { ask, isDrawing, loadFor, needsReading, now, onAwsReload, readMe, rerender, withProject } from './aws.js';
import { setPage } from './core.js';

async function readGroups(p, st, { more = false } = {}) {
  const l = st.logs, asked = l.asked = {}; Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 'logGroups', { find: l.find, next: more ? l.next : '' });
  if (l.asked !== asked) return;
  Object.assign(l, { loading: false }, r.ok ? { groups: [...(more ? l.groups || [] : []), ...r.groups], next: r.next } : { error: r.error, ...(!more && { groups: null, next: '' }) });
  rerender(st);
}
export async function loadCloudwatch({ again = false } = {}) {
  const p = currentProject(); if (!p) return renderPage('cloudwatch');
  const st = now();
  if (!await readMe(p, st, again)) return null;
  st.read.cloudwatch = true;
  if (!st.logs.groups || again) readGroups(p, st);
  if (st.logs.open && again) readLines(p, st, st.logs.open);
  return watch();
}
onAwsReload(() => { if (showing('cloudwatch')) loadCloudwatch({ again: true }); });
export function followCloudwatch() { if (showing('cloudwatch') && currentProject() && needsReading(now(), 'cloudwatch')) loadFor(now(), 'cloudwatch', loadCloudwatch); }

// ---- the open group
const logEl = () => $('cw-log-text');
const toEnd = () => { const el = logEl(); if (el) el.scrollTop = el.scrollHeight; };
const atEnd = () => { const el = logEl(); return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
const question = (o) => ({ group: o.group, filter: o.filter, stream: o.stream });
// From the start of the chosen time, or on from where the last answer stopped.
async function readLines(p, st, o, { more = false } = {}) {
  const asked = o.asked = {}; if (!more) Object.assign(o, { from: Date.now() - o.since * 1000, lines: null, next: '' });
  Object.assign(o, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 'events', { ...question(o), from: o.from, next: o.next });
  if (o.asked !== asked) return;
  Object.assign(o, { loading: false }, r.ok ? { lines: [...(o.lines || []), ...r.lines], next: r.next } : { error: r.error });
  if (st.logs.open !== o) return;
  rerender(st); if (r.ok && !more) toEnd();
}
async function readNew(p, st, o) {
  const asked = o.asked = {}, last = o.lines.at(-1)?.[0], from = last ? Math.max(o.from, last - LATE) : o.from, r = await ask(p, st, 'events', { ...question(o), from });
  if (o.asked !== asked || st.logs.open !== o) return;
  if (!r.ok) { o.error = r.error; rerender(st); return; }
  const lines = addLines(o.lines, r.lines); if (r.next) Object.assign(o, { from, next: r.next }); // too many at once: Read on goes on from there
  if (lines === o.lines && !o.error && !r.next) return;
  const end = atEnd(); Object.assign(o, { lines, error: '' }); rerender(st); if (end) toEnd();
}
scrollable('cw-log', { find: logEl });

// Whoever is typing a new question isn't interrupted by answers to the old one.
const isTyping = (st) => !!(Object.keys(st.logs.typed).length || Object.keys(st.logs.open.typed).length);
let timer = null;
function watch() {
  clearTimeout(timer); timer = setTimeout(async () => {
    const p = currentProject(), st = now(), o = st.logs.open;
    if (!showing('cloudwatch')) return; // opening the page starts it again
    if (p && !document.hidden && st.me?.ready && o?.follow && o.lines && !o.next && !o.loading && !isTyping(st)) await readNew(p, st, o);
    watch();
  }, 10_000);
}

const openGroup = (p, st, name) => { const o = st.logs.open = newLogView(name, st.logs.open || {}); watch(); return readLines(p, st, o); };
export const cloudwatchActions = {
  'open-cloudwatch'() { setPage('cloudwatch'); return loadCloudwatch(); },
  'cw-refresh'() { return loadCloudwatch({ again: true }); },
  'cw-more-groups': withProject((p, st) => readGroups(p, st, { more: true })),
  'cw-open': withProject((p, st, d) => openGroup(p, st, d.id)),
  'cw-keep': withProject((p, st) => { const { group } = st.logs.open, had = p.aws.logGroups; p.aws.logGroups = had.includes(group) ? had.filter((x) => x !== group) : [...had, group]; saveDB(); rerender(st); }),
  'cw-more': withProject((p, st) => readLines(p, st, st.logs.open, { more: true })),
  'cw-streams': withProject((_p, st) => { st.logs.open.streams = !st.logs.open.streams; rerender(st); }),
  'cw-end': toEnd,
  'cw-save': withProject(async (_p, st) => {
    const o = st.logs.open, r = await window.electronAPI.saveTextFile(`${o.group.split('/').filter(Boolean).join('-').replace(/[^\w.-]/g, '_')}.log`, `${eventText(o.lines, o.streams)}\n`);
    if (r.ok) notify(`Saved ${r.filePath}`); else if (!r.canceled) notify(`Could not save it: ${r.error}`, 'error', 8000);
  }),
};

// Typing is kept, as following redraws the page; it's asked for with Enter or on leaving the field.
export function onCloudwatchInput(el) {
  if (!el.id?.startsWith('cw-')) return false;
  const l = now().logs; if (el.type === 'text') (el.id === 'cw-find' ? l : l.open).typed[el.id] = el.value;
  return true;
}
export function onCloudwatchChange(el, { enter = false } = {}) {
  const p = currentProject(), st = now(), o = st.logs.open, v = el.value?.trim(); if (!p || isDrawing()) return false;
  if (el.id === 'cw-find') { st.logs.typed = {}; if (enter || v !== st.logs.find) { st.logs.find = v; readGroups(p, st); } return true; }
  if (!o) return false;
  if (el.id === 'cw-follow') { o.follow = el.checked; return true; }
  const field = { 'cw-since': 'since', 'cw-filter': 'filter', 'cw-stream': 'stream' }[el.id]; if (!field) return false;
  delete o.typed[el.id]; if (enter || v !== o[field]) { o[field] = v; readLines(p, st, o); }
  return true;
}
