//! Sends the page's requests: main/http.js in Rust, with the same input and answers. Bodies from files, redirects with
//! their cookies, unpacking, cancelling and time limits are here; one exchange is in wire.rs.
use crate::{connect::Network, cookies::{self, Cookie}, secrets::is_secret_name, wire::{self, Headers, Response, find, too_large}};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{collections::HashMap, io::Read, sync::{LazyLock, Mutex}, time::{Duration, Instant}};
use tokio::sync::oneshot;
use url::Url;

const MAX_REDIRECTS: usize = 20;
const MAX_BODY: usize = 200 * 1024 * 1024;
const MAX_FILE: u64 = 200 * 1024 * 1024;

static IN_FLIGHT: LazyLock<Mutex<HashMap<String, oneshot::Sender<()>>>> = LazyLock::new(Default::default);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetch {
    id: Option<Value>,
    url: String,
    method: Option<String>,
    #[serde(default)]
    headers: Map<String, Value>,
    body: Option<Value>,
    body_parts: Option<Vec<Part>>,
    body_file: Option<String>,
    #[serde(default)]
    timeout_ms: f64,
    redirect: Option<String>,
    network: Option<Network>,
    cookie_jar: Option<Vec<Cookie>>,
    auth: Option<Value>,
    max_bytes: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Part { name: String, value: Option<Value>, file: Option<String>, filename: Option<String>, content_type: Option<String> }

fn text(v: &Value) -> String { v.as_str().map_or_else(|| if v.is_null() { String::new() } else { v.to_string() }, String::from) }
fn key(id: &Value) -> String { id.to_string() }

pub fn cancel(id: &Value) { if let Some(tx) = IN_FLIGHT.lock().unwrap().remove(&key(id)) { let _ = tx.send(()); } }

pub async fn fetch(opts: Value) -> Value {
    let opts: Fetch = match serde_json::from_value(opts) { Ok(o) => o, Err(e) => return json!({ "ok": false, "error": format!("Invalid request: {e}") }) };
    let (tx, rx) = oneshot::channel();
    let id = opts.id.as_ref().filter(|v| !v.is_null()).map(key);
    // Without an id nothing can cancel it; the sender is kept so that rx doesn't end by itself.
    let mut kept = Some(tx);
    if let Some(id) = &id { IN_FLIGHT.lock().unwrap().insert(id.clone(), kept.take().unwrap()); }
    let limit = opts.timeout_ms;
    let out = tokio::select! {
        r = send(opts) => r.unwrap_or_else(|error| json!({ "ok": false, "error": error })),
        Ok(()) = rx => json!({ "ok": false, "cancelled": true, "error": "Cancelled" }),
        _ = tokio::time::sleep(Duration::from_secs_f64(limit.clamp(0.0, 1e9) / 1000.0)), if limit > 0.0 =>
            json!({ "ok": false, "cancelled": true, "error": format!("Timed out after {} s", limit / 1000.0) }),
    };
    drop(kept);
    if let Some(id) = id { IN_FLIGHT.lock().unwrap().remove(&id); }
    out
}

async fn body_file(file: &str, what: &str) -> Result<Vec<u8>, String> {
    if file.is_empty() { return Err(format!("{what}: no file chosen")); }
    let read = async {
        let st = tokio::fs::metadata(file).await.map_err(|e| match e.kind() { std::io::ErrorKind::NotFound => "ENOENT".into(), std::io::ErrorKind::PermissionDenied => "EACCES".into(), _ => e.to_string() })?;
        if !st.is_file() { return Err("not a file".to_string()); }
        if st.len() > MAX_FILE { return Err("larger than 200 MB".into()); }
        tokio::fs::read(file).await.map_err(|e| e.to_string())
    };
    read.await.map_err(|e: String| format!("{what}: can't read {file} ({e})"))
}

fn set(headers: &mut Headers, name: &str, value: String) {
    headers.retain(|(k, _)| !k.eq_ignore_ascii_case(name));
    headers.push((name.into(), value));
}

async fn multipart(parts: &[Part], headers: &mut Headers) -> Result<Vec<u8>, String> {
    static BOUNDARY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?i);\s*boundary="?([^";]+)"?"#).unwrap());
    let given = find(headers, "content-type").unwrap_or("").to_string();
    let own = BOUNDARY.captures(&given).map(|c| c[1].to_string());
    let boundary = own.clone().unwrap_or_else(|| format!("----api-workbench-{}", rand::random::<[u8; 12]>().iter().map(|b| format!("{b:02x}")).collect::<String>()));
    if own.is_none() {
        let name = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-type")).map_or("Content-Type".to_string(), |(k, _)| k.clone());
        let kind = if given.to_lowercase().starts_with("multipart/") { given.split(';').next().unwrap_or("") } else { "multipart/form-data" };
        set(headers, &name, format!("{kind}; boundary={boundary}"));
    }
    let safe = |s: &str| s.replace('"', "%22").replace('\r', "%0D").replace('\n', "%0A");
    let mut out = Vec::new();
    for p in parts {
        out.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"", safe(&p.name)).bytes());
        if let Some(file) = &p.file {
            let data = body_file(file, &format!("File for part \"{}\"", p.name)).await?;
            let base = std::path::Path::new(file).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let name = p.filename.as_deref().filter(|n| !n.is_empty()).unwrap_or(&base);
            let kind = p.content_type.as_deref().filter(|n| !n.is_empty()).unwrap_or("application/octet-stream");
            out.extend(format!("; filename=\"{}\"\r\nContent-Type: {kind}\r\n\r\n", safe(name)).bytes());
            out.extend(data);
        } else {
            out.extend(b"\r\n\r\n");
            out.extend(p.value.as_ref().map(text).unwrap_or_default().bytes());
        }
        out.extend(b"\r\n");
    }
    out.extend(format!("--{boundary}--\r\n").bytes());
    Ok(out)
}

fn unpack(raw: Vec<u8>, encoding: &str, max: usize) -> Result<Vec<u8>, String> {
    // lenient: a stream that was cut off gives what there is.
    let read = |r: &mut dyn Read, lenient: bool| {
        let mut out = Vec::new();
        match r.take(max as u64 + 1).read_to_end(&mut out) {
            _ if out.len() > max => Err(too_large(max, " once unpacked")),
            Err(e) if !(lenient && e.kind() == std::io::ErrorKind::UnexpectedEof) => Err(format!("The response's {encoding} compression is damaged: {e}")),
            _ => Ok(out),
        }
    };
    match encoding.trim().to_lowercase().as_str() {
        "gzip" | "x-gzip" => read(&mut flate2::read::MultiGzDecoder::new(&raw[..]), true),
        "deflate" => match read(&mut flate2::read::ZlibDecoder::new(&raw[..]), false) {
            Err(e) if !e.contains("larger than") => read(&mut flate2::read::DeflateDecoder::new(&raw[..]), false),
            r => r,
        },
        "br" => read(&mut brotli::Decompressor::new(&raw[..], 4096), false),
        _ => Ok(raw),
    }
}

pub fn is_binary(kind: &str) -> bool {
    static TEXTUAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(text/|application/([\w.+-]*\+)?(json|xml|javascript|x-www-form-urlencoded|graphql|yaml|x-yaml|problem\+json)\b)|^image/svg\+xml").unwrap());
    static BINARY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(image|audio|video|font)/|^application/(pdf|octet-stream|zip|gzip|x-tar|vnd\.|msword|x-protobuf|protobuf|grpc)").unwrap());
    BINARY.is_match(kind) && !TEXTUAL.is_match(kind)
}

/// Headers that identify the sender: they don't follow a redirect to another site.
fn is_credential(name: &str) -> bool {
    let n = name.to_lowercase();
    ["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key", "x-auth-token", "x-csrf-token", "x-amz-security-token"].contains(&n.as_str())
        || is_secret_name(&n) || ((n.ends_with("-key") || n.ends_with("_key")) && n != "idempotency-key" && n != "x-idempotency-key")
}

/// As Node joins them: Set-Cookie apart, a few headers only once, the rest with a comma.
fn joined(headers: &Headers) -> Map<String, Value> {
    const ONCE: [&str; 17] = ["age", "authorization", "content-length", "content-type", "etag", "expires", "from", "host", "if-modified-since", "if-unmodified-since",
        "last-modified", "location", "max-forwards", "proxy-authorization", "referer", "retry-after", "user-agent"];
    let mut out = Map::new();
    for (k, v) in headers {
        match out.get_mut(k) {
            None => { out.insert(k.clone(), Value::String(v.clone())); }
            Some(_) if ONCE.contains(&k.as_str()) || k == "server" => {}
            Some(Value::String(s)) => { s.push_str(if k == "cookie" { "; " } else { ", " }); s.push_str(v); }
            Some(_) => {}
        }
    }
    out
}

async fn send(o: Fetch) -> Result<Value, String> {
    let started = Instant::now();
    if let Some(kind @ ("aws" | "digest" | "ntlm")) = o.auth.as_ref().and_then(|a| a["type"].as_str()) {
        let name = match kind { "aws" => "AWS", "digest" => "Digest", _ => "NTLM" };
        return Err(format!("{name} auth doesn't work in the Rust version yet"));
    }
    let api_key = o.auth.as_ref().filter(|a| a["type"] == "apikey" && a["in"] != "query").and_then(|a| a["name"].as_str()).map(str::to_lowercase);
    let mut same_site = true;
    let max = o.max_bytes.unwrap_or(MAX_BODY);
    let net = o.network.unwrap_or_default();
    let mut jar = o.cookie_jar;
    let mut target = Url::parse(&o.url).map_err(|_| "Invalid URL".to_string())?;
    if !matches!(target.scheme(), "http" | "https") { return Err(format!("Unsupported protocol {}:", target.scheme())); }
    let mut method = o.method.unwrap_or_else(|| "GET".into());
    let mut headers: Headers = o.headers.iter().map(|(k, v)| (k.clone(), text(v))).collect();
    let mut body: Option<Bytes> = if let Some(f) = o.body_file.as_deref().filter(|f| !f.is_empty()) { Some(body_file(f, "Body file").await?.into()) }
        else if let Some(parts) = o.body_parts.as_ref().filter(|p| !p.is_empty()) { Some(multipart(parts, &mut headers).await?.into()) }
        else { o.body.as_ref().map(text).filter(|b| !b.is_empty()).map(Into::into) };
    for (k, v) in [("accept", "*/*"), ("accept-encoding", "gzip, deflate, br"), ("user-agent", "api-workbench/1.0")] {
        if find(&headers, k).is_none() { headers.push((k.into(), v.into())); }
    }
    let (mut hops, mut cookie_sets, mut left_out) = (vec![], vec![], Vec::<String>::new());
    for n in 0.. {
        let Response { status, reason, version, headers: got, body: raw, sent, timing } =
            wire::exchange(&wire::Request { method: &method, url: &target, headers: &headers, body: body.clone(), network: &net, max }).await?;
        let set_cookies: Vec<String> = got.iter().filter(|(k, _)| k == "set-cookie").map(|(_, v)| v.clone()).collect();
        if !set_cookies.is_empty() { cookie_sets.push(json!({ "url": target.as_str(), "setCookies": set_cookies })); }
        let location = find(&got, "location").filter(|l| !l.is_empty());
        if let (true, Some(location)) = (o.redirect.as_deref().unwrap_or("follow") == "follow" && matches!(status, 301 | 302 | 303 | 307 | 308) && n < MAX_REDIRECTS, location) {
            hops.push(json!({ "url": target.as_str(), "status": status, "timing": timing }));
            let next = target.join(location).map_err(|_| "Invalid URL".to_string())?;
            if !matches!(next.scheme(), "http" | "https") { return Err(format!("Unsupported protocol {}:", next.scheme())); }
            // 303 (and 301/302 for POST, as browsers do) switch to GET without a body; 307/308 resend as-is.
            if status == 303 || (matches!(status, 301 | 302) && method == "POST") {
                headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-type") && !k.eq_ignore_ascii_case("content-length"));
                method = "GET".into(); body = None;
            }
            if next.origin() != target.origin() {
                headers.retain(|(k, _)| {
                    if !is_credential(k) && !(same_site && api_key.as_deref() == Some(k.to_lowercase().as_str())) { return true; }
                    if !k.eq_ignore_ascii_case("cookie") && !left_out.contains(k) { left_out.push(k.clone()); }
                    false
                });
                same_site = false;
            }
            if let Some(jar) = &mut jar {
                cookies::store(jar, &target, &set_cookies);
                headers.retain(|(k, _)| !k.eq_ignore_ascii_case("cookie"));
                let value = cookies::header(jar, &next);
                if !value.is_empty() { headers.push(("Cookie".into(), value)); }
            }
            target = next;
            continue;
        }
        let mut res_headers = joined(&got);
        if !set_cookies.is_empty() { res_headers["set-cookie"] = Value::String(set_cookies.join(", ")); }
        let kind = find(&got, "content-type").unwrap_or("").to_string();
        let encoding = find(&got, "content-encoding").unwrap_or("").to_string();
        let data = if raw.is_empty() { raw } else { unpack(raw, &encoding, max)? };
        let mut timing = json!(timing);
        timing["redirects"] = json!(hops);
        timing["overall"] = json!((started.elapsed().as_secs_f64() * 10000.0).round() / 10.0);
        timing["httpVersion"] = json!(version);
        let sent: Map<String, Value> = sent.into_iter().map(|(k, v)| (k, Value::String(v))).collect();
        let mut out = json!({ "ok": true, "status": status, "statusText": reason, "headers": res_headers, "setCookies": set_cookies, "cookieSets": cookie_sets });
        if is_binary(&kind) {
            out["body"] = json!(format!("(binary {kind}, {} bytes)", data.len()));
            out["binary"] = json!(true);
            out["bodyBase64"] = json!(STANDARD.encode(&data));
            out["size"] = json!(data.len());
        } else { out["body"] = json!(String::from_utf8_lossy(&data)); }
        if !left_out.is_empty() { out["leftOut"] = json!(left_out); }
        out["url"] = json!(target.as_str());
        out["sentHeaders"] = json!(sent);
        out["timing"] = timing;
        return Ok(out);
    }
    unreachable!()
}
