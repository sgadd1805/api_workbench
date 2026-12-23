// Bruno's script API (bru, req, res, test, expect) for scripts imported from a Bruno collection, on top of the
// sandbox's own request / response / variables (script-worker.js) and Postman's test and expect, which are the same
// (postman-api.js). As there, no network and no library loading: what's missing throws an error that names it, and
// the import lists the scripts that use it (bruno.js UNSUPPORTED_IN_SCRIPTS).
// Every kind of Bruno variable is the project's active environment here, so values are text in the next script.
//
// Turned into source text like workerMain, so it must not use anything outside its own body.
// host: { request, response?, vars: { get, set, all }, name, setNext(name), test, expect } → the script's globals
export function brunoApi({ request, response, vars, name, setNext, test, expect }) {
  const unsupported = (what) => { throw new Error(`${what} isn't supported in API Workbench scripts`); };
  const strict = (label, target) => new Proxy(target, {
    get: (o, k) => (k in o || typeof k === 'symbol' || k === 'then' || k === 'toJSON' ? o[k] : unsupported(`${label}.${k}`)),
  });
  const parsed = (text) => { try { return JSON.parse(text); } catch { return text; } };
  const asText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  // a.b[0].c or a.b.0.c in an object
  const at = (value, path) => String(path).replace(/\[["']?([^\]"']+)["']?\]/g, '.$1').split('.').filter(Boolean).reduce((v, k) => v?.[k], value);

  // ---- variables. Values set in this script keep their type until it ends.
  const own = new Map();
  const get = (k) => (own.has(k) ? own.get(k) : vars.get(k));
  const set = (k, v) => { if (!/^[\w.-]+$/.test(k)) throw new Error(`Variable name "${k}" may only have letters, digits, "_", "-" and "."`); own.set(k, v); vars.set(k, asText(v)); };
  const has = (k) => get(k) !== undefined && get(k) !== '';
  const remove = (k) => { if (vars.get(k) !== undefined) { own.delete(k); vars.set(k, ''); } };
  const interpolate = (v) => {
    if (v && typeof v === 'object') return parsed(interpolate(JSON.stringify(v)));
    return typeof v === 'string' ? v.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, k) => (get(k) === undefined ? m : asText(get(k)))) : v;
  };
  const bru = strict('bru', {
    getVar: get, setVar: set, hasVar: has, deleteVar: remove, getAllVars: () => vars.all(),
    getEnvVar: get, setEnvVar: set, hasEnvVar: has, deleteEnvVar: remove, getAllEnvVars: () => vars.all(),
    getGlobalEnvVar: get, setGlobalEnvVar: set, getCollectionVar: get, hasCollectionVar: has, getFolderVar: get, getRequestVar: get, getSecretVar: get,
    getProcessEnv: (k) => vars.get(`process.env.${k}`),
    interpolate, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    setNextRequest: setNext, runner: strict('bru.runner', { setNextRequest: setNext, stopExecution: () => setNext(null) }),
  });

  // ---- request
  const headerName = (headers, k) => Object.keys(headers || {}).find((x) => x.toLowerCase() === String(k).toLowerCase());
  const setHeader = (k, v) => { request.headers ||= {}; const old = headerName(request.headers, k); if (old) delete request.headers[old]; request.headers[k] = asText(v); };
  const deleteHeader = (k) => { const old = headerName(request.headers, k); if (old) delete request.headers[old]; };
  const url = () => /^(?:\w+:\/\/)?([^/?#]*)([^?#]*)(?:\?([^#]*))?/.exec(request.url) || [];
  const req = strict('req', {
    get url() { return request.url; }, get method() { return request.method; }, get headers() { return (request.headers ||= {}); }, get body() { return parsed(request.body); }, get name() { return name || ''; },
    getUrl: () => request.url, setUrl: (v) => { request.url = String(v); }, getHost: () => url()[1] || '', getPath: () => url()[2] || '/', getQueryString: () => url()[3] || '',
    getMethod: () => request.method, setMethod: (v) => { request.method = String(v).toUpperCase(); }, getName: () => name || '',
    getHeader: (k) => request.headers?.[headerName(request.headers, k)], getHeaders: () => ({ ...request.headers }),
    setHeader, setHeaders: (all) => { for (const [k, v] of Object.entries(all)) setHeader(k, v); }, deleteHeader, deleteHeaders: (list) => list.forEach(deleteHeader),
    getBody: (options) => (options?.raw ? request.body : parsed(request.body)), setBody: (v) => { request.body = asText(v); },
  });

  // ---- response: also a function, res('data.items[0].id')
  let res;
  if (response) {
    const body = parsed(response.body ?? ''), headers = response.headers || {};
    const members = {
      status: response.status, statusText: response.statusText || '', headers, body, responseTime: response.time, url: request.url,
      getStatus: () => response.status, getStatusText: () => response.statusText || '', getHeader: (k) => headers[headerName(headers, k)], getHeaders: () => ({ ...headers }),
      getBody: (options) => (options?.raw ? response.body : body), getResponseTime: () => response.time, getUrl: () => request.url,
      getSize: () => { const size = new TextEncoder().encode(response.body ?? '').length, head = JSON.stringify(headers).length; return { header: head, body: size, total: head + size }; },
    };
    res = new Proxy((path) => at(body, path), { get: (_f, k) => (Object.hasOwn(members, k) ? members[k] : typeof k === 'symbol' || k === 'then' || k === 'toJSON' ? undefined : unsupported(`res.${k}`)) });
  }
  return { bru, req, res, test, expect, require: (what) => (what === 'chai' ? { expect } : unsupported(`require('${what}')`)) };
}
