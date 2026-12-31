//! renderer/shared/cookies.js in Rust, as far as redirects need it: the cookies set on the way, and those to send on.
//! The page keeps the jar and saves it; the two must agree, which core/tests/parity.mjs checks.
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
pub struct Cookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub host_only: bool,
    pub path: String,
    pub secure: bool,
    pub expires: Option<f64>,
    pub typed: bool,
}

pub fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

struct Site { host: String, path: String, secure: bool }

fn is_ipv4(host: &str) -> bool {
    let parts: Vec<_> = host.split('.').collect();
    parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}
fn is_ip(host: &str) -> bool { host.starts_with('[') || is_ipv4(host) }
fn is_local(host: &str) -> bool {
    host == "localhost" || host.ends_with(".localhost") || host == "[::1]" || (is_ipv4(host) && host.starts_with("127."))
}
fn site_of(url: &Url) -> Option<Site> {
    let host = url.host_str()?.to_lowercase();
    let secure = matches!(url.scheme(), "https" | "wss" | "grpcs") || is_local(&host);
    Some(Site { path: url.path().to_string(), secure, host })
}

/// Domains anyone can register under, which no site may set cookies for. Not the full Public Suffix List.
fn is_public_suffix(domain: &str) -> bool {
    match domain.split_once('.') {
        None => true,
        Some((second, country)) => country.len() == 2 && country.bytes().all(|b| b.is_ascii_lowercase())
            && ["ac", "co", "com", "edu", "gob", "gov", "go", "gouv", "ne", "net", "nom", "or", "org"].contains(&second),
    }
}
fn covers(domain: &str, host: &str) -> bool { host == domain || (!is_ip(host) && host.ends_with(&format!(".{domain}"))) }
fn goes_to(c: &Cookie, host: &str) -> bool { if c.host_only { c.domain == host } else { covers(&c.domain, host) } }
fn in_path(path: &str, wanted: &str) -> bool {
    wanted == path || (wanted.starts_with(path) && (path.ends_with('/') || wanted.as_bytes().get(path.len()) == Some(&b'/')))
}
fn live(c: &Cookie, now: f64) -> bool { c.expires.is_none_or(|e| e > now) }

fn parse(line: &str, site: &Site, now: f64) -> Option<Cookie> {
    let mut parts = line.split(';');
    let (name, value) = parts.next()?.split_once('=')?;
    if name.trim().is_empty() { return None; }
    let (mut domain, mut path, mut max_age, mut expires_at, mut secure) = (String::new(), None, None, None, false);
    for part in parts {
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        let v = v.trim();
        match k.trim().to_lowercase().as_str() {
            "domain" => domain = v.strip_prefix('.').unwrap_or(v).to_lowercase(),
            "path" => path = Some(v),
            "max-age" => max_age = v.parse::<i64>().ok(),
            "expires" => expires_at = httpdate::parse_http_date(v).ok(),
            "secure" => secure = true,
            _ => {}
        }
    }
    if !domain.is_empty() && !covers(&domain, &site.host) { return None; }
    if !domain.is_empty() && domain != site.host && is_public_suffix(&domain) { return None; }
    if secure && !site.secure { return None; }
    let host_only = domain.is_empty() || is_ip(&site.host) || is_public_suffix(&domain);
    let path = match path {
        Some(p) if p.starts_with('/') => p.to_string(),
        _ => match site.path.rfind('/') { Some(i) if i > 0 => site.path[..i].to_string(), _ => "/".to_string() },
    };
    let expires = match (max_age, expires_at) {
        (Some(age), _) => Some(if age <= 0 { 0.0 } else { now + age as f64 * 1000.0 }),
        (None, Some(at)) => Some(at.duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)),
        _ => None,
    };
    let domain = if domain.is_empty() { site.host.clone() } else { domain };
    Some(Cookie { name: name.trim().into(), value: value.trim().into(), domain, host_only, path, secure, expires, typed: false })
}

/// The jar with a response's Set-Cookie lines taken in.
pub fn store(jar: &mut Vec<Cookie>, url: &Url, lines: &[String]) {
    let (Some(site), now) = (site_of(url), now_ms()) else { return };
    for c in lines.iter().filter_map(|l| parse(l, &site, now)) {
        let is_same = |x: &Cookie| x.name == c.name && x.domain == c.domain && x.path == c.path;
        jar.retain(|x| !(x.typed && !is_same(x) && x.name == c.name && goes_to(&c, &x.domain)));
        match jar.iter().position(is_same) { Some(i) => jar[i] = c, None => jar.push(c) }
    }
    jar.retain(|c| live(c, now));
}

/// The Cookie header for a request to url ("" = none), the most specific path first.
pub fn header(jar: &[Cookie], url: &Url) -> String {
    let (Some(site), now) = (site_of(url), now_ms()) else { return String::new() };
    let mut out: Vec<_> = jar.iter()
        .filter(|c| goes_to(c, &site.host) && in_path(&c.path, &site.path) && (!c.secure || site.secure) && live(c, now)).collect();
    out.sort_by_key(|c| std::cmp::Reverse(c.path.len()));
    out.iter().map(|c| format!("{}={}", c.name, c.value)).collect::<Vec<_>>().join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn url(s: &str) -> Url { Url::parse(s).unwrap() }

    #[test]
    fn cookies_stay_with_their_site_and_path() {
        let mut jar = vec![];
        store(&mut jar, &url("https://api.example.com/v1/login"), &[
            "a=1".into(), "b=2; Domain=example.com; Path=/".into(), "c=3; Domain=other.com".into(), "d=4; Domain=com".into(), "gone=1; Max-Age=0".into(),
        ]);
        assert_eq!(header(&jar, &url("https://api.example.com/v1/me")), "a=1; b=2");
        assert_eq!(header(&jar, &url("https://api.example.com/v10")), "b=2");
        assert_eq!(header(&jar, &url("https://www.example.com/")), "b=2");
        assert_eq!(header(&jar, &url("https://other.com/")), "");
    }

    #[test]
    fn secure_cookies_need_a_secure_connection() {
        let mut jar = vec![];
        store(&mut jar, &url("http://example.com/"), &["s=1; Secure".into()]);
        assert!(jar.is_empty());
        store(&mut jar, &url("https://example.com/"), &["s=1; Secure".into()]);
        assert_eq!(header(&jar, &url("http://example.com/")), "");
        assert_eq!(header(&jar, &url("https://example.com/")), "s=1");
    }
}
