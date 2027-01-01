// A change of the setup that Claude asks for in a topic (setup.js): what it would do, for the person to allow; and what was done, with Undo.
import { esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { GENERAL } from '../store.js';
import { planChange } from '../setup.js';
import { btn } from './gitpage.js';

// Worked out once for each call, and again when the call was corrected or its topic moved: { input, place, plan }
const plans = new WeakMap();
export function planOf(t, p, again = false) {
  const had = plans.get(t); if (!again && had?.input === t.input && had.place === p.id) return had.plan;
  const plan = planChange(p, t.input?.changes); plans.set(t, { input: t.input, place: p.id, plan }); return plan;
}
// The same change, whenever it was worked out
export const samePlan = (a, b) => { const of = (x) => JSON.stringify([x.items.map((i) => ({ ...i, fields: i.fields.filter((f) => f.label !== 'Next runs') })), x.problems]); return of(a) === of(b); };
export const undos = new Map(); // tool call id → what takes it back, since the app started

const valueHtml = (f) => { const tag = (name, v) => (v ? `<${name}${f.mono ? ' class="mono"' : ''}>${esc(v)}</${name}>` : ''); return tag('s', f.before) + (f.after ? tag('span', f.after) : f.before ? '<span class="hint">removed</span>' : ''); };
export const setupItemHtml = (x) => `<div class="su-head"><span class="su-kind">${esc(x.what)}</span><b>${esc(x.name)}</b></div>
  <dl class="su-fields">${x.fields.map((f) => `<dt>${esc(f.label)}</dt><dd>${valueHtml(f)}</dd>`).join('')}</dl>${x.warn ? `<div class="warn-text su-note">${esc(x.warn)}</div>` : ''}${x.hint ? `<div class="hint su-note">${esc(x.hint)}</div>` : ''}`;

export function setupAskHtml(t, chat, p) {
  const { items, problems } = planOf(t, p), data = `data-chat="${esc(chat)}" data-id="${esc(t.id)}"`, off = t.off || [], n = items.filter((x) => !off.includes(x.key)).length, one = items.length === 1;
  const where = p.id === GENERAL ? 'what belongs to no project' : p.name, refuse = (label) => btn('chat-refuse', label, '', { data });
  if (problems.length) return `<section class="ai-ask" aria-label="A change that can't be made"><b>This can't be done any more</b><div>${esc(problems[0])}</div><div class="ai-row">${refuse('Tell Claude')}</div></section>`;
  const isNew = one && items[0].isNew, title = isNew ? `Add this to ${where}?` : one ? `Make this change to ${where}?` : `Make these ${items.length} changes to ${where}?`;
  return `<section class="ai-ask su-ask" aria-label="${esc(title)}"><b>${esc(title)}</b>${items.map((x) => (one ? `<div>${setupItemHtml(x)}</div>` : `<div class="su-item${off.includes(x.key) ? ' su-off' : ''}"><input type="checkbox" data-setup-item="${esc(x.key)}" ${data} aria-label="${esc(`${x.what} ${x.name}`)}" ${off.includes(x.key) ? '' : 'checked'}/><div>${setupItemHtml(x)}</div></div>`)).join('')}
    <div class="ai-row">${btn('chat-allow', isNew ? 'Add it' : one ? 'Change it' : `Make ${n} change${n === 1 ? '' : 's'}`, '', { cls: 'btn-primary', data, off: !n })}${one ? btn('setup-edit', 'Edit first…', '', { data }) : ''}${refuse(isNew ? 'Don\'t add' : one ? 'Don\'t change' : 'Don\'t change anything')}</div></section>`;
}
export function setupDidHtml(t, chat) {
  if (t.state === 'running') return '<div class="ai-did" role="status">Changing the setup…</div>';
  if (t.state === 'refused') return '<div class="ai-did">You didn\'t allow a change of the setup</div>';
  const data = `data-chat="${esc(chat)}" data-id="${esc(t.id)}"`, failed = t.state === 'failed';
  return `<div class="ai-did">${icon(failed ? 'warning' : 'check')}<span>${failed ? 'Claude\'s change of the setup couldn\'t be made' : t.undone ? 'You took back' : 'You allowed'}${t.summary ? `${failed ? ': ' : ' '}${failed ? `<span class="hint">${esc(t.summary)}</span>` : `<b>${esc(t.summary)}</b>`}` : ''}</span></div>
    ${!failed && !t.undone && t.made ? `<div class="ai-row">${btn('setup-open', 'Show it', '', { data })}${undos.has(t.id) ? btn('setup-undo', 'Undo', '', { data }) : ''}</div>` : ''}`;
}
