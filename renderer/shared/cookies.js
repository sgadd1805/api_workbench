// Cookies kept separate per site, as browsers do (RFC 6265). A jar is a list of
//   { id: 'name;domain;path', name, value, domain, hostOnly, path, secure, expires: ms | null, typed? }
// hostOnly: only for that exact host (no Domain attribute); otherwise its subdomains get it too. Ports don't separate
// cookies. typed: entered by hand or carried over from before cookies had a site, so its domain and path are a guess: a
// server setting a cookie of that name for the site replaces it. Jars are never changed in place: each function returns
// a new one. Used by the page (renderer/app/cookies.js, http.js) and, for redirects, by main/http.js.

const isIp = (host) => host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host);
const isLocal = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d+){3}$/.test(host);

// url → { host, path, secure } or null. Like browsers, this computer counts as secure without TLS.
function siteOf(url) {
  let u; try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  return host ? { host, path: u.pathname || '/', secure: /^(https|wss|grpcs):$/.test(u.protocol) || isLocal(host) } : null;
}

// Domains anyone can register under ('com', 'co.uk'), which no site may set cookies for. Not the full Public Suffix List:
// single labels, and the usual second levels of country domains.
const isPublicSuffix = (domain) => !domain.includes('.') || /^(ac|co|com|edu|gob|gov|go|gouv|ne|net|nom|or|org)\.[a-z]{2}$/.test(domain);

const covers = (domain, host) => host === domain || (!isIp(host) && host.endsWith('.' + domain));
const goesTo = (c, host) => (c.hostOnly ? c.domain === host : covers(c.domain, host));
const inPath = (path, wanted) => wanted === path || (wanted.startsWith(path) && (path.endsWith('/') || wanted[path.length] === '/'));
const live = (now) => (c) => c.expires == null || c.expires > now;
const withId = (c) => ({ id: `${c.name};${c.domain};${c.path}`, ...c });

// One Set-Cookie line from `site` → { cookie } | { name, error } | null (no name=value in it)
function parse(line, site, now) {
  const [pair, ...rest] = String(line).split(';');
  const eq = pair.indexOf('='), name = pair.slice(0, eq).trim();
  if (eq < 0 || !name) return null;
  const attrs = {};
  for (const a of rest) { const i = a.indexOf('='); attrs[(i < 0 ? a : a.slice(0, i)).trim().toLowerCase()] = i < 0 ? '' : a.slice(i + 1).trim(); }
  let domain = (attrs.domain || '').replace(/^\./, '').toLowerCase();
  if (domain && !covers(domain, site.host)) return { name, error: `it is for ${domain}, which ${site.host} can't set cookies for` };
  if (domain && domain !== site.host && isPublicSuffix(domain)) return { name, error: `it is for every site under ${domain}` };
  const hostOnly = !domain || isIp(site.host) || isPublicSuffix(domain);
  const secure = 'secure' in attrs;
  if (secure && !site.secure) return { name, error: 'it is marked Secure but came over an unencrypted connection' };
  const path = attrs.path?.startsWith('/') ? attrs.path : site.path.slice(0, site.path.lastIndexOf('/')) || '/';
  let expires = null;
  if (/^-?\d+$/.test(attrs['max-age'] ?? '')) expires = Number(attrs['max-age']) <= 0 ? 0 : now + Number(attrs['max-age']) * 1000;
  else if (attrs.expires) { const at = Date.parse(attrs.expires); if (!Number.isNaN(at)) expires = at; }
  return { cookie: withId({ name, value: pair.slice(eq + 1).trim(), domain: domain || site.host, hostOnly, path, secure, expires }) };
}

// The jar with these cookies added or replaced; expired ones are dropped.
export function putCookies(jar, cookies, now = Date.now()) {
  let out = [...(jar || [])];
  for (const c of cookies.map(withId)) {
    if (!c.typed) out = out.filter((x) => !(x.typed && x.id !== c.id && x.name === c.name && goesTo(c, x.domain)));
    const at = out.findIndex((x) => x.id === c.id);
    if (at >= 0) out[at] = c; else out.push(c);
  }
  return out.filter(live(now));
}

// A response's Set-Cookie lines. → { jar, rejected: [{ name, error }] }
export function storeSetCookies(jar, url, lines, now = Date.now()) {
  const site = siteOf(url);
  const parsed = site ? lines.map((l) => parse(l, site, now)).filter(Boolean) : [];
  return { jar: putCookies(jar, parsed.flatMap((x) => x.cookie || []), now), rejected: parsed.filter((x) => x.error) };
}

// The Cookie header for a request to url ('' = none), the most specific path first.
export function cookieHeader(jar, url, now = Date.now()) {
  const site = jar?.length ? siteOf(url) : null;
  if (!site) return '';
  return jar.filter((c) => goesTo(c, site.host) && inPath(c.path, site.path) && (!c.secure || site.secure) && live(now)(c))
    .sort((a, b) => b.path.length - a.path.length).map((c) => `${c.name}=${c.value}`).join('; ');
}

// 'a=1; b=2' for a site typed as a host ('.example.com' = its subdomains too) or a URL. → [cookie]; null: not a site
export function typedCookies(site, text) {
  const s = String(site).trim(), wide = s.startsWith('.');
  const host = siteOf(/^[a-z][\w+.-]*:\/\//i.test(s) ? s : `http://${s.replace(/^\./, '')}`)?.host;
  if (!host || /[{}\s%*]/.test(host)) return null;
  return String(text || '').split(/;\s*/).map((c) => c.trim()).filter(Boolean).map((c) => {
    const eq = c.indexOf('=');
    return withId({ name: eq < 0 ? c : c.slice(0, eq).trim(), value: eq < 0 ? '' : c.slice(eq + 1).trim(), domain: host, hostOnly: !wide || isIp(host), path: '/', secure: false, expires: null, typed: true });
  });
}
