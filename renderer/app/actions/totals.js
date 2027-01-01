// Editing the totals of a task or of a pipeline's script step (views/totals.js draws them).
import { S, saveDB, currentPlace, uid } from '../store.js';
import { logLines } from '../tasks.js';
import { lastRun } from '../pipelines.js';
import { TOTAL_DEFAULTS, MAX_TOTALS, lastRunLines, totalsIn } from '../../shared/jobtotals.js';
import { totalSays } from '../views/totals.js';
import { renderPage } from '../views/index.js';
import { openMenu } from '../views/menu.js';

// → { owner, lines: its log as it is now } | null
function ownerOf(id) {
  const p = currentPlace(), t = p.tasks.find((x) => x.id === id); if (t) return { owner: t, lines: logLines(id) };
  for (const pl of p.pipelines) { const s = pl.steps.find((x) => x.id === id); if (s) return { owner: s, lines: lastRun(pl.id)?.steps.find((x) => x.id === id)?.lines || [] }; }
  return null;
}
// A new list each time: a step's first one is the same empty list for all (pipelines.js SCRIPT_DEFAULTS).
function put(owner, totals) { owner.totals = totals; if (!owner.kind) S.tasks.editing = true; saveDB(); renderPage('tasks'); }
function add(owner, f = {}) {
  const list = owner.totals || []; if (list.length >= MAX_TOTALS) return;
  const t = { id: uid(), ...TOTAL_DEFAULTS, ...f }; put(owner, [...list, t]);
  document.getElementById(`total-${owner.id}-${t.id}-${f.find ? 'limit' : 'find'}`)?.focus();
}

const short = (line) => { const text = line.split(/ : /).at(-1); return text.length > 44 ? `${text.slice(0, 43)}…` : text; }; // without what a logger puts first

export const totalActions = {
  'total-add'(d) { const o = ownerOf(d.id); if (o) add(o.owner); },
  'total-delete'(d) { const o = ownerOf(d.id); if (o) put(o.owner, o.owner.totals.filter((t) => t.id !== d.total)); },
  'total-pick'(d, el) {
    const o = ownerOf(d.id); if (!o) return;
    const found = totalsIn(lastRunLines(o.lines));
    openMenu(found.length ? found.map((x) => ({ label: x.find.includes('{n}') ? x.find.replace('{n}', x.value) : `${x.find}: ${x.value}`, hint: short(x.line), run: () => add(o.owner, { find: x.find }) })) : [{ label: 'No totals were found in this log', disabled: true }], el);
  },
};

const FIELD = /^total-([a-z\d]+)-([a-z\d]+)-(find|op|limit|take|need)$/;
export function onTotalInput(el) {
  const m = FIELD.exec(el.id || ''), o = m && ownerOf(m[1]), t = o?.owner.totals?.find((x) => x.id === m[2]); if (!t) return false;
  t[m[3]] = m[3] === 'need' ? el.value === 'true' : el.value; saveDB();
  const says = document.getElementById(`total-${m[1]}-${m[2]}-says`); if (says) says.innerHTML = totalSays(t, o.lines);
  return true;
}
