//! One HTTP exchange, without following redirects. HTTP/1.1 is written here rather than by a library because the app
//! promises that only the headers the request specifies go out, in the order and spelling they were typed.
use crate::connect::{self, Marks, Network, Stream, host_port, io_error, since};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use serde::Serialize;
use std::{collections::HashMap, io, sync::{LazyLock, Mutex}, time::{Duration, Instant}};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use url::Url;

pub type Headers = Vec<(String, String)>;

pub fn find<'a>(headers: &'a Headers, name: &str) -> Option<&'a str> {
    headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

/// Milliseconds, like the timing of main/http.js.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timing { pub dns: f64, pub tcp: f64, pub tls: f64, pub request: f64, pub wait: f64, pub download: f64, pub total: f64, pub reused: bool, pub remote_address: String }

pub struct Response { pub status: u16, pub reason: String, pub version: &'static str, pub headers: Headers, pub body: Vec<u8>, pub sent: Headers, pub timing: Timing }

pub struct Request<'a> { pub method: &'a str, pub url: &'a Url, pub headers: &'a Headers, pub body: Option<Bytes>, pub network: &'a Network, pub max: usize }

const MAX_HEAD: usize = 1024 * 1024;
const IDLE: Duration = Duration::from_secs(4); // Node's servers close after 5

type Pool = HashMap<(String, Network), Vec<(Stream, String, Instant)>>;
static POOL: LazyLock<Mutex<Pool>> = LazyLock::new(Default::default);

fn round(ms: f64) -> f64 { (ms.max(0.0) * 10.0).round() / 10.0 }
pub fn too_large(max: usize, how: &str) -> String { format!("The response is larger than {} MB{how}, so it was not read", (max as f64 / 1048576.0).round()) }

fn is_token(s: &str) -> bool { !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)) }

/// Header values go out as Latin-1, as Node sends them. A line break in one would start another header.
fn check(headers: &Headers) -> Result<(), String> {
    for (k, v) in headers {
        if !is_token(k) { return Err(format!("Header name must be a valid HTTP token [\"{k}\"]")); }
        if v.chars().any(|c| c as u32 > 255 || (c < ' ' && c != '\t') || c == '\x7f') { return Err(format!("Invalid character in header content [\"{k}\"]")); }
    }
    Ok(())
}
fn latin1(s: &str) -> impl Iterator<Item = u8> + '_ { s.chars().map(|c| c as u8) }

enum Failed { Stale, With(String) }
impl From<String> for Failed { fn from(s: String) -> Self { Failed::With(s) } }

pub async fn exchange(req: &Request<'_>) -> Result<Response, String> {
    if !is_token(req.method) { return Err(format!("Method must be a valid HTTP token [\"{}\"]", req.method)); }
    check(req.headers)?;
    if req.network.http2 == Some(true) && req.url.scheme() == "https" { return exchange_h2(req).await; }
    let key = (req.url.origin().ascii_serialization(), req.network.clone());
    loop {
        let t0 = Instant::now();
        let kept = {
            let mut pool = POOL.lock().unwrap();
            for list in pool.values_mut() { list.retain(|(_, _, at)| at.elapsed() < IDLE); }
            pool.retain(|_, list| !list.is_empty());
            pool.get_mut(&key).and_then(Vec::pop)
        };
        let reused = kept.is_some();
        let (mut stream, remote, marks) = match kept {
            Some((s, r, _)) => (s, r, Marks::default()),
            None => connect::open(req.url, req.network, t0).await?,
        };
        match http1(req, &mut stream, &remote, marks, reused, t0).await {
            Ok((res, keep)) => {
                if keep { POOL.lock().unwrap().entry(key).or_default().push((stream, remote, Instant::now())); }
                return Ok(res);
            }
            Err(Failed::Stale) => continue, // the server had closed the kept connection: nothing of this request was answered
            Err(Failed::With(e)) => return Err(e),
        }
    }
}

struct Reader<'a> { stream: &'a mut Stream, buf: Vec<u8>, at: usize }
impl Reader<'_> {
    async fn more(&mut self) -> io::Result<usize> {
        if self.at == self.buf.len() { self.buf.clear(); self.at = 0; }
        self.stream.read_buf(&mut self.buf).await
    }
    fn rest(&self) -> &[u8] { &self.buf[self.at..] }
    async fn line(&mut self) -> Result<String, String> {
        loop {
            if let Some(i) = self.rest().iter().position(|&b| b == b'\n') {
                let line = String::from_utf8_lossy(&self.rest()[..i]).trim_end_matches('\r').to_string();
                self.at += i + 1;
                return Ok(line);
            }
            if self.rest().len() > MAX_HEAD { return Err("Parse Error: a line of the response is too long".into()); }
            self.need().await?;
        }
    }
    /// More of a response that isn't over yet.
    async fn need(&mut self) -> Result<(), String> {
        self.buf.drain(..self.at); self.at = 0;
        match self.more().await { Ok(0) => Err("Response aborted".into()), Ok(_) => Ok(()), Err(e) => Err(io_error("read", "", &e)) }
    }
    async fn take(&mut self, mut n: usize, body: &mut Vec<u8>) -> Result<(), String> {
        while n > 0 {
            if self.rest().is_empty() { self.need().await?; }
            let k = n.min(self.rest().len());
            body.extend_from_slice(&self.rest()[..k]);
            self.at += k; n -= k;
        }
        Ok(())
    }
}

async fn http1(req: &Request<'_>, stream: &mut Stream, remote: &str, m: Marks, reused: bool, t0: Instant) -> Result<(Response, bool), Failed> {
    let url = req.url;
    let mut sent: Headers = Vec::new();
    if find(req.headers, "host").is_none() { sent.push(("host".into(), host_port(url))); }
    sent.extend(req.headers.iter().filter(|(k, _)| req.body.is_none() || !k.eq_ignore_ascii_case("content-length")).cloned());
    if let Some(b) = &req.body { sent.push(("content-length".into(), b.len().to_string())); }

    // What the connection itself needs, which isn't shown among the sent headers (nor by the Electron app).
    let mut wire = sent.clone();
    let proxy = if url.scheme() == "http" { req.network.proxy()? } else { None };
    if let Some(a) = proxy.as_ref().and_then(connect::proxy_auth) { wire.push(("proxy-authorization".into(), a)); }
    if !url.username().is_empty() && find(&sent, "authorization").is_none() {
        let plain = |s: &str| percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned();
        wire.push(("Authorization".into(), format!("Basic {}", STANDARD.encode(format!("{}:{}", plain(url.username()), plain(url.password().unwrap_or("")))))));
    }
    if find(&sent, "connection").is_none() { wire.push(("Connection".into(), "keep-alive".into())); }
    let bodiless = ["GET", "HEAD", "DELETE", "OPTIONS", "TRACE", "CONNECT"].contains(&req.method);
    if req.body.is_none() && !bodiless && find(&sent, "content-length").is_none() && find(&sent, "transfer-encoding").is_none() { wire.push(("Content-Length".into(), "0".into())); }

    let path = match &proxy {
        Some(_) => { let mut u = url.clone(); u.set_fragment(None); u.to_string() }
        None => match url.query() { Some(q) => format!("{}?{q}", url.path()), None => url.path().to_string() },
    };
    let mut head = format!("{} {path} HTTP/1.1\r\n", req.method).into_bytes();
    for (k, v) in &wire { head.extend(k.bytes()); head.extend(b": "); head.extend(latin1(v)); head.extend(b"\r\n"); }
    head.extend(b"\r\n");
    let write = async {
        stream.write_all(&head).await?;
        if let Some(b) = &req.body { stream.write_all(b).await?; }
        stream.flush().await
    };
    // A server may answer and close before it has read everything, so a failed write still looks for the answer.
    let wrote = write.await;
    let sent_at = since(t0);

    let mut r = Reader { stream, buf: Vec::with_capacity(16 * 1024), at: 0 };
    let mut first = 0.0;
    let (status, reason, headers, minor) = loop {
        let mut slots = vec![httparse::EMPTY_HEADER; 1000];
        let mut res = httparse::Response::new(&mut slots);
        match res.parse(r.rest()).map_err(|e| format!("Parse Error: {e}"))? {
            httparse::Status::Complete(n) => {
                let text = |b: &[u8]| b.iter().map(|&c| c as char).collect::<String>();
                let status = res.code.unwrap_or(0);
                let head = (status, res.reason.unwrap_or("").to_string(), res.headers.iter().map(|h| (h.name.to_lowercase(), text(h.value))).collect::<Headers>(), res.version.unwrap_or(1));
                r.at += n;
                if (100..200).contains(&status) && status != 101 { continue; }
                break head;
            }
            httparse::Status::Partial => {
                if r.rest().len() > MAX_HEAD { return Err("Parse Error: Header overflow".to_string().into()); }
                let empty = r.rest().is_empty() && first == 0.0;
                let got = r.stream.read_buf(&mut r.buf).await;
                match got {
                    Ok(n) if n > 0 => if first == 0.0 { first = since(t0) },
                    // Only what can be sent twice without doing it twice.
                    _ if reused && empty && ["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"].contains(&req.method) => return Err(Failed::Stale),
                    Ok(_) => return Err(match &wrote { Err(e) => io_error("write", "", e), Ok(_) => "ECONNRESET: socket hang up".into() }.into()),
                    Err(e) => return Err(io_error("read", "", &e).into()),
                }
            }
        }
    };

    let has = |name: &str, word: &str| headers.iter().any(|(k, v)| k == name && v.to_lowercase().split(',').any(|x| x.trim() == word));
    let mut body = Vec::new();
    let mut keep = wrote.is_ok() && !has("connection", "close") && (minor == 1 || has("connection", "keep-alive")) && find(&sent, "connection").is_none_or(|v| !v.eq_ignore_ascii_case("close"));
    if req.method == "HEAD" || matches!(status, 101 | 204 | 304) {
        keep &= status != 101;
    } else if has("transfer-encoding", "chunked") {
        loop {
            let line = r.line().await?;
            let size = usize::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16).map_err(|_| "Parse Error: Invalid character in chunk size".to_string())?;
            if size == 0 { break; }
            if size > req.max || body.len() + size > req.max { return Err(too_large(req.max, "").into()); }
            r.take(size, &mut body).await?;
            r.line().await?;
        }
        while !r.line().await?.is_empty() {} // trailers
    } else if let Some(len) = find(&headers, "content-length") {
        let n: usize = len.split(',').next().unwrap_or("").trim().parse().map_err(|_| "Parse Error: Invalid character in Content-Length".to_string())?;
        if n > req.max { return Err(too_large(req.max, "").into()); }
        r.take(n, &mut body).await?;
    } else {
        keep = false;
        loop {
            body.extend_from_slice(r.rest());
            r.at = r.buf.len();
            if body.len() > req.max { return Err(too_large(req.max, "").into()); }
            match r.more().await {
                Ok(0) => break,
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => break, // TLS closed without saying so
                Err(e) => return Err(io_error("read", "", &e).into()),
            }
        }
    }
    keep &= r.rest().is_empty();
    let end = since(t0);
    let timing = Timing {
        dns: round(m.lookup), tcp: round(m.connect - m.lookup), tls: round(m.secure - m.connect), request: round(sent_at - m.secure),
        wait: round(first - sent_at), download: round(end - first), total: round(end), reused, remote_address: remote.to_string(),
    };
    Ok((Response { status, reason, version: if minor == 0 { "1.0" } else { "1.1" }, headers, body, sent, timing }, keep))
}

/// HTTP/2, on a connection of its own.
async fn exchange_h2(req: &Request<'_>) -> Result<Response, String> {
    let t0 = Instant::now();
    let url = req.url;
    let (stream, remote, m) = connect::open(url, req.network, t0).await?;
    let failed = |e: h2::Error| format!("HTTP/2: {e}");
    let (client, connection) = h2::client::Builder::new().initial_window_size(4 << 20).initial_connection_window_size(16 << 20).handshake::<_, Bytes>(stream).await.map_err(failed)?;
    let driver = tokio::spawn(async move { let _ = connection.await; });
    let _stop = Stop(driver.abort_handle());
    // HTTP/2 forbids headers about the connection; Host becomes :authority.
    let banned = ["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "content-length"];
    let mut sent: Headers = vec![
        (":method".into(), req.method.into()),
        (":path".into(), match url.query() { Some(q) => format!("{}?{q}", url.path()), None => url.path().into() }),
        (":authority".into(), host_port(url)), (":scheme".into(), "https".into()),
    ];
    let mut u = url.clone();
    u.set_fragment(None); let _ = u.set_username(""); let _ = u.set_password(None);
    let mut b = http::Request::builder().method(req.method).uri(u.as_str()).version(http::Version::HTTP_2);
    let mut fields: Headers = req.headers.iter().map(|(k, v)| (k.to_lowercase(), v.clone())).filter(|(k, _)| !banned.contains(&k.as_str())).collect();
    if let Some(body) = &req.body { fields.push(("content-length".into(), body.len().to_string())); }
    for (k, v) in &fields { b = b.header(k, http::HeaderValue::from_bytes(&latin1(v).collect::<Vec<_>>()).map_err(|e| e.to_string())?); }
    sent.extend(fields);
    let mut client = client.ready().await.map_err(failed)?;
    let (answer, mut out) = client.send_request(b.body(()).map_err(|e| e.to_string())?, req.body.is_none()).map_err(failed)?;
    if let Some(body) = &req.body { out.send_data(body.clone(), true).map_err(failed)?; }
    let res = answer.await.map_err(failed)?;
    let first = since(t0);
    let status = res.status().as_u16();
    let headers = res.headers().iter().map(|(k, v)| (k.as_str().to_string(), v.as_bytes().iter().map(|&c| c as char).collect())).collect();
    let mut stream = res.into_body();
    let mut body = Vec::new();
    while let Some(part) = stream.data().await {
        let part = part.map_err(failed)?;
        body.extend_from_slice(&part);
        if body.len() > req.max { return Err(too_large(req.max, "")); }
        let _ = stream.flow_control().release_capacity(part.len());
    }
    let end = since(t0);
    let timing = Timing { dns: round(m.lookup), tcp: round(m.connect - m.lookup), tls: round(m.secure - m.connect), request: 0.0, wait: round(first - m.secure), download: round(end - first), total: round(end), reused: false, remote_address: remote };
    Ok(Response { status, reason: String::new(), version: "2.0", headers, body, sent, timing })
}

struct Stop(tokio::task::AbortHandle);
impl Drop for Stop { fn drop(&mut self) { self.0.abort(); } }
