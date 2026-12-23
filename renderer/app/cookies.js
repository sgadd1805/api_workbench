// A project's cookie jar (p.cookieJar; shared/cookies.js), and the cookies saved before each had a site.
//
// Up to then a project had one string, p.cookies ('a=1; b=2'), sent to every host it called. The VS Code extension's copy
// of the app still writes it. adoptCookies() moves it into the jar when the project's requests go to a single host in the
// active environment. With several there's no telling whose they are, so they are kept but not sent until the user
// picks the site (Project → Cookies…, actions/cookies.js).
import { allRequests } from './store.js';
import { activeVars, resolve } from './vars.js';
import { cookieHeader, putCookies, storeSetCookies, typedCookies } from '../shared/cookies.js';

// The hosts the project's requests go to in the active environment (unknown {{variables}} left out).
export function projectHosts(p) {
  const vars = activeVars(p), hosts = new Set();
  for (const r of allRequests(p)) {
    const missing = new Set(), url = resolve(r.url, vars, missing);
    if (!missing.size) try { const h = new URL(url).hostname.toLowerCase(); if (h) hosts.add(h); } catch { /* not a URL yet */ }
  }
  return [...hosts].sort();
}

// → true if older cookies got their site
export function adoptCookies(p) {
  if (!p.cookies) return false;
  const hosts = projectHosts(p);
  return hosts.length === 1 && assignCookies(p, hosts[0], p.cookies);
}

// Puts 'a=1; b=2' in the jar for a site. → false if that isn't a site. The older cookies then have theirs.
export function assignCookies(p, site, text) {
  const cookies = typedCookies(site, text);
  if (!cookies) return false;
  p.cookieJar = putCookies(p.cookieJar, cookies);
  if (text === p.cookies) p.cookies = '';
  return true;
}

export const HELD_WARNING = 'Cookies saved by an earlier version weren\'t sent, because it isn\'t known which site they are for. Choose it in Project → Cookies…';

// Stores what a response set, redirects included. sets: [{ url, setCookies: [line] }] → warnings about those refused
export function keepCookies(p, sets) {
  const warnings = [];
  for (const { url, setCookies } of sets) {
    const { jar, rejected } = storeSetCookies(p.cookieJar, url, setCookies);
    p.cookieJar = jar;
    warnings.push(...rejected.map((x) => `The cookie "${x.name}" wasn't kept: ${x.error}`));
  }
  return warnings;
}

const cookieKey = (headers) => Object.keys(headers).find((k) => k.toLowerCase() === 'cookie');

// Whether a request's Cookie header (or its absence) is what the jar gives for url, rather than one set by hand.
export const fromJar = (p, headers, url) => (headers[cookieKey(headers)] ?? '') === cookieHeader(p.cookieJar, url);

// Headers built for one URL that will go to another: cookies from the jar are picked again.
export function retarget(p, headers, from, to) {
  if (from === to || !fromJar(p, headers, from)) return headers;
  const out = { ...headers }, value = cookieHeader(p.cookieJar, to);
  delete out[cookieKey(headers)];
  if (value) out.Cookie = value;
  return out;
}
