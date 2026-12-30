// A small Rally: only what main/rally.js asks for, with made-up answers in Rally's own form. calls: every request that came in.
import http from 'node:http';

export const KEY = '_made_up_key';
const DAY = 86400e3, day = (n) => new Date(Math.floor(Date.now() / DAY) * DAY + n * DAY).toISOString();

export async function startRally({ key = KEY } = {}) {
  const calls = [];
  const ref = (type, id, name) => ({ _ref: `http://x/slm/webservice/v2.0/${type}/${id}`, _refObjectName: name, _type: type });
  const dana = { ...ref('User', 7001, 'Dana Reed'), DisplayName: 'Dana Reed', ObjectID: 7001 }, tom = { ...ref('User', 7002, 'Tom Becker'), DisplayName: 'Tom Becker', ObjectID: 7002 };
  const iteration = (n) => ({ ObjectID: 6000 + n, Name: `Iteration ${n}`, StartDate: day((n - 24) * 14 - 4), EndDate: day((n - 24) * 14 + 9), _type: 'Iteration' });
  const now = iteration(24), story = (id, name, state, points, x = {}) => ({ _type: 'HierarchicalRequirement', ObjectID: 100000 + id, FormattedID: `US${id}`, Name: name, ScheduleState: state, PlanEstimate: points, Owner: dana, Blocked: false, Iteration: now, LastUpdateDate: day(0), ...x });
  const defect = (id, name, state, x = {}) => ({ _type: 'Defect', ObjectID: 200000 + id, FormattedID: `DE${id}`, Name: name, ScheduleState: state, State: 'Open', Priority: 'High Attention', Severity: 'Major Problem', PlanEstimate: 1, Owner: dana, Iteration: now, ...x });
  const stories = [
    story(1042, 'Refund reasons on orders', 'In-Progress', 5, { Description: '<div onclick="alert(1)">As a <b>support agent</b>, I want to record why an order was refunded, so that we can see which products cause the most returns.</div><script>alert(1)</script>', AcceptanceCriteria: '<ul><li>A refund needs a reason: <code>damaged</code>, <code>late</code> or <code>other</code></li><li><code>other</code> also needs a note</li><li>Refunds made before this keep working without a reason</li></ul>',
      c_ReviewNotes: '<b>Ask support</b> to try it<script>x</script>', c_TargetDate: day(9), c_NeedsTraining: true, c_Channels: { Count: 2, _tagsNameArray: [{ Name: 'Web' }, { Name: 'Phone' }] }, c_Contact: tom, c_RiskScore: null, c_Mockup: { LinkID: '77', DisplayString: 'Refund dialog' }, Release: { Name: '1.1' }, Project: { Name: 'Orders team' }, PortfolioItem: { FormattedID: 'F88', Name: 'Easier refunds' } }),
    story(1038, 'Page through long order lists', 'Completed', 3), story(1051, 'Email when an order "ships"', 'Defined', 2, { Owner: tom, Blocked: true, BlockedReason: 'Waits for the mail server' }), story(1060, 'Later work', 'Defined', 8, { Iteration: iteration(25) })];
  const defects = [defect(207, 'Total is wrong after a partial refund', 'Defined', { Requirement: stories[0] }), defect(211, 'Login times out on slow networks', 'In-Progress')];
  const task = (id, name, state, hours, left, x = {}) => ({ _type: 'Task', ObjectID: 300000 + id, FormattedID: `TA${id}`, Name: name, State: state, Estimate: hours, ToDo: left, Owner: dana, WorkProduct: stories[0], Iteration: now, ...x });
  const tasks = [task(3101, 'Add reason to the API', 'Completed', 4, 0), task(3102, 'Validate the reason', 'In-Progress', 3, 2), task(3103, 'Update the docs', 'Defined', 3, 3, { Owner: tom }), task(3104, 'Mail template', 'Defined', 2, 2, { WorkProduct: stories[2] })];
  const posts = [{ _type: 'ConversationPost', Text: 'Can we show the reason in the order list too?', User: tom, CreationDate: day(-1), Artifact: stories[0] }, { _type: 'ConversationPost', Text: 'That fits better in US1051. <a href="/#/detail/userstory/101051">I\'ll note it there</a>.', User: dana, CreationDate: day(0), Artifact: stories[0] }];
  const all = { hierarchicalrequirement: stories, defect: defects, task: tasks, conversationpost: posts, artifact: [...stories, ...defects, ...tasks, { _type: 'PortfolioItem/Feature', ObjectID: 88, FormattedID: 'F88', Name: 'Easier refunds', State: { Name: 'Developing' }, Owner: tom, Description: '' }],
    iteration: Array.from({ length: 30 }, (_, i) => iteration(26 - i)), project: Array.from({ length: 250 }, (_, i) => ({ ObjectID: 5001 + i, Name: i ? `Team ${i}` : 'Orders team', State: 'Open' })), 'subscription/1/workspaces': [{ ObjectID: 4001, Name: 'Shop', State: 'Open' }, { ObjectID: 4002, Name: 'Old', State: 'Closed' }] };

  // The fields of a type: Rally's own ones, and made-up custom ones
  const attribute = (ElementName, Name, AttributeType, x = {}) => ({ _type: 'AttributeDefinition', ElementName, Name, AttributeType, Custom: ElementName.startsWith('c_'), Hidden: false, ...x });
  const common = [attribute('Name', 'Name', 'STRING'), attribute('Owner', 'Owner', 'OBJECT'), attribute('Tags', 'Tags', 'COLLECTION'), attribute('Tasks', 'Tasks', 'COLLECTION'), attribute('CreationDate', 'Creation Date', 'DATE'), attribute('VersionId', 'VersionId', 'STRING', { Hidden: true }), attribute('c_Contact', 'Contact', 'OBJECT')];
  const type = (n, TypePath, own) => { all[`typedefinition/${n}/Attributes`] = [...common, ...own]; return { _type: 'TypeDefinition', TypePath, Attributes: { _ref: `http://x/slm/webservice/v2.0/TypeDefinition/${n}/Attributes`, Count: common.length + own.length } }; };
  all.typedefinition = [type(-51001, 'HierarchicalRequirement', [attribute('c_ReviewNotes', 'Review notes', 'TEXT'), attribute('c_TargetDate', 'Target date', 'DATE'), attribute('c_NeedsTraining', 'Needs training', 'BOOLEAN'), attribute('c_Channels', 'Channels', 'COLLECTION'), attribute('c_RiskScore', 'Risk score', 'INTEGER'), attribute('c_Mockup', 'Mockup', 'WEB_LINK'), ...Array.from({ length: 210 }, (_, i) => attribute(`Extra${i}`, `Extra ${i}`, 'STRING', { Hidden: true }))]),
    type(-51002, 'Defect', [attribute('Resolution', 'Resolution', 'STATE'), attribute('c_FoundBy', 'Found by', 'STRING')])];

  // Rally's query language, as far as it is used: ((A = "x") AND (B < "y")), strictly two by two.
  function parse(text) {
    let i = 0; const bad = () => { throw new Error(`Could not parse: Cannot parse expression "${text}" as a query`); };
    const expr = () => {
      if (text[i++] !== '(') bad();
      if (text[i] === '(') { const a = expr(), w = /^ (AND|OR) /.exec(text.slice(i)); if (!w) bad(); i += w[0].length; const b = expr(); if (text[i++] !== ')') bad(); return w[1] === 'AND' ? (x) => a(x) && b(x) : (x) => a(x) || b(x); }
      const m = /^([\w.]+) (=|!=|<|>) (?:"((?:\\.|[^"\\])*)"|(\w+))\)/.exec(text.slice(i)); if (!m) bad(); i += m[0].length;
      const want = m[3] == null ? m[4] : m[3].replace(/\\(.)/g, '$1'), ORDER = ['Defined', 'In-Progress', 'Completed', 'Accepted'];
      return (x) => { const v = String(m[1].split('.').reduce((o, k) => o?.[k], x) ?? null); if (m[1] === 'FormattedID') return v.replace(/\D/g, '') === want.replace(/\D/g, ''); return m[2] === '=' ? v === want : m[2] === '!=' ? v !== want : m[2] === '<' ? ORDER.indexOf(v) < ORDER.indexOf(want) : ORDER.indexOf(v) > ORDER.indexOf(want); };
    };
    const f = expr(); if (i !== text.length) bad(); return f;
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), q = url.searchParams, path = url.pathname.replace('/slm/webservice/v2.0/', '');
    calls.push({ method: req.method, path, query: Object.fromEntries(q), key: req.headers.zsessionid || '' });
    const json = (code, x) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    if (path === url.pathname) { res.end('<html>Rally</html>'); return; }
    if (req.headers.zsessionid !== key) { json(401, { OperationResult: { Errors: ['Not authorized'] } }); return; }
    if (path === 'user') return json(200, { User: { ...dana, UserProfile: { DefaultProject: ref('Project', 5001, 'Orders team'), DefaultWorkspace: ref('Workspace', 4001, 'Shop') } } });
    if (path === 'subscription') return json(200, { Subscription: { ObjectID: 1, Name: 'Shop', Errors: [] } });
    const list = all[path]; if (!list) return json(404, {});
    try {
      const found = q.get('query') ? list.filter(parse(q.get('query'))) : list, per = Number(q.get('pagesize')), start = Number(q.get('start') || 1);
      return json(200, { QueryResult: { Errors: [], Warnings: [], TotalResultCount: found.length, StartIndex: start, PageSize: per, Results: found.slice(start - 1, start - 1 + per) } });
    } catch (err) { return json(200, { QueryResult: { Errors: [err.message], Warnings: [], TotalResultCount: 0, Results: [] } }); }
  });
  await new Promise((done) => server.listen(Number(process.env.RALLY_PORT) || 0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, stories, stop: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)); } };
}
