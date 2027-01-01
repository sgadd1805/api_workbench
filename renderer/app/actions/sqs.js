// SQS queues: finding them, their numbers, and looking at the messages of a dead-letter queue. Signing in is actions/aws.js.
import { notify } from '../../shared/notify.js';
import { currentPlace, saveDB } from '../store.js';
import { showing } from '../groups.js';
import { openModal } from '../modal.js';
import { messagesText, newQueueView } from '../aws.js';
import { ask, isDrawing, loadFor, needsReading, now, onAwsReload, readMe, rerender, here } from './aws.js';
import { setPage } from './core.js';

const AGE_EVERY = 60_000; // CloudWatch has one number a minute
async function readQueues(p, st, { more = false } = {}) {
  const l = st.sqs, asked = l.asked = {}; Object.assign(l, { loading: true, error: '' }); rerender(st);
  const r = await ask(p, st, 'sqsQueues', { find: l.find, next: more ? l.next : '' });
  if (l.asked !== asked) return;
  Object.assign(l, { loading: false }, r.ok ? { queues: [...(more ? l.queues || [] : []), ...r.queues], next: r.next, problem: r.problem } : { error: r.error, ...(!more && { queues: null, next: '' }) });
  rerender(st);
}
async function readQueue(p, st, o) {
  if (o.reading) return; o.reading = true;
  const r = await ask(p, st, 'sqsQueue', { queue: o.queue }); o.reading = false;
  if (st.sqs.open !== o) return;
  if (!r.ok) { o.error = r.error; rerender(st); return; }
  Object.assign(o, { item: r.item, error: '' });
  st.sqs.queues = st.sqs.queues?.map((q) => (q.url === r.item.url ? { ...q, waiting: r.item.waiting, working: r.item.working } : q)) || null;
  rerender(st);
  if (Date.now() - o.agedAt < AGE_EVERY) return;
  o.agedAt = Date.now(); const a = await ask(p, st, 'sqsAge', { queue: r.item.name });
  if (st.sqs.open === o) { o.age = a.ok ? a.seconds : null; o.ageError = a.ok ? '' : a.error; rerender(st); }
}
export async function loadSqs({ again = false } = {}) {
  const p = currentPlace(), st = now();
  if (!await readMe(p, st, again)) return null;
  st.read.sqs = true;
  if (!st.sqs.queues || again) readQueues(p, st);
  if (st.sqs.open && (again || !st.sqs.open.item)) readQueue(p, st, st.sqs.open);
  return watch();
}
onAwsReload(() => { if (showing('sqs')) loadSqs({ again: true }); });
export function followSqs() { if (showing('sqs') && needsReading(now(), 'sqs')) loadFor(now(), 'sqs', loadSqs); }

let timer = null;
// The numbers of the open queue are read again; its messages never are.
function watch() {
  clearTimeout(timer); timer = setTimeout(async () => {
    const p = currentPlace(), st = now(), o = st.sqs.open;
    if (!showing('sqs')) return; // opening the page starts it again
    if (!document.hidden && st.me?.ready && o?.item && !o.looking) await readQueue(p, st, o);
    watch();
  }, 10_000);
}

async function look(p, st, o) {
  if (o.looking) return; o.looking = true; rerender(st);
  const r = await ask(p, st, 'sqsLook', { queue: o.item.url }); o.looking = false;
  if (st.sqs.open !== o) return;
  if (r.ok) Object.assign(o, { messages: r.messages, about: r.about, lookedAt: r.at, lookError: r.problem, message: r.messages.some((m) => m.id === o.message) ? o.message : r.messages[0]?.id || '' }); else o.lookError = r.error;
  rerender(st);
}
// AWS has no way to only look, so the person is told each time.
const askToLook = (p, st, o) => openModal({ title: `Look at the messages in ${o.item.name}?`, ok: 'Look at them', cancel: true, fields: [],
  hint: 'AWS counts this as receiving them: it adds 1 to each message\'s receive count and hides it from others for about 15 seconds. Nothing is deleted or moved. At most 100 messages are read.', onOk: () => { look(p, st, o); } });

const inOpen = (fn) => here((p, st, d) => { const o = st.sqs.open; return o?.item ? fn(p, st, o, d) : null; });
export const sqsActions = {
  'open-sqs'() { setPage('sqs'); return loadSqs(); },
  'sqs-refresh'() { return loadSqs({ again: true }); },
  'sqs-more': here((p, st) => readQueues(p, st, { more: true })),
  'sqs-open': here((p, st, d) => { const o = st.sqs.open = newQueueView(d.id); rerender(st); watch(); return readQueue(p, st, o); }),
  'sqs-keep': inOpen((p, st, o) => { const { name } = o.item, had = p.aws.sqsQueues; p.aws.sqsQueues = had.includes(name) ? had.filter((x) => x !== name) : [...had, name]; saveDB(); rerender(st); }),
  'sqs-look': inOpen((p, st, o) => (o.item.canLook && !o.looking ? askToLook(p, st, o) : null)),
  'sqs-message': inOpen((_p, st, o, d) => { o.message = d.id; rerender(st); }),
  'sqs-save': inOpen(async (_p, _st, o) => {
    const r = await window.electronAPI.saveTextFile(`${o.item.name.replace(/[^\w.-]/g, '_')}-messages.json`, messagesText(o.messages));
    if (r.ok) notify(`Saved ${r.filePath}`); else if (!r.canceled) notify(`Could not save it: ${r.error}`, 'error', 8000);
  }),
};

export function onSqsInput(el) { if (el.id !== 'sqs-find') return false; now().sqs.typed[el.id] = el.value; return true; }
export function onSqsChange(el, { enter = false } = {}) {
  const p = currentPlace(), st = now(), v = el.value?.trim(); if (isDrawing() || el.id !== 'sqs-find') return false;
  st.sqs.typed = {}; if (enter || v !== st.sqs.find) { st.sqs.find = v; readQueues(p, st); }
  return true;
}
