// Postman's script API (pm.*, postman.*, tests[…], responseBody …) for scripts imported from a Postman
// collection, on top of the sandbox's own request / response / variables (script-worker.js). There is no
// network and no library loading in the sandbox: pm.sendRequest, require() and the like throw an error that
// names them, and the import lists the scripts that use them (postman.js UNSUPPORTED_IN_SCRIPTS).
// Environment, collection and global variables are all the project's active environment here.
//
// Turned into source text like workerMain, so it must not use anything outside its own body.
// host: { request, response?, vars: { get, set, all }, log, name, setNext(name) }
// → { globals: { pm, postman, console, … }, finish(): waits for async tests, tests: [{ name, ok, error? }] }
export function postmanApi(host) {
  const { request, response, vars } = host;
  const tests = [], pending = [];
  const fmt = (v) => {
    if (typeof v === 'string') return `'${v}'`;
    if (typeof v === 'function' || v instanceof RegExp || v instanceof Error) return String(v);
    try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
  };
  const unsupported = (what) => { throw new Error(`${what} isn't supported in API Workbench scripts`); };
  // Unknown members throw instead of being undefined. 'then' stays undefined, so awaiting one of these works.
  const strict = (label, members) => new Proxy(members, {
    get: (o, k) => (k in o || typeof k === 'symbol' || k === 'then' || k === 'toJSON' ? o[k] : unsupported(`${label}.${k}`)),
  });

  // ---- pm.expect: the parts of Chai's BDD style that API tests use
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : v instanceof RegExp ? 'regexp' : v instanceof Date ? 'date' : typeof v);
  const same = (a, b) => {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || typeOf(a) !== typeOf(b)) return false;
    if (a instanceof Date) return +a === +b;
    if (a instanceof RegExp) return String(a) === String(b);
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
  };
  const LINKS = new Set(['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of', 'same', 'but', 'does', 'still', 'also']);
  const FLAGS = { not: 'not', deep: 'deep', nested: 'nested', own: 'own', any: 'any', all: 'all' };
  const isEmpty = (v) => (v == null ? unsupported('.empty on null or undefined') : typeof v === 'string' || Array.isArray(v) ? v.length === 0 : (v.size ?? Object.keys(v).length) === 0);
  const STATES = { // checked by reading them: .to.be.true
    ok: ['be truthy', (v) => !!v], true: ['be true', (v) => v === true], false: ['be false', (v) => v === false],
    null: ['be null', (v) => v === null], undefined: ['be undefined', (v) => v === undefined], NaN: ['be NaN', (v) => Number.isNaN(v)],
    exist: ['exist', (v) => v != null], empty: ['be empty', isEmpty],
  };
  const pathOf = (v, path) => String(path).replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean)
    .reduce((s, k) => (s.found && s.value != null && k in Object(s.value) ? { found: true, value: s.value[k] } : { found: false }), { found: true, value: v });

  function assertion(value, flags = {}, message = '') {
    const check = (ok, text) => { if (!!ok === !!flags.not) throw new Error(`${message ? `${message}: ` : ''}expected ${fmt(value)} ${flags.not ? 'not ' : ''}to ${text}`); };
    const again = (v = value, f = flags) => assertion(v, f, message);
    const equal = (a, b) => (flags.deep ? same(a, b) : a === b);
    const say = (fn) => (...args) => { fn(...args); return again(); };
    const compare = (text, ok) => say((n) => { const v = flags.length ? value.length : value; check(ok(v, n), `${flags.length ? `have a length ${v} ` : 'be '}${text} ${fmt(n)}`); });
    const includes = say((x) => {
      if (typeof value === 'string') return check(value.includes(x), `include ${fmt(x)}`);
      if (Array.isArray(value)) return check(value.some((v) => equal(v, x)), `include ${fmt(x)}`);
      check(value && x && typeof x === 'object' && Object.keys(x).every((k) => equal(value[k], x[k])), `include ${fmt(x)}`);
    });
    const property = (name, ...expected) => {
      const hit = flags.nested ? pathOf(value, name) : { found: value != null && (flags.own ? Object.hasOwn(Object(value), name) : name in Object(value)), value: value?.[name] };
      if (expected.length) check(hit.found && equal(hit.value, expected[0]), `have property ${fmt(name)} of ${fmt(expected[0])}${hit.found ? `, got ${fmt(hit.value)}` : ''}`);
      else check(hit.found, `have property ${fmt(name)}`);
      return flags.not ? again() : again(hit.value, { ...flags, nested: false, own: false });
    };
    const keys = say((...args) => {
      const want = args.flatMap((a) => (a && typeof a === 'object' && !Array.isArray(a) ? Object.keys(a) : a)).map(String), have = Object.keys(value ?? {});
      const has = (k) => have.includes(k);
      check(flags.any ? want.some(has) : want.every(has) && (flags.contains || have.length === want.length), `${flags.contains ? 'contain' : 'have'} ${flags.any ? 'any of the ' : ''}keys ${want.join(', ')}`);
    });
    const members = say((list) => check(Array.isArray(value) && list.every((x) => value.some((v) => equal(v, x))) && (flags.contains || value.length === list.length), `have members ${fmt(list)}`));
    const throws = say((expected) => {
      let error; try { value(); } catch (e) { error = e; }
      const text = String(error?.message ?? error ?? '');
      check(error !== undefined && (expected === undefined || (typeof expected === 'string' ? text.includes(expected) : expected instanceof RegExp ? expected.test(text) : error instanceof expected)), `throw ${expected === undefined ? '' : fmt(expected)}`);
    });
    const equals = say((x) => check(equal(value, x), `${flags.deep ? 'deeply ' : ''}equal ${fmt(x)}`));
    const eql = say((x) => check(same(value, x), `deeply equal ${fmt(x)}`));
    const type = say((t) => check(typeOf(value) === String(t).toLowerCase(), `be a ${t}`));
    const above = compare('above', (v, n) => v > n), least = compare('at least', (v, n) => v >= n);
    const below = compare('below', (v, n) => v < n), most = compare('at most', (v, n) => v <= n);
    const length = say((n) => check(value?.length === n, `have a length of ${n}, got ${value?.length}`));
    const instance = say((c) => check(value instanceof c, `be an instance of ${c?.name}`));
    const methods = {
      equal: equals, equals, eq: equals, eql, eqls: eql, above, gt: above, greaterThan: above, least, gte: least, below, lt: below, lessThan: below, most, lte: most,
      within: say((lo, hi) => { const v = flags.length ? value.length : value; check(v >= lo && v <= hi, `be within ${lo}..${hi}`); }),
      property, ownProperty: (...a) => assertion(value, { ...flags, own: true }, message).property(...a), haveOwnProperty: (...a) => assertion(value, { ...flags, own: true }, message).property(...a),
      match: say((re) => check(re.test(value), `match ${re}`)), matches: say((re) => check(re.test(value), `match ${re}`)),
      string: say((s) => check(typeof value === 'string' && value.includes(s), `contain ${fmt(s)}`)),
      keys, key: keys, members, throw: throws, throws, instanceof: instance, instanceOf: instance,
      oneOf: say((list) => check(flags.contains ? list.some((x) => value.includes(x)) : list.some((x) => equal(value, x)), `be one of ${fmt(list)}`)),
      satisfy: say((fn) => check(fn(value), 'satisfy the given function')), satisfies: say((fn) => check(fn(value), 'satisfy the given function')),
      closeTo: say((n, delta) => check(Math.abs(value - n) <= delta, `be close to ${n} ± ${delta}`)),
    };
    // Both a function and a link: .an('array').that, .include.members(…), .length.above(1)
    const both = { a: [type, {}], an: [type, {}], include: [includes, { contains: true }], includes: [includes, { contains: true }], contain: [includes, { contains: true }], contains: [includes, { contains: true }], length: [length, { length: true }], lengthOf: [length, { length: true }] };
    return new Proxy({}, {
      get(_o, k) {
        if (typeof k === 'symbol' || k === 'then' || k === 'toJSON') return undefined;
        if (LINKS.has(k)) return again();
        if (Object.hasOwn(FLAGS, k)) return again(value, { ...flags, [FLAGS[k]]: true });
        if (Object.hasOwn(STATES, k)) { const [text, ok] = STATES[k]; check(ok(value), text); return again(); }
        if (Object.hasOwn(methods, k)) return methods[k];
        if (Object.hasOwn(both, k)) return new Proxy(both[k][0], { get: (_f, inner) => again(value, { ...flags, ...both[k][1] })[inner] });
        return unsupported(`pm.expect(…).${k}`);
      },
    });
  }
  const expect = Object.assign((value, message) => assertion(value, {}, message), { fail: (message) => { throw new Error(message || 'expect.fail()'); } });

  // ---- pm.test: runs at once; async ones are waited for when the script ends
  const test = (name, fn) => {
    const entry = { name: String(name), ok: true };
    const failed = (e) => { entry.ok = false; entry.error = String(e?.message ?? e); };
    tests.push(entry);
    try {
      if (fn?.length) pending.push(new Promise((resolve) => { fn((e) => { if (e) failed(e); resolve(); }); }).catch(failed)); // (done) => …
      else { const r = fn?.(); if (typeof r?.then === 'function') pending.push(Promise.resolve(r).catch(failed)); }
    } catch (e) { failed(e); }
    return pm;
  };
  test.skip = (name) => { host.log(`Skipped test: ${name}`); return pm; };

  // ---- variables
  const replaceIn = (text) => String(text).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, k) => vars.get(k) ?? m);
  const scope = (label) => strict(label, {
    get: (k) => vars.get(k), set: (k, v) => vars.set(k, v), unset: (k) => { if (vars.get(k) !== undefined) vars.set(k, ''); },
    has: (k) => vars.get(k) !== undefined, toObject: () => vars.all(), replaceIn,
  });

  // ---- request and response
  const headerList = (label, all, change) => {
    const find = (name) => Object.keys(all()).find((k) => k.toLowerCase() === String(name).toLowerCase());
    const put = (h, value) => { const { key, value: v } = typeof h === 'string' ? { key: h, value } : h; const old = find(key); if (old) delete all()[old]; all()[key] = String(v ?? ''); };
    return strict(label, {
      get: (name) => all()[find(name)], has: (name) => find(name) !== undefined, toObject: () => ({ ...all() }),
      each: (fn) => Object.entries(all()).forEach(([key, value]) => fn({ key, value })), all: () => Object.entries(all()).map(([key, value]) => ({ key, value })),
      ...(change && { add: put, upsert: put, remove: (name) => { const k = find(name); if (k) delete all()[k]; } }),
    });
  };
  const urlParts = () => /^(?:(\w+):\/\/)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(request.url) || [];
  const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
  const queryList = () => (urlParts()[4] || '').split('&').filter(Boolean).map((x) => { const i = x.indexOf('='); return { key: decode(i < 0 ? x : x.slice(0, i)), value: i < 0 ? '' : decode(x.slice(i + 1)) }; });
  const url = strict('pm.request.url', {
    toString: () => request.url, valueOf: () => request.url, getRaw: () => request.url,
    getHost: () => (urlParts()[2] || '').replace(/^[^@]*@/, '').replace(/:\d+$/, ''), getPath: () => urlParts()[3] || '/',
    getQueryString: () => urlParts()[4] || '', getPathWithQuery: () => (urlParts()[3] || '/') + (urlParts()[4] ? `?${urlParts()[4]}` : ''),
    query: strict('pm.request.url.query', { get: (k) => queryList().find((q) => q.key === k)?.value, has: (k) => queryList().some((q) => q.key === k), all: queryList, toObject: () => Object.fromEntries(queryList().map((q) => [q.key, q.value])) }),
    update: (u) => { request.url = String(u); },
    addQueryParams: (list) => {
      const add = typeof list === 'string' ? list : list.map((q) => `${encodeURIComponent(q.key)}=${encodeURIComponent(q.value ?? '')}`).join('&');
      const [base, hash] = request.url.split(/(?=#)/);
      request.url = `${base}${base.includes('?') ? '&' : '?'}${add}${hash || ''}`;
    },
  });
  const pmBody = strict('pm.request.body', {
    get raw() { return request.body || ''; }, set raw(v) { request.body = String(v); },
    toString: () => request.body || '', isEmpty: () => !request.body, update: (b) => { request.body = typeof b === 'string' ? b : String(b?.raw ?? unsupported('pm.request.body.update without raw')); },
  });
  const requestHeaders = headerList('pm.request.headers', () => (request.headers ||= {}), true);
  const pmRequest = strict('pm.request', {
    get url() { return url; }, set url(u) { request.url = String(u); },
    get method() { return request.method; }, set method(m) { request.method = String(m); },
    get body() { return pmBody; }, set body(b) { pmBody.update(b); },
    headers: requestHeaders, addHeader: requestHeaders.add, upsertHeader: requestHeaders.upsert, removeHeader: requestHeaders.remove, getHeaders: () => ({ ...request.headers }),
  });

  let pmResponse;
  if (response) {
    const text = () => response.body ?? '';
    const headers = headerList('pm.response.headers', () => response.headers || {}, false);
    const about = (flags = {}) => {
      const check = (ok, message) => { if (!!ok === !!flags.not) throw new Error(`expected response ${flags.not ? 'not ' : ''}to ${message}`); return about(); };
      const code = response.status, range = (d) => Math.floor(code / 100) === d;
      const have = {
        status: (s) => check(typeof s === 'number' ? code === s : response.statusText === s, `have status ${typeof s === 'number' ? 'code' : 'text'} ${s}, got ${code} ${response.statusText || ''}`.trim()),
        header: (k, ...v) => check(headers.has(k) && (!v.length || headers.get(k) === v[0]), `have header ${k}${v.length ? ` of ${v[0]}, got ${headers.get(k)}` : ''}`),
        body: (...b) => check(!b.length ? text() : b[0] instanceof RegExp ? b[0].test(text()) : text() === b[0], b.length ? `have body ${b[0]}` : 'have a body'),
        jsonBody: (...a) => {
          let json; try { json = JSON.parse(text()); } catch { return check(false, 'have a JSON body'); }
          if (!a.length) return check(true, 'have a JSON body');
          if (typeof a[0] === 'object') return check(same(json, a[0]), `have JSON body ${fmt(a[0])}`);
          const hit = pathOf(json, a[0]);
          return check(hit.found && (a.length < 2 || same(hit.value, a[1])), `have ${a[0]} in its JSON body${a.length > 1 ? ` as ${fmt(a[1])}` : ''}`);
        },
      };
      const is = {
        ok: () => check(range(2), `be OK, got ${code}`), success: () => check(range(2), `be a success, got ${code}`), info: () => check(range(1), `be informational, got ${code}`), redirection: () => check(range(3), `be a redirection, got ${code}`),
        clientError: () => check(range(4), `be a client error, got ${code}`), serverError: () => check(range(5), `be a server error, got ${code}`), error: () => check(range(4) || range(5), `be an error, got ${code}`),
        accepted: () => check(code === 202, `be 202, got ${code}`), badRequest: () => check(code === 400, `be 400, got ${code}`), unauthorized: () => check(code === 401, `be 401, got ${code}`),
        forbidden: () => check(code === 403, `be 403, got ${code}`), notFound: () => check(code === 404, `be 404, got ${code}`), rateLimited: () => check(code === 429, `be 429, got ${code}`),
        json: () => { let ok = true; try { JSON.parse(text()); } catch { ok = false; } return check(ok, 'be JSON'); }, withBody: () => check(text(), 'have a body'),
      };
      return new Proxy({}, {
        get(_o, k) {
          if (typeof k === 'symbol' || k === 'then' || k === 'toJSON') return undefined;
          if (k === 'not') return about({ not: true });
          if (LINKS.has(k)) return about(flags);
          if (Object.hasOwn(have, k)) return have[k];
          if (Object.hasOwn(is, k)) return is[k]();
          return unsupported(`pm.response.to….${k}`);
        },
      });
    };
    pmResponse = strict('pm.response', {
      code: response.status, status: response.statusText || '', headers, responseTime: response.time, responseSize: new TextEncoder().encode(text()).length,
      text, json: () => JSON.parse(text()), reason: () => response.statusText || '', get to() { return about(); },
    });
  }

  const setNext = (name) => host.setNext(name);
  const pm = strict('pm', {
    test, expect, request: pmRequest, response: pmResponse,
    environment: scope('pm.environment'), collectionVariables: scope('pm.collectionVariables'), globals: scope('pm.globals'), variables: scope('pm.variables'), iterationData: scope('pm.iterationData'),
    info: strict('pm.info', { requestName: host.name || '', eventName: response ? 'test' : 'prerequest' }),
    execution: strict('pm.execution', { setNextRequest: setNext }), setNextRequest: setNext,
    visualizer: { set: () => host.log("pm.visualizer: not shown, API Workbench doesn't have Postman's visualizer"), clear: () => {} },
  });

  // Insomnia's API is Postman's under another name, plus its base environment.
  const insomnia = new Proxy({}, { get: (_o, k) => (k === 'baseEnvironment' ? scope('insomnia.baseEnvironment') : pm[k]) });

  // ---- the older API
  const legacyTests = {};
  const postman = strict('postman', {
    setNextRequest: setNext, getResponseHeader: (k) => pmResponse?.headers.get(k),
    setEnvironmentVariable: vars.set, getEnvironmentVariable: vars.get, clearEnvironmentVariable: pm.environment.unset,
    setGlobalVariable: vars.set, getGlobalVariable: vars.get, clearGlobalVariable: pm.globals.unset,
  });
  const write = (...args) => host.log(...args);
  return {
    tests,
    finish: async () => {
      await Promise.all(pending);
      for (const [name, ok] of Object.entries(legacyTests)) tests.push({ name, ok: !!ok });
    },
    globals: {
      pm, insomnia, postman, tests: legacyTests, console: { log: write, info: write, warn: write, error: write, debug: write },
      require: (name) => unsupported(`require('${name}')`),
      ...(response && { responseBody: response.body ?? '', responseTime: response.time, responseHeaders: { ...response.headers }, responseCode: { code: response.status, name: response.statusText || '' } }),
    },
  };
}
