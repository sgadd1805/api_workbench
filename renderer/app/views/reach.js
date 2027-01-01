// What runs may reach (reach.js): its editor on the Tasks page, and what a run tried: a task's Blocked tab, and the boxes in a pipeline's run.
import { esc } from '../../shared/html.js';
import { S, GENERAL } from '../store.js';
import { taskInfo } from '../tasks.js';
import { addressProblem, addressText, count, covers, LIMITED, localText, otherDatabases, placesOf } from '../reach.js';
import { stepName, stepWhat } from '../pipelines.js';
import { btn } from './gitpage.js';

const box = (title, body, cls = '') => `<section class="sc-box ${cls}" aria-label="${esc(title)}"><h4>${esc(title)}</h4>${body}</section>`;
export const reachButton = () => btn('reach-open', 'What runs may reach…', 'The addresses that tasks and pipeline steps can connect to');
export const reachShown = (p) => S.tasks.reach?.p === p.id && S.tasks.reach.at === S.tasks.id;

// ---- the editor
const problemIn = (d) => d.hosts.filter((h) => h.host || h.port || h.note).map(addressProblem).find(Boolean) || '';
export const saveHtml = (d) => { const why = problemIn(d); return btn('reach-save', 'Save', why, { cls: 'btn-primary', off: !!why }); };
export function reachHtml(p) {
  const d = S.tasks.reach, any = d.hosts.some((h) => h.host === 'local' && !h.port);
  const row = (h, i) => `<div class="rc-row"><input type="text" id="reach-host-${i}" data-reach="host" data-i="${i}" value="${esc(h.host === 'local' ? 'This computer' : h.host)}" class="${h.host === 'local' ? '' : 'mono'}" placeholder="api.test.example.com" aria-label="Address" spellcheck="false" autocomplete="off"/>
    <input type="text" id="reach-port-${i}" data-reach="port" data-i="${i}" value="${esc(h.port)}" placeholder="any" aria-label="Port" spellcheck="false" autocomplete="off"/>
    ${h.host === 'local' ? `<span class="hint">${esc(localText(p))}</span>` : `<input type="text" id="reach-note-${i}" data-reach="note" data-i="${i}" value="${esc(h.note)}" placeholder="What it is (optional)" aria-label="What it is" autocomplete="off"/>`}${btn('reach-remove', '✕', `Remove ${addressText(h)}`, { data: `data-i="${i}"` })}</div>`;
  const use = (x, name, what) => `<label class="rc-use"><input type="checkbox" id="reach-use-${esc(x.id)}" data-reach-use="${esc(x.id)}" ${d.use.has(x.id) ? 'checked' : ''}/><span><b>${esc(name)}</b>${what ? `<span class="hint mono">${esc(what)}</span>` : ''}</span></label>`;
  const uses = [...p.tasks.map((t) => use(t, t.name, t.command)), ...p.pipelines.flatMap((pl) => pl.steps.filter((s) => LIMITED.includes(s.kind)).map((s) => use(s, `${pl.name}: ${stepName(p, s)}`, stepWhat(p, s))))];
  return `<div class="rc-page"><div class="page-head jc-title"><h3>What runs may reach: ${esc(p.name)}</h3><span class="grow"></span>${btn('reach-cancel', 'Cancel')}<span id="reach-save">${saveHtml(d)}</span></div>
    <p class="hint">Tasks and pipeline steps that use this list can connect to these addresses only. Anything else is refused and listed.</p>
    ${box('Addresses', `<div class="rc-row hint" aria-hidden="true"><span>Address</span><span>Port</span><span>What it is</span><span></span></div>${d.hosts.map(row).join('')}
      <div class="spec-row">${btn('reach-add', '+ Address')}${otherDatabases(p).length ? btn('reach-databases', 'Add from my database connections…') : ''}</div>
      ${any ? '<p class="hint"><span class="warn-text">⚠</span> A tunnel or proxy on this computer can lead to a real server. To shut those out, replace "any" with the ports you need.</p>' : ''}`)}
    ${box('Use it for', `${uses.join('') || '<p class="hint">There are no tasks, script steps or test steps here yet.</p>'}
      <label class="rc-use"><input type="checkbox" id="reach-newOn" ${d.newOn ? 'checked' : ''}/><span>New tasks and pipeline steps ${p.id === GENERAL ? 'that belong to no project' : 'in this project'}</span></label>`)}
    ${box('If something gets past it', `<p class="hint">Java programs are blocked from inside, except for libraries that bring their own network code, such as AWS's CRT client. curl, git and the AWS CLI are sent through a proxy that refuses. Anything else can't be blocked, so its connections are watched. Programs in Docker, in WSL or on other computers aren't seen.</p>
      <div class="spec-row"><label class="sc-label" for="reach-stop">When one is seen</label><select id="reach-stop" class="grow"><option value="1" ${d.stop ? 'selected' : ''}>Stop the run and say which program it was</option><option value="" ${d.stop ? '' : 'selected'}>Let it go on and say which program it was</option></select></div>`)}</div>`;
}

// ---- what a run tried
const allow = (p, host, port, label = 'Allow') => (covers(p, host, port) ? '<span class="hint">on the list now</span>' : btn('reach-allow', label, 'Adds it to the list for the next run', { data: `data-host="${esc(host)}" data-port="${port}"` }));
const fileLine = (x) => `${x.file.split('/').pop()}, line ${x.line}`;
const openBtn = (x, html, cls) => `<button class="${cls}" data-action="reach-setting" data-path="${esc(x.path)}" data-line="${x.line}" title="${esc(x.file)}">${html}</button>`;
function refusedHtml(p, root, list) {
  return `<div class="db-table lb-table sc-table rc-table"><table><thead><tr><th>Refused address</th><th>Tries</th><th>Where it is set</th><th></th></tr></thead><tbody>${list.map((x) => {
    const places = placesOf(root, x.host);
    const where = !places ? '<span class="hint">Looking…</span>' : !places.length ? '<span class="hint">Not found in the code folder. It may come from a database or a variable</span>'
      : places.map((y) => `${y.name ? `<span class="sc-value">${esc(y.name)}</span>` : ''}${openBtn(y, esc(fileLine(y)), 'link-btn rc-place')}`).join('');
    return `<tr><td><span class="sc-value">${esc(addressText(x))}</span>${x.by ? `<span class="hint sc-sub">by ${esc(x.by)}</span>` : ''}</td><td>${x.tries}</td><td>${where}</td><td class="rc-do">${places?.length ? openBtn(places[0], 'Open setting', 'btn-primary small') : ''}${allow(p, x.host, x.port)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}
const passedHtml = (p, net, title, stopped) => (!net.passed.length ? '' : box(title, `${net.passed.map((x) => `<p><span class="sc-value">${esc(x.by || 'A program')}</span> connected to <span class="sc-value">${esc(addressText({ host: x.ip, port: x.port }))}</span> at ${esc(new Date(x.at).toLocaleTimeString())}. ${allow(p, x.ip, x.port, 'Allow this address')}</p>`).join('')}
  <p>It can't be blocked${stopped ? ', so the run was stopped' : ''}. Some data may already have been sent.</p>`, 'rc-past'));
const problemHtml = (net) => (net.problem ? `<p class="error-text">${esc(net.problem)}. It wasn't started.</p>` : '');

export function blockedHtml(p, t, root) {
  const { net, state, problem } = taskInfo(t.id), on = ['starting', 'ready', 'stopping'].includes(state);
  if (!net) return `<p class="hint pad-8">${t.onlyListed ? on ? 'It was started before it used the list. Restart it to limit what it can reach.' : 'Start it, and the addresses it is refused show here, with the setting each one comes from.' : 'It can reach any address. Choose what it may reach, and the rest is refused and listed here.'}</p><div class="spec-row">${reachButton()}</div>`;
  const n = net.refused.length, past = net.passed.length, how = { java: ['Blocked', 'assert-pass', ''], proxy: ['Blocked', 'assert-pass', ' (through the proxy)'], watched: ['Watched', 'warn-text', past ? '' : ': no connection to another address was seen'] };
  return `${problemHtml(net)}${passedHtml(p, net, `${t.name} reached an address that isn't on the list`, problem)}
    <p>${n ? `<b class="warn-text rc-sum">${count(n)} ${n === 1 ? 'was' : 'were'} refused.</b> ` : 'Nothing was refused. '}<span class="hint">${past ? '' : 'No other address was reached by the programs this could check.'}</span></p>
    ${n ? `${refusedHtml(p, root, net.refused)}<p class="hint">Allow adds the address to the list for the next run. The program sees a refused connection, as if the service were down.</p>` : ''}
    ${net.programs.length ? box('Programs in this run', `${net.programs.map((x) => { const [word, cls, more] = how[x.how]; return `<div class="rc-program"><b class="${cls}">${word}</b><span>${esc(x.name)}${more}</span></div>`; }).join('')}<p class="hint">The watch looks about once a second, so it can miss a very short connection.</p>`) : ''}`;
}
// The steps of a pipeline's run that were refused something, or got past. rootOf(step): the folder where settings are looked up
export function runNetHtml(p, r, rootOf) {
  const all = r.steps.filter((s) => s.net);
  return all.map((s) => `${problemHtml(s.net)}${passedHtml(p, s.net, `${s.name} reached an address that isn't on the list`, s.state === 'failed')}`).join('')
    + all.filter((s) => s.net.refused.length).map((s) => box(`Refused in ${s.name}`, refusedHtml(p, rootOf(s), s.net.refused))).join('');
}
