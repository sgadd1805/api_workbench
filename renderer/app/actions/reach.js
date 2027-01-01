// What runs may reach (reach.js, views/reach.js): choosing the addresses and what uses them, and allowing one that a run was refused.
import { notify } from '../../shared/notify.js';
import { S, currentPlace, saveDB } from '../store.js';
import { addressText, covers, LIMITED, onPlaces, otherDatabases, reachOf, readAddress } from '../reach.js';
import { saveHtml } from '../views/reach.js';
import { renderPage } from '../views/index.js';
import { refreshRun } from '../views/pipelines.js';
import { openMenu } from '../views/menu.js';
import { showing } from '../groups.js';
import { openFile } from './files.js';

const users = (p) => [...p.tasks, ...p.pipelines.flatMap((pl) => pl.steps.filter((s) => LIMITED.includes(s.kind)))];
const draft = () => S.tasks.reach, draw = () => renderPage('tasks');
const add = (d, a) => { const empty = d.hosts.findIndex((h) => !h.host && !h.port); d.hosts.splice(empty < 0 ? d.hosts.length : empty, empty < 0 ? 0 : 1, { note: '', ...a }); };

export const reachActions = {
  'reach-open'() {
    const p = currentPlace(), { hosts, stop, newOn } = reachOf(p), all = users(p);
    // The first time, it is offered for what the button was pressed on.
    const first = !p.reach && !all.some((x) => x.onlyListed), mine = (x) => x.id === S.tasks.id || p.pipelines.find((pl) => pl.id === S.tasks.id)?.steps.includes(x);
    S.tasks.reach = { p: p.id, at: S.tasks.id, hosts: structuredClone(hosts), stop, newOn, use: new Set(all.filter((x) => x.onlyListed || (first && mine(x))).map((x) => x.id)) }; draw();
  },
  'reach-cancel'() { S.tasks.reach = null; draw(); },
  'reach-save'() {
    const p = currentPlace(), d = draft(); if (!d) return;
    p.reach = { hosts: d.hosts.filter((h) => h.host).map(({ host, port, note }) => ({ host, port, note: note.trim() })), stop: d.stop, newOn: d.newOn };
    for (const x of users(p)) x.onlyListed = d.use.has(x.id);
    S.tasks.reach = null; saveDB(); draw(); notify('Saved. It counts from the next start of each.');
  },
  'reach-add'() { const d = draft(); d.hosts.push({ host: '', port: '', note: '' }); draw(); document.getElementById(`reach-host-${d.hosts.length - 1}`)?.focus(); },
  'reach-remove'(x) { draft().hosts.splice(+x.i, 1); draw(); },
  'reach-databases'(_d, el) {
    const d = draft(); openMenu(otherDatabases(currentPlace()).map(({ name, host, port }) => ({ label: name, hint: addressText({ host, port }), disabled: d.hosts.some((h) => h.host === host && h.port === port), run: () => { add(d, { host, port, note: name }); draw(); } })), el);
  },
  'reach-allow'({ host, port }) {
    const p = currentPlace(); if (covers(p, host, port)) return;
    const a = readAddress(host, port); p.reach = reachOf(p);
    p.reach.hosts.push({ ...a, note: a.host === 'local' ? '' : `Added from a blocked run, ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}` });
    saveDB(); draw(); notify(`${addressText(a)} is on the list for the next run`);
  },
  'reach-setting': (d) => openFile(d.path, { at: { line: +d.line || 1, col: 1, length: 0 }, keep: true }),
};

// A field of the editor. change: it was left, so an address that was typed or pasted whole is put in its two fields.
export function onReachField(el, change = false) {
  const d = draft(); if (!d || !(el.id || '').startsWith('reach-')) return false;
  if (el.dataset.reach) {
    const h = d.hosts[+el.dataset.i], key = el.dataset.reach; if (!h) return true;
    if (key === 'note') h.note = el.value;
    else if (!change) h[key] = key === 'host' ? readAddress(el.value).host : el.value.trim();
    else { Object.assign(h, readAddress(key === 'host' ? el.value : h.host, key === 'port' ? el.value : h.port)); setTimeout(draw); return true; } // after the click that took the focus
    const save = document.getElementById('reach-save'); if (save) save.innerHTML = saveHtml(d);
  } else if (change && el.dataset.reachUse) { if (el.checked) d.use.add(el.dataset.reachUse); else d.use.delete(el.dataset.reachUse); } else if (change && el.id === 'reach-newOn') d.newOn = el.checked; else if (change && el.id === 'reach-stop') d.stop = !!el.value;
  return true;
}
onPlaces(() => { if (!showing('tasks')) return; if (document.getElementById('pl-run')) refreshRun(); else if (S.tasks.view === 'blocked') draw(); });
