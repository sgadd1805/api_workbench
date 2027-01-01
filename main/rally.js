'use strict';
// Rally (Broadcom), through its web services API: iterations, stories, defects, tasks and discussions. It only reads (every call is a
// GET), so a read-only API key is enough. The server and its key are in main/connections.js.
const { cleanUrl, get } = require('./connections');

const API = '/slm/webservice/v2.0', PER = 200, MOST_PAGES = 5, HOME = 'https://rally1.rallydev.com';
const TYPES = { story: 'hierarchicalrequirement', defect: 'defect', task: 'task' };
const PREFIX = { US: 'story', DE: 'defect', TA: 'task' };
const DETAIL = { story: 'userstory', defect: 'defect', task: 'task' };
const SHORT = 'FormattedID,Name,ObjectID,ScheduleState,State,PlanEstimate,Estimate,ToDo,Owner,DisplayName,Blocked,WorkProduct,LastUpdateDate';
const LONG = `${SHORT},Description,Notes,AcceptanceCriteria,c_AcceptanceCriteria,Iteration,Release,Project,PortfolioItem,Parent,Requirement,BlockedReason,Priority,Severity,Resolution,Actuals,Tags,CreationDate`;

// What the page can't show as a value (the ticket's tasks, defects and discussion have their own sections), and what it shows already.
const NO_VALUE = new Set(['COLLECTION', 'BINARY_DATA', 'RAW', 'MAP']), SHOWN = new Set(['ObjectID', 'FormattedID', 'Name', 'Description', 'Notes', 'AcceptanceCriteria', 'c_AcceptanceCriteria', 'ScheduleState', 'State', 'PlanEstimate', 'Owner', 'Blocked', 'BlockedReason', 'Iteration', 'Release', 'Project', 'Priority', 'Severity']);
const FIELD = /^[A-Za-z]\w{0,99}$/;

const oid = (n) => { if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Bad number'); return n; };
const ticket = (id) => { const s = String(id || '').toUpperCase(); if (!/^[A-Z]{1,5}\d{1,12}$/.test(s)) throw new Error(`${s.slice(0, 40) || 'This'} is not a ticket ID`); return s; };
// Rally's queries: every condition in brackets, and always two by two.
const is = (field, value, op = '=') => `(${field} ${op} ${typeof value === 'number' || value === null ? value : `"${String(value).replace(/[\\"]/g, '\\$&')}"`})`;
const join = (word) => (...list) => list.filter(Boolean).reduce((a, b) => (a ? `(${a} ${word} ${b})` : b), '');
const all = join('AND'), any = join('OR');

const idOfRef = (ref) => Number(/\/(\d+)(?:\?.*)?$/.exec(ref?._ref || '')?.[1]) || ref?.ObjectID || 0;
const nameOf = (x) => x?.DisplayName || x?.Name || x?._refObjectName || '';
const kindOf = (x) => { const t = String(x?._type || '').toLowerCase(); return Object.keys(TYPES).find((k) => TYPES[k] === t) || 'other'; };
const link = (x) => x && { id: x.FormattedID || '', name: nameOf(x) };
// A field of any kind as one value: text, a number, true or false, null when it's empty.
function plainValue(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v._tagsNameArray)) return v._tagsNameArray.map(nameOf).filter(Boolean).join(', ') || null;
  if ('LinkID' in v) return v.DisplayString || v.LinkID || null; // a web link field
  if ('Count' in v) return v.Count ? String(v.Count) : null;
  return [v.FormattedID, nameOf(v)].filter(Boolean).join(' ') || null;
}
function itemOf(x) {
  const kind = kindOf(x);
  return { oid: x.ObjectID, id: x.FormattedID, kind, type: x._type || '', name: x.Name || '', state: x.ScheduleState || (typeof x.State === 'string' ? x.State : nameOf(x.State)) || '', defectState: kind === 'defect' ? x.State || '' : '', owner: nameOf(x.Owner), ownerId: idOfRef(x.Owner), points: x.PlanEstimate ?? null,
    hours: x.Estimate ?? null, left: x.ToDo ?? null, blocked: !!x.Blocked, parent: kind === 'task' ? link(x.WorkProduct) : null, updated: x.LastUpdateDate || '' };
}
const spanOf = (t) => t && { id: t.ObjectID, name: t.Name, start: t.StartDate, end: t.EndDate };

const WHY = { 401: 'Rally does not accept the API key: it may have been removed or have expired', 403: 'The API key is not allowed to see this', 404: 'Not found', 429: 'Rally asks to wait a moment: too many questions in a short time' };

function createRally({ store }) {
  async function ask(c, path, q = {}) {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString();
    const r = await get(c, `${c.url}${API}${path}${params ? `?${params}` : ''}`, { headers: c.token ? { zsessionid: c.token } : {}, timeout: 60_000 });
    if (r.status < 200 || r.status > 299) throw Object.assign(new Error(WHY[r.status] || `Rally answered ${r.status}`), { status: r.status });
    let j; try { j = JSON.parse(r.body.toString('utf8')); } catch { throw new Error('This is not Rally\'s answer: is the address right, or is there a sign-in page in between?'); }
    const said = (j.QueryResult || j.OperationResult || Object.values(j)[0])?.Errors; // problems come with a 200
    if (said?.length) throw new Error(`Rally: ${said.map(String).join('. ').slice(0, 400)}`);
    return j;
  }
  // → { list, more }
  async function find(c, type, q, { most = PER * MOST_PAGES } = {}) {
    const list = []; let total = 0;
    do {
      const r = (await ask(c, `/${type}`, { pagesize: Math.min(PER, most), start: list.length + 1, ...q })).QueryResult;
      if (!r || !Array.isArray(r.Results)) throw new Error('Rally answered something unexpected');
      total = r.TotalResultCount || 0; list.push(...r.Results);
      if (!r.Results.length) break;
    } while (list.length < Math.min(total, most));
    return { list, more: total > list.length };
  }
  const people = new Map(); // connection → who the key belongs to
  async function me(c) {
    const key = `${c.id} ${c.token}`;
    if (!people.has(key)) {
      const u = (await ask(c, '/user', { fetch: 'ObjectID,DisplayName,UserName,UserProfile,DefaultProject,DefaultWorkspace' })).User;
      if (!u?.ObjectID) throw new Error('Rally does not say whose key this is');
      const p = u.UserProfile || {};
      people.set(key, { id: u.ObjectID, name: u.DisplayName || u.UserName || '', team: p.DefaultProject ? { id: idOfRef(p.DefaultProject), name: nameOf(p.DefaultProject) } : null, workspace: p.DefaultWorkspace ? { id: idOfRef(p.DefaultWorkspace), name: nameOf(p.DefaultWorkspace) } : null });
    }
    return people.get(key);
  }
  // Where to look: a workspace, and in it a team with the teams below it.
  const scope = ({ workspace, team }) => ({ workspace: `/workspace/${oid(workspace)}`, ...(team ? { project: `/project/${oid(team)}`, projectScopeUp: 'false', projectScopeDown: 'true' } : {}) });
  const during = (it) => (it ? all(is('Iteration.Name', it.name), is('Iteration.StartDate', it.start), is('Iteration.EndDate', it.end)) : ''); // every team has its own of the same name and dates

  const ops = {
    servers: async () => ({ servers: await store.list('rally') }),
    // Checks the address and the key before keeping them. There is one Rally.
    async connect({ url, token = '', caFile = '', proxy = '' }) {
      const clean = cleanUrl(String(url || '') || HOME).replace(/\/slm(\/.*)?$/, ''), had = (await store.list('rally'))[0], old = had && await store.find(had.id).catch(() => null);
      const c = { url: clean, caFile: String(caFile), proxy: String(proxy), token: String(token).trim() || (old?.url === clean ? old.token : '') };
      if (!c.token) throw new Error('An API key is needed');
      const user = await me({ ...c, id: 'new' });
      return { server: await store.put({ ...c, id: had?.id, kind: 'rally', user: user.name }), user };
    },
    async keep({ id, url, caFile, proxy }) { return { server: await store.keep({ id: id || '', kind: 'rally', url: url || '', caFile, proxy }) }; }, // from a setup file, without contacting it
    async disconnect({ id }) { await store.remove(id); return {}; },

    async start({ c }) {
      const user = await me(c), sub = (await ask(c, '/subscription', { fetch: 'ObjectID,Name' })).Subscription;
      const { list } = await find(c, `subscription/${oid(sub.ObjectID)}/workspaces`, { fetch: 'ObjectID,Name,State' });
      return { user, workspaces: list.filter((w) => w.State !== 'Closed').map((w) => ({ id: w.ObjectID, name: w.Name })) };
    },
    async teams({ c, workspace }) { const r = await find(c, 'project', { ...scope({ workspace }), fetch: 'ObjectID,Name', query: is('State', 'Open'), order: 'Name' }); return { teams: r.list.map((p) => ({ id: p.ObjectID, name: p.Name })), more: r.more }; },
    async iterations({ c, workspace, team }) {
      const r = await find(c, 'iteration', { ...scope({ workspace, team: oid(team) }), projectScopeDown: 'false', fetch: 'ObjectID,Name,StartDate,EndDate', order: 'StartDate DESC' }, { most: 100 });
      return { iterations: r.list.map(spanOf) };
    },
    // Stories, defects and tasks. mine: assigned to me, and then also stories that only have a task of mine. Without an iteration: what isn't accepted yet.
    async items({ c, workspace, team, iteration = null, mine = true }) {
      const owner = mine ? is('Owner.ObjectID', (await me(c)).id) : '', where = { ...scope({ workspace, team }), fetch: SHORT };
      const q = (extra) => all(during(iteration), owner, extra), open = iteration ? '' : is('ScheduleState', 'Accepted', '<');
      const [stories, defects, tasks] = await Promise.all([
        find(c, TYPES.story, { ...where, query: q(open), order: 'Rank' }), find(c, TYPES.defect, { ...where, query: q(open), order: 'Rank' }),
        mine ? find(c, TYPES.task, { ...where, query: q(iteration ? '' : is('State', 'Completed', '!=')), order: 'Rank' }) : { list: [], more: false }]);
      return { stories: stories.list.map(itemOf), defects: defects.list.map(itemOf), tasks: tasks.list.map(itemOf), more: stories.more || defects.more || tasks.more };
    },
    // The tickets there are among some IDs, for the to-do list.
    async titles({ c, workspace, ids }) {
      const by = new Map(); for (const id of (Array.isArray(ids) ? ids : []).slice(0, 200).map(ticket)) { const t = TYPES[PREFIX[/^[A-Z]+/.exec(id)[0]]] || 'artifact'; by.set(t, [...(by.get(t) || []), id]); }
      const asks = [...by].flatMap(([type, list]) => Array.from({ length: Math.ceil(list.length / 20) }, (_, i) => [type, list.slice(i * 20, i * 20 + 20)]));
      const found = await Promise.all(asks.map(([type, some]) => find(c, type, { ...scope({ workspace }), fetch: SHORT, query: any(...some.map((id) => is('FormattedID', id))) })));
      const wanted = new Set([...by.values()].flat());
      return { items: found.flatMap((r) => r.list).filter((x) => wanted.has(x.FormattedID)).map(itemOf) };
    },
    // The other fields stories and defects have in this workspace, the custom ones too → [{ id, name, kind: Rally's AttributeType, custom, on: ['story', 'defect'] }]
    async fields({ c, workspace }) {
      const by = new Map(), where = scope({ workspace });
      await Promise.all([['story', 'HierarchicalRequirement'], ['defect', 'Defect']].map(async ([kind, path]) => {
        const def = (await find(c, 'typedefinition', { ...where, fetch: 'ObjectID,TypePath,Attributes', query: is('TypePath', path) }, { most: 20 })).list.find((x) => x.TypePath === path);
        const at = /\/typedefinition\/(-?\d+)\/attributes$/i.exec(def?.Attributes?._ref || '')?.[1]; if (!at) throw new Error('Rally does not say which fields there are'); // Rally's own types have numbers below zero
        for (const a of (await find(c, `typedefinition/${at}/Attributes`, { fetch: 'ElementName,Name,AttributeType,Custom,Hidden' })).list) {
          const id = String(a.ElementName || ''), many = a.AttributeType === 'COLLECTION' && (a.Custom || id === 'Tags');
          if (a.Hidden || SHOWN.has(id) || !FIELD.test(id) || (NO_VALUE.has(a.AttributeType) && !many)) continue;
          if (by.has(id)) by.get(id).on.push(kind); else by.set(id, { id, name: a.Name || id, kind: a.AttributeType || '', custom: !!a.Custom, on: [kind] });
        }
      }));
      return { fields: [...by.values()].map((f) => ({ ...f, on: ['story', 'defect'].filter((k) => f.on.includes(k)) })).sort((a, b) => b.custom - a.custom || a.name.localeCompare(b.name)) };
    },
    // extra: more fields to read, by Rally's names for them → item.extra, without those this kind of ticket doesn't have
    async item({ c, workspace, id, extra }) {
      const more = (Array.isArray(extra) ? extra : []).filter((f) => FIELD.test(f)).slice(0, 40);
      const want = ticket(id), where = { ...scope({ workspace }), fetch: [...new Set([...LONG.split(','), ...more])].join(','), query: is('FormattedID', want) };
      // Rally may look at the number alone, so what comes back is checked. Teams can change the letters: then any kind is searched.
      const look = async (type) => (await find(c, type, where, { most: 20 })).list.find((x) => x.FormattedID === want);
      const usual = TYPES[PREFIX[/^[A-Z]+/.exec(want)[0]]], x = (usual && await look(usual)) || await look('artifact');
      if (!x) throw Object.assign(new Error(`${want} is not in this workspace, or you may not see it`), { status: 404 });
      const item = itemOf(x), some = { ...scope({ workspace }), fetch: SHORT }, none = { list: [] };
      const [tasks, defects, talk] = await Promise.all([
        item.kind === 'story' || item.kind === 'defect' ? find(c, TYPES.task, { ...some, query: is('WorkProduct.ObjectID', item.oid), order: 'TaskIndex' }) : none,
        item.kind === 'story' ? find(c, TYPES.defect, { ...some, query: is('Requirement.ObjectID', item.oid) }) : none,
        find(c, 'conversationpost', { ...scope({ workspace }), fetch: 'Text,User,DisplayName,CreationDate', query: is('Artifact.ObjectID', item.oid), order: 'CreationDate' }).then((r) => r, (err) => ({ list: [], error: err.message }))]);
      return { item: { ...item, url: `${c.url}/#/detail/${DETAIL[item.kind] || item.type.toLowerCase()}/${item.oid}`, text: x.Description || '', criteria: x.AcceptanceCriteria || x.c_AcceptanceCriteria || '', notes: x.Notes || '',
        iteration: x.Iteration ? { name: nameOf(x.Iteration), start: x.Iteration.StartDate || '', end: x.Iteration.EndDate || '' } : null, release: nameOf(x.Release), team: nameOf(x.Project), partOf: link(x.PortfolioItem || x.Parent || x.Requirement || x.WorkProduct), blockedWhy: x.BlockedReason || '',
        priority: x.Priority || '', severity: x.Severity || '', resolution: x.Resolution || '', created: x.CreationDate || '', extra: Object.fromEntries(more.filter((f) => x[f] !== undefined).map((f) => [f, plainValue(x[f])])),
        tasks: tasks.list.map(itemOf), defects: defects.list.map(itemOf), talk: talk.list.map((p) => ({ who: nameOf(p.User) || 'Someone', at: p.CreationDate, text: p.Text || '' })), talkError: talk.error || '' } };
    },
  };
  const FREE = new Set(['servers', 'connect', 'keep', 'disconnect']);
  return async (op, args = {}) => {
    if (!Object.hasOwn(ops, op)) throw new Error(`Unknown operation ${op}`);
    return ops[op](FREE.has(op) ? args : { ...args, c: await store.find(args.server) });
  };
}

function register(ipcMain) {
  let ask = null;
  ipcMain.handle('rally', async (_e, { op, ...args } = {}) => {
    try { ask ||= createRally({ store: require('./connections').connections() }); return { ok: true, ...await ask(op, args) }; } catch (err) { return { ok: false, error: err.message, status: err.status || 0 }; }
  });
}

module.exports = { createRally, register };
