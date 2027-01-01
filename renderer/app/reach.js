// What runs may reach: one list of addresses for a project (or for what belongs to no project). Tasks and pipeline steps that use it can connect
// to those only; main/netguard.js refuses the rest, and says what it couldn't refuse. No DOM. Page: views/reach.js, actions/reach.js.
//
// Project.reach: null until it is set up, or { hosts: [{ host, port, note }], stop: end the run when a connection gets past (else only say so),
//   newOn: new tasks and pipeline steps use it }
//   host: a name, *.example.com, an IP address, or 'local' (this computer); port: '' = any
// Task.onlyListed, and Step.onlyListed of a script or tests: it uses the list
// What a run tried (task state and run step, .net): { refused: [{ host, port, tries, by }], passed: [{ ip, port, by, at }], programs, problem }

export const REACH_DEFAULTS = () => ({ hosts: [{ host: 'local', port: '', note: '' }], stop: true, newOn: true });
export const reachOf = (p) => ({ ...REACH_DEFAULTS(), ...p.reach });
export const LIMITED = ['script', 'tests']; // the steps that start programs of their own; a task step goes by its task
// What main/tasks.js is given
export const networkFor = (p, x) => { if (!x.onlyListed) return null; const { hosts, stop } = reachOf(p); return { allow: hosts.filter((h) => h.host).map(({ host, port }) => ({ host, port })), stop }; };
// For a task or step that is being made
export const limitNew = (p, x) => { if (p.reach?.newOn && 'onlyListed' in x) x.onlyListed = true; return x; };

const LOCAL = /^(local|localhost|this computer|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i;
// An address as it is typed or pasted, also a whole link → { host, port }
export function readAddress(host, port = '') {
  let h = String(host ?? '').trim(), p = String(port ?? '').trim();
  const link = /^(?:jdbc:)?([a-z][\w+.-]*):\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)(?::(\d+))?/i.exec(h);
  if (link) { h = link[2]; p ||= link[3] || { https: '443', http: '80' }[link[1].toLowerCase()] || ''; }
  const both = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(h); if (both) { h = both[1]; p ||= both[2]; }
  if (/^(any|\*)$/i.test(p)) p = '';
  return { host: LOCAL.test(h) ? 'local' : h.replace(/^\[|\]$/g, '').toLowerCase(), port: p };
}
// Why an address can't be used, or ''. As main/netguard.js rulesOf
export function addressProblem({ host, port }) {
  if (!host) return 'Enter an address';
  if (/[\s/,@]/.test(host) || (host.includes('*') && !/^\*\.[^*]+$/.test(host))) return `"${host}" isn't an address. Write a name, *.example.com or an IP address`;
  return port && !(/^\d+$/.test(port) && +port > 0 && +port < 65536) ? `"${port}" isn't a port: leave it empty for any` : '';
}
export const addressText = ({ host, port }) => `${host === 'local' ? 'This computer' : host.includes(':') ? `[${host}]` : host}${port ? `:${port}` : ''}`;
// Whether the list has exactly this address, or one that covers it
export const covers = (p, host, port) => reachOf(p).hosts.some((a) => (!a.port || +a.port === +port) && (a.host === host || (a.host === 'local' && LOCAL.test(host)) || (a.host.startsWith('*.') && host.endsWith(a.host.slice(1)))));

// What is on this computer, for the line beside it
export function localText(p) {
  const fakes = p.fakes.services.map((s) => `${s.name}${s.port ? ` (${s.port})` : ''}`), dbs = p.databases.filter((d) => LOCAL.test(d.host)).map((d) => `${d.name} (${d.port || 5432})`);
  const list = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]), parts = [...(fakes.length ? [`the fake${fakes.length > 1 ? 's' : ''} ${list(fakes)}`] : []), ...(dbs.length ? [`the database${dbs.length > 1 ? 's' : ''} ${list(dbs)}`] : [])];
  const text = parts.join(', and '); return text ? text[0].toUpperCase() + text.slice(1) : 'Fakes, local databases and your own services';
}
export const otherDatabases = (p) => p.databases.filter((d) => d.host && !LOCAL.test(d.host)).map((d) => ({ name: d.name, ...readAddress(d.host, d.port || '5432') }));

export const count = (n) => `${n} address${n === 1 ? '' : 'es'}`;
export const triedText = (net) => (net?.refused?.length ? `${count(net.refused.length)} refused` : '');
// As the command line writes it
export const triedOut = (net) => (net ? { refused: net.refused.map(addressText), gotPast: net.passed.map(({ ip, port }) => addressText({ host: ip, port })) } : {});
export const netCount = (net) => (net ? net.refused.length + net.passed.length : 0);

// The folder whose files are searched for an address: the code folder, or the program's own when that is elsewhere
export const lookIn = (p, cwd) => { const base = (p.codeFolder || '').replace(/[/\\]$/, ''); return base && (!cwd || cwd === base || cwd.startsWith(`${base}/`) || cwd.startsWith(`${base}\\`)) ? base : cwd || ''; };

// ---- where an address is set (main/netguard.js places), looked up when it is first drawn and again after a while, as files change
const KEEP = 30000, known = new Map(); // 'folder|host' → { list: [{ path, file, line, name }] or null while it is read, at }
let wanted = new Map(), redraw = () => {};
export const onPlaces = (fn) => { redraw = fn; };
export function placesOf(root, host) {
  const key = `${root}|${host}`, was = known.get(key); if (!root) return [];
  if (!was || Date.now() - was.at > KEEP) {
    known.set(key, { list: was?.list || null, at: Date.now() });
    if (!wanted.size) setTimeout(ask);
    wanted.set(root, [...(wanted.get(root) || []), host]);
  }
  return known.get(key).list;
}
async function ask() {
  const now = wanted; wanted = new Map();
  for (const [root, hosts] of now) {
    const r = await window.electronAPI.netPlaces({ root, hosts });
    for (const h of hosts) known.set(`${root}|${h}`, { list: (r.ok && r.places[h]) || [], at: Date.now() });
  }
  redraw();
}
